# Tracker Extras

`/mallard-extras.js` is an optional second script, about 2 KB gzipped. Load it after
the main tracker and turn on what you want. With no attribute set it does nothing.

```html
<script defer src="https://analytics.example.com/mallard.js" data-domain="example.com"></script>
<script defer src="https://analytics.example.com/mallard-extras.js"
        data-scroll="true"
        data-engagement="true"
        data-forms="true"
        data-404-selector="#not-found"></script>
```

| Attribute | Event | Property |
|---|---|---|
| `data-scroll="true"` | `Scroll Depth` | `depth`: the deepest of 25, 50, 75 or 100 percent reached |
| `data-engagement="true"` | `Engagement` | `engaged_ms`: time the page was visible and focused |
| `data-forms="true"` | `Form Submit` | `form`: the form's `id`, or its `name`, at most 64 characters |
| `data-404-selector`, `data-404-title` | `404` | none; the path is on the event |

It sends through the main tracker, so `data-exclude`, `data-honor-dnt`, the
`mallard_ignore` opt-out and the rest apply. Set those on the main tag. Without the
main tracker it sends nothing. It stores nothing in the browser.

## Details

- **Scroll depth** is sent once per page view, when the page is first hidden or left.
  A page that fits in the window counts as 100 percent. Below 25 percent nothing is sent.
- **Engagement** is sent at the same moment, once, between 1 second and 30 minutes.
  Time after a visitor switches tabs and comes back is not counted.
- **404** is a guess you configure: a script cannot see the page's HTTP status. The
  event is sent when an element matches the selector, or the page title contains
  `data-404-title`, 300 ms after the page or route loads.
- **Form Submit** never reads field names or values. Forms with a password field, and
  forms submitted with `form.submit()` from code, are not reported.

## Effect on your numbers

- `Scroll Depth` and `Engagement` do not end a [bounce](metric-definitions.md#bounce-rate),
  because the visitor did nothing. `404` and `Form Submit` do.
- Visit duration gets longer, because these events mark when the visitor left.
- All four appear in the goals list, and they count towards the rate limits.
