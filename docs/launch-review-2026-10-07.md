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

These follow `7bef9c4`, the previous reader, annotation, highlighting and claim
repair. The final verification commit adds this checklist, test commands and
browser evidence. Generated browser trace ZIPs and CLI session files stay local
and ignored; they can contain session state and are not source artifacts.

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
   and Close. Open the note composer and close it with Back/Escape. No toolbar
   or bottom-left hint should remain stuck over the prose.
4. Navigate the note-kind buttons with the keyboard. Enter should select a kind
   and preserve focus. Escape should return focus to the selected paragraph.
5. Create a private note as A. After save/reload it must show “Only you” and owner
   controls. B must not see it. Create a public note; both accounts should see it.
6. Sign out of A and sign into B in the same browser. A's private notes and
   highlights must remain inaccessible; signed-out edits/deletes must fail.
7. Highlight two different phrases in one paragraph. Remove one; the other must
   remain. Check formatted text and an older revision. A failed save must show
   an actionable error.
8. Import a dated public post, a private post, a source draft, and an import with
   “as draft” selected. Public dates must survive. Drafts/private posts must stay
   out of search, lists, feeds and public cards. B's direct URLs must return 404;
   A must be able to preview and edit them.
9. Grow two captures into a post. The result should open in the editable studio.
   Publish deliberately and confirm the public card has its title and link.
10. On a phone and desktop, check code colors in both themes, copy the exact
    snippet, and scroll long lines. Check the composer bounds and note controls.
11. Check a public reading list containing an author's draft/private post. Other
    readers must not see those restricted items or their titles.
12. Review the actual publication content and moderation queue, then verify the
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
