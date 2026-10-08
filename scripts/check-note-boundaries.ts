import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-note-boundaries-'));
process.env.DATABASE_URL = `file:${path.join(temp, 'test.db')}`;
const seed = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/seed.ts'], {
  env: process.env, stdio: 'pipe', windowsHide: true,
});
assert.equal(seed.status, 0, seed.stderr.toString());
const { client, readyDb } = await import('../src/lib/db/index');
const { createAnnotation, editAnnotation, deleteAnnotation, listAnnotations, makeAnchor, replyToAnnotation } =
  await import('../src/lib/repo/annotations');
const { getPostBySlug } = await import('../src/lib/repo/posts');
const { stripInline } = await import('../src/lib/inline');
const { requestHandleClaim, redeemHandleClaim } = await import('../src/lib/repo/auth');
const { getReaderMemory } = await import('../src/lib/repo/reader');
const { findQuoteRange, renderRanges } = await import('../src/lib/inline-diff');
const { POST: postAnnotation } = await import('../src/pages/api/annotations');
let failed = 0;
async function check(name: string, test: () => Promise<void>) {
  try { await test(); console.log(`ok ${name}`); }
  catch (err) { failed++; console.error(`FAIL ${name}: ${err}`); }
}
try {
  await readyDb();
  const post = await getPostBySlug('cache-invalidation-is-a-distributed-problem');
  assert.ok(post?.currentVersionId);
  const block = post.blocks.find((b) => b.type === 'paragraph');
  assert.ok(block && block.type === 'paragraph');
  const text = stripInline(block.text).replace(/\s+/g, ' ').trim();
  const input = {
    postId: post.id, versionId: post.currentVersionId, blockId: block.id,
    anchor: makeAnchor(block.id, text, 0, 25), body: 'Same words, different audience',
    kind: 'comment' as const, anonId: 'owner-browser', authorId: post.authorId,
  };
  const privateNote = await createAnnotation({ ...input, isPrivate: true });
  const publicNote = await createAnnotation({ ...input, isPrivate: false });
  await check('private and public submissions remain distinct', async () => {
    assert.notEqual(publicNote.row.id, privateNote.row.id);
    assert.equal(publicNote.row.isPrivate, false);
  });
  const texts = new Map([[block.id, block.text]]);
  await check('private note appears only for its signed-in owner', async () => {
    const owner = await listAnnotations(post.id, texts, { authorId: post.authorId, currentVersionId: post.currentVersionId! });
    const guest = await listAnnotations(post.id, texts, { anonId: input.anonId, currentVersionId: post.currentVersionId! });
    assert.ok(owner.some((n) => n.id === privateNote.row.id));
    assert.ok(!guest.some((n) => n.id === privateNote.row.id));
  });
  await check('signed-out browser cannot edit claimed notes', async () => {
    assert.equal(await editAnnotation(privateNote.row.id, 'Changed while signed out', null, input.anonId), false);
  });
  await check('switching accounts in one browser does not expose private notes in memory', async () => {
    const memory = await getReaderMemory(input.anonId, 'a-different-account');
    assert.ok(!memory.notes.some((n) => n.id === privateNote.row.id));
  });
  await check('formatted selections resolve back to their source range', async () => {
    const range = findQuoteRange('Before **bold** text after.', 'bold text');
    assert.deepEqual(range, { start: 7, end: 20 });
  });
  await check('note markers map rendered offsets back past preceding markup', async () => {
    const source = '**Intro** then target words and again target words.';
    const rendered = 'Intro then target words and again target words.';
    const quote = 'target words';
    const at = rendered.lastIndexOf(quote);
    const range = findQuoteRange(source, quote, at);
    assert.ok(range);
    const html = renderRanges(source, [{ ...range, className: 'note-anchor' }]);
    assert.equal(html, '<strong>Intro</strong> then target words and again <span class="note-anchor">target words</span>.');
  });
  await check('a hint from the titled projection still finds the untitled anchor', async () => {
    // A callout's title is part of blockToPlainText (the anchor/search
    // projection) but not of blockInlineSource (what the reader sees), so a
    // resolved offset carries the title's length — here 45 — and points past
    // the only occurrence of the quote in the rendered text. A hint must
    // narrow a match, never lose it.
    const source = 'An earlier version of this post said to set the TTL *above* the interval.';
    const quote = 'An earlier version of this post said to set the TTL above the interval.';
    const at = stripInline('I had the direction of that rule backwards — ' + source).replace(/\s+/g, ' ').trim().indexOf(quote);
    assert.equal(at, 45);
    const range = findQuoteRange(source, quote, at);
    assert.deepEqual(range, { start: 0, end: 73 });
    const html = renderRanges(source, [{ ...range!, className: 'note-anchor' }]);
    assert.equal(html, '<span class="note-anchor">An earlier version of this post said to set the TTL <em>above</em> the interval.</span>');
  });
  await check('signed-out browser cannot delete claimed notes', async () => {
    assert.equal(await deleteAnnotation(privateNote.row.id, { anonId: input.anonId }), false);
  });
  await check('overlapping notes do not suppress separate personal highlights', async () => {
    const html = renderRanges('one two three', [
      { start: 0, end: 13, className: 'note-anchor', priority: 1 },
      { start: 0, end: 3, className: 'mine', priority: 0 },
      { start: 8, end: 13, className: 'mine', priority: 0 },
    ]);
    assert.equal(html, '<span class="mine">one</span> two <span class="mine">three</span>');
  });
  await check('private notes cannot receive public replies', async () => {
    assert.equal((await replyToAnnotation({ parentId: privateNote.row.id, body: 'A public reply', anonId: 'other', authorId: null })).ok, false);
  });
  await check('private mentions do not notify other readers', async () => {
    const response = await postAnnotation({
      request: new Request('http://localhost/api/annotations', { method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ postId: post.id, versionId: post.currentVersionId,
          blockId: block.id, quote: text.slice(0, 25), body: `A private mention of @${post.authorHandle}`,
          isPrivate: true }), }),
      cookies: { get: (name: string) => name === 'strata_anon' ? { value: 'private-mention-reader' } : undefined },
    } as any);
    assert.equal(response.status, 201);
    const { id } = await response.json();
    const notifications = await client.execute({ sql: 'select count(*) as n from notifications where annotation_id = ?', args: [id] });
    assert.equal(Number(notifications.rows[0]!.n), 0);
  });
  const cookieJar = () => {
    const values = new Map<string, string>();
    return { get: (name: string) => values.has(name) ? { value: values.get(name)! } : undefined,
      set: (name: string, value: string) => values.set(name, value), delete: (name: string) => values.delete(name) };
  };
  await check('pending claims cannot sign into a different email account', async () => {
    const first = await requestHandleClaim({ handle: 'boundary_owner', email: 'first@example.invalid', anonId: 'first' });
    const second = await requestHandleClaim({ handle: 'boundary_owner', email: 'second@example.invalid', anonId: 'second' });
    assert.ok(first.ok && second.ok);
    assert.equal((await redeemHandleClaim(first.token, cookieJar() as any)).ok, true);
    const other = cookieJar();
    assert.equal((await redeemHandleClaim(second.token, other as any)).ok, false);
    assert.equal(other.get('strata_session'), undefined);
  });
  await check('existing owner can request an email login, never an on-screen token', async () => {
    const input = { handle: 'boundary_owner', email: 'first@example.invalid', anonId: 'returning' };
    assert.equal((await requestHandleClaim(input)).ok, false);
    const login = await requestHandleClaim({ ...input, allowExisting: true });
    assert.ok(login.ok && login.existing);
    assert.equal((await redeemHandleClaim(login.token, cookieJar() as any)).ok, true);
  });
  await check('claim links are consumed once under concurrent redemption', async () => {
    const claim = await requestHandleClaim({ handle: 'boundary_once', email: 'once@example.invalid', anonId: 'once' });
    assert.ok(claim.ok);
    const results = await Promise.all([redeemHandleClaim(claim.token, cookieJar() as any), redeemHandleClaim(claim.token, cookieJar() as any)]);
    assert.equal(results.filter((r) => r.ok).length, 1);
  });
} finally {
  client.close();
  await new Promise((resolve) => setTimeout(resolve, 100));
  try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  catch { console.warn(`Temporary database cleanup deferred: ${temp}`); }
}
process.exitCode = failed ? 1 : 0;
