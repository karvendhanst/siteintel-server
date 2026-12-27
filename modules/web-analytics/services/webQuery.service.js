import { analyticsPolicy, restrictRanges } from '../../billing/services/analyticsBilling.js';
import { ApiError } from '../../../common/errors/ApiError.js';
import { resolveDateRange, resolvePreviousDateRange } from '../../../utils/analytics/dateRange.js';
import { buildOwnHosts } from '../../analytics-core/channels.js';
import { cleanText, resolveTimezone } from '../../analytics-core/params.js';
import {
  getAuthenticatedOwnerId,
  getOwnerWebsites,
  scopeWebsites,
} from '../../analytics-core/ownership.js';
import { DIMENSIONS, FILTER_OPERATORS, INTERVALS, SORT_KEYS } from './webDimensions.js';

const WEB_PRESETS = Object.freeze([
  'today',
  'yesterday',
  'this_week_sun',
  'this_week_mon',
  '7days',
  'last_week_sun',
  '28days',
  '30days',
  'this_month',
  'last_month',
  '90days',
  'quarter_to_date',
  'year_to_date',
]);
const COMPARE_MODES = Object.freeze([
  'previous_period',
  'previous_period_match_dow',
  'previous_year',
  'previous_year_match_dow',
  'custom',
]);

const DEFAULT_PRESET = '28days';
const MAX_FILTERS = 10;
const MAX_FILTER_VALUE_LENGTH = 300;
const MAX_CUSTOM_RANGE_DAYS = 400;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;
export const EXPORT_LIMIT = 5000;
const DAY_MS = 24 * 60 * 60 * 1000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const isTrue = (value) => value === true || value === 'true' || value === '1';
const isoDate = (value) => (typeof value === 'string' && ISO_DATE.test(value) ? value : null);
const toInt = (value, fallback) => {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) ? number : fallback;
};

const parseFilters = (raw) => {
  if (raw == null || raw === '') return [];
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw ApiError.badRequest('filters must be a JSON array');
    }
  }
  if (!Array.isArray(parsed)) throw ApiError.badRequest('filters must be a JSON array');
  if (parsed.length > MAX_FILTERS) throw ApiError.badRequest(`At most ${MAX_FILTERS} filters`);

  return parsed.map((filter) => {
    const dimension = filter?.dimension;
    const operator = filter?.operator || 'is';
    const value = typeof filter?.value === 'string' ? filter.value.trim() : '';
    if (!DIMENSIONS[dimension]) throw ApiError.badRequest(`Unknown filter dimension: ${dimension}`);
    if (!FILTER_OPERATORS.includes(operator)) {
      throw ApiError.badRequest(`Unknown filter operator: ${operator}`);
    }
    if (!value || value.length > MAX_FILTER_VALUE_LENGTH) {
      throw ApiError.badRequest('Filter value is required');
    }
    return { dimension, operator, value };
  });
};

const resolveRange = (params, timezone) => {
  const startDate = isoDate(params.startDate);
  const endDate = isoDate(params.endDate);
  if (startDate && endDate) {
    const range = resolveDateRange({ startDate, endDate, timezone });
    const days = (range.end - range.start) / DAY_MS;
    if (days < 0 || days > MAX_CUSTOM_RANGE_DAYS) {
      throw ApiError.badRequest('Custom date range is invalid');
    }
    return { ...range, preset: 'custom', startDate, endDate };
  }
  const preset = WEB_PRESETS.includes(params.preset) ? params.preset : DEFAULT_PRESET;
  return { ...resolveDateRange({ preset, timezone }), preset };
};

const resolveInterval = (requested, range) => {
  const days = (range.end - range.start) / DAY_MS;
  const allowed = INTERVALS.filter((interval) => {
    if (interval === 'hour') return days <= 7;
    if (interval === 'month') return days >= 28;
    if (interval === 'week') return days >= 7;
    return days <= MAX_CUSTOM_RANGE_DAYS;
  });
  if (allowed.includes(requested)) return { interval: requested, allowed };
  let interval = 'month';
  if (days <= 1) interval = 'hour';
  else if (days <= 92) interval = 'day';
  else if (days <= 366) interval = 'week';
  return { interval, allowed };
};

export const buildWebQuery = async (req) => {
  const ownerObjectId = getAuthenticatedOwnerId(req);
  const params = req.query || {};
  const timezone = resolveTimezone(params.timezone);

  const websites = await getOwnerWebsites(ownerObjectId);
  const requestedDomainId = cleanText(params.domainId);
  const website = requestedDomainId
    ? scopeWebsites(websites, requestedDomainId)[0]
    : websites[0] || null;

  const currentRange = resolveRange(params, timezone);
  const compareEnabled = isTrue(params.isCompare);
  const compareMode = COMPARE_MODES.includes(params.compareMode)
    ? params.compareMode
    : 'previous_period';
  let previousRange = compareEnabled
    ? resolvePreviousDateRange(
        {
          compareMode,
          compareStartDate: isoDate(params.compareStartDate),
          compareEndDate: isoDate(params.compareEndDate),
          timezone,
        },
        currentRange
      )
    : null;

  const policy = website ? await analyticsPolicy(website.domainId, ownerObjectId,null,'history') : null;
  previousRange = restrictRanges(currentRange, previousRange, policy);
  const { interval, allowed: allowedIntervals } = resolveInterval(params.interval, currentRange);
  const limit = Math.min(Math.max(toInt(params.limit, DEFAULT_LIMIT), 1), MAX_LIMIT);

  return {
    ownerId: String(ownerObjectId),
    timezone,
    websites,
    website,
    domainId: website?.domainId || null,
    domainIds: website ? [website.domainId] : [],
    ownHosts: buildOwnHosts(website ? [website] : []),
    currentRange,
    previousRange,
    policy,
    compare: { enabled: Boolean(previousRange), mode: compareMode },
    interval,
    allowedIntervals,
    filters: parseFilters(params.filters),
    dimension: DIMENSIONS[params.dimension] ? params.dimension : null,
    sort: SORT_KEYS.includes(params.sort) ? params.sort : 'visitors',
    order: params.order === 'asc' ? 1 : -1,
    search: cleanText(params.search, 200),
    page: Math.max(toInt(params.page, 1), 1),
    limit,
  };
};

export const requireDimension = (query) => {
  if (!query.dimension) throw ApiError.badRequest('A valid dimension is required');
  return query.dimension;
};

const rangeOf = (range) => (range ? { start: range.start, end: range.end } : null);

export const queryCacheParts = (query, extra = {}) => ({
  ownerId: query.ownerId,
  domainId: query.domainId,
  timezone: query.timezone,
  current: rangeOf(query.currentRange),
  previous: rangeOf(query.previousRange),
  interval: query.interval,
  filters: query.filters,
  ...extra,
});

export const describeQuery = (query) => ({
  domainId: query.domainId,
  timezone: query.timezone,
  retentionDays: query.policy?.days,
  preset: query.currentRange.preset,
  current: rangeOf(query.currentRange),
  previous: rangeOf(query.previousRange),
  compare: query.compare,
  interval: query.interval,
  allowedIntervals: query.allowedIntervals,
  filters: query.filters,
});
