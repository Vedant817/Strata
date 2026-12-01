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
  const update: Partial<typeof readerProfiles.$inferInsert> = {};
  if (prefs.depth !== undefined) update.depthPreference = prefs.depth;
  if (prefs.density !== undefined) update.density = prefs.density;
  if (prefs.theme === 'paper' || prefs.theme === 'ink') update.theme = prefs.theme;

  const insertValues: typeof readerProfiles.$inferInsert = {
    userId,
    depthPreference: update.depthPreference ?? 'understand',
    density: update.density ?? 'comfortable',
    theme: update.theme ?? 'paper',
  };

  if (Object.keys(update).length === 0) {
    await database.insert(readerProfiles).values(insertValues).onConflictDoNothing();
    return;
  }

  await database
    .insert(readerProfiles)
    .values(insertValues)
    .onConflictDoUpdate({
      target: readerProfiles.userId,
      set: update,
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
