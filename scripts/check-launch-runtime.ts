import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createClient } from '@libsql/client';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-runtime-'));
const dbUrl = `file:${path.join(temp, 'qa.db')}`;
const port = '4335';
const base = `http://127.0.0.1:${port}`;
const site = 'https://launch.example.invalid';
const env = { ...process.env, DATABASE_URL: dbUrl, SITE_URL: site, PORT: port, HOST: '127.0.0.1',
  RESEND_API_KEY: '', SMTP_URL: '', DATABASE_AUTH_TOKEN: '' };
const seed = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/seed.ts'], { env, windowsHide: true });
assert.equal(seed.status, 0, seed.stderr.toString());
const server = spawn(process.execPath, ['dist/server/entry.mjs'], { env, windowsHide: true, stdio: 'pipe' });
let logs = '';
server.stdout.on('data', (d) => { logs += String(d); });
server.stderr.on('data', (d) => { logs += String(d); });
const client = createClient({ url: dbUrl });
let failed = 0;
let passed = 0;
async function check(name: string, test: () => Promise<void>) {
  try { await test(); passed++; console.log(`ok ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}: ${error}`); }
}
const get = (route: string, init?: RequestInit) => fetch(base + route, { ...init, signal: AbortSignal.timeout(10_000) });
try {
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    try { if ((await get('/')).ok) { ready = true; break; } } catch {}
    if (server.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.ok(ready, `Server failed to start: ${logs}`);
  await check('runtime robots sitemap uses canonical site', async () => {
    assert.match(await (await get('/robots.txt')).text(), /Sitemap: https:\/\/launch\.example\.invalid\/sitemap-index\.xml/);
  });
  await check('WebFinger uses runtime site', async () => {
    const response = await get('/.well-known/webfinger?resource=acct:vedant@launch.example.invalid');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).subject, 'acct:vedant@launch.example.invalid');
  });
  await check('ActivityPub actor uses runtime site', async () => {
    const response = await get('/@vedant', { headers: { accept: 'application/activity+json' } });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).id, `${site}/@vedant`);
  });
  const postId = 'p_cache-invali';
  const heartbeat = (browser: string, body: unknown = { postId }) => get('/api/presence', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: `strata_anon=${browser}` }, body: JSON.stringify(body),
  });
  await check('heartbeat returns count without a second request', async () => {
    const response = await heartbeat('qa-one');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).readers, 1);
    assert.equal((await (await heartbeat('qa-one')).json()).readers, 1);
    assert.equal((await (await heartbeat('qa-two')).json()).readers, 2);
  });
  await check('invalid presence input is rejected', async () => {
    assert.equal((await heartbeat('qa-one', {})).status, 400);
  });
  await check('a reader who leaves stops being counted', async () => {
    /* The TTL is the whole correctness story: a closed tab must fall out of
       "N reading now" instead of haunting the count. Staleness is simulated by
       aging the rows rather than sleeping out 90 seconds. */
    await client.execute(`update presence_heartbeats set last_seen = last_seen - 300000`);
    assert.equal((await heartbeat('qa-one')).status, 200);
    assert.equal((await get(`/api/presence?postId=${postId}`)).status, 200);
    // The one that just beat is fresh; the aged one is not.
    const fresh = await (await get(`/api/presence?postId=${postId}`)).json();
    assert.equal(fresh.readers, 1);
    await client.execute(`update presence_heartbeats set last_seen = last_seen - 300000`);
    const gone = await (await get(`/api/presence?postId=${postId}`)).json();
    assert.equal(gone.readers, 0);
  });
  await client.execute('DROP TABLE presence_heartbeats');
  await check('failed presence read stays unknown', async () => {
    const response = await get(`/api/presence?postId=${postId}`);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).readers, null);
  });
  await check('failed heartbeat stays unknown', async () => {
    const response = await heartbeat('qa-one');
    assert.equal(response.status, 503);
    assert.equal((await response.json()).readers, null);
  });
  await check('stored reader preferences survive a reload', async () => {
    /* The dials set cookies client-side, so a preference that only lived in the
       browser reverted on the next request without anyone seeing an error.
       Astro hands a page an AstroCookies instance, not a record; indexing that
       by name returns undefined for every key, which made depth, theme and
       density all read as absent. Assert the server honors each cookie. */
    const article = '/w/cache-invalidation-is-a-distributed-problem';
    const depth = async (cookie: string) => {
      const html = await (await get(article, { headers: { cookie } })).text();
      return html.match(/data-depth-host[^>]*data-depth="([^"]+)"/)?.[1];
    };
    assert.equal(await depth('strata_depth=master'), 'master');
    assert.equal(await depth('strata_depth=skim'), 'skim');
    assert.equal(await depth('strata_depth=understand'), 'understand');
    const theme = async (cookie: string) => {
      const html = await (await get(article, { headers: { cookie } })).text();
      return html.match(/<html[^>]*data-theme="([^"]+)"/)?.[1];
    };
    assert.equal(await theme('strata_theme=ink'), 'ink');
    assert.equal(await theme('strata_theme=paper'), 'paper');
    const density = async (cookie: string) => {
      const html = await (await get(article, { headers: { cookie } })).text();
      return html.match(/<html[^>]*data-density="([^"]+)"/)?.[1];
    };
    assert.equal(await density('strata_density=roomy'), 'roomy');
    assert.equal(await density('strata_density=compact'), 'compact');
    const plain = await (await get(article)).text();
    assert.match(plain, /data-depth="understand"/);
    assert.match(plain, /data-theme="paper"/);
  });
} finally {
  server.kill();
  client.close();
  await new Promise((resolve) => setTimeout(resolve, 250));
  try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
  catch { console.warn(`Temporary database cleanup deferred: ${temp}`); }
}
console.log(`${passed} runtime checks passed; ${failed} failed`);
process.exitCode = failed ? 1 : 0;
