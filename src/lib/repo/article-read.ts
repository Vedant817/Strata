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
import { runVerifiedBatch, type Db } from '../db';
import { posts, postVersions } from '../db/schema';
import { timed } from '../server-timing';
import {
  annotationRowsQuery,
  myReactionsForPostQuery,
  participantCountQuery,
  toReactionSet,
  voterKeyFor,
  type AnnotationRow,
} from './annotations';
import { postHighlightsQuery } from './highlights';
import {
  adjacentQueries,
  buildRevisionView,
  hydratePost,
  lastReceiptQuery,
  postBySlugQuery,
  previousVersionQuery,
  versionHistoryQuery,
  type PostWithBody,
  type RevisionView,
} from './posts';
import { isSavedQuery, memoryKeyFor } from './reader';
import { recommendationsQuery, toRecommendations, type RecommendationRow } from './recommend';
import type { Recommendation } from '../recommend';
import { assembleNeighbourhood, neighbourhoodStatements, type Neighbourhood } from './taxonomy';
import { mentionRowsQuery, toMentions, type Mention } from './webmentions';

export interface ArticleViewerState {
  lastSeen: { versionId: string; versionNumber: number; readAt: number } | null;
  isSaved: boolean;
  highlights: Array<{ postId: string; blockId: string; text: string; createdAt: number }>;
  myReactionSet: Set<string>;
  nextReads: Recommendation[];
}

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
  viewerState: ArticleViewerState | null;
}

function slugField(column: SQLWrapper, slug: string) {
  return sql`(select ${column} from ${posts} where ${posts.slug} = ${slug} limit 1)`;
}

export async function loadArticleDocument(
  slug: string,
  viewer: { anonId?: string | null; includeViewerState?: boolean },
): Promise<ArticleDocument | null> {
  return timed('article_data', async () => {
    const anonForNotes = viewer.anonId ?? null;
    const viewerAnon = viewer.includeViewerState && anonForNotes ? anonForNotes : null;
    const postId = slugField(posts.id, slug);
    const authorId = slugField(posts.authorId, slug);
    const publishedAt = slugField(posts.publishedAt, slug);
    const currentVersionId = slugField(posts.currentVersionId, slug);
    const currentNumber = sql`(
      select ${postVersions.versionNumber} from ${postVersions}
      where ${postVersions.id} = ${currentVersionId}
    )`;
    const buildBase = (db: Db) => {
      const [newer, older] = adjacentQueries(db, authorId, publishedAt, postId);
      const core = [
        postBySlugQuery(db, slug),
        previousVersionQuery(db, postId, currentNumber),
        versionHistoryQuery(db, postId),
        newer,
        older,
        mentionRowsQuery(db, postId),
        annotationRowsQuery(db, postId, { anonId: anonForNotes }),
        participantCountQuery(db, postId),
      ] as const;
      if (!viewerAnon) return core;
      return [
        ...core,
        lastReceiptQuery(db, viewerAnon, postId),
        isSavedQuery(db, memoryKeyFor(null, viewerAnon), postId),
        postHighlightsQuery(db, postId, viewerAnon, null),
        myReactionsForPostQuery(db, voterKeyFor(null, viewerAnon), postId),
        recommendationsQuery(db, viewerAnon, null, postId, postId),
      ] as const;
    };
    type BaseRows = Awaited<ReturnType<typeof runCore>>;
    const runCore = () => runVerifiedBatch((db) => buildBase(db));

    const toDocument = (
      rows: BaseRows,
      graphInputs: {
        linkRows: Awaited<ReturnType<typeof neighbourhoodStatements>>[0] extends PromiseLike<infer L> ? L : never;
        forkRows: Awaited<ReturnType<typeof neighbourhoodStatements>>[1] extends PromiseLike<infer F> ? F : never;
        graphRows: Awaited<ReturnType<typeof neighbourhoodStatements>>[2] extends PromiseLike<infer G> ? G : never;
      } | null,
    ): ArticleDocument | null => {
      const [
        postRows,
        previousRows,
        versions,
        newerRows,
        olderRows,
        mentionRows,
        noteRows,
        participantRows,
      ] = rows;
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
      let viewerState: ArticleViewerState | null = null;
      if (viewerAnon && rows.length >= 13) {
        const lastSeenRows = rows[8] as Array<{ versionId: string; versionNumber: number; readAt: number }>;
        const savedRows = rows[9] as Array<{ saverKey: string }>;
        const highlightRows = rows[10] as Array<{ postId: string; blockId: string; text: string; createdAt: number }>;
        const reactionRows = rows[11] as Array<{ annotationId: string; kind: string }>;
        const recommendRows = rows[12] as RecommendationRow[];
        const lastSeen = lastSeenRows[0] ?? null;
        viewerState = {
          lastSeen,
          isSaved: savedRows.length > 0,
          highlights: highlightRows,
          myReactionSet: toReactionSet(reactionRows),
          nextReads: lastSeen ? toRecommendations(recommendRows) : [],
        };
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
        viewerState,
      };
    };

    try {
      const res = await runVerifiedBatch((db) => {
        const [links, forks, nodes] = neighbourhoodStatements(db, postId);
        return [...buildBase(db), links, forks, nodes] as const;
      });
      const baseLen = viewerAnon ? 13 : 8;
      const baseRows = res.slice(0, baseLen) as unknown as BaseRows;
      const [linkRows, forkRows, graphRows] = res.slice(baseLen) as [
        Awaited<ReturnType<typeof neighbourhoodStatements>>[0] extends PromiseLike<infer L> ? L : never,
        Awaited<ReturnType<typeof neighbourhoodStatements>>[1] extends PromiseLike<infer F> ? F : never,
        Awaited<ReturnType<typeof neighbourhoodStatements>>[2] extends PromiseLike<infer G> ? G : never,
      ];
      return toDocument(baseRows, { linkRows, forkRows, graphRows });
    } catch {
      /* Neighbourhood reads are optional; retry only the base article reads
         so a graph query error renders the article without the diagram. */
      return toDocument(await runCore(), null);
    }
  });
}
