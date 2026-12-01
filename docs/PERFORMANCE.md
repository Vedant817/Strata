# Performance checks

Use Node >=22.23.4. `npm run test:rapid` creates a disposable database in the OS
temporary directory and runs the seed, diagnostics, build, size budgets, indexing
and payload regressions, publication and annotation privacy, import, compression,
anchor and sandbox checks. It never seeds the remote database from `.env`.
Additional suites can be selected: `npm run test:rapid -- db:seed test:content test:viewports test:field`.

The browser performance suite reports median LCP and interaction rounds, and
worst CLS. Missing CLS fails. Local targets remain 1500ms LCP, 200ms interaction
duration and 0.02 CLS. CI uses the same thresholds as local verification. These
are laboratory regressions, not claims about production field INP.

The payload regression checks home, an article, writing and privacy: inline JS
plus all emitted external JS must fit 100KiB; compressed HTML must fit 64KiB.
The separate build budget caps external JS at 40KiB and CSS at 48KiB.

Fonts use `optional` to avoid delayed swaps on machines without the Windows
fallback faces. Slow first visits may retain the fallback font; later views can
use the cached self-hosted face. Fonts are discovered normally rather than
preloaded ahead of the document's first paint. Sans is
Latin-only, avoiding unused script declarations in every response. Off-screen
prose uses automatic content visibility with remembered intrinsic sizes; browser
selection, notes, touch composition, highlights and depth switches are covered
by the interaction regression suite.
Syntax highlighting renders one token tree with both theme palettes in CSS
variables, so switching themes does not replace the code block's layout.

## Production measurements

Five percent of visits sample LCP, session-window CLS and worst observed event
interaction duration. The latter is a diagnostic, not field INP. DNT and Global
Privacy Control disable collection. Samples contain only numeric metrics,
home/article/other and mobile/desktop; no URLs, query strings, content, account or
cookie identifiers are logged. No metrics are sent to another service. The
endpoint bounds requests at 512 bytes, rejects foreign origins and invalid
values, and limits writes per process. Operational log retention follows the
hosting provider policy. This is not a durable cross-instance rate limiter.

Export runtime log message lines and run:

```sh
node scripts/vitals-report.mjs < runtime-messages.jsonl
```

The report prints sample counts and p75 by page/device category. Low sample
counts cannot establish production acceptance; lab results are kept separate.

## Dependencies

Compatible updates remove the reported advisories. `path-to-regexp` is overridden
within major 6 to its patched release; the retired esbuild-kit loader receives
patched esbuild. Check both `npm audit` and `npm audit --omit=dev`, exercise
`npx drizzle-kit generate` with a scratch config, and build both Node and Vercel
adapters before updating these overrides. Do not use forced adapter downgrades.

## Verification on 2026-12-01

Windows, Node 22.23.5, Chrome, isolated seeded SQLite databases. Five Slow 4G /
4x CPU lab samples per page, median timings and worst CLS:

- Article LCP: 1232ms; CLS: 0.0000; reading interactions: 64ms;
  document restyles: 176ms.
- Homepage LCP: 1212ms; CLS: 0.0000; document restyles: 104ms.
- Desktop/touch reader and author interactions: 75/75, including both syntax
  palettes on one token tree, selection, notes, highlights, persistence and publishing.
- Vitals browser checks: valid first-party sample accepted; DNT and GPC suppress
  transmission; duplicate lifecycle events do not duplicate samples.
- Rapid regression suite passes, including a deliberately failed FTS insertion
  that proves the old search index survives rollback.
- Dependency audit: zero advisories in the complete and production-only trees.
- Drizzle schema generation succeeds against a scratch output directory.

TestSprite also exercises navigation/preferences and search/discovery. Its mobile
plan was blocked because the cloud agent cannot set a 375px viewport; mobile
coverage comes from the local viewport and touch-interaction suites, rather than
claiming that blocked run passed. Production p75 acceptance requires traffic
after deployment and is not established by these lab measurements.
