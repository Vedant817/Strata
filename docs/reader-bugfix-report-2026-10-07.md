# Reader bug repair report — 7 October 2026

Further launch repairs, current validation and the manual approval checklist
are recorded in [the launch review](launch-review-2026-10-07.md).

Two product reviewers and two QA reviewers inspected the reported claim, note,
selection and code-rendering flows. Repairs preserve the pre-existing working
tree changes. No commit or deployment was performed.

## Reproduced issues and repairs

- **P1 — Private notes missing from their owner's article.** `listAnnotations`
  filtered every private row out. It now includes the authenticated owner's
  private notes and unclaimed notes belonging to this browser. Public counts
  remain public. Private cards say “Only you”. Verified through actual note
  creation, reloads and separate browser accounts.
- **P1 — Claimed notes accessible through stale browser ownership.** The reader
  memory query included another account's notes when both used one browser ID;
  edit/delete also accepted that ID after sign-out. Account ownership now takes
  precedence over anonymous ownership. Article and publication ownership flags
  follow the same rule. Account-switch and sign-out regression checks pass.
- **P1 — Competing handle claims could enter another email owner's account.**
  Two pending claims for one handle, with different emails, both redeemed into
  the same account. Redemption now checks the owning email, handles creation
  races, and atomically consumes each token once. Competing claims and concurrent
  redemption are covered by isolated regression tests.
- **P1 — Historical revisions displayed current prose.** Opening the retrieval
  article with `?rev=1` showed headings added in revisions 2 and 3. The selected
  version now supplies prose, reading time, annotation resolution and read
  receipts. Live browser verification confirms those later headings are absent
  from revision 1.
- **P2 — Selection toolbar remained visible despite `hidden`.** A global display
  rule overrode the utility class. A component visibility rule now makes hiding
  effective. Invalid selections also retire the previous candidate. Browser
  checks cover outside click, Escape, Back, Close, selection collapse and opening
  the note composer.
- **P2 — Reader hint obstructed the page.** The earlier handoff's hint changes
  were preserved and verified: it retires after first use or eight seconds and
  stays retired after reload. The responsive display class that defeated hiding
  is absent.
- **P2 — Formatted and multiline notes failed or lost their anchors.** The client
  folds whitespace, while the API matched literal source line breaks. It also
  stored a source-markup slice using rendered-text offsets. Creation and reload
  now use consistent rendered text; stored quotes match the selected sentence.
  Actual API and browser reload checks pass.
- **P2 — Formatted highlights could not resolve.** `findQuoteRange` searched raw
  markup for a rendered selection such as “bold text”. It now maps rendered
  tokens back to source ranges while preserving complete markup tokens.
- **P2 — Private/public submissions could merge.** Repeat detection matched only
  author, block and body. It now also distinguishes post, audience, kind and
  anchor. Identical private and public submissions retain separate IDs, while
  genuine repeated submissions still converge.
- **P2 — Private mentions could notify other readers.** Private creation now skips
  mention delivery. Private notes also have no public reply/reaction/acceptance
  controls; direct public actions reject them. A private mention regression
  verifies that no notification is stored.
- **P2 — Returning email sign-in was rejected as a taken handle.** The original
  email owner can request another login link when email delivery is configured.
  Existing-account links are never exposed through the no-mail fallback or the
  former development shortcut. Delivery to a real inbox was not exercised.
- **P2 — Syntax colors were invalid CSS.** Both Shiki themes emitted hex values
  without `#`. Both themes now render valid token colors. QA verified all 27
  advertised language options and readable escaped fallbacks. Phone-width code
  scrolling and exact snippet text also passed.
- **P2 — Extra blank lines surrounded code.** Template whitespace inside `pre`
  increased the tested block height by about 125px. The renderer now emits only
  the code elements there; live DOM verification found no extra text nodes.
- **P3 — Reopened composer showed the wrong note-kind hint.** The hint now follows
  the retained selected kind.

## Second review repairs

The additional independent account/notes QA reproduced five further defects;
all five reproductions now assert the repaired behavior and pass.

- Signed-out repeat submissions no longer match a claimed account through its
  old browser ID. Publication root repeats now match nullable targets correctly.
- Public reply counts exclude private legacy replies.
- Requesting a replacement claim link invalidates earlier pending claims for
  that browser. Independent browsers still compete under the ownership checks.
- Legacy anchor recovery reconstructs the original uncollapsed coordinate system
  before mapping whitespace. It requires exact source/context proof and agreement
  with the current rendered text, preventing recovery onto the wrong phrase.
- Rendered selections preserve literal markdown inside code and unsafe links
  displayed as text. Note painting maps offsets past markup, distinguishes
  repeated phrases, and excludes unselected punctuation. Personal highlights
  take precedence over overlapping note marks without hiding other highlights.
- Highlight toggles operate on individual normalized quotes and the selected
  revision, protect claimed ownership, and permit removing stale saved quotes.
  The API validates revision ownership; transactions handle concurrent toggles.
  The client prevents duplicate clicks and displays failures. Successful toggles
  reload the article to refresh persisted marks and removal controls.

The local database anchor audit inspected 15 annotations, proved one recoverable
legacy anchor, and repaired that row. A subsequent audit found zero remaining
recoverable rows. The genuinely changed-text anchor remains unresolved rather
than being attached to invented text. The repair command defaults to read-only
audit; `--apply` rejects remote databases and backs up local SQLite first.
Backup: `C:\Users\vedan\AppData\Local\Temp\strata-anchor-backup-Rt31pH\before-repair.db`.

## Claim redirect finding

The reported HTTP 303 is the form's normal redirect. Browser verification followed
it successfully to `/write#handle`. The claim endpoint now requires the browser's
identity cookie instead of trusting the submitted anonymous-ID field, rejects
cross-origin requests, and provides a readable missing-cookie error.

## Highlighting performance

Highlighting stays on the server. A shared JavaScript regex engine replaces the
WASM engine; document languages load in parallel, and concurrent requests reuse
the same grammar loads. Plain-text and unknown-language blocks bypass grammar
initialization. No browser highlighter was added. This follows Shiki's
[performance guidance](https://shiki.style/guide/best-performance).

## Validation

- `npm run check`: zero errors and warnings; 12 existing informational hints.
- `npm run build`: passed; two existing ineffective-dynamic-import notices.
- `npm run lint:design`: passed.
- `npm run test:anchors`: 14 assertions passed.
- `npm run test:repeat`: 10 assertions passed, including concurrent submissions.
- `npm run test:note-boundaries`: 13 assertions passed on a fresh temporary DB.
- `npm run test:annotation-privacy`: 27 API/repository assertions passed on an
  isolated snapshot, including another browser, same-browser account switching,
  private/public visibility and multiline/inline anchors.
- `npm run test:highlights`: 14 isolated regression checks passed.
- `npm run test:account-notes`: all five second-review scenarios passed.
- First-round Chromium browser QA: 16 assertions passed. Both accounts were claimed through
  the UI in independent browser contexts, without injected login cookies. Notes
  and highlights were created and checked after reload. Application persistence
  was real on the isolated snapshot.
- Second-round T3 browser checks verified historical highlights, independent
  selections, formatted text, stale-page removal, visible error handling and
  the existing removal form. Error-display cases used injected failures.
- Root T3 browser verification created a note through the real API and reloaded
  formatted prose. The marked text was exactly `target words`, preceding bold
  formatting remained intact, and the period remained outside the note mark.
  Screenshot: `C:\Users\vedan\.t3\userdata\browser-artifacts\browser-screenshot-localhost-muxv48kd-7e1ce6fd.png`.

T3 preview was used first. When it became unavailable for the delegated browser
sessions, QA completed using Playwright. Only the development reload socket was
disabled during the isolated browser run. The isolated QA server was stopped.

Browser evidence is saved in
`output/playwright/annotation-privacy-qa/evidence.json`, with `owner.png`,
`second-account.png` and browser traces beside it. The reusable browser harness
is `scripts/check-annotation-privacy-browser-qa.mjs`; its header documents the
local Playwright module and scratch-DB prerequisites.

Production behavior, remote LibSQL, real email delivery and deployment performance
were not validated. Some Windows
test runs deferred deletion of locked temporary DB directories; this did not
affect test assertions or the application's database.
