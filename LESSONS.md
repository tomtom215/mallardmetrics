# Lessons

Mistakes made here, and what to do instead. The numbers are fixed because code comments
refer to them; missing numbers were removed.

## DuckDB

**L1. `COPY ... TO` takes no parameters.** Nor do funnel steps and file paths. Validate the
value, then quote it.

**L2. Compile in every DuckDB extension you use.** Without the `parquet` and `json`
features DuckDB downloads them at the first query that needs them, which fails on a server
without internet access. The custom-property reports answered `500` there.

**L9. An extension can be missing at run time.** Answer `null` or `503` with a code. A 0
reads as "no data", and it was cached.

**L22. `INSTALL` does nothing if a file is already there.** A data directory keeps the
extension it first got, so the server checks its version. New versions also change
results: since 0.10.0 one event can complete several funnel steps, which is why
`strict_once` is the default.

**L26. Do not use `NOW()` or `CURRENT_TIMESTAMP` in queries.** They have a time zone, stored
times do not, and the conversion follows the server's locale. Compute the time in Rust
with `Utc::now().naive_utc()` and bind it.

**L28. The table and the Parquet files are not one transaction.** `events_all` lists the
files anew for every query, so while rows move they are visible twice or not at all. The
tier lock covers that moment. Only a test with a database on disk and several connections
can show the bug; with one connection in memory everything passes.

**L29. Check which platforms a dependency is published for, and where it writes.** The first
image was built with musl, for which the `behavioral` extension does not exist, and had no
writable home directory. It passed its health check and answered `503` on every funnel.

## Events and storage

**L20. Do not empty the buffer before the write has succeeded.** If it fails, the events go
back to the front.

**L27. Salt periods are counted from 1970, not from the start of the month.** Two dates five
days apart can be in different 30-day periods. Tests must compute dates from a period's
start.

**L34. A filter selects visits; it does not cut them.** Filtering events first turned a visit
to two pages into a bounce. One definition of a visit is shared by all reports
(`src/query/sessions.rs`), in plain SQL so that it works without the extension.

**L37. Test every point at which a crash can happen,** and let recovery compare contents, not
guess from circumstances. "The day still has rows in the table, so the file is a
duplicate" was wrong, and deleted the only copy.

**L49. An unreadable file is not a missing file.** Treating an unreadable `admin.json` as
"no password yet" opened the instance to the next visitor. Only "not found" means absent.

## Concurrency

**L19. Blocking work does not belong on the async threads.** DuckDB, files, password hashing
and locks that may wait go through `spawn_blocking`.

**L35. Do not wait for a lock while holding something its owner needs.** A reader that cannot
get the tier lock returns its connection, waits, and starts again.

**L50. A slow client must not hold a lock.** An export that was streamed while the query ran
held a connection and the tier lock for as long as the download took, and four of them
stopped everything. Write to a file first, then send it.

## Tracker

**L51. Test the tracker in a real browser, from another origin.** `sendBeacon` always sends
credentials; with a JSON body the browser asks for permission first, and the answer
`Access-Control-Allow-Origin: *` is not valid for credentials. Every pageview was blocked,
the script saw no error, and all tests passed because none used a browser.

**L52. A script on somebody else's page must not break it.** It must not throw, must run its
callback even when it sends nothing, and must survive being loaded twice.

## Security

**L30. Ask what a restart does to a credential held in memory.** Logged-out sessions are
fine. The admin password was also only in memory, so a restart let the next visitor set a
new one.

**L31. A shared fallback value turns protection into an outage.** Every login without a known
address counted as `"unknown"`, so five failures by anyone locked everyone out.

**L32. Trust `X-Forwarded-For` only where your own proxies wrote it:** counted from the right.
The left end is written by the client.

**L33. Count an attempt when it is admitted, not when it has failed.** Parallel guesses all
passed the check before the first failure was recorded. And when a table of clients is
full, drop the oldest entries; refusing new ones locks out real visitors.

**L39. A new kind of credential gets its own routes.** Share tokens open a separate list of
routes, so the question "what can a token reach" has a readable answer.

**L40. Put secrets where no server writes them down.** The share token is in the part of the
address after `#` and in a header. A test that a secret is *absent* from a log must also
check that something was logged.

**L41. Wrong and right credentials need separate limits.** Otherwise guessing uses up what
real users need.

**L42. Revoke in memory first, then on disk.** A full disk must not keep a link alive.

**L43. A filter is not a boundary.** Filters keep whole visits, so a share link limited to a
segment showed pages outside it. For share links, events outside the segment are removed
first.

**L44. Check a webhook's address when connecting, not in the URL.** A name can resolve to
something else a moment later. Resolve once, check every address, connect to that one.

**L45. Clean up visitor text before sending it to a chat.** Page paths and referrers can
contain mentions and links.

**L47. A protection that cannot work must stop startup.** A city database opens as a network
database and matches nothing.

**L53. A salt that can be computed again protects nothing.** Salts made from one permanent
secret let anyone with the secret recompute all old visitor IDs. Mix in random bytes and
destroy them.

## Tests

**L23. A test that reads the clock tests the clock.** Pass the time in.

**L24. `push` only touches memory.** A test that looks for stored events must call `commit()`
or `flush()` first, and read through `events_all`.

**L25. One failing test poisons a shared mutex** and makes every later test fail too. Recover
with `unwrap_or_else(PoisonError::into_inner)`.

**L36. Worktrees that share a target directory can run each other's test binaries.** Cargo's
file names do not include the path. Give each worktree its own `CARGO_TARGET_DIR`.

**L48. "Passes alone, fails under load" is a race.** Reproduce it under load, then fix the
race; do not retry.
