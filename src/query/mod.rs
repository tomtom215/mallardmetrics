pub mod breakdowns;
pub mod cache;
pub mod events;
pub mod export;
pub mod extension;
pub mod flow;
pub mod funnel;
pub mod metrics;
pub mod parquet_export;
pub mod realtime;
pub mod retention;
pub mod revenue;
pub mod sequences;
pub mod sessions;
pub mod timeseries;

use breakdowns::Dimension;
use chrono::{Days, NaiveDate, NaiveDateTime};

pub mod scoped;

/// The view over both storage tiers. See `storage::schema::setup_query_view`.
pub const EVENTS_ALL: &str = "events_all";

/// A date (`YYYY-MM-DD`) or timestamp (`YYYY-MM-DD HH:MM:SS`) as a timestamp.
pub fn parse_bound(raw: &str) -> Option<NaiveDateTime> {
    NaiveDate::parse_from_str(raw, "%Y-%m-%d")
        .ok()
        .and_then(|d| d.and_hms_opt(0, 0, 0))
        .or_else(|| NaiveDateTime::parse_from_str(raw, "%Y-%m-%d %H:%M:%S").ok())
}

#[cfg(any(test, feature = "testing"))]
pub mod test_support;

/// The value a filter matches to mean "this column is NULL".
///
/// Breakdowns render a NULL as `(unknown)`, so a dashboard that turns a
/// breakdown row into a filter sends back exactly what it displayed.
pub const UNKNOWN_VALUE: &str = "(unknown)";

/// Whether the `behavioral` extension's functions exist on this connection.
///
/// Asked of the function catalog, not inferred from an error message: DuckDB
/// rewords its errors between releases (1.5.5 began quoting identifiers in them),
/// and a string match that stops matching turns "extension missing" back into
/// "every failure". The extension arms the connection that ran `LOAD`, so this
/// must be asked of the connection that will run the query.
///
/// If the catalog itself cannot be read the answer is `true`, which makes the
/// caller surface the original error rather than hide it.
pub fn behavioral_loaded(conn: &duckdb::Connection) -> bool {
    conn.query_row(
        "SELECT COUNT(*) FROM duckdb_functions() WHERE function_name = 'sessionize'",
        [],
        |row| row.get::<_, i64>(0),
    )
    .map_or(true, |n| n > 0)
}

tokio::task_local! {
    /// Set to `true` around a request that must not see outside its segment.
    ///
    /// A filter normally *selects sessions*: a visit with one matching event is
    /// measured whole, so a segment `pages==/pricing` still reports where those
    /// visits went next. That is the right reading for the person who built the
    /// segment, and the wrong one for a share link, whose segment is a
    /// confidentiality boundary. The share middleware runs the request inside
    /// this scope and [`AppState::scope`](crate::ingest::handler::AppState::scope)
    /// reads it, so every report built for that request cuts events instead,
    /// without any handler having to know.
    pub static SEGMENT_CUTS_EVENTS: bool;
}

/// Whether the current request's segment cuts events (see [`SEGMENT_CUTS_EVENTS`]).
#[must_use]
pub fn segment_cuts_events() -> bool {
    SEGMENT_CUTS_EVENTS.try_with(|v| *v).unwrap_or(false)
}

/// One condition narrowing a report to a subset of events.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Filter {
    /// The dimension — and therefore the column — being matched.
    pub dimension: Dimension,
    /// `true` for `!=`, `false` for `==`.
    pub negated: bool,
    /// The value to match. [`UNKNOWN_VALUE`] means SQL `NULL`.
    pub value: String,
}

impl Filter {
    /// The SQL predicate for this filter, with the value left as a `?`.
    ///
    /// The column name comes from the [`Dimension`] enum and never from request
    /// input; the value is always bound.
    ///
    /// `NULL` needs its own spelling because SQL's three-valued logic drops
    /// rows a reader would expect to keep: `browser <> 'Chrome'` excludes every
    /// event with no browser at all, which is not what "not Chrome" means to
    /// someone reading a report.
    fn predicate(&self) -> String {
        let col = self.dimension.expression();
        match (self.value == UNKNOWN_VALUE, self.negated) {
            (true, false) => format!("{col} IS NULL"),
            (true, true) => format!("{col} IS NOT NULL"),
            (false, false) => format!("{col} = ?"),
            (false, true) => format!("({col} IS NULL OR {col} <> ?)"),
        }
    }

    /// The bound value, or `None` when the predicate needs no parameter.
    fn param(&self) -> Option<&str> {
        (self.value != UNKNOWN_VALUE).then_some(self.value.as_str())
    }

    /// Whether this is about where a visit came from. See [`QueryScope::events`].
    const fn by_source(&self) -> bool {
        self.dimension.is_acquisition()
    }

    /// Whether this dimension can be filtered on at all.
    ///
    /// Entry and exit pages are session-derived: they are computed by
    /// `MIN_BY`/`MAX_BY` over a sessionised window rather than read from a
    /// column, so there is no row-level predicate that expresses them. Allowing
    /// the slug and quietly filtering on `pathname` instead would answer a
    /// different question than the one asked.
    pub const fn is_filterable(dimension: Dimension) -> bool {
        !matches!(dimension, Dimension::EntryPage | Dimension::ExitPage)
    }
}

/// How many days before a range a visit in it can have begun.
pub const VISIT_REACH_DAYS: u32 = 1;

/// `value` as a SQL expression that contains only hex digits of it, for the one
/// place a filter value cannot be a bound parameter.
fn text_literal(value: &str) -> String {
    format!("decode(unhex('{}'))", hex::encode(value))
}

/// Parameters shared by every analytics query.
///
/// Passing one struct instead of four positional `&str`s removes a whole class
/// of call-site mistakes (swapping `start` and `end`, or `site_id` and a date)
/// that the compiler could not otherwise catch.
#[derive(Debug, Clone)]
pub struct QueryScope {
    /// Site the query is restricted to.
    pub site_id: String,
    /// Inclusive lower bound, `YYYY-MM-DD` or `YYYY-MM-DD HH:MM:SS`.
    pub start: String,
    /// Exclusive upper bound, same format as `start`.
    pub end: String,
    /// Session inactivity window as a DuckDB interval literal, e.g. `30 minutes`.
    pub session_window: String,
    /// Conditions narrowing the report; empty means the whole site.
    pub filters: Vec<Filter>,
    /// The relation every query reads events from: the `events_all` view, or a
    /// parenthesised subquery over just the files this scope can touch.
    /// See [`scoped::ColdReads`].
    source: String,
    /// Give every event of a visit the visit's source. See [`QueryScope::attributed`].
    attributed: bool,
    /// Timestamps are rounded to the hour, so visits cannot be told apart.
    rounded: bool,
    /// How many days before `start` this scope's events may come from.
    reach_days: u32,
    /// Whether the filters remove events before sessions are formed, rather than
    /// choosing which whole sessions to keep. See [`SEGMENT_CUTS_EVENTS`].
    cut_events: bool,
}

impl QueryScope {
    pub fn new(
        site_id: impl Into<String>,
        start: impl Into<String>,
        end: impl Into<String>,
        session_window: impl Into<String>,
    ) -> Self {
        Self {
            site_id: site_id.into(),
            start: start.into(),
            end: end.into(),
            session_window: session_window.into(),
            filters: Vec::new(),
            source: EVENTS_ALL.to_string(),
            attributed: false,
            rounded: false,
            reach_days: VISIT_REACH_DAYS,
            cut_events: false,
        }
    }

    /// The relation to put after `FROM`.
    ///
    /// When a report needs to know where visits came from, every event carries
    /// the source and tags of its visit's first event that has any, all taken
    /// from that one event, plus the `channel` they add up to.
    ///
    /// Interpolated into SQL: the source is this crate's own text (see
    /// [`QueryScope::with_source`]), the site ID and dates are quoted, and filter
    /// values are hex (see [`text_literal`]).
    pub fn events(&self) -> std::borrow::Cow<'_, str> {
        if !(self.attributed || self.filters.iter().any(Filter::by_source)) {
            return self.source.as_str().into();
        }
        if self.hides_visit_source() {
            let channel = breakdowns::channel_sql();
            return format!("(SELECT *, {channel} AS channel FROM {})", self.source).into();
        }
        let rows = self.visit_rows();
        let columns = Dimension::ACQUISITION_COLUMNS;
        let (from, visit, ties) = if self.rounded {
            // Events of one hour have the same timestamp, so something else has to
            // decide between them, or the answer could change from run to run.
            let ties = format!(", {}", columns.join(", "));
            (rows, "visitor_id", ties)
        } else {
            let numbered = sessions::numbered(&rows, sessions::window(self));
            (numbered, "visitor_id, session_id", String::new())
        };
        let replaced = columns
            .iter()
            .chain(&["channel"])
            .map(|c| format!("FIRST_VALUE({c}) OVER visit AS {c}"))
            .collect::<Vec<_>>()
            .join(", ");
        format!(
            "(SELECT * REPLACE ({replaced}) FROM {from}
              WINDOW visit AS (PARTITION BY {visit} ORDER BY sourced DESC, timestamp{ties}))"
        )
        .into()
    }

    /// Whether the filters are a boundary that a visit's source may lie outside of.
    ///
    /// A filter that cuts events must not let anything show that was recorded on a
    /// page outside it, and that can be where the visit's source was.
    fn hides_visit_source(&self) -> bool {
        self.cut_events && !self.filters.iter().all(Filter::by_source)
    }

    /// The events that decide where the visits in range came from, as recorded,
    /// with their `channel` and whether they are `sourced`: say anything about it.
    ///
    /// Both are worked out here, before any sorting, so that a sort carries only
    /// the columns a report asks for.
    fn visit_rows(&self) -> String {
        let rows = format!(
            "(SELECT *, {} AS channel, COALESCE({}) IS NOT NULL AS sourced
              FROM {} WHERE site_id = '{}'{})",
            breakdowns::channel_sql(),
            Dimension::ACQUISITION_COLUMNS.join(", "),
            self.source,
            self.site_id.replace('\'', "''"),
            self.reach_clause(),
        );
        // A visit can only match `source == x` if one of its own events does, so
        // the other visitors need not be sorted at all.
        let candidates: Vec<String> = self
            .filters
            .iter()
            .filter(|f| f.by_source() && !f.negated && f.value != UNKNOWN_VALUE)
            .map(|f| {
                let column = f.dimension.expression();
                let value = text_literal(&f.value);
                format!("visitor_id IN (SELECT visitor_id FROM {rows} WHERE {column} = {value})")
            })
            .collect();
        if candidates.is_empty() {
            rows
        } else {
            format!("(SELECT * FROM {rows} WHERE {})", candidates.join(" AND "))
        }
    }

    /// Bounds on `timestamp` that hold every event a visit in range can need.
    ///
    /// A visit can begin before the range does, and so can its source. How far back
    /// to look is fixed, because the hot table holds whatever has not been flushed
    /// yet: without a bound, a report would change when it is.
    fn reach_clause(&self) -> String {
        let bounds = parse_bound(&self.start)
            .and_then(|start| start.checked_sub_days(Days::new(u64::from(self.reach_days))))
            .zip(parse_bound(&self.end));
        bounds.map_or_else(String::new, |(from, to)| {
            format!(" AND timestamp >= TIMESTAMP '{from}' AND timestamp < TIMESTAMP '{to}'")
        })
    }

    /// The same scope with every event carrying its visit's source and campaign.
    ///
    /// The tracker knows where a visitor came from only on the page they land on,
    /// so later events of the visit have no source of their own. Counted event by
    /// event, most of every visit would show as unknown. Filtering on a source
    /// implies this too. See [`QueryScope::events`].
    #[must_use]
    pub const fn attributed(mut self) -> Self {
        self.attributed = true;
        self
    }

    /// The same scope over timestamps rounded to the hour, where a visitor's whole
    /// range is the nearest thing to a visit.
    #[must_use]
    pub const fn with_rounded_timestamps(mut self, rounded: bool) -> Self {
        self.rounded = rounded;
        self
    }

    /// The same scope for a query that reads `days` before its start.
    #[must_use]
    pub const fn with_reach(mut self, days: u32) -> Self {
        self.reach_days = if days > VISIT_REACH_DAYS {
            days
        } else {
            VISIT_REACH_DAYS
        };
        self
    }

    /// The same scope reading events from `source` instead of `events_all`.
    #[must_use]
    pub fn with_source(mut self, source: String) -> Self {
        self.source = source;
        self
    }

    /// The days of the cold tier a query over this scope can read, inclusive,
    /// or `None` when the bounds cannot be parsed (the caller then reads
    /// everything, which is slower but never wrong).
    ///
    /// Every statement in this module restricts `timestamp` to `[start, end)`
    /// and `site_id` to the scope's site, and partitions are keyed by site and
    /// event date, so those are the only files that can hold a row it reads.
    /// A session, funnel or flow never reaches outside that window either: the
    /// SQL builds them from the rows its own range predicate returned, so there
    /// is nothing to widen for. `lookback_days` is the one exception, for a
    /// query whose SQL deliberately scans earlier than `start` (retention's
    /// first-seen lookback). The end day is included although `end` is
    /// exclusive: one extra directory listing, and no off-by-one at midnight.
    pub fn scan_days(&self, lookback_days: u32) -> Option<(NaiveDate, NaiveDate)> {
        let start = parse_bound(&self.start)?.date();
        let end = parse_bound(&self.end)?.date();
        let from = start.checked_sub_days(Days::new(u64::from(lookback_days)))?;
        Some((from, end))
    }

    /// The same scope with filters that cut events before sessionising.
    #[must_use]
    pub const fn with_cut_events(mut self, cut: bool) -> Self {
        self.cut_events = cut;
        self
    }

    /// Whether the filters cut events before sessionising.
    #[must_use]
    pub const fn cuts_events(&self) -> bool {
        self.cut_events
    }

    /// The same scope narrowed by `filters`.
    #[must_use]
    pub fn with_filters(mut self, filters: Vec<Filter>) -> Self {
        self.filters = filters;
        self
    }

    /// The bound parameters a scoped query binds, in order: site, start, end,
    /// then one per filter that needs a value.
    pub fn params(&self) -> Vec<&str> {
        let mut out = Vec::with_capacity(3 + self.filters.len());
        out.push(self.site_id.as_str());
        out.push(self.start.as_str());
        out.push(self.end.as_str());
        out.extend(self.filter_params());
        out
    }

    /// Just the filter values, for queries whose bind order differs.
    pub fn filter_params(&self) -> impl Iterator<Item = &str> {
        self.filters.iter().filter_map(Filter::param)
    }

    /// The `WHERE` fragment that scopes a query to this site, range and filters.
    ///
    /// Always paired with [`QueryScope::params`]; `site_id`, the dates and every
    /// filter value are bound parameters, never interpolated. Only column names
    /// are interpolated, and those come from the [`Dimension`] enum.
    pub fn where_clause(&self) -> String {
        format!("{}{}", Self::SCOPE_CLAUSE, self.filter_clause())
    }

    /// The `WHERE` fragment for the site and range alone, ignoring filters.
    ///
    /// Session metrics need this: a session is defined by *all* of a visitor's
    /// events, so it must be reconstructed before a filter picks which
    /// sessions to keep. Bind it with [`QueryScope::range_params`].
    pub const fn range_clause() -> &'static str {
        Self::SCOPE_CLAUSE
    }

    /// Site, start and end: the parameters of [`QueryScope::range_clause`].
    pub const fn range_params(&self) -> [&str; 3] {
        [
            self.site_id.as_str(),
            self.start.as_str(),
            self.end.as_str(),
        ]
    }

    /// A boolean expression that is true for an event matching *every* filter.
    ///
    /// `TRUE` when there are no filters. Bind its values with
    /// [`QueryScope::filter_params`]; it contains one `?` per value-bearing
    /// filter and nothing else request-derived.
    pub fn filter_expr(&self) -> String {
        if self.filters.is_empty() {
            return "TRUE".to_string();
        }
        let preds: Vec<String> = self.filters.iter().map(Filter::predicate).collect();
        format!("({})", preds.join(" AND "))
    }

    /// The site-and-range half of [`QueryScope::where_clause`].
    const SCOPE_CLAUSE: &'static str = "site_id = ? \
         AND timestamp >= CAST(? AS TIMESTAMP) \
         AND timestamp < CAST(? AS TIMESTAMP)";

    /// The filter half alone, for queries that spell their own scope clause.
    ///
    /// Returns an empty string when there are no filters, so it can be appended
    /// unconditionally.
    pub fn filter_clause(&self) -> String {
        let mut out = String::new();
        for filter in &self.filters {
            out.push_str(" AND ");
            out.push_str(&filter.predicate());
        }
        out
    }

    /// Validate a DuckDB interval literal such as `30 minutes`.
    ///
    /// Session windows come from operator configuration rather than request
    /// input, but they are interpolated into SQL, so they are checked anyway.
    pub fn session_window_is_safe(&self) -> bool {
        let mut parts = self.session_window.split_whitespace();
        let (Some(n), Some(unit), None) = (parts.next(), parts.next(), parts.next()) else {
            return false;
        };
        n.parse::<u32>().is_ok_and(|v| v > 0)
            && matches!(
                unit,
                "second" | "seconds" | "minute" | "minutes" | "hour" | "hours"
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn filter(slug: &str, negated: bool, value: &str) -> Filter {
        Filter {
            dimension: Dimension::from_slug(slug).unwrap(),
            negated,
            value: value.to_string(),
        }
    }

    #[test]
    fn test_no_query_module_swallows_row_errors() {
        // Regression: every row mapper ended in `.filter_map(Result::ok)`,
        // so a row that failed to decode vanished and the endpoint answered 200
        // with a plausible, shorter report. `export.rs` is checked by its own
        // owner; this guards the modules that feed the dashboard.
        let swallow = [
            "filter_map(Result::ok)",
            ".flatten()",
            "filter_map(|r| r.ok())",
        ];
        for (name, source) in [
            ("breakdowns", include_str!("breakdowns.rs")),
            ("events", include_str!("events.rs")),
            ("flow", include_str!("flow.rs")),
            ("funnel", include_str!("funnel.rs")),
            ("realtime", include_str!("realtime.rs")),
            ("retention", include_str!("retention.rs")),
            ("revenue", include_str!("revenue.rs")),
            ("sequences", include_str!("sequences.rs")),
            ("sessions", include_str!("sessions.rs")),
            ("metrics", include_str!("metrics.rs")),
            ("timeseries", include_str!("timeseries.rs")),
        ] {
            // Code only: the tests below legitimately mention the pattern.
            let code = source.split("#[cfg(test)]").next().unwrap_or(source);
            for pattern in swallow {
                assert!(
                    !code.contains(pattern),
                    "src/query/{name}.rs drops row errors with `{pattern}`; collect into a Result"
                );
            }
        }
    }

    #[test]
    fn test_unfiltered_scope_is_unchanged() {
        let scope = QueryScope::new("a.com", "2024-01-01", "2024-02-01", "30 minutes");
        assert_eq!(scope.filter_clause(), "");
        assert_eq!(scope.where_clause().matches('?').count(), 3);
        assert_eq!(scope.params().len(), 3);
    }

    #[test]
    fn test_filters_add_a_predicate_and_a_parameter_each() {
        let scope = QueryScope::new("a.com", "s", "e", "30 minutes")
            .with_filters(vec![filter("browsers", false, "Chrome")]);
        let clause = scope.where_clause();
        assert!(clause.ends_with(" AND browser = ?"), "{clause}");
        assert_eq!(clause.matches('?').count(), 4);
        assert_eq!(scope.params(), ["a.com", "s", "e", "Chrome"]);
    }

    #[test]
    fn test_negated_filter_keeps_rows_where_the_column_is_null() {
        // Plain `browser <> 'Chrome'` drops every event with no browser at all,
        // which is not what "not Chrome" means to someone reading a report.
        let scope = QueryScope::new("a.com", "s", "e", "30 minutes")
            .with_filters(vec![filter("browsers", true, "Chrome")]);
        let clause = scope.where_clause();
        assert!(
            clause.contains("(browser IS NULL OR browser <> ?)"),
            "{clause}"
        );
        assert_eq!(scope.params(), ["a.com", "s", "e", "Chrome"]);
    }

    #[test]
    fn test_unknown_value_becomes_a_null_check_and_binds_nothing() {
        let scope = QueryScope::new("a.com", "s", "e", "30 minutes").with_filters(vec![filter(
            "countries",
            false,
            UNKNOWN_VALUE,
        )]);
        assert!(scope.where_clause().ends_with(" AND country_code IS NULL"));
        assert_eq!(
            scope.params().len(),
            3,
            "an IS NULL predicate must not consume a parameter"
        );

        let negated = QueryScope::new("a.com", "s", "e", "30 minutes").with_filters(vec![filter(
            "countries",
            true,
            UNKNOWN_VALUE,
        )]);
        assert!(
            negated
                .where_clause()
                .ends_with(" AND country_code IS NOT NULL")
        );
        assert_eq!(negated.params().len(), 3);
    }

    #[test]
    fn test_filter_values_are_never_interpolated() {
        // The whole point of binding: a value that looks like SQL stays a value.
        let nasty = "'; DROP TABLE events; --";
        let scope = QueryScope::new("a.com", "s", "e", "30 minutes")
            .with_filters(vec![filter("pages", false, nasty)]);
        let clause = scope.where_clause();
        assert!(!clause.contains("DROP TABLE"), "{clause}");
        assert!(!clause.contains('\''), "{clause}");
        assert_eq!(scope.params()[3], nasty);
    }

    #[test]
    fn test_predicate_count_matches_parameter_count() {
        let scope = QueryScope::new("a.com", "s", "e", "30 minutes").with_filters(vec![
            filter("browsers", false, "Chrome"),
            filter("countries", true, "US"),
            filter("os", false, UNKNOWN_VALUE),
            filter("utm-sources", false, "newsletter"),
        ]);
        assert_eq!(
            scope.where_clause().matches('?').count(),
            scope.params().len(),
            "every ? must have exactly one bound value"
        );
    }

    #[test]
    fn test_entry_and_exit_pages_are_not_filterable() {
        // They are computed over a sessionised window, so there is no row-level
        // predicate for them; filtering on `pathname` instead would answer a
        // different question.
        assert!(!Filter::is_filterable(Dimension::EntryPage));
        assert!(!Filter::is_filterable(Dimension::ExitPage));
        for slug in Dimension::SLUGS {
            let dim = Dimension::from_slug(slug).unwrap();
            if !matches!(dim, Dimension::EntryPage | Dimension::ExitPage) {
                assert!(Filter::is_filterable(dim), "{slug} should be filterable");
            }
        }
    }

    #[test]
    fn test_filter_clause_can_be_appended_unconditionally() {
        // Queries that spell their own scope clause append this verbatim.
        let scope = QueryScope::new("a.com", "s", "e", "30 minutes");
        assert!(scope.filter_clause().is_empty());
        let filtered = scope.with_filters(vec![filter("devices", false, "mobile")]);
        assert!(filtered.filter_clause().starts_with(" AND "));
    }

    #[test]
    fn test_params_order() {
        let scope = QueryScope::new("a.com", "2024-01-01", "2024-02-01", "30 minutes");
        assert_eq!(scope.params(), ["a.com", "2024-01-01", "2024-02-01"]);
    }

    #[test]
    fn test_where_clause_uses_only_bound_parameters() {
        let clause = QueryScope::new("a.com", "s", "e", "30 minutes").where_clause();
        assert_eq!(clause.matches('?').count(), 3);
        assert!(!clause.contains('\''));
    }

    #[test]
    fn test_session_window_validation() {
        let ok = |w: &str| QueryScope::new("a", "b", "c", w).session_window_is_safe();
        assert!(ok("30 minutes"));
        assert!(ok("1 hour"));
        assert!(ok("90 seconds"));
        assert!(!ok("0 minutes"));
        assert!(!ok("30 fortnights"));
        assert!(!ok("30"));
        assert!(!ok("30 minutes; DROP TABLE events"));
        assert!(!ok(""));
    }
}
