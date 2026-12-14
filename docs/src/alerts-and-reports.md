# Webhook Alerts and Reports

Mallard can send messages to one webhook: alerts when the server or a site's traffic
misbehaves, and a daily or weekly summary per site. It is off until you set a URL.
Messages contain totals, page paths and referrer names, never visitor IDs or addresses.

## Setup

```bash
MALLARD_ALERTS_WEBHOOK_URL=https://hooks.example.com/mallard
MALLARD_ALERTS_WEBHOOK_SECRET=<openssl rand -hex 32>
MALLARD_ALERTS_SITES=example.com
MALLARD_ALERTS_DAILY_REPORT=true
```

Then send a test message. It uses the same settings and checks as the server, and exits
with 0 if the message was accepted:

```bash
mallard-metrics --test-webhook [config file]
```

For Slack or Discord, use their webhook URL and set
`MALLARD_ALERTS_PAYLOAD_FORMAT=slack` or `discord`. Treat that URL as a password.

In the bundled production setup Mallard has no internet access. Add the network
`caddy_external` to the `mallard` service in `deploy/docker-compose.production.yml`.

## Server alerts

| `id` | Severity | Sent when |
|---|---|---|
| `flush_stalled` | critical | Events have not been moved to Parquet files for `flush_stalled_secs`, or three times `flush_interval_secs` if that is longer |
| `buffer_failing` | critical | Writing events failed, or events were dropped, within `failure_window_secs` |
| `cold_tier_degraded` | critical | Reports cannot read the stored files |
| `behavioral_extension_missing` | warning | The extension is still not loaded `behavioral_grace_secs` after the start |
| `rate_limiter_evictions_spike` | warning | Very many different clients are sending events |

## Traffic alerts

After each full hour (UTC), a site's pageviews are compared with the average of the same
hour on the same weekday in the last `traffic_baseline_weeks` weeks.

- `traffic_drop:<site>` is sent at `traffic_drop_percent` below it (default 50).
- `traffic_rise:<site>` is sent at `traffic_rise_percent` above it (off by default).

An hour whose average is below `traffic_min_pageviews` (default 50) is not judged: it
neither starts nor ends an alert. At least two earlier weeks with traffic are needed. An
alert ends when the difference is below 80% of the threshold.

## Reminders and endings

An alert is sent when it starts, repeated every `renotify_secs` (default 4 hours) while it
lasts, and followed by one message with `kind` `resolved`. Alerts are kept in memory:
after a restart, one that still applies is announced again.

## Reports

A report covers the last full day, or the last seven full days, and compares it with the
period before: visitors, pageviews, the five most viewed pages and the five most common
sources. It is sent two minutes after `report_hour_utc` (default 8). If the server is not
running at that time, that report is skipped.

## Message format

```json
{
  "schema": "mallard.notification/v1",
  "delivery_id": "6f1c2d9e-3b0a-4c58-9d0e-5b7f6a2d1c11",
  "kind": "alert",
  "sent_at": "2026-12-14T06:02:03Z",
  "source": "mallard-metrics",
  "version": "0.2.0",
  "text": "[WARNING] example.com: 30 pageviews in the hour from ...",
  "content": "the same sentence",
  "alert": {
    "id": "traffic_drop:example.com", "status": "firing", "severity": "warning",
    "category": "analytical", "summary": "...", "site_id": "example.com",
    "since": "2026-12-14T06:02:03Z", "notifications": 1,
    "details": {"pageviews": 30, "baseline_mean": 100.0, "change_percent": -70.0}
  }
}
```

`kind` is `alert`, `resolved`, `report` or `test`. Reports have a `report` object instead
of `alert`:

```json
"report": {
  "period": "daily", "site_id": "example.com",
  "start_date": "2026-12-13", "end_date": "2026-12-13", "timezone": "UTC",
  "visitors": 120, "pageviews": 300,
  "previous": {"visitors": 100, "pageviews": 400},
  "change_percent": {"visitors": 20.0, "pageviews": -25.0},
  "top_pages": [{"path": "/", "pageviews": 200, "visitors": 90}],
  "top_sources": [{"source": "Google", "pageviews": 60, "visitors": 40}]
}
```

`change_percent` is `null` if the earlier period had none. The formats `slack` and
`discord` send only the sentence. In that sentence, unusual characters in page paths and
sources are replaced, so a visitor cannot put links or mentions into your chat.

## Checking the signature

With a secret set, every request has these headers:

| Header | Content |
|---|---|
| `X-Mallard-Timestamp` | Unix time, new for every attempt |
| `X-Mallard-Signature` | `v1=` and the HMAC-SHA256 of `<timestamp>.<body>` in hex |
| `X-Mallard-Delivery` | The `delivery_id`, the same for every attempt |
| `X-Mallard-Event` | The `kind` |

Check the raw body before parsing it:

```python
def verify(secret: bytes, headers, body: bytes, tolerance: int = 300) -> bool:
    ts = headers["X-Mallard-Timestamp"]
    sig = headers["X-Mallard-Signature"]
    if abs(time.time() - int(ts)) > tolerance:
        return False
    expected = "v1=" + hmac.new(secret, ts.encode() + b"." + body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, sig)
```

Remember the `delivery_id` from the body for a few minutes to ignore repeats.

## Delivery

- A `2xx` answer counts as delivered. Redirects are not followed.
- Network errors, `408`, `429` and `5xx` are retried: `max_attempts` times with short
  pauses, then in rounds with pauses of up to 15 minutes, for up to 24 hours. Any other
  answer is final.
- While the receiver cannot be reached, messages wait in order. If it answers one message
  with an error, the others are tried before that one is sent again.
- Waiting messages are kept in memory: 64, or four per site if that is more. If the queue
  is full, reports are dropped before alerts. A restart drops everything waiting.

## Where messages may go

The URL comes from the settings only; no API request can change it.

- `https://` is required, unless `allow_http_webhook` is on.
- Internal addresses (loopback, private networks, cloud metadata services) are refused,
  also when a host name points to one. To reach a receiver on your own network, set
  `allow_private_webhook_targets`. The server then connects to whatever the configured
  name resolves to.
- Certificates are checked against Mozilla's list, built into the program, plus
  `webhook_ca_file`.
- HTTP proxies (`HTTPS_PROXY`) are not supported.
- The URL and the secret are never logged.

The HTTP client is part of Mallard, not a library, because it must connect to exactly the
address that passed these checks.

## Settings

Keys of the `[alerts]` table. The environment variable is `MALLARD_ALERTS_` and the name
in capitals.

| Key | Default | Allowed |
|---|---|---|
| `webhook_url` | none | `https://host[:port]/path` |
| `webhook_secret` | none | Environment only, at least 16 characters |
| `payload_format` | `generic` | `generic`, `slack`, `discord` |
| `sites` | `site_ids` | Sites for traffic alerts and reports. With neither set, only server alerts are sent. |
| `allow_http_webhook` | `false` | |
| `allow_private_webhook_targets` | `false` | |
| `webhook_ca_file` | none | PEM file |
| `timeout_secs` | `10` | 1 to 60, for one attempt |
| `max_attempts` | `4` | 1 to 10, per round |
| `check_interval_secs` | `60` | 10 to 3600 |
| `renotify_secs` | `14400` | 60 to 2592000 |
| `operational` | `true` | Server alerts on or off |
| `flush_stalled_secs` | `600` | 60 to 86400 |
| `failure_window_secs` | `300` | 60 to 86400 |
| `evictions_spike_threshold` | `100` | `0` turns it off |
| `behavioral_grace_secs` | `600` | |
| `traffic_drop_percent` | `50` | 0 to 100, `0` turns it off |
| `traffic_rise_percent` | `0` | 0 to 100000, `0` turns it off |
| `traffic_baseline_weeks` | `4` | 2 to 12 |
| `traffic_min_pageviews` | `50` | |
| `daily_report`, `weekly_report` | `false` | |
| `report_hour_utc` | `8` | 0 to 23 |
| `weekly_report_day` | `monday` | A weekday |

The notifier's own metrics are on [Monitoring](monitoring.md#metrics). A webhook cannot
report that it is broken, so watch `mallard_notifications_failed_total` as well.
