import AnalyticsSession from '../../../models/analytics/AnalyticsSession.model.js';
import AnalyticsPageView from '../../../models/analytics/AnalyticsPageView.model.js';
import { ownHostPattern, toMarketingChannel } from '../../analytics-core/channels.js';
import { cacheKeyOf, sharedLoad } from '../../analytics-core/cache.js';
import { escapeRegex } from '../../analytics-core/params.js';
import { DIMENSIONS, NONE_VALUE, referrerHostExpr } from './webDimensions.js';

const AGGREGATE_OPTIONS = { allowDiskUse: true };
const EMPTY = Object.freeze({ $in: [null, ''] });

const containsRegex = (value) => ({ $regex: escapeRegex(value), $options: 'i' });

const fieldCondition = (field, { operator, value }) => {
  if (operator === 'contains') return { [field]: containsRegex(value) };
  if (value === NONE_VALUE) {
    return { [field]: operator === 'is' ? EMPTY : { $nin: [null, ''] } };
  }
  return { [field]: operator === 'is' ? value : { $ne: value } };
};

const exprCondition = (expr, { operator, value }) => {
  if (operator === 'contains') {
    return { $regexMatch: { input: expr, regex: escapeRegex(value), options: 'i' } };
  }
  return { [operator === 'is' ? '$eq' : '$ne']: [expr, value] };
};

const loadChannelCombos = (domainIds, start, end) =>
  sharedLoad(cacheKeyOf('web:channel-combos', domainIds, start, end), () =>
    AnalyticsSession.aggregate(
      [
        { $match: { domainId: { $in: domainIds }, startTime: { $gte: start, $lte: end } } },
        {
          $group: {
            _id: {
              channel: { $ifNull: ['$channel', null] },
              source: { $toLower: { $ifNull: ['$campaignData.campaign_source', ''] } },
              hasCampaign: {
                $gt: [{ $strLenCP: { $ifNull: ['$campaignData.campaign_name', ''] } }, 0],
              },
            },
          },
        },
      ],
      AGGREGATE_OPTIONS
    )
  );

export const buildChannelExpr = async (query) => {
  const start = query.previousRange
    ? new Date(Math.min(query.previousRange.start, query.currentRange.start))
    : query.currentRange.start;
  const combos = await loadChannelCombos(query.domainIds, start, query.currentRange.end);

  const branches = [];
  for (const { _id: combo } of combos) {
    const label = toMarketingChannel(
      { channel: combo.channel, source: combo.source, campaignName: combo.hasCampaign },
      query.ownHosts
    );
    if (label === combo.channel) continue;
    branches.push({
      case: {
        $and: [
          { $eq: [{ $ifNull: ['$channel', null] }, combo.channel] },
          {
            $eq: [{ $toLower: { $ifNull: ['$campaignData.campaign_source', ''] } }, combo.source],
          },
          {
            $eq: [
              { $gt: [{ $strLenCP: { $ifNull: ['$campaignData.campaign_name', ''] } }, 0] },
              combo.hasCampaign,
            ],
          },
        ],
      },
      then: label,
    });
  }
  const fallback = { $ifNull: ['$channel', 'Direct'] };
  return branches.length ? { $switch: { branches, default: fallback } } : fallback;
};

export const dimensionExpr = async (query, dimensionKey) => {
  const dimension = DIMENSIONS[dimensionKey];
  if (dimension.computed === 'channel') return buildChannelExpr(query);
  if (dimension.computed === 'referrer') return referrerHostExpr(ownHostPattern(query.ownHosts));
  return dimension.expr;
};

// ---------------------------------------------------------------------------
// Page-level filters resolve to the sessions that match them.
// ---------------------------------------------------------------------------
const pageViewRangeMatch = (query, range) => ({
  domainId: { $in: query.domainIds },
  entryTime: { $gte: range.start, $lte: range.end },
});

const pageFilterCondition = (dimension, filter) => {
  if (dimension.scope === 'pageview') {
    // Views are matched positively; "is not" excludes the sessions that viewed it.
    return fieldCondition(dimension.field, {
      ...filter,
      operator: filter.operator === 'is_not' ? 'is' : filter.operator,
    });
  }
  return fieldCondition('page', filter);
};

const sessionIdsForPageFilter = async (query, range, dimension, filter) => {
  const condition = pageFilterCondition(dimension, filter);
  if (dimension.scope === 'pageview') {
    const ids = await AnalyticsPageView.distinct('sessionId', {
      ...pageViewRangeMatch(query, range),
      ...condition,
    });
    return { sessionId: filter.operator === 'is_not' ? { $nin: ids } : { $in: ids } };
  }

  const rows = await AnalyticsPageView.aggregate(
    [
      { $match: pageViewRangeMatch(query, range) },
      { $sort: { entryTime: 1 } },
      {
        $group: {
          _id: '$sessionId',
          page: { [dimension.scope === 'entry' ? '$first' : '$last']: '$pageUrl' },
        },
      },
      { $match: condition },
      { $project: { _id: 1 } },
    ],
    AGGREGATE_OPTIONS
  );
  return { sessionId: { $in: rows.map((row) => row._id) } };
};

// ---------------------------------------------------------------------------
// Public scope builders
// ---------------------------------------------------------------------------
export const sessionMatchFor = async (query, range) => {
  const base = {
    domainId: { $in: query.domainIds },
    startTime: { $gte: range.start, $lte: range.end },
  };
  if (!query.filters.length) return base;

  const and = [];
  const exprs = [];
  for (const filter of query.filters) {
    const dimension = DIMENSIONS[filter.dimension];
    if (dimension.scope === 'session') {
      if (dimension.computed) {
        exprs.push(exprCondition(await dimensionExpr(query, filter.dimension), filter));
      } else {
        and.push(fieldCondition(dimension.field, filter));
      }
    } else {
      and.push(await sessionIdsForPageFilter(query, range, dimension, filter));
    }
  }
  if (exprs.length) and.push({ $expr: { $and: exprs } });
  return { ...base, $and: and };
};

const filteredSessionIds = async (query, range) =>
  AnalyticsSession.distinct('sessionId', await sessionMatchFor(query, range));

export const pageViewMatchFor = async (query, range) => {
  const base = pageViewRangeMatch(query, range);
  if (!query.filters.length) return base;
  return { ...base, sessionId: { $in: await filteredSessionIds(query, range) } };
};

export const eventMatchFor = async (query, range, extra = {}) => {
  const base = {
    domainId: { $in: query.domainIds },
    timestamp: { $gte: range.start, $lte: range.end },
    ...extra,
  };
  if (!query.filters.length) return base;
  return { ...base, sessionId: { $in: await filteredSessionIds(query, range) } };
};
