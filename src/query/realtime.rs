use super::QueryScope;
use chrono::NaiveDateTime;
use duckdb::Connection;
use serde::{Deserialize, Serialize};

/// A snapshot of activity in the last few minutes.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RealtimeSnapshot {
    /// Distinct visitors seen inside the window.
    pub current_visitors: u64,
    /// Pageviews inside the window.
    pub pageviews: u64,
    /// Length of the window, in minutes.
    pub window_minutes: u32,
    /// Most-viewed pages inside the window.
    pub top_pages: Vec<RealtimeEntry>,
    /// Most common acquisition sources inside the window.
    pub top_sources: Vec<RealtimeEntry>,
    /// Per-minute pageview counts, oldest first, one entry per minute.
    pub per_minute: Vec<u64>,
}

/// A ranked entry in a realtime list.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RealtimeEntry {
    pub value: String,
    pub visitors: u64,
}

/// How many rows each realtime list holds.
const TOP_N: usize = 10;

/// A [`QueryScope`] seen through the realtime window.
///
/// `QueryScope`'s upper bound is exclusive, which is right for a report over
/// whole days but wrong here. "Right now" ends at this instant, and an event
/// stamped exactly `until` belongs inside the window: the per-minute series has a
/// bucket for that minute, so excluding the event would leave the series
/// disagreeing with the totals beside it. Everything else, the segment above all,
/// means here what it means in every other report.
struct Window {
    scope: QueryScope,
    since: NaiveDateTime,
    until: NaiveDateTime,
}

impl Window {
    /// The relation events are read from; see [`QueryScope::events`].
    fn events(&self) -> std::borrow::Cow<'_, str> {
        self.scope.events()
    }

    /// `site_id = ? AND timestamp BETWEEN ? AND ?`, plus the segment.
    fn where_clause(&self) -> String {
        format!(
            "site_id = ? AND timestamp >= ? AND timestamp <= ?{}",
            self.scope.filter_clause()
        )
    }

    /// Bound values in the order [`Self::where_clause`] spells them.
    fn params(&self) -> Vec<String> {
        let mut out = vec![
            self.scope.site_id.clone(),
            self.since.to_string(),
            self.until.to_string(),
        ];
        out.extend(self.scope.filter_params().map(str::to_string));
        out
    }
}

/// The window to use when timestamps are rounded down to the hour: since the hour
/// began. Anything shorter would miss every event for most of the hour.
pub fn rounded_window_minutes(now: NaiveDateTime) -> u32 {
    use chrono::Timelike;
    now.minute() + 1
}

/// `scope` over the days a window of `window_minutes` ending at `now` touches.
///
/// Those are the files [`ColdReads::scope`](super::scoped::ColdReads::scope) then
/// reads. The window crosses midnight for the first minutes of every UTC day.
#[must_use]
pub fn window_scope(mut scope: QueryScope, window_minutes: u32, now: NaiveDateTime) -> QueryScope {
    let day = |t: NaiveDateTime| t.date().to_string();
    scope.start = day(now - minutes(window_minutes));
    scope.end = day(now + chrono::Duration::days(1));
    scope
}

fn minutes(window_minutes: u32) -> chrono::Duration {
    chrono::Duration::minutes(i64::from(window_minutes.max(1)))
}

/// Current activity in `scope`, which must come from [`window_scope`]: the last
/// `window_minutes`, ending at `now`.
///
/// `now` is a parameter rather than SQL's `NOW()`, whose type needs DuckDB's ICU
/// extension to subtract from and follows the host's time zone, while timestamps
/// are stored in UTC. One instant also keeps the four statements consistent with
/// each other.
///
/// # Errors
///
/// Returns an error if a query fails.
pub fn query_realtime(
    conn: &Connection,
    scope: QueryScope,
    window_minutes: u32,
    now: NaiveDateTime,
) -> Result<RealtimeSnapshot, duckdb::Error> {
    let since = now - minutes(window_minutes);
    let mut scope = Window {
        scope,
        since,
        until: now,
    };

    let events = scope.events();
    let sql = format!(
        "SELECT COUNT(DISTINCT visitor_id),
                COUNT(*) FILTER (WHERE event_name = 'pageview')
         FROM {events}
         WHERE {}",
        scope.where_clause()
    );
    let mut stmt = conn.prepare(&sql)?;
    let (current_visitors, pageviews): (u64, u64) = stmt
        .query_row(duckdb::params_from_iter(scope.params()), |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?;
    drop(stmt);

    let top_pages = query_top(conn, &scope, "pathname")?;
    let per_minute = query_per_minute(conn, &scope, since, now)?;
    scope.scope = scope.scope.attributed();
    let top_sources = query_top(conn, &scope, "referrer_source")?;

    Ok(RealtimeSnapshot {
        current_visitors,
        pageviews,
        window_minutes: window_minutes.max(1),
        top_pages,
        top_sources,
        per_minute,
    })
}

/// Top values of one column inside the realtime window.
///
/// `column` is a fixed identifier chosen by the caller, never request input.
fn query_top(
    conn: &Connection,
    scope: &Window,
    column: &str,
) -> Result<Vec<RealtimeEntry>, duckdb::Error> {
    let where_clause = scope.where_clause();
    let events = scope.events();
    let sql = format!(
        "SELECT COALESCE({column}, '(direct)') AS value, COUNT(DISTINCT visitor_id) AS visitors
         FROM {events}
         WHERE {where_clause}
         GROUP BY value
         ORDER BY visitors DESC, value
         LIMIT {TOP_N}"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(duckdb::params_from_iter(scope.params()), |row| {
            Ok(RealtimeEntry {
                value: row.get(0)?,
                visitors: row.get(1)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// Per-minute pageview counts across the window, gap-filled and oldest first.
fn query_per_minute(
    conn: &Connection,
    scope: &Window,
    since: NaiveDateTime,
    until: NaiveDateTime,
) -> Result<Vec<u64>, duckdb::Error> {
    let where_clause = scope.where_clause();
    let events = scope.events();
    let sql = format!(
        "WITH spine AS (
             SELECT UNNEST(generate_series(
                 DATE_TRUNC('minute', CAST(? AS TIMESTAMP)),
                 DATE_TRUNC('minute', CAST(? AS TIMESTAMP)),
                 INTERVAL '1 minute'
             )) AS bucket
         ),
         agg AS (
             SELECT DATE_TRUNC('minute', timestamp) AS bucket,
                    COUNT(*) FILTER (WHERE event_name = 'pageview') AS pageviews
             FROM {events}
             WHERE {where_clause}
             GROUP BY 1
         )
         SELECT COALESCE(agg.pageviews, 0)
         FROM spine LEFT JOIN agg ON agg.bucket = spine.bucket
         ORDER BY spine.bucket"
    );
    let mut stmt = conn.prepare(&sql)?;
    // The spine's two bounds bind first, then the scope's own parameters.
    let mut bound: Vec<String> = vec![since.to_string(), until.to_string()];
    bound.extend(scope.params());
    let rows = stmt
        .query_map(duckdb::params_from_iter(bound), |row| row.get::<_, u64>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::test_support::TestDb;

    /// A fixed "now" so the window boundaries are exact.
    ///
    /// The tests used to insert `NOW() - INTERVAL 'n minutes'` and query against
    /// the wall clock, which made an event inserted at `:59.9` land in a
    /// different minute bucket from the spine built a millisecond later.
    fn now() -> NaiveDateTime {
        chrono::NaiveDate::from_ymd_opt(2024, 3, 14)
            .unwrap()
            .and_hms_opt(10, 30, 0)
            .unwrap()
    }

    /// Insert an event `minutes_ago` before [`now`].
    fn insert_relative(db: &TestDb, visitor: &str, minutes_ago: i64, pathname: &str) {
        let ts = now() - chrono::Duration::minutes(minutes_ago);
        db.conn
            .execute(
                "INSERT INTO events (site_id, visitor_id, timestamp, event_name, pathname)
                 VALUES ('test.com', ?, ?, 'pageview', ?)",
                duckdb::params![visitor, ts, pathname],
            )
            .unwrap();
    }

    fn snapshot(db: &TestDb, window: u32) -> RealtimeSnapshot {
        let scope = QueryScope::new("test.com", "", "", "30 minutes");
        query_realtime(&db.conn, window_scope(scope, window, now()), window, now()).unwrap()
    }

    #[test]
    fn test_realtime_counts_recent_visitors() {
        let db = TestDb::new();
        insert_relative(&db, "v1", 1, "/");
        insert_relative(&db, "v2", 2, "/pricing");
        insert_relative(&db, "v1", 3, "/about");

        let snap = snapshot(&db, 5);
        assert_eq!(snap.current_visitors, 2);
        assert_eq!(snap.pageviews, 3);
        assert_eq!(snap.window_minutes, 5);
    }

    #[test]
    fn test_realtime_excludes_events_outside_the_window() {
        let db = TestDb::new();
        insert_relative(&db, "recent", 1, "/");
        insert_relative(&db, "old", 60, "/");

        assert_eq!(snapshot(&db, 5).current_visitors, 1);
    }

    #[test]
    fn test_realtime_window_boundary_is_inclusive_at_both_ends() {
        let db = TestDb::new();
        insert_relative(&db, "exactly_at_the_edge", 5, "/");
        insert_relative(&db, "just_outside", 6, "/");
        insert_relative(&db, "right_now", 0, "/");

        assert_eq!(snapshot(&db, 5).current_visitors, 2);
    }

    #[test]
    fn test_realtime_ignores_events_in_the_future() {
        // A client with a skewed clock cannot inflate "right now" — the window
        // is bounded above as well as below.
        let db = TestDb::new();
        insert_relative(&db, "v1", 1, "/");
        insert_relative(&db, "time_traveller", -120, "/");

        assert_eq!(snapshot(&db, 5).current_visitors, 1);
    }

    #[test]
    fn test_realtime_is_empty_without_traffic() {
        let db = TestDb::new();
        let snap = snapshot(&db, 5);
        assert_eq!(snap.current_visitors, 0);
        assert_eq!(snap.pageviews, 0);
        assert!(snap.top_pages.is_empty());
    }

    #[test]
    fn test_realtime_top_pages_are_ranked() {
        let db = TestDb::new();
        insert_relative(&db, "v1", 1, "/popular");
        insert_relative(&db, "v2", 1, "/popular");
        insert_relative(&db, "v3", 1, "/quiet");

        let snap = snapshot(&db, 5);
        assert_eq!(snap.top_pages[0].value, "/popular");
        assert_eq!(snap.top_pages[0].visitors, 2);
        assert_eq!(snap.top_pages[1].value, "/quiet");
    }

    #[test]
    fn test_realtime_sources_default_to_direct() {
        let db = TestDb::new();
        insert_relative(&db, "v1", 1, "/");
        assert_eq!(snapshot(&db, 5).top_sources[0].value, "(direct)");
    }

    #[test]
    fn test_per_minute_series_covers_the_whole_window() {
        let db = TestDb::new();
        insert_relative(&db, "v1", 0, "/");
        let snap = snapshot(&db, 5);
        // generate_series is inclusive at both ends, so a 5-minute window has 6
        // minute boundaries.
        assert_eq!(snap.per_minute.len(), 6);
        assert_eq!(snap.per_minute.iter().sum::<u64>(), 1);
    }

    #[test]
    fn test_per_minute_series_places_events_in_the_right_bucket() {
        let db = TestDb::new();
        insert_relative(&db, "v1", 4, "/");
        insert_relative(&db, "v2", 4, "/");
        insert_relative(&db, "v3", 0, "/");

        // Oldest first: minute -5, -4, -3, -2, -1, 0.
        assert_eq!(snapshot(&db, 5).per_minute, vec![0, 2, 0, 0, 0, 1]);
    }

    #[test]
    fn test_per_minute_totals_agree_with_the_headline_pageviews() {
        let db = TestDb::new();
        for minutes_ago in 0..5 {
            insert_relative(&db, "v1", minutes_ago, "/");
        }
        let snap = snapshot(&db, 5);
        assert_eq!(snap.per_minute.iter().sum::<u64>(), snap.pageviews);
    }

    #[test]
    fn test_zero_window_is_clamped() {
        let db = TestDb::new();
        assert_eq!(snapshot(&db, 0).window_minutes, 1);
    }

    #[test]
    fn test_realtime_is_scoped_to_the_site() {
        let db = TestDb::new();
        insert_relative(&db, "v1", 1, "/");
        db.conn
            .execute(
                "INSERT INTO events (site_id, visitor_id, timestamp, event_name, pathname)
                 VALUES ('other.com', 'v9', ?, 'pageview', '/')",
                duckdb::params![now()],
            )
            .unwrap();
        assert_eq!(snapshot(&db, 5).current_visitors, 1);
    }
}
