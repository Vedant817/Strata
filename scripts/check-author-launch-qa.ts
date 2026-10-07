import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-author-launch-'));
process.env.DATABASE_URL = `file:${path.join(temp, 'qa.db')}`;
const { requestHandleClaim, redeemHandleClaim } = await import('../src/lib/repo/auth');
const { getPostBySlug, listPosts } = await import('../src/lib/repo/posts');
const { POST: importRoute } = await import('../src/pages/api/import');
const { POST: studioRoute } = await import('../src/pages/api/studio');
const { addCapture } = await import('../src/lib/repo/studio');
const { client } = await import('../src/lib/db');
const jar = new Map<string, { value: string }>();
const cookies = {
  get: (key: string) => jar.get(key),
  set: (key: string, value: string) => void jar.set(key, { value }),
  delete: (key: string) => void jar.delete(key),
  has: (key: string) => jar.has(key),
};
let assertions = 0;
function check(name: string, condition: unknown) {
  assert.ok(condition, name);
  assertions++;
  console.log(`ok ${name}`);
}
try {
  const claim = await requestHandleClaim({ handle: 'launchqa', email: 'launchqa@example.com', anonId: 'launch-qa' });
  assert.ok(claim.ok);
  const redeemed = await redeemHandleClaim(claim.token, cookies as never);
  assert.ok(redeemed.ok);
  const { getIdentity } = await import('../src/lib/repo/auth');
  const identity = await getIdentity(cookies as never);
  assert.ok(identity.userId);
  const sendImport = async (slug: string, asDraft = false, status = 'published') => {
    const request = new Request('http://localhost/api/import', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost' },
      body: JSON.stringify({ asDraft, files: [{ filename: `${slug}.md`, content: `---\ntitle: ${slug}\nslug: ${slug}\ndate: 2019-04-08\nstatus: ${status}\n---\n\nA complete archive paragraph.` }] }),
    });
    const response = await importRoute({ request, cookies } as never);
    check(`${slug} import succeeds`, response.status === 200 && (await response.json()).imported === 1);
    const post = await getPostBySlug(slug);
    assert.ok(post);
    return post;
  };
  const draft = await sendImport('launch-draft', true);
  check('draft import has no publication date', draft.publishedAt === null);
  check('draft import is unlisted', draft.visibility === 'unlisted');
  check('draft import stays off public listings', !(await listPosts()).some((post) => post.id === draft.id));
  const privatePost = await sendImport('launch-private', false, 'private');
  check('private source stays private', privatePost.visibility === 'private');
  check('private source stays off public listings', !(await listPosts()).some((post) => post.id === privatePost.id));
  const publicPost = await sendImport('launch-public');
  check('public import retains original publication date', publicPost.publishedAt === Date.parse('2019-04-08'));
  check('public import appears in listing', (await listPosts()).some((post) => post.id === publicPost.id));
  const listed = (await listPosts()).find((post) => post.id === publicPost.id);
  check('public cards include their title and slug', listed?.title === 'launch-public' && listed.slug === 'launch-public');
  const sourceDraft = await sendImport('launch-source-draft', false, 'draft');
  check('source draft remains unpublished', sourceDraft.publishedAt === null);
  check('source draft stays off public listings', !(await listPosts()).some((post) => post.id === sourceDraft.id));

  const first = await addCapture(identity.userId, 'First capture for a launch draft.', 'scratchpad');
  const second = await addCapture(identity.userId, 'Second capture for a launch draft.', 'scratchpad');
  assert.ok(first.ok && second.ok);
  const form = new URLSearchParams({ action: 'grow', ids: `${first.id},${second.id}` });
  const request = new Request('http://localhost/api/studio', { method: 'POST', body: form, headers: { origin: 'http://localhost' } });
  const response = await studioRoute({ request, cookies, url: new URL(request.url), redirect: (location: string, status: number) => new Response(null, { status, headers: { location } }) } as never);
  check('growing a group opens its editable draft', response.status === 303 && response.headers.get('location')?.startsWith('/studio/edit/'));
  console.log(`${assertions} author launch checks passed`);
} finally {
  client.close();
  try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
  catch { console.warn(`Temporary database cleanup deferred: ${temp}`); }
}
