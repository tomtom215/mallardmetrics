# Health & Metrics

These routes need no login. The database is checked at most once a second however often
they are called, and they never wait for running reports.

## `GET /health`

`200 ok` while the process is running. Use it to decide whether to restart.

## `GET /health/ready`

`200 ready` when the database can be queried, `503 database not ready` otherwise. Use it
to decide whether to send traffic. `mallard-metrics --healthcheck` calls it and exits
with 0 or 1; the container image uses that as its health check.

## `GET /health/detailed`

```json
{
  "status": "ok",
  "cold_tier": "healthy",
  "version": "0.2.0",
  "buffered_events": 0,
  "buffer_empty": true,
  "dropped_events": 0,
  "geoip_loaded": false,
  "behavioral_extension_loaded": true,
  "behavioral_version": "0.12.0",
  "read_connections": 4,
  "filter_bots": true,
  "session_window": "30 minutes",
  "visitor_salt_rotation_days": 1,
  "cache_entries": 0,
  "cache_empty": true
}
```

| Field | Meaning |
|---|---|
| `status` | `ok`, or `degraded` with HTTP status **503** when `cold_tier` is `degraded`. |
| `cold_tier` | The Parquet files: `healthy`, `empty` (none yet, normal on a new server), or `degraded` (files exist but reports cannot read them; [what to do](../troubleshooting.md#stored-files-are-not-read)). |
| `buffered_events` | Events in memory, not yet in the database. Normally less than a second's worth. |
| `dropped_events` | Events lost since the start because the buffer was full. |
| `behavioral_extension_loaded` | If the first download failed, it is tried again every minute and this can become true later. |

Point an external uptime monitor here: a degraded server still accepts events, and
`/health` still says `ok`.

## `GET /metrics`

Prometheus text. With `MALLARD_METRICS_TOKEN` set it needs
`Authorization: Bearer <token>`; without it the route is open. The metrics are listed on
[Monitoring](../monitoring.md#metrics).
