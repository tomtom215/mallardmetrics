// The dashboard's decisions: what can be asked, how, and what the answers are
// called. Nothing here touches the DOM, so tests/e2e/modules.test.mjs runs it as is.
import { serializeFilters } from '/format.js';

// Rows a breakdown asks for, in the order "Show more" steps through them. The
// server caps a request at 1000; 250 is already more than a person scans, and
// the list scrolls inside its panel instead of lengthening the page.
export const LIMIT_STEPS = [10, 50, 250];

// Entry and exit pages are counted per visit, so their figure is a count of
// visits that began or ended there. The server reports it as `sessions`, and
// the other numbers are totals over those visits.
export const SESSION_COLUMNS = {
  'entry-pages': [['Entrances', 'sessions'], ['Visitors', 'visitors']],
  'exit-pages': [['Exits', 'sessions'], ['Visitors', 'visitors']],
};
export const TAB_HELP = {
  'entry-pages': 'Entrances: visits that began on this page, that is, whose first pageview was this one.',
  'exit-pages': 'Exits: visits that ended on this page, that is, whose last pageview was this one.',
};

// Weeks requested from the retention report, and so how long a visitor ID has
// to survive for the later columns to mean anything: week N needs 7 x N days.
export const RETENTION_WEEKS = 4;
export const RETENTION_MIN_ROTATION_DAYS = (RETENTION_WEEKS - 1) * 7;

export const BREAKDOWN_GROUPS = [
  { id: 'pages', title: 'Pages', tabs: [
    { slug: 'pages', label: 'Top pages' }, { slug: 'entry-pages', label: 'Entry pages' }, { slug: 'exit-pages', label: 'Exit pages' } ] },
  { id: 'acquisition', title: 'Acquisition', tabs: [
    { slug: 'channels', label: 'Channels' }, { slug: 'sources', label: 'Sources' }, { slug: 'referrers', label: 'Referrers' }, { slug: 'utm-sources', label: 'UTM source' },
    { slug: 'utm-mediums', label: 'UTM medium' }, { slug: 'utm-campaigns', label: 'UTM campaign' },
    { slug: 'utm-contents', label: 'UTM content' }, { slug: 'utm-terms', label: 'UTM term' } ] },
  { id: 'locations', title: 'Locations', tabs: [
    { slug: 'countries', label: 'Countries' }, { slug: 'regions', label: 'Regions' }, { slug: 'cities', label: 'Cities' } ] },
  { id: 'devices', title: 'Devices', tabs: [
    { slug: 'browsers', label: 'Browsers' }, { slug: 'browser-versions', label: 'Browser versions' },
    { slug: 'os', label: 'Operating systems' }, { slug: 'os-versions', label: 'OS versions' },
    { slug: 'devices', label: 'Device types' }, { slug: 'screen-sizes', label: 'Screen widths' } ] },
];

export const ALL_BREAKDOWN_SLUGS = BREAKDOWN_GROUPS.flatMap((g) => g.tabs.map((t) => t.slug));

// Filter chips read as a sentence ("Page is /pricing"), so they need singular
// labels, not the tab headings.
export const FILTER_LABELS = {
  pages: 'Page', 'entry-pages': 'Entry page', 'exit-pages': 'Exit page', referrers: 'Referrer', sources: 'Source', channels: 'Channel',
  countries: 'Country', regions: 'Region', cities: 'City', browsers: 'Browser', 'browser-versions': 'Browser version',
  os: 'OS', 'os-versions': 'OS version', devices: 'Device', 'screen-sizes': 'Screen width', 'utm-sources': 'UTM source',
  'utm-mediums': 'UTM medium', 'utm-campaigns': 'UTM campaign', 'utm-contents': 'UTM content', 'utm-terms': 'UTM term',
  events: 'Event',
};

// Entry and exit pages are derived from a whole session rather than stored on
// an event, so the server has no per-event predicate for them and answers 400.
export const FILTERABLE_SLUGS = new Set(ALL_BREAKDOWN_SLUGS.filter((slug) => slug !== 'entry-pages' && slug !== 'exit-pages'));

/** Why a report is unavailable, from the server's error code. */
export const reasonFromCode = (code) => (code === 'session_data_unavailable' ? 'rounded' : code === 'behavioral_unavailable' ? 'extension' : 'unknown');

// Reports built from the order and spacing of events, which rounding timestamps
// to the hour (gdpr_mode) destroys. Weekly retention only needs the day.
const NEEDS_EXACT_TIME = new Set(['funnel', 'sequences', 'flow', 'bd:entry-pages', 'bd:exit-pages']);
export const needsExactTime = (key) => NEEDS_EXACT_TIME.has(key);

export const REALTIME_REFRESH_MS = 15000;
export const RANGE_OPTIONS = [
  { value: 'day', label: 'Today', title: 'Today so far: midnight UTC until now' },
  { value: '7d', label: '7D', title: 'The last 7 days, including today' },
  { value: '30d', label: '30D', title: 'The last 30 days, including today' },
  { value: '90d', label: '90D', title: 'The last 90 days, including today' },
  { value: '12mo', label: '12M', title: 'The last 12 months, ending today' },
  { value: 'custom', label: 'Custom', title: 'Pick exact dates' },
];
export const COMPARE_OPTIONS = [
  { value: 'none', label: 'Off', title: 'Do not compare' },
  { value: 'previous_period', label: 'Previous period', title: 'Compare with the equally long period immediately before this one' },
  { value: 'year_over_year', label: 'Last year', title: 'Compare with the same dates 365 days earlier, the same length' },
];

/* ── What a value is called ─────────────────────────────────────────────── */

const UNKNOWN = '(unknown)';
const ARRIVALS = new Set(['sources', 'referrers']);
const regionNames = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames('en', { type: 'region' }) : null;

/** The text shown for a breakdown value. Filters always use the value itself. */
export function valueLabel(slug, value) {
  const text = value == null || value === '' ? UNKNOWN : String(value);
  if (text === UNKNOWN) {
    if (ARRIVALS.has(slug)) return 'Direct / none';
    return slug.startsWith('utm-') ? '(none)' : UNKNOWN;
  }
  if (slug === 'countries' && regionNames && /^[A-Z]{2}$/.test(text)) return regionNames.of(text) ?? text;
  return text;
}

/* ── Requests ──────────────────────────────────────────────────────────── */

/** The query shared by every report: site, range and filters. */
export function reportQuery({ siteId, period, startDate, endDate, filters }) {
  const parts = [`site_id=${encodeURIComponent(siteId)}`];
  if (period === 'custom' && startDate && endDate) parts.push(`start_date=${startDate}`, `end_date=${endDate}`);
  else parts.push(`period=${period}`);
  if (filters.length > 0) parts.push(`filters=${encodeURIComponent(serializeFilters(filters))}`);
  return parts.join('&');
}

/** The `compare` parameter of the reports that take one: headline, chart, breakdowns. */
const compareQuery = (view) => (view.compare && view.compare !== 'none' ? `&compare=${view.compare}` : '');

/** The URL of one report for the current view. */
export function reportUrl(key, view) {
  const q = reportQuery(view);
  const enc = encodeURIComponent;
  switch (key) {
    case 'main': case 'timeseries': return `/api/stats/${key}?${q}${compareQuery(view)}`;
    case 'realtime': {
      // It has the filters but not the dates: its window is its own.
      const filters = view.filters.length > 0 ? `&filters=${enc(serializeFilters(view.filters))}` : '';
      return `/api/stats/realtime?site_id=${enc(view.siteId)}${filters}`;
    }
    case 'revenue': case 'goals': case 'properties': return `/api/stats/${key}?${q}`;
    case 'funnel': return `/api/stats/funnel?${q}&steps=${enc(view.funnelSteps)}&window=${enc('1 day')}${view.funnelModes ? `&modes=${enc(view.funnelModes)}` : ''}`;
    case 'retention': return `/api/stats/retention?${q}&weeks=${RETENTION_WEEKS}`;
    case 'sequences': return `/api/stats/sequences?${q}&steps=${enc(view.sequenceSteps)}`;
    case 'flow': return `/api/stats/flow?${q}&page=${enc(view.flowPage)}&direction=${view.flowDirection}`;
    default: {
      const slug = key.slice(3);
      return `/api/stats/breakdown/${slug}?${q}&limit=${view.limits[slug] || LIMIT_STEPS[0]}${compareQuery(view)}`;
    }
  }
}

/**
 * What a report was asked, kept beside its answer.
 *
 * Headings come from this and not from the form, which the reader may have
 * edited since: the numbers under them belong to the old question until the new
 * one has been answered.
 */
export function questionOf(key, view) {
  if (key === 'funnel') return { steps: view.funnelSteps.split(',').map((s) => s.trim()).filter(Boolean) };
  if (key === 'flow') return { page: view.flowPage, direction: view.flowDirection };
  return null;
}

/** Numbers each request per report, so an answer that has been overtaken is recognised. */
export class Latest {
  constructor() {
    this.sent = new Map();
  }

  /** Register a request; the returned function says whether it is still the newest. */
  begin(key) {
    const n = (this.sent.get(key) ?? 0) + 1;
    this.sent.set(key, n);
    return () => this.sent.get(key) === n;
  }

  /** Overtake everything in flight. */
  reset() {
    for (const [key, n] of this.sent) this.sent.set(key, n + 1);
  }
}

/** The view to open with. A link shows what it says; saved preferences fill in only a bare address. */
export function openingView(url, prefs) {
  const own = url.siteId ? {} : prefs;
  const period = url.period || own.period || '30d';
  return {
    siteId: url.siteId || '',
    period: period === 'today' ? 'day' : period,
    startDate: url.startDate || own.startDate || '',
    endDate: url.endDate || own.endDate || '',
    compare: url.compare || own.compare || 'none',
    filters: url.filters || [],
  };
}
