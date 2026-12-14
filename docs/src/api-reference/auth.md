# Authentication API

The dashboard uses a session cookie. Scripts use API keys.

## Passwords and sessions

### `POST /api/auth/setup`

Sets the first admin password and signs you in. Works only while no password exists.

```bash
curl -i http://localhost:8000/api/auth/setup \
  -H 'Content-Type: application/json' -d '{"password": "a-long-enough-password"}'
# set-cookie: mm_session=...; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400
# {"status":"ok"}
```

| Status | Meaning |
|---|---|
| 400 | Fewer than 12 characters, or a very common password. |
| 403 | `dashboard_origin` is set and the request came from another origin. |
| 409 | A password already exists. |
| 429 | Too many attempts from this address. |
| 500 | `admin.json` could not be written. Nothing was set. |

### `POST /api/auth/login`

Same body and answer as setup.

| Status | Meaning |
|---|---|
| 400 | No password has been set yet. |
| 401 | Wrong password. |
| 403 | As above. |
| 429 | Locked out. `Retry-After` says for how many seconds. |
| 503 | Four password checks are already running. This attempt is not counted. |

After `max_login_attempts` wrong passwords (default 5) the address is locked out for
`login_lockout_secs` (default 300). A correct one resets the count.

The cookie is also marked `Secure` when `secure_cookies` is on or `dashboard_origin`
starts with `https://`. Sessions are kept in memory, so a restart signs everyone out.

### `POST /api/auth/logout`

Ends the session. Answers `200 {"status":"logged_out"}`, also without a session.

### `GET /api/auth/status`

```json
{"setup_required": false, "authenticated": true}
```

While `setup_required` is true, `authenticated` is true for everyone, because reports
are open.

## API keys

A key with scope `ReadOnly` can read every report of every site. A key with scope
`Admin` can do everything. All three routes need admin access. The dashboard's **API
keys** button does the same.

### `POST /api/keys`

```bash
curl http://localhost:8000/api/keys \
  -H 'Authorization: Bearer mm_<admin key>' -H 'Content-Type: application/json' \
  -d '{"name": "nightly report", "scope": "ReadOnly"}'
# 201 {"key":"mm_e09d...","key_hash":"426d...","name":"nightly report","scope":"ReadOnly"}
```

The key is shown only here; the server keeps a hash. `name` is 1 to 128 bytes and `scope`
is exactly `ReadOnly` or `Admin`.

### `GET /api/keys`

Lists `key_hash`, `name`, `scope`, `created_at` and `revoked`. A revoked key disappears
from the list within about a minute.

### `DELETE /api/keys/{key_hash}`

Revokes a key at once: `200 {"status":"revoked"}`, or `404`.

### Using a key

```bash
curl "https://analytics.example.com/api/stats/main?site_id=example.com&period=30d" \
  -H "Authorization: Bearer mm_..."
```

`X-API-Key: mm_...` works too.
