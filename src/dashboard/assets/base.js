import { h, Component, createRef } from '/preact.js';
import htm from '/htm.js';
import { Api } from '/api.js';
import { readShareToken, wantsSharedView, makeShareFetch } from '/share.js';

export const html = htm.bind(h);
// A shared view is opened with  /#share=<token>.  The token lives in the URL
// fragment, which no browser sends to a server, and in memory here; the API
// client then speaks for the link (see share.js). Anything else is the ordinary
// dashboard.
export const shareToken = readShareToken(location.hash);
export const shareRequested = wantsSharedView(location.hash);
export const api = new Api(shareToken ? { fetchImpl: makeShareFetch(shareToken) } : {});
// The browser check reads this to prove a cold load stayed within the server's
// concurrency cap and never had to fall back on retries.
window.__mallardApi = api.stats;

/* ── Preferences ───────────────────────────────────────────────────────── */

// A viewer of a shared link shares this origin with the admin dashboard, so it
// gets its own key, and keeps only its theme: no site, filters or other state
// of the admin's browser is read or overwritten.
export const STORAGE_KEY = shareRequested ? 'mallard.share.v1' : 'mallard.dashboard.v2';

/** Read persisted UI state. Storage can throw in private mode. */
export function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
  } catch (e) {
    return {};
  }
}

export function savePrefs(prefs) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(shareRequested ? { theme: prefs.theme } : prefs));
  } catch (e) {
    /* storage unavailable; preferences simply do not persist */
  }
}

/* ── Loading, error and empty states ───────────────────────────────────── */

export function Skel({ width, height, className = '' }) {
  const style = {};
  if (width) style.width = width;
  if (height) style.height = height;
  return html`<span class=${`skeleton ${className}`} style=${style} aria-hidden="true"></span>`;
}

export function SkelRows({ rows = 5 }) {
  return html`
    <div class="skel-rows" role="status" aria-label="Loading">
      ${Array.from({ length: rows }, (_, i) => html`<${Skel} className="skel-row" width=${`${95 - (i % 3) * 12}%`} />`)}
    </div>
  `;
}

/**
 * Placeholder for a ten-row table, sized to the real thing (a header plus ten
 * rows), so the panels below do not jump down when a breakdown arrives.
 */
export function SkelTable({ rows = 11 }) {
  return html`
    <div class="skel-rows skel-table" role="status" aria-label="Loading">
      ${Array.from({ length: rows }, (_, i) => html`<${Skel} className="skel-row" width=${`${96 - (i % 3) * 10}%`} />`)}
    </div>
  `;
}

export function SkelCards({ count = 8 }) {
  return html`
    <div class="metrics-grid" role="status" aria-label="Loading">
      ${Array.from({ length: count }, () => html`<div class="metric-card"><${Skel} className="skel-value" /><${Skel} className="skel-label" /></div>`)}
    </div>
  `;
}

export function SkelChart() {
  return html`<div class="chart-plot" role="status" aria-label="Loading"><${Skel} className="skel-chart" /></div>`;
}

/**
 * Catches a render crash caused by an unexpected payload shape, so one panel
 * degrades to a sentence instead of blanking the whole page.
 */
export class Boundary extends Component {
  constructor() {
    super();
    this.state = { failed: false };
  }

  componentDidCatch(error) {
    console.error('dashboard panel failed to render', error);
    this.setState({ failed: true });
  }

  componentDidUpdate(prev) {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }

  render({ children, fallback }, { failed }) {
    if (failed) {
      return (
        fallback ||
        html`<div class="placeholder placeholder-error">This panel could not display the server's response.</div>`
      );
    }
    return children;
  }
}

/** Calls `fn(data)` inside a component so a throw is caught by the nearest Boundary. */
export function Render({ fn, data }) {
  return fn(data);
}

/** The explanation shown wherever the `behavioral` extension is missing. */
export function BehavioralHelp({ detail }) {
  return html`
    <div class="placeholder placeholder-unavailable behavioral-help">
      <strong>This report is unavailable on this server</strong>
      <p>
        Funnels, retention, sequences and flow need DuckDB's${' '}<code>behavioral</code> extension,
        which is not loaded. Everything else is unaffected.
      </p>
      <details>
          <summary>How to fix it</summary>
          <ol>
            <li>Look for a <code>behavioral</code> line in the server log; it names the reason.</li>
            <li>
              The extension is installed from the DuckDB community repository at start-up, so the
              server needs outbound HTTP access (port 80) to it. Offline hosts can place the extension file in
              the extension directory (<code>MALLARD_EXTENSION_DIR</code>, default${' '}
              <code>&lt;data dir&gt;/extensions</code>).
            </li>
            <li>
              That directory must be writable. On a read-only container, mount the data volume
              read-write.
            </li>
            <li>Restart the server, then reload this page.</li>
          </ol>
          ${detail && html`<p class="muted">The server said: ${detail}</p>`}
      </details>
    </div>
  `;
}

/**
 * The explanation shown wherever a report needs exact timestamps.
 *
 * `gdpr_mode` rounds every event to the top of its hour, which destroys the
 * order and spacing of events inside the hour that sessions, funnels, sequences
 * and flow are built from. That is a deliberate privacy setting, not a failure,
 * so it is presented as information in the accent colour, with no error styling.
 */
export function RoundedHelp({ compactView }) {
  return html`
    <div class="placeholder placeholder-info rounded-help">
      <strong>This report needs session data that gdpr_mode rounds away</strong>
      <p>
        ${compactView
          ? 'Timestamps are rounded to the hour, so visits cannot be reconstructed.'
          : html`With <code>gdpr_mode</code> every timestamp is rounded to the hour. The server then
              cannot tell which events belong to one visit or in what order they happened, so it does
              not report visits, bounce rate, visit duration, funnels, sequences, flow or entry and
              exit pages. Visitors, pageviews, breakdowns, goals, revenue and weekly retention are
              unaffected.`}
      </p>
      ${!compactView &&
      html`<p class="muted">
        This is the privacy setting working as designed. To get these reports, turn off${' '}
        <code>gdpr_mode</code> (or <code>round_timestamps</code>) and restart; the data collected
        from then on keeps its exact times.
      </p>`}
    </div>
  `;
}

/** Why a report is unavailable: the extension is missing, or timestamps are rounded. */
export function Unavailable({ reason, detail, compactView }) {
  return reason === 'rounded'
    ? html`<${RoundedHelp} compactView=${compactView} />`
    : html`<${BehavioralHelp} detail=${detail} />`;
}

/**
 * Renders whichever of loading, unavailable, failed or loaded applies, then
 * hands loaded data to `render`. While a refresh is under way the previous
 * data stays on screen, dimmed, so the layout does not jump.
 */
export function Async({ state, onRetry, skeleton, render: renderData, behavioral }) {
  const first = !state || (state.loading && state.kind !== 'ok');
  if (first) return skeleton || html`<${SkelRows} />`;
  if (state.kind === 'unavailable') {
    return html`<${Unavailable} reason=${state.reason} detail=${state.message} compactView=${behavioral === 'compact'} />`;
  }
  if (state.kind === 'network') {
    // A lost connection hits every panel at once. The banner at the top says so
    // and offers the one Retry; repeating the sentence and button in all twenty
    // panels buried the page in identical errors.
    return html`<div class="placeholder placeholder-offline" role="status">Waiting for the server…</div>`;
  }
  if (state.kind === 'timeout') {
    return html`
      <div class="placeholder placeholder-notice">
        <strong>${state.message}</strong>
        <p>
          The server stopped it at its time limit. Choose a shorter date range or remove a filter, then
          try again.
        </p>
        ${onRetry && html`<button type="button" class="btn-secondary" onClick=${onRetry}>Try again</button>`}
      </div>
    `;
  }
  if (state.kind === 'busy') {
    return html`
      <div class="placeholder placeholder-notice">
        <strong>${state.message}</strong>
        <p>It is answering other requests. Try again in a moment.</p>
        ${onRetry && html`<button type="button" class="btn-secondary" onClick=${onRetry}>Try again</button>`}
      </div>
    `;
  }
  if (state.kind === 'error') {
    return html`
      <div class="placeholder placeholder-error">
        <p>${state.message}</p>
        ${onRetry && html`<button type="button" class="btn-secondary" onClick=${onRetry}>Retry</button>`}
      </div>
    `;
  }
  if (state.kind !== 'ok') return skeleton || html`<${SkelRows} />`;
  return html`
    <div class=${state.loading ? 'is-stale' : ''} aria-busy=${state.loading ? 'true' : 'false'}>
      <${Boundary} resetKey=${state}><${Render} fn=${renderData} data=${state.data} /></${Boundary}>
    </div>
  `;
}

export const Empty = ({ children }) => html`<div class="placeholder">${children}</div>`;

/** Calls `onVisible` once when it scrolls near the viewport, so off-screen panels load lazily. */
export class Sentinel extends Component {
  constructor() {
    super();
    this.mark = createRef();
  }

  componentDidMount() {
    if (!('IntersectionObserver' in window)) {
      this.props.onVisible();
      return;
    }
    this.io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          this.io.disconnect();
          this.props.onVisible();
        }
      },
      { rootMargin: '500px 0px' },
    );
    this.io.observe(this.mark.current);
  }

  componentWillUnmount() {
    if (this.io) this.io.disconnect();
  }

  render() {
    return html`<span class="sentinel" ref=${this.mark} aria-hidden="true"></span>`;
  }
}

export function Panel({ id, title, subtitle, children, actions, focusTitle }) {
  const titleId = `${id}-title`;
  return html`
    <section class="panel" id=${id} aria-labelledby=${titleId}>
      <header class="panel-header">
        <div>
          <h2 id=${titleId} tabindex=${focusTitle ? '-1' : undefined}>${title}</h2>
          ${subtitle && html`<p class="panel-subtitle">${subtitle}</p>`}
        </div>
        ${actions}
      </header>
      ${children}
    </section>
  `;
}

/** Segmented control: a group of toggle buttons with a visible selected state. */
export function Segmented({ label, options, value, onChange, pressedOverride }) {
  return html`
    <div class="segmented" role="group" aria-label=${label}>
      ${options.map((o) => {
        const on = pressedOverride ? pressedOverride(o.value) : o.value === value;
        return html`<button type="button" class=${`seg${on ? ' seg-on' : ''}`} aria-pressed=${on ? 'true' : 'false'} title=${o.title} onClick=${() => onChange(o.value)}>${o.label}</button>`;
      })}
    </div>
  `;
}
