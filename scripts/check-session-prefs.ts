/**
 * Sessions and preferences across browsers.
 *
 * Three questions a reader actually has:
 *   1. In the same browser, does the session and do the preferences survive —
 *      reopen the app and everything is as I left it?
 *   2. In a different browser, when I sign in, do my preferences arrive?
 *   3. When a device has its own explicit choice, does a stale account value
 *      override it? (It must not.)
 *
 * The preference half was one-directional for its whole life: sign-in carried
 * the browser's cookies into the profile, and nothing ever carried the profile
 * back out, so every new device rendered defaults while /settings promised
 * the opposite. This suite pins both directions, plus the theme, which had no
 * account-level storage at all before migration 0021.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createClient } from '@libsql/client';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'strata-session-prefs-'));
process.env.DATABASE_URL = `file:${path.join(temp, 'test.db')}`;
const seed = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/seed.ts'], {
  env: process.env, windowsHide: true,
});
assert.equal(seed.status, 0, seed.stderr.toString());

const { requestHandleClaim, redeemHandleClaim, getIdentity } = await import('../src/lib/repo/auth');
const { getProfile } = await import('../src/lib/repo/readerProfile');
const { resolvePrefs } = await import('../src/lib/prefs');
const { POST: saveSettings } = await import('../src/pages/api/settings');
let failed = 0;
async function check(name: string, test: () => Promise<void>) {
  try { await test(); console.log(`ok ${name}`); }
  catch (err) { failed++; console.error(`FAIL ${name}: ${err}`); }
}

/** A browser: its cookies, as the app sees them, in and out. */
function browser(initial: Record<string, string> = {}) {
  const jar = new Map(Object.entries(initial));
  const asAstro = {
    get: (name: string) => (jar.has(name) ? { value: jar.get(name)! } : undefined),
    has: (name: string) => jar.has(name),
    set: (name: string, value: string) => { jar.set(name, value); },
    delete: (name: string) => { jar.delete(name); },
  };
  const applySetCookie = (headers: Headers) => {
    for (const line of headers.getSetCookie?.() ?? []) {
      const [pair] = line.split(';');
      const at = pair.indexOf('=');
      if (at > 0) jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
  };
  return { jar, asAstro, applySetCookie };
}

try {
  const handle = `qa-session-${Math.random().toString(36).slice(2, 8)}`;
  const email = `${handle}@example.invalid`;

  /* --- 1. same browser: session and preferences survive ------------------ */
  const laptop = browser({ strata_depth: 'master', strata_density: 'roomy', strata_theme: 'ink' });
  const claim = await requestHandleClaim({ handle, email, anonId: 'browser-laptop' });
  assert.ok(claim.ok);
  const redeemed = await redeemHandleClaim(claim.token!, laptop.asAstro as never);
  assert.equal(redeemed.ok, true, 'claim should redeem');

  await check('same browser keeps its session on the next visit', async () => {
    const identity = await getIdentity(laptop.asAstro as never);
    assert.equal(identity.userId?.startsWith('u_'), true);
    assert.equal(identity.handle, handle.toLowerCase());
  });
  await check('same browser keeps its preferences on the next visit', async () => {
    const prefs = resolvePrefs(Object.fromEntries(laptop.jar), 'browser-laptop');
    assert.equal(prefs.depth, 'master');
    assert.equal(prefs.density, 'roomy');
    assert.equal(prefs.theme, 'ink');
  });
  await check('sign-in carries the browser preferences onto the account', async () => {
    const profile = await getProfile(`u_${handle.toLowerCase()}`);
    assert.deepEqual(profile, { depth: 'master', density: 'roomy', theme: 'ink' });
  });

  /* --- 2. a different browser inherits at sign-in ------------------------ */
  const phone = browser();
  const again = await requestHandleClaim({ handle, email, anonId: 'browser-phone', allowExisting: true });
  assert.ok(again.ok, 'the account owner may ask for another sign-in link');
  const phoneRedeemed = await redeemHandleClaim(again.token!, phone.asAstro as never);
  assert.equal(phoneRedeemed.ok, true, 'the second sign-in link should redeem');

  await check('a new browser inherits the account preferences at sign-in', async () => {
    assert.equal(phone.jar.get('strata_depth'), 'master', `depth cookie was ${phone.jar.get('strata_depth')}`);
    assert.equal(phone.jar.get('strata_density'), 'roomy');
    assert.equal(phone.jar.get('strata_theme'), 'ink');
    assert.equal(phone.jar.get('strata_session') !== undefined, true, 'the session cookie is set');
  });
  await check('the new browser renders at the inherited depth', async () => {
    const prefs = resolvePrefs(Object.fromEntries(phone.jar), 'browser-phone');
    assert.equal(prefs.depth, 'master');
    assert.equal(prefs.theme, 'ink');
  });
  await check('the inherited session is the account, not a new one', async () => {
    const identity = await getIdentity(phone.asAstro as never);
    assert.equal(identity.handle, handle.toLowerCase());
  });

  /* --- 3. a device's own choice is never overruled ----------------------- */
  const other = browser({ strata_depth: 'skim' });
  const third = await requestHandleClaim({ handle, email, anonId: 'browser-other', allowExisting: true });
  assert.ok(third.ok);
  const otherRedeemed = await redeemHandleClaim(third.token!, other.asAstro as never);
  assert.equal(otherRedeemed.ok, true);

  await check('an explicit local choice survives signing in', async () => {
    assert.equal(other.jar.get('strata_depth'), 'skim', 'the profile must not overwrite this device');
    assert.equal(other.jar.get('strata_theme'), 'ink', 'missing preferences are still inherited');
  });
  await check('signing in from a device with its own choice records that choice', async () => {
    /* The account is a last-writer record, not a battleground: a device that
       presents an explicit choice at sign-in updates it, and every device
       keeps its own cookie, so nobody's setting is silently discarded. */
    const profile = await getProfile(`u_${handle.toLowerCase()}`);
    assert.equal(profile?.depth, 'skim');
    assert.equal(phone.jar.get('strata_depth'), 'master', 'the phone keeps its own inherited choice');
    assert.equal(other.jar.get('strata_depth'), 'skim');
  });

  /* --- 4. the settings form writes both directions ----------------------- */
  await check('saving settings updates the device cookie and the account', async () => {
    const response = await saveSettings({
      request: new Request('http://localhost/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ depth: 'skim', density: 'compact', theme: 'paper', returnTo: '/settings' }),
      }),
      cookies: laptop.asAstro,
      redirect: (location: string) => new Response(null, { status: 303, headers: { location } }),
      url: new URL('http://localhost/settings'),
    } as never);
    assert.equal(response.status, 303);
    assert.equal(laptop.jar.get('strata_depth'), 'skim');
    assert.equal(laptop.jar.get('strata_density'), 'compact');
    assert.equal(laptop.jar.get('strata_theme'), 'paper');
    const profile = await getProfile(`u_${handle.toLowerCase()}`);
    assert.deepEqual(profile, { depth: 'skim', density: 'compact', theme: 'paper' });
  });
  await check('a single-preference save leaves the others alone', async () => {
    const response = await saveSettings({
      request: new Request('http://localhost/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ theme: 'ink', returnTo: '/settings' }),
      }),
      cookies: laptop.asAstro,
      redirect: (location: string) => new Response(null, { status: 303, headers: { location } }),
      url: new URL('http://localhost/settings'),
    } as never);
    assert.equal(response.status, 303);
    const profile = await getProfile(`u_${handle.toLowerCase()}`);
    assert.equal(profile?.theme, 'ink');
    assert.equal(profile?.depth, 'skim', 'the depth must not reset just because the theme was saved');
  });

  /* --- 5. the claim token is single use, across browsers ----------------- */
  await check('a used sign-in link cannot be replayed from another browser', async () => {
    const replay = await redeemHandleClaim(again.token!, phone.asAstro as never);
    assert.equal(replay.ok, false);
  });
} finally {
  try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
  catch { console.warn(`Temporary database cleanup deferred: ${temp}`); }
}
console.log(failed ? `${failed} session/preference checks FAILED` : 'all session and preference checks passed');
process.exitCode = failed ? 1 : 0;
