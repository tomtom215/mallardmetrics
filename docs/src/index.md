# Mallard Metrics

Mallard Metrics is a web-analytics server you run yourself. You add a small
script to your pages; events are stored on your machine; a dashboard shows
traffic, sources, goals and revenue, and funnels, retention and paths.

It is one Rust program with the DuckDB database and the dashboard built in. It
sets no cookies and does not store IP addresses.

![Mallard Metrics Dashboard](dashboard-screenshot.png)

## What it reports

| Report | Needs the `behavioral` extension |
|---|---|
| Visitors, pageviews, events, visits, bounce rate, visit duration | no |
| Breakdowns: pages, entry and exit pages, channels, sources, referrers, UTM tags, location, browser, system, device, events | no |
| Time series, realtime, goals, custom properties, revenue per currency | no |
| Funnels, retention cohorts, sequences, flow | yes |

`behavioral` is a DuckDB extension by the same author. The server downloads it on
first start. See [Behavioral Analytics](behavioral-analytics.md).

## What it does not do

- One process and one data directory. There is no clustering or replication.
- One admin password, plus API keys. There are no user accounts or per-site
  permissions.
- Visitor IDs change every day by default, so "unique visitors" over a week counts
  visitor-days, and weekly retention needs a longer setting. See
  [Privacy and GDPR](privacy-gdpr.md#salt-rotation).
- No capacity figures are published.

## Where to go next

- New: [Quick Start](getting-started.md), then [Tracking Script](tracking-script.md).
- Coming from 0.2.0: [Upgrading](upgrading.md).
- Running it: [Deployment](deployment.md), [Monitoring](monitoring.md),
  [Backup and Restore](backup-restore.md), [Troubleshooting](troubleshooting.md).
- Reading the numbers: [Metric Definitions](metric-definitions.md).
