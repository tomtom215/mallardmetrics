# Metric Definitions

The figures below are for these twelve events. All times are UTC.

| Visitor | Time | Event | Path |
|---|---|---|---|
| v1 | Mon 09:00 | pageview | `/` |
| v1 | Mon 09:05 | pageview | `/pricing` |
| v1 | Mon 09:10 | `signup` | `/pricing` |
| v1 | Mon 14:00 | pageview | `/pricing` |
| v2 | Mon 10:00 | pageview | `/blog` |
| v2 | Mon 10:02 | `click` | `/blog` |
| v3 | Mon 11:00 | pageview | `/` |
| v3 | Mon 11:20 | pageview | `/pricing` |
| v3 | Mon 11:55 | pageview | `/checkout` |
| v4 | Mon 12:00 | `newsletter` | `/blog` |
| v1 | Tue 09:00 | pageview | `/` |
| v1 | Tue 09:03 | pageview | `/pricing` |

With the default settings v1 would have a different ID on Tuesday and count as a fifth
visitor.

## Visitors, pageviews, events

- **Unique visitors**: different visitor IDs, over all events. Here 4. IDs change every
  `visitor_salt_rotation_days` (default 1), so over several days one person counts once
  per period.
- **Pageviews**: events named `pageview`. Here 9.
- **Events**: all of them. Here 12.
- **Views per visitor**: 9 / 4 = 2.25.

## Visits

A visit (the API says session) is a run of one visitor's events without a pause longer
than `session_window_minutes` (default 30). It counts only if it contains a pageview.

| Visit | Events | Pageviews | Duration |
|---|---|---|---|
| A: v1 09:00 to 09:10 | 3 | 2 | 600 s |
| B: v1 14:00 | 1 | 1 | 0 s |
| C: v2 10:00 to 10:02 | 2 | 1 | 120 s |
| D: v3 11:00 to 11:20 | 2 | 2 | 1200 s |
| E: v3 11:55, after a pause of 35 minutes | 1 | 1 | 0 s |
| F: v1 on Tuesday | 2 | 2 | 180 s |

v4 has no pageview, so no visit. There are 6 visits.

A visit that crosses the start or end of the requested range is cut there. With daily
IDs, a visit that crosses midnight UTC is two visits.

- **Visit duration**: last event minus first, averaged over visits: 2100 / 6 = 350 s. A
  visit with one event lasts 0 s.
- **Views per visit**: 9 / 6 = 1.5.

### Bounce rate

The share of visits whose only event is one pageview: B and E, so 2 / 6 = 0.33. A custom
event makes it not a bounce, except `Scroll Depth` and `Engagement` from the
[extras script](extras.md), which are sent without the visitor doing anything.

### Entry and exit pages

The first and the last pageview of each visit. `/` is the entry page of A, D and F: 3
entrances.

## Sources

The browser names a referrer only on the first page of a visit. So every event of a
visit is credited with the referrer and `utm_*` tags of the **first** event in that visit
that has any. They are taken together: a visitor who arrives from Google and later in the
same visit opens a newsletter link counts for Google, without the newsletter's tags. A
visit that began the day before the range keeps its source. When timestamps are rounded
there are no visits, and the visitor's first source in the range is used.

A referrer on the site itself is not a source. Known sites and apps get a name: `Google`
for `google.de` and the Google app on Android, `ChatGPT` for `chatgpt.com`. Others are
shown as their host. `(unknown)` means no referrer: typed addresses, bookmarks, most mail
programs.

### Channels

A channel groups visits by how they arrived. "Source" is the `utm_source` tag here, or the
referrer if there is no tag. A tag may be a name, a host or a usual short form: `Facebook`,
`facebook.com` and `fb` are the same. The first matching row applies:

| Channel | Condition |
|---|---|
| Paid Search, Paid Social, Paid Other | `utm_medium` is `cpc`, `ppc`, `cpm`, `cpv`, `display`, `banner`, `retargeting` or starts with `paid` |
| Email | `utm_medium` is `email`, `e-mail` or `newsletter`, or the source is a webmail service, `email` or `newsletter` |
| Affiliates | `utm_medium` is `affiliate` |
| AI Assistants | The source is ChatGPT, Claude, Perplexity, Gemini, Copilot, DeepSeek, Mistral or Grok |
| Organic Search | The source is a search engine |
| Organic Social | The source is a social network, or `utm_medium` is `social` |
| Campaigns | Any other visit with a `utm_source`, `utm_medium` or `utm_campaign` |
| Referral | Any other referrer |
| Direct | Nothing known |

`utm_source` is used before the referrer. The lists of sites are in
[`src/ingest/referrer.rs`](https://github.com/tomtom215/mallardmetrics/blob/main/src/ingest/referrer.rs).

## Filters

With a filter, visitors, pageviews and events count the **matching events**. Visits,
bounce rate, duration and entry and exit pages cover the **whole** of every visit that
has at least one matching event.

`pages==/pricing` on the example keeps visits A, B, D and F: 4 visits, 25% bounce rate,
495 s, 1.75 views per visit. Pageviews are 4, the views of `/pricing`.

A filter on a source, channel, referrer or campaign matches every event of the visit, so
both kinds of figure cover whole visits.

A [share link](share-links.md#what-a-segment-hides) limited to a segment is different: it
removes everything that does not match.

## Funnels

How many visitors did the steps in order within the window (default 1 day, counted from
the first step). Each row counts the visitors who got **at least** that far.

`page:/pricing` then `page:/checkout`: 2 visitors, then 1. v3 took 35 minutes, so with a
window of 10 minutes the second step is 0.

## Sequences

How many visitors did the steps in order at all, with no time limit. `page:/` then
`page:/pricing`: 2 of 4 visitors, 3 times in total.

## Flow

Where visitors went next from a page, or came from. Only pageviews count and reloads are
ignored. Every visitor counts once, at their first visit to the page. `share` is relative
to all visitors who saw the page; the rest left there.

## Retention

Visitors are grouped by the week they were first seen. Each following week shows how many
came back. Weeks start on Monday.

This needs IDs that live long enough: for *N* weeks, `visitor_salt_rotation_days` must be
at least (*N* - 1) x 7. With the default of 1 every later week is 0.

"First seen" looks back `visitor_salt_rotation_days` before the start of the report. A
visitor whose earlier visit is older than that counts as new.

## Periods

`7d`, `30d` and `90d` are that many days including today. `12mo` is the twelve months
ending today. Days start at midnight UTC.

## When a figure is missing

Visit figures, entry and exit pages, funnels, sequences and flow are unavailable while
`round_timestamps` is on (`gdpr_mode` turns it on), because events within an hour can no
longer be put in order. Realtime then covers the time since the hour began, and a single
day that is still in progress is not compared with an earlier one. Counts, sources, goals,
revenue and retention still work.
Funnels, retention, sequences and flow also need the `behavioral` extension.
