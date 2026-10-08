# Launch repair and manual review — 7 October 2026

The remaining working-tree changes were reviewed and committed in dependency
order. Confirmed launch defects were reproduced against temporary databases,
fixed, and checked again. The local app is available at http://localhost:4321.
Nothing was pushed or deployed. This is local qualification, not production
acceptance or a guarantee that the application has no remaining defects.

## Repair commits

| Commit | Change |
| --- | --- |
| `a207b8f` | Runtime site origin for discovery endpoints and robots sitemap |
| `018c79b` | One-request presence heartbeat; invalid/error states remain unknown |
| `4f3b135` | Import draft/privacy preservation, complete public post cards, grown-draft editor redirect |
| `6cccfe6` | Safe return paths and atomic one-use passkey challenges |
| `761a29a` | Private/draft access gates, protected participation, and public discovery/list filtering |
| `ea3503f` | Composer keyboard focus and complete persisted private-note cards |
| `9f924af` | Draft loss on scroll/link, quote-and-callout anchor painting, composed revision/sort links, revision fallback, reply reporting, import batching |
| `—` | Stored preferences honored, editor returns to itself, empty env disables mail |

These follow `7bef9c4`, the previous reader, annotation, highlighting and claim
repair. The final verification commit adds this checklist, test commands and
browser evidence. Generated browser trace ZIPs and CLI session files stay local
and ignored; they can contain session state and are not source artifacts.

## Second sweep — `9f924af`

A product-manager audit of the committed repair round (no desktop browser was
connected, so verification was HTTP- and code-level, plus isolated-database
suites) found ten more defects, all in paths the smoke gates do not reach:

- **P1 — Scroll destroyed the note draft.** `onScroll` cleared the composer
  unconditionally; scrolling 40px to re-read the quoted sentence removed the
  textarea mid-draft and popped the reader's history entry behind their back.
  Scrolling no longer dismisses an open composer.
- **P2 — Links fought the composer's history pop.** Dismissing on an outside
  click called `history.back()`, queueing a traversal against the link's own
  navigation — the click could be swallowed and the reader sent backwards.
  Link-caused dismissals leave the traversal to the navigation.
- **P2 — Highlight toggle data loss** (carried from the earlier round): the
  server matched one highlight per block and deleted whatever was there. The
  per-block key is gone; add/remove is per exact selection, and the client now
  re-renders persisted state from the response instead of guessing DOM state.
- **P2 — Revision and sort links dropped each other**, and the Ask/stress forms
  dropped both on submit, producing answers extracted from revision N and
  displayed against revision N+1. Each link family and both forms now carry the
  reader's full position.
- **P3 — Quote and callout notes were visually untethered.** Both block types
  bypassed `renderBody`, so their anchors never painted; `callout` was absent
  from the anchor-eligibility set. Lists (rendered item by item, unable to carry
  one inline anchor) now leave the selectable set, so annotatable equals
  paintable.
- **P3 — Anchor offsets could be lost on callouts.** A callout's title is part of
  `blockToPlainText` (anchor/search projection) but not `blockInlineSource`
  (rendered text), so `findQuoteRange`'s position hint pointed past the only
  occurrence and the anchor silently vanished. The hint now narrows a match
  without ever losing one; a regression test pins it.
- **P3 — `?rev=1.5`/`?rev=999` 404'd the whole article.** A malformed or
  out-of-range revision now renders the current version and logs the bad link.
- **P3 — Private-only margins read "1 note from 0 readers".** They now say whose
  notes they are.
- **P3 — Replies could not be reported.** The control sat inside the reply/edit
  block a reply never opens; it now stands alone and respects privacy.
- **Secondary:** the composer's "Back" button discarded the draft while browser
  Back still closes the panel (one dismiss control remains); a 26+ file import
  was rejected wholesale instead of batched; the depth dial showed nothing
  pressed when the stored depth was unavailable; the first-visit hint hid
  itself from screen readers.

## Third sweep — cursor-driven browser verification

Every flow above was then driven in real Chromium against the isolated server
with actual input: text selected by dragging the mouse, buttons clicked, the
composer typed into with the keyboard, pages scrolled under an open composer,
links followed, browser Back used, a phone viewport dragged, two accounts
claimed through the UI, and a fragment promoted through the studio editor to a
published post. That is `scripts/check-reader-interactions-browser.mjs`
(`npm run test:reader:interactions` alongside `qa:reader:serve`), 64 assertions,
all passing, evidence in `output/playwright/reader-interactions/`.

It found two more defects the code review could not see, plus a preferences bug
that had been invisible because every earlier check looked at the DOM the
client had already flipped:

- **P1 — Every stored reader preference reverted on every page.** The depth
  dial, theme toggle and density toggle wrote cookies and flipped the attribute
  in the browser, so clicking felt like it worked; the server then rendered the
  defaults. `resolvePrefs` received `Astro.cookies` and read it by property
  access, which on an `AstroCookies` instance is `undefined` for every key —
  so depth always rendered "understand", theme always "paper", density always
  "comfortable". A reader who chose Study or ink had it silently taken away on
  the next request. `readCookie` now reads through the accessor; a runtime
  check asserts each cookie survives a reload.
- **P2 — Saving a draft threw the writer out of the editor.** The editor's
  three forms posted to `/api/studio` without a `returnTo`, which defaults to
  `/studio`, so save, add-block and publish all landed on the dashboard — with
  the "Draft saved" banner left on the page the writer was no longer reading.
  The forms now carry the editor URL; publish keeps its own redirect to the
  revision view.
- **P2 — The scratch QA server sent real email.** `mail.ts` read `.env` from
  disk as a fallback, and treated an empty `BREVO_API_KEY` as absent, so the
  isolated server — which clears the key precisely so no mail leaves the
  machine — resurrected the development credential and sent a live claim email.
  An empty environment variable is now authoritative, so an operator can
  genuinely disable mail this way too.

Three apparent failures were the harness measuring itself (a selector matching
the hidden command palette, `innerText` returning CSS-uppercased labels, and a
race with the app's own post-save reload); all three are fixed in the harness,
and the passing counts above are product behavior, not selectors.

## Fourth sweep — sessions, preferences across browsers, and live presence

The account-level half of preferences was one-directional for its whole life.
Sign-in carried the browser's cookies *into* the profile and nothing ever
carried the profile back *out*, so the settings page's promise — "They follow
you to a new device once you have a handle" — was never implemented, and a
reader who signed in on a phone got defaults with nothing on screen saying
why. The theme had no account storage at all, so a reader who chose ink on
their laptop and signed in on a phone got paper.

- **P1 — A new device now inherits the account's preferences at sign-in.**
  `seedDevicePrefs` runs on both sign-in paths (handle claim and passkey) and
  writes depth, density and theme cookies **only where the device has none** —
  so an explicit local choice is never overruled by a stale profile, and a
  phone that signs in arrives on the reader's own settings. Migration 0021
  adds `reader_profiles.theme`; the dial, theme and density controls now also
  reach the account through `POST /api/prefs` (fire-and-forget; the cookie has
  already applied, so the click never waits), and `/api/settings` accepts a
  partial update so one preference does not reset the others on the way past.
- **Real-time presence verified, not assumed.** Two real browser contexts on
  one article each see the same live count, the count agrees with the
  heartbeat endpoint, and the TTL is pinned: a reader who leaves stops being
  counted (tested by aging the rows rather than sleeping out 90 seconds), and a
  fresh beat counts again. The single-reader case stays silent by design — a
  count of one is theatre, not presence.

`scripts/check-session-prefs.ts` (`npm run test:session-prefs`) pins the whole
matrix at the API level with three independent browser jars: same-browser
persistence of session and preferences, sign-in carrying preferences onto the
account, a new browser inheriting them, an explicit local choice surviving
sign-in, the settings form writing both directions, and a used sign-in link
being un-replayable from another browser.

Gates after this round: typecheck 0 errors, design lint clean, build, anchors
14/0, repeats 10/0, note boundaries, annotation privacy 27/0, launch runtime
9/0 including the preferences regression and the presence TTL, session/prefs
11/0, and 71/71 cursor-driven browser assertions with no console or page
errors.

## Reproduced defects repaired in this sweep

- Runtime robots.txt advertised the build-time localhost sitemap despite a
  different runtime `SITE_URL`.
- Presence returned successful zero-reader responses for malformed payloads
  and unavailable storage; the reader could retain stale counts.
- Import-as-draft published immediately. Source draft/private/unlisted metadata
  was not preserved. Public post-list queries omitted IDs, titles and slugs.
- Growing a capture group opened the read-only article instead of its editor.
- Backslashes/control characters normalized an internal-looking return path
  into an external redirect. Concurrent passkey requests reused one challenge.
- Guests could read private/draft article revisions and share cards, and submit
  notes/highlights to them. Authors retain private previews; publicly cached
  cards never preview restricted content.
- Public reading lists exposed private/draft titles. Legacy public notes on
  restricted articles accepted strangers' reactions, replies and reports.
  Owner notes on those articles could deliver public mention notifications.
- Changing a note kind removed keyboard focus. The kind controls lacked an
  accessible group name. Dismissal lost the selected paragraph's focus.
- Optimistic saved-note cards lacked the private label and owner controls and
  could disagree with persisted counts/duplicate handling. Successful saves
  now reload the complete persisted card at its note fragment.

## Validation

| Suite | Passing checks |
| --- | ---: |
| Anchors, annotation privacy, note boundaries, highlights, account notes, repeats | 83 |
| Runtime origin and presence | 7 |
| Author import/listing/editor | 15 |
| Redirect and passkey challenge | 8 |
| Publication access and discovery | 31 |
| Private participation and reading lists | 11 |
| Reader-facing errors | 35 |
| Hostile requests, cache headers and compression | 182 |
| Import parser and formats | 118 |
| Import API | 37 |
| **Automated API/repository checks** | **527** |
| **Real browser assertions** | **12** |

Astro check, build and design lint passed. Astro check retains 12 existing
informational hints. The build emits existing ineffective dynamic import
notices. The new browser run used Chromium against the built application and a
fresh OS-temp database, at desktop and 390 x 844 CSS pixels. All note writes and
reloads used the real application API and storage.

Evidence: `output/playwright/launch-reader/evidence.json` and `mobile.png`.
Earlier two-account browser evidence remains under
`output/playwright/annotation-privacy-qa/`; its 16 checks belong to the earlier
review and are not added to the totals above.

Three initial agents produced partial findings before their provider exhausted
its usage allowance. Replacement agents could not start because of provider
authentication/model configuration failures. The primary agent completed the
repairs and validation; failed attempts are not independent QA acceptance.
T3 preview reproduced the reader issues, then disconnected. Playwright CLI
completed the repaired browser checks. The development reload socket was
disabled only during the earlier dev-browser check; final proof used the built
server with no Vite runtime.

## Manual approval checklist

Use your normal browser for account A and a separate browser profile/private
window for account B. Use distinct accounts; do not reuse a session cookie.
Check the actual deployment separately before approving a launch.

1. Claim a new handle. The form's 303 should complete a redirect with a readable
   result. Request a replacement link; only the newest link should redeem.
2. On the real deployment, receive and redeem a real email login link. Confirm
   returning-account login, sign-out and session revocation. Real email delivery
   was not exercised here.
3. Select article text. Open and dismiss the toolbar using outside click, Escape
   and Close. Open the note composer and close it with Escape. No toolbar
   or bottom-left hint should remain stuck over the prose.
4. With the composer open, scroll to re-read the quoted sentence — the draft
   must survive. With the composer open, click a link on the page — the link
   must be followed, not a history back. Check a quote block and a callout: the
   sentence you annotate must carry the highlight marker, and the margin rail
   must sit beside it.
5. Navigate the note-kind buttons with the keyboard. Enter should select a kind
   and preserve focus. Escape should return focus to the selected paragraph.
6. Create a private note as A. After save/reload it must show “Only you” and owner
   controls. B must not see it. Create a public note; both accounts should see it.
7. Sign out of A and sign into B in the same browser. A's private notes and
   highlights must remain inaccessible; signed-out edits/deletes must fail.
8. Highlight two different phrases in one paragraph. Remove one; the other must
   remain. Check formatted text and an older revision. A failed save must show
   an actionable error.
9. While reading an older revision (`?rev=`), change the note order — the
   revision must stay; ask a question — the answer must be about the revision
   on screen. A malformed `?rev=` value must show the current post, not a 404.
   As B, report a reply written by A.
10. Import a dated public post, a private post, a source draft, and an import with
    “as draft” selected. Public dates must survive. Drafts/private posts must stay
    out of search, lists, feeds and public cards. B's direct URLs must return 404;
    A must be able to preview and edit them.
11. Grow two captures into a post. The result should open in the editable studio.
    Publish deliberately and confirm the public card has its title and link.
12. On a phone and desktop, check code colors in both themes, copy the exact
    snippet, and scroll long lines. Check the composer bounds and note controls.
13. Check a public reading list containing an author's draft/private post. Other
    readers must not see those restricted items or their titles.
14. Review the actual publication content and moderation queue, then verify the
    deployed domain, sitemap, persistent database, backup/restore, email login,
    HTTPS passkeys and provider behavior with your intended configuration.

## Repeat the isolated browser check

Build, then run `npm run qa:reader:serve` in one terminal. It seeds a new temporary
database and serves the built application on port 4333. In another terminal:

```powershell
npx --yes --package @playwright/cli playwright-cli -s=strata-launch open http://localhost:4333 --browser chrome
npm run test:reader:browser
npx --yes --package @playwright/cli playwright-cli -s=strata-launch close
```

Stop the scratch server with Ctrl+C. Never run `db:reset` against the publication
as a test prerequisite. Some Windows runs defer deleting locked temporary DBs;
the test assertions and publication DB are unaffected.

Production/remote LibSQL, real inbox delivery, hardware passkeys, provider-backed
AI answers, deployed performance and restore readiness remain unverified. The
unrecoverable changed-text legacy anchor from the earlier review remains lost.
Private/draft retrieval is not presented as publicly searchable content. The
new privacy gate does not purge already-cached production share cards; if older
cards were publicly cached, their cache must be checked at deployment review.
