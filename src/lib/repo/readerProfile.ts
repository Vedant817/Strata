import { eq } from 'drizzle-orm';
import type { AstroCookies } from 'astro';
import { readyDb } from '../db';
import { readerProfiles } from '../db/schema';
import { DEPTH_COOKIE, DENSITY_COOKIE, THEME_COOKIE, type Density, type Depth, type Theme } from '../prefs';

/**
 * Reading preferences that follow an account.
 *
 * Preferences normally live in cookies, which is right: it means a reader can
 * choose "skim" and have it work with no account, on the first page, with no
 * round trip. The cost is that the choice is a property of the *browser*, so a
 * reader who set up their depth on a laptop gets the default on a phone, and
 * has to learn their own settings twice.
 *
 * This table is the answer for readers who have claimed a handle. The cookie
 * still wins on the device that set it — an explicit local choice should never
 * be overridden by a stale profile from another device — but the profile is
 * what a new device inherits, and what `/settings` edits.
 *
 * The inheritance half is `seedDevicePrefs` below. It exists because the
 * writing direction carried the browser's cookies *into* the profile and
 * nothing ever carried the profile back *out*, so a reader signing in on a new
 * device got defaults while the settings page promised the opposite.
 */

export interface Profile {
  depth: Depth;
  density: Density;
  theme: Theme;
}

export async function getProfile(userId: string): Promise<Profile | null> {
  const database = await readyDb();
  const [row] = await database
    .select({ depth: readerProfiles.depthPreference, density: readerProfiles.density, theme: readerProfiles.theme })
    .from(readerProfiles)
    .where(eq(readerProfiles.userId, userId))
    .limit(1);
  if (!row) return null;
  return { depth: row.depth as Depth, density: row.density as Density, theme: row.theme as Theme };
}

export async function saveProfile(
  userId: string,
  prefs: Partial<Profile> & { theme?: string },
): Promise<void> {
  const database = await readyDb();
  const existing = await getProfile(userId);
  const merged = {
    depth: prefs.depth ?? existing?.depth ?? ('understand' as Depth),
    density: prefs.density ?? existing?.density ?? ('comfortable' as Density),
    theme: (prefs.theme === 'paper' || prefs.theme === 'ink' ? prefs.theme : existing?.theme) ?? ('paper' as Theme),
  };
  await database
    .insert(readerProfiles)
    .values({
      userId,
      depthPreference: merged.depth,
      density: merged.density,
      theme: merged.theme,
      // `explanation_level` has no UI yet and keeps its schema default.
    })
    .onConflictDoUpdate({
      target: readerProfiles.userId,
      set: { depthPreference: merged.depth, density: merged.density, theme: merged.theme },
    });
}

const YEAR = 60 * 60 * 24 * 365;

/**
 * Give this device the account's preferences — but only where it has none.
 *
 * Called at sign-in, for both the handle-claim and the passkey path, because
 * that is the moment "a different browser" becomes this browser. It writes
 * nothing the device already has: an explicit local choice is the reader's,
 * and a stale profile from another device must not overrule it. So a reader
 * who picked ink on their laptop and then signs in on a phone lands on ink,
 * and a reader who deliberately set skim on the phone keeps skim.
 */
export async function seedDevicePrefs(userId: string, cookies: AstroCookies): Promise<void> {
  const profile = await getProfile(userId);
  if (!profile) return;
  const seed = (name: string, value: string) => {
    if (cookies.get(name)?.value) return;
    cookies.set(name, value, { path: '/', maxAge: YEAR, sameSite: 'lax' });
  };
  seed(DEPTH_COOKIE, profile.depth);
  seed(DENSITY_COOKIE, profile.density);
  seed(THEME_COOKIE, profile.theme);
}
