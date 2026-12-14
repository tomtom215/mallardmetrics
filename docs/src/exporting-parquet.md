# Exporting to Parquet

Downloads one site's events for a range of days as one Parquet file, for a data warehouse
or a notebook. It needs admin access.

```bash
curl -fsS -H "Authorization: Bearer mm_..." \
  "https://analytics.example.com/api/admin/export/parquet?site_id=example.com&start_date=2026-11-01&end_date=2026-11-30" \
  -o example.com-2026-11.parquet
```

The parameters are `site_id` and either `start_date` with `end_date`, or `period`
(default `30d`). `filters` are not supported.

The answer has a `Content-Length`, so `curl` notices an incomplete download, and the
number of rows in `X-Mallard-Rows`.

| Status | Meaning |
|---|---|
| 400 | More than 1,000,000 events match. Choose fewer days; a file is never cut short. |
| 429 | Another Parquet export is running. |
| 504 | Writing the file took longer than `query_deadline_secs`. Choose fewer days. |

The server writes the file to `data_dir/exports` first, sends it, and deletes it. The disk
needs room for it. A download may take 10 minutes.

## Columns

Rows are in no particular order.

| Column | Type | May be empty |
|---|---|---|
| `site_id` | `VARCHAR` | no |
| `timestamp` | `TIMESTAMP` (UTC, without a zone) | no |
| `event_name`, `pathname` | `VARCHAR` | no |
| `hostname` | `VARCHAR` | yes |
| `referrer`, `referrer_source` | `VARCHAR` | yes |
| `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term` | `VARCHAR` | yes |
| `browser`, `browser_version`, `os`, `os_version` | `VARCHAR` | yes |
| `device_type`, `screen_size` | `VARCHAR` | yes |
| `country_code`, `region`, `city` | `VARCHAR` | yes |
| `props` | `VARCHAR` (JSON text) | yes |
| `revenue_amount` | `DECIMAL(12,2)` | yes |
| `revenue_currency` | `VARCHAR` | yes |
| `is_imported` | `BOOLEAN` | no |

`referrer_source` and the UTM columns hold what came with that event. The dashboard
credits them to the [whole visit](metric-definitions.md#sources); the export does not.

`visitor_id` is left out on purpose: it is personal data, and in a warehouse it could be
joined with other data.

## Size and time

976,696 synthetic events gave a file of 16 MB in about 10 seconds, with about 120 MB of
extra memory, on a debug build with 4 cores and DuckDB 1.5.6. It has not been measured
since.
