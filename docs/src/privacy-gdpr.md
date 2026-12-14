# Privacy and GDPR

What Mallard Metrics processes and stores, what the privacy settings cost you, and what
remains your job. This is a description of the software, not legal advice. Whoever runs an
instance is responsible for it under data-protection law.

## What is stored

Per event ([schema](data-management.md#schema)):

| Stored | Note |
|---|---|
| Site, time, event name | |
| Path of the page | Not the query string. `/users/jane` is stored as it is: keep personal data out of paths. |
| Referrer address | With its query string, unless `strip_referrer_query` is on |
| `utm_*` tags | |
| Browser, system, versions, device type, window width | Read from request headers. The full User-Agent is not stored. |
| Country, region, city | Only with a location database |
| Custom properties, revenue | Whatever your pages send |
| Visitor ID | See below |

**Not stored:** IP addresses, the full User-Agent, cookies. The address is held in memory
while a request is answered, for the visitor ID, the location and the datacenter filter,
and for some minutes as a key of the rate limits. It is never written to disk or to the
log. Failed and successful **dashboard logins** log the first part of the address
(`203.0.113.x`).

The tracking script sets no cookies and writes nothing to the browser. It reads one
`localStorage` key, `mallard_ignore`, with which you can exclude your own browser.

Apart from webhooks you configure yourself, the server sends no data anywhere. It
downloads the `behavioral` extension once.

## The visitor ID

```
salt       = HMAC-SHA256(MALLARD_SECRET, random bytes of the current period)
visitor_id = HMAC-SHA256(salt, site | IP address | User-Agent)
```

The random bytes are made at the first event of each period and kept in memory and in
`data_dir/salt.json`. The next period overwrites them. They are in no backup.

- **Within a period** the same address and browser get the same ID on the same site.
  Somebody with the secret, `salt.json`, an address and a User-Agent can compute it.
- **After the period** nobody can, not even with the secret. (Recovering deleted bytes
  from the disk, or from a copy of the whole disk made during the period, is the
  exception.)
- The same person has unrelated IDs on two sites of one instance.
- Two people behind one address with the same browser share an ID.

The ID is **pseudonymous, not anonymous**. The GDPR applies to the stored events.

### Salt rotation

`visitor_salt_rotation_days` is the length of a period. Periods begin at midnight UTC.

| Days | Effect |
|---|---|
| `1` (default) | Most private. "Unique visitors" over a week counts a daily visitor seven times. Retention is 0 after the first week. A visit across midnight is two visits. |
| `7`, `30` | People are recognised for that long, and can be linked to their address for that long. State it in your privacy notice. |

## GDPR mode

`gdpr_mode = true` turns on these, which can also be set one by one:

| Setting | Stored instead |
|---|---|
| `strip_referrer_query` | Referrers without query string and fragment |
| `round_timestamps` | The hour |
| `suppress_browser_version`, `suppress_os_version` | Names without versions |
| `suppress_screen_size` | Neither window width nor device type |
| `geoip_precision = "country"` | No region or city |

**What it costs.** With rounded times the order of events is lost. Visits, bounce rate,
duration, entry and exit pages, funnels, sequences and flow are unavailable, and realtime
covers the time since the hour began. If you need them, set the other four and leave
`round_timestamps` off.

`suppress_visitor_id` is not included. It gives every event a random ID, so visitors can
no longer be counted at all.

These settings affect new events only. The server warns if `gdpr_mode` is on and
`retention_days` is 0.

## Erasure

[`DELETE /api/gdpr/erase`](api-reference/stats.md#delete-apigdprerase) deletes one site's
events for a range of days.

- It cannot delete **one person's** events: the IDs cannot be matched to a name. Say so in
  your privacy notice.
- Only the answer `200` with `"status": "erased"` means everything is gone. After
  `"partial"`, repeat it.
- It does not touch backups. Delete the ones that contain the data, or let them expire.

For routine deletion set `retention_days`.

## Logs

The bundled Caddy configuration removes addresses, headers and query strings from its
logs. Other proxies, a CDN and your hosting provider usually log addresses; that is yours
to configure.

## Your obligations

If you have visitors from the EU or EEA:

- IP addresses are personal data (Court of Justice of the EU, *Breyer*, C-582/14), also
  when they are only held briefly.
- You need a legal basis (GDPR Art. 6). For statistics about your own site that is often
  legitimate interests (Art. 6(1)(f)), which requires a written balancing test. Consent is
  the alternative.
- You need a privacy notice (Art. 13) that says what is stored, why, for how long, and how
  to object.
- Analytics usually belongs in your record of processing (Art. 30).
- Consent for storing or reading data on the device (ePrivacy Directive, Art. 5(3)): the
  script stores nothing and reads one opt-out key. Whether that needs consent is judged
  differently by national authorities. Ask a lawyer.

Other laws, such as California's CCPA, also treat IP addresses and identifiers like the
visitor ID as personal information.

## Checklist

- [ ] Choose `visitor_salt_rotation_days` and `retention_days`, and write down why.
- [ ] Decide about `gdpr_mode` or its individual settings.
- [ ] Keep personal data out of paths, referrers and custom properties.
- [ ] Publish a privacy notice and document your legal basis.
- [ ] Check what your proxy and hosting provider log.
- [ ] Decide how long backups are kept.
