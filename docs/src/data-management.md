# Data Management

## The life of an event

1. The server accepts it (`202`) and keeps it in memory.
2. After about a second (`commit_interval_ms`) it is written to the database
   `mallard.duckdb`. From here it survives a crash and appears in reports.
3. Every five minutes (`flush_interval_secs`) the events in the database are moved to
   Parquet files, one folder per site and day.

A process that is killed outright (`kill -9`, power loss) loses at most the last second. A
normal stop loses nothing.

If the database cannot be written, for example because the disk is full, events stay in
memory and are retried. At `max_buffered_events` new ones are refused with `503` and lost.
If only the Parquet files cannot be written, events stay in the database, and reports
still include them.

## The data directory

```
data/
├── mallard.duckdb        events not yet moved to Parquet
├── events/
│   └── site_id=example.com/
│       └── date=2026-12-14/
│           ├── 0001.parquet
│           └── 0025.m1.parquet     several files merged into one
├── extensions/           the behavioral extension
├── backups/              online backups
├── exports/              files being downloaded
├── .secret               key for visitor IDs, if MALLARD_SECRET is not set
├── salt.json             the random part of the current visitor-ID salt
├── admin.json            admin password hash, if it was set in the dashboard
├── api_keys.json         hashes of API keys
├── share_links.json      share links
└── segments.json         saved segments
```

Do not edit or delete files in `events/` while the server runs. After a crash you may see
files ending in `.pending`, `.del` or `.tmp`; the next start cleans them up. A file ending
in `.pending.corrupt` could not be read and is kept for you to look at.

A day's files are merged once there are `compact_after_files` of them (default 24).

## Keeping and deleting

- **Retention.** With `retention_days` set, days older than that are deleted at startup
  and once a day. The days are UTC days.
- **Erasure.** [`DELETE /api/gdpr/erase`](api-reference/stats.md#delete-apigdprerase)
  deletes one site's events for a range of days.
- Neither touches [backups](backup-restore.md).

## Reading the files yourself

The Parquet files are ordinary and can be read while the server runs, for example with
the DuckDB command line:

```sql
SELECT CAST(timestamp AS DATE) AS day,
       COUNT(DISTINCT visitor_id) AS visitors,
       COUNT(*) FILTER (WHERE event_name = 'pageview') AS pageviews
FROM read_parquet('data/events/site_id=example.com/**/*.parquet')
GROUP BY day ORDER BY day DESC;
```

They lack the last few minutes, which are still in the database.

## Schema

| Column | Type | Content |
|---|---|---|
| `site_id` | VARCHAR | The site |
| `visitor_id` | VARCHAR | [Visitor ID](privacy-gdpr.md#the-visitor-id), 64 hex digits; imported rows start with `imp:` |
| `timestamp` | TIMESTAMP | UTC |
| `event_name` | VARCHAR | `pageview` or your own |
| `pathname` | VARCHAR | Path, without query and without a trailing slash |
| `hostname` | VARCHAR | The site ID again; the page's host for imported rows |
| `referrer` | VARCHAR | Referrer address |
| `referrer_source` | VARCHAR | Name of the referring site |
| `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term` | VARCHAR | Campaign tags |
| `browser`, `browser_version`, `os`, `os_version` | VARCHAR | |
| `device_type` | VARCHAR | `desktop`, `mobile` or `tablet` |
| `screen_size` | VARCHAR | Window width in CSS pixels |
| `country_code` | VARCHAR | Two-letter code |
| `region`, `city` | VARCHAR | English names |
| `props` | VARCHAR | Custom properties as JSON |
| `revenue_amount` | DECIMAL(12,2) | |
| `revenue_currency` | VARCHAR | Three-letter code |
