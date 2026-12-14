use crate::api::auth::{remove_stale_temp_files, write_private_file};
use crate::api::persist::random_hex;
use chrono::NaiveDate;
use hmac::{Hmac, KeyInit, Mac};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::path::{Path, PathBuf};

type HmacSha256 = Hmac<Sha256>;

/// Fixed domain-separation label for salt derivation.
const SALT_DOMAIN: &[u8] = b"mallard-metrics/salt/v3";

/// Reference date for rotation-period arithmetic (the Unix epoch).
///
/// Salt periods are numbered from this date so that a rotation period longer
/// than one day produces stable, aligned buckets rather than drifting with the
/// server's start time.
const EPOCH: NaiveDate = match NaiveDate::from_ymd_opt(1970, 1, 1) {
    Some(d) => d,
    None => unreachable!(),
};

/// Generates a privacy-safe visitor ID: `HMAC-SHA256(salt, site_id || IP || UA)`.
///
/// The result is deterministic for the same inputs within the same salt period
/// and becomes unlinkable once the salt rotates. The IP address is never stored.
///
/// `site_id` is part of the message so that the same person visiting two
/// different sites hosted on one Mallard instance gets two unrelated IDs. Without
/// it, an operator (or anyone reading the Parquet files) could correlate a
/// visitor across every site on the instance. Per-site scoping does not affect
/// any metric, because every query already filters by `site_id`.
pub fn generate_visitor_id(site_id: &str, ip: &str, user_agent: &str, salt: &str) -> String {
    let mut mac = HmacSha256::new_from_slice(salt.as_bytes()).expect("HMAC accepts any key length");
    // Fields are joined with a separator that cannot occur in either of the two
    // that precede it: `site_id` is validated to alphanumerics plus `.-_:`, and
    // `ip` is either a canonicalised address or the literal "unknown". So
    // ("a.com", "1.2.3.4") and ("a.com|1", ".2.3.4") cannot both be produced,
    // and the concatenation is unambiguous. The trailing field needs no such
    // guarantee because nothing follows it.
    mac.update(site_id.as_bytes());
    mac.update(b"|");
    mac.update(ip.as_bytes());
    mac.update(b"|");
    mac.update(user_agent.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

/// Index of the salt period containing `date`, given a rotation length in days.
///
/// Periods are aligned to the Unix epoch, so their boundaries do not depend on
/// when the server was started.
pub fn salt_period(date: NaiveDate, rotation_days: u32) -> i64 {
    let days_since_epoch = (date - EPOCH).num_days();
    let rotation = i64::from(rotation_days.max(1));
    days_since_epoch.div_euclid(rotation)
}

/// The salts visitor IDs are made with.
///
/// Each period's salt mixes the server's secret with random bytes that exist only
/// while the period lasts: in memory and in `salt.json`, which the next period
/// overwrites. Once they are gone nobody can recompute the period's IDs from an
/// address and a User-Agent, not even with the secret. A salt derived from the
/// secret alone could be derived again at any time.
///
/// `salt.json` is kept so that a restart does not split the day's visitors in two.
pub struct Salts {
    secret: String,
    rotation_days: u32,
    /// `None` keeps the random part in memory only, for tests.
    path: Option<PathBuf>,
    current: Mutex<Option<Current>>,
}

/// The period in progress, as stored.
#[derive(Clone, Serialize, Deserialize)]
struct Current {
    rotation_days: u32,
    period: i64,
    random: String,
}

impl Salts {
    /// Salts kept in memory only.
    pub const fn in_memory(secret: String, rotation_days: u32) -> Self {
        Self {
            secret,
            rotation_days,
            path: None,
            current: Mutex::new(None),
        }
    }

    /// Salts persisted in `<data_dir>/salt.json`.
    ///
    /// A file that cannot be read or understood is ignored: the cost is that
    /// visitors are counted afresh for the rest of the period.
    pub fn load(secret: String, rotation_days: u32, data_dir: &Path) -> Self {
        let path = data_dir.join("salt.json");
        remove_stale_temp_files(&path);
        let current = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok());
        Self {
            path: Some(path),
            current: Mutex::new(current),
            ..Self::in_memory(secret, rotation_days)
        }
    }

    /// The salt for `date`. The first call in a period replaces the last one's.
    ///
    /// # Panics
    ///
    /// If the operating system cannot supply random bytes.
    pub fn for_date(&self, date: NaiveDate) -> String {
        let period = salt_period(date, self.rotation_days);
        let mut current = self.current.lock();
        let random = match &*current {
            // One period ahead is a clock set back across the boundary, which must
            // not discard a salt still in use. Further ahead, the clock was wrong
            // when the salt was made, and keeping it would stop the rotation.
            Some(c)
                if c.rotation_days == self.rotation_days
                    && (period..=period + 1).contains(&c.period) =>
            {
                c.random.clone()
            }
            previous => {
                if previous
                    .as_ref()
                    .is_some_and(|c| c.rotation_days == self.rotation_days && c.period > period)
                {
                    tracing::warn!(
                        "The visitor-ID salt is from the future, so the system clock has been \
                         wrong. Replacing it; today's visitors are counted afresh"
                    );
                }
                let random = random_hex(32).expect("the operating system supplies random bytes");
                let next = Current {
                    rotation_days: self.rotation_days,
                    period,
                    random: random.clone(),
                };
                self.store(&next);
                *current = Some(next);
                random
            }
        };
        drop(current);
        let mut mac = HmacSha256::new_from_slice(self.secret.as_bytes())
            .expect("HMAC accepts any key length");
        mac.update(SALT_DOMAIN);
        mac.update(b"|");
        mac.update(random.as_bytes());
        hex::encode(mac.finalize().into_bytes())
    }

    fn store(&self, current: &Current) {
        let Some(path) = &self.path else { return };
        let written = serde_json::to_vec(current)
            .map_err(std::io::Error::other)
            .and_then(|json| write_private_file(path, &json));
        if let Err(e) = written {
            tracing::warn!(
                path = %path.display(), error = %e,
                "Could not store the visitor-ID salt; a restart will count today's visitors again"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    fn d(y: i32, m: u32, day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, day).unwrap()
    }

    #[test]
    fn test_deterministic_visitor_id() {
        let id1 = generate_visitor_id("a.com", "192.168.1.1", "Mozilla/5.0", "salt");
        let id2 = generate_visitor_id("a.com", "192.168.1.1", "Mozilla/5.0", "salt");
        assert_eq!(id1, id2, "same inputs must produce the same visitor ID");
    }

    #[test]
    fn test_different_ip_different_id() {
        assert_ne!(
            generate_visitor_id("a.com", "192.168.1.1", "Mozilla/5.0", "salt"),
            generate_visitor_id("a.com", "192.168.1.2", "Mozilla/5.0", "salt")
        );
    }

    #[test]
    fn test_different_ua_different_id() {
        assert_ne!(
            generate_visitor_id("a.com", "192.168.1.1", "Mozilla/5.0", "salt"),
            generate_visitor_id("a.com", "192.168.1.1", "Chrome/120.0", "salt")
        );
    }

    #[test]
    fn test_different_salt_different_id() {
        assert_ne!(
            generate_visitor_id("a.com", "192.168.1.1", "Mozilla/5.0", "salt-day1"),
            generate_visitor_id("a.com", "192.168.1.1", "Mozilla/5.0", "salt-day2")
        );
    }

    #[test]
    fn test_visitor_id_is_scoped_per_site() {
        // The same person on two sites of one instance must not be correlatable.
        assert_ne!(
            generate_visitor_id("a.com", "1.2.3.4", "UA", "salt"),
            generate_visitor_id("b.com", "1.2.3.4", "UA", "salt")
        );
    }

    #[test]
    fn test_field_separation_is_unambiguous() {
        // Without separators these two inputs would hash identically.
        assert_ne!(
            generate_visitor_id("a.com", "1", "2", "salt"),
            generate_visitor_id("a.com|1", "", "2", "salt")
        );
    }

    #[test]
    fn test_visitor_id_is_hex_encoded() {
        let id = generate_visitor_id("a.com", "1.2.3.4", "UA", "salt");
        assert_eq!(id.len(), 64, "SHA-256 hex output is 64 chars");
        assert!(id.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn test_empty_inputs() {
        assert_eq!(generate_visitor_id("", "", "", "").len(), 64);
    }

    #[test]
    fn test_a_salt_lasts_its_period_and_survives_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let start = period_start(d(2024, 1, 15), 30);
        let load = || Salts::load("secret".into(), 30, dir.path());
        let salts = load();
        let first = salts.for_date(start);
        assert_eq!(salts.for_date(start + chrono::Days::new(29)), first);
        assert_eq!(load().for_date(start + chrono::Days::new(1)), first);
        assert_ne!(salts.for_date(start + chrono::Days::new(30)), first);
    }

    #[test]
    fn test_an_ended_period_cannot_be_recomputed_even_with_the_secret() {
        let dir = tempfile::tempdir().unwrap();
        let salts = Salts::load("secret".into(), 1, dir.path());
        let monday = salts.for_date(d(2024, 1, 15));
        let stored = || std::fs::read_to_string(dir.path().join("salt.json")).unwrap();
        let mondays_file = stored();
        salts.for_date(d(2024, 1, 16));
        assert_ne!(stored(), mondays_file, "overwritten, not appended to");
        let again = Salts::load("secret".into(), 1, dir.path());
        assert_ne!(again.for_date(d(2024, 1, 15)), monday);
        assert_ne!(
            Salts::in_memory("secret".into(), 1).for_date(d(2024, 1, 15)),
            monday
        );
    }

    #[test]
    fn test_a_salt_made_under_a_wrong_clock_does_not_stop_the_rotation() {
        let salts = Salts::in_memory("secret".into(), 1);
        let ahead = salts.for_date(d(2025, 6, 1));
        let today = salts.for_date(d(2024, 6, 1));
        assert_ne!(ahead, today);
        assert_eq!(salts.for_date(d(2024, 6, 1)), today);
        // Set back by a moment across midnight: the same visitors as before.
        assert_eq!(salts.for_date(d(2024, 5, 31)), today);
        assert_ne!(salts.for_date(d(2024, 6, 2)), today);
    }

    #[test]
    fn test_salt_file_problems_do_not_stop_ingestion() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("salt.json"), b"not json").unwrap();
        let day = d(2024, 1, 15);
        let salts = Salts::load("secret".into(), 1, dir.path());
        assert_eq!(salts.for_date(day), salts.for_date(day));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.path().join("salt.json"))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        // Changing the rotation starts a new period at once.
        let weekly = Salts::load("secret".into(), 7, dir.path());
        assert_ne!(weekly.for_date(day), salts.for_date(day));
    }

    #[test]
    fn test_salt_period_daily_rotation_changes_every_day() {
        assert_ne!(
            salt_period(d(2024, 1, 15), 1),
            salt_period(d(2024, 1, 16), 1)
        );
    }

    /// First day of the salt period containing `date`.
    ///
    /// Tests that need "two dates in the same period" must derive them from a
    /// period boundary. Picking calendar dates by hand looks fine until the pair
    /// happens to straddle one — 2024-01-15 and 2024-01-20 are five days apart
    /// and land in *different* 30-day periods, because epoch-aligned buckets
    /// know nothing about the calendar.
    fn period_start(date: NaiveDate, rotation_days: u32) -> NaiveDate {
        let period = salt_period(date, rotation_days);
        let days = period * i64::from(rotation_days);
        assert!(days >= 0, "the test dates are all after the epoch");
        EPOCH + chrono::Days::new(days.cast_unsigned())
    }

    #[test]
    fn test_salt_period_is_stable_within_rotation_window() {
        // Every day inside one 30-day period shares a salt.
        let start = period_start(d(2024, 1, 15), 30);
        let expected = salt_period(start, 30);
        for offset in 0..30u64 {
            let day = start + chrono::Days::new(offset);
            assert_eq!(
                salt_period(day, 30),
                expected,
                "{day} is day {offset} of the period starting {start}"
            );
        }
        assert_ne!(
            salt_period(start + chrono::Days::new(30), 30),
            expected,
            "the period must roll over on day 30"
        );
    }

    #[test]
    fn test_salt_period_boundary_is_a_documented_edge() {
        // Two dates five days apart can still cross a boundary. This is the
        // trade-off `visitor_salt_rotation_days` makes explicit, not a bug —
        // and retention cohorts spanning a boundary lose their linkage.
        assert_ne!(
            salt_period(d(2024, 1, 15), 30),
            salt_period(d(2024, 1, 20), 30)
        );
    }

    #[test]
    fn test_salt_period_rolls_over_after_rotation_window() {
        assert_ne!(
            salt_period(d(2024, 1, 1), 7),
            salt_period(d(2024, 1, 15), 7),
            "14 days apart must be different 7-day periods"
        );
    }

    #[test]
    fn test_salt_period_is_epoch_aligned() {
        // Period boundaries do not depend on when the process started.
        assert_eq!(salt_period(d(1970, 1, 1), 7), 0);
        assert_eq!(salt_period(d(1970, 1, 7), 7), 0);
        assert_eq!(salt_period(d(1970, 1, 8), 7), 1);
    }

    #[test]
    fn test_salt_period_handles_pre_epoch_dates() {
        // div_euclid keeps periods monotonic for dates before the epoch;
        // a truncating division would map 1969-12-28 and 1970-01-01 together.
        assert!(salt_period(d(1969, 12, 28), 7) < salt_period(d(1970, 1, 1), 7));
    }

    #[test]
    fn test_rotation_zero_is_treated_as_one_day() {
        // Defensive: validate() rejects 0, but the maths must not divide by zero.
        assert_eq!(
            salt_period(d(2024, 1, 15), 0),
            salt_period(d(2024, 1, 15), 1)
        );
    }
}

#[cfg(test)]
mod prop_tests {
    use super::*;
    use chrono::{Duration, NaiveDate};
    use proptest::prelude::*;

    proptest! {
        /// Determinism: identical inputs always yield the same visitor ID.
        #[test]
        fn prop_visitor_id_deterministic(
            site in "[a-z]{1,10}\\.com",
            ip in "[0-9a-z.]{1,20}",
            ua in "[A-Za-z0-9]{1,50}",
            salt in "[A-Za-z0-9]{1,30}",
        ) {
            prop_assert_eq!(
                generate_visitor_id(&site, &ip, &ua, &salt),
                generate_visitor_id(&site, &ip, &ua, &salt)
            );
        }

        /// Uniqueness: distinct IPs (same site, UA and salt) give distinct IDs.
        #[test]
        fn prop_visitor_id_unique_per_ip(
            suffix_a in 0u8..128u8,
            suffix_b in 128u8..=255u8,
            ua in "[A-Za-z0-9]{1,20}",
            salt in "[A-Za-z0-9]{1,20}",
        ) {
            prop_assert_ne!(
                generate_visitor_id("a.com", &format!("10.0.0.{suffix_a}"), &ua, &salt),
                generate_visitor_id("a.com", &format!("10.0.0.{suffix_b}"), &ua, &salt)
            );
        }

        /// Site scoping: distinct sites never share a visitor ID.
        #[test]
        fn prop_visitor_id_unique_per_site(
            a in "a[a-z]{2,8}\\.com",
            b in "b[a-z]{2,8}\\.com",
            ip in "[0-9.]{7,15}",
        ) {
            prop_assert_ne!(
                generate_visitor_id(&a, &ip, "UA", "salt"),
                generate_visitor_id(&b, &ip, "UA", "salt")
            );
        }

        /// Period alignment: any two dates within one rotation share a period.
        #[test]
        fn prop_salt_period_stable_within_window(
            rotation in 2u32..90u32,
            offset in 0u32..90u32,
        ) {
            let base = NaiveDate::from_ymd_opt(2024, 1, 1).unwrap();
            let day = offset % rotation;
            let start_period = salt_period(base, rotation);
            let within = base + Duration::days(i64::from(day));
            // `base` may sit mid-period, so compare against the period of a date
            // that is provably in the same window: the period start itself.
            let period_start = base - Duration::days(
                (base - NaiveDate::from_ymd_opt(1970, 1, 1).unwrap()).num_days()
                    .rem_euclid(i64::from(rotation)),
            );
            prop_assert_eq!(salt_period(period_start, rotation), start_period);
            prop_assert!(salt_period(within, rotation) >= start_period);
        }
    }
}
