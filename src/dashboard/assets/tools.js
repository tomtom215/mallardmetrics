import { Component, createRef } from '/preact.js';
import { DASH, num, fmtDate, fmtHour, serializeFilters, parseFilters } from '/format.js';
import { shareLink, EXPIRY_CHOICES, expiryDays, linkStatusLabel } from '/share.js';
import { html, api, SkelRows, Empty, Panel } from '/base.js';
import { FILTER_LABELS } from '/view.js';

/* ── Copy and install ──────────────────────────────────────────────────── */

/** Copy text, with a selection fallback for plain-HTTP origins where the Clipboard API is blocked. */
export async function copyText(text, fallbackEl) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) {
    /* fall through to the selection fallback */
  }
  try {
    if (fallbackEl) {
      const range = document.createRange();
      range.selectNodeContents(fallbackEl);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      return document.execCommand('copy');
    }
  } catch (e) {
    /* nothing more to try */
  }
  return false;
}

export class CopyButton extends Component {
  constructor() {
    super();
    this.state = { status: '' };
  }

  componentWillUnmount() {
    clearTimeout(this.timer);
  }

  async copy() {
    const ok = await copyText(this.props.text, this.props.source?.current);
    this.setState({ status: ok ? 'Copied to clipboard' : 'Copy failed: select the text and copy it manually' });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.setState({ status: '' }), 2500);
  }

  render({ label = 'Copy' }, { status }) {
    return html`
      <button type="button" class="btn-secondary" onClick=${() => this.copy()}>${status === 'Copied to clipboard' ? 'Copied' : label}</button>
      <span class="sr-only" role="status">${status}</span>
      ${status && status !== 'Copied to clipboard' && html`<span class="copy-status" aria-hidden="true">${status}</span>`}
    `;
  }
}

export function snippetFor(site) {
  return `<script defer data-domain="${site || 'yourdomain.com'}"\n  src="${location.origin}/mallard.js"></script>`;
}

export function Snippet({ site }) {
  const code = snippetFor(site);
  const ref = createRef();
  return html`
    <div class="snippet">
      <pre class="snippet-code" tabindex="0" aria-label="Tracking snippet"><code ref=${ref}>${code}</code></pre>
      <${CopyButton} text=${code} source=${ref} label="Copy snippet" />
    </div>
  `;
}

export function InstallPanel({ site, onClose }) {
  return html`
    <${ToolPanel} id="install" title="Install the tracking snippet" subtitle=${`Add this to every page of ${site || 'your site'}, before the closing </head> tag.`} onClose=${onClose}>
      <${Snippet} site=${site} />
      <p class="muted">
        Pageviews are recorded automatically, including single-page-app navigation. Optional
        attributes such as <code>data-exclude</code>, <code>data-outbound</code> and${' '}
        <code>data-hash</code> are described in the documentation. Record a custom event
        or revenue from your own code with <code>mallard('signup')</code> or${' '}
        <code>mallard('purchase', { revenue: 49, currency: 'USD' })</code>.
      </p>
    </${ToolPanel}>
  `;
}

export function Welcome({ siteDraft, onDraft, onUse }) {
  return html`
    <${Panel} id="welcome" title="Welcome to Mallard Metrics" subtitle="No site has reported an event yet.">
      <p>Add the tracking snippet to your site. The site appears in the selector as soon as its first pageview arrives.</p>
      <form class="inline-controls" onSubmit=${(e) => { e.preventDefault(); onUse(); }}>
        <label for="welcome-site">Your site's domain<input id="welcome-site" type="text" value=${siteDraft} placeholder="example.com" autocomplete="off" onInput=${(e) => onDraft(e.target.value.trim())} /></label>
        <button type="submit" class="btn-secondary">Look up this site</button>
      </form>
      <${Snippet} site=${siteDraft} />
    </${Panel}>
  `;
}

/** A panel opened from the header: takes focus when it appears, closes with Escape. */
export class ToolPanel extends Component {
  constructor() {
    super();
    this.root = createRef();
  }

  componentDidMount() {
    const heading = this.root.current.querySelector('h2');
    if (heading) heading.focus();
    if (this.root.current.scrollIntoView) this.root.current.scrollIntoView({ block: 'nearest' });
  }

  render({ id, title, subtitle, onClose, children }) {
    return html`
      <div ref=${this.root} onKeyDown=${(e) => e.key === 'Escape' && onClose()}>
        <${Panel} id=${id} title=${title} subtitle=${subtitle} focusTitle=${true} actions=${html`<button type="button" class="btn-secondary" onClick=${onClose}>Close</button>`}>
          ${children}
        </${Panel}>
      </div>
    `;
  }
}

/* ── Authentication ────────────────────────────────────────────────────── */

/**
 * API key management. The plaintext key is returned once and never again, so it
 * stays on screen until dismissed rather than vanishing on the next render.
 */
/** Snapshot the data on the server. Admin only: a 403 or 409 is shown in the server's own words. */
export class BackupSection extends Component {
  constructor() {
    super();
    this.state = { busy: false, result: null };
  }

  async run() {
    this.setState({ busy: true, result: null });
    const res = await api.send('POST', '/api/admin/backup');
    if (res.kind === 'unauthorized') return this.props.onAuthExpired();
    this.setState({
      busy: false,
      result: res.kind === 'ok'
        ? { ok: true, ...res.data }
        : { ok: false, message: res.status === 403 ? 'This needs an admin key or an admin session.' : res.message },
    });
  }

  render(_, { busy, result }) {
    return html`
      <section aria-labelledby="backup-title">
        <h3 class="subhead" id="backup-title">Backup</h3>
        <p class="muted">Snapshot the database and event files into the server's <code>backups</code> folder while it keeps running. Restoring is done on the server.</p>
        <div class="inline-controls">
          <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => this.run()}>${busy ? 'Creating backup…' : 'Create backup'}</button>
        </div>
        <div role="status">
          ${result && result.ok && html`<p>Backup <strong>${result.name}</strong> created: <code>${result.path}</code> (${num(result.hot_rows)} recent events, ${num(result.parquet_files)} archive files).</p>`}
          ${result && !result.ok && html`<div class="placeholder placeholder-error">${result.message}</div>`}
        </div>
      </section>
    `;
  }
}

export class KeysPanel extends Component {
  constructor() {
    super();
    this.state = { keys: null, name: '', scope: 'ReadOnly', created: null, error: null, busy: false };
    this.keyRef = createRef();
  }

  componentDidMount() {
    this.load();
  }

  async load() {
    const result = await api.get('/api/keys');
    if (result.kind === 'unauthorized') return this.props.onAuthExpired();
    if (result.kind === 'ok') this.setState({ keys: result.data, error: null });
    else this.setState({ keys: this.state.keys || [], error: result.message });
  }

  async create(event) {
    event.preventDefault();
    const name = this.state.name.trim();
    if (!name) return;
    this.setState({ busy: true, error: null });
    const res = await api.send('POST', '/api/keys', { name, scope: this.state.scope });
    if (res.kind === 'unauthorized') return this.props.onAuthExpired();
    if (res.kind === 'ok') {
      this.setState({ created: res.data, name: '', busy: false });
      await this.load();
    } else {
      this.setState({ error: res.message, busy: false });
    }
  }

  async revoke(keyHash, name) {
    // A revoked key stops working immediately and cannot be restored, so the one
    // destructive action in this panel asks first.
    if (!window.confirm(`Revoke the API key "${name}"? Anything using it stops working immediately.`)) return;
    this.setState({ busy: true, error: null });
    const res = await api.send('DELETE', `/api/keys/${encodeURIComponent(keyHash)}`);
    if (res.kind === 'unauthorized') return this.props.onAuthExpired();
    this.setState({ busy: false, error: res.kind === 'ok' ? null : res.message });
    await this.load();
  }

  render({ onClose }, { keys, name, scope, created, error, busy }) {
    const live = (keys || []).filter((k) => !k.revoked);
    return html`
      <${ToolPanel} id="keys" title="API keys" onClose=${onClose}
        subtitle="Programmatic access to the stats endpoints. Keys are stored as SHA-256 hashes; the key itself is shown once.">
        ${created && html`
          <div class="banner banner-key" role="alert">
            <strong>Copy this key now — it is not shown again.</strong>
            <code class="key-value" ref=${this.keyRef}>${created.key}</code>
            <${CopyButton} text=${created.key} source=${this.keyRef} label="Copy key" />
            <button type="button" class="btn-secondary" onClick=${() => this.setState({ created: null })}>Done</button>
          </div>
        `}
        <form class="inline-controls" onSubmit=${(e) => this.create(e)}>
          <label>Name
            <input type="text" value=${name} maxlength="128" placeholder="grafana-scraper" autocomplete="off" onInput=${(e) => this.setState({ name: e.target.value })} required />
          </label>
          <label>Scope
            <select value=${scope} onChange=${(e) => this.setState({ scope: e.target.value })}>
              <option value="ReadOnly">Read only — stats endpoints</option>
              <option value="Admin">Admin — also key management and erasure</option>
            </select>
          </label>
          <button type="submit" disabled=${busy || !name.trim()}>Create key</button>
        </form>
        ${error && html`<div class="placeholder placeholder-error" role="alert">${error}</div>`}
        ${keys === null
          ? html`<${SkelRows} rows=${2} />`
          : live.length === 0
            ? html`<${Empty}>No API keys yet</${Empty}>`
            : html`
                <div class="table-scroll" tabindex="0" role="region" aria-label="API keys">
                  <table class="data-table">
                    <thead><tr><th scope="col">Name</th><th scope="col">Scope</th><th scope="col">Created</th><th scope="col">Fingerprint</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead>
                    <tbody>
                      ${live.map((key) => html`
                        <tr>
                          <td class="cell-text" title=${key.name}>${key.name}</td>
                          <td>${key.scope === 'Admin' ? 'Admin' : 'Read only'}</td>
                          <td>${fmtDate(key.created_at)}</td>
                          <td><code>${String(key.key_hash).slice(0, 12)}…</code></td>
                          <td><button type="button" class="btn-secondary" disabled=${busy} onClick=${() => this.revoke(key.key_hash, key.name)}>Revoke<span class="sr-only"> ${key.name}</span></button></td>
                        </tr>
                      `)}
                    </tbody>
                  </table>
                </div>
              `}
        <${BackupSection} onAuthExpired=${this.props.onAuthExpired} />
      </${ToolPanel}>
    `;
  }
}

/** "Oct 21, 2026, 2:05 PM" in UTC, for when something last happened. */
export const fmtWhen = (text) => (text ? `${fmtDate(text)}, ${fmtHour(text)}` : DASH);

/** The filters of a saved segment as a sentence fragment: "Browser is Chrome · Country is not US". */
export function describeSegment(text) {
  const filters = parseFilters(text, null);
  if (filters.length === 0) return text;
  return filters.map((f) => `${FILTER_LABELS[f.dimension] || f.dimension} ${f.negated ? 'is not' : 'is'} ${f.value}`).join(' · ');
}

/**
 * Saved segments for the selected site. A segment is a named set of filters
 * kept on the server; the toolbar's Segment menu applies one, and a share link
 * can be limited to one. Saving takes the filters currently on screen.
 */
export class SegmentsPanel extends Component {
  constructor() {
    super();
    this.state = { name: '', busy: false, error: null, editing: null, editName: '' };
  }

  async call(method, url, payload) {
    this.setState({ busy: true, error: null });
    const res = await api.send(method, url, payload);
    if (res.kind === 'unauthorized') {
      this.props.onAuthExpired();
      return false;
    }
    this.setState({ busy: false, error: res.kind === 'ok' ? null : res.message });
    if (res.kind === 'ok') await this.props.onChanged();
    return res.kind === 'ok';
  }

  async save(event) {
    event.preventDefault();
    const name = this.state.name.trim();
    const { site, filters } = this.props;
    if (!name || filters.length === 0) return;
    if (await this.call('POST', '/api/segments', { site_id: site, name, filters: serializeFilters(filters) })) this.setState({ name: '' });
  }

  async rename(segment, event) {
    event.preventDefault();
    const name = this.state.editName.trim();
    if (!name) return;
    if (await this.call('POST', `/api/segments/${encodeURIComponent(segment.id)}`, { name })) this.setState({ editing: null });
  }

  overwrite(segment) {
    return this.call('POST', `/api/segments/${encodeURIComponent(segment.id)}`, { filters: serializeFilters(this.props.filters) });
  }

  remove(segment) {
    // Links already made from a segment keep the filters they were made with.
    if (!window.confirm(`Delete the segment "${segment.name}"? Share links already made from it keep working.`)) return;
    return this.call('DELETE', `/api/segments/${encodeURIComponent(segment.id)}`);
  }

  render({ site, segments, filters, onApply, onClose, failed, onChanged }, { name, busy, error, editing, editName }) {
    const hasFilters = filters.length > 0;
    return html`
      <${ToolPanel} id="segments" title="Segments" onClose=${onClose}
        subtitle=${`Named sets of filters for ${site}. Pick one from the Segment menu to apply it, or limit a share link to one.`}>
        <form class="inline-controls" onSubmit=${(e) => this.save(e)}>
          <label>Name
            <input type="text" value=${name} maxlength="64" placeholder="Desktop Chrome" autocomplete="off" onInput=${(e) => this.setState({ name: e.target.value })} required />
          </label>
          <button type="submit" disabled=${busy || !name.trim() || !hasFilters}>Save current filters</button>
        </form>
        ${!hasFilters && html`<p class="muted">Click a value in any breakdown to add a filter, then save the filters as a segment.</p>`}
        ${hasFilters && html`<p class="muted">Saves: ${describeSegment(serializeFilters(filters))}</p>`}
        ${error && html`<div class="placeholder placeholder-error" role="alert">${error}</div>`}
        ${segments === null
          ? html`<${SkelRows} rows=${2} />`
          : failed
            ? html`<div class="placeholder placeholder-error" role="alert"><p>The saved segments could not be loaded.</p><button type="button" class="btn-secondary" onClick=${onChanged}>Retry</button></div>`
          : segments.length === 0
            ? html`<${Empty}>No segments for this site yet</${Empty}>`
            : html`
                <div class="table-scroll" tabindex="0" role="region" aria-label="Saved segments">
                  <table class="data-table">
                    <thead><tr><th scope="col">Name</th><th scope="col">Filters</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead>
                    <tbody>
                      ${segments.map((segment) => html`
                        <tr>
                          <td class="cell-text" title=${segment.name}>
                            ${editing === segment.id
                              ? html`<form class="inline-controls inline-edit" onSubmit=${(e) => this.rename(segment, e)}>
                                  <label><span class="sr-only">New name for ${segment.name}</span>
                                    <input type="text" value=${editName} maxlength="64" autocomplete="off" onInput=${(e) => this.setState({ editName: e.target.value })} required />
                                  </label>
                                  <button type="submit" disabled=${busy || !editName.trim()}>Save</button>
                                  <button type="button" class="btn-secondary" onClick=${() => this.setState({ editing: null })}>Cancel</button>
                                </form>`
                              : segment.name}
                          </td>
                          <td class="cell-wrap">${describeSegment(segment.filters)}</td>
                          <td>
                            <div class="row-actions">
                              <button type="button" class="btn-secondary" onClick=${() => onApply(segment)}>Apply<span class="sr-only"> ${segment.name}</span></button>
                              <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => this.setState({ editing: segment.id, editName: segment.name })}>Rename<span class="sr-only"> ${segment.name}</span></button>
                              <button type="button" class="btn-secondary" disabled=${busy || !hasFilters} title=${hasFilters ? 'Replace its filters with the ones on screen' : 'Add a filter first'} onClick=${() => this.overwrite(segment)}>Use current filters<span class="sr-only"> for ${segment.name}</span></button>
                              <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => this.remove(segment)}>Delete<span class="sr-only"> ${segment.name}</span></button>
                            </div>
                          </td>
                        </tr>
                      `)}
                    </tbody>
                  </table>
                </div>
              `}
      </${ToolPanel}>
    `;
  }
}

/**
 * Share links: a revocable, read-only, no-login view of one site, optionally
 * limited to a saved segment. The link is shown once, at creation; the server
 * keeps only a hash, so it cannot be shown again.
 */
export class SharePanel extends Component {
  constructor() {
    super();
    this.state = { links: null, label: '', segmentId: '', expiry: '30', created: null, error: null, busy: false };
    this.linkRef = createRef();
  }

  componentDidMount() {
    this.load();
  }

  async load() {
    const res = await api.get('/api/share-links');
    if (res.kind === 'unauthorized') return this.props.onAuthExpired();
    if (res.kind === 'ok') this.setState({ links: res.data, error: null });
    else this.setState({ links: this.state.links || [], error: res.message });
  }

  async create(event) {
    event.preventDefault();
    const label = this.state.label.trim();
    if (!label) return;
    const body = { label, site_id: this.props.site };
    if (this.state.segmentId) body.segment_id = this.state.segmentId;
    const days = expiryDays(this.state.expiry);
    if (days) body.expires_in_days = days;
    this.setState({ busy: true, error: null });
    const res = await api.send('POST', '/api/share-links', body);
    if (res.kind === 'unauthorized') return this.props.onAuthExpired();
    if (res.kind === 'ok') {
      const { token, ...link } = res.data;
      this.setState({ created: { ...link, url: shareLink(location.origin, token) }, label: '', busy: false });
      await this.load();
    } else {
      this.setState({ error: res.message, busy: false });
    }
  }

  async revoke(link) {
    if (!window.confirm(`Revoke the share link "${link.label}"? Anyone using it loses access on their next request.`)) return;
    this.setState({ busy: true, error: null });
    const res = await api.send('DELETE', `/api/share-links/${encodeURIComponent(link.id)}`);
    if (res.kind === 'unauthorized') return this.props.onAuthExpired();
    this.setState({ busy: false, error: res.kind === 'ok' ? null : res.message });
    await this.load();
  }

  render({ site, segments, onClose }, { links, label, segmentId, expiry, created, error, busy }) {
    const available = (segments || []).filter((s) => s.site_id === site);
    return html`
      <${ToolPanel} id="share" title="Share links" onClose=${onClose}
        subtitle="Give someone a read-only view of one site without a login. The link is shown once; revoke it here at any time.">
        ${created && html`
          <div class="banner banner-key" role="alert">
            <strong>Copy this link now — it is not shown again.</strong>
            <code class="key-value" ref=${this.linkRef}>${created.url}</code>
            <${CopyButton} text=${created.url} source=${this.linkRef} label="Copy link" />
            <button type="button" class="btn-secondary" onClick=${() => this.setState({ created: null })}>Done</button>
            <span class="banner-note">Anyone who has this link can see ${created.site_id}${created.segment ? ` (segment: ${created.segment})` : ''} until ${created.expires_at ? fmtDate(created.expires_at) : 'it is revoked'}. Treat it like a password.</span>
          </div>
        `}
        <form class="inline-controls" onSubmit=${(e) => this.create(e)}>
          <label>Label (private)
            <input type="text" value=${label} maxlength="128" placeholder="Q4 board pack" autocomplete="off" onInput=${(e) => this.setState({ label: e.target.value })} required />
          </label>
          <label>Segment
            <select value=${segmentId} onChange=${(e) => this.setState({ segmentId: e.target.value })}>
              <option value="">All traffic of ${site}</option>
              ${available.map((s) => html`<option value=${s.id}>${s.name}</option>`)}
            </select>
          </label>
          <label>Expires
            <select value=${expiry} onChange=${(e) => this.setState({ expiry: e.target.value })}>
              ${EXPIRY_CHOICES.map((c) => html`<option value=${c.value}>${c.label}</option>`)}
            </select>
          </label>
          <button type="submit" disabled=${busy || !label.trim() || !site}>Create link</button>
        </form>
        ${error && html`<div class="placeholder placeholder-error" role="alert">${error}</div>`}
        ${links === null
          ? html`<${SkelRows} rows=${2} />`
          : links.length === 0
            ? html`<${Empty}>No share links yet</${Empty}>`
            : html`
                <div class="table-scroll" tabindex="0" role="region" aria-label="Share links">
                  <table class="data-table share-table">
                    <thead><tr>
                      <th scope="col">Label</th><th scope="col">Site</th><th scope="col">Segment</th><th scope="col">Created</th>
                      <th scope="col">Expires</th><th scope="col">Last used</th><th scope="col">Status</th><th scope="col"><span class="sr-only">Actions</span></th>
                    </tr></thead>
                    <tbody>
                      ${links.map((link) => html`
                        <tr>
                          <td class="cell-text" title=${link.label}>${link.label}</td>
                          <td class="cell-text" title=${link.site_id}>${link.site_id}</td>
                          <td class="cell-text" title=${link.filters || ''}>${link.segment || 'All traffic'}</td>
                          <td>${fmtDate(link.created_at)}</td>
                          <td>${link.expires_at ? fmtDate(link.expires_at) : 'Never'}</td>
                          <td>${link.last_used_at ? fmtWhen(link.last_used_at) : 'Never'}</td>
                          <td><span class=${`status status-${link.status}`}>${linkStatusLabel(link.status)}</span></td>
                          <td>${link.status === 'active'
                            ? html`<button type="button" class="btn-secondary" disabled=${busy} onClick=${() => this.revoke(link)}>Revoke<span class="sr-only"> ${link.label}</span></button>`
                            : null}</td>
                        </tr>
                      `)}
                    </tbody>
                  </table>
                </div>
              `}
      </${ToolPanel}>
    `;
  }
}

export class LoginForm extends Component {
  constructor() {
    super();
    this.state = { error: null, busy: false };
    this.input = createRef();
  }

  componentDidMount() {
    if (this.input.current) this.input.current.focus();
  }

  async submit(event) {
    event.preventDefault();
    const password = event.target.elements.password.value;
    this.setState({ busy: true, error: null });
    const res = await api.send('POST', this.props.setupRequired ? '/api/auth/setup' : '/api/auth/login', { password });
    if (res.kind === 'ok') {
      this.props.onLogin();
      return;
    }
    this.setState({ error: res.kind === 'unauthorized' ? 'That password is not correct.' : res.message, busy: false });
  }

  render({ setupRequired, onCancel }, { error, busy }) {
    return html`
      <main class="auth-overlay">
        <form class="auth-card" onSubmit=${(e) => this.submit(e)}>
          <h1><img src="/favicon.svg" alt="" width="28" height="28" /> Mallard Metrics</h1>
          <h2>${setupRequired ? 'Set admin password' : 'Sign in'}</h2>
          <p class="auth-hint" id="auth-hint">
            ${setupRequired ? 'No password is set yet. Choose one to protect this dashboard. At least 12 characters.' : 'Enter your admin password to continue.'}
          </p>
          <label class="sr-only" for="password">Admin password</label>
          <input id="password" ref=${this.input} type="password" name="password" placeholder="Password" minlength=${setupRequired ? 12 : 1}
            autocomplete=${setupRequired ? 'new-password' : 'current-password'} aria-describedby="auth-hint" required />
          ${error && html`<p class="auth-error" role="alert">${error}</p>`}
          <button type="submit" disabled=${busy}>${busy ? 'Working…' : setupRequired ? 'Set password' : 'Sign in'}</button>
          ${onCancel && html`<button type="button" class="btn-secondary" onClick=${onCancel}>Not now</button>`}
        </form>
      </main>
    `;
  }
}
