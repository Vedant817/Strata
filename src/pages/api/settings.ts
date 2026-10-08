import type { APIRoute } from 'astro';
import { z } from 'zod';
import { getIdentity } from '../../lib/repo/auth';
import { saveProfile } from '../../lib/repo/readerProfile';
import { DEPTH_COOKIE, DENSITY_COOKIE, THEME_COOKIE } from '../../lib/prefs';
import { safeReturnTo } from '../../lib/note-actions';

/**
 * Save reading preferences.
 *
 * Two writes, on purpose. The cookie is what this device reads on every page,
 * so it must be updated immediately or the reader's next click is ignored. The
 * profile is what a *different* device inherits at sign-in. Writing only one of
 * them is how a settings page ends up that appears to work until you switch
 * laptops.
 *
 * Every field is optional so the form can post one thing at a time, and so the
 * same shape serves a partial update: a reader who only touches the theme does
 * not have their depth reset on the way past.
 */
const schema = z
  .object({
    depth: z.enum(['skim', 'understand', 'master']).optional(),
    density: z.enum(['comfortable', 'compact', 'roomy']).optional(),
    theme: z.enum(['paper', 'ink']).optional(),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), {
    message: 'Nothing to save.',
  });

const COOKIES: Record<string, string> = {
  depth: DEPTH_COOKIE,
  density: DENSITY_COOKIE,
  theme: THEME_COOKIE,
};

export const POST: APIRoute = async ({ request, cookies, redirect, url }) => {
  const identity = await getIdentity(cookies);

  // Read the body once. A request stream can only be consumed a single time,
  // so a second formData() would arrive empty and every save would fail
  // validation.
  const form = await request.formData().catch(() => null);
  const back = safeReturnTo(form?.get('returnTo'), '/settings');
  const target = new URL(back, url);
  target.searchParams.delete('settingsError');
  target.searchParams.delete('saved');

  if (!identity.userId) return redirect('/write#handle', 303);

  const parsed = schema.safeParse(form ? Object.fromEntries(form) : null);
  if (!parsed.success) {
    target.searchParams.set('settingsError', 'Those settings did not look right.');
    return redirect(target.pathname + target.search, 303);
  }

  const year = 60 * 60 * 24 * 365;
  for (const [key, value] of Object.entries(parsed.data)) {
    if (value === undefined) continue;
    cookies.set(COOKIES[key]!, value as string, { path: '/', maxAge: year, sameSite: 'lax' });
  }
  await saveProfile(identity.userId, parsed.data);

  target.searchParams.set('saved', '1');
  return redirect(target.pathname + target.search, 303);
};

export const GET: APIRoute = ({ redirect }) => redirect('/settings', 303);
