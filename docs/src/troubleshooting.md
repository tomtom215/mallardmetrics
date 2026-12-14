# Troubleshooting

Look here first:

```bash
curl -s http://localhost:8000/health/detailed
docker compose logs mallard-metrics | head -20   # in the production setup the service is `mallard`
```

## The server does not start

The last line of the output says why.

| Message | Fix |
|---|---|
| `Configuration error: ...` | The text names the setting. |
| `MALLARD_SECRET is shorter than 16 characters` | Use a longer one. |
| `MALLARD_ADMIN_PASSWORD rejected: ...` | At least 12 characters, and not a common one. |
| `cannot use the stored admin password ...` | `admin.json` is damaged or cannot be read. Fix its owner, restore it, or set `MALLARD_ADMIN_PASSWORD`. If you delete it, the next visitor can set the password. |
| `cannot read .../api_keys.json`, `share_links.json`, `segments.json` or `.secret` | Wrong owner. In a container the files must belong to user 65532: `sudo chown -R 65532:65532 <data dir>`. |
| `could not open ...mallard.duckdb` | Wrong owner, or another Mallard process uses the directory. |
| `the database is at schema version ...` | The data was written by a newer version. |
| `Failed to bind to ...` | The port is in use. |

A value that cannot be parsed, such as `MALLARD_PORT=abc`, does not stop the server. It is
ignored with a warning at the top of the log.

## No data in the dashboard

1. Is the script on the page, and does the browser's network tab show a `POST` to
   `/api/event`? It sends nothing from `localhost`, `file:` pages and private addresses, and
   nothing if `mallard_ignore` is set. Ad blockers may block it.
2. What was the answer?
   - `202`: accepted, or dropped as a bot. Scripts need a browser-like `User-Agent`.
   - `403`: the site is not in `MALLARD_SITE_IDS`.
   - `429`: a rate limit.
   - `400` or `422`: see [the errors](api-reference/ingestion.md#errors).
3. Does the script come from Mallard 0.2.0? It
   [records nothing on other domains](upgrading.md). Browsers keep a script for an hour.
4. Are the site and the period right? Days are UTC days.

Accepted events appear after about a second. `buffered_events` on `/health/detailed` that
keeps growing means the database cannot be written: see [Disk full](#disk-full).

## Funnels, retention, sequences or flow answer 503

- `session_data_unavailable`: `gdpr_mode` or `round_timestamps` is on. See
  [GDPR mode](privacy-gdpr.md#gdpr-mode).
- `behavioral_unavailable`: the extension is not loaded. Look for `Behavioral extension
  unavailable` in the log:

| Error in the log | Cause |
|---|---|
| `Failed to download extension` | No internet access, or a firewall that blocks port 80. [Install it without internet](#installing-the-extension-without-internet). |
| The same, with `musl` in the address | Alpine or another musl system. Use the image, or a glibc system. |
| `is older than the required` | An old copy. Delete `data_dir/extensions` and restart. |
| `Can't find the home directory`, or the directory cannot be created | `MALLARD_EXTENSION_DIR` is not writable. |

The server tries again every minute.

## Installing the extension without internet

Run this where `community-extensions.duckdb.org` can be reached over HTTP, with the same
data directory:

```bash
docker run --rm --user 65532:65532 -v <data dir or volume>:/data <image> --install-extension
```

or, without Docker:

```bash
MALLARD_DATA_DIR=/path/to/data mallard-metrics --install-extension
```

Then restart the server. It does not touch the database, so the server may be running.
Alternatively run it on any other machine with the same Mallard version and processor type,
and copy its `extensions/` directory into the data directory.

## Errors from the API

| Answer | Meaning | What to do |
|---|---|---|
| `429` from `/api/event` | Rate limit | Raise it. Behind a proxy, check `trust_proxy_headers`: without it all visitors share one limit. |
| `429` from a report | All report slots were busy for 5 seconds, or an export is running | Try again |
| `429` at login | Locked out | Wait five minutes, or restart the server |
| `504` from a report | The query took longer than 20 seconds | Choose fewer days; give DuckDB more memory or threads |
| `503` from `/api/event` | The database cannot be written, or the server is stopping | See [Disk full](#disk-full) |
| `401` on every admin route | No admin password has been set | Set one |
| `403` on admin routes | A `ReadOnly` key, or `MALLARD_DASHBOARD_ORIGIN` is not the address in your browser | |

## Disk full

`mallard_commit_failures_total` or `mallard_flush_failures_total` rises and the log shows
`Could not commit events` or `Periodic flush failed`. Events are kept in memory and retried.
At `max_buffered_events` (default 100,000) new ones are lost and counted in
`mallard_events_dropped_total`.

Make room: delete old [online backups](backup-restore.md#online-backup), lower
`retention_days` and restart, or enlarge the disk. Do not restart before there is room if
`buffered_events` is high: what is in memory would be lost. Writing resumes by itself.

## Stored files are not read

`/health/detailed` answers `503` with `"cold_tier": "degraded"`: there are Parquet files, but
reports cannot read them and leave them out. The log says `Could not build the events_all
view`. Usually a file is damaged or has the wrong owner, or the data directory was changed
while the server ran. Fix that and restart.

## After a crash

Nothing needs to be done. The next start finishes interrupted writes. A crash loses at most
the last second of events. If the log mentions a file set aside as `.corrupt`, that file
could not be read; restore the day from a backup.

`Connections did not drain in time` or `Graceful shutdown flush timed out` means the server
was stopped too quickly. Give it 45 seconds.

## All visitors look like one, or everybody is locked out

Mallard sees your proxy's address instead of the visitors'. See
[Behind a proxy](configuration.md#behind-a-proxy).

## Forgotten password

Set `MALLARD_ADMIN_PASSWORD` to a new one and restart, with `docker compose up -d` so that
the change is read. It overrides the password set in the dashboard.

## A share link no longer works

It was revoked, has expired or was cut off when it was copied. **Share links** in the
dashboard shows which. A link is `ms_` and 64 characters after `#share=`.
