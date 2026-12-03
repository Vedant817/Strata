/** Read-only repository probe: explicitly skip all migrations and read public data only. */
export {};
process.env.STRATA_SKIP_MIGRATE = '1';
const { getPostBySlug, getRevisionView, getVersionHistory, getAdjacent } = await import('../src/lib/repo/posts');
const { getNeighbourhood } = await import('../src/lib/repo/taxonomy');
const { countParticipants, listAnnotations, mapAnnotationRows } = await import('../src/lib/repo/annotations');
const { listMentions } = await import('../src/lib/repo/webmentions');
const { loadArticleDocument } = await import('../src/lib/repo/article-read');
const { blockToPlainText } = await import('../src/lib/blocks');
const { timed, withServerTiming } = await import('../src/lib/server-timing');
const { client } = await import('../src/lib/db');
try {
  /* Warm the client, then time a fresh lookup inside the split run. The
     batch pays for that post read; leaving it outside the split timer made
     the old path look faster than the work it actually does. Block texts stay
     outside both timers. */
  const control = await getPostBySlug('cache-invalidation-is-a-distributed-problem');
  if (!control || control.visibility !== 'public' || control.publishedAt === null) throw new Error('Public control article unavailable.');
  const blockTexts = new Map(control.blocks.map(block => [block.id, blockToPlainText(block)]));
  const measureSplit = () => withServerTiming(async () => {
    const post = await getPostBySlug(control.slug);
    if (!post) throw new Error('Public control article unavailable.');
    const [view, history, notes, graph, adjacent, mentions, participants] = await Promise.all([
      timed('revision', () => getRevisionView(post.id, undefined, post)),
      timed('history', () => getVersionHistory(post.id)),
      timed('notes', () => listAnnotations(post.id, blockTexts, { currentVersionId: post.version.id })),
      timed('graph', () => getNeighbourhood(post.id)),
      getAdjacent(post.id, post),
      listMentions(post.id),
      countParticipants(post.id),
    ]);
    return new Response(JSON.stringify({
      history: history.length,
      notes: notes.length,
      graphNodes: graph?.nodes.length ?? 0,
      graphEdges: graph?.edges.length ?? 0,
      newer: adjacent.newer?.slug ?? null,
      mentions: mentions.length,
      participants,
      diff: view?.diff.length ?? -1,
    }));
  });
  const measureBundled = () => withServerTiming(async () => {
    const doc = await loadArticleDocument(control.slug, { anonId: null });
    if (!doc) throw new Error('article batch returned no document');
    const notes = mapAnnotationRows(doc.noteRows, blockTexts, { currentVersionId: doc.post.version.id });
    return new Response(JSON.stringify({
      history: doc.versions.length,
      notes: notes.length,
      graphNodes: doc.neighbourhood?.nodes.length ?? 0,
      graphEdges: doc.neighbourhood?.edges.length ?? 0,
      newer: doc.adjacent.newer?.slug ?? null,
      mentions: doc.mentions.length,
      participants: doc.participants,
      diff: doc.view.diff.length,
    }));
  });
  for (let run = 1; run <= 3; run++) {
    const order = run % 2 === 1 ? (['split', 'bundled'] as const) : (['bundled', 'split'] as const);
    const split = order[0] === 'split' ? await measureSplit() : undefined;
    const bundled = await measureBundled();
    const splitFinal = split ?? await measureSplit();
    const splitCounts = await splitFinal.json();
    const bundleCounts = await bundled.json();
    if (JSON.stringify(splitCounts) !== JSON.stringify(bundleCounts)) {
      throw new Error(`batch diverged from split reads: ${JSON.stringify({ splitCounts, bundleCounts })}`);
    }
    console.log(JSON.stringify({
      run,
      order,
      split: splitFinal.headers.get('server-timing'),
      bundle: bundled.headers.get('server-timing'),
      counts: bundleCounts,
    }));
  }
} finally { client.close(); }
