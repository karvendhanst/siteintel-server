import AnalyticsEvent from '../../../models/analytics/AnalyticsEvent.model.js';
import AnalyticsPageView from '../../../models/analytics/AnalyticsPageView.model.js';
import AnalyticsSession from '../../../models/analytics/AnalyticsSession.model.js';
import { getKeyEventConfigs, keyEventMatchOf } from '../../analytics-core/keyEvents.js';
import { percentChange, toRate } from '../../analytics-core/metrics.js';
import { bucketExpr } from '../repositories/webAnalytics.repository.js';
import { DIMENSIONS } from './webDimensions.js';
import {
  dimensionExpr,
  eventMatchFor,
  pageViewMatchFor,
  sessionMatchFor,
} from './webScope.service.js';

const AGGREGATE_OPTIONS = { allowDiskUse: true };

export const CONVERSION_DIMENSIONS = Object.freeze([
  'event',
  'channel',
  'referrer',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'entry_page',
  'country',
  'device',
  'browser',
  'os',
]);

const hasSession = { $gt: [{ $ifNull: ['$_id.s', ''] }, ''] };

const methodsOf = (configs) =>
  new Map(configs.map((config) => [config.eventName, config.countingMethod || 'event']));

const conversionsFor = (methods, name, { events, sessions }) =>
  methods.get(name) === 'session' ? sessions : events;

const rateOf = (part, whole) => (whole > 0 ? Math.min(toRate(part, whole, 2), 100) : null);

const loadConfigs = (query) => getKeyEventConfigs(query.domainIds);

const conversionMatch = (query, range, configs) =>
  eventMatchFor(query, range, keyEventMatchOf(configs));

export const conversionCountsByName = async ({ domainIds, configs, range }) => {
  if (!domainIds.length) return new Map();
  const rows = await AnalyticsEvent.aggregate(
    [
      {
        $match: {
          domainId: { $in: domainIds },
          timestamp: { $gte: range.start, $lte: range.end },
          ...keyEventMatchOf(configs),
        },
      },
      { $group: { _id: { n: '$eventName', s: '$sessionId' }, events: { $sum: 1 } } },
      {
        $group: {
          _id: '$_id.n',
          events: { $sum: '$events' },
          sessions: { $sum: { $cond: [hasSession, 1, 0] } },
        },
      },
    ],
    AGGREGATE_OPTIONS
  );
  const methods = methodsOf(configs);
  return new Map(
    rows.map((row) => [
      row._id,
      {
        events: row.events,
        sessions: row.sessions,
        conversions: conversionsFor(methods, row._id, row),
      },
    ])
  );
};

const loadStats = async (query, range, configs) => {
  const [result] = await AnalyticsEvent.aggregate(
    [
      { $match: await conversionMatch(query, range, configs) },
      {
        $facet: {
          byName: [
            { $group: { _id: { n: '$eventName', s: '$sessionId' }, events: { $sum: 1 } } },
            {
              $group: {
                _id: '$_id.n',
                events: { $sum: '$events' },
                sessions: { $sum: { $cond: [hasSession, 1, 0] } },
              },
            },
          ],
          sessions: [
            { $match: { sessionId: { $nin: [null, ''] } } },
            { $group: { _id: '$sessionId' } },
            { $count: 'count' },
          ],
        },
      },
    ],
    AGGREGATE_OPTIONS
  );
  const methods = methodsOf(configs);
  const byName = new Map(
    (result?.byName || []).map((row) => [
      row._id,
      {
        events: row.events,
        sessions: row.sessions,
        conversions: conversionsFor(methods, row._id, row),
      },
    ])
  );
  let conversions = 0;
  for (const row of byName.values()) conversions += row.conversions;
  return { byName, conversions, convertingSessions: result?.sessions?.[0]?.count || 0 };
};

// ---------------------------------------------------------------------------
// KPI strip
// ---------------------------------------------------------------------------
export const loadConversionTotals = async (query, range, configs = null) => {
  const resolvedConfigs = configs || (await loadConfigs(query));
  const stats = await loadStats(query, range, resolvedConfigs);
  return {
    configured: resolvedConfigs.length > 0 || stats.conversions > 0,
    conversions: stats.conversions,
    convertingSessions: stats.convertingSessions,
  };
};

export const conversionMetricsOf = (totals, visits) => ({
  conversions: totals.configured ? totals.conversions : null,
  conversionRate: totals.configured ? rateOf(totals.convertingSessions, visits) : null,
});

// ---------------------------------------------------------------------------
// Trend
// ---------------------------------------------------------------------------
export const loadConversionSeries = async (query, range, configs = null) => {
  const resolvedConfigs = configs || (await loadConfigs(query));
  const [result] = await AnalyticsEvent.aggregate(
    [
      { $match: await conversionMatch(query, range, resolvedConfigs) },
      { $addFields: { b: bucketExpr('$timestamp', query.interval, query.timezone) } },
      {
        $facet: {
          byName: [
            {
              $group: {
                _id: { b: '$b', n: '$eventName', s: '$sessionId' },
                events: { $sum: 1 },
              },
            },
            {
              $group: {
                _id: { b: '$_id.b', n: '$_id.n' },
                events: { $sum: '$events' },
                sessions: { $sum: { $cond: [hasSession, 1, 0] } },
              },
            },
          ],
          sessions: [
            { $match: { sessionId: { $nin: [null, ''] } } },
            { $group: { _id: { b: '$b', s: '$sessionId' } } },
            { $group: { _id: '$_id.b', count: { $sum: 1 } } },
          ],
        },
      },
    ],
    AGGREGATE_OPTIONS
  );
  const methods = methodsOf(resolvedConfigs);
  const byDate = new Map();
  const pointOf = (date) => {
    if (!byDate.has(date)) byDate.set(date, { conversions: 0, convertingSessions: 0 });
    return byDate.get(date);
  };
  for (const row of result?.byName || []) {
    pointOf(row._id.b).conversions += conversionsFor(methods, row._id.n, row);
  }
  for (const row of result?.sessions || []) pointOf(row._id).convertingSessions = row.count;
  return { configured: resolvedConfigs.length > 0 || byDate.size > 0, byDate };
};

// ---------------------------------------------------------------------------
// Breakdowns: top converting events and conversion performance by dimension
// ---------------------------------------------------------------------------
const totalVisits = async (query, range) => {
  const [row] = await AnalyticsSession.aggregate(
    [{ $match: await sessionMatchFor(query, range) }, { $count: 'visits' }],
    AGGREGATE_OPTIONS
  );
  return row?.visits || 0;
};

const eventRows = async (query, configs) => {
  const [current, previous, visits] = await Promise.all([
    loadStats(query, query.currentRange, configs),
    query.previousRange ? loadStats(query, query.previousRange, configs) : null,
    totalVisits(query, query.currentRange),
  ]);
  return [...current.byName.entries()].map(([name, row]) => {
    const before = previous?.byName.get(name);
    return {
      value: name,
      conversions: row.conversions,
      convertingSessions: row.sessions,
      visits,
      conversionRate: rateOf(row.sessions, visits),
      previous: previous ? before?.conversions || 0 : null,
      change: previous ? percentChange(row.conversions, before?.conversions || 0) : null,
    };
  });
};

const conversionsBySession = async (query, configs) => {
  const rows = await AnalyticsEvent.aggregate(
    [
      { $match: await conversionMatch(query, query.currentRange, configs) },
      { $match: { sessionId: { $nin: [null, ''] } } },
      { $group: { _id: { s: '$sessionId', n: '$eventName' }, events: { $sum: 1 } } },
    ],
    AGGREGATE_OPTIONS
  );
  const methods = methodsOf(configs);
  const bySession = new Map();
  for (const row of rows) {
    const value = methods.get(row._id.n) === 'session' ? 1 : row.events;
    bySession.set(row._id.s, (bySession.get(row._id.s) || 0) + value);
  }
  return bySession;
};

const mergeDimensionRows = (visitsRows, convertedRows, bySession) => {
  const rows = new Map();
  const rowOf = (value, code) => {
    const key = String(value ?? '');
    if (!rows.has(key)) {
      rows.set(key, {
        value,
        code: code ?? null,
        visits: 0,
        conversions: 0,
        convertingSessions: 0,
      });
    }
    return rows.get(key);
  };
  for (const row of visitsRows) rowOf(row._id.v, row._id.c).visits = row.visits;
  for (const row of convertedRows) {
    const target = rowOf(row.v, row.c);
    target.conversions += bySession.get(row.sessionId) || 0;
    target.convertingSessions += 1;
  }
  return [...rows.values()].map((row) => ({
    ...row,
    conversionRate: rateOf(row.convertingSessions, row.visits),
  }));
};

const sessionDimensionRows = async (query, dimensionKey, configs) => {
  const dimension = DIMENSIONS[dimensionKey];
  const valueExpr = await dimensionExpr(query, dimensionKey);
  const codeExpr = dimension.codeField ? { $ifNull: [`$${dimension.codeField}`, null] } : null;
  const bySession = await conversionsBySession(query, configs);
  const [visitsRows, convertedRows] = await Promise.all([
    AnalyticsSession.aggregate(
      [
        { $match: await sessionMatchFor(query, query.currentRange) },
        { $group: { _id: { v: valueExpr, c: codeExpr }, visits: { $sum: 1 } } },
      ],
      AGGREGATE_OPTIONS
    ),
    bySession.size
      ? AnalyticsSession.aggregate(
          [
            {
              $match: {
                domainId: { $in: query.domainIds },
                sessionId: { $in: [...bySession.keys()] },
              },
            },
            { $project: { _id: 0, sessionId: 1, v: valueExpr, c: codeExpr } },
          ],
          AGGREGATE_OPTIONS
        )
      : [],
  ]);
  return mergeDimensionRows(visitsRows, convertedRows, bySession);
};

const landingPageStages = [
  { $sort: { entryTime: 1 } },
  { $group: { _id: '$sessionId', page: { $first: '$pageUrl' } } },
];

const entryPageRows = async (query, configs) => {
  const bySession = await conversionsBySession(query, configs);
  const [visitsRows, convertedRows] = await Promise.all([
    AnalyticsPageView.aggregate(
      [
        { $match: await pageViewMatchFor(query, query.currentRange) },
        ...landingPageStages,
        { $group: { _id: { v: '$page', c: null }, visits: { $sum: 1 } } },
      ],
      AGGREGATE_OPTIONS
    ),
    bySession.size
      ? AnalyticsPageView.aggregate(
          [
            {
              $match: {
                domainId: { $in: query.domainIds },
                sessionId: { $in: [...bySession.keys()] },
              },
            },
            ...landingPageStages,
            { $project: { _id: 0, sessionId: '$_id', v: '$page', c: null } },
          ],
          AGGREGATE_OPTIONS
        )
      : [],
  ]);
  return mergeDimensionRows(visitsRows, convertedRows, bySession);
};

export const buildConversionBreakdown = async (query) => {
  const dimension = CONVERSION_DIMENSIONS.includes(query.conversionDimension)
    ? query.conversionDimension
    : 'event';
  const empty = {
    dimension,
    configured: false,
    rows: [],
    total: 0,
    page: query.page,
    limit: query.limit,
  };
  if (!query.domainIds.length) return empty;

  const configs = await loadConfigs(query);
  let rows;
  if (dimension === 'event') rows = await eventRows(query, configs);
  else if (dimension === 'entry_page') rows = await entryPageRows(query, configs);
  else rows = await sessionDimensionRows(query, dimension, configs);

  const search = query.search?.toLowerCase();
  const filtered = rows
    .filter((row) => (dimension === 'event' ? true : row.visits > 0 || row.conversions > 0))
    .filter(
      (row) =>
        !search ||
        String(row.value ?? '')
          .toLowerCase()
          .includes(search)
    )
    .sort(
      (a, b) =>
        b.conversions - a.conversions ||
        (b.conversionRate ?? 0) - (a.conversionRate ?? 0) ||
        (b.visits || 0) - (a.visits || 0)
    );
  const skip = (query.page - 1) * query.limit;
  return {
    dimension,
    configured: configs.length > 0 || rows.some((row) => row.conversions > 0),
    rows: filtered.slice(skip, skip + query.limit),
    total: filtered.length,
    page: query.page,
    limit: query.limit,
  };
};
