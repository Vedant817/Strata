/** Isolated route/repository regression checks. Never mutates data/strata.db.
 * npx tsx scripts/check-annotation-privacy-qa.ts
 * Add --serve to leave the scratch database on localhost:4322 for T3 browser QA.
 * Ctrl+C stops the server; scratch files live only in a unique OS temp directory.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-annotation-qa-'));
const scratch = path.join(scratchDir, 'qa.db');
// SQLite snapshot includes committed WAL data, unlike a plain filesystem copy.
const sourceUrl = process.env.DATABASE_URL ?? `file:${path.join(root, 'data/strata.db')}`;
if (!sourceUrl.startsWith('file:')) throw new Error('Privacy QA requires a local database. Use npm run test:rapid.');
const source = createClient({ url: sourceUrl });
await source.execute(`VACUUM INTO '${scratch.replace(/'/g, "''")}'`);
source.close();
process.env.DATABASE_URL = `file:${scratch}`;
delete process.env.DATABASE_AUTH_TOKEN;

const { readyDb, client } = await import('../src/lib/db/index');
await readyDb();
const repo = await import('../src/lib/repo/annotations');
const { getReaderMemory } = await import('../src/lib/repo/reader');
const hl = await import('../src/lib/repo/highlights');
const { POST } = await import('../src/pages/api/annotations');
const { stripInline } = await import('../src/lib/inline');
const { ANON_COOKIE } = await import('../src/lib/prefs');
const { SESSION_COOKIE } = await import('../src/lib/repo/auth');
let passed = 0, failed = 0;
function check(label: string, condition: boolean, detail: unknown = '') {
  console.log(`${condition ? 'PASS' : 'FAIL'} ${label} ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
  if (condition) passed++; else failed++;
}
const seed = (await client.execute(`select p.id as postId, p.slug, v.id as versionId, b.block_id as blockId, b.text
  from posts p join post_versions v on v.post_id=p.id join blocks b on b.version_id=v.id
  where b.type='paragraph' and length(b.text)>80 order by v.version_number desc limit 1`)).rows[0];
if (!seed) throw new Error('Requires a seeded database with a paragraph.');
for (const who of ['a', 'b']) {
  await client.execute({ sql: 'insert into users(id,email,handle,display_name) values(?,?,?,?)', args: [`qa-${who}`, `qa-${who}@example.invalid`, `qa-${who}`, `QA ${who}`] });
  await client.execute({ sql: 'insert into sessions(token,user_id,expires_at) values(?,?,?)', args: [`qa-session-${who}`, `qa-${who}`, Date.now() + 3600000] });
}
const cookies = { get: (name: string) => ({ value: name === SESSION_COOKIE ? 'qa-session-a' : name === ANON_COOKIE ? 'qa-anon-a' : '' }) };
async function note(body: string, quote: string, isPrivate = false) {
  const res = await POST({ request: new Request('http://localhost/api/annotations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ postId: seed.postId, versionId: seed.versionId, blockId: seed.blockId, body, quote, isPrivate }) }), cookies } as any);
  return { status: res.status, json: await res.json() };
}
const quote = stripInline(String(seed.text)).slice(0, 65);
const privateNote = await note('QA isolated private note', quote, true);
const publicNote = await note('QA isolated public note', quote);
check('create private/public notes returns 201', privateNote.status === 201 && publicNote.status === 201, { privateNote, publicNote });
for (const who of ['a', 'b']) {
  const memory = await getReaderMemory(`qa-anon-${who}`, `qa-${who}`);
  check(`private note ${who === 'a' ? 'visible to owner' : 'absent for second account'}`, memory.notes.some(n => n.id === privateNote.json.id) === (who === 'a'));
  const notes = await repo.listAnnotations(String(seed.postId), new Map([[String(seed.blockId), String(seed.text)]]), { authorId: `qa-${who}`, anonId: `qa-anon-${who}`, currentVersionId: String(seed.versionId) });
  check(`public note visible in account ${who} article`, notes.some(n => n.id === publicNote.json.id));
  check(`private note ${who === 'a' ? 'visible to owner' : 'absent for second account'} article margin`, notes.some(n => n.id === privateNote.json.id) === (who === 'a'));
}
for (const [label, anonId, userId] of [
  ['owner on another browser', 'qa-other-browser', 'qa-a'],
  ['second account on owner browser', 'qa-anon-a', 'qa-b'],
  ['signed out on owner browser', 'qa-anon-a', null],
] as const) {
  const memory = await getReaderMemory(anonId, userId);
  check(`private note reading memory: ${label}`, memory.notes.some(n => n.id === privateNote.json.id) === (userId === 'qa-a'));
  const notes = await repo.listAnnotations(String(seed.postId), new Map([[String(seed.blockId), String(seed.text)]]), { authorId: userId, anonId, currentVersionId: String(seed.versionId) });
  check(`private note article: ${label}`, notes.some(n => n.id === privateNote.json.id) === (userId === 'qa-a'));
}
await hl.toggleHighlight({ postId: String(seed.postId), blockId: String(seed.blockId), text: quote, key: hl.highlightKeyFor('qa-a', 'qa-anon-a'), userId: 'qa-a' });
check('highlight visible to owner', (await hl.getPostHighlights(String(seed.postId), 'qa-anon-a', 'qa-a')).some(h => h.text === quote));
check('highlight absent for second account', !(await hl.getPostHighlights(String(seed.postId), 'qa-anon-b', 'qa-b')).some(h => h.blockId === seed.blockId));

// Change only the scratch block to exercise the actual API, not a resolver mock.
for (const [label, text, selection] of [
  ['multiline', 'First source line\nSecond source line stays here.', 'First source line Second source line'],
  ['inline markup', 'Before **bold** text after formatting.', 'bold text after'],
  ['literal markup in code', 'Use `**bold**` as literal syntax.', '**bold** as literal'],
  ['unsafe link rendered literally', 'Keep [label](javascript:bad) visible.', '[label](javascript:bad) visible'],
] as const) {
  await client.execute({ sql: 'update blocks set text=? where version_id=? and block_id=?', args: [text, seed.versionId!, seed.blockId!] });
  const result = await note(`QA ${label} anchor`, selection);
  check(`${label} rendered selection accepted`, result.status === 201, result);
  if (result.status === 201) {
    const stored = await repo.getAnnotation(result.json.id);
    const anchor = JSON.parse(stored!.anchor!);
    check(`${label} stored quote equals reader selection`, anchor.quote === selection, anchor);
    const reloaded = await repo.listAnnotations(String(seed.postId), new Map([[String(seed.blockId), text]]), { authorId: 'qa-a', anonId: 'qa-anon-a', currentVersionId: String(seed.versionId) });
    check(`${label} anchor resolves after reload`, reloaded.find(n => n.id === result.json.id)?.resolved.status !== 'lost' && reloaded.some(n => n.id === result.json.id));
  }
}
await client.execute({ sql: 'update blocks set text=? where version_id=? and block_id=?', args: [seed.text!, seed.versionId!, seed.blockId!] });
console.log(JSON.stringify({ passed, failed, scratch, browserUrl: 'http://localhost:4322' }));
client.close();
if (process.argv.includes('--serve')) {
  // Explicitly disable external mail for scratch account claims.
  const env = { ...process.env, SITE_URL: 'http://localhost:4322', BREVO_API_KEY: '', RESEND_API_KEY: '' };
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'node_modules/astro/package.json'), 'utf8'));
  // Mail's fallback reads cwd/.env. Use the empty scratch cwd so empty test
  // credentials cannot fall through to the developer's real mail configuration.
  const server = spawn(process.execPath, [path.join(root, 'node_modules/astro', typeof pkg.bin === 'string' ? pkg.bin : pkg.bin.astro), 'dev', '--root', root, '--ignore-lock', '--host', 'localhost', '--port', '4322'], { cwd: scratchDir, env, stdio: 'inherit', windowsHide: true });
  process.on('SIGINT', () => server.kill());
  server.on('exit', (code) => {
    const serverCode = code ?? 0;
    process.exitCode = serverCode !== 0 ? serverCode : failed > 0 ? 1 : 0;
  });
} else {
  for (const suffix of ['', '-journal', '-wal', '-shm']) { try { fs.rmSync(scratch + suffix, { force: true }); } catch {} }
  try { fs.rmdirSync(scratchDir); } catch {}
  process.exitCode = failed ? 1 : 0;
}
