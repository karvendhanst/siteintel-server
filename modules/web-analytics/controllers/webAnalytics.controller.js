import { ApiError } from '../../../common/errors/ApiError.js';
import { asyncHandler } from '../../../common/errors/asyncHandler.js';
import { cacheKeyOf, createResponseCache } from '../../analytics-core/cache.js';
import {
  buildWebQuery,
  describeQuery,
  queryCacheParts,
  requireDimension,
} from '../services/webQuery.service.js';
import {
  buildAiReferrals,
  buildBotTraffic,
  buildBreakdown,
  buildBreakdownCsv,
  buildContext,
  buildCtaClicks,
  buildRealtime,
  buildSummary,
  buildTimeseries,
  buildVisitors,
} from '../services/webAnalytics.service.js';
import { readWebDataVersion } from '../services/webDataVersion.service.js';
import {
  CONVERSION_DIMENSIONS,
  buildConversionBreakdown,
} from '../services/webConversions.service.js';

const REALTIME_CACHE_SECONDS = 10;
const VISITORS_CACHE_SECONDS = 15;

const withResponseCache = createResponseCache('analytics:web:');

const send = (res, data, meta) => res.status(200).json({ success: true, data, meta });

const listParts = (query) => ({
  dimension: query.dimension,
  sort: query.sort,
  order: query.order,
  search: query.search,
  page: query.page,
  limit: query.limit,
});

const widget = (name, builder, { ttlSeconds, extraKey, validate, prepare } = {}) =>
  asyncHandler(async (req, res) => {
    const query = await buildWebQuery(req);
    prepare?.(req, query);
    validate?.(query);
    const version = await readWebDataVersion(query.domainId);
    const key = cacheKeyOf(name, version, queryCacheParts(query, extraKey?.(query)));
    const data = await withResponseCache(key, () => builder(query), ttlSeconds);
    return send(res, data, describeQuery(query));
  });

export const getContext = asyncHandler(async (req, res) => {
  const query = await buildWebQuery(req);
  return send(res, await buildContext(query), describeQuery(query));
});

export const getSummary = widget('summary', buildSummary);
export const getTimeseries = widget('timeseries', buildTimeseries);
export const getBreakdown = widget('breakdown', buildBreakdown, {
  validate: requireDimension,
  extraKey: listParts,
});
export const getVisitors = widget('visitors', buildVisitors, {
  ttlSeconds: VISITORS_CACHE_SECONDS,
  extraKey: listParts,
});
export const getCtaClicks = widget('cta-clicks', buildCtaClicks, {
  extraKey: (query) => ({ page: query.page, limit: query.limit }),
});
export const getConversionBreakdown = widget('conversions', buildConversionBreakdown, {
  prepare: (req, query) => {
    query.conversionDimension = CONVERSION_DIMENSIONS.includes(req.query.dimension)
      ? req.query.dimension
      : 'event';
  },
  extraKey: (query) => ({
    dimension: query.conversionDimension,
    search: query.search,
    page: query.page,
    limit: query.limit,
  }),
});
export const getBotTraffic = widget('bot-traffic', buildBotTraffic);
export const getAiReferrals = widget('ai-referrals', buildAiReferrals);
export const getRealtime = widget('realtime', buildRealtime, {
  ttlSeconds: REALTIME_CACHE_SECONDS,
});

export const exportBreakdown = asyncHandler(async (req, res) => {
  const query = await buildWebQuery(req);
  if (query.policy && !query.policy.csvExport) throw ApiError.forbidden('CSV export is not included with your access.');
  requireDimension(query);
  const csv = await buildBreakdownCsv(query);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${query.dimension}.csv"`);
  return res.status(200).send(csv);
});
