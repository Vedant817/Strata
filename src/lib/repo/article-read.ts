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

import { sql, type SQLWrapper } from 'drizzle-orm';
import { readyDb } from '../db';
import { posts, postVersions } from '../db/schema';
import { timed } from '../server-timing';
import {
  annotationRowsQuery,
  participantCountQuery,
  type AnnotationRow,
} from './annotations';
import {
  adjacentQueries,
  buildRevisionView,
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

function slugField(column: SQLWrapper, slug: string) {
  return sql`(select ${column} from ${posts} where ${posts.slug} = ${slug} limit 1)`;
}

export async function loadArticleDocument(
  slug: string,
  viewer: { anonId?: string | null },
): Promise<ArticleDocument | null> {
  return timed('article_data', async () => {
    const database = await readyDb();
    const postId = slugField(posts.id, slug);
    const authorId = slugField(posts.authorId, slug);
    const publishedAt = slugField(posts.publishedAt, slug);
    const currentVersionId = slugField(posts.currentVersionId, slug);
    const currentNumber = sql`(
      select ${postVersions.versionNumber} from ${postVersions}
      where ${postVersions.id} = ${currentVersionId}
    )`;
    const buildCore = () => {
      const [newer, older] = adjacentQueries(database, authorId, publishedAt, postId);
      return [
        postBySlugQuery(database, slug),
        previousVersionQuery(database, postId, currentNumber),
        versionHistoryQuery(database, postId),
        newer,
        older,
        mentionRowsQuery(database, postId),
        annotationRowsQuery(database, postId, { anonId: viewer.anonId ?? null }),
        participantCountQuery(database, postId),
      ] as const;
    };
    const [links, forks, nodes] = neighbourhoodStatements(database, postId);
    const runCore = () => database.batch(buildCore());
    type CoreRows = Awaited<ReturnType<typeof runCore>>;

    const toDocument = (
      [
        postRows,
        previousRows,
        versions,
        newerRows,
        olderRows,
        mentionRows,
        noteRows,
        participantRows,
      ]: CoreRows,
      graphInputs: {
        linkRows: Awaited<typeof links>;
        forkRows: Awaited<typeof forks>;
        graphRows: Awaited<typeof nodes>;
      } | null,
    ): ArticleDocument | null => {
      const post = hydratePost(postRows[0]);
      if (!post) return null;
      const previous = previousRows[0] ?? null;
      let neighbourhood: Neighbourhood | null = null;
      if (graphInputs) {
        try {
          neighbourhood = assembleNeighbourhood(
            post.id,
            graphInputs.linkRows,
            graphInputs.forkRows,
            graphInputs.graphRows,
          );
        } catch {
          neighbourhood = null;
        }
      }
      return {
        post,
        view: buildRevisionView(post.version, previous, post.blocks),
        versions,
        adjacent: { newer: newerRows[0] ?? null, older: olderRows[0] ?? null },
        mentions: toMentions(mentionRows),
        noteRows,
        participants: Number(participantRows[0]?.n ?? 0),
        neighbourhood,
      };
    };

    try {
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
      ] = await database.batch([...buildCore(), links, forks, nodes]);
      return toDocument(
        [postRows, previousRows, versions, newerRows, olderRows, mentionRows, noteRows, participantRows],
        { linkRows, forkRows, graphRows },
      );
    } catch {
      /* Neighbourhood reads are optional; retry only the core article reads
         so a graph query error renders the article without the diagram. */
      return toDocument(await runCore(), null);
    }
  });
}
