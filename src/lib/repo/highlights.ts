import { and, desc, eq, isNull, or, sql, type SQLWrapper } from 'drizzle-orm';
import { readyDb, type Db } from '../db';
import { highlights, posts } from '../db/schema';
import { nanoid } from '../ids';

/**
 * Reader highlights.
 *
 * The table has existed since the first migration with no code behind it.
 * Highlights are a reader act with no social consequence: nobody is told, no
 * count is shown publicly, and the only place they surface is a writer's
 * "what got highlighted" list, aggregated to the block and never to the
 * person. That is the difference between a highlight and applause.
 *
 * Keyed by `u:<userId>` or `a:<anonId>` like every other reader memory, so
 * highlighting never asks for an account, and claiming keeps them.
 */
export function highlightKeyFor(authorId: string | null, anonId: string): string {
  return authorId ? `u:${authorId}` : `a:${anonId}`;
}

function ownedBy(key: string, userId: string | null) {
  const anonymous = and(isNull(highlights.userId), eq(highlights.anonId, key));
  return userId ? or(eq(highlights.userId, userId), anonymous) : anonymous;
}

export async function toggleHighlight(args: {
  postId: string;
  blockId: string;
  text: string;
  key: string;
  userId: string | null;
  anonId?: string;
}): Promise<boolean> {
  const database = await readyDb();
  const text = args.text.replace(/\s+/g, ' ').trim().slice(0, 600);
  const match = and(
    eq(highlights.postId, args.postId),
    eq(highlights.blockId, args.blockId),
    eq(highlights.text, text),
    ownedBy(args.anonId ? `a:${args.anonId}` : args.key, args.userId),
  );
  // One write transaction serializes competing toggles of the same quote.
  const toggle = () => database.transaction(async (tx) => {
    const existing = await tx
      .select({ id: highlights.id })
      .from(highlights)
      .where(match)
      .limit(1);

    if (existing.length > 0) {
      // Remove legacy duplicates of this quote too, without touching other spans.
      await tx.delete(highlights).where(match);
      return false;
    }
    await tx.insert(highlights).values({
      id: nanoid(),
      postId: args.postId,
      blockId: args.blockId,
      userId: args.userId,
      anonId: args.key,
      text,
    });
    return true;
  });
  // Local libsql reports a busy writer immediately rather than waiting for the
  // other transaction. Retry only lock contention, with a short bounded wait.
  for (let attempt = 0; ; attempt++) {
    try { return await toggle(); }
    catch (error) {
      let cause: unknown = error;
      let busy = false;
      while (cause && typeof cause === 'object') {
        if ('code' in cause && cause.code === 'SQLITE_BUSY') { busy = true; break; }
        cause = 'cause' in cause ? cause.cause : null;
      }
      if (!busy || attempt >= 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
}

export interface Hotspot {
  blockId: string;
  text: string;
  readers: number;
}

/** Aggregated per block, never per person. */
export async function getHighlights(postId: string, limit = 10): Promise<Hotspot[]> {  const database = await readyDb();
  const rows = await database
    .select({
      blockId: highlights.blockId,
      text: sql<string>`max(${highlights.text})`,
      readers: sql<number>`count(distinct coalesce(${highlights.userId}, ${highlights.anonId}))`,
    })
    .from(highlights)
    .where(eq(highlights.postId, postId))
    .groupBy(highlights.blockId)
    .orderBy(desc(sql`count(distinct coalesce(${highlights.userId}, ${highlights.anonId}))`))
    .limit(limit);
  return rows.map((r) => ({ blockId: r.blockId, text: r.text, readers: Number(r.readers) }));
}

/**
 * This reader's highlights on one post, with the block they belong to.
 *
 * `getMyHighlights` answers "what have I highlighted anywhere", which is what a
 * highlights page needs. This is the other half: the article has to paint those
 * same quotes back onto the text, and that requires the `blockId`, so it cannot
 * be derived from the cross-post list.
 */
export function postHighlightsQuery(
  database: Db,
  postId: SQLWrapper | string,
  anonId: string,
  userId: string | null,
) {
  const key = `a:${anonId}`;
  const who = ownedBy(key, userId);
  return database
    .select({
      postId: highlights.postId,
      blockId: highlights.blockId,
      text: highlights.text,
      createdAt: highlights.createdAt,
    })
    .from(highlights)
    .where(and(sql`${highlights.postId} = ${postId}`, who))
    .orderBy(desc(highlights.createdAt));
}

export async function getPostHighlights(
  postId: string,
  anonId: string,
  userId: string | null,
): Promise<{ postId: string; blockId: string; text: string; createdAt: number }[]> {
  const database = await readyDb();
  return postHighlightsQuery(database, postId, anonId, userId);
}

export interface ReaderHighlight {
  postId: string;
  postSlug: string;
  postTitle: string;
  /** Which block the span sits in, so a reader can remove one highlight
   *  without having to re-select the exact words it covers. */
  blockId: string;
  text: string;
  createdAt: number;
}

export async function getMyHighlights(
  anonId: string,
  userId: string | null,
  limit = 50,
): Promise<ReaderHighlight[]> {
  const database = await readyDb();
  const key = `a:${anonId}`;
  const who = ownedBy(key, userId);
  return database
    .select({
      postId: highlights.postId,
      postSlug: posts.slug,
      postTitle: posts.title,
      blockId: highlights.blockId,
      text: highlights.text,
      createdAt: highlights.createdAt,
    })
    .from(highlights)
    .innerJoin(posts, eq(highlights.postId, posts.id))
    .where(who)
    .orderBy(desc(highlights.createdAt))
    .limit(limit);
}
