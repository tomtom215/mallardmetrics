# Event Ingestion

## `POST /api/event`

Records one event. No credentials are needed.

```json
{
  "d": "example.com",
  "n": "purchase",
  "u": "https://example.com/pricing?utm_source=newsletter",
  "r": "https://www.google.com/",
  "w": 1920,
  "p": "{\"plan\": \"pro\"}",
  "ra": 99.00,
  "rc": "USD"
}
```

| Field | Required | Meaning and limits |
|---|---|---|
| `d` | yes | Site ID, 1 to 256 characters: letters, digits, `.`, `-`, `_`, `:`. |
| `n` | yes | Event name, at most 256 bytes. `pageview` is special. |
| `u` | yes | Page address, at most 2048 bytes. Only the path is stored; `utm_*` tags are read first. |
| `r` | no | Referrer, at most 2048 bytes. |
| `w` | no | Window width, a whole number. |
| `p` | no | Custom properties: a JSON object **as a string**, at most 4096 bytes. Text that is not an object is dropped and the event is kept. |
| `ra` | no | Revenue, up to 9,999,999,999.99 either way. Anything else is dropped and the event is kept. |
| `rc` | no | Three-letter currency code. An invalid one is dropped. |

The body is read as JSON whatever its `Content-Type`, so a browser can send it as
`text/plain` without a CORS preflight.

`202` means the event is in memory. It is written to the database within about a second
([`commit_interval_ms`](../configuration.md#receiving-events)), and from then on it
survives a crash and appears in reports.

### Errors

| Status | Cause, in the order checked |
|---|---|
| 413 | The body is larger than 64 KB. |
| 400 | The body is not valid JSON. |
| 422 | A required field is missing or a field has the wrong type. |
| 403 | `site_ids` is set and the `Origin` header names another site. |
| 400 | A field is empty, too long, or `d` has invalid characters. |
| 403 | `site_ids` is set and `d` is not in it. |
| 429 | The client's rate limit, then the site's. With `Retry-After: 1`. |
| 202 | A bot, or an address in a listed datacenter. **The event is dropped.** |
| 503 | The memory buffer is full because the database cannot be written, or the server is stopping. |

A request without an `Origin` header, such as one from a script, skips that check. An
`Origin` matches by host, with or without a port.

### From a server

```bash
curl https://analytics.example.com/api/event \
  -H 'User-Agent: Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0 Safari/537.36' \
  -d '{"d":"example.com","n":"signup","u":"https://example.com/signup"}'
```

Without a browser-like User-Agent the event is dropped as a bot. The visitor ID is made
from the address and User-Agent of *this* request, so events your server sends with one
User-Agent all count as one visitor.

## `GET /api/event`

An image for places without JavaScript. It takes `d`, `u`, `n` (default `pageview`), `r`
and `w` as query parameters, not revenue or properties. The answer is always a
transparent 1x1 GIF with status `200`, even when nothing was recorded.

```html
<img src="https://analytics.example.com/api/event?d=example.com&u=https%3A%2F%2Fexample.com%2Fnewsletter" width="1" height="1" alt="">
```

## `HEAD /api/event`

Answers like the image and records nothing, so link checkers are not counted.
