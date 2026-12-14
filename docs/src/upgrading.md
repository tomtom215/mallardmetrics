# Upgrading from 0.2.0

## The 0.2.0 tracker recorded nothing on other domains

If your pages load the 0.2.0 script from another domain (a site on `example.com` with
Mallard on `analytics.example.com`, which is the documented setup), **no pageview was
recorded**. The browser blocked every one (CORS), and nothing in Mallard said so. Only
pages on the same origin as the server, calls with a `callback`, and events posted by
other clients arrived.

Upgrading the server fixes it; your pages need no change. Browsers may use the old
script for up to an hour. The missing pageviews cannot be recovered.

## Before you start

1. Take a backup: stop the server, copy the data directory, start it again.
2. Write down a few figures for a finished week with exact dates, to compare later.
3. If the container runs with a bind-mounted data directory, make sure UID 65532 owns
   it: `sudo chown -R 65532:65532 <data dir>`.

The database needs no migration. Files written by DuckDB 1.5.6 open in place under
2.0.1, and going back to 1.5.6 was tested and works. 0.2.0 contains DuckDB 1.5.5, which
was not part of that test: keep the backup.

## The server may refuse to start

| Cause | Fix |
|---|---|
| `MALLARD_SECRET` is shorter than 16 characters | Use a longer one. Every visitor then gets a new ID. |
| `MALLARD_ADMIN_PASSWORD` is shorter than 12 characters or very common | Use a better one. |
| `admin.json` exists but cannot be read or is damaged | Fix its owner, restore it, or set `MALLARD_ADMIN_PASSWORD`. Deleting it lets the first visitor set a new password. |
| `.secret`, `api_keys.json`, `share_links.json` or `segments.json` exists but cannot be read | Fix the owner and permissions. |
| `login_lockout_secs = 0` | Use a positive value, or `max_login_attempts = 0` to turn the lockout off. |
| The data directory's path contains `*`, `?`, `[` or `]` | Move it. |
| The production compose file: a required value in `deploy/.env` is empty | Fill in `DOMAIN`, `ACME_EMAIL`, `CLOUDFLARE_API_TOKEN`, `MALLARD_SECRET`, `MALLARD_ADMIN_PASSWORD` and `MALLARD_METRICS_TOKEN`. |

## Things to change

- **Alpine and other musl systems.** There is no musl build any more, because the
  `behavioral` extension does not exist for musl. Linux binaries need glibc 2.36 or
  later (Debian 12, Ubuntu 24.04). Elsewhere, use the image.
- **The extension.** A new DuckDB needs a new copy. With internet access it is
  downloaded on the next start. On an isolated network run `--install-extension` again:
  [Running the install step](troubleshooting.md#installing-the-extension-without-internet).
- **Reverse proxy.** The client address is now taken from the right end of
  `X-Forwarded-For`. One proxy needs no change. With a CDN in front of your proxy, set
  `MALLARD_TRUSTED_PROXY_HOPS=2`.
- **Monitoring.** `mallard_buffer_flush_failures_total` from pre-release builds is now
  `mallard_commit_failures_total`. `/health/detailed` answers `503` when reports cannot
  read stored files, and no longer contains `auth_configured`, `active_sessions` and
  `trust_proxy_headers`.
- **Stop timeout.** Give the container 45 seconds to stop (`stop_grace_period: 45s`).
- **Backups.** The 0.2.0 cron job copied the database while the server was writing to
  it; such a copy may not open. It wrote to `/srv/mallard/backup`. Running the new
  `setup.sh` replaces it with `deploy/backup.sh`.

## API changes

| Change | What to do |
|---|---|
| `behavioral_available` on `/api/stats/main` is now `sessions_available` | Rename it. `sessions_unavailable_reason` is only ever `"timestamps_rounded"`. |
| Errors carry a `code` next to `error` | Use the code, not the text. |
| A query that runs too long is `504`, not `400` | Ask for a shorter range. |
| One of `start_date` and `end_date` without the other is `400` | Send both. |
| `limit` above the maximum, or 0, is `400` | Stay in range. |
| Login and setup return no token in the body | Use the cookie. |
| Filter values write `%`, `;`, `=` and `!` as `%25`, `%3B`, `%3D` and `%21` | Escape them. |
| Only one raw and one Parquet export can run at a time | Retry after a `429`. |
| Time series above 120 days come in weekly buckets | Expect `date` to be a Monday. |
| GDPR erasure can answer `500` with `"status": "partial"` | Repeat the request. |

## Numbers that change

Do not compare these across the upgrade:

- **Visitors.** Everyone active in the current salt period (by default, today) is
  counted once more, because IDs are now made with a random salt.
- **Sources, referrers and UTM tags** are credited to the whole visit instead of only
  its first page. Far fewer rows say `(unknown)`.
- **Pageviews.** A `replaceState` that only edits the query no longer counts.
- **Visits, bounce rate, duration, entry and exit pages, flow** have new definitions;
  see [Metric Definitions](metric-definitions.md).
- **`7d`** is seven days; it was eight. `30d` was 31.
- **Comparisons** for a range that includes today stop at the same time of day.

To see the effect on your own data, run the old and the new version on two copies of
the data directory and ask both for the same past dates.

## Afterwards

```bash
curl -s https://analytics.example.com/health/detailed
```

`status` should be `ok` and `behavioral_version` should not be `null`. Then open one of
your pages and check that it appears in the dashboard within a few seconds.
