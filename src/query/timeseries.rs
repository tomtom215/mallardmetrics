use super::QueryScope;
use duckdb::Connection;
use serde::{Deserialize, Serialize};

/// A single time bucket.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TimeBucket {
    pub date: String,
    pub visitors: u64,
    pub pageviews: u64,
    /// The same bucket of the window this series is compared against, when a
    /// comparison was asked for and that window has got that far.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comparison: Option<ComparedBucket>,
}

/// One bucket of the earlier window: the same length of time, shifted back by
/// the distance between the two windows. Its `date` is the start of that time.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ComparedBucket {
    pub date: String,
    pub visitors: u64,
    pub pageviews: u64,
}

/// Attach the earlier window's series to the current one, bucket for bucket.
///
/// Both come from [`query_timeseries_shifted`] with the same granularity, so
/// bucket `k` of each covers the same stretch of time, `shift` days apart. The
/// earlier series may be shorter, when the current window is still in progress
/// and the earlier one was cut at the same time of day; later buckets then
/// carry no comparison rather than a false zero.
pub fn with_comparison(mut current: Vec<TimeBucket>, earlier: Vec<TimeBucket>) -> Vec<TimeBucket> {
    for (bucket, before) in current.iter_mut().zip(earlier) {
        bucket.comparison = Some(ComparedBucket {
            date: before.date,
            visitors: before.visitors,
            pageviews: before.pageviews,
        });
    }
    current
}

/// Bucket size for a time series.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Granularity {
    Hour,
    Day,
    /// Weeks start on Monday. The first and last may lie partly outside the range.
    Week,
}

impl Granularity {
    const fn trunc_unit(self) -> &'static str {
        match self {
            Self::Hour => "hour",
            Self::Day => "day",
            Self::Week => "week",
        }
    }

    const fn format_str(self) -> &'static str {
        match self {
            Self::Hour => "%Y-%m-%d %H:00",
            Self::Day | Self::Week => "%Y-%m-%d",
        }
    }

    const fn step_interval(self) -> &'static str {
        match self {
            Self::Hour => "1 hour",
            Self::Day => "1 day",
            Self::Week => "7 days",
        }
    }

    /// Cap on generated buckets, so a wide range cannot produce a huge series.
    const fn max_buckets(self) -> usize {
        match self {
            // 90 days of hourly buckets; the API caps ranges well below this.
            Self::Hour => 2_200,
            // A little over a year of daily buckets.
            Self::Day | Self::Week => 400,
        }
    }

    /// Choose a granularity that keeps the series readable for a given span.
    pub const fn for_span_days(days: i64) -> Self {
        match days {
            ..=2 => Self::Hour,
            3..=120 => Self::Day,
            _ => Self::Week,
        }
    }
}

/// Query a time series, emitting a row for every bucket in range.
///
/// Buckets with no events are returned with zero counts. If they were absent,
/// a chart would join the days on either side of an outage and show traffic
/// that never happened.
///
/// # Errors
///
/// Returns an error if the query fails.
pub fn query_timeseries(
    conn: &Connection,
    scope: &QueryScope,
    granularity: Granularity,
) -> Result<Vec<TimeBucket>, duckdb::Error> {
    query_timeseries_shifted(conn, scope, granularity, 0)
}

/// [`query_timeseries`] for the window a report is compared against.
///
/// `shift_days` is how far that window lies before the one it is compared
/// with. Its events are moved forward by that much before they are put into
/// buckets, so the buckets are those of the current window: the same
/// boundaries, the same count, however the two windows fall against calendar
/// weeks. Each bucket's `date` is then moved back again, so it names the time
/// the figures are really from. With `0` this is the plain series.
///
/// # Errors
///
/// Returns an error if the query fails.
pub fn query_timeseries_shifted(
    conn: &Connection,
    scope: &QueryScope,
    granularity: Granularity,
    shift_days: i64,
) -> Result<Vec<TimeBucket>, duckdb::Error> {
    let sql = timeseries_sql(granularity, scope, shift_days);
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(duckdb::params_from_iter(timeseries_params(scope)), |row| {
            Ok(TimeBucket {
                date: row.get(0)?,
                visitors: row.get(1)?,
                pageviews: row.get(2)?,
                comparison: None,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// SQL for the gap-filled time series. Split out so it can be unit-tested.
///
/// `shift_days` is interpolated: it is computed from two validated dates, never
/// taken from a request as text.
fn timeseries_sql(granularity: Granularity, scope: &QueryScope, shift_days: i64) -> String {
    let filters = scope.filter_clause();
    let trunc = granularity.trunc_unit();
    let fmt = granularity.format_str();
    let step = granularity.step_interval();
    let max_buckets = granularity.max_buckets();
    let events = scope.events();
    // The range test stays on the bare column, so DuckDB can still skip files
    // and row groups by their statistics; only the bucketing is shifted.
    let shift = format!("INTERVAL '{shift_days} days'");

    // The spine is generated from the requested bounds so that empty buckets
    // still appear. `end` is exclusive, so one microsecond is subtracted before
    // generating the series; otherwise a range ending exactly on a boundary
    // would emit a trailing bucket that the aggregate can never populate.
    format!(
        "WITH bounds AS (
             SELECT CAST(? AS TIMESTAMP) AS lo, CAST(? AS TIMESTAMP) AS hi
         ),
         spine AS (
             SELECT UNNEST(generate_series(
                 DATE_TRUNC('{trunc}', (SELECT lo FROM bounds) + {shift}),
                 (SELECT hi FROM bounds) + {shift} - INTERVAL '1 microsecond',
                 INTERVAL '{step}'
             )) AS bucket_ts
             LIMIT {max_buckets}
         ),
         agg AS (
             SELECT DATE_TRUNC('{trunc}', timestamp + {shift}) AS bucket_ts,
                    COUNT(DISTINCT visitor_id) AS visitors,
                    COUNT(*) FILTER (WHERE event_name = 'pageview') AS pageviews
             FROM {events}
             WHERE site_id = ?
               AND timestamp >= (SELECT lo FROM bounds)
               AND timestamp <  (SELECT hi FROM bounds){filters}
             GROUP BY 1
         )
         SELECT STRFTIME(spine.bucket_ts - {shift}, '{fmt}'),
                COALESCE(agg.visitors, 0),
                COALESCE(agg.pageviews, 0)
         FROM spine LEFT JOIN agg ON agg.bucket_ts = spine.bucket_ts
         ORDER BY spine.bucket_ts"
    )
}

/// Bind order for [`timeseries_sql`]: start, end, site_id, then filter values.
///
/// The spine CTE needs the bounds before the aggregate needs the site, so this
/// query's parameter order differs from [`QueryScope::params`].
fn timeseries_params(scope: &QueryScope) -> Vec<&str> {
    let mut out = Vec::with_capacity(3 + scope.filters.len());
    out.push(scope.start.as_str());
    out.push(scope.end.as_str());
    out.push(scope.site_id.as_str());
    out.extend(scope.filter_params());
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::test_support::{TestDb, insert_pageview, scope};

    fn run(conn: &Connection, scope: &QueryScope, granularity: Granularity) -> Vec<TimeBucket> {
        query_timeseries(conn, scope, granularity).unwrap()
    }

    #[test]
    fn test_daily_timeseries() {
        let db = TestDb::new();
        insert_pageview(&db.conn, "v1", "2024-01-15 10:00:00", "/");
        insert_pageview(&db.conn, "v1", "2024-01-15 14:00:00", "/");
        insert_pageview(&db.conn, "v2", "2024-01-16 10:00:00", "/");

        let buckets = run(
            &db.conn,
            &scope("2024-01-15", "2024-01-17"),
            Granularity::Day,
        );
        assert_eq!(buckets.len(), 2);
        assert_eq!(buckets[0].date, "2024-01-15");
        assert_eq!(buckets[0].pageviews, 2);
        assert_eq!(buckets[0].visitors, 1);
        assert_eq!(buckets[1].date, "2024-01-16");
        assert_eq!(buckets[1].pageviews, 1);
    }

    #[test]
    fn test_empty_days_are_filled_with_zeros() {
        // Regression: days with no traffic used to be omitted entirely, so a
        // chart drawn from the result connected the surrounding days and
        // implied traffic that never happened.
        let db = TestDb::new();
        insert_pageview(&db.conn, "v1", "2024-01-15 10:00:00", "/");

        let buckets = run(
            &db.conn,
            &scope("2024-01-14", "2024-01-18"),
            Granularity::Day,
        );
        assert_eq!(
            buckets.iter().map(|b| b.date.as_str()).collect::<Vec<_>>(),
            vec!["2024-01-14", "2024-01-15", "2024-01-16", "2024-01-17"]
        );
        assert_eq!(buckets[0].pageviews, 0);
        assert_eq!(buckets[1].pageviews, 1);
        assert_eq!(buckets[2].pageviews, 0);
        assert_eq!(buckets[3].pageviews, 0);
    }

    #[test]
    fn test_hourly_timeseries_fills_gaps() {
        let db = TestDb::new();
        insert_pageview(&db.conn, "v1", "2024-01-15 10:00:00", "/");
        insert_pageview(&db.conn, "v1", "2024-01-15 10:30:00", "/");
        insert_pageview(&db.conn, "v1", "2024-01-15 12:00:00", "/");

        let buckets = run(
            &db.conn,
            &scope("2024-01-15 10:00:00", "2024-01-15 13:00:00"),
            Granularity::Hour,
        );
        assert_eq!(buckets.len(), 3);
        assert_eq!(buckets[0].date, "2024-01-15 10:00");
        assert_eq!(buckets[0].pageviews, 2);
        assert_eq!(buckets[1].date, "2024-01-15 11:00");
        assert_eq!(buckets[1].pageviews, 0, "the quiet hour must still appear");
        assert_eq!(buckets[2].pageviews, 1);
    }

    #[test]
    fn test_empty_range_still_returns_buckets() {
        let db = TestDb::new();
        let buckets = run(
            &db.conn,
            &scope("2024-01-15", "2024-01-18"),
            Granularity::Day,
        );
        assert_eq!(buckets.len(), 3);
        assert!(buckets.iter().all(|b| b.pageviews == 0 && b.visitors == 0));
    }

    #[test]
    fn test_exclusive_end_bound_emits_no_trailing_bucket() {
        let db = TestDb::new();
        let buckets = run(
            &db.conn,
            &scope("2024-01-15", "2024-01-16"),
            Granularity::Day,
        );
        assert_eq!(buckets.len(), 1, "one day, not two: end is exclusive");
        assert_eq!(buckets[0].date, "2024-01-15");
    }

    #[test]
    fn test_events_outside_the_range_are_excluded() {
        let db = TestDb::new();
        insert_pageview(&db.conn, "v1", "2024-01-14 23:59:59", "/");
        insert_pageview(&db.conn, "v2", "2024-01-16 00:00:00", "/");
        let buckets = run(
            &db.conn,
            &scope("2024-01-15", "2024-01-16"),
            Granularity::Day,
        );
        assert_eq!(buckets.len(), 1);
        assert_eq!(buckets[0].pageviews, 0);
    }

    #[test]
    fn test_custom_events_do_not_count_as_pageviews() {
        let db = TestDb::new();
        db.insert_event("v1", "2024-01-15 10:00:00", "signup", "/");
        let buckets = run(
            &db.conn,
            &scope("2024-01-15", "2024-01-16"),
            Granularity::Day,
        );
        assert_eq!(buckets[0].pageviews, 0);
        assert_eq!(buckets[0].visitors, 1, "the visitor is still counted");
    }

    #[test]
    fn test_granularity_selection() {
        assert_eq!(Granularity::for_span_days(0), Granularity::Hour);
        assert_eq!(Granularity::for_span_days(1), Granularity::Hour);
        assert_eq!(Granularity::for_span_days(2), Granularity::Hour);
        assert_eq!(Granularity::for_span_days(7), Granularity::Day);
        assert_eq!(Granularity::for_span_days(90), Granularity::Day);
        assert_eq!(Granularity::for_span_days(365), Granularity::Week);
    }

    #[test]
    fn test_bucket_count_is_capped() {
        // A pathological range must not generate an unbounded spine.
        let db = TestDb::new();
        let wide = QueryScope::new("test.com", "1990-01-01", "2030-01-01", "30 minutes");
        let buckets = run(&db.conn, &wide, Granularity::Day);
        assert!(
            buckets.len() <= Granularity::Day.max_buckets(),
            "generated {} buckets",
            buckets.len()
        );
    }

    #[test]
    fn test_a_shifted_series_has_the_current_windows_buckets() {
        // Eight days compared with the eight before: 8 is not a multiple of 7,
        // so calendar weeks fall differently in the two windows. The earlier
        // series must still have exactly the current one's buckets, each
        // covering the same seven days shifted back by eight.
        let db = TestDb::new();
        insert_pageview(&db.conn, "v1", "2024-01-07 10:00:00", "/"); // a Sunday
        insert_pageview(&db.conn, "v2", "2024-01-10 10:00:00", "/");
        let current = run(
            &db.conn,
            &scope("2024-01-15", "2024-01-23"),
            Granularity::Week,
        );
        let earlier = query_timeseries_shifted(
            &db.conn,
            &scope("2024-01-07", "2024-01-15"),
            Granularity::Week,
            8,
        )
        .unwrap();
        assert_eq!(current.len(), 2, "Mon 15 to Sun 21, then Mon 22");
        assert_eq!(earlier.len(), current.len());
        // Bucket 1 of the current window is 2024-01-15 to 01-21; its
        // counterpart is 2024-01-07 to 01-13 and holds both events.
        assert_eq!(earlier[0].date, "2024-01-07");
        assert_eq!(earlier[0].visitors, 2);
        assert_eq!(earlier[1].date, "2024-01-14");
        assert_eq!(earlier[1].visitors, 0);
    }

    #[test]
    fn test_a_zero_shift_is_the_plain_series() {
        let db = TestDb::new();
        insert_pageview(&db.conn, "v1", "2024-01-15 10:00:00", "/");
        let s = scope("2024-01-14", "2024-01-17");
        assert_eq!(
            query_timeseries_shifted(&db.conn, &s, Granularity::Day, 0).unwrap(),
            run(&db.conn, &s, Granularity::Day)
        );
    }

    #[test]
    fn test_comparison_is_attached_by_position_and_never_invented() {
        let bucket = |date: &str, visitors: u64| TimeBucket {
            date: date.to_string(),
            visitors,
            pageviews: visitors,
            comparison: None,
        };
        let merged = with_comparison(
            vec![bucket("2024-02-01", 5), bucket("2024-02-02", 6)],
            vec![bucket("2024-01-01", 3)],
        );
        assert_eq!(
            merged[0].comparison,
            Some(ComparedBucket {
                date: "2024-01-01".to_string(),
                visitors: 3,
                pageviews: 3
            })
        );
        assert_eq!(
            merged[1].comparison, None,
            "the earlier window stopped here"
        );
    }

    #[test]
    fn test_sql_uses_only_bound_parameters() {
        let sql = timeseries_sql(Granularity::Day, &scope("2024-01-01", "2024-02-01"), 0);
        assert_eq!(sql.matches('?').count(), 3);
    }
}
