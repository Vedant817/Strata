import type { APIRoute } from 'astro';
import { and, eq } from 'drizzle-orm';
import { readyDb } from '../../lib/db';
import { blocks, postVersions, posts } from '../../lib/db/schema';
import { getIdentity } from '../../lib/repo/auth';
import { canReadPost, getPostById } from '../../lib/repo/posts';
import {
  createAnnotation,
  makeAnchor,
  resolveAnchor,
} from '../../lib/repo/annotations';
import { notifyMentions } from '../../lib/repo/notifications';
import { ANNOTATION_KINDS, type AnnotationKind } from '../../lib/db/schema';
import { renderedInlineText } from '../../lib/inline';

const MAX_BODY = 4000;

/** The plain text of one block within one version, or null if it is not there. */
async function blockTextFor(
  postId: string,
  versionId: string,
  blockId: string,
): Promise<string | null> {
  const database = await readyDb();
  const rows = await database
    .select({ text: blocks.text })
    .from(blocks)
    .innerJoin(postVersions, eq(blocks.versionId, postVersions.id))
    .innerJoin(posts, eq(postVersions.postId, posts.id))
    .where(
      and(
        eq(posts.id, postId),
        eq(postVersions.id, versionId),
        eq(blocks.blockId, blockId),
      ),
    )
    .limit(1);
  return rows[0]?.text ?? null;
}

function bad(message: string, status = 400): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function postOwns(authorId: string | null, postId: string): Promise<boolean> {
  if (!authorId) return false;
  const database = await readyDb();
  const rows = await database
    .select({ id: posts.id })
    .from(posts)
    .where(and(eq(posts.id, postId), eq(posts.authorId, authorId)))
    .limit(1);
  return rows.length > 0;
}

/**
 * Create a note. No account required — this is the whole point.
 *
 * The client sends the *selected text*, not character offsets. The rendered DOM
 * has already consumed its inline markup, so DOM offsets and source offsets do
 * not correspond, and a client-computed offset would be wrong the moment a
 * paragraph contained a code span. The quote-plus-context anchor resolves the
 * position server-side against the real block text, which is both correct and
 * the reason the anchor stores context at all.
 */
export const POST: APIRoute = async ({ request, cookies }) => {
  let payload: Record<string, unknown>;
  try {
    payload = await request.json();
  } catch {
    return bad('Expected a JSON body.');
  }

  const postId = typeof payload.postId === 'string' ? payload.postId : '';
  const versionId = typeof payload.versionId === 'string' ? payload.versionId : '';
  const blockId = typeof payload.blockId === 'string' ? payload.blockId : '';
  const body = typeof payload.body === 'string' ? payload.body.trim() : '';
  const kind = (ANNOTATION_KINDS as readonly string[]).includes(payload.kind as string)
    ? (payload.kind as AnnotationKind)
    : 'comment';
  const quote = typeof payload.quote === 'string' ? payload.quote.trim() : '';
  const prefixHint = typeof payload.prefixHint === 'string' ? payload.prefixHint : '';
  const suffixHint = typeof payload.suffixHint === 'string' ? payload.suffixHint : '';
  const guestName =
    typeof payload.guestName === 'string' ? payload.guestName.trim().slice(0, 40) : null;

  if (!postId || !versionId || !blockId) return bad('Missing post, version or block.');
  if (!body) return bad('A note needs some text.');
  if (body.length > MAX_BODY) return bad(`Keep notes under ${MAX_BODY} characters.`);
  if (quote.length < 2) return bad('Select a sentence to attach the note to.');
  if (quote.length > 600) return bad('That selection is too long. Anchor a sentence, not a section.');

  const identity = await getIdentity(cookies);
  const post = await getPostById(postId);
  if (!post || !canReadPost(post, identity.userId)) return bad('That post is not available.', 404);
  if (!identity.anonId) return bad('No reader session.', 409);

  // Resolve against this post's actual block text. This also proves the block
  // belongs to the post, so a note cannot be anchored into someone else's post.
  // The stored text carries inline markup (`*floor*`) that the reader never
  // sees — the browser sends the rendered sentence ("floor"). Matching raw
  // against rendered meant any sentence with emphasis, code, or a link could
  // never be annotated through the UI. Strip to what the reader saw first.
  const blockText = await blockTextFor(postId, versionId, blockId);
  if (blockText === null) return bad('That block is not part of this version of the post.', 409);

  const renderedText = renderedInlineText(blockText).replace(/\s+/g, ' ').trim();
  const resolved = resolveAnchor(
    { blockId, start: 0, end: 0, quote, prefix: prefixHint, suffix: suffixHint },
    renderedText,
  );
  if (resolved.status === 'lost') {
    return bad(
      'That sentence is no longer in this paragraph — it was probably edited. Reload and try again.',
      409,
    );
  }

  const anchor = makeAnchor(blockId, renderedText, resolved.start, resolved.end);

  // Only the post's author may write into the author-note channel.
  if (kind === 'author_note' && !(await postOwns(identity.userId, postId))) {
    return bad('Only the author of this post can leave an author note.', 403);
  }

  const created = await createAnnotation({
    postId,
    versionId,
    blockId,
    anchor,
    body,
    kind,
    anonId: identity.anonId,
    authorId: identity.userId,
    guestName: guestName || null,
    isPrivate: payload.isPrivate === true || post.visibility === 'private' || post.publishedAt === null,
  });

  /* Mentions only after the note exists, so the notification can point at it.
     Deliberately not awaited into the response path's failure modes: a reader
     writing a note must never lose the note because a mention could not be
     delivered, and a duplicate mention is deduped by a unique index anyway. */
  if (!created.row.isPrivate) await notifyMentions({
    body,
    postId,
    annotationId: created.row.id,
    fromUserId: identity.userId,
    fromAnonKey: identity.anonId,
    fromName: guestName || 'someone',
  }).catch((err) => console.error('[strata] note mention failed:', err));

  return new Response(
    JSON.stringify({
      /* The keeper's id either way: a reader who double-clicks must not end up
         holding an id for a row that was folded into the first submission. */
      id: created.row.id,
      createdAt: created.row.createdAt,
      duplicate: created.duplicate,
      anchor: { start: resolved.start, end: resolved.end },
    }),
    { status: 201, headers: { 'content-type': 'application/json' } },
  );
};

/** Edit, delete and accept moved to Astro actions in `src/actions/index.ts`.
 *
 *  They were implemented here first and had no way to be reached: a JSON PATCH
 *  endpoint that no server-rendered form pointed at, and no island called
 *  either. Being a form action means they work with JavaScript off, which is
 *  the only reason a reader can use them at all. */
export const PATCH: APIRoute = () =>
  new Response(
    JSON.stringify({
      error: 'Use the note actions. They are form posts, so they work without JavaScript.',
    }),
    { status: 405, headers: { 'content-type': 'application/json', allow: 'POST' } },
  );

export const GET: APIRoute = () =>
  new Response(JSON.stringify({ error: 'POST to create a note.' }), {
    status: 405,
    headers: { 'content-type': 'application/json', allow: 'POST' },
  });
