# Analytics Stats

All routes here need [read access](index.md#access) unless noted.

## Common parameters

| Parameter | Meaning |
|---|---|
| `site_id` | Required. |
| `period` | `day` or `today`, `7d`, `30d` (default), `90d`, `12mo`. All include today. |
| `start_date`, `end_date` | `YYYY-MM-DD`, both included, always together, at most 366 days apart. They override `period`. |
| `filters` | Limit the report to part of the traffic; see below. |
| `limit` | Rows, where the route returns a list. Above the maximum is a `400`. |

Days are UTC days.

Reports are cached for `cache_ttl_secs` (default 60), except realtime and exports. When
all slots are busy a request waits up to 5 seconds and then gets `429`. A query is
stopped after 20 seconds with `504`. Both times are
[settings](../configuration.md#reports).

### Filters

```
filters=browsers==Chrome
filters=countries==DE;devices!=mobile
```

- Conditions are `dimension==value` or `dimension!=value`, joined with `;`. All must hold.
- The dimension names are those of the [breakdowns](#get-apistatsbreakdowndimension),
  except `entry-pages` and `exit-pages`.
- Values match exactly, including upper and lower case. `(unknown)` matches events where
  the value is missing, and `!=` includes them.
- In a value, write `%` as `%25`, `;` as `%3B`, `=` as `%3D` and `!` as `%21`. Then
  encode the whole parameter for the URL as usual.
- At most 12 conditions, each value at most 512 bytes.

A filter on an event's own property, such as `pages`, counts the matching events. A
filter on where a visit came from (`channels`, `sources`, `referrers`, `utm-*`) keeps
whole visits. Visit figures always cover whole visits; see
[Metric Definitions](../metric-definitions.md#filters).

## `GET /api/sites`

```json
{
  "sites": ["example.com", "blog.example.com"],
  "details": [
    {"site_id": "example.com", "events_30d": 8412},
    {"site_id": "blog.example.com", "events_30d": 0}
  ]
}
```

Every site with stored events, and every site in `site_ids`, ordered by events in the
last 30 days.

## `GET /api/stats/main`

```json
{
  "unique_visitors": 1284,
  "total_pageviews": 3910,
  "total_events": 4102,
  "views_per_visitor": 3.05,
  "total_sessions": 1601,
  "bounce_rate": 0.42,
  "avg_visit_duration_secs": 96.4,
  "views_per_visit": 2.44,
  "sessions_available": true
}
```

With `round_timestamps` or `gdpr_mode` on, the four visit figures are `null`,
`sessions_available` is `false` and `sessions_unavailable_reason` is
`"timestamps_rounded"`.

`compare=previous_period` adds the period just before, and `compare=year_over_year` the
same dates 365 days earlier:

```json
"comparison": {
  "start_date": "2026-11-01", "end_date": "2026-11-30",
  "unique_visitors": 1102, "total_pageviews": 3301, "total_events": 3480,
  "total_sessions": 1390, "bounce_rate": 0.45, "avg_visit_duration_secs": 88.1
}
```

Both periods have the same length. If the requested one includes today, the earlier one
stops at the same time of day. While timestamps are rounded that is not possible for a
single day, and `comparison` is absent. `compare` is read by this route, by the time
series and by the breakdowns.

## `GET /api/stats/timeseries`

```json
[{"date": "2026-12-01", "visitors": 42, "pageviews": 130}]
```

One entry per bucket, empty ones included. Buckets are hours up to 2 days
(`2026-12-01 14:00`), days up to 120 days, and weeks above that. Weeks start on Monday;
the first and last may lie partly outside the range.

With `compare`, each bucket carries the same bucket of the earlier period:

```json
[{"date": "2026-12-01", "visitors": 42, "pageviews": 130,
  "comparison": {"date": "2026-11-01", "visitors": 39, "pageviews": 118}}]
```

The earlier bucket covers exactly the same length of time, moved back by the distance
between the two periods, so with weekly buckets its `date` need not be a Monday. If the
requested period includes today, the earlier one stops at the same time of day and the
buckets after that have no `comparison`.

## `GET /api/stats/breakdown/{dimension}`

```json
[{"value": "/pricing", "visitors": 210, "pageviews": 260, "events": 271}]
```

Ordered by visitors. `limit` is 10 by default, at most 1000.

With `compare`, each row carries the counts of the same value in the earlier period,
whatever its rank was then; zeros mean it did not occur:

```json
[{"value": "/pricing", "visitors": 210, "pageviews": 260, "events": 271,
  "comparison": {"visitors": 188, "pageviews": 240, "events": 251}}]
```

`entry-pages` and `exit-pages` include `sessions` in the comparison too.

| Dimension | Groups by |
|---|---|
| `pages` | Path |
| `entry-pages`, `exit-pages` | First or last page of each visit. Rows also have `sessions`, and the other counts cover those whole visits. |
| `channels` | How the visit arrived; see [the list](../metric-definitions.md#channels) |
| `sources` | Name of the referring site or app |
| `referrers` | Full referrer address |
| `utm-sources`, `utm-mediums`, `utm-campaigns`, `utm-contents`, `utm-terms` | The `utm_*` tags |
| `countries`, `regions`, `cities` | Location |
| `browsers`, `browser-versions`, `os`, `os-versions` | Browser and system |
| `devices`, `screen-sizes` | Device type and window width |
| `events` | Event name |

## `GET /api/stats/sessions`

```json
{"total_sessions": 6, "avg_session_duration_secs": 350.0, "avg_pages_per_session": 1.5, "bounce_rate": 0.333}
```

The visit figures of `/api/stats/main` on their own. `503` (`session_data_unavailable`)
while timestamps are rounded.

## `GET /api/stats/realtime`

```json
{
  "current_visitors": 7,
  "pageviews": 19,
  "window_minutes": 5,
  "top_pages": [{"value": "/pricing", "visitors": 3}],
  "top_sources": [{"value": "Google", "visitors": 4}],
  "per_minute": [2, 5, 3, 4, 3, 2]
}
```

The last `realtime_window_minutes`, whatever `period` says, or the time since the hour
began while timestamps are rounded. It accepts `filters`.

## `GET /api/stats/goals`

```json
[{"name": "signup", "visitors": 64, "events": 71, "conversion_rate": 0.05}]
```

Every event other than `pageview`. `conversion_rate` is the share of all visitors.

## Custom properties

`GET /api/stats/properties` lists the property names in use: `["coupon", "plan"]`.

`GET /api/stats/property-values?key=plan&event=signup` counts the values of one, at most
50. `event` is optional. `key` may contain letters, digits, `_`, `-` and `.`; `a.b` finds
the name `a.b`, or `b` inside `a`.

```json
[{"value": "pro", "visitors": 41, "events": 44}]
```

## `GET /api/stats/revenue`

```json
{
  "by_currency": [{"currency": "USD", "total": 4820.0, "transactions": 61, "paying_visitors": 58, "average_order_value": 79.02}],
  "by_event": [{"value": "purchase", "currency": "USD", "total": 4820.0, "transactions": 61}],
  "by_page": [{"value": "/checkout", "currency": "USD", "total": 4820.0, "transactions": 61}]
}
```

Currencies are never added together.

## `GET /api/stats/export`

| Parameter | Default | Meaning |
|---|---|---|
| `kind` | `daily` | `daily`: one row per day with visitors, pageviews, and that day's top page and source. `raw`: one row per event. |
| `format` | `csv` | `csv` or `json` |
| `limit` | 100000 | For `raw`, at most 1,000,000 rows, oldest first |

`filters` apply. Raw exports contain every stored column except `site_id` and
`visitor_id`. In CSV, values that a spreadsheet would run as a formula start with an
apostrophe.

A raw export is written to a file on the server first and sent afterwards. One raw
export runs at a time; another gets `429`. A download may take 10 minutes and is ended
when the client takes nothing for 30 seconds.

For a data warehouse use the [Parquet export](../exporting-parquet.md).

## `DELETE /api/gdpr/erase`

Needs admin access. Permanently deletes one site's events for a range of days. All three
parameters are required.

```
DELETE /api/gdpr/erase?site_id=example.com&start_date=2026-01-01&end_date=2026-01-31
```

```json
{
  "status": "erased", "site_id": "example.com",
  "start_date": "2026-01-01", "end_date": "2026-01-31",
  "db_records_deleted": 0, "parquet_partitions_deleted": 31
}
```

`db_records_deleted` counts only events not yet moved to Parquet files;
`parquet_partitions_deleted` counts the days removed from them.

If some days could not be deleted the answer is `500` with `"status": "partial"` and
`failed_dates`. Those days are still stored: fix the cause, usually permissions, and
repeat the request.

It cannot delete one person's events, and it does not touch backups. See
[Privacy and GDPR](../privacy-gdpr.md#erasure).
