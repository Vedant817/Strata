/** Fresh temporary DB only. Run: npx tsx scripts/check-highlight-regressions.ts
 * Add --serve for browser QA at localhost:4324; Ctrl+C stops the scratch server.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-highlight-qa-'));
process.env.DATABASE_URL = `file:${path.join(scratchDir, 'qa.db')}`;
delete process.env.DATABASE_AUTH_TOKEN;
const { readyDb, client } = await import('../src/lib/db/index');
await readyDb();
const { POST } = await import('../src/pages/api/highlight');
const repo = await import('../src/lib/repo/highlights');
const { ANON_COOKIE } = await import('../src/lib/prefs');
const { SESSION_COOKIE } = await import('../src/lib/repo/auth');
let passed = 0, failed = 0;
async function check(label: string, run: () => Promise<void>) {
  try { await run(); passed++; console.log(`PASS ${label}`); }
  catch (error) { failed++; console.error(`FAIL ${label}: ${error}`); }
}
for (const id of ['owner', 'other']) {
  await client.execute({ sql: 'insert into users(id,email,handle,display_name) values(?,?,?,?)', args: [id, `${id}@example.invalid`, id, id] });
  await client.execute({ sql: 'insert into sessions(token,user_id,expires_at) values(?,?,?)', args: [`session-${id}`, id, Date.now() + 3600000] });
}
for (const id of ['highlight-fixture', 'other-post']) {
  await client.execute({ sql: 'insert into posts(id,slug,title,author_id,published_at) values(?,?,?,?,?)', args: [id, id, 'Highlight regression fixture', 'owner', Date.now()] });
  for (const n of [1, 2]) {
    const text = n === 1 ? 'Historical sentence only. Second historical sentence. Before **bold text** after formatting.' : 'Current sentence only. Second current sentence. Before **bold text** after formatting.';
    const body = JSON.stringify([{ id: 'qa-paragraph', type: 'paragraph', layer: 'core', text }]);
    await client.execute({ sql: 'insert into post_versions(id,post_id,version_number,body,author_id) values(?,?,?,?,?)', args: [`${id}-v${n}`, id, n, body, 'owner'] });
  }
  await client.execute({ sql: 'update posts set current_version_id=? where id=?', args: [`${id}-v2`, id] });
}
function cookies(anon: string | null = 'qa-browser', user: string | null = null) {
  return { get: (name: string) => {
    const value = name === ANON_COOKIE ? anon : name === SESSION_COOKIE && user ? `session-${user}` : null;
    return value ? { value } : undefined;
  } };
}
async function toggle(text: string, extra: Record<string, unknown> = {}, jar = cookies()) {
  const response = await POST({ request: new Request('http://localhost:4324/api/highlight', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ postId: 'highlight-fixture', blockId: 'qa-paragraph', text, ...extra }) }), cookies: jar } as any);
  return { status: response.status, json: await response.json().catch(() => null) };
}
await check('historical quote is validated against the requested version', async () => {
  const result = await toggle('Historical sentence only.', { versionId: 'highlight-fixture-v1' });
  assert.equal(result.status, 200); assert.equal(result.json.highlighted, true);
});
await check('current-only quote is rejected for the historical version', async () => {
  assert.equal((await toggle('Current sentence only.', { versionId: 'highlight-fixture-v1' })).status, 400);
});
await check('a version belonging to another post is rejected', async () => {
  assert.equal((await toggle('Current sentence only.', { versionId: 'other-post-v2' })).status, 400);
});
await check('missing reader session returns an explicit error', async () => {
  const result = await toggle('Current sentence only.', {}, cookies(null));
  assert.equal(result.status, 409); assert.ok(result.json.error);
});
await check('multiple selections in one block remain independently stored', async () => {
  await client.execute('delete from highlights');
  assert.equal((await toggle('Current sentence only.')).json.highlighted, true);
  assert.equal((await toggle('Second current sentence.')).json.highlighted, true);
  assert.deepEqual(new Set((await repo.getPostHighlights('highlight-fixture', 'qa-browser', null)).map(h => h.text)), new Set(['Current sentence only.', 'Second current sentence.']));
});
await check('toggling one quote removes only that quote', async () => {
  assert.equal((await toggle('Current sentence only.')).json.highlighted, false);
  assert.deepEqual((await repo.getPostHighlights('highlight-fixture', 'qa-browser', null)).map(h => h.text), ['Second current sentence.']);
});
await check('whitespace-normalized quote uses the same toggle identity', async () => {
  assert.equal((await toggle('Second  current\nsentence.')).json.highlighted, false);
  assert.equal((await repo.getPostHighlights('highlight-fixture', 'qa-browser', null)).length, 0);
});
await check('inline formatted selection can be stored and removed', async () => {
  assert.equal((await toggle('bold text after')).json.highlighted, true);
  assert.equal((await toggle('bold text after')).json.highlighted, false);
});
await check('claimed browser-key highlights are private to the account', async () => {
  await client.execute('delete from highlights');
  await client.execute("insert into highlights(id,post_id,block_id,text,user_id,anon_id) values('claimed','highlight-fixture','qa-paragraph','Current sentence only.','owner','a:qa-browser')");
  assert.equal((await repo.getPostHighlights('highlight-fixture', 'qa-browser', null)).length, 0);
  assert.equal((await repo.getPostHighlights('highlight-fixture', 'qa-browser', 'other')).length, 0);
  assert.equal((await repo.getMyHighlights('qa-browser', 'other')).length, 0);
  assert.equal((await repo.getPostHighlights('highlight-fixture', 'different-browser', 'owner')).length, 1);
});
await check('signed-out toggle does not delete a claimed highlight', async () => {
  assert.equal((await toggle('Current sentence only.')).json.highlighted, true);
  assert.equal((await client.execute("select id from highlights where id='claimed'")).rows.length, 1);
});
await check('historical saved quote can be removed without a current anchor', async () => {
  await client.execute('delete from highlights');
  await client.execute("insert into highlights(id,post_id,block_id,text,anon_id) values('old','highlight-fixture','qa-paragraph','Historical sentence only.','a:qa-browser')");
  const result = await toggle('Historical sentence only.');
  assert.equal(result.status, 200); assert.equal(result.json.highlighted, false);
});
await check('legacy duplicate quote rows are all removed on toggle', async () => {
  await client.execute('delete from highlights');
  for (const id of ['duplicate-a', 'duplicate-b']) await client.execute({ sql: "insert into highlights(id,post_id,block_id,text,anon_id) values(?,'highlight-fixture','qa-paragraph','Current sentence only.','a:qa-browser')", args: [id] });
  assert.equal((await toggle('Current sentence only.')).json.highlighted, false);
  assert.equal((await repo.getPostHighlights('highlight-fixture', 'qa-browser', null)).length, 0);
});
await check('signing in can remove a visible unclaimed browser highlight', async () => {
  await client.execute('delete from highlights');
  assert.equal((await toggle('Current sentence only.')).json.highlighted, true);
  assert.equal((await toggle('Current sentence only.', {}, cookies('qa-browser', 'owner'))).json.highlighted, false);
  assert.equal((await repo.getPostHighlights('highlight-fixture', 'qa-browser', 'owner')).length, 0);
});
await check('concurrent toggles serialize without duplicate storage', async () => {
  await client.execute('delete from highlights');
  const results = await Promise.allSettled([toggle('Current sentence only.'), toggle('Current sentence only.')]);
  for (const result of results) assert.equal(result.status, 'fulfilled');
  assert.deepEqual(results.map(r => r.status === 'fulfilled' ? r.value.json.highlighted : null).sort(), [false, true]);
  assert.equal((await repo.getPostHighlights('highlight-fixture', 'qa-browser', null)).length, 0);
});
await client.execute('delete from highlights');
console.log(JSON.stringify({ passed, failed, scratchDir, browserUrl: 'http://localhost:4324/w/highlight-fixture' }));
client.close();
if (process.argv.includes('--serve')) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'node_modules/astro/package.json'), 'utf8'));
  const server = spawn(process.execPath, [path.join(root, 'node_modules/astro', typeof pkg.bin === 'string' ? pkg.bin : pkg.bin.astro), 'dev', '--root', root, '--ignore-lock', '--host', 'localhost', '--port', '4324'], { cwd: scratchDir, env: { ...process.env, SITE_URL: 'http://localhost:4324', BREVO_API_KEY: '', RESEND_API_KEY: '' }, stdio: 'inherit', windowsHide: true });
  process.on('SIGINT', () => server.kill());
  server.on('exit', () => { process.exitCode = failed ? 1 : 0; });
} else {
  for (const suffix of ['', '-journal', '-wal', '-shm']) { try { fs.rmSync(path.join(scratchDir, `qa.db${suffix}`), { force: true }); } catch {} }
  try { fs.rmdirSync(scratchDir); } catch {}
  process.exitCode = failed ? 1 : 0;
}
