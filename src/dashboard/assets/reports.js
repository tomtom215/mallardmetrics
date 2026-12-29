import { Component } from '/preact.js';
import { num, pct, money, fmtDate, retentionCellState } from '/format.js';
import { html, api, SkelTable, SkelCards, Async, Empty, Sentinel, Panel } from '/base.js';
import { LIMIT_STEPS, SESSION_COLUMNS, TAB_HELP, RETENTION_WEEKS, RETENTION_MIN_ROTATION_DAYS, FILTER_LABELS, FILTERABLE_SLUGS, REALTIME_REFRESH_MS, valueLabel } from '/view.js';

/**
 * Relative change from `before` to `after`, as a rendered chip.
 *
 * Returns null when there is nothing honest to say: no comparison was
 * requested, a value is missing, or the baseline was zero. "Up from zero" has no
 * percentage, and showing one anyway is the kind of number people quote in a
 * meeting.
 */
export function Delta({ before, after, invert, points }) {
  if (typeof before !== 'number' || typeof after !== 'number' || (before === 0 && !points)) return null;
  // A rate is compared in percentage points: 40% to 41% is one point, and
  // calling it 2.5% invites reading it as the rate.
  const change = points ? after - before : (after - before) / before;
  if (!Number.isFinite(change)) return null;

  const rounded = Math.round(change * 1000) / 10;
  const unit = points ? ' pts' : '%';
  if (rounded === 0) {
    return html`<div class="metric-delta metric-delta-flat">±0${unit}<span class="sr-only"> versus the comparison period</span></div>`;
  }
  // For bounce rate, down is the good direction, so the colour follows the
  // metric's meaning, not the arithmetic sign.
  const good = invert ? rounded < 0 : rounded > 0;
  return html`
    <div class=${`metric-delta ${good ? 'metric-delta-up' : 'metric-delta-down'}`}>
      <span aria-hidden="true">${rounded > 0 ? '▲' : '▼'}</span> ${Math.abs(rounded).toLocaleString('en', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}${unit}
      <span class="sr-only"> ${rounded > 0 ? 'higher' : 'lower'} than the comparison period</span>
    </div>
  `;
}

// What each headline figure means, in the server's own terms. The same words
// are the hover text on a card and the list under the cards, so a reader who
// never opens the list still gets the one-line version.
export const HELP = {
  visitors: 'Distinct visitor IDs. IDs are replaced on a schedule the server sets (visitor_salt_rotation_days), so over a long range one person can be counted more than once.',
  pageviews: 'Page loads, including navigation inside single-page apps.',
  events: 'Every recorded event: pageviews plus custom events such as sign-ups.',
  viewsPerVisitor: 'Pageviews divided by unique visitors.',
  visits: 'A run of one visitor’s events with no gap longer than the session window (30 minutes by default). Only visits containing at least one pageview count.',
  bounce: 'The share of visits that were exactly one event, and that event a pageview. A visit with one pageview and a click or other custom event is not a bounce.',
  duration: 'Time from a visit’s first event to its last, averaged over visits. A one-event visit lasts 0 seconds, so a high bounce rate pulls this down.',
  viewsPerVisit: 'Pageviews divided by visits.',
};
export const DEFINITIONS = [
  ['Unique visitors', HELP.visitors],
  ['Pageviews and events', 'A pageview is a page load. Total events add custom events (sign-ups, clicks you track, purchases) to that.'],
  ['Visit', HELP.visits + ' Custom events keep a visit alive, so a visitor who watches a video between two pageviews stays in one visit.'],
  ['Bounce rate', HELP.bounce],
  ['Visit duration', HELP.duration],
  ['Views per visit', 'Pageviews divided by visits. Views per visitor divides by people instead, so it is higher whenever people come back.'],
  ['Entry and exit pages', 'The entry page is the first pageview of a visit and the exit page is the last. Each counts visits, not pageviews.'],
  ['Filters', 'A filter keeps every visit that contains at least one matching event, and measures that visit in full. Filtering to one page therefore does not turn two-page visits into bounces.'],
  ['Date ranges', 'All dates are UTC. “Today” is midnight UTC until now. “7D” is the last seven days including today, and likewise 30D and 90D; 12M is the twelve months ending today.'],
];

export function MetricCard({ label, value, full, hint, muted, delta, help }) {
  return html`
    <div class=${`metric-card${muted ? ' metric-muted' : ''}`} title=${help}>
      <dt class="metric-label">${label}</dt>
      <dd class="metric-value" title=${full}>${value}</dd>
      ${delta && html`<dd class="metric-extra">${delta}</dd>`}
      ${hint && html`<dd class="metric-hint">${hint}</dd>`}
    </div>
  `;
}

/** A ranked list with an inline bar for relative magnitude. */
export function BreakdownList({ rows, label = 'Value', slug = '', columns, onFilter, caption, empty = 'No data for this period' }) {
  if (!rows || rows.length === 0) return html`<${Empty}>${empty}</${Empty}>`;
  const cols = columns || [['Visitors', 'visitors'], ['Pageviews', 'pageviews']];
  const max = Math.max(...rows.map((r) => r[cols[0][1]] || 0), 1);
  return html`
    <table class="data-table breakdown-table">
      ${caption && html`<caption class="sr-only">${caption}</caption>`}
      <thead>
        <tr>
          <th scope="col">${label}</th>
          ${cols.map(([name]) => html`<th scope="col" class="numeric">${name}</th>`)}
        </tr>
      </thead>
      <tbody>
        ${rows.map((row) => {
          const value = valueLabel(slug, row.value);
          return html`
            <tr>
              <td class="bar-cell">
                <span class="bar" style=${{ width: `${Math.max(1, ((row[cols[0][1]] || 0) / max) * 100)}%` }} aria-hidden="true"></span>
                ${onFilter
                  ? html`<button type="button" class="bar-label bar-link" title=${`${value} - click to filter everything to this`} onClick=${() => onFilter(row.value == null ? '(unknown)' : row.value)}>${value}</button>`
                  : html`<span class="bar-label" title=${value}>${value}</span>`}
              </td>
              ${cols.map(([, key, fmt], i) => html`<td class="numeric">${(fmt || num)(row[key])}${i === 0 && row.comparison && html`<span class="row-delta"><${Delta} before=${row.comparison[key]} after=${row[key]} /></span>`}</td>`)}
            </tr>
          `;
        })}
      </tbody>
    </table>
  `;
}

/** The active segment, with a chip per condition. */
export function FilterBar({ filters, onRemove, onToggle, onClear, menu }) {
  const active = filters && filters.length > 0;
  if (!active && !menu) return null;
  return html`
    <div class="filter-bar" role="region" aria-label="Active filters">
      ${menu}
      ${active && html`<span class="filter-bar-label">Filtered by</span>`}
      ${(active ? filters : []).map(
        (f, i) => html`
          <span class="filter-chip">
            <span class="filter-chip-dim">${FILTER_LABELS[f.dimension] || f.dimension}</span>
            <button
              type="button"
              class="filter-chip-op"
              title="Switch between is and is not"
              onClick=${() => onToggle(i)}
            >${f.negated ? 'is not' : 'is'}</button>
            <span class="filter-chip-value" title=${f.value}>${valueLabel(f.dimension, f.value)}</span>
            <button
              type="button"
              class="filter-chip-remove"
              aria-label=${`Remove filter: ${FILTER_LABELS[f.dimension] || f.dimension} ${f.negated ? 'is not' : 'is'} ${f.value}`}
              onClick=${(e) => {
                // The button is about to disappear; leave focus somewhere near it.
                const bar = e.currentTarget.closest('.filter-bar');
                onRemove(i);
                requestAnimationFrame(() => {
                  const left = bar.isConnected ? [...bar.querySelectorAll('.filter-chip-remove')] : [];
                  (left[Math.min(i, left.length - 1)] ?? document.getElementById('main'))?.focus();
                });
              }}
            >×</button>
          </span>
        `,
      )}
      ${active && html`<button type="button" class="filter-clear" onClick=${onClear}>Clear all</button>`}
    </div>
  `;
}

/** Tabbed group of breakdowns sharing one panel. Fully keyboard operable. */
export function BreakdownGroup({ group, active, data, limits, onTab, onFilter, onRetry, onLimit }) {
  const current = data[`bd:${active}`];
  const filterable = FILTERABLE_SLUGS.has(active);
  const tabLabel = group.tabs.find((t) => t.slug === active).label;
  const slugs = group.tabs.map((t) => t.slug);
  const limit = limits[active] || LIMIT_STEPS[0];
  const onKey = (event) => {
    const i = slugs.indexOf(active);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: slugs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const slug = slugs[(next + slugs.length) % slugs.length];
    onTab(group, slug);
    requestAnimationFrame(() => document.getElementById(`tab-${slug}`)?.focus());
  };
  const panelId = `bd-${group.id}`;
  const render = (rows) => {
    const sessionCols = SESSION_COLUMNS[active];
    // Older servers do not send `sessions`; fall back to the plain columns.
    const columns = sessionCols && rows.length > 0 && rows.every((r) => typeof r.sessions === 'number') ? sessionCols : undefined;
    const more = rows.length >= limit && limit < LIMIT_STEPS[LIMIT_STEPS.length - 1];
    const nextLimit = LIMIT_STEPS[LIMIT_STEPS.indexOf(limit) + 1];
    const scrolls = limit > LIMIT_STEPS[0] && rows.length > LIMIT_STEPS[0];
    return html`
      ${TAB_HELP[active] && html`<p class="table-note muted">${TAB_HELP[active]}</p>`}
      <div class=${scrolls ? 'breakdown-scroll' : ''} tabindex=${scrolls ? '0' : undefined} role=${scrolls ? 'region' : undefined} aria-label=${scrolls ? `${tabLabel}, ${rows.length} rows` : undefined}>
        <${BreakdownList} rows=${rows} slug=${active} label=${FILTER_LABELS[active] || tabLabel} columns=${columns} caption=${`${group.title}: ${tabLabel}`} onFilter=${filterable ? (value) => onFilter(active, value) : null} />
      </div>
      ${(more || limit > LIMIT_STEPS[0]) &&
      html`
        <div class="list-more">
          ${more && html`<button type="button" class="btn-link" onClick=${() => onLimit(active, nextLimit)}>Show more (up to ${nextLimit})</button>`}
          ${limit > LIMIT_STEPS[0] && html`<button type="button" class="btn-link" onClick=${() => onLimit(active, LIMIT_STEPS[0])}>Show top ${LIMIT_STEPS[0]}</button>`}
          <span class="muted" aria-live="polite">Showing ${num(rows.length)} ${rows.length === 1 ? 'row' : 'rows'}</span>
        </div>
      `}
    `;
  };
  return html`
    <${Panel} id=${panelId} title=${group.title}>
      <${Sentinel} onVisible=${() => onTab(group, active, true)} />
      <div class="tab-strip" role="tablist" aria-label=${`${group.title} breakdowns`} onKeyDown=${onKey}>
        ${group.tabs.map(
          (tab) => html`
            <button
              type="button"
              role="tab"
              id=${`tab-${tab.slug}`}
              aria-selected=${active === tab.slug ? 'true' : 'false'}
              aria-controls=${`${panelId}-body`}
              tabindex=${active === tab.slug ? '0' : '-1'}
              class=${`tab${active === tab.slug ? ' tab-active' : ''}`}
              onClick=${() => onTab(group, tab.slug)}
            >${tab.label}</button>
          `,
        )}
      </div>
      <div class="tab-panel" id=${`${panelId}-body`} role="tabpanel" aria-labelledby=${`tab-${active}`}>
        <${Async}
          state=${current}
          behavioral="compact"
          skeleton=${html`<${SkelTable} />`}
          onRetry=${() => onRetry(`bd:${active}`)}
          render=${render}
        />
      </div>
    </${Panel}>
  `;
}

export function RealtimePanel({ state, onRetry, onVisible, filtered }) {
  return html`
    <${Panel} id="realtime" title="Right now" subtitle=${state && state.kind === 'ok' ? `Last ${state.data.window_minutes} minutes` : undefined}>
      <${Sentinel} onVisible=${onVisible} />
      <${Async}
        state=${state}
        onRetry=${onRetry}
        skeleton=${html`<${SkelTable} rows=${8} />`}
        render=${(data) => {
          const max = Math.max(...data.per_minute, 1);
          const total = data.per_minute.reduce((a, b) => a + b, 0);
          if (data.current_visitors === 0 && total === 0) {
            return html`
              <div class="placeholder realtime-empty">
                <strong>No one is on ${filtered ? 'the filtered part of ' : ''}the site right now</strong>
                <p>
                  No pageviews in the last ${data.window_minutes} minutes${filtered ? ' that match the active filters' : ''}.
                  This panel checks again every ${REALTIME_REFRESH_MS / 1000} seconds${state.offline ? html` <span class="offline-tag">(offline, retrying)</span>` : ''}.
                </p>
              </div>
            `;
          }
          return html`
            <div class="realtime">
              <div class="realtime-headline">
                <div class="realtime-count">${num(data.current_visitors)}</div>
                <div class="realtime-label">current visitors${state.offline ? html` <span class="offline-tag">offline, retrying</span>` : ''}</div>
              </div>
              <div class="realtime-spark" role="img" aria-label=${`${num(total)} pageviews in the last ${data.window_minutes} minutes, one bar per minute`}>
                ${data.per_minute.map((value, i) => html`<span class="spark-bar" title=${`${num(value)} ${i === data.per_minute.length - 1 ? 'in the current minute' : `${data.per_minute.length - 1 - i} min ago`}`} style=${{ height: `${Math.max(4, (value / max) * 100)}%` }}></span>`)}
              </div>
            </div>
            <div class="realtime-lists">
              <div>
                <h3>Top pages</h3>
                <${BreakdownList} rows=${data.top_pages} label="Page" columns=${[['Visitors', 'visitors']]} caption="Top pages right now" empty="No pageviews in this window" />
              </div>
              <div>
                <h3>Top sources</h3>
                <${BreakdownList} rows=${data.top_sources} label="Source" columns=${[['Visitors', 'visitors']]} caption="Top sources right now" empty="No sources in this window" />
              </div>
            </div>
          `;
        }}
      />
    </${Panel}>
  `;
}

export function FunnelChart({ steps, specs }) {
  if (steps.length === 0) return html`<${Empty}>No funnel data</${Empty}>`;
  const entered = steps[0].visitors;
  return html`
    <ol class="funnel">
      ${steps.map(
        (step, i) => html`
          <li class="funnel-step">
            <div class="funnel-meta">
              <span class="funnel-step-name">Step ${step.step}${specs[i] ? html` <code title=${specs[i]}>${specs[i]}</code>` : ''}</span>
              <span class="funnel-step-figures">
                ${num(step.visitors)} visitors · ${pct(step.conversion_rate)} of entrants
                ${step.dropped_off > 0 ? html`<span class="funnel-drop">−${num(step.dropped_off)} dropped</span>` : null}
              </span>
            </div>
            <div class="funnel-track" aria-hidden="true">
              <div class="funnel-fill" style=${{ width: `${entered > 0 ? (step.visitors / entered) * 100 : 0}%` }}></div>
            </div>
          </li>
        `,
      )}
    </ol>
  `;
}

/**
 * Weekly cohorts.
 *
 * A cell is only a percentage when its week is over. Weeks that have not
 * finished (`complete_weeks`) are not yet a measurement, and printing them as 0%
 * told people nobody came back when the week had simply not happened. A cohort
 * whose first week began before the report's start (`partial_first_week`) is
 * missing the visitors first seen earlier that week, so it is labelled.
 */
export function RetentionGrid({ data }) {
  const { cohorts, identity_supports_cohorts: supported, visitor_salt_rotation_days: rotation } = data;
  // An informational note, not an error: nothing is broken, the server is set up
  // to forget visitors faster than this report needs it to remember them.
  const notice =
    supported === false &&
    html`
      <div class="notice notice-info" role="note">
        <strong>Weeks after the first cannot be measured with the current setting.</strong>
        Retention follows the same visitor from one week to the next, but this server replaces visitor
        IDs${Number.isFinite(rotation) ? html` every ${rotation} day${rotation === 1 ? '' : 's'}` : ' sooner than that'}, so a returning visitor looks like a new one. To measure ${RETENTION_WEEKS}-week
        cohorts, set <code>visitor_salt_rotation_days</code> (environment variable${' '}
        <code>MALLARD_VISITOR_SALT_ROTATION_DAYS</code>) to at least ${RETENTION_MIN_ROTATION_DAYS} and
        restart. It applies to events collected from then on, and a longer setting lets a visitor be
        recognised for longer.
      </div>
    `;
  if (!cohorts || cohorts.length === 0) {
    return html`${notice}<${Empty}>No cohorts in this period</${Empty}>`;
  }
  const width = Math.max(...cohorts.map((c) => c.retained.length));
  const stateOf = (row, i) => retentionCellState(row, i, supported);
  const anyPending = cohorts.some((row) => row.retention_rates.some((_, i) => stateOf(row, i) === 'pending'));
  const anyPartial = cohorts.some((row) => row.partial_first_week);
  return html`
    ${notice}
    <div class="table-scroll retention-scroll" tabindex="0" role="region" aria-label="Retention cohort table. Scroll sideways to see later weeks.">
      <table class="data-table retention-table">
        <caption class="sr-only">Share of each weekly cohort that returned in each following week</caption>
        <thead>
          <tr>
            <th scope="col">Cohort (week of)</th>
            <th scope="col" class="numeric">Size</th>
            ${Array.from({ length: width }, (_, i) => html`<th scope="col" class="numeric" title=${i === 0 ? 'The cohort week itself' : `${i} week${i === 1 ? '' : 's'} later`}>${i === 0 ? 'Week 0' : `Week ${i}`}</th>`)}
          </tr>
        </thead>
        <tbody>
          ${cohorts.map(
            (row) => html`
              <tr>
                <th scope="row">
                  ${fmtDate(row.cohort_date)}
                  ${row.partial_first_week && html` <span class="tag" title="This cohort's first week began before the report's start date, so visitors first seen earlier that week are not counted.">partial week</span>`}
                </th>
                <td class="numeric">${num(row.cohort_size)}</td>
                ${row.retention_rates.map((rate, i) =>
                  stateOf(row, i) === 'value'
                    ? html`<td class="numeric retention-cell" style=${{ '--r': Math.min(1, Math.max(0, rate)) }} title=${`${num(row.retained[i])} of ${num(row.cohort_size)}`}>${pct(rate, 0)}</td>`
                    : html`<td class="numeric retention-pending" title=${stateOf(row, i) === 'unmeasurable' ? 'Not measurable: visitor IDs do not last this long' : 'This week has not finished yet'}><span aria-hidden="true">–</span><span class="sr-only">${stateOf(row, i) === 'unmeasurable' ? 'not measurable' : 'not finished yet'}</span></td>`,
                )}
              </tr>
            `,
          )}
        </tbody>
      </table>
    </div>
    ${(anyPending || anyPartial) &&
    html`<p class="table-note muted">
      ${anyPending ? html`A dash means that week has not finished yet, so there is nothing to compare. ` : ''}
      ${anyPartial ? html`A partial-week cohort began before the start of the report, so it leaves out visitors first seen earlier that week.` : ''}
    </p>`}
  `;
}

export function MoneyTable({ rows, label }) {
  return html`
    <div class="table-scroll" tabindex="0" role="region" aria-label="Scrollable table">
      <table class="data-table">
        <thead><tr><th scope="col">${label}</th><th scope="col" class="numeric">Revenue</th><th scope="col" class="numeric">Orders</th></tr></thead>
        <tbody>
          ${rows.map((row) => html`<tr>
            <td class="cell-text" title=${row.value}>${row.value}</td>
            <td class="numeric">${money(row.total, row.currency)}</td>
            <td class="numeric">${num(row.transactions)}</td>
          </tr>`)}
        </tbody>
      </table>
    </div>
  `;
}

export function RevenuePanel({ state, onRetry, onVisible }) {
  const report = state && state.kind === 'ok' ? state.data : null;
  const none = report && Array.isArray(report.by_currency) && report.by_currency.length === 0;
  return html`
    <${Panel} id="revenue" title="Revenue" subtitle=${none ? 'Send a revenue amount with mallard() to populate this' : 'Totals are reported per currency and never summed across them'}>
      <${Sentinel} onVisible=${onVisible} />
      <${Async}
        state=${state}
        onRetry=${onRetry}
        skeleton=${html`<${SkelCards} count=${2} />`}
        render=${(r) =>
          r.by_currency.length === 0
            ? html`<${Empty}>No revenue recorded in this period</${Empty}>`
            : html`
                <dl class="metrics-grid">
                  ${r.by_currency.map((row) => html`<${MetricCard} label=${`${row.currency} revenue`} value=${money(row.total, row.currency)} hint=${`${num(row.transactions)} orders · ${money(row.average_order_value, row.currency)} average`} />`)}
                </dl>
                <div class="two-column">
                  <div><h3>By event</h3><${MoneyTable} rows=${r.by_event} label="Event" /></div>
                  <div><h3>By page</h3><${MoneyTable} rows=${r.by_page} label="Page" /></div>
                </div>
              `}
      />
    </${Panel}>
  `;
}

/** Goals, plus a drill-down into the custom properties attached to them. */
export class GoalsPanel extends Component {
  constructor() {
    super();
    this.state = { propertyKey: '', values: null };
    this.token = 0;
  }

  async loadValues(key) {
    const token = ++this.token;
    if (!key) {
      this.setState({ propertyKey: '', values: null });
      return;
    }
    this.setState({ propertyKey: key, values: { loading: true } });
    const values = await api.get(`/api/stats/property-values?${this.props.query}&key=${encodeURIComponent(key)}`);
    if (token !== this.token) return;
    if (values.kind === 'unauthorized') this.props.onAuthExpired();
    else this.setState({ values });
  }

  componentDidUpdate(prev) {
    // A new range or segment makes the old drill-down stale.
    if (prev.query !== this.props.query && this.state.propertyKey) this.loadValues(this.state.propertyKey);
  }

  render({ goals, propertyKeys, onRetry, onVisible }, { propertyKey, values }) {
    return html`
      <${Panel} id="goals" title="Goals & custom events" subtitle="Every event other than a pageview, with the share of visitors who triggered it">
        <${Sentinel} onVisible=${onVisible} />
        <${Async}
          state=${goals}
          onRetry=${() => onRetry('goals')}
          render=${(rows) =>
            rows.length === 0
              ? html`<${Empty}>No custom events in this period</${Empty}>`
              : html`
                  <div class="table-scroll" tabindex="0" role="region" aria-label="Scrollable table">
                    <table class="data-table">
                      <thead><tr><th scope="col">Event</th><th scope="col" class="numeric">Visitors</th><th scope="col" class="numeric">Events</th><th scope="col" class="numeric">Conversion</th></tr></thead>
                      <tbody>
                        ${rows.map((row) => html`<tr>
                          <td class="cell-text" title=${row.name}>${row.name}</td>
                          <td class="numeric">${num(row.visitors)}</td>
                          <td class="numeric">${num(row.events)}</td>
                          <td class="numeric">${pct(row.conversion_rate)}</td>
                        </tr>`)}
                      </tbody>
                    </table>
                  </div>
                `}
        />
        ${propertyKeys && propertyKeys.kind === 'ok' && propertyKeys.data.length > 0
          ? html`
              <div class="property-drilldown">
                <label>
                  Break down a custom property
                  <select value=${propertyKey} onChange=${(e) => this.loadValues(e.target.value)}>
                    <option value="">Choose a property…</option>
                    ${propertyKeys.data.map((key) => html`<option value=${key}>${key}</option>`)}
                  </select>
                </label>
                ${values &&
                html`<${Async} state=${values} onRetry=${() => this.loadValues(propertyKey)} render=${(rows) => html`<${BreakdownList} rows=${rows} label=${propertyKey} columns=${[['Events', 'events']]} />`} />`}
              </div>
            `
          : null}
      </${Panel}>
    `;
  }
}
