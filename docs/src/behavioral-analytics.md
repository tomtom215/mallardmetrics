# Behavioral Analytics

Funnels, retention, sequences and flow use
[`behavioral`](https://github.com/tomtom215/duckdb-behavioral), an extension for DuckDB
by the author of Mallard Metrics. All other reports work without it.

## The extension

On first start the server downloads it from `community-extensions.duckdb.org` (plain
HTTP, port 80) into `data_dir/extensions`, and loads it from there afterwards. If that
fails, the server starts anyway, tries again every minute, and these four reports answer
`503` (`behavioral_unavailable`) until it works.

- Version 0.10.0 or newer is required. `/health/detailed` shows the version in use.
- It exists for Linux with glibc and for macOS, on x86-64 and arm64. Not for musl (Alpine).
- Every DuckDB version needs its own copy, so an upgrade may download it again.
- For a server without internet access, see
  [Installing the extension](troubleshooting.md#installing-the-extension-without-internet).

While `round_timestamps` is on, funnels, sequences and flow answer `503`
(`session_data_unavailable`). Retention still works.

The [common parameters](api-reference/stats.md#common-parameters) apply to every route
below. What the numbers mean is on [Metric Definitions](metric-definitions.md#funnels).

## Steps

Funnels and sequences take `steps`: 2 to 32, separated by commas.

| Step | Matches |
|---|---|
| `page:/pricing` | Any event on that path |
| `event:signup` | Events with that name |

A value is matched exactly. It is at most 256 bytes and cannot contain a comma.

## Funnels

```
GET /api/stats/funnel?site_id=example.com&steps=page:/,page:/pricing,event:signup&window=1 day
```

```json
[
  {"step": 1, "visitors": 400, "conversion_rate": 1.0, "dropped_off": 0},
  {"step": 2, "visitors": 200, "conversion_rate": 0.5, "dropped_off": 200},
  {"step": 3, "visitors": 50, "conversion_rate": 0.125, "dropped_off": 150}
]
```

`conversion_rate` is relative to step 1. `window` is a number and a unit from `seconds` to
`weeks`, at most 52 weeks.

`modes` changes how events are matched. Combine them with commas:

| Mode | Effect |
|---|---|
| `strict_once` | One event completes at most one step. **On by default**, unless you pass `strict_increase`. |
| `strict_increase` | Each step must be later than the one before, not at the same time. |
| `strict_order` | No earlier step may occur between two matched steps. |
| `strict`, `strict_deduplication` | A repeat of the step just matched ends the attempt. |
| `allow_reentry` | Doing the first step again restarts the funnel. Needs `strict_order`. |
| `timestamp_dedup` | Events at the same time as the last matched one are skipped. |

## Retention

```
GET /api/stats/retention?site_id=example.com&period=90d&weeks=4
```

```json
{
  "cohorts": [{
    "cohort_date": "2026-11-02", "cohort_size": 40,
    "retained": [40, 12, 8, 0], "retention_rates": [1.0, 0.3, 0.2, 0.0],
    "complete_weeks": 3, "partial_first_week": false
  }],
  "identity_supports_cohorts": true,
  "caveat": null,
  "visitor_salt_rotation_days": 30
}
```

- `weeks` is 2 to 32, default 4.
- `complete_weeks`: weeks beyond this number are not over yet, so a low figure there means
  "not yet".
- `partial_first_week`: the report starts in the middle of this group's first week.
- `identity_supports_cohorts` is `false` when visitor IDs do not live long enough for
  this report. `caveat` then says what to change.

## Sequences

```
GET /api/stats/sequences?site_id=example.com&steps=page:/pricing,event:signup
```

```json
{"converting_visitors": 89, "total_visitors": 500, "conversion_rate": 0.178, "total_matches": 112}
```

`total_matches` counts a visitor who did it three times three times.

## Flow

```
GET /api/stats/flow?site_id=example.com&page=/pricing&direction=forward
```

```json
[{"next_page": "/signup", "visitors": 234, "share": 0.47}]
```

`direction` is `forward` (default) or `backward`; the field is `next_page` in both cases.
`limit` is 10 by default, at most 100.
