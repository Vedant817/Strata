import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-publication-access-'));
process.env.DATABASE_URL = `file:${path.join(temp, 'qa.db')}`;
const { client } = await import('../src/lib/db');
const { requestHandleClaim, redeemHandleClaim, getIdentity } = await import('../src/lib/repo/auth');
const { createPost } = await import('../src/lib/repo/posts');
const values = new Map<string, string>();
const cookies = { get: (key: string) => values.has(key) ? { value: values.get(key)! } : undefined,
  set: (key: string, value: string) => void values.set(key, value), delete: (key: string) => void values.delete(key) };
const claim = await requestHandleClaim({ handle: 'accessqa', email: 'accessqa@example.invalid', anonId: 'access-browser' });
assert.ok(claim.ok);
assert.ok((await redeemHandleClaim(claim.token, cookies as never)).ok);
const owner = await getIdentity(cookies as never);
assert.ok(owner.userId);
const strangerValues = new Map<string, string>();
const strangerCookies = { get: (key: string) => strangerValues.has(key) ? { value: strangerValues.get(key)! } : undefined,
  set: (key: string, value: string) => void strangerValues.set(key, value), delete: (key: string) => void strangerValues.delete(key) };
const strangerClaim = await requestHandleClaim({ handle: 'accessstranger', email: 'accessstranger@example.invalid', anonId: 'stranger-browser' });
assert.ok(strangerClaim.ok);
assert.ok((await redeemHandleClaim(strangerClaim.token, strangerCookies as never)).ok);
const fixtures = new Map<string, { postId: string; versionId: string }>();
for (const kind of ['public', 'private', 'draft', 'unlisted']) {
  fixtures.set(kind, await createPost({ slug: `access-${kind}`, title: `Access ${kind} launch marker`, authorId: owner.userId,
    status: 'evergreen', draft: kind === 'draft', visibility: kind === 'private' ? 'private' : kind === 'unlisted' ? 'unlisted' : undefined,
    body: [{ type: 'paragraph', id: 'access-block', layer: 'core', text: 'Publication access sentinel prose for privacy checks.' }] }));
}
// Historical or externally imported rows must remain private even if their
// visibility was accidentally public while the publication date stayed null.
await client.execute({ sql: "update posts set visibility='public' where id=?", args: [fixtures.get('draft')!.postId] });
const base = 'http://127.0.0.1:4336';
const server = spawn(process.execPath, ['dist/server/entry.mjs'], { windowsHide: true, stdio: 'pipe', env: {
  ...process.env, HOST: '127.0.0.1', PORT: '4336', BREVO_API_KEY: '', RESEND_API_KEY: '',
  OPENROUTER_API_KEY: '', GROQ_API_KEY: '', OPENAI_API_KEY: '', } });
let output = '';
server.stdout.on('data', (d) => { output += String(d); });
server.stderr.on('data', (d) => { output += String(d); });
const get = (route: string, init?: RequestInit) => fetch(base + route, { ...init, signal: AbortSignal.timeout(10_000) });
let failed = 0;
let passed = 0;
const check = async (name: string, test: () => Promise<void>) => {
  try { await test(); passed++; console.log(`ok ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}: ${error}`); }
};
try {
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try { if ((await get('/')).ok) { ready = true; break; } } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.ok(ready, output);
  for (const kind of ['private', 'draft']) {
    await check(`another account cannot read ${kind}`, async () => {
      assert.equal((await get(`/w/access-${kind}`, { headers: { cookie: `strata_session=${strangerValues.get('strata_session')}` } })).status, 404);
    });
    await check(`owner cannot publicly cache ${kind} card`, async () => {
      assert.equal((await get(`/og/access-${kind}.png`, { headers: { cookie: `strata_session=${values.get('strata_session')}` } })).status, 404);
    });
    for (const route of [`/w/access-${kind}`, `/w/access-${kind}?rev=1`, `/w/access-${kind}/webmention.xml`,
      `/og/access-${kind}.png`, `/og/access-${kind}-ask.png?q=sentinel`, `/og/access-${kind}-diff.png`]) {
      await check(`guest cannot read ${route}`, async () => assert.equal((await get(route)).status, 404));
    }
    await check(`owner can preview ${kind}`, async () => {
      const response = await get(`/w/access-${kind}`, { headers: { cookie: `strata_session=${values.get('strata_session')}` } });
      assert.equal(response.status, 200);
      assert.match(await response.text(), /Publication access sentinel prose/);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
    });
    const fixture = fixtures.get(kind)!;
    await check(`guest cannot annotate ${kind}`, async () => {
      const response = await get('/api/annotations', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'strata_anon=guest' },
        body: JSON.stringify({ ...fixture, blockId: 'access-block', quote: 'Publication access', body: 'Unauthorized note' }) });
      assert.equal(response.status, 404);
    });
    await check(`guest cannot highlight ${kind}`, async () => {
      const response = await get('/api/highlight', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'strata_anon=guest' },
        body: JSON.stringify({ ...fixture, blockId: 'access-block', text: 'Publication access' }) });
      assert.equal(response.status, 404);
    });
  }
  for (const kind of ['public', 'unlisted']) await check(`guest can read ${kind}`, async () => assert.equal((await get(`/w/access-${kind}`)).status, 200));
  for (const route of ['/', '/writing', '/rss.xml', '/api/search-index', '/search?q=sentinel']) {
    await check(`discovery excludes private and draft: ${route}`, async () => {
      const response = await get(route);
      assert.equal(response.status, 200);
      const body = await response.text();
      assert.ok(!body.includes('access-private') && !body.includes('access-draft'), 'Private/draft slug leaked');
      if (route !== '/search?q=sentinel') assert.ok(body.includes('access-public'), 'Missing public control');
    });
  }
  await check('public graph excludes unpublished rows with public visibility', async () => {
    const { getGraph } = await import('../src/lib/repo/taxonomy');
    const graph = await getGraph();
    assert.deepEqual(graph.nodes.map(node => node.id), [fixtures.get('public')!.postId]);
  });
  await check('public lifecycle counts exclude unpublished rows', async () => {
    const { getStatusCounts } = await import('../src/lib/repo/taxonomy');
    assert.equal((await getStatusCounts()).evergreen, 1);
  });
} finally {
  server.kill(); client.close();
  await new Promise((resolve) => setTimeout(resolve, 250));
  try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
  catch { console.warn(`Temporary database cleanup deferred: ${temp}`); }
}
console.log(`${passed} publication access checks passed; ${failed} failed`);
process.exitCode = failed ? 1 : 0;
