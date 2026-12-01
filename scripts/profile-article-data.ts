/** Read-only repository probe: explicitly skip all migrations and read public data only. */
export {};
process.env.STRATA_SKIP_MIGRATE = '1';
const { getPostBySlug, getRevisionView, getVersionHistory } = await import('../src/lib/repo/posts');
const { getNeighbourhood } = await import('../src/lib/repo/taxonomy');
const { listAnnotations } = await import('../src/lib/repo/annotations');
const { blockToPlainText } = await import('../src/lib/blocks');
const { timed, withServerTiming } = await import('../src/lib/server-timing');
const { client } = await import('../src/lib/db');
try {
  const post = await getPostBySlug('cache-invalidation-is-a-distributed-problem');
  if (!post || post.visibility !== 'public' || post.publishedAt === null) throw new Error('Public control article unavailable.');
  const blockTexts = new Map(post.blocks.map(block => [block.id, blockToPlainText(block)]));
  for (let run = 1; run <= 3; run++) {
    const response = await withServerTiming(async () => {
      const [, history, notes, graph] = await Promise.all([
        timed('revision', () => getRevisionView(post.id, undefined, post)),
        timed('history', () => getVersionHistory(post.id)),
        timed('notes', () => listAnnotations(post.id, blockTexts, { currentVersionId: post.version.id })),
        timed('graph', () => getNeighbourhood(post.id)),
      ]);
      return new Response(JSON.stringify({ history: history.length, notes: notes.length, graphNodes: graph?.nodes.length ?? 0, graphEdges: graph?.edges.length ?? 0 }));
    });
    console.log(JSON.stringify({ run, timing: response.headers.get('server-timing'), counts: await response.json() }));
  }
} finally { client.close(); }
