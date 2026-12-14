# Architecture

One Rust process receives events, stores them, answers queries and serves the dashboard.
DuckDB runs inside it.

```mermaid
flowchart LR
    T["Tracking script"] -->|"POST /api/event"| B["Memory buffer"]
    B -->|"about every second"| H["mallard.duckdb"]
    H -->|"every 5 minutes"| P["Parquet files\none folder per site and day"]
    H --> Q["Reports"]
    P --> Q
    Q --> D["Dashboard and API"]
```

## Receiving events

`src/ingest/handler.rs` checks each event in this order: body size, JSON, origin, field
lengths, site ID, client rate limit, site rate limit, bot, datacenter. It then looks up
the location, computes the visitor ID, forgets the address, and puts the event in memory.
A request never waits for the disk.

## Storing events

- **Commit** (`src/ingest/buffer.rs`): everything in memory is written to the `events`
  table in one transaction, every `commit_interval_ms` or after `flush_event_count`
  events. If it fails, the events go back into memory.
- **Flush** (`src/storage/parquet.rs`): every `flush_interval_secs`, the rows of each site
  and day are written to `NNNN.parquet.pending` and synced, deleted from the table, and the
  file is renamed to `NNNN.parquet`. One flush handles at most 256 site-days.
- **Recovery**: at startup, a `.pending` file whose rows are all still in the table is a
  duplicate and is deleted; otherwise it is the only copy and is renamed.
- **Compaction**: once a day's folder has `compact_after_files` files of one size class,
  they are merged into one of the next class (`NNNN.m1.parquet`).

Reports read the view `events_all`, the table plus the Parquet files. While rows move from
one to the other they would be visible twice or not at all. The **tier lock** prevents
that: queries hold it shared, and flush, the final step of compaction, retention, erasure
and backup hold it alone.

## Answering queries

- Reports run on `read_connections` connections, separate from the one that stores
  events. As many run at once as there are connections; others wait up to
  `query_queue_wait_secs`.
- A query that runs longer than `query_deadline_secs` is interrupted.
- Most reports open only the files of the requested site and days (`src/query/scoped.rs`).
- Results are cached for `cache_ttl_secs`. Erasure clears the site's results, and a result
  computed before the erasure is not stored after it.
- Raw and Parquet exports are written to a file first, so a slow download holds neither a
  connection nor the tier lock.

Any code that needs both takes the tier lock **before** the writer connection. A reader
that cannot get the tier lock lets go of its connection before waiting.

## Stopping

On `SIGTERM` the server stops accepting connections, finishes open requests, and writes
what is left to the database and to Parquet files. Each of the two phases may take
`shutdown_timeout_secs`.

## The behavioral extension

DuckDB loads it at run time from `data_dir/extensions`. Only funnels, retention, sequences
and flow use it. Visits are computed in plain SQL (`src/query/sessions.rs`). DuckDB's JSON
and Parquet support is compiled in.

## Dashboard

Plain JavaScript modules with Preact and HTM, embedded in the binary. There is no build
step.

## Module map

| Path | Purpose |
|---|---|
| `src/main.rs` | Startup, background tasks, command-line options, shutdown |
| `src/config.rs` | Settings |
| `src/server.rs` | Routes, headers, health, `/metrics` |
| `src/test_support.rs` | Server state for tests |
| `src/ingest/handler.rs` | `/api/event`; the client's address |
| `src/ingest/buffer.rs` | Memory buffer, commit, flush |
| `src/ingest/visitor_id.rs` | Visitor IDs and salts |
| `src/ingest/referrer.rs` | Names and kinds of referring sites |
| `src/ingest/useragent.rs`, `geoip.rs`, `asn.rs`, `ratelimit.rs` | Browser and bots, location, datacenter filter, rate limits |
| `src/ingest/extras.rs` | Serves the optional tracker script |
| `src/storage/parquet.rs` | Flush, recovery, compaction, retention, erasure |
| `src/storage/schema.rs`, `migrations.rs` | Table, view, extension, schema version |
| `src/storage/backup.rs` | Online backup |
| `src/storage/mod.rs` | Tier lock, reader connections |
| `src/query/mod.rs`, `scoped.rs` | Site, range and filters; which files to open |
| `src/query/sessions.rs`, `metrics.rs`, `timeseries.rs`, `breakdowns.rs` | Visits, headline figures, time series, breakdowns and channels |
| `src/query/realtime.rs`, `events.rs`, `revenue.rs` | Realtime, goals and properties, revenue |
| `src/query/funnel.rs`, `retention.rs`, `sequences.rs`, `flow.rs`, `extension.rs` | Reports that use the extension; loading it |
| `src/query/export.rs`, `parquet_export.rs`, `cache.rs` | Exports, cache |
| `src/api/stats.rs` | Report routes, query slots and deadline, erasure |
| `src/api/export.rs`, `admin.rs` | Download routes, backup route |
| `src/api/auth.rs` | Password, sessions, API keys, lockout |
| `src/api/share.rs`, `segments.rs` | Share links, saved segments |
| `src/api/persist.rs`, `errors.rs` | JSON files on disk, error answers |
| `src/alerts/` | Webhook alerts and reports |
| `src/import/` | GA4 import |
| `src/dashboard/` | Dashboard files and the tracker route |
| `src/dashboard/assets/` | `app.js` (the page), `base.js`, `view.js`, `chart.js`, `reports.js`, `tools.js`, `share.js`, `api.js`, `format.js`, `theme.js`; `preact.js` and `htm.js` are third-party |
| `tracking/` | The two tracker scripts |
