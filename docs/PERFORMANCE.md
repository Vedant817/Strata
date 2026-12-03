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
cookie identifiers are collected. No metrics are sent to another service. The
endpoint bounds requests at 512 bytes, rejects foreign origins and invalid
values, and limits writes per process. This is not a durable cross-instance rate limiter.
The server also honors DNT/GPC request headers. Valid samples increment fixed
daily histogram buckets in the existing first-party database; there is no
per-visit row. Writes are atomic across metrics, and a failed write returns 503.
The report uses the latest 28 UTC days, and collection prunes older counts.
This avoids depending on the hosting provider's short runtime-log retention.

Read the durable aggregates (read-only, skips migrations):

```sh
npm run report:vitals
```

The JSON report gives a p75 **interval**, because fixed buckets discard precise
per-visit values. It marks groups below 100 samples `insufficient-data`; this is
a reporting guard, not a guarantee of representativeness above 100. Zero rows
also means insufficient data. Mobile/desktop and page categories stay separate.
Worst interaction duration remains diagnostic and must not be called field INP.

For historical exports from the earlier log-only collector, run:

```sh
node scripts/vitals-report.mjs < runtime-messages.jsonl
```

The legacy report prints counts and marks small samples as insufficient. It
does not backfill durable aggregates or establish production acceptance.

## Dependencies

Compatible updates remove the reported advisories. `path-to-regexp` is overridden
within major 6 to its patched release; the retired esbuild-kit loader receives
patched esbuild. `@mapbox/node-pre-gyp` is overridden onto `tar` 8.0.2 or newer
because every release through 8.0.1 is a high advisory. This repository only
loads that package's version locator through `@vercel/nft`. It does not pipe
archives into `tar.extract`, which in tar 8 returns a promise instead of a
stream, or pack binaries with `tar.create`'s callback form. Check both `npm audit` and `npm audit --omit=dev`, exercise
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

## Article response latency and hostname repair

The custom hostname resolved differently through the Vercel and Appwrite DNS
zones. Appwrite's wildcard CNAME sent Strata to appwrite.network, which produced
a wrong-host certificate through Kernel. The Appwrite zone now has a specific
`strata` CNAME to Vercel's project-recommended target,
`362d8c70354083c3.vercel-dns-017.com`, TTL 300. An additive root CAA record,
`0 issue "letsencrypt.org"`, permits Vercel certificate issuance while retaining
the Appwrite issuer. Existing cached wildcard answers can live for their former
3600-second TTL. Verify both DNS authorities, public resolvers and live HTTPS.

Rechecked on 2026-12-03: normal HTTPS validates and returns 200; the local
resolver, Cloudflare and Google no longer return Appwrite IPv6 addresses.
Both Appwrite authorities return the specific Vercel CNAME. Vercel reports
`misconfigured: false` with no conflicts, and a fresh Kernel browser loads the
custom-domain article over HTTPS. An empty AAAA answer is expected here:
[Vercel documents that IPv6 is unsupported](https://vercel.com/docs/domains/troubleshooting).

The remaining field-data requirement is measurement, not a DNS repair.
[Google defines field assessment using real page views at p75](https://web.dev/articles/vitals).
Synthetic browser runs must not populate the production histogram; force DNT
and/or block the beacon for synthetic browsing. The TestSprite API boundary
test submits only opt-outs or invalid input, so it cannot add fake measurements.

Responses expose numeric `Server-Timing` fields: middleware `ssr`, `access`,
`render`, article `article_data`, `graph`, `personalized`, `db_ready`, and remote
`db_http` call totals. These contain no SQL, credentials, hosts or reader IDs.
Durations overlap; do not sum them into request latency. The header excludes
process startup before middleware, unconsumed streamed work, network transit and
edge queueing. On a CDN HIT it describes the cached origin response.

Read-only probes (no migrations or writes):

```sh
node --env-file=.env --import tsx scripts/profile-db.ts
node --env-file=.env --import tsx scripts/profile-article-data.ts
```

The article data probe identified graph loading as the critical branch: its
three SQL reads required two network stages. A single batch now obtains links,
forks and visible candidate nodes using SQL subqueries for candidate IDs.
Private/draft exclusion, fork relationships, version counts and focal scope have
regression coverage. In the same local-to-remote-DB probe, total HTTP requests
for revision/history/notes/graph fell from six to four; warm graph reads took
173–179ms after the change instead of 331–640ms before. These small paired
screens establish fewer round trips, not a production latency percentile.

An anonymous article then still paid for that work *after* the slug lookup.
Middleware now loads the post, the previous revision body, version metadata,
both neighbours, mentions, public notes, the participant count and the
neighbourhood in one libsql batch. Each statement addresses the post with a
slug subquery, because a batch cannot read another statement's result. The
page renders that document. A signed-in reader still takes a later round trip
for highlights, lists and private notes, which depend on the session resolved
beside the batch. On that anonymous path `db_http` is one call, and `graph`
is inside it rather than its own timer. `article_data` records the batch.
Do not sum it with `access`: `access` already includes the same wait.

The front page is the same shape of wait: the post list, the start-here list
and its items, the status counts and the topics used to be five libsql calls.
`loadFrontPage` sends them as one batch. The list items address the list with
a slug subquery. `home_data` is not a separate timer; the calls sit inside `ssr`.
