# Monitoring

- Point an uptime monitor at `/health/detailed` and alert on anything but `200`. The
  health routes are described on [Health & Metrics](api-reference/health.md).
- With Prometheus, scrape `/metrics`. Example configuration, alert rules and a Grafana
  dashboard are in
  [`deploy/monitoring/`](https://github.com/tomtom215/mallardmetrics/tree/main/deploy/monitoring).
- Without Prometheus, Mallard can send [webhook alerts](alerts-and-reports.md) itself.
- Watch the disk with another tool. Mallard does not report free space.

## Metrics

`/metrics` needs `Authorization: Bearer <MALLARD_METRICS_TOKEN>` when that is set. Counters
start at zero with every start.

| Metric | Type | Meaning |
|---|---|---|
| `mallard_build_info{version,behavioral_version}` | gauge | Always 1; the labels say what is running |
| `mallard_process_start_time_seconds` | gauge | When the process started |
| `mallard_events_ingested_total` | counter | Events accepted |
| `mallard_events_dropped_total` | counter | Events **lost** because the memory buffer was full |
| `mallard_buffered_events` | gauge | Events in memory |
| `mallard_commit_failures_total` | counter | Failed writes from memory to the database; retried |
| `mallard_flush_failures_total` | counter | Failed moves from the database to Parquet files; retried |
| `mallard_last_flush_success_timestamp_seconds` | gauge | Last successful move, also when there was nothing to move. 0 before the first |
| `mallard_rate_limit_rejections_total` | counter | Events refused by a rate limit |
| `mallard_rate_limiter_evictions_total` | counter | Clients forgotten because too many were tracked |
| `mallard_datacenter_filter` | gauge | 1 if the datacenter filter is on |
| `mallard_datacenter_filtered_total` | counter | Events dropped by it |
| `mallard_referrer_blocked_total` | counter | Events dropped by the referrer blocklist |
| `mallard_filter_bots` | gauge | 1 if the bot filter is on |
| `mallard_geoip_loaded` | gauge | 1 if a location database is loaded |
| `mallard_behavioral_extension` | gauge | 1 if the extension is loaded |
| `mallard_auth_configured` | gauge | 1 if an admin password is set |
| `mallard_active_sessions` | gauge | Dashboard logins |
| `mallard_login_failures_total` | counter | Wrong passwords |
| `mallard_read_connections` | gauge | Database connections for reports |
| `mallard_cache_entries` | gauge | Cached reports |
| `mallard_cache_hits_total`, `mallard_cache_misses_total`, `mallard_cache_evictions_total` | counter | Use of the cache |
| `mallard_http_requests_total{status}` | counter | Answers by class, `1xx` to `5xx` |
| `mallard_http_request_duration_seconds` | histogram | Time to answer |
| `mallard_alerts_active` | gauge | Webhook alerts now firing |
| `mallard_notifications_sent_total{kind}` | counter | Webhook messages delivered |
| `mallard_notifications_failed_total{kind}` | counter | Failed rounds of delivery attempts. A message may still arrive in a later round. |
| `mallard_notifications_dropped_total{kind}` | counter | Messages discarded: queue full, or shutdown |
| `mallard_notification_last_success_timestamp_seconds` | gauge | Last delivered message |
| `mallard_notification_queue_depth` | gauge | Messages waiting |

## Alert rules

`deploy/monitoring/prometheus-rules.yml` has these:

| Rule | Severity |
|---|---|
| `MallardDown`, `MallardAdminNotConfigured` | critical |
| `MallardCommitFailing` (writes to the database fail), `MallardFlushStalled`, `MallardEventsDropped` | critical |
| `MallardBehavioralExtensionMissing` | warning |
| `MallardFlushFailing` (writes to Parquet fail), `MallardBufferBacklog` | warning |
| `MallardServerErrors`, `MallardSlowResponses` | warning |
| `MallardLoginFailuresSpike`, `MallardNotificationsFailing` | warning |
| `MallardNoEventsReceived`, `MallardRateLimiting`, `MallardNotificationsDropped` | info |

`MallardFlushStalled` fires when the last successful move is more than 10 minutes ago. If you raise
`MALLARD_FLUSH_INTERVAL` above its default of 5 minutes, raise that limit too.

## Logs

Logs go to standard output, as text or, with `MALLARD_LOG_FORMAT=json`, one JSON object per
line. `RUST_LOG` sets the level; `NO_COLOR=1` removes colours. Lines about a request carry
the `request_id` from the `X-Request-ID` header. Visitor addresses are never logged; login
messages show only the first part of the address.
