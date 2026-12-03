import { and, asc, count, desc, eq, inArray, ne, or, sql, type SQL } from 'drizzle-orm';
import { readyDb, type Db } from '../db';
import {
  annotations,
  postLinks,
  posts,
  readingListItems,
  readingLists,
  listCollaborators,
  series,
  topics,
  users,
} from '../db/schema';
import type { Post } from '../db/schema';
import { nanoid } from '../ids';
import { canEdit as canEditList, isListCollaborator } from './collaborators';
import { canReadPost } from './posts';

const versionCount = sql<number>`(select count(*) from post_versions where post_versions.post_id = ${posts.id})`;
const annotationTotal = sql<number>`(
  select count(*) from ${annotations}
  where ${annotations.postId} = ${posts.id}
    and ${annotations.status} = 'visible' and ${annotations.isPrivate} = 0
)`;
/**
 * Reading time, as a correlated subquery against the post's current version.
 *
 * Written as a subquery rather than a join so it can be dropped into any
 * select that has `posts` in scope. An earlier version joined `post_versions`
 * and read `post_versions.body` directly, which failed in the two queries that
 * did not need the join. `v` is the only table inside the subquery, so there is
 * nothing for the outer reference to be ambiguous with.
 */
const readingMinutes = sql<number>`(
  select max(1, round((length(v.body) / 4.6) / 220))
  from post_versions v
  where v.id = posts.current_version_id
)`;

const baseSelect = {
  id: posts.id,
  slug: posts.slug,
  title: posts.title,
  dek: posts.dek,
  status: posts.status,
  publishedAt: posts.publishedAt,
  updatedAt: posts.updatedAt,
  createdAt: posts.createdAt,
  lastReviewedAt: posts.lastReviewedAt,
  topicId: posts.topicId,
  authorId: posts.authorId,
  annotationTotal,
  versionCount,
  readingMinutes,
  authorHandle: users.handle,
  authorName: users.displayName,
  topicName: topics.name,
  /* Selected alongside the name because every feed and every grouping needs to
     match on the stable slug, not on the display label — renaming a topic must
     not silently empty its feed. */
  topicSlug: topics.slug,
};

export type PostCard = Awaited<ReturnType<typeof listAll>>[number];

export async function listAll(options: { includeSeedlings?: boolean } = {}) {  const database = await readyDb();
  const statuses = options.includeSeedlings
    ? (['seedling', 'budding', 'evergreen', 'archived'] as const)
    : (['seedling', 'budding', 'evergreen'] as const);
  return database
    .select(baseSelect)
    .from(posts)
    .innerJoin(users, eq(posts.authorId, users.id))
    .leftJoin(topics, eq(posts.topicId, topics.id))
    .where(and(inArray(posts.status, [...statuses]), eq(posts.visibility, 'public'), sql`${posts.publishedAt} is not null`))
    .orderBy(desc(posts.publishedAt));
}

export async function listTopics() {
  const database = await readyDb();
  const rows = await database
    .select({
      id: topics.id,
      slug: topics.slug,
      name: topics.name,
      blurb: topics.blurb,
      total: sql<number>`(
        select count(*) from posts
        where posts.topic_id = "topics"."id" and posts.visibility = 'public' and posts.published_at is not null
      )`,
    })
    .from(topics)
    .orderBy(asc(topics.name));
  return rows;
}

export async function listAuthors() {
  const database = await readyDb();
  const rows = await database
    .select({
      id: users.id,
      handle: users.handle,
      displayName: users.displayName,
      bio: users.bio,
      // Qualified by hand: Drizzle renders an interpolated column as a bare
      // quoted name ("id"), which is ambiguous inside a subquery that also has
      // a `posts` in scope. SQLite refuses to guess.
      total: sql<number>`(
        select count(*) from posts
        where posts.author_id = "users"."id" and posts.visibility = 'public' and posts.published_at is not null
      )`,
      revisions: sql<number>`(
        select count(*) from post_versions pv
        join posts p on p.current_version_id = pv.id
        where p.author_id = "users"."id"
      )`,
    })
    .from(users)
    .where(sql`${users.role} in ('author', 'editor')`)
    .orderBy(asc(users.displayName));
  return rows;
}

export async function getAuthor(handle: string) {
  const database = await readyDb();
  const rows = await database
    .select()
    .from(users)
    .where(eq(users.handle, handle))
    .limit(1);
  return rows[0] ?? null;
}

export interface ListWithItems {
  id: string;
  slug: string;
  title: string;
  description: string;
  ownerHandle: string;
  ownerId: string;
  isPublic: boolean;
  hasShareLink: boolean;
  items: Array<{
    ordinal: number;
    note: string;
    post: {
      slug: string;
      title: string;
      dek: string;
      status: Post['status'];
      publishedAt: number | null;
      readingMinutes: number;
      authorName: string;
    };
  }>;
}

type Database = Awaited<ReturnType<typeof readyDb>>;

async function fetchPublicListItems(
  database: Database,
  listIds: string[],
): Promise<Map<string, ListWithItems['items']>> {
  const byList = new Map<string, ListWithItems['items']>();
  if (listIds.length === 0) return byList;

  const rows = await database
    .select({
      listId: readingListItems.listId,
      ordinal: readingListItems.ordinal,
      note: readingListItems.note,
      slug: posts.slug,
      title: posts.title,
      dek: posts.dek,
      status: posts.status,
      publishedAt: posts.publishedAt,
      readingMinutes: readingMinutes,
      authorName: users.displayName,
    })
    .from(readingListItems)
    .innerJoin(posts, eq(readingListItems.postId, posts.id))
    .innerJoin(users, eq(posts.authorId, users.id))
    .where(and(inArray(readingListItems.listId, listIds), eq(posts.visibility, 'public'), sql`${posts.publishedAt} is not null`))
    .orderBy(readingListItems.ordinal);

  for (const r of rows) {
    let items = byList.get(r.listId);
    if (!items) {
      items = [];
      byList.set(r.listId, items);
    }
    items.push({
      ordinal: r.ordinal,
      note: r.note,
      post: {
        slug: r.slug,
        title: r.title,
        dek: r.dek,
        status: r.status,
        publishedAt: r.publishedAt,
        readingMinutes: Number(r.readingMinutes ?? 1),
        authorName: r.authorName,
      },
    });
  }
  return byList;
}

export async function listReadingLists(): Promise<ListWithItems[]> {
  const database = await readyDb();
  const lists = await database
    .select({
      id: readingLists.id,
      slug: readingLists.slug,
      title: readingLists.title,
      description: readingLists.description,
      ownerHandle: users.handle,
      ownerId: readingLists.ownerId,
      isPublic: readingLists.isPublic,
      shareToken: readingLists.shareToken,
    })
    .from(readingLists)
    .innerJoin(users, eq(readingLists.ownerId, users.id))
    .where(eq(readingLists.isPublic, true))
    .orderBy(readingLists.createdAt);

  const itemsByList = await fetchPublicListItems(database, lists.map((l) => l.id));
  return lists.map((list) => ({
    ...list,
    isPublic: Boolean(list.isPublic),
    hasShareLink: Boolean(list.shareToken),
    items: itemsByList.get(list.id) ?? [],
  }));
}

/**
 * One list, with access control.
 *
 * Public lists open to everyone. A private list opens to exactly two parties:
 * its owner, and anyone holding the unguessable `?key=` link. Anything else
 * gets null — and the page answers 404, because confirming that a private
 * list *exists* would already leak that it does.
 */export async function getAccessibleList(
  slug: string,
  viewerUserId: string | null,
  key: string | null,
): Promise<ListWithItems | null> {
  const database = await readyDb();
  const [row] = await database
    .select({
      id: readingLists.id,
      slug: readingLists.slug,
      title: readingLists.title,
      description: readingLists.description,
      ownerHandle: users.handle,
      ownerId: readingLists.ownerId,
      isPublic: readingLists.isPublic,
      shareToken: readingLists.shareToken,
    })
    .from(readingLists)
    .innerJoin(users, eq(readingLists.ownerId, users.id))
    .where(eq(readingLists.slug, slug))
    .limit(1);
  if (!row) return null;

  const collaborator = viewerUserId
    ? await isListCollaborator(row.id, viewerUserId)
    : false;
  const allowed =
    row.isPublic ||
    (viewerUserId !== null && row.ownerId === viewerUserId) ||
    collaborator ||
    (key !== null && key !== '' && row.shareToken !== null && key === row.shareToken);
  if (!allowed) return null;

  const itemRows = await database
    .select({
      ordinal: readingListItems.ordinal,
      note: readingListItems.note,
      slug: posts.slug,
      title: posts.title,
      dek: posts.dek,
      status: posts.status,
      publishedAt: posts.publishedAt,
      readingMinutes,
      authorName: users.displayName,
    })
    .from(readingListItems)
    .innerJoin(posts, eq(readingListItems.postId, posts.id))
    .innerJoin(users, eq(posts.authorId, users.id))
    .where(and(eq(readingListItems.listId, row.id), or(
      and(ne(posts.visibility, 'private'), sql`${posts.publishedAt} is not null`),
      viewerUserId ? eq(posts.authorId, viewerUserId) : sql`0`,
    )))
    .orderBy(readingListItems.ordinal);

  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    ownerHandle: row.ownerHandle,
    ownerId: row.ownerId,
    isPublic: Boolean(row.isPublic),
    hasShareLink: Boolean(row.shareToken),
    items: itemRows.map((r) => ({
      ordinal: r.ordinal,
      note: r.note,
      post: {
        slug: r.slug,
        title: r.title,
        dek: r.dek,
        status: r.status,
        publishedAt: r.publishedAt,
        readingMinutes: Number(r.readingMinutes ?? 1),
        authorName: r.authorName,
      },
    })),
  };
}

export async function getReadingList(slug: string): Promise<ListWithItems | null> {
  const database = await readyDb();
  const [list] = await database
    .select({
      id: readingLists.id,
      slug: readingLists.slug,
      title: readingLists.title,
      description: readingLists.description,
      ownerHandle: users.handle,
      ownerId: readingLists.ownerId,
      isPublic: readingLists.isPublic,
      shareToken: readingLists.shareToken,
    })
    .from(readingLists)
    .innerJoin(users, eq(readingLists.ownerId, users.id))
    .where(and(eq(readingLists.isPublic, true), eq(readingLists.slug, slug)))
    .limit(1);
  if (!list) return null;

  const itemsByList = await fetchPublicListItems(database, [list.id]);
  return {
    ...list,
    isPublic: Boolean(list.isPublic),
    hasShareLink: Boolean(list.shareToken),
    items: itemsByList.get(list.id) ?? [],
  };
}

/**
 * The front page's whole read, in one libsql HTTP call.
 *
 * `listAll`, the start-here list, its items, the status counts and the topics
 * do not depend on each other. The list items find their list with a slug
 * subquery, because a batch cannot see another statement's result.
 */
export async function loadFrontPage(listSlug = 'start-here') {
  const database = await readyDb();
  const statuses = ['seedling', 'budding', 'evergreen'] as const;
  const listId = sql`(
    select ${readingLists.id} from ${readingLists}
    where ${readingLists.slug} = ${listSlug} and ${readingLists.isPublic} = 1
    limit 1
  )`;
  const [all, listRows, itemRows, countRows, topicRows] = await database.batch([
    database
      .select(baseSelect)
      .from(posts)
      .innerJoin(users, eq(posts.authorId, users.id))
      .leftJoin(topics, eq(posts.topicId, topics.id))
      .where(and(inArray(posts.status, [...statuses]), eq(posts.visibility, 'public'), sql`${posts.publishedAt} is not null`))
      .orderBy(desc(posts.publishedAt)),
    database
      .select({
        id: readingLists.id,
        slug: readingLists.slug,
        title: readingLists.title,
        description: readingLists.description,
        ownerHandle: users.handle,
        ownerId: readingLists.ownerId,
        isPublic: readingLists.isPublic,
        shareToken: readingLists.shareToken,
      })
      .from(readingLists)
      .innerJoin(users, eq(readingLists.ownerId, users.id))
      .where(and(eq(readingLists.isPublic, true), eq(readingLists.slug, listSlug)))
      .limit(1),
    database
      .select({
        listId: readingListItems.listId,
        ordinal: readingListItems.ordinal,
        note: readingListItems.note,
        slug: posts.slug,
        title: posts.title,
        dek: posts.dek,
        status: posts.status,
        publishedAt: posts.publishedAt,
        readingMinutes,
        authorName: users.displayName,
      })
      .from(readingListItems)
      .innerJoin(posts, eq(readingListItems.postId, posts.id))
      .innerJoin(users, eq(posts.authorId, users.id))
      .where(and(sql`${readingListItems.listId} = ${listId}`, eq(posts.visibility, 'public'), sql`${posts.publishedAt} is not null`))
      .orderBy(readingListItems.ordinal),
    database
      .select({ status: posts.status, n: count() })
      .from(posts)
      .where(and(eq(posts.visibility, 'public'), sql`${posts.publishedAt} is not null`))
      .groupBy(posts.status),
    database
      .select({
        id: topics.id,
        slug: topics.slug,
        name: topics.name,
        blurb: topics.blurb,
        total: sql<number>`(
          select count(*) from posts
          where posts.topic_id = "topics"."id" and posts.visibility = 'public' and posts.published_at is not null
        )`,
      })
      .from(topics)
      .orderBy(asc(topics.name)),
  ]);

  const list = listRows[0];
  const counts: Record<string, number> = { seedling: 0, budding: 0, evergreen: 0, archived: 0 };
  for (const row of countRows) counts[row.status] = row.n;
  return {
    all,
    topics: topicRows,
    counts,
    curated: list
      ? {
          ...list,
          isPublic: Boolean(list.isPublic),
          hasShareLink: Boolean(list.shareToken),
          items: itemRows.map((row) => ({
            ordinal: row.ordinal,
            note: row.note,
            post: {
              slug: row.slug,
              title: row.title,
              dek: row.dek,
              status: row.status,
              publishedAt: row.publishedAt,
              readingMinutes: Number(row.readingMinutes ?? 1),
              authorName: row.authorName,
            },
          })),
        }
      : null,
  };
}

/**
 * The whole graph: every post as a node, every declared link as an edge.
 *
 * Modelled from the start even though nothing rendered it until Phase 5, because
 * retrofitting a graph onto a pile of posts is the expensive way round.
 */
export interface GraphNode {
  id: string;
  slug: string;
  title: string;
  status: Post['status'];
  authorHandle: string;
  authorName: string;
  publishedAt: number | null;
  versionCount: number;
  forks: number;
}

export interface GraphEdge {
  from: string;
  to: string;
  type: 'cites' | 'extends' | 'contradicts' | 'fork_of' | 'mentions';
  /** Resolved for rendering; both ends are real post ids. */
  fromIndex: number;
  toIndex: number;
}

export async function getGraph(): Promise<{ nodes: GraphNode[]; edges: GraphEdge[] }> {
  const database = await readyDb();
  const postRows = await database
    .select({
      id: posts.id,
      slug: posts.slug,
      title: posts.title,
      status: posts.status,
      publishedAt: posts.publishedAt,
      authorHandle: users.handle,
      authorName: users.displayName,
      versionCount,
      forkedFromId: posts.forkedFromId,
    })
    .from(posts)
    .innerJoin(users, eq(posts.authorId, users.id))
    .where(and(eq(posts.visibility, 'public'), sql`${posts.publishedAt} is not null`))
    .orderBy(asc(posts.publishedAt));

  const linkRows = await database.select().from(postLinks);

  // Index by publication order, which is what the timeline axis means.
  const nodes: GraphNode[] = postRows.map((p) => ({
    id: p.id,
    slug: p.slug,
    title: p.title,
    status: p.status,
    authorHandle: p.authorHandle,
    authorName: p.authorName,
    publishedAt: p.publishedAt,
    versionCount: Number(p.versionCount ?? 1),
    forks: p.forkedFromId ? 1 : 0,
  }));

  const index = new Map(nodes.map((n, i) => [n.id, i]));

  const edges: GraphEdge[] = [];
  for (const l of linkRows) {
    const from = index.get(l.fromPostId);
    const to = index.get(l.toPostId);
    if (from === undefined || to === undefined) continue;
    edges.push({ from: l.fromPostId, to: l.toPostId, type: l.type, fromIndex: from, toIndex: to });
  }

  // Fork lineage counts too — a fork is an edge with credit attached.
  for (const n of nodes) {
    const parent = postRows.find((p) => p.id === n.id)?.forkedFromId;
    if (!parent) continue;
    const to = index.get(parent);
    if (to === undefined) continue;
    edges.push({ from: n.id, to: parent, type: 'fork_of', fromIndex: index.get(n.id)!, toIndex: to });
  }

  return { nodes, edges };
}

/**
 * One post's own neighbourhood: what it leans on, and what leans on it.
 *
 * The site-wide arc diagram answers "how does this writing connect". This
 * answers the question a reader actually arrives with, which is about one post:
 * *why should I believe this, and what does it disagree with?* A site-wide
 * figure is the wrong shape for that — the post you are reading is one row among
 * thirty, and its own arcs are the only ones you care about.
 *
 * Both directions, because they answer different questions and a reader wants
 * both: `leans on` is the evidence a claim rests on, and `is leaned on` is the
 * consequence of it.
 */
export interface Neighbourhood {
  node: GraphNode;
  /** Edges from this post to the ones it cites, extends, contradicts or forks. */
  leansOn: GraphEdge[];
  /** The reverse: posts that cite, extend, contradict or fork this one. */
  isLeanedOn: GraphEdge[];
  /** Both lists together, which is what the diagram draws. */
  edges: GraphEdge[];
  /** Every node involved, in publication order, for laying out the diagram. */
  nodes: GraphNode[];
}

/**
 * The three neighbourhood reads. `postId` may be a bound id or a slug subquery,
 * so the article page can run them in the same HTTP batch as the post lookup.
 */
export function neighbourhoodStatements(database: Db, postId: SQL) {
  // Resolve candidates in SQL so these three reads need one HTTP batch.
  const candidateIds = sql`(
    select ${postId}
    union select ${postLinks.fromPostId} from ${postLinks}
      where ${postLinks.fromPostId} = ${postId} or ${postLinks.toPostId} = ${postId}
    union select ${postLinks.toPostId} from ${postLinks}
      where ${postLinks.fromPostId} = ${postId} or ${postLinks.toPostId} = ${postId}
    union select ${posts.id} from ${posts}
      where ${posts.forkedFromId} = ${postId} and ${posts.visibility} = 'public' and ${posts.publishedAt} is not null
    union select ${posts.forkedFromId} from ${posts}
      where ${posts.id} = ${postId} and ${posts.visibility} = 'public' and ${posts.publishedAt} is not null
  )`;
  return [
    database
      .select()
      .from(postLinks)
      .where(or(sql`${postLinks.fromPostId} = ${postId}`, sql`${postLinks.toPostId} = ${postId}`)),
    database
      .select({ id: posts.id, forkedFromId: posts.forkedFromId })
      .from(posts)
      .where(
        and(
          eq(posts.visibility, 'public'),
          sql`${posts.publishedAt} is not null`,
          or(sql`${posts.id} = ${postId}`, sql`${posts.forkedFromId} = ${postId}`),
        ),
      ),
    database
      .select({
        id: posts.id,
        slug: posts.slug,
        title: posts.title,
        status: posts.status,
        publishedAt: posts.publishedAt,
        authorHandle: users.handle,
        authorName: users.displayName,
        versionCount,
        forkedFromId: posts.forkedFromId,
      })
      .from(posts)
      .innerJoin(users, eq(posts.authorId, users.id))
      .where(and(sql`${posts.id} in ${candidateIds}`, eq(posts.visibility, 'public'), sql`${posts.publishedAt} is not null`))
      .orderBy(asc(posts.publishedAt)),
  ] as const;
}

type NeighbourhoodRows = {
  [I in keyof ReturnType<typeof neighbourhoodStatements>]: Awaited<ReturnType<typeof neighbourhoodStatements>[I]>;
};

export function assembleNeighbourhood(
  postId: string,
  linkRows: NeighbourhoodRows[0],
  forkRows: NeighbourhoodRows[1],
  postRows: NeighbourhoodRows[2],
): Neighbourhood | null {
  const allCandidates: GraphNode[] = postRows.map((p) => ({
    id: p.id,
    slug: p.slug,
    title: p.title,
    status: p.status,
    authorHandle: p.authorHandle,
    authorName: p.authorName,
    publishedAt: p.publishedAt,
    versionCount: Number(p.versionCount ?? 1),
    forks: p.forkedFromId ? 1 : 0,
  }));

  const candidateSet = new Set(allCandidates.map((n) => n.id));
  if (!candidateSet.has(postId)) return null;

  const rawEdges: Array<{ from: string; to: string; type: GraphEdge['type'] }> = [];
  for (const l of linkRows) {
    if (!candidateSet.has(l.fromPostId) || !candidateSet.has(l.toPostId)) continue;
    rawEdges.push({ from: l.fromPostId, to: l.toPostId, type: l.type });
  }
  for (const f of forkRows) {
    if (!f.forkedFromId) continue;
    if ((f.id === postId || f.forkedFromId === postId) && candidateSet.has(f.id) && candidateSet.has(f.forkedFromId)) {
      rawEdges.push({ from: f.id, to: f.forkedFromId, type: 'fork_of' });
    }
  }

  const involvedIds = new Set<string>([postId]);
  for (const e of rawEdges) {
    involvedIds.add(e.from);
    involvedIds.add(e.to);
  }

  // Publication order, which is what the diagram's axis means, and it also
  // keeps the focal post in the middle of the timeline rather than wherever a
  // traversal happened to put it.
  const nodes = allCandidates.filter((n) => involvedIds.has(n.id));
  const self = nodes.find((n) => n.id === postId);
  if (!self) return null;

  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const edges: GraphEdge[] = rawEdges.map((e) => ({
    from: e.from,
    to: e.to,
    type: e.type,
    fromIndex: index.get(e.from)!,
    toIndex: index.get(e.to)!,
  }));
  const mine = edges.filter((e) => e.from === postId);
  const theirs = edges.filter((e) => e.to === postId);

  return {
    node: self,
    leansOn: mine,
    isLeanedOn: theirs,
    edges: [...mine, ...theirs],
    nodes,
  };
}

export async function getNeighbourhood(postId: string): Promise<Neighbourhood | null> {
  const database = await readyDb();
  const [linkRows, forkRows, postRows] = await database.batch(neighbourhoodStatements(database, sql`${postId}`));
  return assembleNeighbourhood(postId, linkRows, forkRows, postRows);
}

export async function getSeries() {
  const database = await readyDb();
  return database.select().from(series);
}

/** Status counts, for the front page. */
export async function getStatusCounts() {
  const database = await readyDb();
  const rows = await database
    .select({ status: posts.status, n: count() })
    .from(posts)
    .where(and(eq(posts.visibility, 'public'), sql`${posts.publishedAt} is not null`))
    .groupBy(posts.status);
  const out: Record<string, number> = { seedling: 0, budding: 0, evergreen: 0, archived: 0 };
  for (const r of rows) out[r.status] = r.n;
  return out;
}

/**
 * The thesis test. Share of a post's reads arriving at least 12 months after
 * publication. A conventional blog's post half-life is close to zero; if ours
 * is not materially better, the thesis is wrong (PLAN.md §10.8).
 */
export async function getHalfLife(postId: string, months = 12) {
  const database = await readyDb();
  const post = await database
    .select({ publishedAt: posts.publishedAt })
    .from(posts)
    .where(eq(posts.id, postId))
    .limit(1);
  const publishedAt = post[0]?.publishedAt;
  if (!publishedAt) return { total: 0, late: 0, share: 0 };

  const cutoff = publishedAt + months * 30 * 86_400_000;
  const rows = await database
    .select({
      total: sql<number>`count(*)`,
      late: sql<number>`sum(case when created_at >= ${cutoff} then 1 else 0 end)`,
    })
    .from(sql`read_events`)
    .where(eq(sql`read_events.post_id`, postId));
  const total = Number(rows[0]?.total ?? 0);
  const late = Number(rows[0]?.late ?? 0);
  return { total, late, share: total === 0 ? 0 : late / total };
}

/* -------------------------------------------------------------------------- */
/* List management                                                             */
/* -------------------------------------------------------------------------- */

function listSlugify(title: string): string {
  return (
    title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) ||
    'list'
  );
}

export async function createReadingList(
  ownerId: string,
  title: string,
  description: string,
  isPublic: boolean,
): Promise<{ ok: true; id: string; slug: string } | { ok: false; error: string }> {
  const clean = title.trim().slice(0, 120);
  if (clean.length < 3) return { ok: false, error: 'Name the list — at least three characters.' };
  const database = await readyDb();
  const slugBase = listSlugify(clean);
  let slug = slugBase;
  for (let attempt = 0; attempt < 10; attempt++) {
    const existing = await database
      .select({ id: readingLists.id })
      .from(readingLists)
      .where(eq(readingLists.slug, slug))
      .limit(1);
    if (existing.length === 0) break;
    slug = `${slugBase}-${nanoid().slice(0, 6)}`;
  }
  const id = nanoid();
  await database.insert(readingLists).values({
    id,
    ownerId,
    slug,
    title: clean,
    description: description.trim().slice(0, 500),
    isPublic,
  });
  return { ok: true, id, slug };
}

export async function setListVisibility(
  listId: string,
  ownerId: string,
  isPublic: boolean,
): Promise<boolean> {
  const database = await readyDb();
  const rows = await database
    .update(readingLists)
    .set({ isPublic })
    .where(and(eq(readingLists.id, listId), eq(readingLists.ownerId, ownerId)))
    .returning({ id: readingLists.id });
  return rows.length > 0;
}

/** Issue (or rotate) the share link. Returns the full `?key=` URL path. */
export async function rotateListShareToken(
  listId: string,
  ownerId: string,
): Promise<string | null> {
  const database = await readyDb();
  const token = `${nanoid()}${nanoid()}`;
  const rows = await database
    .update(readingLists)
    .set({ shareToken: token })
    .where(and(eq(readingLists.id, listId), eq(readingLists.ownerId, ownerId)))
    .returning({ id: readingLists.id });
  return rows.length > 0 ? token : null;
}

export async function revokeListShareToken(listId: string, ownerId: string): Promise<boolean> {  const database = await readyDb();
  const rows = await database
    .update(readingLists)
    .set({ shareToken: null })
    .where(and(eq(readingLists.id, listId), eq(readingLists.ownerId, ownerId)))
    .returning({ id: readingLists.id });
  return rows.length > 0;
}

export async function addListItem(
  listId: string,
  viewerUserId: string,
  postId: string,
  note: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const database = await readyDb();
  // An editor — the owner or a named collaborator — may shape the list. A
  // viewer, and a stranger, may not.
  if (!(await canEditList(listId, viewerUserId))) {
    return { ok: false, error: 'You do not have edit access to that list.' };
  }
  const [post] = await database
    .select({ id: posts.id, authorId: posts.authorId, visibility: posts.visibility, publishedAt: posts.publishedAt })
    .from(posts)
    .where(eq(posts.id, postId))
    .limit(1);
  if (!post) return { ok: false, error: 'That post does not exist.' };
  if (!canReadPost(post, viewerUserId)) return { ok: false, error: 'That post is not available.' };
  const existing = await database
    .select({ id: readingListItems.id })
    .from(readingListItems)
    .where(and(eq(readingListItems.listId, listId), eq(readingListItems.postId, postId)))
    .limit(1);
  if (existing.length > 0) return { ok: false, error: 'Already on that list.' };
  const [max] = await database
    .select({ m: sql<number>`coalesce(max(${readingListItems.ordinal}), -1)` })
    .from(readingListItems)
    .where(eq(readingListItems.listId, listId));
  await database.insert(readingListItems).values({
    id: nanoid(),
    listId,
    postId,
    ordinal: Number(max?.m ?? -1) + 1,
    note: note.trim().slice(0, 300),
  });
  return { ok: true };
}

export async function removeListItem(
  listId: string,
  viewerUserId: string,
  postSlug: string,
): Promise<boolean> {
  const database = await readyDb();
  if (!(await canEditList(listId, viewerUserId))) return false;
  const [post] = await database
    .select({ id: posts.id })
    .from(posts)
    .where(eq(posts.slug, postSlug))
    .limit(1);
  if (!post) return false;
  await database
    .delete(readingListItems)
    .where(and(eq(readingListItems.listId, listId), eq(readingListItems.postId, post.id)));
  return true;
}

/** The share token for display, owner only. Null when no link is issued. */
export async function getListShareToken(listId: string, ownerId: string): Promise<string | null> {
  const database = await readyDb();
  const [row] = await database
    .select({ shareToken: readingLists.shareToken })
    .from(readingLists)
    .where(and(eq(readingLists.id, listId), eq(readingLists.ownerId, ownerId)))
    .limit(1);
  return row?.shareToken ?? null;
}

/**
 * Every list this user can reach from Studio: the ones they own plus the ones
 * they were added to as a collaborator. Owned lists keep their management
 * controls; a collaborated list is marked so the UI can show the right thing
 * and hide the wrong one.
 */
export async function myReadingLists(ownerId: string) {
  const database = await readyDb();
  const lists = await database
    .select({
      id: readingLists.id,
      slug: readingLists.slug,
      title: readingLists.title,
      isPublic: readingLists.isPublic,
      hasShareLink: sql<boolean>`${readingLists.shareToken} is not null`,
      isOwner: sql<boolean>`true`,
    })
    .from(readingLists)
    .where(eq(readingLists.ownerId, ownerId))
    .orderBy(readingLists.createdAt);

  const shared = await database
    .select({
      id: readingLists.id,
      slug: readingLists.slug,
      title: readingLists.title,
      isPublic: readingLists.isPublic,
      hasShareLink: sql<boolean>`${readingLists.shareToken} is not null`,
      isOwner: sql<boolean>`false`,
    })
    .from(listCollaborators)
    .innerJoin(readingLists, eq(listCollaborators.listId, readingLists.id))
    .where(eq(listCollaborators.userId, ownerId))
    .orderBy(readingLists.createdAt);

  const all = [...lists, ...shared];
  const out = [];
  for (const list of all) {
    const [count] = await database
      .select({ n: sql<number>`count(*)` })
      .from(readingListItems)
      .where(eq(readingListItems.listId, list.id));
    out.push({ ...list, isPublic: Boolean(list.isPublic), hasShareLink: Boolean(list.hasShareLink), items: Number(count?.n ?? 0) });
  }
  return out;
}
