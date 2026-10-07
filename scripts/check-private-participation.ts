import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-private-participation-'));
process.env.DATABASE_URL = `file:${path.join(temp, 'qa.db')}`;
const { client } = await import('../src/lib/db');
const { requestHandleClaim, redeemHandleClaim, getIdentity } = await import('../src/lib/repo/auth');
const { createPost } = await import('../src/lib/repo/posts');
const { createReadingList, addListItem, listReadingLists, getReadingList } = await import('../src/lib/repo/taxonomy');
const { createAnnotation, getAnnotation, makeAnchor } = await import('../src/lib/repo/annotations');
const { applyNoteAction } = await import('../src/lib/note-actions');
const { POST: annotate } = await import('../src/pages/api/annotations');
async function account(handle: string) {
  const values = new Map([['strata_anon', `${handle}-browser`]]);
  const cookies = { get: (key: string) => values.has(key) ? { value: values.get(key)! } : undefined,
    set: (key: string, value: string) => void values.set(key, value), delete: (key: string) => void values.delete(key) };
  const claim = await requestHandleClaim({ handle, email: `${handle}@example.invalid`, anonId: `${handle}-browser` });
  assert.ok(claim.ok);
  assert.ok((await redeemHandleClaim(claim.token, cookies as never)).ok);
  return { cookies, identity: await getIdentity(cookies as never) };
}
let failed = 0, passed = 0;
async function check(name: string, test: () => Promise<void>) {
  try { await test(); passed++; console.log(`ok ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}: ${error}`); }
}
try {
  const owner = await account('privateowner');
  const other = await account('privatestranger');
  const text = 'Private publication sentinel content.';
  const list = await createReadingList(owner.identity.userId!, 'Publication access list', '', true);
  assert.ok(list.ok);
  const publicPost = await createPost({ slug: 'participation-public', title: 'Visible public control', authorId: owner.identity.userId!, status: 'budding',
    body: [{ type: 'paragraph', id: 'public-block', layer: 'core', text }] });
  assert.ok((await addListItem(list.id, owner.identity.userId!, publicPost.postId, '')).ok);
  const publicNote = await createAnnotation({ ...publicPost, blockId: 'public-block', anchor: makeAnchor('public-block', text, 0, 19),
    body: 'Public participation control', kind: 'comment', authorId: owner.identity.userId, anonId: owner.identity.anonId });
  await check('public reactions remain available', async () => {
    assert.equal((await applyNoteAction({ action: 'react', noteId: publicNote.row.id, kind: 'useful' }, other.cookies as never)).ok, true);
  });
  for (const kind of ['private', 'draft']) {
    const post = await createPost({ slug: `private-participation-${kind}`, title: `Hidden ${kind} title`, authorId: owner.identity.userId!,
      status: 'budding', draft: kind === 'draft', visibility: kind === 'private' ? 'private' : undefined,
      body: [{ type: 'paragraph', id: 'secret-block', layer: 'core', text }] });
    assert.ok((await addListItem(list.id, owner.identity.userId!, post.postId, '')).ok);
    const legacy = await createAnnotation({ ...post, blockId: 'secret-block', anchor: makeAnchor('secret-block', text, 0, 19),
      body: 'Legacy public note on restricted prose', kind: 'comment', authorId: owner.identity.userId, anonId: owner.identity.anonId });
    for (const action of [
      { action: 'react' as const, noteId: legacy.row.id, kind: 'useful' as const },
      { action: 'reply' as const, parentId: legacy.row.id, body: 'An unauthorized reply' },
      { action: 'report' as const, noteId: legacy.row.id, reason: 'spam' as const },
    ]) await check(`stranger cannot ${action.action} on ${kind}`, async () => {
      assert.equal((await applyNoteAction(action, other.cookies as never)).ok, false);
    });
    await check(`owner notes on ${kind} are private`, async () => {
      const response = await annotate({ cookies: owner.cookies, request: new Request('http://localhost/api/annotations', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...post,
          blockId: 'secret-block', quote: 'Private publication', body: `Secret ${kind} note @privatestranger`, isPrivate: false }),
      }) } as never);
      assert.equal(response.status, 201);
      const { id } = await response.json();
      assert.equal((await getAnnotation(id))?.isPrivate, true);
      const sent = await client.execute({ sql: 'select count(*) as n from notifications where annotation_id = ?', args: [id] });
      assert.equal(Number(sent.rows[0]!.n), 0);
    });
  }
  await check('public list discovery hides private and draft items', async () => {
    const found = (await listReadingLists()).find((entry) => entry.id === list.id);
    assert.ok(found);
    assert.deepEqual(found.items.map((item) => item.post.slug), ['participation-public']);
  });
  await check('public list view hides private and draft items', async () => {
    const found = await getReadingList(list.slug);
    assert.ok(found);
    assert.deepEqual(found.items.map((item) => item.post.slug), ['participation-public']);
  });
} finally {
  client.close();
  try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
  catch { console.warn(`Temporary database cleanup deferred: ${temp}`); }
}
console.log(`${passed} private participation checks passed; ${failed} failed`);
process.exitCode = failed ? 1 : 0;
