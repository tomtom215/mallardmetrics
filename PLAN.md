# Overhaul plan (December 2026)

Order is strict: each phase assumes the ones before it. `[R]` = reproduced on the
running binary during the review, `[V]` = verified by command, `[C]` = read in code.
An item is ticked only when its "done when" has been run.

## Phase 1: the product loses data or can be taken over

- [x] 1.1 Tracker records nothing when served from another origin, i.e. as documented. `sendBeacon` + JSON needs a credentialed preflight that `*` cannot satisfy. Since v0.2.0. `[R]` Done when a real browser on a second origin records every pageview, in CI.
- [x] 1.2 Unreadable or corrupt `admin.json` reopens first-run setup to anyone. `[R]` Done when startup refuses instead, with a test per failure mode.
- [x] 1.3 Unreadable `api_keys.json`, `share_links.json`, `segments.json` are silently replaced. `[R]` Done when startup refuses and the file is untouched.
- [x] 1.4 Per-site limit is spent before the per-IP limit, so one client locks out a site (27 of 30 visitors rejected). `[R]`
- [x] 1.5 Accepted events live only in memory for up to 60 s; `kill -9` lost 20 of 20, and "realtime" lags by the same. `[R]` Done when events are committed to DuckDB within about a second and survive `kill -9`.
- [x] 1.6 One failed backup breaks all later ones until restart. `[R]`

## Phase 2: no release can be cut

- [x] 2.1 Update every dependency; clear the RustSec findings. `[V]`
- [x] 2.2 DuckDB 1.5.6 to 2.0.1, as its own step: upgrade of an existing database, extension, full suite.
- [x] 2.3 Rust 1.98.0 to 1.100.1 everywhere it is pinned.
- [x] 2.4 Runtime image: debian12 distroless is no longer built; move to debian13. `[V]`
- [x] 2.5 Release matrix uses the retired `macos-14`. `[V]`
- [x] 2.6 Refresh action and tool pins; stop Dependabot folding DuckDB majors into the routine group. `[V]`
- [x] 2.9 CI rebuild: DuckDB compiled once per run instead of once per job, no duplicate push + PR runs, no job repeating another's tests, browser tests included. Done when wall time and billed minutes are measured before and after.
- [x] 2.7 Delete the 3.8 MB ShellCheck wheel. `[V]`
- [x] 2.8 The two share rate-limit tests depend on timing. `[V]`

## Phase 3: one client can stall everyone

- [x] 3.1 Readers are handed out round-robin, so requests wait behind a busy one while others idle; the wait is outside the queue budget. `[R]`
- [x] 3.2 Raw export holds a reader and the tier lock for as long as the client downloads; four stop the dashboard and ingestion. `[R]`
- [x] 3.3 Anonymous readiness probes can exhaust the blocking pool. `[R]`
- [x] 3.4 Cancelled requests: erasure leaves erased data cached and unlogged; Parquet export leaks files. `[R]`
- [x] 3.5 Query cache is bounded by entries, not bytes. `[R]`
- [x] 3.6 `/api/sites` answers 200 with zeros on failure and is uncached. `[R]`

## Phase 4: wrong numbers

- [x] 4.1 Sources and UTM reports count every second pageview as "(unknown)". Attribute to the visit's entry. `[R]`
- [x] 4.2 `replaceState` and a second script tag inflate pageviews. `[R]`
- [x] 4.3 Tracker errors can break the host page's router; callbacks never fire when opted out. `[R]`
- [x] 4.4 Filter values containing `;` or `!=` are rejected or misread. `[R]`
- [x] 4.5 `event=*` poisons the property cache. `[R]`
- [x] 4.6 Referrer source skips sanitising; own-site, app and country-domain referrers are misfiled; no AI assistants. `[R]`
- [x] 4.7 "Today" is compared with the whole of yesterday. `[R]`
- [x] 4.8 Malformed input answers 500. `[R]`

## Phase 5: alerts, reports, importer

- [x] 5.1 A 6 s receiver outage loses an alert or report for good. `[R]`
- [x] 5.2 Queue drops reports beyond 64 sites. `[R]`
- [x] 5.3 HTTP client: 1xx, early close and many headers are treated as permanent failure. `[R]`
- [x] 5.4 False `flush_stalled`; `traffic_baseline_weeks = 1` disables alerts; outage reported as resolved in a quiet hour; midnight report misses late events. `[R]`
- [x] 5.5 Importer drops events across files when timestamps are rounded; prints unsanitised input. `[R]`

## Phase 6: dashboard

- [x] 6.1 State bugs: stale responses, labels not matching data, previous site's numbers, share link in the same tab, failed sign-out, copied links. `[R]`
- [x] 6.2 Accessibility: chart readout, focus loss, forced colours, scrollable table. `[R]`
- [x] 6.3 Split `app.js` (2,426 lines) into modules with unit tests; keep the no-build design.
- [x] 6.4 Update Preact; record source and hash of vendored files.
- [x] 6.5 Layout: headline hierarchy, two-column phone cards, data freshness, "today" drawn only to now.

## Phase 7: deployment, privacy, documentation

- [x] 7.1 Salts derive from one permanent secret, so old visitor IDs can be recomputed. Random, expiring salts. `[C]`
- [x] 7.2 `setup.sh`: SSH hardening can be overridden while reporting success; documented variables are ignored. `[V]`
- [x] 7.3 Compose silently drops `MALLARD_GDPR_MODE` and others; placeholders accepted. `[V]`
- [x] 7.4 Caddy replaces the app's CSP with a weaker one. `[V]`
- [x] 7.5 Backups and restore docs omit files; encryption claim is wrong. `[C]`
- [x] 7.6 `security.txt` expires 2027-01-01, hard-coded. `[V]`
- [x] 7.7 `--healthcheck` and `--install-extension` ignore the config file. `[R]`
- [x] 7.8 Scripts: checks that cannot fail or pass falsely (`absent()` in the smoke test, `shutdown-race-test.py`).
- [x] 7.9 Docs: fix false claims, merge duplicates, cut filler. Remove history-telling from code comments.

## Phase 8: findings of an independent review of phases 1 to 7

- [x] 8.1 A share link limited to some pages showed sources recorded on other pages, in realtime as well.
- [x] 8.2 Source reports sorted every event three times; filtering on a source ran into the query deadline at 9 million events.
- [x] 8.3 `utm_source=chatgpt.com`, `fb` and the like landed in the wrong channel.
- [x] 8.4 A visit's source and tags could come from different events.
- [x] 8.5 With rounded timestamps "the same time of day" was wrong by up to an hour.
- [x] 8.6 A clock that was ahead once stopped the rotation of visitor IDs.
- [x] 8.7 One stalled download blocked all exports for 10 minutes.
- [x] 8.8 One message the webhook receiver could not take held up all later ones.
- [x] 8.9 A visit across midnight lost its source, depending on when events were flushed.
