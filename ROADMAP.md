# Roadmap

What Mallard Metrics cannot do, and what is missing. Nothing here has a date. What has
been done is in [CHANGELOG.md](CHANGELOG.md).

## Limits of the design

- One process on one machine. No clustering, no replication.
- Funnels, retention, sequences and flow need an extension that is downloaded at run time.
- Visitor IDs change every day by default, which rules out weekly retention and counting
  people over longer periods. The setting that changes this costs privacy.
- One person's data cannot be deleted on its own, because IDs cannot be matched to a name.
- Raw and Parquet exports hold at most 1,000,000 rows and run one at a time.
- The holder of a share link can narrow reports down to single visitors.

## Missing

| What | Note |
|---|---|
| User accounts, roles, access per site | Today there is one admin password, and keys that see every site. |
| Single sign-on | Needs accounts first. |
| Email | Reports go to one webhook. |
| Managing sites in the dashboard | `site_ids` is a setting. |
| More imports | Plausible and Fathom export totals, which would need a table of their own. Umami and Matomo do not describe their event format. |
| Better bot detection | Today: a list of User-Agents, an optional list of datacenters and an operator-kept referrer blocklist. No detection of floods. |
| Search Console | |
| Capacity figures for large data on one site | `PERF.md` has events per second and report times on 100 sites x 90 days. Nothing on one site with years of traffic. |
| Libraries for sending events from servers and apps | The HTTP route can be used directly. |
| Encrypted backups | |
| Audit log | |
| Annotations | Marking a launch or an outage on the chart. |
| Web Vitals and JavaScript errors | The tracker sends pageviews and events only. |
| A report of bot and AI-crawler traffic | Bots are dropped, not counted by name. |
| An MCP server or other way for AI assistants to ask questions | The API and `GET /api/stats/export` can be used directly. |
