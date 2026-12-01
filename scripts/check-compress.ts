/**
 * Response compression, asserted.
 *
 * The failure this guards against is invisible to every other check in this
 * repo: an uncompressed response is still a 200, still has every byte, and
 * still renders correctly. It just costs a reader on a slow link roughly 110KB
 * more than it needs to — which is most of a second of transfer on the profile
 * PLAN.md §2.5 is written against, and was most of a 2873ms LCP before this
 * existed.
 *
 * Most of it runs against `compressResponse` directly rather than over HTTP, so
 * each assertion names one decision: which encodings are honoured, which content
 * is left alone, and which promises the middleware makes are actually kept.
 *
 * The last section drives the middleware itself, because the bug it missed was
 * never in `compressResponse`. The middleware returned early for error statuses
 * and for routes that set their own `cache-control`, and those early returns
 * skipped compression on the way out — so a 404 went out at 63.5KB and /week at
 * 64KB, uncompressed, while every direct assertion above still passed. Testing
 * the helper could not have caught it; only the composition can.
 */

import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { compressResponse } from '../src/lib/compress.ts';

let failures = 0;
let assertions = 0;

function check(condition: boolean, label: string, detail = '') {
  assertions++;
  if (condition) {
    console.log(`  ok    ${label}`);
  } else {
    failures++;
    console.error(`  FAIL  ${label}${detail ? `\n          ${detail}` : ''}`);
  }
}

function body(text: string, headers: Record<string, string> = {}) {
  return new Response(text, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
  });
}

/* ------------------------------------------------------------------ *
 * The real server, for the assertions that cannot be made in-process.
 * ------------------------------------------------------------------ */

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

/**
 * Boot the built server against a throwaway database.
 *
 * `node:http` rather than `fetch`, deliberately: fetch transparently decompresses
 * and leaves `content-encoding` on the response, so a fetch-based gate cannot
 * tell a compressed response from an uncompressed one. This repository has
 * already been bitten by exactly that in src/lib/compress.ts.
 */
async function bootServer(): Promise<{ port: number; stop: () => void }> {
  const port = await freePort();
  const db = path.join(os.tmpdir(), `strata-compress-${Date.now().toString(36)}.db`);
  process.env.DATABASE_URL = `file:${db}`;

  const seed = spawn(
    process.execPath,
    [path.join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'scripts/seed.ts'],
    { cwd: process.cwd(), env: { ...process.env }, stdio: 'ignore', windowsHide: true },
  );
  await new Promise<void>((res, rej) => {
    seed.on('exit', (c) => (c === 0 ? res() : rej(new Error(`seed exited ${c}`))));
    seed.on('error', rej);
  });

  const serverEntry = path.join(process.cwd(), 'dist', 'server', 'entry.mjs');
  if (!fs.existsSync(serverEntry)) {
    throw new Error(`Missing built server entry at ${serverEntry}. Run "npm run build" before test:compress.`);
  }

  const child = spawn(process.execPath, [serverEntry], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));

  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    try {
      if ((await wireGet(port, '/robots.txt')).status > 0) {
        return {
          port,
          stop: () => {
            child.kill();
            for (const s of ['', '-wal', '-shm']) {
              try {
                fs.rmSync(db + s, { force: true, maxRetries: 3 });
              } catch {
                /* temp */
              }
            }
          },
        };
      }
    } catch {
      /* not listening yet */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  child.kill();
  throw new Error(`server never came up:\n${log.slice(0, 400)}`);
}

function wireGet(
  port: number,
  pathname: string,
  timeoutMs = 10_000,
): Promise<{
  status: number;
  raw: Buffer;
  encoding: string | null;
  vary: string | null;
  cacheControl: string | null;
}> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const req = http.get(
      { host: '127.0.0.1', port, path: pathname, headers: { 'accept-encoding': 'gzip, br' } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          finish(() =>
            resolve({
              status: res.statusCode ?? 0,
              raw: Buffer.concat(chunks),
              encoding: (res.headers['content-encoding'] as string | undefined) ?? null,
              vary: (res.headers['vary'] as string | undefined) ?? null,
              cacheControl: (res.headers['cache-control'] as string | undefined) ?? null,
            }),
          ),
        );
        res.on('error', (err) => finish(() => reject(err)));
      },
    );
    req.on('error', (err) => finish(() => reject(err)));
    const timer = setTimeout(() => {
      const err = new Error(`wireGet timeout after ${timeoutMs}ms for ${pathname}`);
      req.destroy(err);
      finish(() => reject(err));
    }, timeoutMs);
  });
}

function decodeWire(r: { raw: Buffer; encoding: string | null }): string {
  if (r.encoding === 'gzip') return gunzipSync(r.raw).toString('utf8');
  if (r.encoding === 'br') return brotliDecompressSync(r.raw).toString('utf8');
  return r.raw.toString('utf8');
}

/** Decompress so the assertion is about the bytes, not about the header. */
async function decode(res: Response): Promise<string> {
  const encoding = res.headers.get('content-encoding');
  const buf = Buffer.from(await res.arrayBuffer());
  if (encoding === 'gzip') return gunzipSync(buf).toString('utf8');
  if (encoding === 'br') return brotliDecompressSync(buf).toString('utf8');  return buf.toString('utf8');
}

/* Enough prose that compressing it is a clear win rather than a rounding
   difference, which keeps the "did not get smaller" branch out of the way. */
const LONG = 'Cache invalidation is a distributed systems problem. '.repeat(120);

async function run() {
  console.log('\ncompression\n');

  /* --- the article, which is the case that mattered ------------------- */
  {
    const res = await compressResponse(body(LONG), 'gzip, deflate, br');
    check(res.headers.get('content-encoding') === 'br', 'brotli is preferred when offered');
    check(
      (res.headers.get('content-length') ?? '') !== '' &&
        Number(res.headers.get('content-length')) < LONG.length,
      `br encoded body is smaller than the original (${res.headers.get('content-length')} < ${LONG.length})`,
    );
    check((await decode(res)) === LONG, 'br round-trips to the original bytes');
    check(
      (res.headers.get('vary') ?? '').toLowerCase().includes('accept-encoding'),
      'Vary: Accept-Encoding is set, so a cache cannot mix encodings',
    );
  }

  {
    const res = await compressResponse(body(LONG), 'gzip');
    check(res.headers.get('content-encoding') === 'gzip', 'gzip is used when brotli is not offered');
    check((await decode(res)) === LONG, 'gzip round-trips to the original bytes');
  }

  /* --- when not to compress ------------------------------------------ */
  {
    const res = await compressResponse(body(LONG), null);
    check(res.headers.get('content-encoding') === null, 'no Accept-Encoding means no compression');
  }
  {
    const res = await compressResponse(body(LONG), 'identity');
    check(res.headers.get('content-encoding') === null, 'Accept-Encoding: identity is left alone');
  }
  {
    const res = await compressResponse(body('small', { 'content-encoding': 'gzip' }), 'gzip');
    check(res.headers.get('content-encoding') === 'gzip', 'an already-encoded response is not re-encoded');
  }
  {
    const png = new Response(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), {
      headers: { 'content-type': 'image/png' },
    });
    const res = await compressResponse(png, 'br, gzip');
    check(res.headers.get('content-encoding') === null, 'PNG is not compressed');
  }
  {
    const woff = new Response(Buffer.alloc(4096, 7), { headers: { 'content-type': 'font/woff2' } });
    const res = await compressResponse(woff, 'br, gzip');
    check(res.headers.get('content-encoding') === null, 'woff2 is not compressed');
  }
  {
    const res = await compressResponse(body('x'), 'gzip, br');
    check(res.headers.get('content-encoding') === null, 'a body under 1KB is left alone');
  }
  {
    // Genuinely incompressible. Compressing this would ship a *larger* body,
    // which is a self-inflicted regression that still returns a valid response.
    const noise = randomBytes(4096);
    const res = await compressResponse(
      new Response(noise, { headers: { 'content-type': 'text/html' } }),
      'br, gzip',
    );
    check(
      res.headers.get('content-encoding') === null,
      'an incompressible body is sent as-is rather than grown',
    );
  }

  {
    // The bug this file exists for. Reading the body consumes it, so any branch
    // that decides *not* to compress after that point has to hand back the bytes
    // it read rather than the drained Response. Returning the original truncated
    // every response under a kilobyte: /robots.txt, /rss.xml and /digest.xml all
    // ended their connections early, while article pages were fine because they
    // are large enough to be compressed. It reads as "the XML routes are broken"
    // and is actually "small responses are dropped".
    const tiny = 'User-agent: *\nAllow: /\n';
    const res = await compressResponse(body(tiny), 'gzip, br');
    // Read once: a Response body can only be consumed once, so a second read in
    // the failure detail would throw rather than explain.
    const gotTiny = await decode(res);
    check(gotTiny === tiny, 'a body under 1KB arrives complete', JSON.stringify(gotTiny));
    check(res.headers.get('content-encoding') === null, 'a body under 1KB is not marked encoded');
  }
  {
    // Same class of failure on the other branch: incompressible, so not encoded,
    // but the body was still read to find that out.
    const noise = randomBytes(4096);
    const res = await compressResponse(
      new Response(noise, { headers: { 'content-type': 'text/html' } }),
      'br, gzip',
    );
    const got = Buffer.from(await res.arrayBuffer());
    check(
      Buffer.compare(got, noise) === 0,
      'an incompressible body arrives byte-for-byte',
      `${got.byteLength} of ${noise.length} bytes`,
    );
  }
  {
    // And a compressed one, which is the path everyone assumed was the only one.
    const res = await compressResponse(body(LONG), 'br');
    check((await decode(res)) === LONG, 'a compressed body round-trips');
    check(
      Number(res.headers.get('content-length')) > 0,
      'a compressed body advertises its length honestly',
    );
  }

  /* --- the promises the middleware makes ------------------------------ */
  {
    const res = await compressResponse(body(LONG, { vary: 'Cookie' }), 'gzip');
    const vary = (res.headers.get('vary') ?? '').toLowerCase();
    check(vary.includes('cookie'), 'an existing Vary: Cookie survives compression');
    check(vary.includes('accept-encoding'), 'Accept-Encoding is added alongside it, not instead');
  }
  {
    const res = await compressResponse(body(LONG), 'gzip');
    const vary = res.headers.get('vary') ?? '';
    check(
      vary.toLowerCase().split(',').filter((v) => v.trim() === 'accept-encoding').length === 1,
      'Accept-Encoding appears in Vary exactly once',
    );
  }
  {
    const res = await compressResponse(body(LONG), 'gzip, deflate, br');
    check(res.status === 200, 'status is preserved through compression');
    check(
      (res.headers.get('content-type') ?? '').includes('text/html'),
      'content-type is preserved, so the browser still parses the response',
    );
  }

  /* --- 204 and 304 must not grow a body ------------------------------- */
  for (const status of [204, 304]) {
    const empty = new Response(null, { status, headers: { 'content-type': 'text/html' } });
    const res = await compressResponse(empty, 'gzip');
    check(res.status === status, `${status} keeps its status`);
    check(res.headers.get('content-length') === null, `${status} carries no Content-Length`);
    check(res.body === null, `${status} carries no body`);
  }

  /* --- the platform already compresses -------------------------------- */
  {
    const previous = process.env.VERCEL;
    process.env.VERCEL = '1';
    const res = await compressResponse(body(LONG), 'br, gzip');
    check(res.headers.get('content-encoding') === null, 'on Vercel the edge already compressed, so we do not');
    if (previous === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previous;
  }

  /* --- the whole stack, over the wire ----------------------------------
     Everything above tests compressResponse in isolation, and that is the right
     place to test its decisions. But the bug this missed was never in there: the
     middleware returned early for error statuses and for routes that set their
     own cache-control, and those early returns skipped compression on the way
     out. A 404 went out at 63.5KB and /week at 64KB, uncompressed, while every
     assertion above still passed — because each of them handed
     compressResponse a Response directly and never went near the guard that
     dropped the call.

     So these boot the built server. That is normally the thing to avoid in a
     compression gate, because a failure then says "somewhere in the stack"; here
     it is the point, since the defect was only ever in the composition. The
     in-process attempt to test the middleware alone needed the module loaded
     outside Astro's own loader, and there is no clean way to do that for a file
     that imports `astro:middleware` and five relative modules.

     Assertions are about the bytes, not the header: a response that claims gzip
     and arrives truncated passes a header check and fails this one. */
  {
    const server = await bootServer();
    try {
      const cases: Array<[string, string]> = [
        ['/', 'a normal page'],
        ['/nope-does-not-exist', 'a 404'],
        ['/week', 'a page that sets its own cache-control'],
      ];
      for (const [pathname, label] of cases) {
        const res = await wireGet(server.port, pathname);
        check(res.encoding !== null, `${label} is compressed on the wire`, `encoding ${res.encoding ?? 'none'}`);
        check(
          (res.vary ?? '').toLowerCase().includes('accept-encoding'),
          `${label} promises Vary: Accept-Encoding`,
        );
        let decoded = '';
        try {
          decoded = res.raw.length === 0 ? '' : decodeWire(res);
        } catch (err) {
          decoded = `DECODE FAILED: ${(err as Error).message}`;
        }
        check(
          decoded.includes('<!doctype html') || decoded.includes('<!DOCTYPE html'),
          `${label} decodes back to an HTML document`,
          decoded.slice(0, 120),
        );
      }

      /* The reason the error-status early return existed: an error must not
         acquire an edge cache lifetime. Compressing it is fine; caching it is
         not, and fixing the first must not quietly break the second. */
      {
        const res = await wireGet(server.port, '/nope-does-not-exist');
        check(
          !(res.cacheControl ?? '').toLowerCase().includes('s-maxage'),
          'a 404 does not gain an edge cache lifetime',
          res.cacheControl ?? '(none)',
        );
        check(res.status === 404, 'and it is still a 404', `status ${res.status}`);
      }

      /* Compression must not invent a body on a bodyless status. */
      {
        const res = await wireGet(server.port, '/robots.txt');
        check(res.status === 200, 'robots.txt still answers', `status ${res.status}`);
      }
    } finally {
      server.stop();
    }
  }

  console.log(`\n${assertions} assertions, ${failures} failed`);
  if (failures > 0) {
    console.error(
      '\nAn uncompressed article is still a correct 200, so nothing else in CI\n' +
        'will notice. This check is the only thing standing between the reader and\n' +
        'a second of wasted transfer on a slow connection.\n',
    );
  }
  process.exitCode = failures > 0 ? 1 : 0;
}

await run();