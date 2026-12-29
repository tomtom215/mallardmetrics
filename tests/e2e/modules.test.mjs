// The dashboard modules that touch neither the DOM nor Preact: what is asked, what
// a failure means, and what the reader is told.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

// The browser resolves '/format.js' against the server; here it is a file.
const assets = new URL('../../src/dashboard/assets/', import.meta.url);
registerHooks({
  resolve: (specifier, context, next) =>
    specifier.startsWith('/') && specifier.endsWith('.js')
      ? next(new URL(`.${specifier}`, assets).href, context)
      : next(specifier, context),
  load(url, context, next) {
    return next(url, url.startsWith(assets.href) ? { ...context, format: 'module' } : context);
  },
});
const F = await import('/format.js');
const A = await import('/api.js');
const SH = await import('/share.js');
const V = await import('/view.js');

test('numbers never render undefined, NaN or null', () => {
  for (const bad of [undefined, null, NaN, Infinity, 'x']) {
    assert.equal(F.num(bad), F.DASH);
    assert.equal(F.compact(bad), F.DASH);
    assert.equal(F.pct(bad), F.DASH);
    assert.equal(F.fixed(bad), F.DASH);
    assert.equal(F.duration(bad), F.DASH);
    assert.equal(F.money(bad, 'USD'), F.DASH);
  }
  assert.equal(F.num(0), '0');
  assert.equal(F.pct(0.1234), '12.3%');
  assert.equal(F.duration(187), '3m 07s');
  assert.equal(F.duration(42), '42s');
});

test('very large numbers are compacted for cards, full elsewhere', () => {
  assert.equal(F.compact(999999), F.num(999999));
  assert.match(F.compact(1500000), /1\.5\s?M/i);
  assert.match(F.tick(25000), /25\s?K/i);
});

test('dates parse strictly and format in UTC', () => {
  assert.equal(F.parseDate('2026-02-31'), null);
  assert.equal(F.parseDate('garbage'), null);
  assert.equal(F.fmtDate('2026-10-03'), F.fmtDate('2026-10-03T00:00:00'));
  assert.match(F.fmtDate('2026-10-03'), /Oct/);
  assert.match(F.fmtDate('2026-10-03'), /2026/);
  assert.equal(F.fmtDate(undefined), F.DASH);
  assert.equal(F.hasTime('2026-10-03 14:00'), true);
  assert.equal(F.hasTime('2026-10-03'), false);
  assert.equal(F.shiftDay('2026-03-01', 1), '2026-02-28');
});

test('range presets are inclusive UTC dates', () => {
  const now = new Date('2026-10-20T03:00:00Z');
  assert.deepEqual(F.rangePreset('yesterday', now), { start: '2026-10-19', end: '2026-10-19' });
  assert.deepEqual(F.rangePreset('this-month', now), { start: '2026-10-01', end: '2026-10-20' });
  assert.deepEqual(F.rangePreset('last-month', now), { start: '2026-09-01', end: '2026-09-30' });
  assert.deepEqual(F.rangePreset('last-month', new Date('2026-01-05T00:00:00Z')), { start: '2025-12-01', end: '2025-12-31' });
});

test('custom range validation explains each rejection', () => {
  const today = '2026-10-20';
  assert.equal(F.validateRange('2026-10-01', '2026-10-20', today), null);
  assert.match(F.validateRange('', '2026-10-20', today), /both/);
  assert.match(F.validateRange('2026-10-21', '2026-10-20', today), /on or before/);
  assert.match(F.validateRange('2026-10-01', '2026-10-21', today), /future/);
  assert.match(F.validateRange('2025-01-01', '2026-10-20', today), /at most 366/);
  assert.equal(F.validateRange('2025-10-20', '2026-10-20', today), null); // exactly 366 inclusive days
  assert.match(F.validateRange('2026-13-01', '2026-10-20', today), /YYYY-MM-DD/);
});

test('filters round-trip and hostile input is dropped', () => {
  const allowed = new Set(['browsers', 'countries', 'utm-campaigns']);
  const filters = [
    { dimension: 'browsers', negated: false, value: 'Chrome' },
    { dimension: 'utm-campaigns', negated: true, value: 'spring,sale-2024' },
  ];
  assert.deepEqual(F.parseFilters(F.serializeFilters(filters), allowed), filters);
  assert.deepEqual(F.parseFilters('nope==x;browsers==Chrome;browsers==Firefox;countries!=', allowed), [filters[0]]);
  assert.deepEqual(F.parseFilters('entry-pages==/x', allowed), []);
  assert.equal(F.parseFilters('countries==' + 'x'.repeat(513), allowed).length, 0);
});

test('URL state round-trips, defaults are omitted, junk is ignored', () => {
  const allowed = new Set(['browsers']);
  const view = { siteId: 'a.example', period: '7d', startDate: '', endDate: '', compare: 'previous_period', filters: [{ dimension: 'browsers', negated: false, value: 'Chrome' }] };
  const qs = F.writeViewState(view);
  assert.deepEqual(F.readViewState(qs, allowed), { siteId: 'a.example', period: '7d', compare: 'previous_period', filters: view.filters });
  assert.equal(F.writeViewState({ siteId: 's', period: '30d', compare: 'none', filters: [] }), 'site=s');
  assert.deepEqual(F.readViewState('period=bogus&compare=sideways&start=2026-13-45&end=x', allowed), {});
  assert.equal(F.readViewState('period=today', allowed).period, 'day');
  const custom = F.readViewState('start=2026-09-01&end=2026-09-30', allowed);
  assert.equal(custom.period, 'custom');
  assert.deepEqual(F.readViewState('start=2026-09-30&end=2026-09-01', allowed), {});
});

test('periods match the server: Nd is N days including today', () => {
  const now = new Date(Date.UTC(2026, 9, 21, 15, 30));
  assert.deepEqual(F.periodRange('day', now), { start: '2026-10-21', end: '2026-10-21' });
  assert.deepEqual(F.periodRange('7d', now), { start: '2026-10-15', end: '2026-10-21' });
  assert.deepEqual(F.periodRange('30d', now), { start: '2026-09-22', end: '2026-10-21' });
  assert.deepEqual(F.periodRange('90d', now), { start: '2026-07-24', end: '2026-10-21' });
  assert.deepEqual(F.periodRange('12mo', now), { start: '2025-10-22', end: '2026-10-21' });
  // 29 February has no counterpart a year earlier.
  assert.deepEqual(F.periodRange('12mo', new Date(Date.UTC(2028, 1, 29))), { start: '2027-03-01', end: '2028-02-29' });
  for (const p of ['7d', '30d', '90d']) {
    const r = F.periodRange(p, now);
    assert.equal(Math.round((F.parseDate(r.end) - F.parseDate(r.start)) / 86400000) + 1, F.periodDays(p));
  }
});

test('retention cells are never a false zero', () => {
  const row = { complete_weeks: 2, retention_rates: [1, 0.4, 0, 0] };
  assert.equal(F.retentionCellState(row, 0, true), 'value');
  assert.equal(F.retentionCellState(row, 1, true), 'value');
  assert.equal(F.retentionCellState(row, 2, true), 'pending', 'the first unfinished week is not a measurement');
  assert.equal(F.retentionCellState(row, 3, true), 'pending');
  assert.equal(F.retentionCellState({ complete_weeks: 0 }, 0, true), 'value', 'the cohort week is always everyone');
  assert.equal(F.retentionCellState({ complete_weeks: 0 }, 1, true), 'pending');
  assert.equal(F.retentionCellState(row, 1, false), 'unmeasurable');
  assert.equal(F.retentionCellState(row, 0, false), 'value');
  assert.equal(F.retentionCellState({}, 3, true), 'value', 'a server that sends no complete_weeks is trusted');
});

test('chart axes use whole, de-duplicated ticks', () => {
  assert.equal(F.niceMax(0), 1);
  assert.equal(F.niceMax(47), 50);
  assert.equal(F.niceMax(1234), 2000);
  for (const top of [1, 2, 5, 25, 50, 2000]) {
    const t = F.axisTicks(top);
    assert.equal(t[0], 0);
    assert.equal(t.at(-1), top);
    assert.ok(t.every(Number.isInteger), `non-integer tick in ${t}`);
  }
});

test('failure messages are sentences, never raw bodies', () => {
  assert.equal(A.describeFailure(429, null), 'The server is busy. Try again in a moment.');
  assert.match(A.describeFailure(502, null), /HTTP 502/);
  assert.equal(A.describeFailure(400, { error: 'bad period' }), 'bad period');
  assert.doesNotMatch(A.describeFailure(500, { error: 'x'.repeat(400) }), /xxxx/);
  assert.doesNotMatch(A.describeFailure(500, { sql: 'SELECT 1' }), /SELECT/);
  assert.equal(A.retryAfterSeconds('3'), 3);
  assert.equal(A.retryAfterSeconds('Wed, 21 Oct 2026 07:28:00 GMT'), null);
  assert.ok(A.backoffMs(0, null, () => 0) >= 400);
  assert.ok(A.backoffMs(10, 1000, () => 0.999) <= 8250, 'backoff is capped');
  assert.ok(A.backoffMs(0, 3, () => 0) >= 3000, 'Retry-After is honoured');
});

test('the client retries 429, caps concurrency and classifies results', async () => {
  const res = (status, body, headers = {}) => ({
    status, ok: status < 400, headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    json: async () => { if (body === undefined) throw new Error('no json'); return body; },
  });
  let calls = 0;
  const api = new A.Api({
    wait: async () => {},
    fetchImpl: async () => { calls += 1; return calls < 3 ? res(429, { error: 'busy' }, { 'retry-after': '1' }) : res(200, { fine: true }); },
  });
  assert.deepEqual(await api.get('/x'), { kind: 'ok', data: { fine: true } });
  assert.equal(api.stats.retried, 2);

  const kinds = { 401: 'unauthorized', 400: 'error', 500: 'error' };
  for (const [status, kind] of Object.entries(kinds)) {
    const r = await new A.Api({ wait: async () => {}, fetchImpl: async () => res(Number(status), { error: 'e' }) }).get('/x');
    assert.equal(r.kind, kind, `status ${status}`);
  }
  // Failures are told apart by the server's `code`, never by its wording.
  const coded = async (status, body) => new A.Api({ wait: async () => {}, fetchImpl: async () => res(status, body) }).get('/x');
  const behavioral = await coded(503, { error: 'any wording at all', code: 'behavioral_unavailable' });
  assert.equal(behavioral.kind, 'unavailable');
  assert.equal(behavioral.code, 'behavioral_unavailable');
  // Rounded timestamps (gdpr_mode) have their own code, distinct from a missing extension.
  const rounded = await coded(503, { error: 'Funnel analysis is not available while timestamps are rounded', code: 'session_data_unavailable' });
  assert.equal(rounded.kind, 'unavailable');
  assert.equal(rounded.code, 'session_data_unavailable');
  assert.equal((await coded(409, { error: 'A backup named x already exists', code: 'conflict' })).kind, 'error');
  assert.equal(A.errorCode({ code: 'conflict' }), 'conflict');
  const sent = await new A.Api({ fetchImpl: async () => res(409, { error: 'A backup named x already exists', code: 'conflict' }) }).send('POST', '/x');
  assert.equal(sent.kind, 'error');
  assert.equal(sent.status, 409);
  assert.match(sent.message, /already exists/);
  assert.equal((await coded(503, { error: 'Funnel analysis requires the DuckDB `behavioral` community extension' })).kind, 'error', 'the word "behavioral" in a message is not a code');
  assert.equal((await coded(503, { error: 'shutting down', code: 'internal_error' })).kind, 'error');
  const timeout = await coded(504, { error: 'The query did not finish within 30 seconds.', code: 'query_timeout' });
  assert.equal(timeout.kind, 'timeout');
  assert.equal(timeout.retryable, true);
  assert.doesNotMatch(timeout.message, /30 seconds/, 'the dashboard words timeouts itself');
  assert.equal((await coded(504, undefined)).kind, 'timeout', 'a proxy 504 with no body is still a timeout');
  assert.equal((await coded(400, { error: 'bad', code: 'bad_request' })).kind, 'error');
  assert.equal((await coded(400, { error: 'bad', code: 'bad_request' })).message, 'bad');
  assert.equal((await coded(500, { error: 'Internal server error', code: 'internal_error' })).retryable, true);
  assert.equal((await coded(400, { error: 'bad', code: 'bad_request' })).retryable, false);
  assert.equal((await coded(404, { error: 'No such thing', code: 'not_found' })).kind, 'error');
  // A 429 that outlasts the retries surfaces as `busy`, not as a raw error.
  const busy = await coded(429, { error: 'too many', code: 'too_many_requests' });
  assert.equal(busy.kind, 'busy');
  assert.match(busy.message, /busy/);
  assert.equal(A.classifyFailure(504, { code: 'query_timeout' }), 'timeout');
  assert.equal(A.classifyFailure(503, { code: 'behavioral_unavailable' }), 'unavailable');
  assert.equal(A.classifyFailure(503, { code: 'made_up_code' }), 'error', 'an unknown code is not trusted');
  assert.equal(A.errorCode({ code: 'bad_request' }), 'bad_request');
  assert.equal(A.errorCode(null), null);
  const html = await new A.Api({ fetchImpl: async () => res(502, undefined) }).get('/x');
  assert.equal(html.kind, 'error');
  assert.match(html.message, /HTTP 502/);
  const badOk = await new A.Api({ fetchImpl: async () => res(200, undefined) }).get('/x');
  assert.equal(badOk.kind, 'error');
  const refused = await new A.Api({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); } }).get('/x');
  assert.equal(refused.kind, 'network');
  assert.doesNotMatch(refused.message, /Failed to fetch|TypeError/);

  let live = 0;
  let peak = 0;
  const throttled = new A.Api({ limit: 3, fetchImpl: async () => { live += 1; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 5)); live -= 1; return res(200, {}); } });
  await Promise.all(Array.from({ length: 20 }, () => throttled.get('/x')));
  assert.equal(peak, 3);
  assert.equal(throttled.stats.requests, 20);

  const ctl = new AbortController();
  const slow = new A.Api({ limit: 1, fetchImpl: async () => { await new Promise((r) => setTimeout(r, 20)); return res(200, {}); } });
  const first = slow.get('/a');
  const second = slow.get('/b', { signal: ctl.signal });
  const third = slow.get('/c');
  ctl.abort();
  assert.equal((await second).kind, 'aborted');
  assert.equal((await first).kind, 'ok');
  assert.equal((await third).kind, 'ok', 'a cancelled request must not stall the queue');
});

// ── Share links ────────────────────────────────────────────────────────────
//
// The token is a credential held in the browser; these rules keep it out of
// every place it must not go, and keep a shared view from asking for anything a
// viewer may not have. (The server enforces both again; this is the first line.)
const TOKEN = `ms_${'ab12'.repeat(16)}`;

test('a share token is read only from a well-formed fragment', () => {
  assert.equal(SH.readShareToken(`#share=${TOKEN}`), TOKEN);
  assert.equal(SH.readShareToken(`share=${TOKEN}`), TOKEN);
  assert.equal(SH.readShareToken(`#x=1&share=${TOKEN}`), TOKEN);
  for (const bad of ['', '#', '#share=', '#share=ms_', `#share=${TOKEN}0`, `#share=${TOKEN.slice(0, -1)}`,
    `#share=${TOKEN.toUpperCase()}`, `#share=mm_${'ab12'.repeat(16)}`, `#share=${TOKEN}%0a`, '#share=<script>', undefined, null]) {
    assert.equal(SH.readShareToken(bad), null, String(bad));
  }
  // A malformed token still means "this is a share link", so the page says the
  // link is broken instead of showing the admin login.
  assert.equal(SH.wantsSharedView('#share=nonsense'), true);
  assert.equal(SH.wantsSharedView(''), false);
  assert.equal(SH.wantsSharedView('#other=share='), false);
  assert.equal(SH.shareLink('https://a.example', TOKEN), `https://a.example/#share=${TOKEN}`);
});

test('a shared view may fetch only read-only reports, never exports or admin routes', () => {
  assert.equal(SH.sharedUrl('/api/stats/main?site_id=a&period=7d'), '/api/shared/stats/main?site_id=a&period=7d');
  assert.equal(SH.sharedUrl('/api/stats/breakdown/pages?site_id=a'), '/api/shared/stats/breakdown/pages?site_id=a');
  assert.equal(SH.sharedUrl('/api/shared/session'), '/api/shared/session');
  for (const refused of ['/api/stats/export?kind=raw', '/api/stats/export', '/api/sites', '/api/keys', '/api/segments?site_id=a',
    '/api/share-links', '/api/admin/backup', '/api/gdpr/erase', '/api/auth/logout', '/', '/app.js', 'https://evil.example/api/stats/main']) {
    assert.equal(SH.sharedUrl(refused), null, refused);
  }
});

test('the share fetch sends the token as a header only, with no cookies and no referrer', async () => {
  const seen = [];
  const f = SH.makeShareFetch(TOKEN, async (url, options) => { seen.push([url, options]); return { ok: true }; });
  await f('/api/stats/main?site_id=a');
  const [url, options] = seen[0];
  assert.equal(url, '/api/shared/stats/main?site_id=a');
  assert.equal(options.headers['X-Share-Token'], TOKEN);
  assert.equal(options.credentials, 'omit');
  assert.equal(options.referrerPolicy, 'no-referrer');
  assert.doesNotMatch(url, /ms_/, 'the token is never in the URL');
  for (const [target, opts] of [['/api/stats/export?kind=raw'], ['/api/keys'], ['/api/sites'], ['/api/stats/main', { method: 'POST' }], ['/api/stats/main', { method: 'DELETE' }]]) {
    await assert.rejects(() => f(target, opts), /cannot make this request/, `${target} ${opts?.method ?? ''}`);
  }
  assert.equal(seen.length, 1, 'refused requests never reach fetch');
  // Existing headers survive.
  await f('/api/stats/main', { headers: { Accept: 'application/json' } });
  assert.equal(seen[1][1].headers.Accept, 'application/json');
});

test('a shared view that the server refuses is reported as an ended link, not a fault', async () => {
  const res = (status, body) => ({ status, ok: status < 400, headers: { get: () => null }, json: async () => body });
  const api = new A.Api({ fetchImpl: SH.makeShareFetch(TOKEN, async () => res(401, { code: 'share_link_invalid', error: 'This share link is invalid, has expired, or was revoked.' })) });
  assert.equal((await api.get('/api/shared/session')).kind, 'unauthorized');
  const forbidden = new A.Api({ fetchImpl: SH.makeShareFetch(TOKEN, async () => res(403, { code: 'share_site_forbidden', error: 'This share link only shows its own site.' })) });
  const refused = await forbidden.get('/api/stats/main?site_id=other');
  assert.equal(refused.kind, 'error');
  assert.equal(refused.code, 'share_site_forbidden');
  assert.equal(A.errorCode({ code: 'share_link_invalid' }), 'share_link_invalid');
});

test('an unauthorized response body is drained, so the request finishes', async () => {
  // An unread body keeps the request open in the browser, so the page never
  // reaches network idle. Found when a revoked share link's page would not settle.
  let drained = false;
  const res = { status: 401, ok: false, headers: { get: () => null }, text: async () => { drained = true; return ''; }, json: async () => ({}) };
  assert.equal((await new A.Api({ fetchImpl: async () => res }).get('/x')).kind, 'unauthorized');
  assert.equal(drained, true);
});

test('link expiry choices map to the API', () => {
  assert.equal(SH.expiryDays('7'), 7);
  assert.equal(SH.expiryDays('365'), 365);
  assert.equal(SH.expiryDays('never'), null);
  assert.equal(SH.expiryDays('bogus'), null);
  assert.ok(SH.EXPIRY_CHOICES.every((c) => c.days === null || (c.days >= 1 && c.days <= 730)));
  assert.equal(SH.linkStatusLabel('active'), 'Active');
  assert.equal(SH.linkStatusLabel('revoked'), 'Revoked');
  assert.equal(SH.linkStatusLabel('whatever'), 'Unknown');
});

test('any value survives the trip through a filter', () => {
  const allowed = V.FILTERABLE_SLUGS;
  for (const value of ['/a;b', '/p!=q', '/x;countries==US', '/caf%C3%A9', '/100%25', '100%', 'a=b!']) {
    const filters = [{ dimension: 'pages', value, negated: false }];
    assert.deepEqual(F.parseFilters(F.serializeFilters(filters), allowed), filters, value);
  }
  // Links and segments from before values were escaped.
  assert.equal(F.parseFilters('pages==/caf%C3%A9', allowed)[0].value, '/caf%C3%A9');
});

test('a link opens the view it was copied from, whatever this browser prefers', () => {
  const prefs = { period: '7d', compare: 'year_over_year' };
  const copied = F.writeViewState({ siteId: 'a.com', period: '30d', compare: 'none', filters: [] });
  const opened = V.openingView(F.readViewState(copied, V.FILTERABLE_SLUGS), prefs);
  assert.equal(opened.period, '30d');
  assert.equal(opened.compare, 'none');
  const bare = V.openingView(F.readViewState('', V.FILTERABLE_SLUGS), prefs);
  assert.equal(bare.period, '7d');
});

test('an answer overtaken by a later question is recognised', () => {
  const latest = new V.Latest();
  const first = latest.begin('flow');
  const other = latest.begin('funnel');
  const second = latest.begin('flow');
  assert.equal(first(), false);
  assert.equal(second(), true);
  assert.equal(other(), true);
  latest.reset();
  assert.equal(second(), false);
  assert.equal(latest.begin('flow')(), true);
});

test('a report keeps the question it answered', () => {
  const view = { funnelSteps: 'page:/, event:buy', flowPage: '/a', flowDirection: 'backward' };
  const asked = V.questionOf('funnel', view);
  view.funnelSteps = 'page:/other';
  assert.deepEqual(asked, { steps: ['page:/', 'event:buy'] });
  assert.deepEqual(V.questionOf('flow', view), { page: '/a', direction: 'backward' });
});

test('values are named for a reader, and filtered by what is stored', () => {
  assert.equal(V.valueLabel('sources', '(unknown)'), 'Direct / none');
  assert.equal(V.valueLabel('utm-sources', null), '(none)');
  assert.equal(V.valueLabel('browsers', null), '(unknown)');
  assert.equal(V.valueLabel('countries', 'DE'), 'Germany');
  assert.equal(V.valueLabel('pages', 'DE'), 'DE');
});

test('the headline, the chart and the breakdowns ask for the same comparison', () => {
  const view = { siteId: 'a.com', period: '7d', filters: [], compare: 'previous_period', limits: {} };
  for (const key of ['main', 'timeseries', 'bd:pages']) {
    assert.match(V.reportUrl(key, view), /[?&]compare=previous_period(&|$)/, key);
  }
  for (const key of ['main', 'timeseries', 'bd:pages', 'goals']) {
    assert.doesNotMatch(V.reportUrl(key, { ...view, compare: 'none' }), /compare=/, key);
  }
  // Reports without a comparison of their own never send one.
  assert.doesNotMatch(V.reportUrl('goals', view), /compare=/);
  assert.doesNotMatch(V.reportUrl('realtime', view), /compare=/);
});

test('the future is not drawn as a fall to zero', () => {
  const now = new Date('2026-12-14T09:30:00Z');
  const hours = Array.from({ length: 24 }, (_, h) => ({ date: `2026-12-14 ${String(h).padStart(2, '0')}:00` }));
  assert.equal(F.untilNow(hours, now).length, 10);
  const days = [{ date: '2026-12-13' }, { date: '2026-12-14' }, { date: '2026-12-15' }];
  assert.equal(F.untilNow(days, now).length, 2);
  assert.equal(F.stepDays([{ date: '2026-12-07' }, { date: '2026-12-14' }]), 7);
  assert.equal(F.stepDays(hours), 0);
  // The week of the 14th runs to the 20th, whatever day it is in between.
  const weeks = [{ date: '2026-12-07' }, { date: '2026-12-14' }];
  assert.equal(F.lastIsPartial(weeks, new Date('2026-12-20T23:59:00Z')), true);
  assert.equal(F.lastIsPartial(weeks, new Date('2026-12-21T00:00:00Z')), false);
  assert.equal(F.lastIsPartial(hours.slice(0, 10), now), true);
  assert.equal(F.lastIsPartial(hours.slice(0, 9), now), false);
});

test('every module imports only what its neighbours export', async () => {
  // base.js and the rest need a browser; their links are checked by reading.
  const { readFileSync, readdirSync } = await import('node:fs');
  const read = (name) => readFileSync(new URL(name, assets), 'utf8');
  const names = readdirSync(assets).filter((n) => n.endsWith('.js') && n !== 'theme.js');
  const exported = Object.fromEntries(names.map((n) => [n, new Set([
    ...[...read(n).matchAll(/^export (?:async )?(?:function|class|const) (\w+)/gm)].map((m) => m[1]),
    ...[...read(n).matchAll(/export *\{([^}]*)\}/g)].flatMap((m) => m[1].split(',').map((x) => x.trim().split(' as ').pop())),
  ])]));
  for (const n of names) {
    for (const [, list, from] of read(n).matchAll(/^import \{([^}]*)\} from '\/([\w.]+)'/gm)) {
      for (const name of list.split(',').map((x) => x.trim().split(' as ')[0]).filter(Boolean)) {
        assert.ok(exported[from].has(name), `${n} imports ${name} from ${from}`);
      }
    }
  }
});
