# Share Links and Saved Segments

A share link shows one site's dashboard, read-only, to anyone who has the link. It can be
limited to a saved segment and to a number of days, and revoked at any time.

## Using share links

Open **Share links** in the dashboard, give the link a label and choose **Create link**.
It is shown once:

```
https://analytics.example.com/#share=ms_1f0c...
```

The server stores only a hash, so a lost link cannot be shown again; make a new one.

The person who opens it sees every report for that site, can change the dates and can add
filters. There is no site menu, no export, and no access to keys, segments or settings.

## What a holder of the link can see

- Every report for the link's site, over any dates, including those before the link was
  made. That includes custom event names, **custom property values**, referrers and
  revenue.
- **Single visitors.** By combining filters a holder can narrow a report down to one
  visitor and see that visitor's pages, browser and country. Give a link only to people
  you would show the dashboard to.

A holder cannot name another site (`403`), widen the link's segment, export data, or use
the token as an API key.

## What a segment hides

In your own dashboard a filter keeps whole visits: `pages==/pricing` still shows how long
those visits lasted and where they ended. On a share link, everything outside the segment
is **removed first**. With the segment `pages==/pricing`, a visit to three pages shows as a
visit to one, and the other two pages appear nowhere.

That includes where a visit came from. If it began on a page outside the segment, its
source, referrer and `utm_*` tags show as `(unknown)` and its channel as `Direct`. Only a
segment made of nothing but sources, channels, referrers or `utm_*` tags selects whole
visits, with their source.

The segment is copied when the link is made. Editing or deleting it later does not change
existing links.

## How the token is protected

- It is 256 random bits. Guessing is limited to 5 wrong tokens per second and address.
- It sits after the `#` in the address, a part browsers never send. The dashboard sends
  it in the `X-Share-Token` header. So it is in no server or proxy log and in no
  `Referer`. A proxy that logs request *headers* would record it; the bundled Caddy
  configuration does not.
- It is in the browser history of everyone who opened the link, and in the chat or mail
  you sent it with. Use HTTPS, and revoke a link that went too far.
- Nobody can be told apart: "last used" says when, not who.
- A page with a script-injection bug on the dashboard's own address could read it.

Wrong, expired and revoked tokens all get the same answer.

## Expiry and revocation

- Expiry is 1 to 730 days, or never.
- Revoking works on the next request. If the change cannot be saved, the answer is `500`
  and the link may work again after a restart: revoke it again.
- Revoked and expired links stay in the list for 30 days.
- **Restoring an old backup brings revoked links back.** Check the list after a restore.
- Links are stored in `data_dir/share_links.json`, readable only by the server's user. A
  damaged file is moved aside and no link works; a file that cannot be read stops startup.

## Limits

| What | Limit |
|---|---|
| Active links | 100 |
| Requests per link | 30 per second |
| Requests over all links | 120 per second |
| Segments | 50 per site, 500 in total |
| Filters in a segment | 8 |

## Saved segments

A segment is a named set of [filters](api-reference/stats.md#filters) for one site. Set
filters in the dashboard, then save them under **Segments**. The **Segment** menu applies
one. Anyone who can read the reports can list segments; only an admin can change them.

## Share link API

The first three routes need admin access.

### `POST /api/share-links`

```bash
curl https://analytics.example.com/api/share-links \
  -H "Authorization: Bearer mm_..." -H 'Content-Type: application/json' \
  -d '{"label":"Board report","site_id":"example.com","segment_id":"3f9c...","expires_in_days":30}'
```

`segment_id` and `expires_in_days` are optional. The label is 1 to 128 characters and is
never shown to viewers. The answer is `201`:

```json
{
  "id": "a1b2c3d4e5f6a1b2c3d4e5f6", "token": "ms_...",
  "label": "Board report", "site_id": "example.com",
  "segment": "Pricing", "filters": "pages==/pricing",
  "created_at": "2026-12-14T12:00:00Z", "expires_at": "2027-01-13T12:00:00Z",
  "last_used_at": null, "status": "active"
}
```

The token is in this answer only. The link is `https://<your server>/#share=<token>`.

### `GET /api/share-links`

All links, newest first, without the token. `status` is `active`, `expired` or `revoked`.

### `DELETE /api/share-links/{id}`

Revokes a link: `200 {"status":"revoked"}`.

### Reading with a token

```bash
curl -H 'X-Share-Token: ms_...' \
  'https://analytics.example.com/api/shared/stats/breakdown/pages?period=7d'
```

All reports under `/api/stats/` exist under `/api/shared/stats/`, except `export`. Leave
`site_id` out, or send the link's own. `site_id` and `filters` may appear once each.
`/api/shared/session` returns the link's site, segment and expiry.

## Segment API

| Method | Path | Access | Body |
|---|---|---|---|
| GET | `/api/segments?site_id=example.com` | read | `site_id` is optional |
| POST | `/api/segments` | admin | `{"site_id", "name", "filters"}` |
| POST | `/api/segments/{id}` | admin | `{"name"}`, `{"filters"}` or both |
| DELETE | `/api/segments/{id}` | admin | |

A name is 1 to 64 characters and unique per site, ignoring case (`409` if taken).
