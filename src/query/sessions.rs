//! The one definition of a session, shared by every query that reports on them.
//!
//! Plain SQL on purpose. The `behavioral` extension has a `sessionize` that gives
//! the same answer (a test compares them), but it is downloaded at run time, and
//! visits and bounce rate must work without it.
//!
//! # Definitions
//!
//! These follow the conventions shared by Plausible and Matomo, where one
//! exists, so a figure here means what a reader coming from either expects.
//!
//! - **Session**: a maximal run of one visitor's events, of any kind, in which
//!   no two consecutive events are further apart than the configured session
//!   window (30 minutes by default). Custom events keep a session alive: a
//!   visitor who watches a video for 25 minutes between two pageviews was never
//!   idle.
//! - **Counted session**: a session containing at least one pageview. An event
//!   with no pageview behind it in the range (a tracked click whose pageview
//!   predates the range) is not a visit, and counting it would drag every
//!   per-visit average toward zero.
//! - **Bounce**: a counted session with exactly one event, which is a pageview.
//!   A custom event is an interaction, so a visit with one pageview and one
//!   click is engaged. (Matomo counts events as actions; Plausible ends the
//!   bounce on an interactive event.)
//! - **Duration**: last event minus first event in the session, in seconds.
//! - **Views per visit**: mean pageviews per counted session.
//! - **Entry / exit page**: the pathname of the session's first / last
//!   pageview.
//! - **Filters select sessions, they do not cut them.** A session is kept when
//!   at least one of its events matches *every* filter, and it is then measured
//!   in full. Filtering the rows first made a two-page visit narrowed to one of
//!   its pages look like a one-page bounce.
//!
//! # Precision
//!
//! All of this assumes event timestamps are real. With `gdpr_mode` they are
//! rounded to the hour, and every figure here degenerates (see
//! `StatsParams` handling in `api::stats`); callers must not run these
//! queries on rounded data.

use super::breakdowns::Dimension;
use super::{Filter, QueryScope, UNKNOWN_VALUE};

/// Window used when the configured one fails validation.
const FALLBACK_WINDOW: &str = "30 minutes";

/// The validated session window, interpolated into SQL.
///
/// It comes from operator configuration rather than request input and is
/// validated at startup; it is re-checked here so a future caller cannot
/// interpolate something arbitrary.
pub(super) fn window(scope: &QueryScope) -> &str {
    if scope.session_window_is_safe() {
        scope.session_window.as_str()
    } else {
        FALLBACK_WINDOW
    }
}

/// `from` with a `session_id` column that counts each visitor's sessions.
///
/// `from` is any relation with `visitor_id` and `timestamp`. The running total
/// uses the default `RANGE` frame, which treats events with the same timestamp
/// as one step. With `ROWS` the two window passes could order such events
/// differently and put one of them in the session before.
pub(super) fn numbered(from: &str, window: &str) -> String {
    format!(
        "(SELECT *, SUM(starts_session) OVER (
                PARTITION BY visitor_id ORDER BY timestamp) AS session_id
          FROM (SELECT *, CASE WHEN timestamp - LAG(timestamp) OVER (
                              PARTITION BY visitor_id ORDER BY timestamp)
                          <= INTERVAL '{window}' THEN 0 ELSE 1 END AS starts_session
                FROM {from}))"
    )
}

/// Event names the optional extras script sends in the background, with no
/// action by the visitor: reaching a scroll depth and the time a page was
/// engaged with are both reported as the page is hidden.
///
/// They are real events (they count in `total_events` and can be queried), but
/// they are not interaction, so they must not end a bounce: turning the extras
/// on would otherwise make every visit look engaged. `tracking/extras.js` is
/// the source of these names; a test keeps the two in step.
pub const PASSIVE_EVENTS: &[&str] = &["Engagement", "Scroll Depth"];

/// `PASSIVE_EVENTS` as the body of a SQL `IN (...)`. The names are constants of
/// this crate, never request input, so inlining them is safe.
fn passive_sql_list() -> String {
    PASSIVE_EVENTS
        .iter()
        .map(|name| format!("'{name}'"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// Which rows of `per_visit` are counted sessions in the segment.
pub(super) const COUNTED: &str = "page_count >= 1 AND matching_events >= 1";

/// SQL beginning a `WITH` list with a `per_session` CTE, one row per counted
/// session in the segment.
///
/// `per_session` has: `visitor_id`, `session_id`, `event_count`,
/// `interaction_count` (events other than [`PASSIVE_EVENTS`]), `page_count`,
/// `duration_secs`, `entry_page`, `exit_page`, and `matching_events` and
/// `matching_pageviews`, those inside the segment. It selects from `per_visit`,
/// which also has the sessions that are not counted. The caller supplies the
/// statement that follows, e.g. `SELECT COUNT(*) FROM per_session`.
///
/// Bind with [`per_session_params`].
pub fn per_session_cte(scope: &QueryScope) -> String {
    visits_cte(scope, None)
}

/// [`per_session_cte`], with each visit's value of `source` as `source_value`
/// when given. That must be a dimension that says where a visit came from.
///
/// The source of a visit is taken from its first event that has one, like in
/// [`QueryScope::events`], but here it costs no sort of its own.
pub(super) fn visits_cte(scope: &QueryScope, source: Option<Dimension>) -> String {
    let range = QueryScope::range_clause();
    let passive = passive_sql_list();
    let (by_source, by_event) = split(scope);
    let needs_source = !by_source.is_empty() || source.is_some();

    // Selecting sessions evaluates the segment per event and keeps any session
    // with a match; cutting events applies it in the WHERE, so sessions form
    // only from events inside it.
    let (from, row_columns, visit_columns, having) = if needs_source {
        // The rows reach back before the range, for the source only: `in_range`
        // keeps the earlier ones out of every figure.
        let first = |value: &str, otherwise: &str| {
            format!(
                "COALESCE(ARG_MIN({value}, timestamp) FILTER (WHERE sourced), {otherwise}({value}))"
            )
        };
        let value = source.map_or("''", Dimension::expression);
        (
            scope.visit_rows(),
            format!(
                "{} AS in_segment, COALESCE({}, FALSE) AS from_source, sourced,
                 COALESCE({value}, '{UNKNOWN_VALUE}') AS source_value,
                 {range} AS in_range",
                all_of(&by_event),
                all_of(&by_source),
            ),
            format!(", {} AS source_value", first("source_value", "ANY_VALUE")),
            format!("HAVING {}", first("from_source", "BOOL_OR")),
        )
    } else {
        let (in_segment, cut) = if scope.cuts_events() {
            ("TRUE", format!(" AND {}", scope.filter_expr()))
        } else {
            (&*scope.filter_expr(), String::new())
        };
        (
            format!("{} WHERE {range}{cut}", scope.events()),
            format!("{in_segment} AS in_segment, TRUE AS in_range"),
            String::new(),
            String::new(),
        )
    };
    format!(
        "WITH scoped AS (
             SELECT visitor_id, timestamp, event_name, pathname, {row_columns} FROM {from}
         ),
         per_visit AS (
             SELECT visitor_id, session_id,
                    COUNT(*) FILTER (WHERE in_range AND in_segment) AS matching_events,
                    COUNT(*) FILTER (WHERE in_range AND in_segment AND event_name = 'pageview')
                        AS matching_pageviews,
                    COUNT(*) FILTER (WHERE in_range) AS event_count,
                    COUNT(*) FILTER (WHERE in_range AND event_name NOT IN ({passive}))
                        AS interaction_count,
                    COUNT(*) FILTER (WHERE in_range AND event_name = 'pageview') AS page_count,
                    EXTRACT(EPOCH FROM (MAX(timestamp) FILTER (WHERE in_range)
                                      - MIN(timestamp) FILTER (WHERE in_range))) AS duration_secs,
                    MIN_BY(pathname, timestamp)
                        FILTER (WHERE in_range AND event_name = 'pageview') AS entry_page,
                    MAX_BY(pathname, timestamp)
                        FILTER (WHERE in_range AND event_name = 'pageview') AS exit_page
                    {visit_columns}
             FROM {sessions}
             GROUP BY visitor_id, session_id {having}
         ),
         per_session AS (
             SELECT * FROM per_visit WHERE {COUNTED}
         )",
        sessions = numbered("scoped", window(scope)),
    )
}

/// The scope's filters: those about where a visit came from, and the others.
///
/// A boundary that hides the visit's source leaves only conditions on events.
fn split(scope: &QueryScope) -> (Vec<&Filter>, Vec<&Filter>) {
    scope
        .filters
        .iter()
        .partition(|f| f.by_source() && !scope.hides_visit_source())
}

/// True for an event, or a visit, that meets every one of `filters`.
fn all_of(filters: &[&Filter]) -> String {
    if filters.is_empty() {
        return "TRUE".to_string();
    }
    let predicates: Vec<String> = filters.iter().map(|f| f.predicate()).collect();
    format!("({})", predicates.join(" AND "))
}

/// The parameters of [`per_session_cte`] and [`visits_cte`], in text order:
/// filter values, those on events first, then site, start and end.
///
/// When the filters cut events they sit in the `WHERE`, after the range.
pub fn per_session_params(scope: &QueryScope) -> Vec<&str> {
    let (by_source, by_event) = split(scope);
    let values = by_event.iter().chain(&by_source).filter_map(|f| f.param());
    if scope.cuts_events() && by_source.is_empty() {
        return scope.range_params().into_iter().chain(values).collect();
    }
    values.chain(scope.range_params()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::test_support::{TestDb, filtered_scope, scope};

    #[test]
    fn test_cte_binds_filter_values_before_the_range() {
        let s = filtered_scope("2024-01-01", "2024-02-01", "browsers==Chrome");
        let sql = per_session_cte(&s);
        assert_eq!(
            sql.matches('?').count(),
            per_session_params(&s).len(),
            "every ? needs exactly one value"
        );
        assert_eq!(
            per_session_params(&s),
            ["Chrome", "test.com", "2024-01-01", "2024-02-01"]
        );
        let segment_at = sql.find("browser = ?").expect("segment predicate");
        let range_at = sql.find("site_id = ?").expect("range predicate");
        assert!(segment_at < range_at, "bind order follows text order");
    }

    #[test]
    fn test_cutting_events_binds_the_filter_after_the_range() {
        let s = filtered_scope("2024-01-01", "2024-02-01", "pages==/p1").with_cut_events(true);
        let sql = per_session_cte(&s);
        assert_eq!(sql.matches('?').count(), per_session_params(&s).len());
        assert_eq!(
            per_session_params(&s),
            ["test.com", "2024-01-01", "2024-02-01", "/p1"]
        );
        let range_at = sql.find("site_id = ?").expect("range predicate");
        let segment_at = sql.find("pathname = ?").expect("segment predicate");
        assert!(range_at < segment_at, "bind order follows text order");
        assert!(sql.contains("TRUE AS in_segment"));
    }

    #[test]
    fn test_unfiltered_segment_is_a_constant() {
        let sql = per_session_cte(&scope("2024-01-01", "2024-02-01"));
        assert!(sql.contains("TRUE AS in_segment"));
        assert_eq!(sql.matches('?').count(), 3);
    }

    /// Every session of `from` as (visitor, first, last, events).
    fn sessions_of(from: &str) -> String {
        format!(
            "SELECT visitor_id, MIN(timestamp), MAX(timestamp), COUNT(*)
             FROM {from} GROUP BY visitor_id, session_id"
        )
    }

    #[test]
    fn test_sessions_match_the_behavioral_extension() {
        let db = TestDb::new();
        if !db.require_behavioral("sessionize") {
            return;
        }
        // Whole seconds over two days, so many events share a timestamp; plus
        // gaps of exactly the window, and one second over it.
        db.conn
            .execute_batch(
                "SELECT setseed(0.42);
                 CREATE TABLE e AS
                 SELECT 'v' || (random() * 200)::INT AS visitor_id,
                        TIMESTAMP '2024-01-01' + to_seconds((random() * 172800)::INT) AS timestamp
                 FROM range(50000)
                 UNION ALL SELECT 'at', TIMESTAMP '2024-01-01' + to_seconds(1800 * i) FROM range(9) r(i)
                 UNION ALL SELECT 'over', TIMESTAMP '2024-01-01' + to_seconds(1801 * i) FROM range(9) r(i);
                 INSERT INTO e SELECT * FROM e;",
            )
            .unwrap();
        let ours = sessions_of(&numbered("e", "30 minutes"));
        let theirs = sessions_of(
            "(SELECT *, sessionize(timestamp, INTERVAL '30 minutes') OVER (
                 PARTITION BY visitor_id ORDER BY timestamp) AS session_id FROM e)",
        );
        for (a, b) in [(&ours, &theirs), (&theirs, &ours)] {
            let only_in_a: i64 = db
                .conn
                .query_row(
                    &format!("SELECT COUNT(*) FROM ({a} EXCEPT ALL {b})"),
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(only_in_a, 0);
        }
    }

    #[test]
    fn test_an_unsafe_window_falls_back_to_the_default() {
        let s = QueryScope::new("a", "b", "c", "30 minutes; DROP TABLE events");
        let sql = per_session_cte(&s);
        assert!(sql.contains("INTERVAL '30 minutes'"));
        assert!(!sql.contains("DROP"));
    }
}
