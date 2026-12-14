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
| Comparison for breakdowns and time series | Only the headline figures can be compared. |
| Better bot detection | Today: a list of User-Agents and an optional list of datacenters. No list of spam referrers, no detection of floods. |
| Search Console | |
| Instructions for serving the tracker from your own domain | `/js/script.js` and `data-api` make it possible. |
| Capacity figures | Events per second, and report times on large data. |
| Libraries for sending events from servers and apps | The HTTP route can be used directly. |
| Encrypted backups | |
| Audit log | |
