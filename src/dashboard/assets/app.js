import { render, Component } from '/preact.js';
import { num, compact, pct, fixed, duration, fmtDate, todayUTC, shiftDay, rangePreset, periodRange, MAX_RANGE_DAYS, validateRange, serializeFilters, parseFilters, readViewState, writeViewState, untilNow } from '/format.js';
import { readShareToken } from '/share.js';
import { html, shareToken, shareRequested, api, loadPrefs, savePrefs, SkelCards, SkelChart, Boundary, Unavailable, Async, Empty, Sentinel, Panel, Segmented } from '/base.js';
import { TimeseriesChart } from '/chart.js';
import { Delta, HELP, DEFINITIONS, MetricCard, BreakdownList, FilterBar, BreakdownGroup, RealtimePanel, FunnelChart, RetentionGrid, RevenuePanel, GoalsPanel } from '/reports.js';
import { BREAKDOWN_GROUPS, FILTERABLE_SLUGS, reasonFromCode, needsExactTime, REALTIME_REFRESH_MS, RANGE_OPTIONS, COMPARE_OPTIONS, reportQuery, reportUrl, questionOf, openingView, Latest } from '/view.js';
import { Snippet, InstallPanel, Welcome, KeysPanel, SegmentsPanel, SharePanel, LoginForm } from '/tools.js';

class Dashboard extends Component {
  constructor(props) {
    super(props);
    const prefs = loadPrefs();
    const view = openingView(readViewState(location.search, FILTERABLE_SLUGS), prefs);
    this.state = {
      sites: null,
      siteEvents: {},
      segments: props.share ? [] : null,
      segmentsFailed: false,
      siteDraft: '',
      ...view,
      // A shared view has exactly one site, whatever the address bar says.
      ...(props.share && { siteId: props.share.site_id }),
      theme: prefs.theme || 'auto',
      res: {},
      limits: {},
      tabs: Object.fromEntries(BREAKDOWN_GROUPS.map((g) => [g.id, prefs.tabs?.[g.id] && g.tabs.some((t) => t.slug === prefs.tabs[g.id]) ? prefs.tabs[g.id] : g.tabs[0].slug])),
      funnelSteps: prefs.funnelSteps || 'page:/,page:/pricing,event:signup',
      funnelModes: prefs.funnelModes || '',
      funnelError: '',
      sequenceSteps: prefs.sequenceSteps || 'page:/,event:signup',
      flowPage: prefs.flowPage || '/',
      flowDirection: prefs.flowDirection || 'forward',
      rangeOpen: false,
      draftStart: '',
      draftEnd: '',
      rangeError: '',
      panel: null,
      notice: null,
      updatedAt: null,
    };
    this.res = {};
    this.segmentsFor = null;
    this.latest = new Latest();
    this.abort = null;
    this.wanted = new Set();
    this.fetched = new Set();
    this.rounded = false;
    this.mainWaiters = [];
    this.onPop = () => this.restoreFromUrl();
    this.onVisibility = () => {
      if (!document.hidden) this.pollRealtime();
    };
  }

  async componentDidMount() {
    this.applyTheme();
    if (this.props.share) {
      // Whatever a viewer follows from here learns nothing about where it was
      // opened, on top of the server's own Referrer-Policy on every response.
      const meta = document.createElement('meta');
      meta.name = 'referrer';
      meta.content = 'no-referrer';
      document.head.appendChild(meta);
    }
    window.addEventListener('popstate', this.onPop);
    document.addEventListener('visibilitychange', this.onVisibility);
    await this.loadSites();
    if (this.state.siteId) this.refresh({ push: false });
    this.timer = setInterval(() => this.pollRealtime(), REALTIME_REFRESH_MS);
  }

  componentWillUnmount() {
    clearInterval(this.timer);
    window.removeEventListener('popstate', this.onPop);
    document.removeEventListener('visibilitychange', this.onVisibility);
    if (this.abort) this.abort.abort();
  }

  applyTheme() {
    const { theme } = this.state;
    if (theme === 'auto') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
  }

  persist() {
    const { siteId, period, startDate, endDate, theme, funnelSteps, funnelModes, sequenceSteps, flowPage, flowDirection, compare, tabs } = this.state;
    savePrefs({ siteId, period, startDate, endDate, theme, funnelSteps, funnelModes, sequenceSteps, flowPage, flowDirection, compare, tabs });
  }

  setRes(key, value) {
    this.res = { ...this.res, [key]: value };
    this.setState({ res: this.res, updatedAt: new Date() });
  }

  whenMain() {
    return this.mainSettled ? Promise.resolve() : new Promise((resolve) => this.mainWaiters.push(resolve));
  }

  /** Fetch one report. An answer overtaken by a later request is dropped. */
  async load(key, { quiet = false } = {}) {
    const isLatest = this.latest.begin(key);
    const signal = this.abort ? this.abort.signal : undefined;
    const prev = this.res[key];
    this.fetched.add(key);

    if (needsExactTime(key)) {
      // `main` says whether timestamps are rounded, so ask it first rather than
      // provoke an error (and a console message) per panel.
      await this.whenMain();
      if (!isLatest()) return;
      if (this.rounded) {
        this.setRes(key, { kind: 'unavailable', reason: 'rounded', message: '' });
        return;
      }
    }
    if (!quiet) this.setRes(key, prev && prev.kind === 'ok' ? { ...prev, loading: true } : { loading: true });

    const asked = questionOf(key, this.state);
    const result = await api.get(reportUrl(key, this.state), { signal });
    if (!isLatest() || result.kind === 'aborted') return;
    if (result.kind === 'unauthorized') {
      this.props.onAuthExpired();
      return;
    }
    if (key === 'main') {
      this.rounded = result.kind === 'ok' && result.data.sessions_available === false;
      this.mainSettled = true;
      this.mainWaiters.splice(0).forEach((resolve) => resolve());
    }
    if (result.kind === 'unavailable') {
      result.reason = reasonFromCode(result.code);
    }
    if (quiet && result.kind !== 'ok' && prev && prev.kind === 'ok') {
      this.setRes(key, { ...prev, loading: false, offline: true });
      return;
    }
    this.setRes(key, { ...result, asked });
  }

  /** A panel scrolled into view: load its reports once per view. */
  want(...keys) {
    for (const key of keys) {
      this.wanted.add(key);
      if (!this.fetched.has(key) && this.state.siteId) this.load(key);
    }
  }

  retry(key) {
    if (key === 'main' || key === 'timeseries') this.refresh({ push: false });
    else this.load(key);
  }

  /** Reload everything on screen for the current view. */
  refresh({ push = false } = {}) {
    if (!this.state.siteId) return;
    if (this.abort) this.abort.abort();
    this.abort = new AbortController();
    this.latest.reset();
    this.fetched.clear();
    this.mainSettled = false;
    this.rounded = false;
    this.persist();
    this.syncUrl(push);
    document.title = `${this.state.siteId} · ${this.props.share ? 'Shared view' : 'Mallard Metrics'}`;
    if (!this.props.share && this.segmentsFor !== this.state.siteId) this.loadSegments();

    // Only the tab each group is showing is reloaded; the others were fetched
    // for a different view and would be stale if the operator switched to them.
    const active = new Set(BREAKDOWN_GROUPS.map((g) => `bd:${this.state.tabs[g.id]}`));
    this.res = Object.fromEntries(Object.entries(this.res).filter(([k]) => !k.startsWith('bd:') || active.has(k)));
    this.load('main');
    this.load('timeseries');
    for (const key of this.wanted) {
      if (!key.startsWith('bd:') || active.has(key)) this.load(key);
    }
  }

  syncUrl(push) {
    // A shared view keeps its fragment: it is the link, and a reload needs it.
    const qs = writeViewState(this.props.share ? { ...this.state, siteId: '' } : this.state);
    const next = `${location.pathname}${qs ? `?${qs}` : ''}${location.hash}`;
    if (next === `${location.pathname}${location.search}${location.hash}`) return;
    try {
      history[push ? 'pushState' : 'replaceState'](null, '', next);
    } catch (e) {
      /* a sandboxed frame may forbid it; the view just is not shareable */
    }
  }

  restoreFromUrl() {
    const url = readViewState(location.search, FILTERABLE_SLUGS);
    this.setState(
      {
        siteId: this.props.share ? this.props.share.site_id : url.siteId || this.state.siteId,
        period: url.period || '30d',
        startDate: url.startDate || this.state.startDate,
        endDate: url.endDate || this.state.endDate,
        compare: url.compare || 'none',
        filters: url.filters || [],
        rangeOpen: false,
      },
      () => this.refresh({ push: false }),
    );
  }

  /** Change part of the view, then reload and record it in the address bar. */
  change(partial) {
    // Dimmed old figures are fine while a new range loads, but another site's
    // figures under this site's name are wrong.
    if (partial.siteId && partial.siteId !== this.state.siteId) {
      this.res = {};
      partial.res = this.res;
    }
    this.setState(partial, () => this.refresh({ push: true }));
  }

  addFilter(dimension, value) {
    if (!FILTERABLE_SLUGS.has(dimension)) return;
    const filters = this.state.filters.filter((f) => f.dimension !== dimension).concat([{ dimension, value, negated: false }]);
    this.change({ filters });
  }

  toggleFilter(index) {
    this.change({ filters: this.state.filters.map((f, i) => (i === index ? { ...f, negated: !f.negated } : f)) });
  }

  removeFilter(index) {
    this.change({ filters: this.state.filters.filter((_, i) => i !== index) });
  }

  clearFilters() {
    if (this.state.filters.length > 0) this.change({ filters: [] });
  }

  /** The saved segments of the selected site, for the Segment menu and the panels. */
  async loadSegments() {
    const site = this.state.siteId;
    if (!site) return;
    this.segmentsFor = site;
    // Another site's segments must not linger in the menu while these load.
    if (this.state.segments && this.state.segments.some((x) => x.site_id !== site)) this.setState({ segments: null });
    const result = await api.get(`/api/segments?site_id=${encodeURIComponent(site)}`);
    if (result.kind === 'unauthorized') return this.props.onAuthExpired();
    if (this.state.siteId !== site) return;
    // A failure leaves the menu empty rather than blocking the reports; the
    // Segments panel says what happened.
    this.setState({ segments: result.kind === 'ok' ? result.data : [], segmentsFailed: result.kind !== 'ok' });
  }

  /** Apply a saved segment as the active filters. */
  applySegment(segment) {
    this.change({ filters: parseFilters(segment.filters, FILTERABLE_SLUGS) });
  }

  /** The Segment menu: pick a saved one, or clear back to all traffic. */
  pickSegment(id) {
    if (id === '') return this.clearFilters();
    const segment = (this.state.segments || []).find((s) => s.id === id);
    if (segment) this.applySegment(segment);
  }

  async loadSites() {
    if (this.props.share) {
      // A viewer is shown the one site its link is for, and is never told of others.
      this.setState({ sites: [this.props.share.site_id], siteEvents: {} });
      return;
    }
    this.sitesAt = Date.now();
    const result = await api.get('/api/sites');
    if (result.kind === 'unauthorized') return this.props.onAuthExpired();
    if (result.kind !== 'ok') {
      this.setState({ sites: [], notice: { tone: 'error', text: result.message } });
      return;
    }
    const sites = result.data.sites || [];
    // `details` carries each site's events in the last 30 days, busiest first.
    // An older server sends only the IDs; then no counts are shown.
    const details = Array.isArray(result.data.details) ? result.data.details : [];
    const siteEvents = Object.fromEntries(details.map((d) => [d.site_id, d.events_30d]));
    const busiest = details.find((d) => sites.includes(d.site_id))?.site_id ?? sites[0];
    this.setState((prev) => ({
      sites,
      siteEvents,
      // A linked site that does not exist falls back to the busiest real one.
      siteId: sites.length > 0 && !sites.includes(prev.siteId) ? busiest : prev.siteId,
    }));
  }

  pollRealtime() {
    if (document.hidden || !this.state.siteId || !this.fetched.has('realtime')) return;
    const offline = Object.values(this.res).some((r) => r && r.kind === 'network');
    if (offline) this.refresh({ push: false });
    else this.load('realtime', { quiet: true });
  }

  /* Range controls ------------------------------------------------------ */

  effectiveRange() {
    const { period, startDate, endDate } = this.state;
    if (period === 'custom' && startDate && endDate) return { start: startDate, end: endDate };
    return periodRange(period);
  }

  pickRange(value) {
    if (value === 'custom') {
      if (this.state.rangeOpen) return this.setState({ rangeOpen: false });
      const { start, end } = this.effectiveRange();
      return this.setState({ rangeOpen: true, draftStart: start, draftEnd: end, rangeError: '' });
    }
    this.setState({ rangeOpen: false, rangeError: '' });
    if (value !== this.state.period) this.change({ period: value });
  }

  applyRange(start = this.state.draftStart, end = this.state.draftEnd) {
    const rangeError = validateRange(start, end);
    if (rangeError) return this.setState({ draftStart: start, draftEnd: end, rangeError });
    this.setState({ rangeError: '', rangeOpen: false });
    this.change({ period: 'custom', startDate: start, endDate: end });
  }

  presetRange(name) {
    const r = rangePreset(name);
    this.setState({ draftStart: r.start, draftEnd: r.end }, () => this.applyRange(r.start, r.end));
  }

  /* Export --------------------------------------------------------------- */

  async exportData(kind, format) {
    const label = `${kind} ${format.toUpperCase()}`;
    this.setState({ notice: { tone: 'info', text: `Preparing ${label} export…` } });
    const res = await api.download(`/api/stats/export?${reportQuery(this.state)}&kind=${kind}&format=${format}`);
    if (res.kind === 'unauthorized') return this.props.onAuthExpired();
    if (res.kind !== 'ok') {
      const hint = res.status === 504 ? ' Try a shorter date range or fewer filters.' : '';
      this.setState({ notice: { tone: 'error', text: `The ${label} export failed: ${res.message}${hint}` } });
      return;
    }
    const name = res.filename || `mallard-${this.state.siteId}-${kind}.${format}`;
    const url = URL.createObjectURL(res.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    this.setState({ notice: { tone: 'ok', text: `Downloaded ${name}` } });
  }

  /* Panels --------------------------------------------------------------- */

  togglePanel(name, event) {
    if (this.state.panel === name) return this.closePanel();
    this.panelTrigger = event.currentTarget;
    this.setState({ panel: name });
  }

  async signOut() {
    if (await this.props.onLogout()) return;
    this.setState({ notice: { tone: 'error', text: 'Could not sign out, so this browser is still signed in. Check the connection and try again.' } });
  }

  closePanel() {
    this.setState({ panel: null }, () => {
      if (this.panelTrigger && this.panelTrigger.isConnected) this.panelTrigger.focus();
    });
  }

  setTab(group, slug, visible = false) {
    if (visible) {
      this.want(`bd:${slug}`);
      return;
    }
    this.setState((s) => ({ tabs: { ...s.tabs, [group.id]: slug } }), () => {
      this.persist();
      this.want(`bd:${slug}`);
    });
  }

  /** "Show more" / "Show top 10" on a breakdown: refetch just that list with its new row count. */
  setLimit(slug, limit) {
    this.setState((s) => ({ limits: { ...s.limits, [slug]: limit } }), () => this.load(`bd:${slug}`));
  }

  applyFunnel(event) {
    event.preventDefault();
    const steps = this.state.funnelSteps.split(',').map((s) => s.trim()).filter(Boolean);
    if (steps.length < 2) {
      this.setState({ funnelError: 'A funnel needs at least two steps, separated by commas.' });
      return;
    }
    this.setState({ funnelError: '' });
    this.persist();
    this.want('funnel');
    this.load('funnel');
  }

  applyFlow(event) {
    event.preventDefault();
    if (!this.state.flowPage.trim()) return;
    this.persist();
    this.load('flow');
  }

  applySequence(event) {
    event.preventDefault();
    this.persist();
    this.load('sequences');
  }

  /* Rendering ------------------------------------------------------------ */

  renderToolbar() {
    const { sites, siteEvents, siteId, siteDraft, period, compare, rangeOpen, draftStart, draftEnd, rangeError, updatedAt } = this.state;
    const refreshing = Object.values(this.state.res).some((r) => r && r.loading);
    const today = todayUTC();
    return html`
      <div class="toolbar" role="group" aria-label="Report settings">
        ${this.props.share
          ? html`<div class="field"><span class="field-label">Site</span><span class="field-static" title=${siteId}>${siteId}</span></div>`
          : sites && sites.length > 0
          ? html`
              <label class="field"><span class="field-label">Site</span>
                <select value=${siteId} onFocus=${() => Date.now() - this.sitesAt > 60000 && this.loadSites()} onChange=${(e) => this.change({ siteId: e.target.value })}>
                  ${sites.map((site) => html`<option value=${site} title=${site}>${Object.hasOwn(siteEvents, site) ? `${site} · ${num(siteEvents[site])} events (30d)` : site}</option>`)}
                </select>
              </label>`
          : html`
              <form class="field" onSubmit=${(e) => { e.preventDefault(); if (siteDraft) this.change({ siteId: siteDraft }); }}>
                <label><span class="field-label">Site ID</span>
                  <input type="text" placeholder="example.com" value=${siteDraft} onInput=${(e) => this.setState({ siteDraft: e.target.value.trim() })} />
                </label>
              </form>`}

        <div class="field"><span class="field-label" id="range-label">Date range (UTC)</span>
          <${Segmented} label="Date range" options=${RANGE_OPTIONS} value=${period}
            pressedOverride=${(v) => (v === 'custom' ? period === 'custom' : v === period && period !== 'custom')}
            onChange=${(v) => this.pickRange(v)} />
        </div>

        <div class="field"><span class="field-label">Compare with</span>
          <${Segmented} label="Compare with" options=${COMPARE_OPTIONS} value=${compare} onChange=${(v) => this.change({ compare: v })} />
        </div>

        <div class="field field-end">
          ${updatedAt && html`<span class="updated muted">Updated ${updatedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>`}
          <button type="button" class="btn-secondary" onClick=${() => this.refresh({ push: false })} disabled=${refreshing}>${refreshing ? 'Loading…' : 'Refresh'}</button>
        </div>
      </div>

      ${rangeOpen && html`
        <form class="range-editor" onSubmit=${(e) => { e.preventDefault(); this.applyRange(); }} aria-label="Custom date range">
          <label class="field"><span class="field-label">From</span>
            <input type="date" value=${draftStart} min=${shiftDay(today, MAX_RANGE_DAYS + 1)} max=${today} onInput=${(e) => this.setState({ draftStart: e.target.value })} aria-invalid=${rangeError ? 'true' : 'false'} aria-describedby="range-error" />
          </label>
          <label class="field"><span class="field-label">To</span>
            <input type="date" value=${draftEnd} max=${today} onInput=${(e) => this.setState({ draftEnd: e.target.value })} aria-invalid=${rangeError ? 'true' : 'false'} aria-describedby="range-error" />
          </label>
          <button type="submit">Apply range</button>
          <span class="range-presets">
            <button type="button" class="btn-link" onClick=${() => this.presetRange('yesterday')}>Yesterday</button>
            <button type="button" class="btn-link" onClick=${() => this.presetRange('this-month')}>This month</button>
            <button type="button" class="btn-link" onClick=${() => this.presetRange('last-month')}>Last month</button>
          </span>
          <p class="range-hint muted">Dates are inclusive and in UTC, up to ${MAX_RANGE_DAYS} days.</p>
          <p id="range-error" class="field-error" role="alert">${rangeError}</p>
        </form>
      `}
      ${!rangeOpen && html`<p class="range-summary muted">${this.rangeSummary()}</p>`}
    `;
  }

  /** The Segment menu, shown with the active filters: pick a saved set, or go back to all traffic. */
  renderSegmentMenu() {
    const { segments, filters } = this.state;
    if (this.props.share || !segments || segments.length === 0) return null;
    const matched = this.activeSegmentId();
    const custom = filters.length > 0 && matched === '';
    return html`
      <label class="segment-menu"><span class="filter-bar-label">Segment</span>
        <select value=${matched || (custom ? '__custom' : '')} onChange=${(e) => this.pickSegment(e.target.value)}>
          <option value="">${custom ? 'Clear filters (all traffic)' : 'All traffic'}</option>
          ${segments.map((s) => html`<option value=${s.id}>${s.name}</option>`)}
          ${custom && html`<option value="__custom" disabled>Unsaved filters</option>`}
        </select>
      </label>`;
  }

  /** The saved segment whose filters are exactly the active ones, or ''. */
  activeSegmentId() {
    const { segments, filters } = this.state;
    if (!segments || filters.length === 0) return '';
    const current = serializeFilters(filters);
    return segments.find((s) => s.filters === current)?.id ?? '';
  }

  /** The exact dates on screen, so "7D" is never ambiguous about whether it includes today. */
  rangeSummary() {
    const { period } = this.state;
    const { start, end } = this.effectiveRange();
    if (period === 'day') return `Today, ${fmtDate(end)}, so far (UTC). The chart shows hours.`;
    const label = { '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days', '12mo': 'Last 12 months' }[period];
    return `${label ? `${label}, including today: ` : 'Showing '}${fmtDate(start)} – ${fmtDate(end)} (UTC)`;
  }

  renderOverview() {
    const { res, filters } = this.state;
    const main = res.main;
    const m = main && main.kind === 'ok' ? main.data : null;
    const empty = m && m.total_events === 0 && filters.length === 0;
    return html`
      <${Panel} id="overview" title="Overview"
        actions=${this.props.share ? null : html`
          <div class="panel-actions" role="group" aria-label="Export this view">
            <button type="button" class="btn-link" onClick=${() => this.exportData('daily', 'csv')}>Daily CSV</button>
            <button type="button" class="btn-link" onClick=${() => this.exportData('raw', 'csv')}>Raw CSV</button>
            <button type="button" class="btn-link" onClick=${() => this.exportData('raw', 'json')}>Raw JSON</button>
          </div>`}
      >
        <${Async} state=${main} onRetry=${() => this.retry('main')} skeleton=${html`<${SkelCards} />`} render=${(d) => this.renderHeadline(d)} />
        ${empty
          ? html`
              <div class="empty-site">
                <h3>No events for ${this.state.siteId} in this period</h3>
                ${this.props.share
                  ? html`<p>Try a longer date range.</p>`
                  : html`<p>If this site is new, add the tracking snippet. Otherwise try a longer date range.</p>
                <${Snippet} site=${this.state.siteId} />`}
              </div>`
          : html`
              <${Async} state=${res.timeseries} onRetry=${() => this.retry('timeseries')} skeleton=${html`<${SkelChart} />`}
                render=${(data) => html`<${TimeseriesChart} data=${untilNow(data)} />`} />`}
      </${Panel}>
    `;
  }

  renderHeadline(m) {
    const prev = m.comparison || null;
    const unavailable = m.sessions_available === false;
    const hint = unavailable ? 'Needs exact times' : null;
    const delta = (key, props) => (prev ? html`<${Delta} before=${prev[key]} after=${m[key]} ...${props} />` : null);
    // A baseline of zero produces no percentages (see `Delta`), so the note has
    // to say why, or it reads as a comparison that silently failed.
    const baselineEmpty = prev && prev.total_pageviews === 0 && prev.unique_visitors === 0;
    const partial = prev && this.effectiveRange().end === todayUTC();
    return html`
      ${prev && html`<p class="comparison-note">Compared with ${fmtDate(prev.start_date)} – ${fmtDate(prev.end_date)}${partial ? ', up to the same time of day' : ''}${baselineEmpty ? ' — no data in that period, so there is nothing to compare against' : ''}</p>`}
      ${unavailable && html`<${Unavailable} reason="rounded" />`}
      ${unavailable && !prev && this.state.compare !== 'none' && html`<p class="comparison-note">A day still in progress cannot be compared while times are rounded to the hour.</p>`}
      <dl class="metrics-grid metrics-grid-overview">
        <${MetricCard} label="Unique visitors" help=${HELP.visitors} value=${compact(m.unique_visitors)} full=${num(m.unique_visitors)} delta=${delta('unique_visitors')} />
        <${MetricCard} label="Visits" help=${HELP.visits} value=${compact(m.total_sessions)} full=${num(m.total_sessions)} hint=${hint} muted=${unavailable} delta=${delta('total_sessions')} />
        <${MetricCard} label="Pageviews" help=${HELP.pageviews} value=${compact(m.total_pageviews)} full=${num(m.total_pageviews)} delta=${delta('total_pageviews')} />
        <${MetricCard} label="Views per visit" help=${HELP.viewsPerVisit} value=${fixed(m.views_per_visit)} hint=${hint} muted=${unavailable} />
        <${MetricCard} label="Bounce rate" help=${HELP.bounce} value=${pct(m.bounce_rate)} hint=${hint} muted=${unavailable} delta=${delta('bounce_rate', { invert: true, points: true })} />
        <${MetricCard} label="Visit duration" help=${HELP.duration} value=${duration(m.avg_visit_duration_secs)} hint=${hint} muted=${unavailable} delta=${delta('avg_visit_duration_secs')} />
      </dl>
      ${this.state.filters.length > 0 && !unavailable && html`<p class="table-note muted">Visitors and pageviews count matching events. Visits, views per visit, bounce rate and duration describe the whole of every visit that has one.</p>`}
      <details class="definitions">
        <summary>How these figures are measured</summary>
        <dl>
          ${DEFINITIONS.map(([term, text]) => html`<div><dt>${term}</dt><dd>${text}</dd></div>`)}
        </dl>
      </details>
    `;
  }

  renderFunnel() {
    const { res, funnelSteps, funnelModes, funnelError } = this.state;
    return html`
      <${Panel} id="funnel" title="Funnel" subtitle="Visitors reaching at least each step, within the conversion window">
        <${Sentinel} onVisible=${() => this.want('funnel')} />
        <form class="inline-controls" onSubmit=${(e) => this.applyFunnel(e)}>
          <label>Steps (page:/path or event:name, comma separated)
            <input type="text" value=${funnelSteps} placeholder="page:/,page:/pricing,event:signup" aria-invalid=${funnelError ? 'true' : 'false'} onInput=${(e) => this.setState({ funnelSteps: e.target.value })} />
          </label>
          <label>Modes (optional)
            <input type="text" value=${funnelModes} placeholder="e.g. strict_order, strict_increase" onInput=${(e) => this.setState({ funnelModes: e.target.value })} />
          </label>
          <button type="submit">Apply</button>
        </form>
        ${funnelError && html`<p class="field-error" role="alert">${funnelError}</p>`}
        <${Async} behavioral="compact" state=${res.funnel} onRetry=${() => this.load('funnel')} render=${(steps) => html`<${FunnelChart} steps=${steps} specs=${res.funnel.asked?.steps ?? []} />`} />
      </${Panel}>
    `;
  }

  renderBehavioralPanels() {
    const { res, sequenceSteps, flowPage, flowDirection } = this.state;
    return html`
      ${this.renderFunnel()}

      <${Panel} id="retention" title="Retention cohorts" subtitle="Weekly cohorts by first visit">
        <${Sentinel} onVisible=${() => this.want('retention')} />
        <${Async} behavioral="compact" state=${res.retention} onRetry=${() => this.load('retention')} render=${(data) => html`<${RetentionGrid} data=${data} />`} />
      </${Panel}>

      <${Panel} id="sequence" title="Sequence" subtitle="Visitors whose events matched this ordered pattern">
        <${Sentinel} onVisible=${() => this.want('sequences')} />
        <form class="inline-controls" onSubmit=${(e) => this.applySequence(e)}>
          <label>Steps (comma separated)
            <input type="text" value=${sequenceSteps} placeholder="page:/,event:signup" onInput=${(e) => this.setState({ sequenceSteps: e.target.value })} />
          </label>
          <button type="submit">Apply</button>
        </form>
        <${Async} behavioral="compact" state=${res.sequences} onRetry=${() => this.load('sequences')} skeleton=${html`<${SkelCards} count=${4} />`}
          render=${(d) => html`
            <dl class="metrics-grid">
              <${MetricCard} label="Converting visitors" value=${compact(d.converting_visitors)} full=${num(d.converting_visitors)} />
              <${MetricCard} label="Total visitors" value=${compact(d.total_visitors)} full=${num(d.total_visitors)} />
              <${MetricCard} label="Conversion rate" value=${pct(d.conversion_rate)} />
              <${MetricCard} label="Total completions" value=${compact(d.total_matches)} full=${num(d.total_matches)} />
            </dl>`} />
      </${Panel}>

      <${Panel} id="flow" title="Flow" subtitle="Where visitors go next, or where they came from">
        <${Sentinel} onVisible=${() => this.want('flow')} />
        <form class="inline-controls" onSubmit=${(e) => this.applyFlow(e)}>
          <label>Page
            <input type="text" value=${flowPage} onInput=${(e) => this.setState({ flowPage: e.target.value })} />
          </label>
          <label>Direction
            <select value=${flowDirection} onChange=${(e) => this.setState({ flowDirection: e.target.value })}>
              <option value="forward">Next page</option>
              <option value="backward">Previous page</option>
            </select>
          </label>
          <button type="submit">Apply</button>
        </form>
        <${Async} behavioral="compact" state=${res.flow} onRetry=${() => this.load('flow')}
          render=${(rows) => rows.length === 0
            ? html`<${Empty}>No flow data for ${res.flow.asked?.page ?? 'this page'}</${Empty}>`
            : html`<${BreakdownList} rows=${rows.map((r) => ({ value: r.next_page, visitors: r.visitors, share: r.share }))} label=${res.flow.asked?.direction === 'backward' ? 'Previous page' : 'Next page'} columns=${[['Visitors', 'visitors'], ['Share', 'share', pct]]} />`} />
      </${Panel}>
    `;
  }

  render() {
    const { siteId, sites, res, filters, tabs, panel, notice, theme, siteDraft, segments, segmentsFailed } = this.state;
    const share = this.props.share;
    const query = reportQuery(this.state);
    const offline = Object.values(res).some((r) => r && r.kind === 'network');
    const noSites = sites && sites.length === 0 && !siteId;
    return html`
      <div class="dashboard">
        <a class="skip-link" href="#main" onClick=${(e) => { e.preventDefault(); const m = document.getElementById('main'); if (m) m.focus(); }}>Skip to content</a>
        <header class="app-header">
          <h1 class="brand"><img src="/favicon.svg" alt="" width="28" height="28" /> Mallard Metrics</h1>
          <div class="header-actions">
            ${!share && html`<button type="button" class="btn-secondary" aria-expanded=${panel === 'install'} aria-controls="install" onClick=${(e) => this.togglePanel('install', e)}>Install snippet</button>`}
            ${this.props.onLogout && html`<button type="button" class="btn-secondary" aria-expanded=${panel === 'segments'} aria-controls="segments" onClick=${(e) => this.togglePanel('segments', e)}>Segments</button>`}
            ${this.props.onLogout && html`<button type="button" class="btn-secondary" aria-expanded=${panel === 'share'} aria-controls="share" onClick=${(e) => this.togglePanel('share', e)}>Share links</button>`}
            ${this.props.onLogout && html`<button type="button" class="btn-secondary" aria-expanded=${panel === 'keys'} aria-controls="keys" onClick=${(e) => this.togglePanel('keys', e)}>API keys</button>`}
            <label class="theme-field"><span class="sr-only">Theme</span>
              <select value=${theme} onChange=${(e) => this.setState({ theme: e.target.value }, () => { this.applyTheme(); this.persist(); })}>
                <option value="auto">Auto theme</option>
                <option value="light">Light theme</option>
                <option value="dark">Dark theme</option>
              </select>
            </label>
            ${this.props.onLogout && html`<button type="button" class="btn-secondary" onClick=${() => this.signOut()}>Sign out</button>`}
          </div>
        </header>

        <main id="main" tabindex="-1">
        ${share && html`
          <div class="banner banner-shared" role="note" aria-label="Shared view">
            <strong>Shared view</strong>
            <span>
              Read-only. ${share.segment ? html`Segment: <strong class="inline-strong">${share.segment}</strong>. ` : 'All traffic. '}
              ${share.expires_at ? `This link expires ${fmtDate(share.expires_at)}.` : ''}
            </span>
          </div>`}
        ${siteId || !noSites ? this.renderToolbar() : null}
        <div class="sr-only" role="status" aria-live="polite">${notice && notice.tone !== 'error' ? notice.text : ''}</div>

          ${notice && html`<div class=${`banner banner-${notice.tone}`} role=${notice.tone === 'error' ? 'alert' : 'note'}>
            <span>${notice.text}</span>
            <button type="button" class="btn-secondary" onClick=${() => this.setState({ notice: null })}>Dismiss</button>
          </div>`}

          ${offline && html`<div class="banner banner-error banner-offline" role="alert">
            <span><strong>Cannot reach the server.</strong> Nothing on this page is being refreshed. The dashboard retries on its own, or you can try now.</span>
            <button type="button" class="btn-secondary" onClick=${() => this.refresh({ push: false })}>Retry now</button>
          </div>`}

          ${this.props.setupRequired && html`
            <div class="banner banner-warning">
              <strong>This instance has no admin password.</strong>
              <span>Anyone who can reach it can read every site's analytics. Set one before exposing it to a network.</span>
              <button type="button" onClick=${this.props.onStartSetup}>Set admin password</button>
            </div>`}

          ${panel === 'keys' && this.props.onLogout && html`<${KeysPanel} onClose=${() => this.closePanel()} onAuthExpired=${this.props.onAuthExpired} />`}
          ${panel === 'segments' && this.props.onLogout && html`<${SegmentsPanel} site=${siteId} segments=${segments} failed=${segmentsFailed} filters=${filters}
            onApply=${(segment) => this.applySegment(segment)} onChanged=${() => this.loadSegments()} onClose=${() => this.closePanel()} onAuthExpired=${this.props.onAuthExpired} />`}
          ${panel === 'share' && this.props.onLogout && html`<${SharePanel} site=${siteId} segments=${segments} onClose=${() => this.closePanel()} onAuthExpired=${this.props.onAuthExpired} />`}
          ${panel === 'install' && !share && html`<${InstallPanel} site=${siteId || siteDraft} onClose=${() => this.closePanel()} />`}

          ${noSites && !share && html`<${Welcome} siteDraft=${siteDraft} onDraft=${(v) => this.setState({ siteDraft: v })} onUse=${() => siteDraft && this.change({ siteId: siteDraft })} />`}

          ${siteId && html`
            <${FilterBar} filters=${filters} menu=${this.renderSegmentMenu()} onRemove=${(i) => this.removeFilter(i)} onToggle=${(i) => this.toggleFilter(i)} onClear=${() => this.clearFilters()} />
            ${this.renderOverview()}

            <${RealtimePanel} state=${res.realtime} filtered=${filters.length > 0} onRetry=${() => this.load('realtime')} onVisible=${() => this.want('realtime')} />

            <div class="panel-grid">
              ${BREAKDOWN_GROUPS.map((group) => html`
                <${BreakdownGroup} group=${group} active=${tabs[group.id]} data=${res} limits=${this.state.limits} onLimit=${(slug, limit) => this.setLimit(slug, limit)} onTab=${(g, slug, visible) => this.setTab(g, slug, visible)}
                  onFilter=${(dimension, value) => this.addFilter(dimension, value)} onRetry=${(key) => this.load(key)} />`)}
            </div>

            <${GoalsPanel} onAuthExpired=${this.props.onAuthExpired} goals=${res.goals} propertyKeys=${res.properties} query=${query}
              onRetry=${(key) => this.load(key)} onVisible=${() => this.want('goals', 'properties')} />
            <${RevenuePanel} state=${res.revenue} onRetry=${() => this.load('revenue')} onVisible=${() => this.want('revenue')} />
            ${this.renderBehavioralPanels()}
          `}
        </main>
      </div>
    `;
  }
}

/* ── App shell ─────────────────────────────────────────────────────────── */

class App extends Component {
  constructor() {
    super();
    this.state = { checked: false, authenticated: false, setupRequired: false, showSetup: false, unreachable: false, share: null, shareEnded: false };
  }

  componentDidMount() {
    this.checkAuth();
    // Another share link opened in this tab changes only the fragment.
    window.addEventListener('hashchange', () => {
      if (readShareToken(location.hash) !== shareToken) location.reload();
    });
  }

  async checkAuth() {
    if (shareRequested) return this.checkShare();
    const res = await api.get('/api/auth/status');
    if (res.kind === 'ok') {
      const { authenticated, setup_required: setupRequired } = res.data;
      this.setState({ checked: true, authenticated, setupRequired, unreachable: false });
    } else {
      this.setState({ checked: true, authenticated: false, setupRequired: false, unreachable: res.kind === 'network' || res.kind === 'error' });
    }
  }

  /** Open a shared view: ask the server what this link is for. No login is involved. */
  async checkShare() {
    if (!shareToken) {
      this.setState({ checked: true, shareEnded: true });
      return;
    }
    const res = await api.get('/api/shared/session');
    if (res.kind === 'ok') this.setState({ checked: true, share: res.data, shareEnded: false, unreachable: false });
    else if (res.kind === 'network' || res.status >= 500) this.setState({ checked: true, unreachable: true });
    else this.setState({ checked: true, shareEnded: true });
  }

  /** Whether the server ended the session. The page must not claim so otherwise. */
  async logout() {
    const res = await api.send('POST', '/api/auth/logout');
    const ended = res.kind === 'ok' || res.kind === 'unauthorized';
    if (ended) this.setState({ authenticated: false });
    return ended;
  }

  render(_, { checked, authenticated, setupRequired, showSetup, unreachable }) {
    if (!checked) return html`<div class="loading-screen" role="status">Loading…</div>`;
    if (this.state.shareEnded) {
      return html`
        <main class="auth-overlay">
          <div class="auth-card share-ended">
            <h1><img src="/favicon.svg" alt="" width="28" height="28" /> Mallard Metrics</h1>
            <h2>This link no longer works</h2>
            <p class="auth-hint" role="alert">The share link is invalid, has expired, or was revoked. Ask whoever sent it for a new one.</p>
          </div>
        </main>`;
    }
    if (unreachable) {
      return html`
        <main class="auth-overlay">
          <div class="auth-card">
            <h1><img src="/favicon.svg" alt="" width="28" height="28" /> Mallard Metrics</h1>
            <p class="auth-error" role="alert">Cannot reach the server.</p>
            <button type="button" onClick=${() => { this.setState({ checked: false }); this.checkAuth(); }}>Try again</button>
          </div>
        </main>`;
    }
    // Before setup the API reports `authenticated: true` because reads are open,
    // a deliberate deployment mode. The setup form is reachable from the banner.
    if (this.state.share) {
      return html`
        <${Boundary} fallback=${html`<main class="auth-overlay"><div class="auth-card"><h1>Something went wrong</h1><p class="auth-error" role="alert">The dashboard hit an unexpected error.</p><button type="button" onClick=${() => location.reload()}>Reload</button></div></main>`}>
        <${Dashboard} share=${this.state.share} setupRequired=${false}
          onAuthExpired=${() => this.setState({ shareEnded: true })} />
        </${Boundary}>`;
    }
    if (!authenticated || showSetup) {
      return html`
        <${LoginForm} setupRequired=${setupRequired}
          onLogin=${() => this.setState({ showSetup: false }, () => this.checkAuth())}
          onCancel=${showSetup ? () => this.setState({ showSetup: false }) : null} />`;
    }
    return html`
      <${Boundary} fallback=${html`<main class="auth-overlay"><div class="auth-card"><h1>Something went wrong</h1><p class="auth-error" role="alert">The dashboard hit an unexpected error.</p><button type="button" onClick=${() => location.reload()}>Reload</button></div></main>`}>
      <${Dashboard} setupRequired=${setupRequired} onStartSetup=${() => this.setState({ showSetup: true })}
        onLogout=${setupRequired ? null : () => this.logout()}
        onAuthExpired=${() => this.setState({ authenticated: false })} />
      </${Boundary}>`;
  }
}

const root = document.getElementById('app');
root.replaceChildren();
render(html`<${App} />`, root);
