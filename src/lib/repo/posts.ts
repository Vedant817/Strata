/**
 * Post repository: reading, versioning, and the materialised block index.
 *
 * Every query funnels through `readyDb()` so migrations are guaranteed to have
 * run. Diffs are always computed from stored versions and never persisted —
 * a stored diff is a diff that will be wrong after the next schema change.
 */

import { and, asc, count, desc, eq, getTableColumns, inArray, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { readyDb, type Db } from '../db';
import {
  annotationReactions,
  annotations,
  asks,
  blocks,
  postLinks,
  postVersions,
  posts,
  readEvents,
  readReceipts,
  topics,
  users,
} from '../db/schema';
import {
  blockToPlainText,
  countWords,
  headingPaths,
  parseBody,
  serializeBody,
  type Block,
} from '../blocks';
import { diffBlocks, type DiffEntry } from '../diff';
import { nanoid } from '../ids';
import { rebuildSearchIndex } from './search';

export type PostWithMeta = typeof posts.$inferSelect & {
  authorHandle: string;
  authorName: string;
  topicName: string | null;
  versionCount: number;
  annotationTotal: number;
  readingMinutes: number;
};

export interface PostWithBody extends PostWithMeta {
  version: typeof postVersions.$inferSelect;
  blocks: Block[];
}

/** Published unlisted links are readable; private posts and drafts require their author. */
export function canReadPost(post: { publishedAt: number | null; visibility: string; authorId: string }, userId: string | null): boolean {
  return post.authorId === userId || (post.publishedAt !== null && post.visibility !== 'private');
}

const annotationTotal = sql<number>`(
  select count(*) from ${annotations}
  where ${annotations.postId} = ${posts.id}
    and ${annotations.status} = 'visible'
    and ${annotations.isPrivate} = 0
)`;

const versionCount = sql<number>`(
  select count(*) from ${postVersions} where ${postVersions.postId} = ${posts.id}
)`;

const minutes = sql<number>`max(1, round((length(${postVersions.body}) / 4.6) / 220))`;

const baseSelect = {
  authorHandle: users.handle,
  authorName: users.displayName,
  topicName: topics.name,
  versionCount,
  annotationTotal,
  readingMinutes: minutes,
};

type PostRow = {
  post: typeof posts.$inferSelect;
  version: typeof postVersions.$inferSelect;
  authorHandle: string;
  authorName: string;
  topicName: string | null;
  versionCount: number;
  annotationTotal: number;
  readingMinutes: number;
};

/** The joined post row, parsed once. Shared by single-post reads and the article batch. */
export function hydratePost(row: PostRow | undefined): PostWithBody | null {
  if (!row) return null;
  const { post, ...rest } = row;
  return { ...post, ...rest, blocks: parseBody(row.version.body) };
}

function postSelect(database: Db) {
  return database
    .select({ post: posts, version: postVersions, ...baseSelect })
    .from(posts)
    .innerJoin(users, eq(posts.authorId, users.id))
    .leftJoin(topics, eq(posts.topicId, topics.id))
    .innerJoin(postVersions, eq(posts.currentVersionId, postVersions.id));
}

export function postBySlugQuery(database: Db, slug: string) {
  return postSelect(database).where(eq(posts.slug, slug)).limit(1);
}

export async function getPostBySlug(slug: string): Promise<PostWithBody | null> {
  const database = await readyDb();
  const rows = await postBySlugQuery(database, slug);
  return hydratePost(rows[0]);
}

export async function getPostById(id: string): Promise<PostWithBody | null> {
  const database = await readyDb();
  const rows = await postSelect(database).where(eq(posts.id, id)).limit(1);
  return hydratePost(rows[0]);
}

export interface ListOptions {
  status?: Array<typeof posts.$inferSelect['status']>;
  topicId?: string;
  authorId?: string;
  limit?: number;
  offset?: number;
  includeUnpublished?: boolean;
}

export async function listPosts(options: ListOptions = {}): Promise<PostWithMeta[]> {
  const database = await readyDb();
  const { limit = 50, offset = 0 } = options;
  const statuses = options.status ?? ['seedling', 'budding', 'evergreen'];

  const conditions = [inArray(posts.status, statuses), eq(posts.visibility, 'public')];
  if (!options.includeUnpublished) conditions.push(sql`${posts.publishedAt} is not null`);
  if (options.topicId) conditions.push(eq(posts.topicId, options.topicId));
  if (options.authorId) conditions.push(eq(posts.authorId, options.authorId));

  const rows = await database
    .select({ ...getTableColumns(posts), ...baseSelect })
    .from(posts)
    .innerJoin(users, eq(posts.authorId, users.id))
    .leftJoin(topics, eq(posts.topicId, topics.id))
    .innerJoin(postVersions, eq(posts.currentVersionId, postVersions.id))
    .where(and(...conditions))
    .orderBy(desc(posts.publishedAt), desc(posts.updatedAt))
    .limit(limit)
    .offset(offset);
  return rows as PostWithMeta[];
}

export async function countPosts(options: ListOptions = {}): Promise<number> {
  const database = await readyDb();
  const statuses = options.status ?? ['seedling', 'budding', 'evergreen'];
  const conditions = [inArray(posts.status, statuses), eq(posts.visibility, 'public')];
  if (!options.includeUnpublished) conditions.push(sql`${posts.publishedAt} is not null`);
  if (options.topicId) conditions.push(eq(posts.topicId, options.topicId));
  if (options.authorId) conditions.push(eq(posts.authorId, options.authorId));
  const [row] = await database
    .select({ n: count() })
    .from(posts)
    .where(and(...conditions));
  return row?.n ?? 0;
}

export async function getVersions(postId: string) {
  const database = await readyDb();
  return database
    .select()
    .from(postVersions)
    .where(eq(postVersions.postId, postId))
    .orderBy(desc(postVersions.versionNumber));
}

/** Version metadata without historical body blobs, for article headers/logs. */
export function versionHistoryQuery(database: Db, postId: SQL) {
  return database
    .select({
      id: postVersions.id,
      versionNumber: postVersions.versionNumber,
      changeSummary: postVersions.changeSummary,
      createdAt: postVersions.createdAt,
      isMajor: postVersions.isMajor,
    })
    .from(postVersions)
    .where(sql`${postVersions.postId} = ${postId}`)
    .orderBy(desc(postVersions.versionNumber));
}

export async function getVersionHistory(postId: string) {
  const database = await readyDb();
  return versionHistoryQuery(database, sql`${postId}`);
}

export async function getVersionByNumber(postId: string, versionNumber: number) {
  const database = await readyDb();
  const rows = await database
    .select()
    .from(postVersions)
    .where(and(eq(postVersions.postId, postId), eq(postVersions.versionNumber, versionNumber)))
    .limit(1);
  return rows[0] ?? null;
}

/** The version immediately before `versionNumber`, used as the diff base. */
export function previousVersionQuery(database: Db, postId: SQL, versionNumber: SQL) {
  return database
    .select()
    .from(postVersions)
    .where(and(sql`${postVersions.postId} = ${postId}`, sql`${postVersions.versionNumber} < ${versionNumber}`))
    .orderBy(desc(postVersions.versionNumber))
    .limit(1);
}

export async function getPreviousVersion(postId: string, versionNumber: number) {
  const database = await readyDb();
  const rows = await previousVersionQuery(database, sql`${postId}`, sql`${versionNumber}`);
  return rows[0] ?? null;
}

export interface RevisionView {
  current: typeof postVersions.$inferSelect;
  compared: typeof postVersions.$inferSelect | null;
  diff: DiffEntry[];
}

export function buildRevisionView(
  current: typeof postVersions.$inferSelect,
  compared: typeof postVersions.$inferSelect | null,
  currentBlocks?: Block[],
): RevisionView {
  return {
    current,
    compared,
    diff: compared ? diffBlocks(parseBody(compared.body), currentBlocks ?? parseBody(current.body)) : [],
  };
}

export async function getRevisionView(
  postId: string,
  versionNumber?: number,
  knownPost?: PostWithBody | null,
): Promise<RevisionView | null> {
  const target = versionNumber
    ? await getVersionByNumber(postId, versionNumber)
    : knownPost?.version ?? (await getPostById(postId))?.version ?? null;
  if (!target) return null;

  const previous = await getPreviousVersion(postId, target.versionNumber);
  return buildRevisionView(
    target,
    previous,
    !versionNumber && knownPost ? knownPost.blocks : undefined,
  );
}

/** Newer and older public posts by the same author. `postId` may be a slug subquery. */
export function adjacentQueries(database: Db, authorId: SQL, publishedAt: SQL, postId: SQL) {
  const side = (comparison: SQL, order: SQL[]) =>
    database
      .select({ slug: posts.slug, title: posts.title })
      .from(posts)
      .where(
        and(
          sql`${posts.authorId} = ${authorId}`,
          eq(posts.visibility, 'public'),
          sql`${posts.id} != ${postId}`,
          comparison,
        ),
      )
      .orderBy(...order)
      .limit(1);
  return [
    side(sql`${posts.publishedAt} > ${publishedAt}`, [asc(posts.publishedAt)]),
    side(sql`${posts.publishedAt} < ${publishedAt}`, [desc(posts.publishedAt)]),
  ] as const;
}

export async function getAdjacent(postId: string, knownPost?: PostWithBody | null) {
  const database = await readyDb();
  const post = knownPost ?? (await getPostById(postId));
  if (!post?.publishedAt) return { newer: null, older: null };

  const [newerQuery, olderQuery] = adjacentQueries(
    database,
    sql`${post.authorId}`,
    sql`${post.publishedAt}`,
    sql`${postId}`,
  );
  const [[newer], [older]] = await Promise.all([newerQuery, olderQuery]);

  return { newer: newer ?? null, older: older ?? null };
}

/* -------------------------------------------------------------------------- */
/* Writes                                                                     */
/* -------------------------------------------------------------------------- */

/** Materialise the searchable/diffable block index for one version. */
async function materialize(versionId: string, postId: string, doc: Block[]): Promise<void> {
  const database = await readyDb();
  const paths = headingPaths(doc);
  const rows = doc.map((block, ordinal) => ({
    id: nanoid(),
    postId,
    versionId,
    blockId: block.id,
    ordinal,
    type: block.type,
    layer: block.layer,
    text: blockToPlainText(block),
    headingPath: paths.get(block.id) ?? '',
    wordCount: countWords(blockToPlainText(block)),
  }));
  if (rows.length === 0) return;
  await database.insert(blocks).values(rows);
}

export interface CreatePostInput {
  slug: string;
  title: string;
  dek?: string;
  authorId: string;
  body: Block[];
  status?: typeof posts.$inferSelect['status'];
  topicId?: string;
  seriesId?: string;
  publishedAt?: number;
  draft?: boolean;
  visibility?: typeof posts.$inferSelect['visibility'];
  seoDescription?: string;
  /** Where this post lived before it was imported, so inbound links keep
   *  resolving to something truthful. */
  originalUrl?: string;
  changeSummary?: string;
  isMajor?: boolean;
  forkedFromId?: string;
}

export async function createPost(input: CreatePostInput) {
  const database = await readyDb();
  const now = Date.now();
  const postId = nanoid();
  const versionId = nanoid();
  const status = input.status ?? 'seedling';
  const isPublished = !input.draft && (status !== 'seedling' || input.publishedAt !== undefined);

  await database.insert(posts).values({
    id: postId,
    slug: input.slug,
    title: input.title,
    dek: input.dek ?? '',
    authorId: input.authorId,
    status,
    visibility: input.visibility ?? (isPublished ? 'public' : 'unlisted'),
    currentVersionId: versionId,
    publishedAt: isPublished ? (input.publishedAt ?? now) : null,
    createdAt: now,
    updatedAt: now,
    lastReviewedAt: now,
    topicId: input.topicId ?? null,
    seriesId: input.seriesId ?? null,
    seoDescription: input.seoDescription ?? input.dek ?? '',
    forkedFromId: input.forkedFromId ?? null,
    originalUrl: input.originalUrl ?? null,
  });

  await database.insert(postVersions).values({
    id: versionId,
    postId,
    versionNumber: 1,
    body: serializeBody(input.body),
    changeSummary: input.changeSummary ?? 'First published version.',
    authorId: input.authorId,
    createdAt: now,
    isMajor: input.isMajor ?? true,
  });

  await materialize(versionId, postId, input.body);

  if (input.forkedFromId) {
    await database
      .insert(postLinks)
      .values({ fromPostId: postId, toPostId: input.forkedFromId, type: 'fork_of' })
      .onConflictDoNothing();
  }

  // The search index is a projection of the current version, so it refreshes
  // on every publish rather than on a timer that can serve stale results.
  await rebuildSearchIndex(postId);

  return { postId, versionId };
}

export interface RevisionInput {
  postId: string;
  authorId: string;
  body: Block[];
  changeSummary: string;
  isMajor?: boolean;
  /** Optional lifecycle transition applied alongside the revision. */
  status?: typeof posts.$inferSelect['status'];
}

export async function publishRevision(input: RevisionInput) {
  const database = await readyDb();
  const versions = await getVersions(input.postId);
  const nextNumber = (versions[0]?.versionNumber ?? 0) + 1;
  const versionId = nanoid();
  const now = Date.now();

  await database.insert(postVersions).values({
    id: versionId,
    postId: input.postId,
    versionNumber: nextNumber,
    body: serializeBody(input.body),
    changeSummary: input.changeSummary,
    authorId: input.authorId,
    createdAt: now,
    isMajor: input.isMajor ?? false,
  });

  await materialize(versionId, input.postId, input.body);

  const existing = await getPostById(input.postId);
  const firstPublish = !existing?.publishedAt;

  await database
    .update(posts)
    .set({
      currentVersionId: versionId,
      updatedAt: now,
      lastReviewedAt: input.status ? now : existing?.lastReviewedAt ?? now,
      status: input.status ?? existing?.status ?? 'seedling',
      visibility: firstPublish ? 'public' : (existing?.visibility ?? 'public'),
      publishedAt: firstPublish ? now : existing?.publishedAt,
    })
    .where(eq(posts.id, input.postId));

  await rebuildSearchIndex(input.postId);

  return { versionId, versionNumber: nextNumber };
}

/**
 * The maintenance heartbeat: the author looked at this post and it still
 * stands (optionally graduating it a lifecycle state). Staleness is a nudge,
 * never a shame badge — but a nudge needs a way to be answered, and this is
 * it. Separate from publishing a revision because "still true" is the most
 * common and most valuable review outcome, and it should not require inventing
 * a change.
 */
export async function markReviewed(
  postId: string,
  authorId: string,
  status?: typeof posts.$inferSelect['status'],
): Promise<boolean> {
  const database = await readyDb();
  const [own] = await database
    .select({ id: posts.id })
    .from(posts)
    .where(and(eq(posts.id, postId), eq(posts.authorId, authorId)))
    .limit(1);
  if (!own) return false;
  await database
    .update(posts)
    .set({ lastReviewedAt: Date.now(), updatedAt: Date.now(), ...(status ? { status } : {}) })
    .where(eq(posts.id, postId));
  return true;
}

/**
 * Fork a post into your own seedling.
 *
 * The fork starts as a copy of the ancestor's current blocks with fresh ids —
 * shared ids would tangle the two posts' annotation anchors — and inherits
 * the ancestor's outbound links, so lineage compounds rather than resets. The
 * `fork_of` edge makes the chain traversable in both directions.
 */
export async function forkPost(postId: string, authorId: string) {
  const database = await readyDb();
  const ancestor = await getPostById(postId);
  if (!ancestor || ancestor.visibility !== 'public' || !ancestor.publishedAt) {
    return { ok: false as const, error: 'That post cannot be forked.' };
  }
  const body = ancestor.blocks.map((b) => ({ ...b, id: nanoid() }));
  const slug = `${ancestor.slug}-fork-${nanoid().slice(0, 6)}`;

  const created = await createPost({
    slug,
    title: `Fork of ${ancestor.title}`,
    dek: ancestor.dek,
    authorId,
    body,
    status: 'seedling',
    changeSummary: `Forked from "${ancestor.title}".`,
    forkedFromId: ancestor.id,
  });

  const outbound = await database
    .select()
    .from(postLinks)
    .where(eq(postLinks.fromPostId, ancestor.id));
  for (const link of outbound) {
    if (link.toPostId === ancestor.id) continue;
    // A fork_of edge names *this* fork's ancestor, not the grandparent's —
    // the new post gets exactly one, pointing at the post it was cut from.
    if (link.type === 'fork_of') continue;
    await addLink(created.postId, link.toPostId, link.type);
  }
  return { ok: true as const, postId: created.postId, slug };
}

/* -------------------------------------------------------------------------- */
/* Reader memory                                                              */
/* -------------------------------------------------------------------------- */

export function lastReceiptQuery(database: Db, anonId: string, postId: SQLWrapper | string) {
  return database
    .select({
      versionId: readReceipts.versionId,
      versionNumber: postVersions.versionNumber,
      readAt: readReceipts.readAt,
    })
    .from(readReceipts)
    .innerJoin(postVersions, eq(readReceipts.versionId, postVersions.id))
    .where(and(sql`${readReceipts.postId} = ${postId}`, eq(readReceipts.anonId, anonId)))
    .orderBy(desc(readReceipts.readAt))
    .limit(1);
}

export async function getLastReceipt(anonId: string, postId: string) {
  const database = await readyDb();
  const rows = await lastReceiptQuery(database, anonId, postId);
  return rows[0] ?? null;
}

const RECEIPT_WINDOW_MS = 20 * 60 * 1000;

async function hasRecentReceipt(
  anonId: string,
  postId: string,
  versionId: string,
  now: number,
): Promise<boolean> {
  const latest = await getLastReceipt(anonId, postId);
  return Boolean(latest?.versionId === versionId && now - latest.readAt < RECEIPT_WINDOW_MS);
}

export async function recordRead(args: {
  postId: string;
  versionId: string;
  anonId: string;
  userId?: string | null;
}) {
  const database = await readyDb();
  const now = Date.now();
  if (await hasRecentReceipt(args.anonId, args.postId, args.versionId, now)) return;

  // The impression is the denominator for every drop-off number a writer ever
  // sees. Without it recorded on the server, the reach beacon below has
  // nothing to be a fraction of.
  await database.batch([
    database
      .insert(readReceipts)
      .values({ id: nanoid(), postId: args.postId, versionId: args.versionId, anonId: args.anonId, userId: args.userId ?? null, readAt: now }),
    database.insert(readEvents).values({
      id: nanoid(),
      postId: args.postId,
      blockId: null,
      userId: args.userId ?? null,
      anonId: args.anonId,
      event: 'impression',
      createdAt: now,
    }),
  ]);
}

export async function recordArticleVisit(args: {
  postId: string;
  versionId: string;
  anonId: string;
  userId?: string | null;
}) {
  const database = await readyDb();
  const now = Date.now();
  const viewUpdate = database
    .update(posts)
    .set({ viewCount: sql`${posts.viewCount} + 1` })
    .where(eq(posts.id, args.postId));
  if (await hasRecentReceipt(args.anonId, args.postId, args.versionId, now)) {
    await viewUpdate;
    return;
  }
  await database.batch([
    database
      .insert(readReceipts)
      .values({ id: nanoid(), postId: args.postId, versionId: args.versionId, anonId: args.anonId, userId: args.userId ?? null, readAt: now }),
    database.insert(readEvents).values({
      id: nanoid(),
      postId: args.postId,
      blockId: null,
      userId: args.userId ?? null,
      anonId: args.anonId,
      event: 'impression',
      createdAt: now,
    }),
    viewUpdate,
  ]);
}

/** One row per block the reader actually reached, batched by the client. */
export async function recordReach(args: {
  postId: string;
  anonId: string;
  userId?: string | null;
  blockIds: string[];
}) {
  if (args.blockIds.length === 0) return 0;
  const database = await readyDb();
  const now = Date.now();
  const rows = args.blockIds.slice(0, 400).map((blockId) => ({
    id: nanoid(),
    postId: args.postId,
    blockId,
    userId: args.userId ?? null,
    anonId: args.anonId,
    event: 'reached' as const,
    positionRatio: null,
    createdAt: now,
  }));
  await database.insert(readEvents).values(rows);
  return rows.length;
}

export async function recordEvent(args: {
  postId: string;
  blockId?: string | null;
  anonId: string;
  userId?: string | null;
  event: 'impression' | 'dwell' | 'reached' | 'highlight' | 'ask' | 'rewind';
  dwellMs?: number;
  positionRatio?: number;
}) {
  const database = await readyDb();
  await database.insert(readEvents).values({
    id: nanoid(),
    postId: args.postId,
    blockId: args.blockId ?? null,
    anonId: args.anonId,
    userId: args.userId ?? null,
    event: args.event,
    dwellMs: args.dwellMs ?? null,
    positionRatio: args.positionRatio ?? null,
    createdAt: Date.now(),
  });
}

export async function incrementViews(postId: string) {
  const database = await readyDb();
  await database
    .update(posts)
    .set({ viewCount: sql`${posts.viewCount} + 1` })
    .where(eq(posts.id, postId));
}

/**
 * Forget everything we know about an anonymous reader. Exercise-able privacy.
 *
 * The test for this function is not "does it return 200" — it is "after it runs,
 * can any row anywhere still be traced back to this browser". An earlier version
 * deleted read receipts and read events and nothing else, while the page it was
 * reached from promised that *every* reading record had been deleted. Three
 * tables still carried the anon id: the reader's reactions, the questions they
 * had asked, and their own margin notes — the last of which stayed visible on the
 * article. A reader who clicked the most trustworthy link on the site and then
 * saw their own words still there has been told a falsehood by the surface that
 * looks most trustworthy on the site.
 *
 * So the rule is now: sever every link, and delete outright only what belongs to
 * the reader alone.
 *
 *   deleted  read receipts and read events — pure reading telemetry.
 *   deleted  this reader's own reactions. A reaction is a private act with
 *            nothing attached to it; the codebase already insists a highlight
 *            belongs to the reader and is never announced. Keeping it while
 *            claiming erasure contradicted that.
 *   severed  the anon id on their questions. The question itself stays, because
 *            it is the writer's signal — §9.5's confusion dashboard is built from
 *            it — but it no longer points at a browser, so it cannot be joined
 *            back to a person. Deleting the row would have destroyed the feature's
 *            whole reason to exist.
 *   kept     their notes. These are published words in a public margin and other
 *            readers may have replied to them; deleting them here would destroy
 *            other people's contributions without their consent. The note's own
 *            remove control is the right place to withdraw one, and the privacy
 *            page now says so instead of implying otherwise.
 */
export async function forgetReader(anonId: string) {
  const database = await readyDb();
  await database.delete(readReceipts).where(eq(readReceipts.anonId, anonId));
  await database.delete(readEvents).where(eq(readEvents.anonId, anonId));
  // `voterKeyFor` gives an anonymous reactor `a:{anonId}`, so the prefix is the
  // only thing separating "this browser" from a claimed user id (`u:{id}`).
  await database.delete(annotationReactions).where(eq(annotationReactions.voterKey, `a:${anonId}`));
  // Null rather than delete: keeps the writer-facing signal, drops the link.
  await database.update(asks).set({ anonId: null }).where(eq(asks.anonId, anonId));
}

/* -------------------------------------------------------------------------- */
/* Graph                                                                      */
/* -------------------------------------------------------------------------- */

export interface LinkedPost {
  slug: string;
  title: string;
  dek: string;
  type: 'cites' | 'extends' | 'contradicts' | 'fork_of' | 'mentions';
  direction: 'out' | 'in';
  publishedAt: number | null;
}

export async function getLinks(postId: string): Promise<LinkedPost[]> {
  const database = await readyDb();
  const outRows = await database
    .select({
      slug: posts.slug,
      title: posts.title,
      dek: posts.dek,
      type: postLinks.type,
      publishedAt: posts.publishedAt,
    })
    .from(postLinks)
    .innerJoin(posts, eq(postLinks.toPostId, posts.id))
    .where(eq(postLinks.fromPostId, postId));

  const inRows = await database
    .select({
      slug: posts.slug,
      title: posts.title,
      dek: posts.dek,
      type: postLinks.type,
      publishedAt: posts.publishedAt,
    })
    .from(postLinks)
    .innerJoin(posts, eq(postLinks.fromPostId, posts.id))
    .where(eq(postLinks.toPostId, postId));

  return [
    ...outRows.map((r) => ({ ...r, direction: 'out' as const })),
    ...inRows.map((r) => ({ ...r, direction: 'in' as const })),
  ];
}

export async function addLink(fromPostId: string, toPostId: string, type: 'cites' | 'extends' | 'contradicts' | 'mentions') {
  const database = await readyDb();
  await database.insert(postLinks).values({ fromPostId, toPostId, type }).onConflictDoNothing();
}

export interface LinkSuggestion {
  postId: string;
  slug: string;
  title: string;
  dek: string;
  shared: string[];
  /** TF-IDF overlap weight. Internal ranking only — never shown, because a
   *  number would imply a confidence the heuristic does not have. */
  score?: number;
}

/**
 * Back-catalog linking suggestions.
 *
 * A writer with ten posts cannot hold all pairwise connections in their head,
 * so old posts stay unlinked and the graph stays thin where it should be
 * dense. For each owned post, take significant terms from its title and dek,
 * match them against the post index, and exclude the post itself plus
 * everything already linked in either direction. What remains is a short list
 * of "did you mean to connect these?" — the writer still decides the type or
 * dismisses it, because only the writer knows whether shared vocabulary means
 * a real relationship or a coincidence.
 */
export async function suggestLinks(postId: string, authorId: string, limit = 5): Promise<LinkSuggestion[]> {
  const database = await readyDb();
  const { parseBody } = await import('../blocks');
  const { blockToPlainText } = await import('../blocks');

  const [own] = await database
    .select({ id: posts.id, body: postVersions.body })
    .from(posts)
    .innerJoin(postVersions, eq(posts.currentVersionId, postVersions.id))
    .where(and(eq(posts.id, postId), eq(posts.authorId, authorId)))
    .limit(1);
  if (!own) return [];

  /* Distinctive terms, not just frequent ones. "System" appears everywhere
     and suggests everything; "eviction" appears here and almost nowhere else,
     so a post containing it is probably actually related. Term frequency in
     this post times inverse frequency across the corpus, top eight. At five
     posts the corpus fits in memory without thinking about it. */
  const STOP = new Set(
    'about above after again against always among another around because become before behind being below between both during every first from further had having here however into itself just like made make many might more most much never often only other ought same should since some such than that their them then there these through under until want were what when where which while with within without would your this have will there their said each which how the and for are but not you all any can had her was one our out day get has him his how man new now old see two way who boy did its let put say she too use'.split(
      ' ',
    ),
  );
  const wordOf = (text: string) =>
    (text.toLowerCase().match(/[a-z][a-z'-]{4,}/g) ?? []).filter((w) => !STOP.has(w));

  const ownText = parseBody(own.body).map((b) => blockToPlainText(b)).join(' ');
  const ownCounts = new Map<string, number>();
  for (const w of wordOf(ownText)) ownCounts.set(w, (ownCounts.get(w) ?? 0) + 1);

  const others = await database
    .select({ id: posts.id, slug: posts.slug, title: posts.title, dek: posts.dek, body: postVersions.body })
    .from(posts)
    .innerJoin(postVersions, eq(posts.currentVersionId, postVersions.id))
    .where(and(eq(posts.visibility, 'public'), sql`${posts.publishedAt} is not null`));
  const docFreq = new Map<string, number>();
  const bodies = new Map<string, string>();
  const metaBySlug = new Map<string, { id: string; title: string; dek: string }>();
  for (const o of others) {
    metaBySlug.set(o.slug, { id: o.id, title: o.title, dek: o.dek });
    const text = parseBody(o.body).map((b) => blockToPlainText(b)).join(' ');
    bodies.set(o.slug, text);
    for (const w of new Set(wordOf(text))) docFreq.set(w, (docFreq.get(w) ?? 0) + 1);
  }

  const N = Math.max(1, others.length);
  const idf = new Map<string, number>();
  for (const [w, tf] of ownCounts) {
    void tf;
    idf.set(w, Math.log(1 + N / (docFreq.get(w) ?? 1)));
  }
  // Distinctive terms first, for display. But matching requires only weight:
  // one very distinctive shared word ("eviction", "p99") is a stronger signal
  // than three generic ones, and demanding two shared *distinctive* terms is
  // nearly contradictory — distinctive means rare elsewhere.
  const ranked = [...ownCounts.entries()]
    .map(([w, tf]) => ({ w, weight: tf * (idf.get(w) ?? 0) }))
    .sort((a, b) => b.weight - a.weight);
  const display = ranked.slice(0, 8).map((s) => s.w);
  const weights = new Map(ranked.map((s) => [s.w, s.weight]));
  if (display.length < 2) return [];

  const [outIds, inIds, [self]] = await Promise.all([
    database.select({ id: postLinks.toPostId }).from(postLinks).where(eq(postLinks.fromPostId, postId)),
    database.select({ id: postLinks.fromPostId }).from(postLinks).where(eq(postLinks.toPostId, postId)),
    database.select({ slug: posts.slug }).from(posts).where(eq(posts.id, postId)).limit(1),
  ]);
  const linkedIds = [...new Set([...outIds, ...inIds].map((r) => r.id))];
  const linkedSlugs = new Set<string>();
  if (linkedIds.length > 0) {
    const linkedRows = await database
      .select({ slug: posts.slug })
      .from(posts)
      .where(inArray(posts.id, linkedIds));
    for (const p of linkedRows) linkedSlugs.add(p.slug);
  }

  const out: LinkSuggestion[] = [];
  for (const o of others) {
    if (o.slug === self?.slug || linkedSlugs.has(o.slug)) continue;
    const words = wordOf(bodies.get(o.slug) ?? '');
    const shared = [...new Set(words.filter((w) => weights.has(w)))];
    const score = shared.reduce((n, w) => n + (weights.get(w) ?? 0), 0);
    // Roughly two average terms, or one very distinctive one. Below this the
    // "suggestions" are coincidences wearing a trench coat.
    if (score < 2.0) continue;
    shared.sort((a, b) => (weights.get(b) ?? 0) - (weights.get(a) ?? 0));
    const meta = metaBySlug.get(o.slug);
    if (!meta) continue;
    out.push({ postId: meta.id, slug: o.slug, title: meta.title, dek: meta.dek, shared: shared.slice(0, 4), score });
    if (out.length >= limit * 2) break;
  }
  out.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  return out.slice(0, limit);
}

export async function getLineage(postId: string) {
  const database = await readyDb();
  const ancestors: Array<{ depth: number; slug: string; title: string; dek: string }> = [];

  const [[self], descendants] = await Promise.all([
    database.select({ forkedFromId: posts.forkedFromId }).from(posts).where(eq(posts.id, postId)).limit(1),
    database
      .select({ slug: posts.slug, title: posts.title, dek: posts.dek, id: posts.id })
      .from(posts)
      .where(eq(posts.forkedFromId, postId))
      .limit(20),
  ]);

  let cursor: string | null = self?.forkedFromId ?? null;
  let depth = 0;
  while (cursor && depth < 12) {
    const parentRows = await database
      .select({ slug: posts.slug, title: posts.title, dek: posts.dek, forkedFromId: posts.forkedFromId })
      .from(posts)
      .where(eq(posts.id, cursor))
      .limit(1);
    const parent = parentRows[0];
    if (!parent) break;
    depth += 1;
    ancestors.unshift({ depth, slug: parent.slug, title: parent.title, dek: parent.dek });
    cursor = parent.forkedFromId;
  }

  return { ancestors, descendants };
}

/* -------------------------------------------------------------------------- */
/* Derived reading metrics                                                     */
/* -------------------------------------------------------------------------- */

export interface ReadingStats {
  blocks: Array<{ blockId: string; ordinal: number; reached: number; impressions: number }>;
  impressions: number;
  /** Cohort size. Below the suppression floor nothing is shown to writers. */
  cohort: number;
}

export async function getReadingStats(postId: string): Promise<ReadingStats> {
  const database = await readyDb();
  const rows = await database
    .select({
      blockId: blocks.blockId,
      ordinal: blocks.ordinal,
      reached: sql<number>`sum(case when ${readEvents.event} = 'reached' then 1 else 0 end)`,
      impressions: sql<number>`sum(case when ${readEvents.event} = 'impression' then 1 else 0 end)`,
    })
    .from(blocks)
    .leftJoin(
      readEvents,
      and(eq(readEvents.postId, postId), eq(readEvents.blockId, blocks.blockId)),
    )
    .where(
      and(
        eq(blocks.postId, postId),
        sql`${blocks.versionId} = (select current_version_id from ${posts} where id = ${postId})`,
      ),
    )
    .groupBy(blocks.blockId, blocks.ordinal)
    .orderBy(asc(blocks.ordinal));

  const [{ total }] = await database
    .select({ total: count() })
    .from(readEvents)
    .where(and(eq(readEvents.postId, postId), eq(readEvents.event, 'impression')));

  const [{ cohort }] = await database
    .select({ cohort: sql<number>`count(distinct ${readEvents.anonId})` })
    .from(readEvents)
    .where(eq(readEvents.postId, postId));

  return { blocks: rows, impressions: total ?? 0, cohort: cohort ?? 0 };
}
