//! Where a visit came from: referrer hosts mapped to names and channels.

/// The kind of place a source is. Decides the channel a visit belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Search,
    Social,
    Ai,
    Email,
    Other,
}

/// Known sources: host (or Android package), display name, kind.
///
/// A host also covers its subdomains, and the longest match wins, so
/// `gemini.google.com` is Gemini and `www.google.com` is Google.
const SOURCES: &[(&str, &str, Kind)] = &[
    ("bing.com", "Bing", Kind::Search),
    ("yahoo.com", "Yahoo", Kind::Search),
    ("yahoo.co.jp", "Yahoo", Kind::Search),
    ("duckduckgo.com", "DuckDuckGo", Kind::Search),
    ("ecosia.org", "Ecosia", Kind::Search),
    ("startpage.com", "Startpage", Kind::Search),
    ("brave.com", "Brave Search", Kind::Search),
    ("kagi.com", "Kagi", Kind::Search),
    ("qwant.com", "Qwant", Kind::Search),
    ("baidu.com", "Baidu", Kind::Search),
    ("naver.com", "Naver", Kind::Search),
    ("seznam.cz", "Seznam", Kind::Search),
    (
        "com.google.android.googlequicksearchbox",
        "Google",
        Kind::Search,
    ),
    ("news.google.com", "Google News", Kind::Other),
    ("chatgpt.com", "ChatGPT", Kind::Ai),
    ("chat.openai.com", "ChatGPT", Kind::Ai),
    ("claude.ai", "Claude", Kind::Ai),
    ("perplexity.ai", "Perplexity", Kind::Ai),
    ("gemini.google.com", "Gemini", Kind::Ai),
    ("copilot.microsoft.com", "Copilot", Kind::Ai),
    ("chat.deepseek.com", "DeepSeek", Kind::Ai),
    ("chat.mistral.ai", "Mistral", Kind::Ai),
    ("grok.com", "Grok", Kind::Ai),
    ("t.co", "Twitter", Kind::Social),
    ("twitter.com", "Twitter", Kind::Social),
    ("x.com", "Twitter", Kind::Social),
    ("facebook.com", "Facebook", Kind::Social),
    ("fb.com", "Facebook", Kind::Social),
    ("com.facebook.katana", "Facebook", Kind::Social),
    ("instagram.com", "Instagram", Kind::Social),
    ("threads.net", "Threads", Kind::Social),
    ("threads.com", "Threads", Kind::Social),
    ("linkedin.com", "LinkedIn", Kind::Social),
    ("lnkd.in", "LinkedIn", Kind::Social),
    ("com.linkedin.android", "LinkedIn", Kind::Social),
    ("reddit.com", "Reddit", Kind::Social),
    ("com.reddit.frontpage", "Reddit", Kind::Social),
    ("news.ycombinator.com", "Hacker News", Kind::Social),
    ("lobste.rs", "Lobsters", Kind::Social),
    ("youtube.com", "YouTube", Kind::Social),
    ("youtu.be", "YouTube", Kind::Social),
    ("pinterest.com", "Pinterest", Kind::Social),
    ("tiktok.com", "TikTok", Kind::Social),
    ("mastodon.social", "Mastodon", Kind::Social),
    ("bsky.app", "Bluesky", Kind::Social),
    ("org.telegram.messenger", "Telegram", Kind::Social),
    ("mail.google.com", "Gmail", Kind::Email),
    ("com.google.android.gm", "Gmail", Kind::Email),
    ("outlook.live.com", "Outlook", Kind::Email),
    ("outlook.office.com", "Outlook", Kind::Email),
    ("mail.yahoo.com", "Yahoo Mail", Kind::Email),
    ("github.com", "GitHub", Kind::Other),
    ("gitlab.com", "GitLab", Kind::Other),
    ("substack.com", "Substack", Kind::Other),
    ("medium.com", "Medium", Kind::Other),
    ("stackoverflow.com", "Stack Overflow", Kind::Other),
    ("com.slack", "Slack", Kind::Other),
];

/// Search engines with one host per country (`google.de`, `google.co.uk`).
const COUNTRY_HOSTS: &[(&str, &str)] = &[("google", "Google"), ("yandex", "Yandex")];

/// What people write in `utm_source` besides a source's name or host.
const TAG_ALIASES: &[(&str, Kind)] = &[
    ("google.com", Kind::Search),
    ("googleads", Kind::Search),
    ("google-ads", Kind::Search),
    ("google_ads", Kind::Search),
    ("adwords", Kind::Search),
    ("bingads", Kind::Search),
    ("yandex.ru", Kind::Search),
    ("yandex.com", Kind::Search),
    ("openai", Kind::Ai),
    ("openai.com", Kind::Ai),
    ("fb", Kind::Social),
    ("ig", Kind::Social),
    ("x", Kind::Social),
    ("email", Kind::Email),
    ("e-mail", Kind::Email),
    ("newsletter", Kind::Email),
];

/// Every spelling of a known source, lowercase, with its kind: its name, its hosts
/// and the `TAG_ALIASES`. For building the channel expression.
pub fn source_spellings() -> impl Iterator<Item = (String, Kind)> {
    let sources = SOURCES
        .iter()
        .flat_map(|(host, name, kind)| [(*host, *kind), (*name, *kind)]);
    let countries = COUNTRY_HOSTS.iter().map(|(_, name)| (*name, Kind::Search));
    sources
        .chain(countries)
        .chain(TAG_ALIASES.iter().copied())
        .map(|(spelling, kind)| (spelling.to_lowercase(), kind))
}

/// The name of the site or app a referrer points at, or `None` when there is
/// none: an empty or malformed referrer, or the tracked site itself.
pub fn source(referrer: &str, site_id: &str) -> Option<String> {
    let host = host(referrer)?;
    let own = site_id.split(':').next().unwrap_or(site_id);
    if host.eq_ignore_ascii_case(own.strip_prefix("www.").unwrap_or(own)) {
        return None;
    }
    let known = SOURCES
        .iter()
        .filter(|(domain, _, _)| {
            host == *domain
                || host
                    .strip_suffix(domain)
                    .is_some_and(|rest| rest.ends_with('.'))
        })
        .max_by_key(|(domain, _, _)| domain.len())
        .map(|(_, name, _)| *name);
    Some(
        known
            .or_else(|| country_host(&host))
            .map_or(host, str::to_string),
    )
}

/// `google.de`, `google.com.br`, `images.google.co.uk`; not `google.evil.example`.
fn country_host(host: &str) -> Option<&'static str> {
    let labels: Vec<&str> = host.split('.').collect();
    COUNTRY_HOSTS.iter().find_map(|(brand, name)| {
        let at = labels.iter().position(|label| label == brand)?;
        let country = |label: &str| label.len() == 2;
        match labels[at + 1..] {
            [tld] if tld == "com" || country(tld) => Some(*name),
            ["co" | "com", tld] if country(tld) => Some(*name),
            _ => None,
        }
    })
}

/// The host of a referrer, lowercased and without `www.`; for an Android app
/// (`android-app://com.example/`), its package.
///
/// Only characters a host can contain are accepted. The value is shown in
/// reports, and the referrer is whatever the sender wrote.
pub(super) fn host(referrer: &str) -> Option<String> {
    let rest = referrer.split_once("://").map_or(referrer, |(_, r)| r);
    let authority = rest.split(['/', '?', '#']).next()?;
    let host = authority.rsplit('@').next()?.split(':').next()?.trim();
    let valid = host.len() <= 253
        && host.contains('.')
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'));
    let host = host.to_ascii_lowercase();
    valid.then(|| host.strip_prefix("www.").map(String::from).unwrap_or(host))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn from(referrer: &str) -> Option<String> {
        source(referrer, "a.com")
    }

    #[test]
    fn test_known_hosts_and_their_subdomains_are_named() {
        for (referrer, name) in [
            ("https://www.google.com/search?q=x", "Google"),
            ("https://www.google.de/", "Google"),
            ("https://google.co.uk", "Google"),
            ("https://images.google.com.br/x", "Google"),
            ("https://news.google.com/", "Google News"),
            ("https://gemini.google.com/app", "Gemini"),
            ("https://mail.google.com/", "Gmail"),
            ("https://old.reddit.com/r/rust", "Reddit"),
            ("https://t.co/abc", "Twitter"),
            ("https://chatgpt.com/", "ChatGPT"),
            ("android-app://com.google.android.gm/", "Gmail"),
            ("http://yandex.ru:80/search", "Yandex"),
        ] {
            assert_eq!(from(referrer).as_deref(), Some(name), "{referrer}");
        }
    }

    #[test]
    fn test_lookalikes_keep_their_own_name() {
        for host in [
            "evilgoogle.com",
            "google.phishing.example",
            "google.evil.com",
            "not-t.co",
        ] {
            assert_eq!(from(&format!("https://{host}/")).as_deref(), Some(host));
        }
    }

    #[test]
    fn test_the_site_itself_is_not_a_source() {
        assert_eq!(from("https://a.com/prev"), None);
        assert_eq!(from("https://www.a.com/prev"), None);
        assert_eq!(source("https://a.com/", "www.a.com"), None);
        assert_eq!(source("http://a.com:8080/", "a.com:8080"), None);
        assert_eq!(from("https://blog.a.com/").as_deref(), Some("blog.a.com"));
    }

    #[test]
    fn test_text_that_is_not_a_host_is_not_a_source() {
        for referrer in [
            "",
            "https://",
            "https://evil\u{202e}gnp.example/",
            "https://a\u{7}b.com/",
            "just words",
            "about:blank",
        ] {
            assert_eq!(from(referrer), None, "{referrer:?}");
        }
        assert_eq!(from(&format!("https://{}.com/", "a".repeat(300))), None);
    }
}
