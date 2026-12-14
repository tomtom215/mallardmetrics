# Security

To report a vulnerability, see
[SECURITY.md](https://github.com/tomtom215/mallardmetrics/blob/main/SECURITY.md).

## What you must do

- Set `MALLARD_ADMIN_PASSWORD` before the server can be reached. Until a password exists,
  anyone can read the reports, and the first visitor can set the password.
- Put a TLS proxy in front. Mallard speaks plain HTTP.
- Set `dashboard_origin`, and `trust_proxy_headers` with the right `trusted_proxy_hops`
  ([Behind a proxy](configuration.md#behind-a-proxy)).
- Set `site_ids`, or at least `rate_limit_per_ip`. Otherwise anyone can fill your disk
  with events for invented sites.
- Set `MALLARD_METRICS_TOKEN` if `/metrics` can be reached from outside.

## Who can do what

| Credential | Access |
|---|---|
| none | Send events; load the dashboard's files and the tracker; `/health*`; `/metrics` without a token. `/health/detailed` shows the version and a few counters. |
| Share link | Read one site's reports |
| API key `ReadOnly` | Read every report of every site, and export raw events |
| API key `Admin`, or a dashboard login | Everything: keys, share links, segments, backup, Parquet export, erasure |

There is one admin account. There are no per-site permissions and no audit log.

## Credentials

- **Admin password**: at least 12 characters, stored as an Argon2id hash in
  `data_dir/admin.json`, or not at all if it comes from the environment. If that file
  exists but cannot be read, the server does not start, so a damaged file does not reopen
  the setup.
- **Sessions**: random 256-bit tokens in a cookie with `HttpOnly` and `SameSite=Strict`,
  and `Secure` behind HTTPS. Kept in memory.
- **API keys** (`mm_...`) and **share tokens** (`ms_...`): 256 random bits, shown once and
  stored as SHA-256 hashes.
- **Login attempts**: five wrong passwords lock an address (for IPv6, a /64 network) for
  five minutes. An attempt counts before the password is checked, so parallel guesses do
  not help. At most four password checks run at once.

Files with secrets are readable only by the server's user.

## Requests from other sites

- Any site may send events; that is how the tracker works.
- With `dashboard_origin` set, only that origin can use the API from a browser with a
  login. Login, setup, logout and admin routes also check the `Origin` or `Referer`
  header. Requests with neither header, and requests with an API key, are not checked.
- Without `dashboard_origin`, other sites can call the API but not with your login.

## Input

- Values from requests are passed to DuckDB as parameters. Where DuckDB does not allow
  that (funnel steps, the flow page, file paths), they are validated and quoted.
- Site IDs are limited to letters, digits, `.`, `-`, `_` and `:`, and are checked again
  before they are used in a path.
- Control characters and invisible characters are removed from stored text.
- Event bodies are limited to 64 KB, and requests to 30 seconds. A connection that sends no
  complete request header within 30 seconds is closed.
- CSV exports mark values that a spreadsheet would run as a formula.

## Response headers

Every answer has `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
`Referrer-Policy: strict-origin-when-cross-origin` (`no-referrer` on shared views),
`Permissions-Policy: geolocation=(), microphone=(), camera=()` and
`Strict-Transport-Security: max-age=31536000`. Pages also have:

```
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self';
  img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none';
  form-action 'self'
```

The bundled Caddy configuration leaves these as they are and sets the same
`Strict-Transport-Security`.

## Connections the server makes

1. The download of the `behavioral` extension, over plain HTTP from DuckDB's community
   repository. DuckDB checks the extension's signature; Mallard checks its version. It is
   code by the author of Mallard Metrics and runs inside the process.
2. Webhook messages, only if you set a URL. Internal addresses are refused
   ([details](alerts-and-reports.md#where-messages-may-go)).

## Data on disk

Mallard does not encrypt anything, and neither do its backups. `setup.sh` puts the data on
an encrypted volume, but its key is on the same disk: that does **not** protect against
somebody who copies the whole disk ([details](deploy-vps.md#the-encrypted-volume)).

## Limits of the protection

- The bot filter compares User-Agents with a list. A bot that claims to be a browser is
  counted.
- The holder of a share link can narrow reports down to single visitors
  ([Share Links](share-links.md#what-a-holder-of-the-link-can-see)).
- Anyone who can write to the data directory can change the statistics unnoticed.

## Releases

Dependencies are checked for licences and sources on every CI run and for known
vulnerabilities weekly. Release archives and images have a build provenance attestation:

```bash
gh attestation verify <file> --repo tomtom215/mallardmetrics
```
