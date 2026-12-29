# Mallard Metrics

[![CI](https://github.com/tomtom215/mallardmetrics/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/tomtom215/mallardmetrics/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-AGPL--3.0-blue)](LICENSE)
[![Docs](https://img.shields.io/badge/docs-GitHub_Pages-blue)](https://tomtom215.github.io/mallardmetrics)

Web analytics you run yourself. Add a small script to your pages; events are stored on
your machine; a dashboard shows traffic, sources, goals, revenue, funnels and retention.

One Rust program with the DuckDB database and the dashboard built in. No cookies, and no
IP addresses are stored.

![Mallard Metrics Dashboard](docs/src/dashboard-screenshot.png)

## Features

- **Reports**: visitors, pageviews, visits, bounce rate and duration; breakdowns by page,
  entry and exit page, channel, source, UTM tag, location, browser, system, device and
  event; realtime; comparison with an earlier period; filters on every report.
- **Goals and revenue**: custom events with properties; revenue per currency.
- **Behaviour**: funnels, weekly retention, sequences, and where visitors go next.
- **Sharing**: read-only links to one site, optionally limited to a segment and a date.
- **Webhooks**: alerts when the server or a site's traffic misbehaves, daily and weekly
  summaries. Works with Slack and Discord.
- **Data in and out**: import from Google Analytics 4 (BigQuery export); CSV, JSON and
  Parquet export; online backup; an HTTP API with keys.
- **Privacy settings**: visitor IDs that change every day, coarser locations and times,
  retention, deletion by site and date.

## Good to know

- Funnels, retention, sequences and flow use a DuckDB extension that is downloaded on
  first start. A server without internet access needs it
  [installed once](docs/src/troubleshooting.md#installing-the-extension-without-internet).
- Visitor IDs change daily by default. "Unique visitors" over a month therefore counts
  somebody who comes every day about 30 times, and weekly retention needs a
  [longer setting](docs/src/privacy-gdpr.md#salt-rotation).
- One process on one machine. One admin account and API keys; no user accounts.
- Capacity: on one 4-core machine the release binary accepted about 28,000 events per second over HTTP with the load generator on the same machine, losing none. Report times are in [PERF.md](PERF.md); nothing is measured for one site with years of traffic.

## Quick start

```bash
git clone https://github.com/tomtom215/mallardmetrics.git && cd mallardmetrics
echo "MALLARD_SECRET=$(openssl rand -hex 32)" > .env
echo "MALLARD_ADMIN_PASSWORD=choose-a-long-password" >> .env
docker compose up -d --build
```

The first build compiles DuckDB and takes several minutes. Then open
`http://localhost:8000` and add the script to your pages:

```html
<script defer
        src="https://analytics.example.com/mallard.js"
        data-domain="example.com"></script>
```

```javascript
mallard('purchase', { revenue: 49.99, currency: 'EUR', props: { plan: 'pro' } });
```

**Do not use version 0.2.0**: its script records nothing when the page is on another
domain than the server. See [Upgrading](docs/src/upgrading.md).

## Documentation

The [documentation site](https://tomtom215.github.io/mallardmetrics) is built from
[`docs/src`](docs/src).

| | |
|---|---|
| [Quick Start](docs/src/getting-started.md) | Install, first event |
| [Tracking Script](docs/src/tracking-script.md) | Options, custom events |
| [Configuration](docs/src/configuration.md) | Every setting |
| [Deployment](docs/src/deployment.md) | Docker, proxies, systemd, [a whole server](docs/src/deploy-vps.md) |
| [API](docs/src/api-reference/index.md) | Routes, errors |
| [Metric Definitions](docs/src/metric-definitions.md) | What the numbers mean |
| [Privacy and GDPR](docs/src/privacy-gdpr.md) | What is stored, your obligations |
| [Security](docs/src/security.md) | Access, protection, limits |
| [Changelog](CHANGELOG.md), [Roadmap](ROADMAP.md) | What changed, what is missing |
| [Contributing](CONTRIBUTING.md) | How to work on it |

Report vulnerabilities [privately](SECURITY.md).

## License

[AGPL-3.0](LICENSE)
