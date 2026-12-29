//! Referrers whose events are dropped: a list of hosts the operator keeps.
//!
//! Referrer spam sends fake events whose referrer is the spammer's site, so
//! that it shows up in reports. The list names those hosts; an event whose
//! referrer is one of them, or a subdomain of one, is accepted and dropped
//! like a bot's, and counted in `mallard_referrer_blocked_total`.

use std::collections::HashSet;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

/// Hosts whose referred events are dropped, and the drop counter.
#[derive(Debug)]
pub struct ReferrerBlocklist {
    hosts: HashSet<String>,
    /// Events dropped by this list since startup.
    blocked_total: AtomicU64,
}

impl ReferrerBlocklist {
    /// An empty list, which blocks nothing. The default: the feature is opt-in.
    pub fn disabled() -> Self {
        Self {
            hosts: HashSet::new(),
            blocked_total: AtomicU64::new(0),
        }
    }

    /// The list from `hosts` and, when given, the lines of `file`.
    ///
    /// In the file, blank lines and lines starting with `#` are skipped, so a
    /// published list can be used as it is. Every other entry must be a host:
    /// letters, digits, `-` and `.`. A leading `www.` and a trailing `.` are
    /// dropped, as are `*.` and `.` prefixes some lists write for "and its
    /// subdomains", which is how every entry here is read anyway.
    ///
    /// # Errors
    ///
    /// Returns a description when the file cannot be read or an entry is not a
    /// host, naming the entry and, for a file, its line. A list that cannot be
    /// read must stop startup: an operator who set it would otherwise believe
    /// the traffic was being dropped.
    pub fn load(hosts: &[String], file: Option<&Path>) -> Result<Self, String> {
        let mut out = Self::disabled();
        for host in hosts {
            out.add(host)
                .map_err(|e| format!("blocked_referrers entry {host:?} {e}"))?;
        }
        if let Some(path) = file {
            let text = std::fs::read_to_string(path).map_err(|e| {
                format!(
                    "blocked_referrers_file {} cannot be read: {e}",
                    path.display()
                )
            })?;
            for (index, line) in text.lines().enumerate() {
                let line = line.trim();
                if line.is_empty() || line.starts_with('#') {
                    continue;
                }
                out.add(line).map_err(|e| {
                    format!(
                        "blocked_referrers_file {} line {}: {line:?} {e}",
                        path.display(),
                        index + 1
                    )
                })?;
            }
        }
        Ok(out)
    }

    fn add(&mut self, entry: &str) -> Result<(), &'static str> {
        let host = entry
            .trim()
            .trim_start_matches("*.")
            .trim_start_matches('.')
            .trim_end_matches('.')
            .to_ascii_lowercase();
        let host = host.strip_prefix("www.").unwrap_or(&host);
        if host.is_empty() || host.len() > 253 {
            return Err("is not a host name");
        }
        if !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
        {
            return Err("is not a host name (letters, digits, '-' and '.' only)");
        }
        self.hosts.insert(host.to_string());
        Ok(())
    }

    /// Whether anything is on the list.
    pub fn is_enabled(&self) -> bool {
        !self.hosts.is_empty()
    }

    /// Number of hosts on the list.
    pub fn len(&self) -> usize {
        self.hosts.len()
    }

    /// Whether the list is empty.
    pub fn is_empty(&self) -> bool {
        self.hosts.is_empty()
    }

    /// Does `referrer` point at a listed host or one of its subdomains?
    ///
    /// A referrer that is not an address, or has no host, is never blocked:
    /// the list drops only on positive evidence.
    pub fn blocks(&self, referrer: &str) -> bool {
        if self.hosts.is_empty() {
            return false;
        }
        let Some(host) = super::referrer::host(referrer) else {
            return false;
        };
        // `a.b.c.com` is checked as itself, then `b.c.com`, then `c.com`.
        let mut rest = host.as_str();
        loop {
            if self.hosts.contains(rest) {
                return true;
            }
            match rest.split_once('.') {
                Some((_, parent)) if parent.contains('.') => rest = parent,
                _ => return false,
            }
        }
    }

    /// Count one dropped event.
    pub fn record(&self) {
        self.blocked_total.fetch_add(1, Ordering::Relaxed);
    }

    /// Events dropped so far.
    pub fn blocked(&self) -> u64 {
        self.blocked_total.load(Ordering::Relaxed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(hosts: &[&str]) -> ReferrerBlocklist {
        let hosts: Vec<String> = hosts.iter().map(ToString::to_string).collect();
        ReferrerBlocklist::load(&hosts, None).unwrap()
    }

    #[test]
    fn test_listed_hosts_and_their_subdomains_are_blocked() {
        let l = list(&["Spam.Example", "www.other.test."]);
        assert!(l.blocks("https://spam.example/"));
        assert!(l.blocks("http://WWW.spam.example/path?x=1"));
        assert!(l.blocks("https://deep.sub.spam.example"));
        assert!(l.blocks("https://other.test/"));
        assert!(
            !l.blocks("https://notspam.example/"),
            "a suffix is not a subdomain"
        );
        assert!(!l.blocks("https://example/"), "a parent is not on the list");
        assert!(!l.blocks("not a url"));
        assert!(!l.blocks(""));
        assert_eq!(l.len(), 2);
    }

    #[test]
    fn test_an_empty_list_blocks_nothing_and_is_off() {
        let l = ReferrerBlocklist::disabled();
        assert!(!l.is_enabled());
        assert!(!l.blocks("https://anything.example/"));
    }

    #[test]
    fn test_entries_that_are_not_hosts_are_errors_that_name_them() {
        for bad in [
            "",
            "spam example",
            "https://spam.example/",
            "a*b.com",
            "bad_host.com",
        ] {
            let err = ReferrerBlocklist::load(&[bad.to_string()], None).unwrap_err();
            assert!(err.contains(&format!("{bad:?}")), "{bad:?}: {err}");
        }
    }

    #[test]
    fn test_a_file_is_read_with_comments_and_wildcards() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("spam.txt");
        std::fs::write(
            &path,
            "# Referrer spam list\n\nspam.example\n*.wild.example\n.dotted.example\n  padded.example  \n",
        )
        .unwrap();
        let l = ReferrerBlocklist::load(&["inline.example".to_string()], Some(&path)).unwrap();
        assert_eq!(l.len(), 5);
        for host in ["spam", "wild", "sub.wild", "dotted", "padded", "inline"] {
            assert!(l.blocks(&format!("https://{host}.example/")), "{host}");
        }

        std::fs::write(&path, "fine.example\nnot a host\n").unwrap();
        let err = ReferrerBlocklist::load(&[], Some(&path)).unwrap_err();
        assert!(err.contains("line 2"), "{err}");
        assert!(err.contains("\"not a host\""), "{err}");

        let err = ReferrerBlocklist::load(&[], Some(&dir.path().join("absent.txt"))).unwrap_err();
        assert!(err.contains("cannot be read"), "{err}");
    }

    #[test]
    fn test_drops_are_counted() {
        let l = list(&["spam.example"]);
        l.record();
        l.record();
        assert_eq!(l.blocked(), 2);
    }
}
