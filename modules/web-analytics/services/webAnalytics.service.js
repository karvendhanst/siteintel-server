import dayjs from 'dayjs';
import { listDateLabels } from '../../../utils/analytics/dateRange.js';
import { isOwnHost, sessionChannelOf } from '../../analytics-core/channels.js';
import { percentChange } from '../../analytics-core/metrics.js';
import { countPresent } from '../../analytics-core/presence.js';
import { WebAnalyticsRepository } from '../repositories/webAnalytics.repository.js';
import { CUSTOM_EVENT_TYPES, DIMENSIONS, DIRECT_REFERRER, NONE_VALUE } from './webDimensions.js';
import { EXPORT_LIMIT } from './webQuery.service.js';
import {
  dimensionExpr,
  eventMatchFor,
  pageViewMatchFor,
  sessionMatchFor,
} from './webScope.service.js';
import {
  conversionMetricsOf,
  loadConversionSeries,
  loadConversionTotals,
} from './webConversions.service.js';
import { getKeyEventConfigs } from '../../analytics-core/keyEvents.js';

const SUMMARY_METRICS = [
  'visitors',
  'visits',
  'views',
  'bounceRate',
  'visitDuration',
  'conversions',
  'conversionRate',
];
const REALTIME_WINDOW_MINUTES = 5;
const LIVE_VISITOR_LIMIT = 10;
const customEvents = { eventType: { $in: CUSTOM_EVENT_TYPES } };

const hasWebsite = (query) => query.domainIds.length > 0;

const emptyPage = (query) => ({ rows: [], total: 0, page: query.page, limit: query.limit });

const paging = (query, limit = query.limit) => ({
  skip: (query.page - 1) * limit,
  limit,
});

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------
export const buildContext = async (query) => ({
  websites: query.websites,
  domainId: query.domainId,
});

// ---------------------------------------------------------------------------
// KPI strip
// ---------------------------------------------------------------------------
const loadSummary = async (query, range, configs) => {
  const [traffic, conversions] = await Promise.all([
    WebAnalyticsRepository.getSummary(await sessionMatchFor(query, range)),
    loadConversionTotals(query, range, configs),
  ]);
  return {
    ...traffic,
    ...conversionMetricsOf(conversions, traffic.visits || 0),
    conversionsConfigured: conversions.configured,
  };
};

export const buildSummary = async (query) => {
  if (!hasWebsite(query)) return { metrics: [] };
  const configs = await getKeyEventConfigs(query.domainIds);
  const [current, previous] = await Promise.all([
    loadSummary(query, query.currentRange, configs),
    query.previousRange ? loadSummary(query, query.previousRange, configs) : null,
  ]);
  return {
    conversionsConfigured: current.conversionsConfigured,
    metrics: SUMMARY_METRICS.map((key) => ({
      key,
      value: current[key] ?? null,
      previous: previous ? (previous[key] ?? null) : null,
      change: previous ? percentChange(current[key] ?? null, previous[key] ?? null) : null,
    })),
  };
};

// ---------------------------------------------------------------------------
// Main chart
// ---------------------------------------------------------------------------
const hourLabels = ({ start, end }, timezone) => {
  const labels = [];
  const last = dayjs(end).tz(timezone);
  for (let cursor = dayjs(start).tz(timezone).startOf('hour'); !cursor.isAfter(last); ) {
    labels.push(cursor.format('YYYY-MM-DDTHH:00'));
    cursor = cursor.add(1, 'hour');
  }
  return labels;
};

const bucketLabels = (range, interval, timezone) =>
  interval === 'hour' ? hourLabels(range, timezone) : listDateLabels(range, interval, timezone);

const EMPTY_POINT = Object.freeze({
  visitors: 0,
  newVisitors: 0,
  visits: 0,
  views: 0,
  bounceRate: null,
  visitDuration: null,
});

const loadSeries = async (query, range, configs) => {
  const [rows, conversionSeries] = await Promise.all([
    WebAnalyticsRepository.getTimeseries(await sessionMatchFor(query, range), {
      domainId: query.domainId,
      interval: query.interval,
      timezone: query.timezone,
    }),
    loadConversionSeries(query, range, configs),
  ]);
  const byDate = new Map(rows.map((row) => [row.date, row]));
  return bucketLabels(range, query.interval, query.timezone).map((date) => {
    const row = byDate.get(date) || EMPTY_POINT;
    const conversion = conversionSeries.byDate.get(date) || {
      conversions: 0,
      convertingSessions: 0,
    };
    return {
      ...conversionMetricsOf(
        { configured: conversionSeries.configured, ...conversion },
        row.visits || 0
      ),
      date,
      visitors: row.visitors,
      newVisitors: row.newVisitors,
      returningVisitors: row.visitors - row.newVisitors,
      visits: row.visits,
      views: row.views,
      bounceRate: row.bounceRate,
      visitDuration: row.visitDuration,
    };
  });
};

export const buildTimeseries = async (query) => {
  if (!hasWebsite(query)) return { interval: query.interval, points: [], previousPoints: [] };
  const configs = await getKeyEventConfigs(query.domainIds);
  const [points, previousPoints] = await Promise.all([
    loadSeries(query, query.currentRange, configs),
    query.previousRange ? loadSeries(query, query.previousRange, configs) : [],
  ]);
  return { interval: query.interval, points, previousPoints };
};

// ---------------------------------------------------------------------------
// Breakdowns (widgets and the expanded "details" view)
// ---------------------------------------------------------------------------
export const buildBreakdown = async (query, { exportAll = false } = {}) => {
  if (!hasWebsite(query)) return { dimension: query.dimension, ...emptyPage(query) };
  const dimension = DIMENSIONS[query.dimension];
  const page = {
    search: query.search,
    sort: query.sort,
    order: query.order,
    ...(exportAll ? { skip: 0, limit: EXPORT_LIMIT } : paging(query)),
  };
  const range = query.currentRange;

  let result;
  if (dimension.scope === 'session') {
    if (page.sort === 'timeOnPage') page.sort = 'visitors';
    const match = await sessionMatchFor(query, range);
    // Exclude unresolved geography before grouping and pagination, never from visit totals.
    const place = ['country','region','city'].includes(query.dimension);
    const scoped = place ? { $and:[match,{[dimension.field]:{
      $nin:[null,'','Unknown','Localhost','(none)']
    }}] } : match;
    result = await WebAnalyticsRepository.getSessionBreakdown(scoped, {
      valueExpr: await dimensionExpr(query, query.dimension),
      codeField: dimension.codeField,
      parents: dimension.parents,
      ...page,
    });
  } else if (dimension.scope === 'pageview') {
    if (['bounceRate', 'visitDuration'].includes(page.sort)) page.sort = 'visitors';
    result = await WebAnalyticsRepository.getPageViewBreakdown(
      await pageViewMatchFor(query, range),
      { field: dimension.field, ...page }
    );
  } else {
    if (page.sort === 'timeOnPage') page.sort = 'visitors';
    result = await WebAnalyticsRepository.getEntryExitBreakdown(
      await pageViewMatchFor(query, range),
      { scope: dimension.scope, ...page }
    );
  }

  return {
    dimension: query.dimension,
    metrics:
      dimension.scope === 'pageview'
        ? ['visitors', 'visits', 'views', 'timeOnPage']
        : ['visitors', 'visits', 'views', 'bounceRate', 'visitDuration'],
    rows: result.rows,
    total: result.total,
    page: query.page,
    limit: exportAll ? EXPORT_LIMIT : query.limit,
  };
};

const CSV_HEADERS = {
  visitors: 'Visitors',
  visits: 'Visits',
  views: 'Views',
  bounceRate: 'Bounce rate (%)',
  visitDuration: 'Visit duration (s)',
  timeOnPage: 'Time on page (s)',
};

const csvCell = (value) => {
  if (value == null) return '';
  const text = String(value);
  // Neutralise spreadsheet formulas and quote when needed.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export const buildBreakdownCsv = async (query) => {
  const breakdown = await buildBreakdown(query, { exportAll: true });
  const label = DIMENSIONS[query.dimension].label;
  // Region and city rows start with their parent places (Country, Region).
  const parentColumns = ['country', 'region'].filter(
    (name) => DIMENSIONS[query.dimension].parents?.[name]
  );
  const parentHeaders = { country: 'Country', region: 'Region' };
  const lines = [
    [
      ...parentColumns.map((name) => parentHeaders[name]),
      label,
      ...breakdown.metrics.map((key) => CSV_HEADERS[key]),
    ]
      .map(csvCell)
      .join(','),
  ];
  for (const row of breakdown.rows) {
    lines.push(
      [
        ...parentColumns.map((name) => row[name]),
        row.value,
        ...breakdown.metrics.map((key) => row[key]),
      ]
        .map(csvCell)
        .join(',')
    );
  }
  return `${lines.join('\n')}\n`;
};

// ---------------------------------------------------------------------------
// Realtime and visitors
// ---------------------------------------------------------------------------
const referrerHostOf = (referrer, ownHosts) => {
  if (!referrer || isOwnHost(referrer, ownHosts)) return DIRECT_REFERRER;
  try {
    return new URL(referrer).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return String(referrer).toLowerCase();
  }
};

const toVisitorRow = (row, eventsByVisitor, ownHosts, onlineSince) => {
  const { latest } = row;
  return {
    visitorKey: row._id,
    visitorId: row.visitorId || null,
    country: latest.country || null,
    countryCode: latest.countryCode || null,
    region: latest.region || null,
    city: latest.city || null,
    device: latest.device || null,
    os: latest.os || null,
    browser: latest.browser || null,
    channel: sessionChannelOf(latest, ownHosts),
    referrer: referrerHostOf(latest.referrer, ownHosts),
    visits: row.visits,
    views: row.views,
    events: eventsByVisitor.get(row.visitorId) || 0,
    firstSeen: row.firstSeen,
    lastSeen: row.lastSeen,
    online: new Date(row.lastSeen) >= onlineSince,
  };
};

const realtimeSince = () => new Date(Date.now() - REALTIME_WINDOW_MINUTES * 60 * 1000);

const loadVisitorPage = async (query, sessionMatch, range, page) => {
  const result = await WebAnalyticsRepository.getVisitors(sessionMatch, page);
  const visitorIds = result.rows.map((row) => row.visitorId).filter(Boolean);
  const eventsByVisitor = await WebAnalyticsRepository.countEventsByVisitor(
    {
      domainId: { $in: query.domainIds },
      timestamp: { $gte: range.start, $lte: range.end },
      ...customEvents,
    },
    visitorIds
  );
  const onlineSince = realtimeSince();
  return {
    rows: result.rows.map((row) => toVisitorRow(row, eventsByVisitor, query.ownHosts, onlineSince)),
    total: result.total,
  };
};

export const buildVisitors = async (query) => {
  if (!hasWebsite(query)) return emptyPage(query);
  const range = query.currentRange;
  const result = await loadVisitorPage(
    query,
    await sessionMatchFor(query, range),
    range,
    paging(query)
  );
  return { ...result, page: query.page, limit: query.limit };
};

// Live payload: also pushed over the socket, so it ignores date range and filters.
// activeVisitors = visitors with the website open right now (live presence).
export const buildRealtime = async ({ domainIds, ownHosts, policy }) => {
  if (!domainIds.length) return { activeVisitors: 0, visitors: [] };
  const range = { start: new Date(Math.max(+policy?.since || 0, Date.now() - 30 * 60 * 1000)), end: new Date() };
  const [activeVisitors, recent] = await Promise.all([
    countPresent(domainIds[0]),
    loadVisitorPage(
      { domainIds, ownHosts },
      { domainId: { $in: domainIds }, lastActivity: { $gte: range.start }, ...(policy && { startTime: { $gte: policy.since } }) },
      range,
      { skip: 0, limit: LIVE_VISITOR_LIMIT }
    ),
  ]);
  return {
    activeVisitors,
    visitors: recent.rows,
    generatedAt: new Date().toISOString(),
  };
};

// ---------------------------------------------------------------------------
// CTA clicks (same grouping as the Reporting "CTA clicks" table)
// ---------------------------------------------------------------------------
const ctaClickEvents = {
  $and: [
    { $or: [{ eventType: 'click' }, { eventName: 'cta_click' }] },
    {
      $or: [
        { 'clickData.elementId': { $nin: [null, ''] } },
        { 'clickData.elementText': { $nin: [null, ''] } },
        { 'clickData.href': { $nin: [null, ''] } },
      ],
    },
  ],
};

export const buildCtaClicks = async (query) => {
  if (!hasWebsite(query)) return { ...emptyPage(query), totalClicks: 0 };
  const range = query.currentRange;
  const result = await WebAnalyticsRepository.getCtaClicks(
    await eventMatchFor(query, range, ctaClickEvents),
    paging(query)
  );
  const viewersByPage = await WebAnalyticsRepository.getPageViewers(
    await pageViewMatchFor(query, range),
    [...new Set(result.rows.map((row) => row.pagePath))]
  );

  return {
    totalClicks: result.totalClicks,
    total: result.total,
    page: query.page,
    limit: query.limit,
    rows: result.rows.map((row) => {
      const pageViewers = viewersByPage.get(row.pagePath) || 0;
      return {
        ...row,
        elementText: row.elementText || row.elementId || 'Unnamed element',
        elementType: row.elementType || 'unknown',
        pageViewers,
        clickRate: pageViewers
          ? Number(((Math.min(row.users, pageViewers) / pageViewers) * 100).toFixed(1))
          : null,
      };
    }),
  };
};

// ---------------------------------------------------------------------------
// AI referrals: visits sent by AI assistants, and their share of all visitors
// ---------------------------------------------------------------------------
export const buildAiReferrals = async (query) => {
  const empty = { rows: [], aiVisitors: 0, totalVisitors: 0, share: null };
  if (!hasWebsite(query)) return empty;
  const sessionMatch = await sessionMatchFor(query, query.currentRange);
  const [breakdown, summary] = await Promise.all([
    WebAnalyticsRepository.getSessionBreakdown(sessionMatch, {
      valueExpr: DIMENSIONS.ai_assistant.expr,
      sort: 'visitors',
      order: -1,
      skip: 0,
      limit: 50,
    }),
    WebAnalyticsRepository.getSummary(sessionMatch),
  ]);
  const rows = breakdown.rows.filter((row) => row.value !== NONE_VALUE);
  const aiVisitors = rows.reduce((sum, row) => sum + row.visitors, 0);
  const percent = (part, whole) => (whole ? Number(((part / whole) * 100).toFixed(1)) : null);
  return {
    rows: rows.map((row) => ({
      value: row.value,
      visitors: row.visitors,
      visits: row.visits,
      share: percent(row.visitors, aiVisitors),
    })),
    aiVisitors,
    totalVisitors: summary.visitors,
    share: percent(aiVisitors, summary.visitors),
  };
};

// ---------------------------------------------------------------------------
// Bot traffic (sessions flagged by the IP intelligence lookup)
// ---------------------------------------------------------------------------
export const buildBotTraffic = async (query) => {
  if (!hasWebsite(query)) return { visits: 0, flagged: 0, share: null, byType: [], byNetwork: [] };
  const result = await WebAnalyticsRepository.getBotTraffic(
    await sessionMatchFor(query, query.currentRange)
  );
  return {
    ...result,
    share: result.visits ? Number(((result.flagged / result.visits) * 100).toFixed(1)) : null,
  };
};
