import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import { spawn, execFileSync } from 'node:child_process';
import { median, worstCls } from './lib/metrics.mjs';

assert.equal(median([100, 900, 300]), 300);
assert.equal(median([100, 300]), 200);
assert.equal(worstCls(null, 0.276), 0.276);
assert.equal(worstCls(0.276, 0), 0.276);
for (const missing of [undefined, NaN, Infinity, -1]) assert.throws(() => worstCls(null, missing));
const report = execFileSync(process.execPath, ['scripts/vitals-report.mjs'], {
  input: [100, 200, 300, 400].map(lcp => JSON.stringify({ event: 'strata.vitals', page: 'home', device: 'mobile', lcp, cls: 0 })).join('\n'),
  encoding: 'utf8', windowsHide: true,
});
assert.match(report, /home\/mobile lcp: p75=300 samples=4/);
assert.match(report, /home\/mobile cls: p75=0 samples=4/);

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-performance-'));
process.env.DATABASE_URL = `file:${path.join(temp, 'test.db')}`;
const { client } = await import('../src/lib/db');
const { rebuildSearchIndex, searchPosts } = await import('../src/lib/repo/search');
const { createPost, publishRevision } = await import('../src/lib/repo/posts');
const { users, postLinks, readingLists, readingListItems } = await import('../src/lib/db/schema');
const { getNeighbourhood, getReadingList, getStatusCounts, listAll, listTopics, loadFrontPage } = await import('../src/lib/repo/taxonomy');
const { readyDb } = await import('../src/lib/db');
const { highlightCode } = await import('../src/lib/highlight');
const highlighted = await highlightCode('const x = "<script>alert(1)</script>";', 'javascript');
assert.match(highlighted.paper, /--shiki-dark:/);
assert.ok(!highlighted.paper.includes('<script>'), 'code text never becomes executable markup');
assert.equal(highlighted.ink, '', 'dark mode does not duplicate the code document');
let server: ReturnType<typeof spawn> | undefined;
try {
  const db = await readyDb();
  await db.insert(users).values({ id: 'perf-author', handle: 'perfauthor', displayName: 'Performance Author', email: 'perf@example.invalid' });
  const body = (text: string) => [{ id: 'perf-block', type: 'paragraph' as const, layer: 'core' as const, text }];
  const a = await createPost({ slug: 'perf-one', authorId: 'perf-author', title: 'Performance one', status: 'evergreen', body: body('uniquebefore') });
  const b = await createPost({ slug: 'perf-two', authorId: 'perf-author', title: 'Performance two', status: 'evergreen', body: body('unaffectedword') });
  const before = await client.execute('SELECT rowid FROM post_fts WHERE slug = \'perf-two\'');
  await publishRevision({ postId: a.postId, authorId: 'perf-author', body: body('uniqueafter'), changeSummary: 'replace search terms' });
  assert.equal((await searchPosts('uniquebefore')).length, 0);
  assert.equal((await searchPosts('uniqueafter')).length, 1);
  assert.deepEqual((await client.execute('SELECT rowid FROM post_fts WHERE slug = \'perf-two\'')).rows, before.rows);
  assert.equal((await searchPosts('unaffectedword')).length, 1);
  const snapshot = await client.execute('SELECT * FROM post_fts ORDER BY slug');
  await client.execute("CREATE TRIGGER fail_index BEFORE INSERT ON block_fts_data BEGIN SELECT RAISE(ABORT, 'index failure control'); END");
  await assert.rejects(() => rebuildSearchIndex(a.postId));
  await client.execute('DROP TRIGGER fail_index');
  assert.deepEqual((await client.execute('SELECT * FROM post_fts ORDER BY slug')).rows, snapshot.rows, 'failed indexing preserves previous searchable text');
  assert.equal(await rebuildSearchIndex(a.postId), 1);
  assert.equal(await rebuildSearchIndex(), 2);
  const fork = await createPost({ slug: 'perf-fork', authorId: 'perf-author', title: 'Public fork', status: 'evergreen', body: body('fork'), forkedFromId: a.postId });
  const hidden = await createPost({ slug: 'perf-hidden', authorId: 'perf-author', title: 'Private graph sentinel', status: 'evergreen', visibility: 'private', body: body('private') });
  const draft = await createPost({ slug: 'perf-draft', authorId: 'perf-author', title: 'Draft graph sentinel', draft: true, body: body('draft') });
  await db.insert(postLinks).values([
    { fromPostId: a.postId, toPostId: b.postId, type: 'cites' },
    { fromPostId: a.postId, toPostId: hidden.postId, type: 'extends' },
    { fromPostId: a.postId, toPostId: draft.postId, type: 'contradicts' },
  ]);
  const graph = await getNeighbourhood(a.postId);
  assert.deepEqual(graph?.nodes.map(node => node.id).sort(), [a.postId, b.postId, fork.postId].sort());
  assert.ok(graph?.edges.some(edge => edge.type === 'fork_of'));
  assert.equal(graph?.nodes.find(node => node.id === a.postId)?.versionCount, 2);
  assert.deepEqual((await getNeighbourhood(fork.postId))?.nodes.map(node => node.id).sort(), [a.postId, fork.postId].sort());
  assert.equal(await getNeighbourhood(hidden.postId), null);
  assert.equal(await getNeighbourhood(draft.postId), null);
  const { loadArticleDocument } = await import('../src/lib/repo/article-read');
  const { getAdjacent, getRevisionView, getVersionHistory } = await import('../src/lib/repo/posts');
  const { createAnnotation, listAnnotations, makeAnchor, mapAnnotationRows } = await import('../src/lib/repo/annotations');
  const { listMentions } = await import('../src/lib/repo/webmentions');
  const { blockToPlainText } = await import('../src/lib/blocks');
  const loaded = await loadArticleDocument('perf-one', { anonId: null });
  assert.ok(loaded);
  assert.ok(!('post' in loaded.post), 'hydratePost does not leak nested row wrapper');
  const versionId = loaded.post.version.id;
  const quote = 'uniqueafter';
  const anchor = makeAnchor('perf-block', quote, 0, quote.length);
  await createAnnotation({ postId: a.postId, versionId, blockId: 'perf-block', anchor, body: 'public margin', kind: 'comment', anonId: 'anon-public' });
  await createAnnotation({ postId: a.postId, versionId, blockId: 'perf-block', anchor, body: 'secret margin', kind: 'comment', anonId: 'anon-secret', isPrivate: true });
  await createAnnotation({ postId: a.postId, versionId, blockId: 'perf-block', anchor, body: 'author margin', kind: 'comment', authorId: 'perf-author', isPrivate: true });
  const texts = new Map(loaded.post.blocks.map((block) => [block.id, blockToPlainText(block)]));
  const viewer = { anonId: 'anon-secret', currentVersionId: versionId };
  const doc = await loadArticleDocument('perf-one', { anonId: 'anon-secret' });
  assert.ok(doc);
  assert.equal(doc.post.id, a.postId);
  assert.deepEqual(doc.view, await getRevisionView(a.postId, undefined, doc.post));
  assert.deepEqual(doc.versions, await getVersionHistory(a.postId));
  assert.deepEqual(doc.adjacent, await getAdjacent(a.postId, doc.post));
  assert.deepEqual(doc.mentions, await listMentions(a.postId));
  assert.equal(doc.participants, 1);
  const mapped = mapAnnotationRows(doc.noteRows, texts, viewer);
  assert.deepEqual(mapped, await listAnnotations(a.postId, texts, viewer));
  assert.ok(mapped.some((note) => note.body === 'secret margin' && note.isMine));
  assert.ok(mapped.some((note) => note.body === 'public margin' && !note.isMine));
  assert.ok(!mapped.some((note) => note.body === 'author margin'));
  const asAuthor = await listAnnotations(a.postId, texts, { authorId: 'perf-author', currentVersionId: versionId });
  assert.ok(asAuthor.some((note) => note.body === 'author margin' && note.isMine));
  assert.deepEqual(doc.neighbourhood, graph);
  assert.equal((await loadArticleDocument('perf-hidden', { anonId: null }))?.neighbourhood ?? null, null);
  assert.deepEqual((await loadArticleDocument('perf-draft', { anonId: null }))?.adjacent ?? null, { newer: null, older: null });
  assert.equal(await loadArticleDocument('missing-perf-slug', { anonId: null }), null);
  await db.insert(readingLists).values([
    { id: 'start-here-z', ownerId: 'perf-author', slug: 'start-here', title: 'Later id duplicate', description: 'Should lose tiebreak', isPublic: true },
    { id: 'start-here-list', ownerId: 'perf-author', slug: 'start-here', title: 'Start here', description: 'Orientation', isPublic: true, shareToken: 'secret-list-token' },
  ]);
  await db.insert(readingListItems).values([
    { id: 'start-here-item-z', listId: 'start-here-z', postId: b.postId, ordinal: 0, note: 'Duplicate list item' },
    { id: 'start-here-item-1', listId: 'start-here-list', postId: a.postId, ordinal: 0, note: 'Read first' },
  ]);
  const front = await loadFrontPage();
  assert.deepEqual(front.all, await listAll());
  assert.deepEqual(front.topics, await listTopics());
  assert.deepEqual(front.counts, await getStatusCounts());
  assert.deepEqual(front.curated, await getReadingList('start-here'));
  assert.equal(front.curated?.id, 'start-here-list');
  assert.equal(front.curated?.items.length, 1);
  assert.equal(front.curated?.items[0]?.post.slug, 'perf-one');
  assert.ok(front.curated && !('shareToken' in front.curated), 'list mapping never leaks shareToken');
  server = spawn(process.execPath, ['dist/server/entry.mjs'], { env: { ...process.env, HOST: '127.0.0.1', PORT: '4418' }, stdio: 'ignore', windowsHide: true });
  const base = 'http://127.0.0.1:4418';
  let ready = false;
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base)).ok) { ready = true; break; } } catch {} await new Promise(r => setTimeout(r, 100)); }
  assert.ok(ready, 'built server starts');
  for (const route of ['/', '/w/perf-one', '/writing', '/privacy']) {
    const response = await fetch(base + route);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('server-timing') ?? '', /ssr;dur=[\d.]+/);
    if (route.startsWith('/w/')) assert.match(response.headers.get('server-timing') ?? '', /article_data;dur=/);
    const html = await response.text();
    if (route === '/w/perf-one') {
      assert.match(html, /public margin/);
      assert.doesNotMatch(html, /secret margin/);
      assert.doesNotMatch(html, /author margin/);
    }
    const faces = [...html.matchAll(/@font-face\{([^}]+)\}/g)].map(match => match[1]);
    assert.ok(faces.length > 0, 'font declarations are present');
    assert.ok(faces.filter(face => face.includes('src:url(')).every(face => face.includes('font-display:optional')), 'no duplicate swapping font face can bypass the optional policy');
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter(m => !/type=["']application\/ld\+json/.test(m[1]));
    const inline = scripts.reduce((sum, m) => sum + Buffer.byteLength(m[2]), 0);
    const external = fs.readdirSync('dist/client', { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.endsWith('.js'))
      .reduce((sum, entry) => sum + fs.statSync(path.join(entry.parentPath, entry.name)).size, 0);
    assert.ok(inline + external < 100 * 1024, `${route}: total JS ${inline + external} exceeds 100KB`);
    assert.ok(brotliCompressSync(html).length < 64 * 1024, `${route}: compressed HTML exceeds 64KB`);
    console.log(`ok ${route}: inline JS ${inline} bytes; brotli HTML ${brotliCompressSync(html).length} bytes`);
  }
  assert.equal((await fetch(base + '/w/perf-hidden')).status, 404);
  assert.equal((await fetch(base + '/w/perf-draft')).status, 404);
  const sample = { page: 'home', device: 'mobile', lcp: 900, cls: 0.01 };
  const send = (body: unknown, origin = base) => fetch(base + '/api/vitals', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const validSample = await send(sample);
  assert.equal(validSample.status, 204, await validSample.text());
  const histogram = await client.execute('SELECT metric, count FROM vital_histograms');
  assert.equal(histogram.rows.length, 2, 'HTTP acceptance durably records both metric buckets');
  assert.ok(histogram.rows.every(row => row.count === 1));
  for (const header of ['dnt', 'sec-gpc']) {
    assert.equal((await fetch(base + '/api/vitals', { method: 'POST', headers: { origin: base, [header]: '1' }, body: JSON.stringify(sample) })).status, 204);
  }
  assert.deepEqual((await client.execute('SELECT metric, count FROM vital_histograms')).rows, histogram.rows, 'opt-outs never persist metrics');
  assert.equal((await send(sample, 'https://foreign.invalid')).status, 403);
  assert.equal((await send({ ...sample, lcp: -1 })).status, 400);
  assert.equal((await send({ ...sample, page: '/private-title' })).status, 400);
  assert.equal((await send({ ...sample, filler: 'x'.repeat(600) })).status, 413);
  await client.execute('DROP TABLE vital_histograms');
  assert.equal((await send(sample)).status, 503, 'storage failure is not reported as collected or as bad input');
  await client.execute('DROP TABLE post_links');
  const recovered = await loadArticleDocument('perf-one', { anonId: null });
  assert.ok(recovered, 'core article still loads when neighbourhood reads fail');
  assert.equal(recovered.neighbourhood, null);
  console.log('ok incremental indexing, unchanged-post isolation, payloads and vitals validation');
} finally {
  server?.kill();
  client.close();
  // Windows may still hold the child's database; the OS temp directory owns it.
}
