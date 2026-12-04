import { and, desc, eq, inArray, notInArray, or, sql, type SQLWrapper } from 'drizzle-orm';
import { readyDb, type Db } from '../db';
import { posts, postVersions, readReceipts } from '../db/schema';
import { pickThree, type Recommendation } from '../recommend';

const versionCount = sql<number>`(select count(*) from post_versions where post_versions.post_id = ${posts.id})`;
const readingMinutes = sql<number>`max(1, round((length(${postVersions.body}) / 4.6) / 220))`;

export function recommendationsQuery(
  database: Db,
  anonId: string,
  userId: string | null,
  excludePostId?: SQLWrapper | string,
  requireReceiptForPostId?: SQLWrapper | string,
) {
  const who = userId
    ? or(eq(readReceipts.anonId, anonId), eq(readReceipts.userId, userId))
    : eq(readReceipts.anonId, anonId);
  const alreadyRead = database
    .select({ postId: readReceipts.postId })
    .from(readReceipts)
    .where(who);

  return database
    .select({
      id: posts.id,
      slug: posts.slug,
      title: posts.title,
      dek: posts.dek,
      readingMinutes,
      versionCount,
    })
    .from(posts)
    .innerJoin(postVersions, eq(posts.currentVersionId, postVersions.id))
    .where(
      and(
        eq(posts.visibility, 'public'),
        inArray(posts.status, ['budding', 'evergreen']),
        excludePostId !== undefined ? sql`${posts.id} != ${excludePostId}` : sql`1=1`,
        requireReceiptForPostId !== undefined
          ? sql`exists (select 1 from ${readReceipts} where ${readReceipts.postId} = ${requireReceiptForPostId} and ${who})`
          : sql`1=1`,
        notInArray(posts.id, alreadyRead),
      ),
    )
    .orderBy(desc(posts.publishedAt));
}

export type RecommendationRow = Awaited<ReturnType<typeof recommendationsQuery>>[number];

export function toRecommendations(rows: RecommendationRow[]): Recommendation[] {
  return pickThree(
    rows.map((r) => ({
      id: r.id,
      slug: r.slug,
      title: r.title,
      dek: r.dek,
      readingMinutes: Number(r.readingMinutes) || 1,
      versionCount: Number(r.versionCount) || 1,
    })),
  );
}

/**
 * Three unread posts that fit the reader's just-demonstrated state.
 *
 * Selected explicitly rather than via `listPosts`, whose projection is
 * smaller than its advertised type — reading `id` off that would be
 * undefined at runtime while type-checking happily.
 */
export async function recommendAfterRead(
  anonId: string,
  userId: string | null,
  excludePostId?: string,
): Promise<Recommendation[]> {
  const database = await readyDb();
  const rows = await recommendationsQuery(database, anonId, userId, excludePostId);
  return toRecommendations(rows);
}
