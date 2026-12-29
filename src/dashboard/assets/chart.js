import { Component, createRef } from '/preact.js';
import { num, tick, fmtDate, fmtDay, fmtMonth, fmtHour, hasTime, niceMax, axisTicks, stepDays, lastIsPartial } from '/format.js';
import { html, Empty } from '/base.js';

/** Label for one chart bucket, in the finest unit the series carries. */
export function bucketLabel(date, spanDays, long, weekly = false) {
  if (weekly && long) return `week of ${fmtDate(date)}`;
  if (hasTime(date)) return long ? `${fmtDate(date)} ${fmtHour(date)}` : fmtHour(date);
  if (long) return fmtDate(date);
  return spanDays > 150 ? fmtMonth(date) : fmtDay(date);
}

/** "1 Jan to 31 Jan", from the comparison buckets a series carries, or null without any. */
export function compareSpan(data) {
  const withEarlier = data.filter((d) => d.comparison);
  if (withEarlier.length === 0) return null;
  const weekly = stepDays(data) === 7;
  const spanDays = weekly ? data.length * 7 : data.length;
  const from = bucketLabel(withEarlier[0].comparison.date, spanDays, true, weekly);
  const to = bucketLabel(withEarlier[withEarlier.length - 1].comparison.date, spanDays, true, weekly);
  return from === to ? from : `${from} to ${to}`;
}

/**
 * A line chart with a hover readout.
 *
 * Hand-written SVG: the dashboard has no build step and no chart library, and
 * its content security policy allows scripts only from this origin. The SVG is
 * drawn in real pixels (measured from its container) rather than scaled from a
 * fixed viewBox, because scaling a 900-wide drawing onto a phone turned its
 * 11px labels into 5px ones. The same data is available as a table.
 */
export class TimeseriesChart extends Component {
  constructor() {
    super();
    this.state = { hover: null, width: 0, table: false, keyed: false };
    this.plot = createRef();
  }

  componentDidMount() {
    this.measure();
    if ('ResizeObserver' in window && this.plot.current) {
      this.ro = new ResizeObserver(() => this.measure());
      this.ro.observe(this.plot.current);
    }
  }

  componentWillUnmount() {
    if (this.ro) this.ro.disconnect();
  }

  measure() {
    const el = this.plot.current;
    if (el && Math.round(el.clientWidth) !== this.state.width) {
      this.setState({ width: Math.round(el.clientWidth) });
    }
  }

  summary(data, spanDays, weekly) {
    let peak = data[0];
    let views = 0;
    for (const d of data) {
      views += d.pageviews;
      if (d.visitors > peak.visitors) peak = d;
    }
    const first = bucketLabel(data[0].date, spanDays, true, weekly);
    const last = bucketLabel(data[data.length - 1].date, spanDays, true, weekly);
    const compared = compareSpan(data);
    return (
      `Visitors and pageviews from ${first} to ${last}, ${num(data.length)} points. ` +
      `${num(views)} pageviews in total. Peak: ${num(peak.visitors)} visitors on ` +
      `${bucketLabel(peak.date, spanDays, true, weekly)}.` +
      (compared ? ` Fainter lines show the same figures from ${compared}.` : '')
    );
  }

  render({ data }, { hover, width, table }) {
    if (!data || data.length === 0) return html`<${Empty}>No data for this period</${Empty}>`;

    const weekly = stepDays(data) === 7;
    const spanDays = weekly ? data.length * 7 : data.length;
    const W = Math.max(280, width || 640);
    const H = W < 520 ? 220 : 280;
    const PAD = { top: 12, right: 12, bottom: 28, left: W < 520 ? 40 : 48 };
    const cw = W - PAD.left - PAD.right;
    const ch = H - PAD.top - PAD.bottom;

    const compared = data.some((d) => d.comparison);
    const top = niceMax(Math.max(1, ...data.map((d) => Math.max(d.visitors, d.pageviews, d.comparison?.visitors || 0, d.comparison?.pageviews || 0))));
    const ticks = axisTicks(top);
    const xAt = (i) => (data.length > 1 ? PAD.left + (i * cw) / (data.length - 1) : PAD.left + cw / 2);
    const yAt = (v) => PAD.top + ch - (v / top) * ch;

    const at = (key, i) => `${xAt(i).toFixed(1)},${yAt(data[i][key]).toFixed(1)}`;
    const line = (key, from = 0, to = data.length) => data.slice(from, to).map((_, i) => at(key, from + i)).join(' ');
    // The earlier window stops where the current one has got to, so its line
    // covers only the points that have a counterpart.
    const earlier = (key) => {
      const points = [];
      for (let i = 0; i < data.length && data[i].comparison; i++) points.push(`${xAt(i).toFixed(1)},${yAt(data[i].comparison[key]).toFixed(1)}`);
      return points.join(' ');
    };
    // The period in progress is drawn faintly: its total is still growing, and
    // as a solid line it reads as a collapse.
    const solid = data.length > 1 && lastIsPartial(data) ? data.length - 1 : data.length;
    const area = (key) => `${PAD.left},${PAD.top + ch} ${line(key, 0, solid)} ${xAt(solid - 1).toFixed(1)},${PAD.top + ch}`;

    // About one label per 80px, and the last point always labelled.
    const labelStep = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(cw / 80))));
    const labelled = (i) => i % labelStep === 0 && (data.length - 1 - i >= labelStep * 0.6 || i === data.length - 1);

    const pick = (index, keyed = false) => {
      const bounded = Math.min(data.length - 1, Math.max(0, index));
      if (bounded !== this.state.hover || keyed !== this.state.keyed) this.setState({ hover: bounded, keyed });
    };
    const onPointer = (event) => {
      const rect = this.plot.current.getBoundingClientRect();
      const ratio = (event.clientX - rect.left - PAD.left) / (cw || 1);
      pick(Math.round(ratio * (data.length - 1)));
    };
    const onKey = (event) => {
      const at = hover == null ? data.length - 1 : hover;
      const moves = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: data.length - 1 };
      if (event.key in moves) {
        event.preventDefault();
        pick(moves[event.key], true);
      } else if (event.key === 'Escape') {
        this.setState({ hover: null });
      }
    };

    const point = hover != null ? data[hover] : null;
    const summaryId = 'chart-summary';

    return html`
      <div class="chart">
        <div
          class="chart-plot"
          ref=${this.plot}
          tabindex="0"
          role="group"
          aria-label="Visitors and pageviews chart. Use the arrow keys to read each point."
          aria-describedby=${summaryId}
          onPointerMove=${onPointer}
          onPointerDown=${onPointer}
          onPointerLeave=${() => this.setState({ hover: null })}
          onKeyDown=${onKey}
          onBlur=${() => this.setState({ hover: null })}
        >
          <svg width=${W} height=${H} viewBox=${`0 0 ${W} ${H}`} class="chart-svg" aria-hidden="true" focusable="false">
            ${ticks.map(
              (v) => html`
                <line class="chart-gridline" x1=${PAD.left} y1=${yAt(v)} x2=${W - PAD.right} y2=${yAt(v)} />
                <text class="chart-tick" x=${PAD.left - 8} y=${yAt(v) + 4} text-anchor="end">${tick(v)}</text>
              `,
            )}
            <polygon class="chart-area" points=${area('pageviews')} />
            ${compared &&
            html`
              <polyline class="chart-line chart-line-pageviews chart-line-compare" points=${earlier('pageviews')} />
              <polyline class="chart-line chart-line-visitors chart-line-compare" points=${earlier('visitors')} />
            `}
            <polyline class="chart-line chart-line-pageviews" points=${line('pageviews', 0, solid)} />
            <polyline class="chart-line chart-line-visitors" points=${line('visitors', 0, solid)} />
            ${solid < data.length &&
            html`
              <polyline class="chart-line chart-line-pageviews chart-line-partial" points=${line('pageviews', solid - 1)} />
              <polyline class="chart-line chart-line-visitors chart-line-partial" points=${line('visitors', solid - 1)} />
            `}
            ${data.length === 1 &&
            html`
              <circle class="chart-dot chart-dot-visitors" cx=${xAt(0)} cy=${yAt(data[0].visitors)} r="4" />
              <circle class="chart-dot chart-dot-pageviews" cx=${xAt(0)} cy=${yAt(data[0].pageviews)} r="4" />
            `}
            ${data.map((d, i) =>
              labelled(i)
                ? html`<text class="chart-tick" x=${xAt(i)} y=${H - 8} text-anchor=${i === 0 && data.length > 1 ? 'start' : i === data.length - 1 && data.length > 1 ? 'end' : 'middle'}>${bucketLabel(d.date, spanDays, false, weekly)}</text>`
                : null,
            )}
            ${point &&
            html`
              <line class="chart-cursor" x1=${xAt(hover)} y1=${PAD.top} x2=${xAt(hover)} y2=${PAD.top + ch} />
              <circle class="chart-dot chart-dot-visitors" cx=${xAt(hover)} cy=${yAt(point.visitors)} r="4" />
              <circle class="chart-dot chart-dot-pageviews" cx=${xAt(hover)} cy=${yAt(point.pageviews)} r="4" />
            `}
          </svg>
        </div>
        <p id=${summaryId} class="sr-only">${this.summary(data, spanDays, weekly)}</p>

        <div class="chart-footer">
          <div class="chart-legend" aria-hidden="true">
            <span class="legend-item"><span class="legend-swatch swatch-visitors"></span> Visitors</span>
            <span class="legend-item"><span class="legend-swatch swatch-pageviews"></span> Pageviews</span>
            ${compared && html`<span class="legend-item"><span class="legend-swatch swatch-compare"></span> Earlier period</span>`}
          </div>
          <div class="chart-readout" aria-live=${this.state.keyed ? 'polite' : 'off'}>
            ${point
              ? html`<strong>${bucketLabel(point.date, spanDays, true, weekly)}</strong> · ${num(point.visitors)} visitors · ${num(point.pageviews)} pageviews${hover >= solid ? ' so far' : ''}${point.comparison ? html`<span class="muted"> · ${bucketLabel(point.comparison.date, spanDays, true, weekly)}: ${num(point.comparison.visitors)} visitors · ${num(point.comparison.pageviews)} pageviews</span>` : ''}`
              : html`<span class="muted">Hover, touch or focus the chart to read a point</span>`}
          </div>
          <button
            type="button"
            class="btn-link"
            aria-expanded=${table}
            onClick=${() => this.setState({ table: !table })}
          >
            ${table ? 'Hide table' : 'View as table'}
          </button>
        </div>

        ${table &&
        html`
          <div class="table-scroll chart-table" tabindex="0" role="region" aria-label="Chart data as a table">
            <table class="data-table">
              <caption class="sr-only">Visitors and pageviews per point in the chart</caption>
              <thead><tr><th scope="col">Date</th><th scope="col" class="numeric">Visitors</th><th scope="col" class="numeric">Pageviews</th>${compared && html`<th scope="col">Earlier</th><th scope="col" class="numeric">Visitors</th><th scope="col" class="numeric">Pageviews</th>`}</tr></thead>
              <tbody>
                ${data.map(
                  (d) => html`<tr><td>${bucketLabel(d.date, spanDays, true, weekly)}</td><td class="numeric">${num(d.visitors)}</td><td class="numeric">${num(d.pageviews)}</td>${compared && (d.comparison ? html`<td>${bucketLabel(d.comparison.date, spanDays, true, weekly)}</td><td class="numeric">${num(d.comparison.visitors)}</td><td class="numeric">${num(d.comparison.pageviews)}</td>` : html`<td colspan="3" class="muted">not yet</td>`)}</tr>`,
                )}
              </tbody>
            </table>
          </div>
        `}
      </div>
    `;
  }
}
