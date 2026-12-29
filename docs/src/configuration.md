# Configuration

Settings come from an optional TOML file, given as the first argument, and from
environment variables. The environment wins. Everything has a default.

```bash
mallard-metrics /etc/mallard/mallard-metrics.toml
```

[`mallard-metrics.toml.example`](https://github.com/tomtom215/mallardmetrics/blob/main/mallard-metrics.toml.example)
lists every setting.

- A file that cannot be read, or that contains an unknown key, stops startup.
- A value out of range stops startup with `Configuration error: ...`.
- An environment value that cannot be parsed (`MALLARD_PORT=abc`) is only a warning in
  the log; the previous value stays.
- Booleans are `true/yes/on/1` and `false/no/off/0`.
- `--healthcheck`, `--install-extension` and `--test-webhook` take a file too:
  `mallard-metrics --healthcheck /etc/mallard/mallard-metrics.toml`.

In the tables, the TOML key is the first name and the environment variable the second.

## Secrets

These are read from the environment only, so the file can be shared.

| Variable | Default | Effect |
|---|---|---|
| `MALLARD_SECRET` | generated, saved in `data_dir/.secret` | Key for visitor IDs. At least 16 characters. Changing it gives every visitor a new ID. |
| `MALLARD_ADMIN_PASSWORD` | none | Dashboard password, at least 12 characters. Overrides a password set in the dashboard. Without any password, anyone who reaches the server can read reports and claim the instance. |
| `MALLARD_METRICS_TOKEN` | none | Bearer token for `/metrics`. Without it, `/metrics` is open. |
| `MALLARD_ALERTS_WEBHOOK_SECRET` | none | Signs webhook messages. At least 16 characters. |
| `RUST_LOG` | `mallard_metrics=info,tower_http=info` | Log filter. |

## Server and storage

| Key, variable | Default | Effect |
|---|---|---|
| `host` `MALLARD_HOST` | `0.0.0.0` | Listen address. Use `127.0.0.1` behind a proxy on the same machine. |
| `port` `MALLARD_PORT` | `8000` | Listen port. |
| `data_dir` `MALLARD_DATA_DIR` | `data` | Everything the server stores. The path may not contain `* ? [ ]`. |
| `retention_days` `MALLARD_RETENTION_DAYS` | `0` | Delete days older than this, at startup and daily. `0` keeps everything. |
| `compact_after_files` `MALLARD_COMPACT_AFTER_FILES` | `24` | Merge a day's files once there are this many. `0` turns merging off. |
| `read_connections` `MALLARD_READ_CONNECTIONS` | `4` | Database connections for reports. With `0` or `1`, reports share the connection that stores events. |
| `duckdb_memory_limit` `MALLARD_DUCKDB_MEMORY_LIMIT` | DuckDB's own, about 80% of RAM | For example `1GB`. Set it below the container's limit. |
| `duckdb_threads` `MALLARD_DUCKDB_THREADS` | one per core | Threads for queries. |
| `extension_directory` `MALLARD_EXTENSION_DIR` | `data_dir/extensions` | Where the `behavioral` extension is kept. Must be writable. |
| `geoip_db_path` `MALLARD_GEOIP_DB` | none | A MaxMind GeoLite2-City file. A missing file is a warning; locations stay empty. |
| `shutdown_timeout_secs` `MALLARD_SHUTDOWN_TIMEOUT` | `30` | Limit for finishing open requests, and again for the final write. |
| `log_format` `MALLARD_LOG_FORMAT` | `text` | `text` or `json`. |

## Receiving events

| Key, variable | Default | Effect |
|---|---|---|
| `site_ids` `MALLARD_SITE_IDS` | any site | Sites that may send events, checked against the event and the `Origin` header. Comma-separated in the environment. |
| `rate_limit_per_site` `MALLARD_RATE_LIMIT` | `0` (off) | Events per second for one site. |
| `rate_limit_per_ip` `MALLARD_RATE_LIMIT_PER_IP` | `0` (off) | Events per second for one client (an IPv4 address or IPv6 /64). Checked before the site's limit, so one client cannot use up a site's allowance. |
| `filter_bots` `MALLARD_FILTER_BOTS` | `true` | Drop known bots by User-Agent. |
| `blocked_referrers` `MALLARD_BLOCKED_REFERRERS` | none | Drop events whose referrer is one of these hosts or a subdomain of one. See [Referrer blocklist](#referrer-blocklist). |
| `blocked_referrers_file` `MALLARD_BLOCKED_REFERRERS_FILE` | none | The same, read from a file with one host per line. |
| `commit_interval_ms` `MALLARD_COMMIT_INTERVAL_MS` | `1000` | Write accepted events to the database this often (10 to 60000). A crash loses at most this much, and reports lag by it. |
| `flush_event_count` `MALLARD_FLUSH_COUNT` | `1000` | Write them early once this many are waiting. |
| `flush_interval_secs` `MALLARD_FLUSH_INTERVAL` | `300` | Move events from the database to Parquet files this often. Reports see them either way. |
| `max_buffered_events` `MALLARD_MAX_BUFFERED_EVENTS` | `100000` | Events kept in memory while the database cannot be written. Beyond it, new ones get `503` and are lost. `0` means no limit. |
| `max_tracked_keys` `MALLARD_MAX_TRACKED_KEYS` | `10000` | Clients and sites remembered by the rate limits and the login lockout. The oldest are forgotten first. |

## Reports

| Key, variable | Default | Effect |
|---|---|---|
| `session_window_minutes` `MALLARD_SESSION_WINDOW_MINUTES` | `30` | A longer pause starts a new visit. |
| `realtime_window_minutes` `MALLARD_REALTIME_WINDOW_MINUTES` | `5` | What the realtime report calls now. |
| `cache_ttl_secs` `MALLARD_CACHE_TTL` | `60` | How long a report may be reused. `0` turns the cache off. |
| `cache_max_entries` `MALLARD_CACHE_MAX_ENTRIES` | `10000` | Cached reports. The cache is also limited to 64 MiB. |
| `max_concurrent_queries` `MALLARD_MAX_CONCURRENT_QUERIES` | `10` | Reports computed at once. Never more than `read_connections`, so 4 by default. |
| `query_queue_wait_secs` `MALLARD_QUERY_QUEUE_WAIT_SECS` | `5` | How long a report waits for its turn before `429`. |
| `query_deadline_secs` `MALLARD_QUERY_DEADLINE_SECS` | `20` | How long it may run before it is stopped with `504`. The two together may not exceed 30. |

## Dashboard login and proxy

| Key, variable | Default | Effect |
|---|---|---|
| `dashboard_origin` `MALLARD_DASHBOARD_ORIGIN` | none | The dashboard's address, such as `https://analytics.example.com`, without a path. Other origins are then refused for login and admin actions. Set it in production. |
| `secure_cookies` `MALLARD_SECURE_COOKIES` | `false` | Send the session cookie over HTTPS only. Implied by an `https://` `dashboard_origin`. |
| `trust_proxy_headers` `MALLARD_TRUST_PROXY_HEADERS` | `false` | Take the visitor's address from `X-Forwarded-For`. [Read this first](#behind-a-proxy). |
| `trusted_proxy_hops` `MALLARD_TRUSTED_PROXY_HOPS` | `1` | How many proxies of yours are in front (1 to 8). |
| `session_ttl_secs` `MALLARD_SESSION_TTL` | `86400` | Login lifetime. A restart signs everyone out. |
| `max_sessions` `MALLARD_MAX_SESSIONS` | `10000` | Logins kept at once. |
| `max_login_attempts` `MALLARD_MAX_LOGIN_ATTEMPTS` | `5` | Wrong passwords before a client is locked out. `0` turns the lockout off. |
| `login_lockout_secs` `MALLARD_LOGIN_LOCKOUT` | `300` | Length of the lockout. |

## Privacy

What each of these costs is in [Privacy and GDPR](privacy-gdpr.md).

| Key, variable | Default | Effect |
|---|---|---|
| `visitor_salt_rotation_days` `MALLARD_VISITOR_SALT_ROTATION_DAYS` | `1` | How many days a visitor keeps the same ID. |
| `gdpr_mode` `MALLARD_GDPR_MODE` | `false` | Turns on the next five settings and limits `geoip_precision` to `country`. |
| `strip_referrer_query` `MALLARD_STRIP_REFERRER_QUERY` | `false` | Store referrers without query string and fragment. |
| `round_timestamps` `MALLARD_ROUND_TIMESTAMPS` | `false` | Store the hour only. Visits, funnels, sequences and flow are then unavailable. |
| `suppress_browser_version` `MALLARD_SUPPRESS_BROWSER_VERSION` | `false` | Store the browser's name only. |
| `suppress_os_version` `MALLARD_SUPPRESS_OS_VERSION` | `false` | Store the system's name only. |
| `suppress_screen_size` `MALLARD_SUPPRESS_SCREEN_SIZE` | `false` | Store neither window width nor device type. |
| `suppress_visitor_id` `MALLARD_SUPPRESS_VISITOR_ID` | `false` | Give every event a random ID. Visitors can then no longer be counted. Not part of `gdpr_mode`. |
| `geoip_precision` `MALLARD_GEOIP_PRECISION` | `city` | `city`, `region`, `country` or `none`. |

## Webhook alerts

The `[alerts]` table and the `MALLARD_ALERTS_*` variables are described in
[Webhook Alerts and Reports](alerts-and-reports.md#settings). Nothing is sent until a
webhook URL is set.

## Behind a proxy

The visitor's address decides the visitor ID, the location, the rate limit and the login
lockout. By default it is the address of the connection. Behind a proxy that is the
proxy's, for everybody: one visitor, no locations, and five wrong passwords from anyone
lock you out.

Set `trust_proxy_headers = true` **only if every request comes through your proxy**.
Otherwise visitors can claim any address they like.

Each proxy adds the address it was contacted from to the right end of `X-Forwarded-For`.
Mallard takes the entry that many places from the right; everything further left was
written by the client.

| Setup | `trusted_proxy_hops` |
|---|---|
| Caddy or nginx in front of Mallard | `1` |
| A CDN in front of your proxy | `2` |

Too high a number lets a client choose its address. Mallard cannot detect a wrong number.
If the header is too short or is not an address, the connection's address is used.

## Datacenter traffic filter

`asn_db_path` (`MALLARD_ASN_DB`) points to a GeoLite2-ASN or DB-IP "ASN lite" file, a
database of which network an address belongs to. When it is set, events from hosting
providers are dropped like bots and counted in `mallard_datacenter_filtered_total`. A
missing or wrong file stops startup.

`datacenter_asns` (`MALLARD_DATACENTER_ASNS`) replaces the built-in list of networks:

| ASN | Provider | ASN | Provider |
|---|---|---|---|
| 16509, 14618 | Amazon | 20473 | Vultr |
| 396982 | Google Cloud | 12876 | Scaleway |
| 14061 | DigitalOcean | 51167 | Contabo |
| 24940 | Hetzner | 31898 | Oracle Cloud |
| 16276 | OVHcloud | 63949 | Linode (Akamai) |

People who browse through a company VPN or a server in one of these networks are dropped
too. Behind a proxy without `trust_proxy_headers`, every visitor has the proxy's address
and everything may be dropped, so check the counter after turning it on.

## Referrer blocklist

Referrer spam is fake events whose referrer is the spammer's site, sent so that it shows
up in your reports. `blocked_referrers` (`MALLARD_BLOCKED_REFERRERS`, comma-separated)
lists hosts whose events are dropped like bots and counted in
`mallard_referrer_blocked_total`. A host covers its subdomains: `spam.example` also
blocks `www.spam.example` and `free.spam.example`, but not `notspam.example`.

`blocked_referrers_file` (`MALLARD_BLOCKED_REFERRERS_FILE`) names a file with one host
per line; blank lines and lines starting with `#` are skipped, and a leading `*.` or `.`
is ignored, so a published spam list can be used as it is. Both settings can be set at
once. The file is read at startup, so restart after changing it; a file that cannot be
read, or an entry that is not a host name, stops startup.

Nothing is blocked by default. Blocking is by the referrer alone: a visitor who really
follows a link from a listed site is dropped too, and events with no referrer are never
blocked.
