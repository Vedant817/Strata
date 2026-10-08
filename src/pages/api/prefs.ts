import type { APIRoute } from 'astro';
import { z } from 'zod';
import { getIdentity } from '../../lib/repo/auth';
import { saveProfile } from '../../lib/repo/readerProfile';
import { DEPTH_COOKIE, DENSITY_COOKIE, THEME_COOKIE, type Density, type Depth, type Theme } from '../../lib/prefs';

/**
 * Persist a reading preference from the page itself.
 *
 * The dial, the theme toggle and the density control are header/article
 * furniture that set their cookie in the browser: instant, no round trip, and
 * it keeps working with JavaScript off because the same choices are ordinary
 * form posts through /api/settings. This endpoint is the middle ground for
 * readers who *do* run the script and *do* have an account — their choice
 * reaches the profile, so it follows them to the next device instead of living
 * and dying in one browser.
 *
 * Anonymous readers get the cookie alone, which is exactly what they had
 * before. A signed-in reader's write is fire-and-forget from the page's point
 * of view: the cookie is already applied locally, so a slow or failed account
 * write must never delay the click that changed the page.
 */
const schema = z.object({
  depth: z.enum(['skim', 'understand', 'master']).optional(),
  density: z.enum(['comfortable', 'compact', 'roomy']).optional(),
  theme: z.enum(['paper', 'ink']).optional(),
});

const COOKIES: Record<string, string> = {
  depth: DEPTH_COOKIE,
  density: DENSITY_COOKIE,
  theme: THEME_COOKIE,
};

export const POST: APIRoute = async ({ request, cookies }) => {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: 'Expected a JSON body.' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    return new Response(JSON.stringify({ error: 'Nothing to save.' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }

  const year = 60 * 60 * 24 * 365;
  const saved: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed.data)) {
    saved[key] = value as string;
    cookies.set(COOKIES[key]!, value as string, { path: '/', maxAge: year, sameSite: 'lax' });
  }

  // Only a signed-in reader has anywhere for a preference to follow them.
  const identity = await getIdentity(cookies);
  if (identity.userId) {
    await saveProfile(identity.userId, {
      depth: saved.depth as Depth | undefined,
      density: saved.density as Density | undefined,
      theme: saved.theme as Theme | undefined,
    }).catch((err) => console.error('[strata] preference save failed:', err));
  }

  return new Response(JSON.stringify({ ok: true, saved, account: Boolean(identity.userId) }), {
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
};

export const GET: APIRoute = () =>
  new Response(JSON.stringify({ error: 'POST a preference.' }), {
    status: 405,
    headers: { 'content-type': 'application/json', allow: 'POST' },
  });
