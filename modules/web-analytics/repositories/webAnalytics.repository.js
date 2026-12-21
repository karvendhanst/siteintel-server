import AnalyticsSession from '../../../models/analytics/AnalyticsSession.model.js';
import AnalyticsPageView from '../../../models/analytics/AnalyticsPageView.model.js';
import AnalyticsEvent from '../../../models/analytics/AnalyticsEvent.model.js';
import AnalyticsVisitor from '../../../models/analytics/AnalyticsVisitor.model.js';
import { bouncedSessionExpr, visitorKeyExpr } from '../../analytics-core/metrics.js';
import { escapeRegex } from '../../analytics-core/params.js';
import { NONE_VALUE } from '../services/webDimensions.js';

const AGGREGATE_OPTIONS = { allowDiskUse: true };

// ---------------------------------------------------------------------------
// Shared pipeline pieces
// ---------------------------------------------------------------------------
const percentOf = (part, whole) => ({
  $cond: [
    { $gt: [whole, 0] },
    { $round: [{ $multiply: [{ $divide: [part, whole] }, 100] }, 0] },
    null,
  ],
});

const secondsPer = (totalMs, count) => ({
  $cond: [
    { $gt: [count, 0] },
    { $round: [{ $divide: [totalMs, { $multiply: [count, 1000] }] }, 0] },
    null,
  ],
});

const sessionPartials = {
  visits: { $sum: 1 },
  views: { $sum: { $ifNull: ['$pageCount', 0] } },
  bounces: { $sum: { $cond: [bouncedSessionExpr, 1, 0] } },
  durationMs: { $sum: { $ifNull: ['$totalTimeMs', 0] } },
};

const rollUp = {
  visitors: { $sum: 1 },
  visits: { $sum: '$visits' },
  views: { $sum: '$views' },
  bounces: { $sum: '$bounces' },
  durationMs: { $sum: '$durationMs' },
};

const metricProjection = {
  visitors: 1,
  visits: 1,
  views: 1,
  bounceRate: percentOf('$bounces', '$visits'),
  visitDuration: secondsPer('$durationMs', '$visits'),
};

const sessionMetricStages = (valueExpr, { codeField, parents } = {}) => {
  const parentKey = parents
    ? Object.fromEntries(
        Object.entries(parents).map(([name, field]) => [name, { $ifNull: [`$${field}`, null] }])
      )
    : null;
  const parentFields = parents
    ? Object.fromEntries(Object.keys(parents).map((name) => [name, `$_id.p.${name}`]))
    : {};
  return [
    {
      $group: {
        _id: { v: valueExpr, k: visitorKeyExpr, ...(parentKey && { p: parentKey }) },
        ...sessionPartials,
        ...(codeField && { code: { $first: `$${codeField}` } }),
      },
    },
    {
      $group: {
        _id: parentKey ? { v: '$_id.v', p: '$_id.p' } : '$_id.v',
        ...rollUp,
        ...(codeField && { code: { $first: '$code' } }),
      },
    },
    {
      $project: {
        _id: 0,
        value: parentKey ? '$_id.v' : '$_id',
        ...parentFields,
        ...(codeField && { code: 1 }),
        ...metricProjection,
      },
    },
  ];
};

const pageValue = (field) => ({
  $cond: [{ $in: [{ $ifNull: [`$${field}`, null] }, [null, '']] }, NONE_VALUE, `$${field}`],
});

const pageViewMetricStages = (field) => [
  {
    $group: {
      _id: {
        v: pageValue(field),
        s: '$sessionId',
        k: { $ifNull: ['$visitorId', '$sessionId'] },
      },
      views: { $sum: 1 },
      seconds: { $sum: { $ifNull: ['$timeOnPage', 0] } },
    },
  },
  {
    $group: {
      _id: { v: '$_id.v', k: '$_id.k' },
      visits: { $sum: 1 },
      views: { $sum: '$views' },
      seconds: { $sum: '$seconds' },
    },
  },
  {
    $group: {
      _id: '$_id.v',
      visitors: { $sum: 1 },
      visits: { $sum: '$visits' },
      views: { $sum: '$views' },
      seconds: { $sum: '$seconds' },
    },
  },
  {
    $project: {
      _id: 0,
      value: '$_id',
      visitors: 1,
      visits: 1,
      views: 1,
      timeOnPage: {
        $cond: [{ $gt: ['$views', 0] }, { $round: [{ $divide: ['$seconds', '$views'] }, 0] }, null],
      },
    },
  },
];

const entryExitMetricStages = (scope) => [
  { $sort: { entryTime: 1 } },
  {
    $group: {
      _id: '$sessionId',
      page: { [scope === 'entry' ? '$first' : '$last']: '$pageUrl' },
      k: { $first: { $ifNull: ['$visitorId', '$sessionId'] } },
      views: { $sum: 1 },
      seconds: { $sum: { $ifNull: ['$timeOnPage', 0] } },
    },
  },
  {
    $group: {
      _id: { v: pageValue('page'), k: '$k' },
      visits: { $sum: 1 },
      views: { $sum: '$views' },
      bounces: { $sum: { $cond: [{ $lte: ['$views', 1] }, 1, 0] } },
      durationMs: { $sum: { $multiply: ['$seconds', 1000] } },
    },
  },
  { $group: { _id: '$_id.v', ...rollUp } },
  { $project: { _id: 0, value: '$_id', ...metricProjection } },
];

const pageTail = ({ search, sort, order, skip, limit }) => [
  ...(search ? [{ $match: { value: { $regex: escapeRegex(search), $options: 'i' } } }] : []),
  {
    $facet: {
      rows: [{ $sort: { [sort]: order, value: 1 } }, { $skip: skip }, { $limit: limit }],
      total: [{ $count: 'count' }],
    },
  },
];

const unpackPage = ([result]) => ({
  rows: result?.rows || [],
  total: result?.total?.[0]?.count || 0,
});

// "https://site.com/pricing?x=1" -> "/pricing"
const pagePathExpr = (field) => ({
  $let: {
    vars: {
      match: {
        $regexFind: {
          input: { $ifNull: [field, ''] },
          regex: '^(?:[a-z][a-z0-9+.-]*://[^/?#]*)?([^?#]*)',
          options: 'i',
        },
      },
    },
    in: {
      $let: {
        vars: { path: { $ifNull: [{ $arrayElemAt: ['$$match.captures', 0] }, ''] } },
        in: { $cond: [{ $eq: ['$$path', ''] }, '/', '$$path'] },
      },
    },
  },
});

// Buckets a date in the dashboard timezone; weeks start on Monday like listDateLabels.
export const bucketExpr = (date, interval, timezone) => {
  if (interval === 'week') {
    return {
      $dateToString: {
        format: '%Y-%m-%d',
        date: { $dateTrunc: { date, unit: 'week', startOfWeek: 'monday', timezone } },
        timezone,
      },
    };
  }
  const formats = { hour: '%Y-%m-%dT%H:00', day: '%Y-%m-%d', month: '%Y-%m' };
  return { $dateToString: { format: formats[interval], date, timezone } };
};

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------
export class WebAnalyticsRepository {
  static async getSummary(sessionMatch) {
    const [row] = await AnalyticsSession.aggregate(
      [{ $match: sessionMatch }, ...sessionMetricStages(null)],
      AGGREGATE_OPTIONS
    );
    return row || { visitors: 0, visits: 0, views: 0, bounceRate: null, visitDuration: null };
  }

  static async getSessionBreakdown(sessionMatch, { valueExpr, codeField, parents, ...page }) {
    return unpackPage(
      await AnalyticsSession.aggregate(
        [
          { $match: sessionMatch },
          ...sessionMetricStages(valueExpr, { codeField, parents }),
          ...pageTail(page),
        ],
        AGGREGATE_OPTIONS
      )
    );
  }

  static async getPageViewBreakdown(pageViewMatch, { field, ...page }) {
    return unpackPage(
      await AnalyticsPageView.aggregate(
        [{ $match: pageViewMatch }, ...pageViewMetricStages(field), ...pageTail(page)],
        AGGREGATE_OPTIONS
      )
    );
  }

  static async getEntryExitBreakdown(pageViewMatch, { scope, ...page }) {
    return unpackPage(
      await AnalyticsPageView.aggregate(
        [{ $match: pageViewMatch }, ...entryExitMetricStages(scope), ...pageTail(page)],
        AGGREGATE_OPTIONS
      )
    );
  }

  // One row per bucket. A visitor is "new" in the bucket that holds their firstSeenAt.
  static async getTimeseries(sessionMatch, { domainId, interval, timezone }) {
    return AnalyticsSession.aggregate(
      [
        { $match: sessionMatch },
        {
          $group: {
            _id: {
              b: bucketExpr('$startTime', interval, timezone),
              k: visitorKeyExpr,
              visitorId: '$visitorId',
            },
            ...sessionPartials,
          },
        },
        {
          $lookup: {
            from: AnalyticsVisitor.collection.name,
            localField: '_id.visitorId',
            foreignField: 'visitorId',
            pipeline: [{ $match: { domainId } }, { $project: { _id: 0, firstSeenAt: 1 } }],
            as: 'visitor',
          },
        },
        {
          $addFields: {
            isNew: {
              $let: {
                vars: { firstSeenAt: { $first: '$visitor.firstSeenAt' } },
                in: {
                  $cond: [
                    { $eq: [{ $ifNull: ['$$firstSeenAt', null] }, null] },
                    false,
                    { $eq: [bucketExpr('$$firstSeenAt', interval, timezone), '$_id.b'] },
                  ],
                },
              },
            },
          },
        },
        {
          $group: {
            _id: '$_id.b',
            ...rollUp,
            newVisitors: { $sum: { $cond: ['$isNew', 1, 0] } },
          },
        },
        {
          $project: {
            _id: 0,
            date: '$_id',
            newVisitors: 1,
            ...metricProjection,
          },
        },
      ],
      AGGREGATE_OPTIONS
    );
  }

  // Latest session per visitor, newest first.
  static async getVisitors(sessionMatch, { skip, limit }) {
    return unpackPage(
      await AnalyticsSession.aggregate(
        [
          { $match: sessionMatch },
          { $sort: { lastActivity: -1 } },
          {
            $group: {
              _id: visitorKeyExpr,
              visitorId: { $first: '$visitorId' },
              lastSeen: { $max: '$lastActivity' },
              firstSeen: { $min: '$startTime' },
              visits: { $sum: 1 },
              views: { $sum: { $ifNull: ['$pageCount', 0] } },
              latest: {
                $first: {
                  sessionId: '$sessionId',
                  country: '$country',
                  countryCode: '$countryCode',
                  region: '$region',
                  city: '$city',
                  device: '$device',
                  os: '$os',
                  browser: '$browser',
                  channel: '$channel',
                  referrer: '$referrer',
                  campaignData: '$campaignData',
                },
              },
            },
          },
          {
            $facet: {
              rows: [{ $sort: { lastSeen: -1, _id: 1 } }, { $skip: skip }, { $limit: limit }],
              total: [{ $count: 'count' }],
            },
          },
        ],
        AGGREGATE_OPTIONS
      )
    );
  }

  static async countEventsByVisitor(eventMatch, visitorIds) {
    if (!visitorIds.length) return new Map();
    const rows = await AnalyticsEvent.aggregate(
      [
        { $match: { ...eventMatch, visitorId: { $in: visitorIds } } },
        { $group: { _id: '$visitorId', events: { $sum: 1 } } },
      ],
      AGGREGATE_OPTIONS
    );
    return new Map(rows.map((row) => [row._id, row.events]));
  }

  // Clicks grouped by element, page and destination; users = unique clickers.
  static async getCtaClicks(eventMatch, { skip, limit }) {
    const [result] = await AnalyticsEvent.aggregate(
      [
        { $match: eventMatch },
        {
          $group: {
            _id: {
              elementId: '$clickData.elementId',
              elementText: '$clickData.elementText',
              elementType: '$clickData.elementType',
              href: '$clickData.href',
              pagePath: { $ifNull: ['$clickData.pagePath', pagePathExpr('$pageLocation')] },
              k: { $ifNull: ['$visitorId', '$sessionId'] },
            },
            clicks: { $sum: 1 },
          },
        },
        {
          $group: {
            _id: {
              elementId: '$_id.elementId',
              elementText: '$_id.elementText',
              elementType: '$_id.elementType',
              href: '$_id.href',
              pagePath: '$_id.pagePath',
            },
            clicks: { $sum: '$clicks' },
            users: { $sum: 1 },
          },
        },
        {
          $facet: {
            rows: [
              { $sort: { clicks: -1, users: -1, '_id.elementText': 1 } },
              { $skip: skip },
              { $limit: limit },
              {
                $project: {
                  _id: 0,
                  elementId: '$_id.elementId',
                  elementText: '$_id.elementText',
                  elementType: '$_id.elementType',
                  href: '$_id.href',
                  pagePath: '$_id.pagePath',
                  clicks: 1,
                  users: 1,
                },
              },
            ],
            totals: [{ $group: { _id: null, rows: { $sum: 1 }, clicks: { $sum: '$clicks' } } }],
          },
        },
      ],
      AGGREGATE_OPTIONS
    );
    return {
      rows: result?.rows || [],
      total: result?.totals?.[0]?.rows || 0,
      totalClicks: result?.totals?.[0]?.clicks || 0,
    };
  }

  // Unique visitors who viewed each page, for click rates.
  static async getPageViewers(pageViewMatch, pagePaths) {
    if (!pagePaths.length) return new Map();
    const rows = await AnalyticsPageView.aggregate(
      [
        { $match: { ...pageViewMatch, pageUrl: { $in: pagePaths } } },
        { $group: { _id: { page: '$pageUrl', k: { $ifNull: ['$visitorId', '$sessionId'] } } } },
        { $group: { _id: '$_id.page', viewers: { $sum: 1 } } },
      ],
      AGGREGATE_OPTIONS
    );
    return new Map(rows.map((row) => [row._id, row.viewers]));
  }

  static async getBotTraffic(sessionMatch) {
    const flagged = {
      $or: [{ isDatacenter: true }, { isProxy: true }, { isVpn: true }, { isTor: true }],
    };
    const typeExpr = {
      $switch: {
        branches: [
          { case: { $eq: ['$isTor', true] }, then: 'Tor' },
          { case: { $eq: ['$isVpn', true] }, then: 'VPN' },
          { case: { $eq: ['$isProxy', true] }, then: 'Proxy' },
        ],
        default: 'Datacenter',
      },
    };
    const [result] = await AnalyticsSession.aggregate(
      [
        { $match: sessionMatch },
        {
          $facet: {
            overall: [
              {
                $group: {
                  _id: null,
                  visits: { $sum: 1 },
                  flagged: {
                    $sum: {
                      $cond: [
                        {
                          $or: [
                            { $eq: ['$isDatacenter', true] },
                            { $eq: ['$isProxy', true] },
                            { $eq: ['$isVpn', true] },
                            { $eq: ['$isTor', true] },
                          ],
                        },
                        1,
                        0,
                      ],
                    },
                  },
                },
              },
            ],
            byType: [
              { $match: flagged },
              ...sessionMetricStages(typeExpr),
              { $sort: { visits: -1, value: 1 } },
            ],
            byNetwork: [
              { $match: flagged },
              ...sessionMetricStages({ $ifNull: ['$isp', NONE_VALUE] }),
              { $sort: { visits: -1, value: 1 } },
              { $limit: 10 },
            ],
          },
        },
      ],
      AGGREGATE_OPTIONS
    );
    return {
      visits: result?.overall?.[0]?.visits || 0,
      flagged: result?.overall?.[0]?.flagged || 0,
      byType: result?.byType || [],
      byNetwork: result?.byNetwork || [],
    };
  }
}
