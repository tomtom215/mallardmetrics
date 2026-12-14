# API Reference

The API is served by the same process as the dashboard.

## Access

| Level | Who |
|---|---|
| open | Anyone. |
| read | A dashboard session, or any API key (`Authorization: Bearer mm_...` or `X-API-Key: mm_...`). **Before an admin password exists, anyone.** |
| admin | A dashboard session, or an API key with scope `Admin`. Before an admin password exists, nobody. |
| share | A share token in `X-Share-Token`. It opens only `/api/shared/`. |

## Routes

| Method | Path | Access | |
|---|---|---|---|
| POST, GET, HEAD | `/api/event` | open | [Event Ingestion](ingestion.md) |
| POST | `/api/auth/setup`, `/api/auth/login`, `/api/auth/logout` | open | [Authentication](auth.md) |
| GET | `/api/auth/status` | open | [Authentication](auth.md#get-apiauthstatus) |
| GET | `/api/sites` | read | [Stats](stats.md#get-apisites) |
| GET | `/api/stats/main` | read | [Stats](stats.md#get-apistatsmain) |
| GET | `/api/stats/timeseries` | read | [Stats](stats.md#get-apistatstimeseries) |
| GET | `/api/stats/breakdown/{dimension}` | read | [Stats](stats.md#get-apistatsbreakdowndimension) |
| GET | `/api/stats/sessions` | read | [Stats](stats.md#get-apistatssessions) |
| GET | `/api/stats/realtime` | read | [Stats](stats.md#get-apistatsrealtime) |
| GET | `/api/stats/goals` | read | [Stats](stats.md#get-apistatsgoals) |
| GET | `/api/stats/properties`, `/api/stats/property-values` | read | [Stats](stats.md#custom-properties) |
| GET | `/api/stats/revenue` | read | [Stats](stats.md#get-apistatsrevenue) |
| GET | `/api/stats/export` | read | [Stats](stats.md#get-apistatsexport) |
| GET | `/api/stats/funnel`, `retention`, `sequences`, `flow` | read | [Behavioral Analytics](../behavioral-analytics.md) |
| GET | `/api/segments` | read | [Segments](../share-links.md#segment-api) |
| POST, DELETE | `/api/segments`, `/api/segments/{id}` | admin | [Segments](../share-links.md#segment-api) |
| POST, GET, DELETE | `/api/share-links`, `/api/share-links/{id}` | admin | [Share Links](../share-links.md#share-link-api) |
| GET | `/api/shared/session`, `/api/shared/stats/*` | share | [Share Links](../share-links.md#reading-with-a-token) |
| POST, GET, DELETE | `/api/keys`, `/api/keys/{key_hash}` | admin | [Authentication](auth.md#api-keys) |
| DELETE | `/api/gdpr/erase` | admin | [Stats](stats.md#delete-apigdprerase) |
| POST | `/api/admin/backup` | admin | [Backup and Restore](../backup-restore.md#online-backup) |
| GET | `/api/admin/export/parquet` | admin | [Exporting to Parquet](../exporting-parquet.md) |
| GET | `/health`, `/health/ready`, `/health/detailed` | open | [Health](health.md) |
| GET | `/metrics` | open, or a token | [Health](health.md#get-metrics) |
| GET | `/mallard.js`, `/js/script.js`, `/mallard-extras.js` | open | [Tracking Script](../tracking-script.md) |
| GET | `/robots.txt`, `/.well-known/security.txt` | open | |
| GET | `/`, `/{path}` | open | The dashboard's own files |

Admin requests made with a session must come from `dashboard_origin` when it is set
(`403` otherwise). API keys are not checked for that.

## Format

Send JSON bodies with `Content-Type: application/json`. `POST /api/event` is the
exception: it accepts any content type. Answers are JSON unless the route says
otherwise, and are never cached by browsers or proxies.

Every answer has an `X-Request-ID`, which is also in the server's log lines. A value you
send is kept if it is at most 128 visible ASCII characters.

## Errors

```json
{"code": "bad_request", "error": "start_date and end_date must be given together"}
```

Use `code`; the text can change.

| Status | `code` | Meaning |
|---|---|---|
| 400 | `bad_request` | A missing or invalid parameter or body. |
| 404 | `not_found` | Unknown key, link or segment. |
| 409 | `conflict` | The name is taken or a limit is reached. |
| 429 | `too_many_requests` | No report slot became free in time, or an export is running. See `Retry-After`. |
| 500 | `internal_error` | A fault. The cause is in the server's log only. |
| 503 | `behavioral_unavailable` | The report needs the `behavioral` extension. |
| 503 | `session_data_unavailable` | The report needs exact times, and `round_timestamps` or `gdpr_mode` is on. |
| 504 | `query_timeout` | The query was stopped after `query_deadline_secs`. Use a shorter range. |
| 401 | `share_link_invalid` | No share token, or one that is unknown, expired or revoked. |
| 403 | `share_site_forbidden` | A share link asked for another site. |

Some answers have another form:

- `401` and `403` for missing or insufficient credentials have an empty body.
- `/api/auth/*` and failures to save an API key answer `{"error": "..."}` without a
  `code`.
- `POST /api/event` answers in plain text or with an empty body; see
  [its errors](ingestion.md#errors).
- `408`, for a request that takes longer than 30 seconds, has an empty body.
