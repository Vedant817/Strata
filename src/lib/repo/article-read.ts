/**
 * One anonymous article, one libsql HTTP call.
 *
 * The page used to wait for the slug lookup and then again for the revision,
 * history, neighbours, mentions, notes and graph. Those statements do not need
 * each other's results, and a batch cannot see them anyway, so each one finds
 * the post through a slug subquery. The signed-in path still refetches notes:
 * this call runs beside session resolution and therefore cannot see that
 * author's private notes.
 */

import { sql } from 'drizzle-orm';
import { parseBody } from '../blocks';
import { readyDb } from '../db';
import { posts, postVersions } from '../db/schema';
import { diffBlocks } from '../diff';
import { timed } from '../server-timing';
import {
  annotationRowsQuery,
  participantCountQuery,
  type AnnotationRow,
} from './annotations';
import {
  adjacentQueries,
  hydratePost,
  postBySlugQuery,
  previousVersionQuery,
  versionHistoryQuery,
  type PostWithBody,
  type RevisionView,
} from './posts';
import { assembleNeighbourhood, neighbourhoodStatements, type Neighbourhood } from './taxonomy';
import { mentionRowsQuery, toMentions, type Mention } from './webmentions';

export interface ArticleDocument {
  post: PostWithBody;
  view: RevisionView;
  versions: Awaited<ReturnType<typeof versionHistoryQuery>>;
  adjacent: {
    newer: { slug: string; title: string } | null;
    older: { slug: string; title: string } | null;
  };
  mentions: Mention[];
  /** Unresolved on purpose: the page maps them against the revision on screen. */
  noteRows: AnnotationRow[];
  participants: number;
  neighbourhood: Neighbourhood | null;
}

function idOfSlug(slug: string) {
  return sql`(select ${posts.id} from ${posts} where ${posts.slug} = ${slug} limit 1)`;
}

export async function loadArticleDocument(
  slug: string,
  viewer: { anonId?: string | null },
): Promise<ArticleDocument | null> {
  return timed('article_data', async () => {
    const database = await readyDb();
    const postId = idOfSlug(slug);
    const authorId = sql`(select ${posts.authorId} from ${posts} where ${posts.slug} = ${slug} limit 1)`;
    const publishedAt = sql`(select ${posts.publishedAt} from ${posts} where ${posts.slug} = ${slug} limit 1)`;
    const currentNumber = sql`(
      select ${postVersions.versionNumber} from ${postVersions}
      where ${postVersions.id} = (
        select ${posts.currentVersionId} from ${posts} where ${posts.slug} = ${slug} limit 1
      )
    )`;
    const [newer, older] = adjacentQueries(database, authorId, publishedAt, postId);
    const [links, forks, nodes] = neighbourhoodStatements(database, postId);
    const [
      postRows,
      previousRows,
      versions,
      newerRows,
      olderRows,
      mentionRows,
      noteRows,
      participantRows,
      linkRows,
      forkRows,
      graphRows,
    ] = await database.batch([
      postBySlugQuery(database, slug),
      previousVersionQuery(database, postId, currentNumber),
      versionHistoryQuery(database, postId),
      newer,
      older,
      mentionRowsQuery(database, postId),
      annotationRowsQuery(database, postId, { anonId: viewer.anonId ?? null, currentVersionId: '' }),
      participantCountQuery(database, postId),
      links,
      forks,
      nodes,
    ]);

    const post = hydratePost(postRows[0]);
    if (!post) return null;
    const previous = previousRows[0] ?? null;
    return {
      post,
      view: {
        current: post.version,
        compared: previous,
        diff: previous ? diffBlocks(parseBody(previous.body), post.blocks) : [],
      },
      versions,
      adjacent: { newer: newerRows[0] ?? null, older: olderRows[0] ?? null },
      mentions: toMentions(mentionRows),
      noteRows,
      participants: Number(participantRows[0]?.n ?? 0),
      neighbourhood: assembleNeighbourhood(post.id, linkRows, forkRows, graphRows),
    };
  });
}
