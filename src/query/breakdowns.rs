use super::{QueryScope, sessions};
use crate::ingest::referrer::{Kind, source_spellings};
use duckdb::Connection;
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

/// A breakdown row: dimension value plus counts.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BreakdownRow {
    pub value: String,
    pub visitors: u64,
    pub pageviews: u64,
    /// All events, not just pageviews. Distinguishes a page with heavy custom
    /// event traffic from one that is merely viewed.
    pub events: u64,
    /// Sessions that began (entry pages) or ended (exit pages) on this page.
    ///
    /// Only the session-derived dimensions report it. For them `pageviews` and
    /// `events` are totals over those sessions.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sessions: Option<u64>,
    /// The same value's counts in the window this report is compared against,
    /// when a comparison was asked for. Zeros mean it did not occur then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comparison: Option<BreakdownCounts>,
}

/// The counts of one breakdown row, without its value.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BreakdownCounts {
    pub visitors: u64,
    pub pageviews: u64,
    pub events: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sessions: Option<u64>,
}

/// Attach to each of `rows` the counts of the same value among `earlier`.
///
/// `earlier` comes from [`query_breakdown_values`] over the comparison window
/// for exactly these rows' values, so a value missing from it occurred zero
/// times there, and a zero is the truth rather than a truncated list.
pub fn with_comparison(
    mut rows: Vec<BreakdownRow>,
    earlier: Vec<BreakdownRow>,
) -> Vec<BreakdownRow> {
    let mut by_value: std::collections::HashMap<String, BreakdownCounts> = earlier
        .into_iter()
        .map(|r| {
            (
                r.value,
                BreakdownCounts {
                    visitors: r.visitors,
                    pageviews: r.pageviews,
                    events: r.events,
                    sessions: r.sessions,
                },
            )
        })
        .collect();
    for row in &mut rows {
        row.comparison = Some(
            by_value
                .remove(&row.value)
                .unwrap_or_else(|| BreakdownCounts {
                    visitors: 0,
                    pageviews: 0,
                    events: 0,
                    sessions: row.sessions.map(|_| 0),
                }),
        );
    }
    rows
}

/// Dimensions a breakdown can group by.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dimension {
    Page,
    EntryPage,
    ExitPage,
    Referrer,
    ReferrerSource,
    /// How the visit arrived: search, social, email, direct and so on.
    Channel,
    CountryCode,
    Region,
    City,
    Browser,
    BrowserVersion,
    Os,
    OsVersion,
    DeviceType,
    ScreenSize,
    UtmSource,
    UtmMedium,
    UtmCampaign,
    UtmContent,
    UtmTerm,
    EventName,
}

impl Dimension {
    /// The event columns that say where a visit came from.
    pub const ACQUISITION_COLUMNS: [&'static str; 7] = [
        "referrer",
        "referrer_source",
        "utm_source",
        "utm_medium",
        "utm_campaign",
        "utm_content",
        "utm_term",
    ];

    /// Whether this describes where a visit came from, and so belongs to the visit
    /// as a whole. See [`QueryScope::attributed`].
    pub const fn is_acquisition(self) -> bool {
        matches!(
            self,
            Self::Referrer
                | Self::ReferrerSource
                | Self::Channel
                | Self::UtmSource
                | Self::UtmMedium
                | Self::UtmCampaign
                | Self::UtmContent
                | Self::UtmTerm
        )
    }

    /// The SQL expression this dimension groups by, usually a column.
    ///
    /// Interpolated into SQL, which is safe because it comes from this fixed enum
    /// and never from request input.
    pub const fn expression(self) -> &'static str {
        match self {
            Self::Page | Self::EntryPage | Self::ExitPage => "pathname",
            Self::Referrer => "referrer",
            Self::ReferrerSource => "referrer_source",
            // Only there when the scope is attributed. See [`QueryScope::events`].
            Self::Channel => "channel",
            Self::CountryCode => "country_code",
            Self::Region => "region",
            Self::City => "city",
            Self::Browser => "browser",
            Self::BrowserVersion => "browser_version",
            Self::Os => "os",
            Self::OsVersion => "os_version",
            Self::DeviceType => "device_type",
            Self::ScreenSize => "screen_size",
            Self::UtmSource => "utm_source",
            Self::UtmMedium => "utm_medium",
            Self::UtmCampaign => "utm_campaign",
            Self::UtmContent => "utm_content",
            Self::UtmTerm => "utm_term",
            Self::EventName => "event_name",
        }
    }

    /// Whether this dimension is a property of a session rather than of an event.
    pub const fn is_session_level(self) -> bool {
        matches!(self, Self::EntryPage | Self::ExitPage)
    }

    /// Parse the dimension name used in the URL path.
    pub fn from_slug(slug: &str) -> Option<Self> {
        Some(match slug {
            "pages" => Self::Page,
            "entry-pages" => Self::EntryPage,
            "exit-pages" => Self::ExitPage,
            "referrers" => Self::Referrer,
            "sources" => Self::ReferrerSource,
            "channels" => Self::Channel,
            "countries" => Self::CountryCode,
            "regions" => Self::Region,
            "cities" => Self::City,
            "browsers" => Self::Browser,
            "browser-versions" => Self::BrowserVersion,
            "os" => Self::Os,
            "os-versions" => Self::OsVersion,
            "devices" => Self::DeviceType,
            "screen-sizes" => Self::ScreenSize,
            "utm-sources" => Self::UtmSource,
            "utm-mediums" => Self::UtmMedium,
            "utm-campaigns" => Self::UtmCampaign,
            "utm-contents" => Self::UtmContent,
            "utm-terms" => Self::UtmTerm,
            "events" => Self::EventName,
            _ => return None,
        })
    }

    /// The URL slug for this dimension — the inverse of [`Dimension::from_slug`].
    pub const fn slug(self) -> &'static str {
        match self {
            Self::Page => "pages",
            Self::EntryPage => "entry-pages",
            Self::ExitPage => "exit-pages",
            Self::Referrer => "referrers",
            Self::ReferrerSource => "sources",
            Self::Channel => "channels",
            Self::CountryCode => "countries",
            Self::Region => "regions",
            Self::City => "cities",
            Self::Browser => "browsers",
            Self::BrowserVersion => "browser-versions",
            Self::Os => "os",
            Self::OsVersion => "os-versions",
            Self::DeviceType => "devices",
            Self::ScreenSize => "screen-sizes",
            Self::UtmSource => "utm-sources",
            Self::UtmMedium => "utm-mediums",
            Self::UtmCampaign => "utm-campaigns",
            Self::UtmContent => "utm-contents",
            Self::UtmTerm => "utm-terms",
            Self::EventName => "events",
        }
    }

    /// Every dimension slug, for API discovery and documentation.
    pub const SLUGS: &'static [&'static str] = &[
        "pages",
        "entry-pages",
        "exit-pages",
        "referrers",
        "sources",
        "channels",
        "countries",
        "regions",
        "cities",
        "browsers",
        "browser-versions",
        "os",
        "os-versions",
        "devices",
        "screen-sizes",
        "utm-sources",
        "utm-mediums",
        "utm-campaigns",
        "utm-contents",
        "utm-terms",
        "events",
    ];
}

/// The expression behind the `channel` column of [`QueryScope::events`].
pub(super) fn channel_sql() -> &'static str {
    &CHANNEL_SQL
}

/// The channel of a visit, from its source and campaign tags.
///
/// Tags win over the referrer, because the site's owner wrote them. "Campaigns"
/// is a tagged visit whose tags match nothing more specific.
static CHANNEL_SQL: LazyLock<String> = LazyLock::new(|| {
    let named = |kind: Kind| {
        let mut names: Vec<String> = source_spellings()
            .filter(|(_, k)| *k == kind)
            .map(|(name, _)| format!("'{name}'"))
            .collect();
        names.sort_unstable();
        names.dedup();
        names.join(", ")
    };
    // `utm_source=google`, `utm_source=google.com` and a Google referrer are the
    // same source.
    let source = "lower(COALESCE(utm_source, referrer_source))";
    let medium = "lower(COALESCE(utm_medium, ''))";
    format!(
        "CASE
            WHEN regexp_matches({medium}, '^(cpc|ppc|cpm|cpv|paid.*|display|banner|retargeting)$')
                THEN CASE WHEN {source} IN ({search}) THEN 'Paid Search'
                          WHEN {source} IN ({social}) THEN 'Paid Social'
                          ELSE 'Paid Other' END
            WHEN {medium} IN ('email', 'e-mail', 'newsletter') OR {source} IN ({email})
                THEN 'Email'
            WHEN {medium} = 'affiliate' THEN 'Affiliates'
            WHEN {source} IN ({ai}) THEN 'AI Assistants'
            WHEN {source} IN ({search}) THEN 'Organic Search'
            WHEN {source} IN ({social}) OR {medium} = 'social' THEN 'Organic Social'
            WHEN COALESCE(utm_source, utm_medium, utm_campaign) IS NOT NULL THEN 'Campaigns'
            WHEN referrer_source IS NOT NULL THEN 'Referral'
            ELSE 'Direct'
         END",
        search = named(Kind::Search),
        social = named(Kind::Social),
        email = named(Kind::Email),
        ai = named(Kind::Ai),
    )
});

/// Query a breakdown of events by a dimension.
///
/// Entry and exit pages are session-level: each row counts the sessions that
/// began (or ended) on that page, with `pageviews` and `events` totalled over
/// those sessions and `sessions` giving the entrance or exit count. Sessions are
/// the ones [`crate::query::sessions`] defines, so the totals agree with
/// `/stats/sessions`. Every other dimension counts events.
///
/// # Errors
///
/// Returns an error if the query fails or a row cannot be decoded.
pub fn query_breakdown(
    conn: &Connection,
    scope: &QueryScope,
    dimension: Dimension,
    limit: usize,
) -> Result<Vec<BreakdownRow>, duckdb::Error> {
    run_breakdown(conn, scope, dimension, limit, &[])
}

/// The rows of a breakdown for just these `values`, however they rank.
///
/// For the window a report is compared against: the values are those of the
/// current report's rows, and a value that is absent from the result did not
/// occur. `(unknown)` names the rows without a value, as in the report.
///
/// # Errors
///
/// Returns an error if the query fails.
pub fn query_breakdown_values(
    conn: &Connection,
    scope: &QueryScope,
    dimension: Dimension,
    values: &[String],
) -> Result<Vec<BreakdownRow>, duckdb::Error> {
    if values.is_empty() {
        return Ok(Vec::new());
    }
    run_breakdown(conn, scope, dimension, values.len(), values)
}

fn run_breakdown(
    conn: &Connection,
    scope: &QueryScope,
    dimension: Dimension,
    limit: usize,
    values: &[String],
) -> Result<Vec<BreakdownRow>, duckdb::Error> {
    let visit_scope;
    let scope = if dimension.is_acquisition() {
        visit_scope = scope.clone().attributed();
        &visit_scope
    } else {
        scope
    };
    // Where visits came from, counted per visit: much less to sort than giving
    // every event its visit's source first.
    let per_visit = dimension.is_acquisition() && !scope.rounded && !scope.hides_visit_source();
    let only = values_clause(values.len());
    let sql = if per_visit {
        visit_breakdown_sql(dimension, scope, limit, &only)
    } else {
        breakdown_sql(dimension, scope, limit, &only)
    };
    let mut stmt = conn.prepare(&sql)?;
    let session_level = dimension.is_session_level();
    let mut params = if per_visit || session_level {
        sessions::per_session_params(scope)
    } else {
        scope.params()
    };
    params.extend(values.iter().map(String::as_str));

    stmt.query_map(duckdb::params_from_iter(params), |row| {
        Ok(BreakdownRow {
            value: row.get(0)?,
            visitors: row.get(1)?,
            pageviews: row.get(2)?,
            events: row.get(3)?,
            sessions: if session_level {
                Some(row.get(4)?)
            } else {
                None
            },
            comparison: None,
        })
    })?
    .collect()
}

/// ` AND <value> IN (?, ...)` with one placeholder per value, to go after the
/// other conditions; empty for no restriction. The caller binds the values
/// after every other parameter, and puts the column in place of `{}`.
fn values_clause(count: usize) -> String {
    if count == 0 {
        return String::new();
    }
    format!(" AND {{}} IN ({})", vec!["?"; count].join(", "))
}

/// SQL for a breakdown by where visits came from.
fn visit_breakdown_sql(
    dimension: Dimension,
    scope: &QueryScope,
    limit: usize,
    only: &str,
) -> String {
    format!(
        "{cte}
         SELECT source_value,
                COUNT(DISTINCT visitor_id) AS visitors,
                SUM(matching_pageviews)::UBIGINT,
                SUM(matching_events)::UBIGINT
         FROM per_visit
         WHERE matching_events >= 1{only}
         GROUP BY source_value
         ORDER BY visitors DESC, source_value
         LIMIT {limit}",
        cte = sessions::visits_cte(scope, Some(dimension)),
        only = only.replace("{}", "source_value"),
    )
}

/// SQL for a breakdown. Split out so it can be unit-tested.
///
/// `limit` is interpolated rather than bound. It is a `usize` already capped by
/// the API layer, so it cannot carry SQL, and binding it would put an integer
/// parameter after a variable number of filter values — an ordering that is
/// easy to get wrong and hard to notice.
fn breakdown_sql(dimension: Dimension, scope: &QueryScope, limit: usize, only: &str) -> String {
    let col = dimension.expression();

    match dimension {
        Dimension::EntryPage | Dimension::ExitPage => {
            let page = if dimension == Dimension::EntryPage {
                "entry_page"
            } else {
                "exit_page"
            };
            let only = only.replace("{}", page);
            // `only` starts with ` AND`; without a WHERE of its own the first
            // condition is spelled out.
            let only = only
                .strip_prefix(" AND")
                .map(|rest| format!(" WHERE{rest}"));
            format!(
                "{cte}
                 SELECT {page},
                        COUNT(DISTINCT visitor_id),
                        SUM(page_count)::UBIGINT,
                        SUM(event_count)::UBIGINT,
                        COUNT(*)
                 FROM per_session{only}
                 GROUP BY {page}
                 ORDER BY COUNT(DISTINCT visitor_id) DESC, {page}
                 LIMIT {limit}",
                cte = sessions::per_session_cte(scope),
                only = only.unwrap_or_default(),
            )
        }
        _ => {
            let where_clause = scope.where_clause();
            let events = scope.events();
            let value = format!("COALESCE({col}, '(unknown)')");
            format!(
                "SELECT {value} AS dim_value,
                        COUNT(DISTINCT visitor_id) AS visitors,
                        COUNT(*) FILTER (WHERE event_name = 'pageview') AS pageviews,
                        COUNT(*) AS events
                 FROM {events}
                 WHERE {where_clause}{only}
                 GROUP BY dim_value
                 ORDER BY visitors DESC, dim_value
                 LIMIT {limit}",
                only = only.replace("{}", &value),
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::test_support::{TestDb, filtered_scope, insert_pageview, scope};

    #[test]
    fn test_breakdown_by_page() {
        let db = TestDb::new();
        insert_pageview(&db.conn, "v1", "2024-01-15 10:00:00", "/");
        insert_pageview(&db.conn, "v1", "2024-01-15 10:01:00", "/about");
        insert_pageview(&db.conn, "v2", "2024-01-15 10:02:00", "/");

        let rows = query_breakdown(
            &db.conn,
            &scope("2024-01-01", "2024-02-01"),
            Dimension::Page,
            10,
        )
        .unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].value, "/");
        assert_eq!(rows[0].visitors, 2);
        assert_eq!(rows[0].pageviews, 2);
        assert_eq!(rows[0].events, 2);
    }

    #[test]
    fn test_breakdown_values_answer_for_exactly_those_values() {
        // The comparison window is asked about the current rows' values, so a
        // value that ranked low or not at all is still answered, and `(unknown)`
        // names the rows without one.
        let db = TestDb::new();
        for (visitor, browser) in [
            ("v1", Some("Chrome")),
            ("v2", Some("Chrome")),
            ("v3", Some("Firefox")),
            ("v4", None),
        ] {
            db.insert_dimensional(
                visitor,
                "2024-01-15 10:00:00",
                "/",
                browser,
                None,
                None,
                None,
            );
        }
        let range = scope("2024-01-01", "2024-02-01");
        let asked = [
            "Firefox".to_string(),
            "(unknown)".to_string(),
            "Safari".to_string(),
        ];
        let rows = query_breakdown_values(&db.conn, &range, Dimension::Browser, &asked).unwrap();
        let mut got: Vec<(&str, u64)> = rows
            .iter()
            .map(|r| (r.value.as_str(), r.visitors))
            .collect();
        got.sort_unstable();
        assert_eq!(
            got,
            vec![("(unknown)", 1), ("Firefox", 1)],
            "Chrome was not asked, Safari never occurred"
        );
        assert!(
            query_breakdown_values(&db.conn, &range, Dimension::Browser, &[])
                .unwrap()
                .is_empty()
        );

        let current = query_breakdown(&db.conn, &range, Dimension::Browser, 10).unwrap();
        let merged = with_comparison(current, rows);
        let chrome = merged.iter().find(|r| r.value == "Chrome").unwrap();
        assert_eq!(
            chrome.comparison.as_ref().map(|c| c.visitors),
            Some(0),
            "absent from the earlier window means zero"
        );
        let firefox = merged.iter().find(|r| r.value == "Firefox").unwrap();
        assert_eq!(firefox.comparison.as_ref().map(|c| c.visitors), Some(1));
    }

    #[test]
    fn test_breakdown_values_restrict_every_query_shape() {
        // Plain, per-visit (acquisition) and per-session (entry page) breakdowns
        // build their SQL differently; each must bind one value per placeholder.
        let db = TestDb::new();
        db.insert_dimensional(
            "v1",
            "2024-01-15 10:00:00",
            "/",
            Some("Chrome"),
            None,
            Some("newsletter"),
            None,
        );
        db.insert_dimensional(
            "v2",
            "2024-01-15 10:00:00",
            "/pricing",
            Some("Chrome"),
            None,
            None,
            None,
        );
        let range = scope("2024-01-01", "2024-02-01");
        for (dimension, wanted, absent) in [
            (Dimension::UtmSource, "newsletter", "twitter"),
            (Dimension::EntryPage, "/pricing", "/nowhere"),
            (Dimension::Page, "/", "/nowhere"),
        ] {
            let rows = query_breakdown_values(
                &db.conn,
                &range,
                dimension,
                &[wanted.to_string(), absent.to_string()],
            )
            .unwrap();
            assert_eq!(rows.len(), 1, "{dimension:?}: {rows:?}");
            assert_eq!(rows[0].value, wanted, "{dimension:?}");
            assert_eq!(rows[0].visitors, 1, "{dimension:?}");
        }
    }

    #[test]
    fn test_breakdown_by_browser() {
        let db = TestDb::new();
        db.insert_dimensional(
            "v1",
            "2024-01-15 10:00:00",
            "/",
            Some("Chrome"),
            None,
            None,
            None,
        );
        db.insert_dimensional(
            "v2",
            "2024-01-15 10:00:00",
            "/",
            Some("Firefox"),
            None,
            None,
            None,
        );
        db.insert_dimensional(
            "v3",
            "2024-01-15 10:00:00",
            "/",
            Some("Chrome"),
            None,
            None,
            None,
        );

        let rows = query_breakdown(
            &db.conn,
            &scope("2024-01-01", "2024-02-01"),
            Dimension::Browser,
            10,
        )
        .unwrap();
        assert_eq!(rows[0].value, "Chrome");
        assert_eq!(rows[0].visitors, 2);
    }

    #[test]
    fn test_breakdown_by_utm_source() {
        // utm_* columns were populated on every event but had no query path.
        let db = TestDb::new();
        db.insert_dimensional(
            "v1",
            "2024-01-15 10:00:00",
            "/",
            None,
            None,
            Some("newsletter"),
            None,
        );
        db.insert_dimensional(
            "v2",
            "2024-01-15 10:00:00",
            "/",
            None,
            None,
            Some("newsletter"),
            None,
        );
        db.insert_dimensional(
            "v3",
            "2024-01-15 10:00:00",
            "/",
            None,
            None,
            Some("twitter"),
            None,
        );

        let rows = query_breakdown(
            &db.conn,
            &scope("2024-01-01", "2024-02-01"),
            Dimension::UtmSource,
            10,
        )
        .unwrap();
        assert_eq!(rows[0].value, "newsletter");
        assert_eq!(rows[0].visitors, 2);
        assert_eq!(rows[1].value, "twitter");
    }

    #[test]
    fn test_breakdown_by_city() {
        let db = TestDb::new();
        db.insert_dimensional(
            "v1",
            "2024-01-15 10:00:00",
            "/",
            None,
            Some("US"),
            None,
            Some("Denver"),
        );
        let rows = query_breakdown(
            &db.conn,
            &scope("2024-01-01", "2024-02-01"),
            Dimension::City,
            10,
        )
        .unwrap();
        assert_eq!(rows[0].value, "Denver");
    }

    #[test]
    fn test_breakdown_by_event_name() {
        let db = TestDb::new();
        insert_pageview(&db.conn, "v1", "2024-01-15 10:00:00", "/");
        db.insert_event("v1", "2024-01-15 10:01:00", "signup", "/");
        db.insert_event("v2", "2024-01-15 10:02:00", "signup", "/");

        let rows = query_breakdown(
            &db.conn,
            &scope("2024-01-01", "2024-02-01"),
            Dimension::EventName,
            10,
        )
        .unwrap();
        let signup = rows.iter().find(|r| r.value == "signup").unwrap();
        assert_eq!(signup.visitors, 2);
        assert_eq!(signup.events, 2);
        assert_eq!(signup.pageviews, 0);
    }

    #[test]
    fn test_breakdown_limit() {
        let db = TestDb::new();
        for (i, v) in ["v1", "v2", "v3"].iter().enumerate() {
            insert_pageview(&db.conn, v, "2024-01-15 10:00:00", &format!("/p{i}"));
        }
        let rows = query_breakdown(
            &db.conn,
            &scope("2024-01-01", "2024-02-01"),
            Dimension::Page,
            2,
        )
        .unwrap();
        assert_eq!(rows.len(), 2);
    }

    #[test]
    fn test_breakdown_empty() {
        let db = TestDb::new();
        let rows = query_breakdown(
            &db.conn,
            &scope("2024-01-01", "2024-02-01"),
            Dimension::Page,
            10,
        )
        .unwrap();
        assert!(rows.is_empty());
    }

    #[test]
    fn test_breakdown_null_values_become_unknown() {
        let db = TestDb::new();
        insert_pageview(&db.conn, "v1", "2024-01-15 10:00:00", "/");
        let rows = query_breakdown(
            &db.conn,
            &scope("2024-01-01", "2024-02-01"),
            Dimension::Browser,
            10,
        )
        .unwrap();
        assert_eq!(rows[0].value, "(unknown)");
    }

    #[test]
    fn test_ordering_is_deterministic_on_ties() {
        // Equal visitor counts previously came back in arbitrary order, which
        // made the dashboard's top-N list flicker between refreshes.
        let db = TestDb::new();
        insert_pageview(&db.conn, "v1", "2024-01-15 10:00:00", "/b");
        insert_pageview(&db.conn, "v2", "2024-01-15 10:00:00", "/a");

        let first = query_breakdown(
            &db.conn,
            &scope("2024-01-01", "2024-02-01"),
            Dimension::Page,
            10,
        )
        .unwrap();
        assert_eq!(first[0].value, "/a", "ties break alphabetically");
        assert_eq!(first[1].value, "/b");
    }

    #[test]
    fn test_entry_and_exit_pages() {
        let db = TestDb::new();
        if !db.require_behavioral("entry/exit page breakdown") {
            return;
        }
        insert_pageview(&db.conn, "v1", "2024-01-15 10:00:00", "/landing");
        insert_pageview(&db.conn, "v1", "2024-01-15 10:05:00", "/middle");
        insert_pageview(&db.conn, "v1", "2024-01-15 10:10:00", "/checkout");

        let entry = query_breakdown(
            &db.conn,
            &scope("2024-01-01", "2024-02-01"),
            Dimension::EntryPage,
            10,
        )
        .unwrap();
        assert_eq!(entry[0].value, "/landing");

        let exit = query_breakdown(
            &db.conn,
            &scope("2024-01-01", "2024-02-01"),
            Dimension::ExitPage,
            10,
        )
        .unwrap();
        assert_eq!(exit[0].value, "/checkout");
    }

    #[test]
    fn test_every_slug_maps_to_a_dimension() {
        for slug in Dimension::SLUGS {
            assert!(
                Dimension::from_slug(slug).is_some(),
                "slug {slug} has no dimension"
            );
        }
        assert!(Dimension::from_slug("nonexistent").is_none());
    }

    #[test]
    fn test_breakdown_respects_a_filter() {
        let db = TestDb::new();
        db.insert_dimensional(
            "v1",
            "2024-01-15 10:00:00",
            "/a",
            Some("Chrome"),
            Some("DE"),
            None,
            None,
        );
        db.insert_dimensional(
            "v2",
            "2024-01-15 11:00:00",
            "/b",
            Some("Firefox"),
            Some("DE"),
            None,
            None,
        );
        db.insert_dimensional(
            "v3",
            "2024-01-15 12:00:00",
            "/c",
            Some("Chrome"),
            Some("US"),
            None,
            None,
        );

        let rows = query_breakdown(
            &db.conn,
            &crate::query::test_support::filtered_scope(
                "2024-01-01",
                "2024-02-01",
                "browsers==Chrome",
            ),
            Dimension::Page,
            10,
        )
        .unwrap();
        let pages: Vec<&str> = rows.iter().map(|r| r.value.as_str()).collect();
        assert_eq!(
            pages,
            vec!["/a", "/c"],
            "the Firefox visitor must be excluded"
        );
    }

    #[test]
    fn test_breakdown_negated_filter_keeps_rows_with_no_value() {
        // "not Chrome" plainly covers "no browser recorded"; plain SQL would
        // drop those rows through three-valued logic.
        let db = TestDb::new();
        db.insert_dimensional(
            "v1",
            "2024-01-15 10:00:00",
            "/a",
            Some("Chrome"),
            None,
            None,
            None,
        );
        db.insert_dimensional(
            "v2",
            "2024-01-15 11:00:00",
            "/b",
            Some("Firefox"),
            None,
            None,
            None,
        );
        db.insert_dimensional("v3", "2024-01-15 12:00:00", "/c", None, None, None, None);

        let rows = query_breakdown(
            &db.conn,
            &crate::query::test_support::filtered_scope(
                "2024-01-01",
                "2024-02-01",
                "browsers!=Chrome",
            ),
            Dimension::Page,
            10,
        )
        .unwrap();
        let pages: Vec<&str> = rows.iter().map(|r| r.value.as_str()).collect();
        assert_eq!(pages, vec!["/b", "/c"]);
    }

    #[test]
    fn test_breakdown_unknown_filter_selects_rows_with_no_value() {
        let db = TestDb::new();
        db.insert_dimensional(
            "v1",
            "2024-01-15 10:00:00",
            "/a",
            Some("Chrome"),
            None,
            None,
            None,
        );
        db.insert_dimensional("v2", "2024-01-15 11:00:00", "/b", None, None, None, None);

        let rows = query_breakdown(
            &db.conn,
            &crate::query::test_support::filtered_scope(
                "2024-01-01",
                "2024-02-01",
                "browsers==(unknown)",
            ),
            Dimension::Page,
            10,
        )
        .unwrap();
        let pages: Vec<&str> = rows.iter().map(|r| r.value.as_str()).collect();
        assert_eq!(pages, vec!["/b"]);
    }

    #[test]
    fn test_multiple_filters_are_combined_with_and() {
        let db = TestDb::new();
        db.insert_dimensional(
            "v1",
            "2024-01-15 10:00:00",
            "/a",
            Some("Chrome"),
            Some("DE"),
            None,
            None,
        );
        db.insert_dimensional(
            "v2",
            "2024-01-15 11:00:00",
            "/b",
            Some("Chrome"),
            Some("US"),
            None,
            None,
        );
        db.insert_dimensional(
            "v3",
            "2024-01-15 12:00:00",
            "/c",
            Some("Firefox"),
            Some("DE"),
            None,
            None,
        );

        let rows = query_breakdown(
            &db.conn,
            &crate::query::test_support::filtered_scope(
                "2024-01-01",
                "2024-02-01",
                "browsers==Chrome;countries==DE",
            ),
            Dimension::Page,
            10,
        )
        .unwrap();
        let pages: Vec<&str> = rows.iter().map(|r| r.value.as_str()).collect();
        assert_eq!(pages, vec!["/a"]);
    }

    #[test]
    fn test_filter_value_that_looks_like_sql_is_treated_as_data() {
        let db = TestDb::new();
        db.insert_dimensional(
            "v1",
            "2024-01-15 10:00:00",
            "/a",
            Some("Chrome"),
            None,
            None,
            None,
        );

        let rows = query_breakdown(
            &db.conn,
            &crate::query::test_support::filtered_scope(
                "2024-01-01",
                "2024-02-01",
                "browsers==' OR 1=1 --",
            ),
            Dimension::Page,
            10,
        )
        .unwrap();
        assert!(
            rows.is_empty(),
            "an injection attempt must simply match nothing"
        );

        // And the table is still there.
        let count: i64 = db
            .conn
            .query_row("SELECT COUNT(*) FROM events", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn test_entry_pages_under_a_page_filter_report_where_the_visit_began() {
        // Regression: sessions were rebuilt from the filtered rows, so
        // narrowing to `/pricing` made `/pricing` the entry page of every
        // session, whatever page the visitor actually landed on.
        let db = TestDb::new();
        if !db.require_behavioral("entry page under a filter") {
            return;
        }
        insert_pageview(&db.conn, "c", "2024-01-15 10:00:00", "/home");
        insert_pageview(&db.conn, "c", "2024-01-15 10:05:00", "/pricing");
        insert_pageview(&db.conn, "d", "2024-01-15 11:00:00", "/pricing");

        let s = crate::query::test_support::filtered_scope(
            "2024-01-01",
            "2024-02-01",
            "pages==/pricing",
        );
        let entry = query_breakdown(&db.conn, &s, Dimension::EntryPage, 10).unwrap();
        let by_page = |rows: &[BreakdownRow], page: &str| {
            rows.iter().find(|r| r.value == page).map(|r| r.visitors)
        };
        assert_eq!(by_page(&entry, "/home"), Some(1), "c landed on /home");
        assert_eq!(by_page(&entry, "/pricing"), Some(1), "d landed on /pricing");

        let exit = query_breakdown(&db.conn, &s, Dimension::ExitPage, 10).unwrap();
        assert_eq!(
            by_page(&exit, "/pricing"),
            Some(2),
            "both left from /pricing"
        );
        assert_eq!(by_page(&exit, "/home"), None);
    }

    #[test]
    fn test_entry_page_session_counts_agree_with_the_session_metrics() {
        // Regression: entry/exit sessionised pageviews only while the
        // session metrics sessionised every event, so the two endpoints counted
        // different sessions for the same site. Here the visitor's pageviews
        // are 40 minutes apart: one visit when a custom event bridges them.
        let db = TestDb::new();
        if !db.require_behavioral("session agreement") {
            return;
        }
        insert_pageview(&db.conn, "e", "2024-01-15 12:00:00", "/e1");
        db.insert_event("e", "2024-01-15 12:20:00", "signup", "/e1");
        insert_pageview(&db.conn, "e", "2024-01-15 12:40:00", "/e2");
        db.insert_event("orphan", "2024-01-15 13:00:00", "signup", "/e1");

        let s = scope("2024-01-01", "2024-02-01");
        let sessions = crate::query::metrics::query_session_metrics(&db.conn, &s)
            .unwrap()
            .total_sessions;
        let entry = query_breakdown(&db.conn, &s, Dimension::EntryPage, 10).unwrap();
        let entered: u64 = entry.iter().map(|r| r.sessions.unwrap_or(0)).sum();
        assert_eq!(sessions, 1);
        assert_eq!(entered, sessions, "{entry:?}");
        assert_eq!(entry[0].value, "/e1");
    }

    #[test]
    fn test_entry_page_rows_count_pageviews_and_events_of_their_sessions() {
        // Regression: `pageviews` and `events` were both the number of
        // sessions, so a column labelled "pageviews" showed entrances.
        let db = TestDb::new();
        if !db.require_behavioral("entry page columns") {
            return;
        }
        insert_pageview(&db.conn, "a", "2024-01-15 10:00:00", "/landing");
        insert_pageview(&db.conn, "a", "2024-01-15 10:01:00", "/b");
        db.insert_event("a", "2024-01-15 10:02:00", "signup", "/b");
        insert_pageview(&db.conn, "z", "2024-01-15 11:00:00", "/landing");

        let rows = query_breakdown(
            &db.conn,
            &scope("2024-01-01", "2024-02-01"),
            Dimension::EntryPage,
            10,
        )
        .unwrap();
        assert_eq!(rows.len(), 1);
        let landing = &rows[0];
        assert_eq!(landing.visitors, 2);
        assert_eq!(landing.sessions, Some(2), "entrances");
        assert_eq!(
            landing.pageviews, 3,
            "pageviews in the sessions that began here"
        );
        assert_eq!(landing.events, 4, "every event in those sessions");
    }

    #[test]
    fn test_only_session_dimensions_report_a_session_count() {
        let db = TestDb::new();
        insert_pageview(&db.conn, "a", "2024-01-15 10:00:00", "/");
        let rows = query_breakdown(
            &db.conn,
            &scope("2024-01-01", "2024-02-01"),
            Dimension::Page,
            10,
        )
        .unwrap();
        assert_eq!(rows[0].sessions, None);
        let json = serde_json::to_value(&rows[0]).unwrap();
        assert!(
            json.get("sessions").is_none(),
            "an absent count must not appear as null"
        );
    }

    #[test]
    fn test_slug_round_trips_for_every_dimension() {
        for slug in Dimension::SLUGS {
            let dim = Dimension::from_slug(slug).expect("slug maps to a dimension");
            assert_eq!(dim.slug(), *slug, "slug() disagrees with from_slug()");
        }
    }

    #[test]
    fn test_behavioral_requirement_flags() {
        assert!(Dimension::EntryPage.is_session_level());
        assert!(Dimension::ExitPage.is_session_level());
        assert!(!Dimension::Page.is_session_level());
        assert!(!Dimension::UtmSource.is_session_level());
    }

    #[test]
    fn test_sql_uses_bound_parameters_for_user_input() {
        let sql = breakdown_sql(Dimension::Page, &scope("2024-01-01", "2024-02-01"), 10, "");
        assert_eq!(sql.matches('?').count(), 3, "site, start, end");
        assert!(!sql.contains("test.com"));
        assert!(
            sql.contains("LIMIT 10"),
            "the validated limit is interpolated"
        );
    }

    #[test]
    fn test_filtered_sql_binds_one_parameter_per_filter() {
        let scope = crate::query::test_support::filtered_scope(
            "2024-01-01",
            "2024-02-01",
            "browsers==Chrome;countries!=US",
        );
        let sql = breakdown_sql(Dimension::Page, &scope, 10, "");
        assert_eq!(
            sql.matches('?').count(),
            scope.params().len(),
            "every ? must have exactly one bound value"
        );
        assert!(
            !sql.contains("Chrome"),
            "filter values must not be interpolated"
        );
    }

    #[test]
    fn test_entry_page_sql_rejects_unsafe_session_window() {
        let bad = QueryScope::new("a.com", "s", "e", "1 minute; DROP TABLE events");
        let sql = breakdown_sql(Dimension::EntryPage, &bad, 10, "");
        assert!(sql.contains("INTERVAL '30 minutes'"));
        assert!(!sql.contains("DROP TABLE"));
    }

    /// A visit that lands with `source` (and perhaps tags), then reads two more
    /// pages without a referrer, as the tracker reports it.
    fn visit(db: &TestDb, visitor: &str, source: Option<&str>, tags: Option<(&str, &str)>) {
        for (minute, path) in [(0, "/landing"), (1, "/two"), (2, "/three")] {
            let landing = minute == 0;
            db.conn
                .execute(
                    "INSERT INTO events (site_id, visitor_id, timestamp, event_name, pathname,
                                         referrer_source, utm_source, utm_medium)
                     VALUES ('test.com', ?, CAST(? AS TIMESTAMP), 'pageview', ?, ?, ?, ?)",
                    duckdb::params![
                        visitor,
                        format!("2024-01-15 10:0{minute}:00"),
                        path,
                        source.filter(|_| landing),
                        tags.filter(|_| landing).map(|t| t.0),
                        tags.filter(|_| landing).map(|t| t.1),
                    ],
                )
                .unwrap();
        }
    }

    fn rows(db: &TestDb, scope: &QueryScope, dimension: Dimension) -> Vec<(String, u64, u64)> {
        query_breakdown(&db.conn, scope, dimension, 50)
            .unwrap()
            .into_iter()
            .map(|r| (r.value, r.visitors, r.pageviews))
            .collect()
    }

    #[test]
    fn test_a_visit_is_counted_once_under_the_source_it_arrived_from() {
        let db = TestDb::new();
        visit(&db, "v1", Some("Google"), None);
        visit(&db, "v2", None, None);
        // The same visitor, back directly two hours later.
        db.insert_event("v1", "2024-01-15 12:30:00", "pageview", "/again");

        let exact = scope("2024-01-01", "2024-02-01");
        assert_eq!(
            rows(&db, &exact, Dimension::ReferrerSource),
            [
                ("(unknown)".to_string(), 2, 4),
                ("Google".to_string(), 1, 3)
            ]
        );
        // Without exact times there are no visits; the visitor's source stands in.
        let rounded = scope("2024-01-01", "2024-02-01").with_rounded_timestamps(true);
        assert_eq!(
            rows(&db, &rounded, Dimension::ReferrerSource),
            [
                ("(unknown)".to_string(), 1, 3),
                ("Google".to_string(), 1, 4)
            ]
        );
    }

    #[test]
    fn test_a_visits_source_and_tags_come_from_one_event() {
        // In from Google, then onto a newsletter link within the same visit.
        let db = TestDb::new();
        db.conn
            .execute_batch(
                "INSERT INTO events (site_id, visitor_id, timestamp, event_name, pathname,
                                     referrer_source, utm_source, utm_medium)
                 VALUES ('test.com', 'v1', '2024-01-15 10:00:00', 'pageview', '/', NULL, NULL, NULL),
                        ('test.com', 'v1', '2024-01-15 10:01:00', 'pageview', '/x', 'Google', NULL, NULL),
                        ('test.com', 'v1', '2024-01-15 10:02:00', 'pageview', '/y', NULL, 'weekly', 'email')",
            )
            .unwrap();
        let all = scope("2024-01-01", "2024-02-01");
        for rounded in [false, true] {
            let all = all.clone().with_rounded_timestamps(rounded);
            for (dimension, value) in [
                (Dimension::ReferrerSource, "Google"),
                (Dimension::Channel, "Organic Search"),
                (Dimension::UtmSource, "(unknown)"),
            ] {
                assert_eq!(rows(&db, &all, dimension), [(value.to_string(), 1, 3)]);
            }
        }
        let email = filtered_scope("2024-01-01", "2024-02-01", "channels==Email");
        assert_eq!(rows(&db, &email, Dimension::Page), []);
    }

    #[test]
    fn test_a_visit_that_began_before_the_range_keeps_its_source() {
        let db = TestDb::new();
        db.conn
            .execute_batch(
                "INSERT INTO events (site_id, visitor_id, timestamp, event_name, pathname, referrer_source)
                 VALUES ('test.com', 'v1', '2024-01-15 23:50:00', 'pageview', '/', 'Google'),
                        ('test.com', 'v1', '2024-01-16 00:05:00', 'pageview', '/next', NULL)",
            )
            .unwrap();
        let day = scope("2024-01-16", "2024-01-17");
        assert_eq!(
            rows(&db, &day, Dimension::ReferrerSource),
            [("Google".to_string(), 1, 1)]
        );
    }

    #[test]
    fn test_any_source_can_be_filtered_on_whatever_it_contains() {
        let db = TestDb::new();
        for (i, source) in ["O'Brien", "a\\b", "x') OR (1=1) --", "caf\u{e9} \u{1f986}"]
            .into_iter()
            .enumerate()
        {
            visit(&db, &format!("v{i}"), Some(source), None);
            let mut only = scope("2024-01-01", "2024-02-01");
            only.filters = vec![crate::query::Filter {
                dimension: Dimension::ReferrerSource,
                negated: false,
                value: source.to_string(),
            }];
            assert_eq!(
                rows(&db, &only, Dimension::ReferrerSource),
                [(source.to_string(), 1, 3)]
            );
        }
    }

    #[test]
    fn test_sources_counted_per_visit_and_per_event_agree() {
        // Visitors with several visits each, around midnight at both ends of the
        // range, arriving from nowhere, one place or several.
        let db = TestDb::new();
        db.conn
            .execute_batch(
                "SELECT setseed(0.5);
                 INSERT INTO events (site_id, visitor_id, timestamp, event_name, pathname,
                                     referrer_source, utm_source, utm_medium)
                 SELECT 'test.com', 'v' || (random() * 400)::INT,
                        TIMESTAMP '2024-01-14 18:00:00' + to_microseconds((random() * 216e9)::BIGINT),
                        CASE WHEN random() < 0.8 THEN 'pageview' ELSE 'signup' END,
                        '/p' || (random() * 5)::INT,
                        CASE WHEN random() < 0.1 THEN 'Google' WHEN random() < 0.1 THEN 'blog.example' END,
                        CASE WHEN random() < 0.1 THEN 'weekly' END,
                        CASE WHEN random() < 0.1 THEN 'email' WHEN random() < 0.1 THEN 'cpc' END
                 FROM range(6000)",
            )
            .unwrap();
        for filters in [
            "",
            "sources==Google",
            "sources!=Google",
            "sources==(unknown)",
            "channels==Direct",
            "channels!=Email;pages==/p1",
            "pages!=/p1;sources==Google;utm-mediums==cpc",
            "events==signup",
        ] {
            let mut all = scope("2024-01-15", "2024-01-17");
            all.filters = crate::api::stats::parse_filters(filters).unwrap();
            let per_event = all.clone().attributed();
            let main = super::super::metrics::query_core_metrics(&db.conn, &all).unwrap();
            let counts = super::super::metrics::query_event_metrics(&db.conn, &all).unwrap();
            assert!(main.total_events > 0, "{filters}");
            assert_eq!(
                (
                    main.unique_visitors,
                    main.total_pageviews,
                    main.total_events
                ),
                (
                    counts.unique_visitors,
                    counts.total_pageviews,
                    counts.total_events
                ),
                "{filters}"
            );
            for dimension in [
                Dimension::ReferrerSource,
                Dimension::Channel,
                Dimension::UtmSource,
                Dimension::UtmMedium,
            ] {
                let mut stmt = db
                    .conn
                    .prepare(&breakdown_sql(dimension, &per_event, 50, ""))
                    .unwrap();
                let expected = stmt
                    .query_map(duckdb::params_from_iter(per_event.params()), |r| {
                        Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                    })
                    .unwrap()
                    .collect::<Result<Vec<(String, u64, u64)>, _>>()
                    .unwrap();
                assert_eq!(rows(&db, &all, dimension), expected, "{filters}");
            }
        }
    }

    #[test]
    fn test_filtering_on_a_source_keeps_the_whole_visit() {
        let db = TestDb::new();
        visit(&db, "v1", Some("Google"), None);
        visit(&db, "v2", Some("Bing"), None);
        let google = filtered_scope("2024-01-01", "2024-02-01", "sources==Google");
        assert_eq!(
            rows(&db, &google, Dimension::Page),
            [
                ("/landing".to_string(), 1, 1),
                ("/three".to_string(), 1, 1),
                ("/two".to_string(), 1, 1)
            ]
        );
    }

    #[test]
    fn test_channels() {
        let db = TestDb::new();
        let visits = [
            (None, None, "Direct"),
            (Some("Google"), None, "Organic Search"),
            (Some("Google"), Some(("google", "cpc")), "Paid Search"),
            (None, Some(("facebook", "paid_social")), "Paid Social"),
            (None, Some(("acme", "display")), "Paid Other"),
            (Some("Reddit"), None, "Organic Social"),
            (Some("ChatGPT"), None, "AI Assistants"),
            (Some("Gmail"), None, "Email"),
            (None, Some(("weekly", "newsletter")), "Email"),
            (None, Some(("partner", "affiliate")), "Affiliates"),
            (None, Some(("flyer", "qr")), "Campaigns"),
            (Some("ChatGPT"), Some(("chatgpt.com", "")), "AI Assistants"),
            (Some("Facebook"), Some(("fb", "paid")), "Paid Social"),
            (None, Some(("X", "cpc")), "Paid Social"),
            (None, Some(("google.com", "")), "Organic Search"),
            (Some("blog.example"), None, "Referral"),
        ];
        for (i, (source, tags, _)) in visits.iter().enumerate() {
            visit(&db, &format!("v{i}"), *source, *tags);
        }
        let mut expected = std::collections::BTreeMap::<String, u64>::new();
        for (_, _, channel) in visits {
            *expected.entry(channel.to_string()).or_default() += 1;
        }
        let all = scope("2024-01-01", "2024-02-01");
        let found: std::collections::BTreeMap<String, u64> = rows(&db, &all, Dimension::Channel)
            .into_iter()
            .map(|(channel, visitors, _)| (channel, visitors))
            .collect();
        assert_eq!(found, expected);

        let paid = filtered_scope("2024-01-01", "2024-02-01", "channels==Paid Search");
        assert_eq!(rows(&db, &paid, Dimension::Page).len(), 3);
    }

    #[test]
    fn test_a_segment_that_is_a_boundary_does_not_show_a_source_from_outside_it() {
        let db = TestDb::new();
        visit(
            &db,
            "v1",
            Some("secret-partner.example"),
            Some(("deal", "cpc")),
        );
        let segment =
            filtered_scope("2024-01-01", "2024-02-01", "pages==/two").with_cut_events(true);
        for dimension in [Dimension::ReferrerSource, Dimension::UtmSource] {
            assert_eq!(
                rows(&db, &segment, dimension),
                [("(unknown)".to_string(), 1, 1)]
            );
        }
        assert_eq!(rows(&db, &segment, Dimension::Channel)[0].0, "Direct");
        // A segment that is a source covers the whole of its visits.
        let source = filtered_scope(
            "2024-01-01",
            "2024-02-01",
            "sources==secret-partner.example",
        )
        .with_cut_events(true);
        assert_eq!(rows(&db, &source, Dimension::Page).len(), 3);
    }
}
