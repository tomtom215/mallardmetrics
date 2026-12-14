# Tracking Script

```html
<script defer
        src="https://analytics.example.com/mallard.js"
        data-domain="example.com"></script>
```

The script is served at `/mallard.js`, and at `/js/script.js` for sites moving from
Plausible. It is about 4 KB gzipped, unminified, and browsers cache it for an hour.
The source is
[`tracking/script.js`](https://github.com/tomtom215/mallardmetrics/blob/main/tracking/script.js).
It sets no cookies and writes nothing to browser storage.

## Attributes

| Attribute | Default | Effect |
|---|---|---|
| `data-domain` | required | The site ID events are stored under. |
| `data-api` | `<script origin>/api/event` | Where to send events, for a proxied path. |
| `data-exclude` | none | Comma-separated paths to skip. `*` is a wildcard: `/admin/*,/preview/*`. |
| `data-include-local` | `false` | Also send from `localhost`, `file:` and private addresses. |
| `data-honor-dnt` | `false` | Send nothing when the browser asks for Do Not Track or Global Privacy Control. |
| `data-hash` | `false` | For hash-based routers: `#/pricing` is the page `/pricing`. `#section` is not a page. |
| `data-outbound` | `false` | Record clicks on links to other hosts as `Outbound Link: Click`. |
| `data-downloads` | `false` | Record clicks on file links as `File Download`. |
| `data-download-ext` | common formats | Which extensions are downloads: `pdf,zip,csv`. |
| `data-link-query` | `false` | Keep the query string and fragment of clicked links. They can carry tokens or email addresses, so they are dropped by default. |

Outbound and download events carry the link in the custom property `url`. Middle
clicks count.

## What is sent

| Field | Content |
|---|---|
| `d` | `data-domain` |
| `n` | The event name: `pageview`, or your own |
| `u` | The page address. The server keeps the path and the `utm_*` tags, and drops the rest of the query. |
| `r` | The referrer, only when it is another host, and only until the first in-page navigation |
| `w` | The width of the browser window |
| `p`, `ra`, `rc` | Custom properties, revenue amount and currency, if you send them |

The server also reads the `User-Agent` and client-hint headers for the browser and
system names. See [Privacy and GDPR](privacy-gdpr.md#what-is-stored).

## When a pageview is counted

- When the page loads.
- When `history.pushState` or the back and forward buttons change the path or query.
- When `history.replaceState` changes the **path**. Changing only the query with
  `replaceState` is not a pageview: routers use it to tidy up the address.
- When a page comes back from the browser's back/forward cache.
- For a prerendered page, when the visitor actually opens it.

A second copy of the script with the same site and endpoint does nothing.

## Custom events

```javascript
mallard('signup');

mallard('purchase', {
  props: { plan: 'pro', coupon: 'SAVE20' },
  revenue: 99.0,
  currency: 'USD',
  callback: (result) => console.log(result.status),
});
```

| Option | Effect |
|---|---|
| `props` | An object of custom properties, at most 4096 bytes as JSON. |
| `revenue`, `currency` | An amount and a three-letter ISO 4217 code. |
| `url`, `referrer` | Replace the recorded address or referrer. |
| `callback` | Always called once. `{status: 202}` is the server's answer, `{status: 0}` a network failure, `{status: 0, ignored: true}` an event that was not sent (opt-out, excluded path, local address). |

Custom events appear under **Goals** with a conversion rate.

To call `mallard()` before the script has loaded, add this first; the calls are
replayed:

```html
<script>
  window.mallard = window.mallard || function () {
    (window.mallard.q = window.mallard.q || []).push(arguments);
  };
</script>
```

With a tag manager, the script finds its settings on the first
`script[data-domain]` on the page.

## Leaving yourself out

Run this once in your own browser:

```javascript
localStorage.setItem('mallard_ignore', 'true');
```

That key is the only thing the script reads from browser storage.

## How events are sent

The script uses `fetch` with `keepalive`, so a request finishes even when the visitor
leaves the page. It sends no cookies and labels the body `text/plain`, so the browser
does not ask the server for permission first (a CORS preflight). In browsers without
`keepalive` it uses `navigator.sendBeacon`, except for calls with a `callback`.

Events are not retried. One sent while the server is down is lost.

## Without JavaScript

Any client can post events; see [Event Ingestion](api-reference/ingestion.md). Send a
browser-like `User-Agent`, or the event is treated as a bot and dropped. For HTML
email there is an image:

```html
<img src="https://analytics.example.com/api/event?d=example.com&n=email_open&u=https%3A%2F%2Fexample.com%2Fnewsletter" width="1" height="1" alt="">
```
