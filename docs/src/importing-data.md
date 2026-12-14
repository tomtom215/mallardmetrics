# Importing Data

`mallard-metrics import` loads old events from Google Analytics 4, so the dashboard does
not start empty. It reads GA4's **BigQuery export**, which has one row per event. Other
products' exports [cannot be imported](#other-products).

```bash
# Check the files. This writes nothing and works while the server runs.
mallard-metrics import ga4-bigquery --site-id example.com --file events.ndjson --dry-run

# Stop the server, import, start the server.
mallard-metrics import ga4-bigquery --site-id example.com --file events.ndjson
```

The server must be stopped, because DuckDB allows one process at a time. The command uses
the same settings as the server: the environment, plus `--config <file>` if you use one.
Take a [backup](backup-restore.md) first.

If `retention_days` is set, imported days older than that are deleted the next time the
server starts.

## Getting the file

Export the `events_YYYYMMDD` tables as newline-delimited JSON, for example with
`bq extract --destination_format=NEWLINE_DELIMITED_JSON`. GA4's own reports and downloads
are totals and cannot be imported.

Give all files of one export to one command:

```bash
mallard-metrics import ga4-bigquery --site-id example.com --file a.ndjson --file b.ndjson
zcat events_*.json.gz | mallard-metrics import ga4-bigquery --site-id example.com --file -
```

## Options

| Option | Effect |
|---|---|
| `--site-id <ID>` | The site to store the events under. Must be in `site_ids` if you set that. |
| `--file <PATH>` | Input, `-` for standard input. Can be repeated. |
| `--dry-run` | Check and count only. |
| `--skip-invalid` | Import the valid lines. Without it, one invalid line stops the import before anything is written. |
| `--all-events` | Also import `session_start`, `first_visit` and `user_engagement`, which GA4 creates itself. |
| `--config <PATH>` | Configuration file. |

It prints the line numbers of invalid lines and then a summary with `inserted`, `skipped`
and `already_present`. It exits with 0 on success, 1 on failure and 2 for a wrong command
line.

## What is stored

| Mallard | GA4 |
|---|---|
| time | `event_timestamp`, UTC |
| event name | `event_name`; `page_view` becomes `pageview` |
| path, UTM tags | `page_location` |
| referrer and source | `page_referrer` |
| browser, system, device type | `device.*` |
| region, city | `geo.region`, `geo.city` |
| revenue | `ecommerce.purchase_revenue` with the `currency` parameter, for `purchase` events |

Skipped: app events, and events without a `page_location`. Not stored: the country (GA4
exports a name, Mallard stores a code), user IDs, advertising IDs, click IDs and all other
event parameters. The instance's [privacy settings](configuration.md#privacy) apply as
they do to live events.

## How imported rows behave

- They count in pageviews, events, sources, goals, revenue and all other breakdowns like
  any other event.
- Their `visitor_id` starts with `imp:` and stands for one GA4 **session**, not a person.
  Unique visitors are therefore GA4 sessions, and somebody who came on three days is three
  visitors.
- Visits are rebuilt with Mallard's rules, so visits and bounce rate differ from GA4's.
- Imported visitors never appear as returning in the retention report, and funnels and
  flow do not continue from one session to the next.
- Expect a step in visitors and bounce rate at the date where imported data ends. The
  dashboard does not mark it.

## Running it again

Importing the same file twice stores nothing the second time, and a later export that
overlaps only adds what is new. This holds as long as `MALLARD_SECRET` and the privacy
settings stay the same; after changing them, a repeated import stores everything again.

If an import is interrupted, run it again.

To undo one, [erase](api-reference/stats.md#delete-apigdprerase) the site's days or
restore the backup.

## Other products

| Product | Export | Importable |
|---|---|---|
| Google Analytics 4 | One row per event (BigQuery) | yes |
| Plausible, Fathom | Daily totals | no |
| Umami, Matomo | Events, but without a published description of the fields | no |

Totals cannot be turned back into events.
