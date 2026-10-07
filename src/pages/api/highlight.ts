import type { APIRoute } from 'astro';
import { z } from 'zod';
import { getIdentity } from '../../lib/repo/auth';
import { ANON_COOKIE } from '../../lib/prefs';
import { getPostHighlights, highlightKeyFor, toggleHighlight } from '../../lib/repo/highlights';
import { canReadPost, getPostById } from '../../lib/repo/posts';
import { blockInlineSource, parseBody } from '../../lib/blocks';
import { findQuoteRange } from '../../lib/inline-diff';
import { readyDb } from '../../lib/db';
import { postVersions } from '../../lib/db/schema';
import { and, eq } from 'drizzle-orm';

/**
 * Toggle a highlight. A form post so it works without JavaScript; the island
 * upgrades it to a fetch when present.
 *
 * Deliberately silent and unanimated: a highlight belongs to the reader, so
 * nothing is announced, no count is shown, and the only trace left is a warm
 * underline on their own return visit. Making it visible to others would turn
 * a private act into applause, which §1.1 refuses.
 */
const schema = z.object({
  postId: z.string().min(1),
  versionId: z.string().min(1).optional(),
  blockId: z.string().min(1),
  text: z.string().max(600).transform((text) => text.replace(/\s+/g, ' ').trim()).pipe(z.string().min(2)),
  returnTo: z.string().optional(),
});

export const POST: APIRoute = async ({ request, cookies, redirect }) => {
  const contentType = request.headers.get('content-type') ?? '';
  let raw: Record<string, unknown> | null = null;
  let back = '/';
  if (contentType.includes('application/json')) {
    // The island's path. Answers 200 so a failed highlight is visible in the
    // network tab instead of redirecting the reader off the article.
    raw = await request.json().catch(() => null);
  } else {
    const form = await request.formData().catch(() => null);
    back = typeof form?.get('returnTo') === 'string' ? (form.get('returnTo') as string) : '/';
    raw = form ? Object.fromEntries(form) : null;
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    if (contentType.includes('application/json')) {
      return new Response(JSON.stringify({ error: 'Invalid highlight.' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    return redirect(back, 303);
  }

  const identity = await getIdentity(cookies);
  const anonId = cookies.get(ANON_COOKIE)?.value ?? identity.anonId;
  if (!anonId) {
    return new Response(JSON.stringify({ error: 'No reader session. Reload the article and try again.' }), {
      status: 409,
      headers: { 'content-type': 'application/json' },
    });
  }

  /* Only keep a highlight that can be found again.
   *
   * A reader can select text that lives inside a block without being part of its
   * prose — the "In one paragraph" label above a summary, a figure caption. That
   * used to be stored happily and then rendered nowhere, forever: an invisible
   * highlight the reader can neither see nor clear. Resolving the quote against
   * the block before writing costs one row read and keeps every highlight
   * re-anchorable. */
  const post = await getPostById(parsed.data.postId);
  if (!post || !canReadPost(post, identity.userId)) return new Response(JSON.stringify({ error: 'That post is not available.' }), {
    status: 404, headers: { 'content-type': 'application/json' },
  });
  let doc = post?.blocks ?? [];
  if (parsed.data.versionId) {
    const database = await readyDb();
    const [version] = await database.select({ body: postVersions.body }).from(postVersions)
      .where(and(eq(postVersions.id, parsed.data.versionId), eq(postVersions.postId, parsed.data.postId))).limit(1);
    if (!version) return new Response(JSON.stringify({ error: 'That version is not part of this post.' }), {
      status: 400, headers: { 'content-type': 'application/json' },
    });
    doc = parseBody(version.body);
  }
  const block = doc.find((b) => b.id === parsed.data.blockId);
  // A saved quote must remain removable even after an edit removes its anchor.
  const saved = await getPostHighlights(parsed.data.postId, anonId, identity.userId);
  const removing = saved.some((h) => h.blockId === parsed.data.blockId && h.text === parsed.data.text);
  if (!removing && (!block || !findQuoteRange(blockInlineSource(block), parsed.data.text))) {
    if (contentType.includes('application/json')) {
      return new Response(JSON.stringify({ error: 'That selection is not part of the text.' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    return redirect(back, 303);
  }

  const added = await toggleHighlight({
    postId: parsed.data.postId,
    blockId: parsed.data.blockId,
    text: parsed.data.text || '',
    key: highlightKeyFor(identity.userId, anonId),
    userId: identity.userId,
    anonId,
  });

  if (contentType.includes('application/json')) {
    return new Response(JSON.stringify({ ok: true, highlighted: added }), {
      headers: { 'content-type': 'application/json' },
    });
  }
  return redirect(`${back}${back.includes('?') ? '&' : '?'}hl=${added ? 'on' : 'off'}`, 303);
};

export const GET: APIRoute = ({ redirect }) => redirect('/', 303);
