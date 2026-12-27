import { analyticsPolicy } from '../../billing/services/analyticsBilling.js';
import mongoose from 'mongoose';
import { ApiError } from '../../../common/errors/ApiError.js';
import { redisClient } from '../../../config/redis.js';
import AnalyticsCustomEvent from '../../../models/analytics/AnalyticsCustomEvent.model.js';
import AnalyticsEvent from '../../../models/analytics/AnalyticsEvent.model.js';
import { customEventVersionKey } from '../../analytics-core/customEventCache.js';
import {
  AUTOMATIC_EVENT_NAMES,
  DERIVED_EVENT_TYPE,
  conditionsToMongo,
  normalizeDefinition,
} from '../../analytics-core/customEvents.js';
import {
  BUILT_IN_PARAMS,
  CUSTOM_PARAM_KEY,
  OPERATOR_LABELS,
  OPERATORS,
  resolveParam,
} from '../../analytics-core/eventParams.js';
import {
  COUNTING_METHODS,
  getKeyEventConfigs,
  isMarked,
  markConversion,
  periodsOf,
  setCountingMethod,
  unmarkConversion,
} from '../../analytics-core/keyEvents.js';
import { CHANNEL_LABELS } from '../../analytics-core/channels.js';
import {
  getAuthenticatedOwnerId,
  getOwnerWebsites,
} from '../../analytics-core/ownership.js';
import { bumpWebDataVersion } from './webDataVersion.service.js';
import { conversionCountsByName } from './webConversions.service.js';

const AGGREGATE_OPTIONS = { allowDiskUse: true, maxTimeMS: 15000 };
const DAY_MS = 24 * 60 * 60 * 1000;
const DISCOVERY_DAYS = 30;
const PARAM_SAMPLE_LIMIT = 20000;
const PREVIEW_SAMPLE_LIMIT = 5;
const MAX_DEFINITIONS_PER_WEBSITE = 50;
const CONVERSION_EVENT_NAME = /^[a-z0-9_\-.]{1,120}$/;

export const eventNameExpr = { $ifNull: ['$eventName', '$eventType'] };

const discoverySince = since => new Date(Math.max(+since || 0, Date.now() - DISCOVERY_DAYS * DAY_MS));

// ---------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------
export const requireWebsite = async (req, domainId) => {
  const ownerId = getAuthenticatedOwnerId(req);
  const websites = await getOwnerWebsites(ownerId);
  const website = websites.find((item) => item.domainId === String(domainId || ''));
  if (!website) throw ApiError.forbidden('Website access denied');
  return {
    website,
    policy: await analyticsPolicy(website.domainId, ownerId,null,req.method==='GET'?'history':'collect'),
    ownerId: String(ownerId),
    userId: req.user?.userId ? String(req.user.userId) : null,
  };
};

const notifyChanged = async (domainId, { definitions = false } = {}) => {
  if (definitions) {
    try {
      if (redisClient.status === 'wait') await redisClient.connect();
      await redisClient.incr(customEventVersionKey(domainId));
    } catch (error) {
      console.error('[analytics-server][web] Custom event version bump failed:', error.message);
    }
  }
  await bumpWebDataVersion(domainId);
};

// ---------------------------------------------------------------------------
// Event catalog
// ---------------------------------------------------------------------------
const sourceOf = (eventType) => {
  if (eventType === DERIVED_EVENT_TYPE) return 'custom_event';
  if (['custom', 'conversion', 'click'].includes(eventType)) return 'tracked';
  return 'automatic';
};

export const buildEventCatalog = async (query) => {
  const domainId = query.domainId;
  if (!domainId) return { rows: [] };
  const range = query.currentRange;

  const [rows, definitions, configs] = await Promise.all([
    AnalyticsEvent.aggregate(
      [
        { $match: { domainId, timestamp: { $gte: range.start, $lte: range.end } } },
        {
          $group: {
            _id: { name: eventNameExpr, visitor: { $ifNull: ['$visitorId', '$sessionId'] } },
            count: { $sum: 1 },
            type: { $first: '$eventType' },
            lastSeen: { $max: '$timestamp' },
          },
        },
        {
          $group: {
            _id: '$_id.name',
            count: { $sum: '$count' },
            users: { $sum: 1 },
            type: { $first: '$type' },
            lastSeen: { $max: '$lastSeen' },
          },
        },
        { $sort: { count: -1 } },
        { $limit: 500 },
      ],
      AGGREGATE_OPTIONS
    ),
    AnalyticsCustomEvent.find({ domainId }).select('name status').lean(),
    getKeyEventConfigs([domainId]),
  ]);

  const byName = new Map(
    rows
      .filter((row) => row._id)
      .map((row) => [
        row._id,
        {
          eventName: row._id,
          count: row.count,
          users: row.users,
          lastSeen: row.lastSeen,
          source: sourceOf(row.type),
        },
      ])
  );
  for (const definition of definitions) {
    const existing = byName.get(definition.name);
    if (existing) existing.source = 'custom_event';
    else
      byName.set(definition.name, {
        eventName: definition.name,
        count: 0,
        users: 0,
        lastSeen: null,
        source: 'custom_event',
      });
  }
  const configByName = new Map(configs.map((config) => [config.eventName, config]));
  for (const config of configs) {
    if (!byName.has(config.eventName) && isMarked(config)) {
      byName.set(config.eventName, {
        eventName: config.eventName,
        count: 0,
        users: 0,
        lastSeen: null,
        source: 'tracked',
      });
    }
  }

  return {
    rows: [...byName.values()]
      .map((row) => ({ ...row, isConversion: isMarked(configByName.get(row.eventName)) }))
      .sort((a, b) => b.count - a.count || a.eventName.localeCompare(b.eventName)),
  };
};

// ---------------------------------------------------------------------------
// Parameters and values
// ---------------------------------------------------------------------------
const TYPE_BY_BSON = {
  string: 'string',
  double: 'number',
  int: 'number',
  long: 'number',
  bool: 'boolean',
};

export const buildEventParams = async (domainId, { eventName, since } = {}) => {
  const match = {
    domainId,
    timestamp: { $gte: discoverySince(since) },
    params: { $type: 'object' },
    ...(eventName ? { eventName } : {}),
  };
  const discovered = await AnalyticsEvent.aggregate(
    [
      { $match: match },
      { $sort: { timestamp: -1 } },
      { $limit: PARAM_SAMPLE_LIMIT },
      { $project: { kv: { $objectToArray: '$params' } } },
      { $unwind: '$kv' },
      { $group: { _id: { k: '$kv.k', t: { $type: '$kv.v' } }, count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ],
    AGGREGATE_OPTIONS
  );

  const custom = new Map();
  for (const row of discovered) {
    const type = TYPE_BY_BSON[row._id.t];
    if (!type || !CUSTOM_PARAM_KEY.test(row._id.k) || custom.has(row._id.k)) continue;
    custom.set(row._id.k, {
      key: row._id.k,
      label: row._id.k,
      group: 'Custom parameters',
      type,
      builtIn: false,
    });
  }

  return {
    params: [
      ...BUILT_IN_PARAMS.map(({ key, label, group, type }) => ({
        key,
        label,
        group,
        type,
        builtIn: true,
      })),
      ...[...custom.values()].sort((a, b) => a.key.localeCompare(b.key)),
    ],
    operators: OPERATORS,
    operatorLabels: OPERATOR_LABELS,
  };
};

// Fixed options shown first for each parameter, matching what the tracker and worker store.
const DEFAULT_PARAM_VALUES = Object.freeze({
  event_name: AUTOMATIC_EVENT_NAMES,
  element_type: ['a', 'button', 'input'],
  device_type: ['Desktop', 'Mobile', 'Tablet'],
  browser: ['Chrome', 'Safari', 'Firefox', 'Edge', 'Opera', 'Other'],
  os: ['Windows', 'macOS', 'iOS', 'Android', 'Linux', 'Unknown'],
  channel: CHANNEL_LABELS,
});

// Value options for a text parameter: only fixed defaults (and custom event names for
// event_name). Tracked data is never used; other values are typed in.
export const buildParamValues = async (domainId, { param, type }) => {
  const resolved = resolveParam(String(param || ''), type);
  if (!resolved) throw ApiError.badRequest('Unknown parameter');
  if (resolved.type !== 'string') return { values: [] };

  const defaults = [...(DEFAULT_PARAM_VALUES[param] || [])];
  if (param === 'event_name') {
    const definitions = await AnalyticsCustomEvent.find({ domainId }).select('name').lean();
    defaults.push(...definitions.map((item) => item.name));
  }
  return { values: [...new Set(defaults)].map((value) => ({ value })) };
};

// ---------------------------------------------------------------------------
// Custom event definitions
// ---------------------------------------------------------------------------
const validationError = (errors) =>
  ApiError.badRequest(
    'Please fix the highlighted fields',
    Object.entries(errors).map(([field, message]) => ({ field, message }))
  );

const toDefinitionDto = (definition, stats) => ({
  id: String(definition._id),
  name: definition.name,
  conditions: definition.conditions,
  copyParams: definition.copyParams !== false,
  status: definition.status,
  version: definition.version,
  createdAt: definition.createdAt,
  updatedAt: definition.updatedAt,
  events: stats?.get(String(definition._id)) || 0,
});

export const listDefinitions = async (
  domainId,
  range = { start: discoverySince(), end: new Date() }
) => {
  const [definitions, counts] = await Promise.all([
    AnalyticsCustomEvent.find({ domainId }).sort({ createdAt: -1 }).lean(),
    AnalyticsEvent.aggregate(
      [
        {
          $match: {
            domainId,
            eventType: DERIVED_EVENT_TYPE,
            timestamp: { $gte: range.start, $lte: range.end },
          },
        },
        { $group: { _id: '$derivedFrom.definitionId', count: { $sum: 1 } } },
      ],
      AGGREGATE_OPTIONS
    ),
  ]);
  const stats = new Map(counts.map((row) => [row._id, row.count]));
  return definitions.map((definition) => toDefinitionDto(definition, stats));
};

const findDefinition = async (domainId, id) => {
  if (!mongoose.Types.ObjectId.isValid(id)) throw ApiError.notFound('Custom event not found');
  const definition = await AnalyticsCustomEvent.findOne({ _id: id, domainId }).lean();
  if (!definition) throw ApiError.notFound('Custom event not found');
  return definition;
};

const assertNameAvailable = async (domainId, name, exceptId = null) => {
  const clash = await AnalyticsCustomEvent.findOne({
    domainId,
    name,
    ...(exceptId ? { _id: { $ne: exceptId } } : {}),
  })
    .select('_id')
    .lean();
  if (clash) {
    throw validationError({ name: 'A custom event with this name already exists' });
  }
};

export const createDefinition = async ({ domainId, ownerId, userId }, input) => {
  const { value, errors } = normalizeDefinition(input);
  if (errors) throw validationError(errors);
  if ((await AnalyticsCustomEvent.countDocuments({ domainId })) >= MAX_DEFINITIONS_PER_WEBSITE) {
    throw ApiError.badRequest(
      `A website can have at most ${MAX_DEFINITIONS_PER_WEBSITE} custom events`
    );
  }
  await assertNameAvailable(domainId, value.name);
  try {
    const created = await AnalyticsCustomEvent.create({
      ...value,
      domainId,
      ownerId,
      status: input.status === 'paused' ? 'paused' : 'active',
      createdBy: userId,
      updatedBy: userId,
    });
    await notifyChanged(domainId, { definitions: true });
    return toDefinitionDto(created.toObject());
  } catch (error) {
    if (error.code === 11000) {
      throw validationError({ name: 'A custom event with this name already exists' });
    }
    throw error;
  }
};

export const updateDefinition = async ({ domainId, userId }, id, input) => {
  const existing = await findDefinition(domainId, id);
  const { value, errors } = normalizeDefinition({
    name: input.name ?? existing.name,
    conditions: input.conditions ?? existing.conditions,
    copyParams: input.copyParams ?? existing.copyParams,
  });
  if (errors) throw validationError(errors);
  await assertNameAvailable(domainId, value.name, existing._id);
  const status = ['active', 'paused'].includes(input.status) ? input.status : existing.status;

  const updated = await AnalyticsCustomEvent.findOneAndUpdate(
    { _id: existing._id, domainId },
    { $set: { ...value, status, updatedBy: userId }, $inc: { version: 1 } },
    { returnDocument: 'after' }
  ).lean();
  await notifyChanged(domainId, { definitions: true });
  return toDefinitionDto(updated);
};

export const deleteDefinition = async ({ domainId }, id) => {
  const existing = await findDefinition(domainId, id);
  await AnalyticsCustomEvent.deleteOne({ _id: existing._id, domainId });
  await notifyChanged(domainId, { definitions: true });
  return { id: String(existing._id), deleted: true };
};

export const previewDefinition = async (domainId, input, since) => {
  const { value, errors } = normalizeDefinition({ ...input, name: 'preview' });
  if (errors) throw validationError(errors);
  const { conditions } = value;

  const match = {
    domainId,
    timestamp: { $gte: discoverySince(since) },
    ...conditionsToMongo(conditions),
  };
  const [count, samples] = await Promise.all([
    AnalyticsEvent.countDocuments(match).maxTimeMS(15000),
    AnalyticsEvent.find(match)
      .sort({ timestamp: -1 })
      .limit(PREVIEW_SAMPLE_LIMIT)
      .select('eventName eventType pageLocation timestamp')
      .maxTimeMS(15000)
      .lean(),
  ]);
  return {
    days: DISCOVERY_DAYS,
    count,
    samples: samples.map((event) => ({
      eventName: event.eventName || event.eventType,
      pageLocation: event.pageLocation,
      timestamp: event.timestamp,
    })),
  };
};

// ---------------------------------------------------------------------------
// Conversion events
// ---------------------------------------------------------------------------
const toConversionDto = (config, counts) => {
  const periods = periodsOf(config);
  const open = isMarked(config) ? periods[periods.length - 1] : null;
  return {
    eventName: config.eventName,
    countingMethod: config.countingMethod || 'event',
    isConversion: Boolean(open),
    markedSince: open?.from || null,
    conversions: counts?.get(config.eventName)?.conversions || 0,
  };
};

export const listConversions = async (
  domainId,
  range = { start: discoverySince(), end: new Date() }
) => {
  const configs = await getKeyEventConfigs([domainId]);
  const counts = await conversionCountsByName({
    domainIds: [domainId],
    configs,
    range,
  });
  return configs
    .filter(isMarked)
    .map((config) => toConversionDto(config, counts))
    .sort((a, b) => a.eventName.localeCompare(b.eventName));
};

const cleanEventName = (value) => {
  const name = String(value || '')
    .trim()
    .toLowerCase();
  if (!CONVERSION_EVENT_NAME.test(name)) {
    throw validationError({
      eventName: 'Use lowercase letters, numbers, underscores, dots or dashes (max 120)',
    });
  }
  return name;
};

const cleanCountingMethod = (value) => {
  if (value == null) return undefined;
  if (!COUNTING_METHODS.includes(value)) {
    throw validationError({ countingMethod: 'Choose once per event or once per session' });
  }
  return value;
};

export const addConversion = async ({ domainId, userId }, input) => {
  const eventName = cleanEventName(input?.eventName);
  const config = await markConversion({
    domainId,
    eventName,
    countingMethod: cleanCountingMethod(input?.countingMethod),
    userId,
  });
  await notifyChanged(domainId);
  return toConversionDto(config);
};

export const updateConversion = async ({ domainId, userId }, eventName, input) => {
  const name = cleanEventName(eventName);
  const countingMethod = cleanCountingMethod(input?.countingMethod);
  if (!countingMethod) throw validationError({ countingMethod: 'countingMethod is required' });
  const config = await setCountingMethod({ domainId, eventName: name, countingMethod, userId });
  if (!config) throw ApiError.notFound('Conversion event not found');
  await notifyChanged(domainId);
  return toConversionDto(config);
};

export const removeConversion = async ({ domainId, userId }, eventName) => {
  const name = cleanEventName(eventName);
  const config = await unmarkConversion({ domainId, eventName: name, userId });
  if (!config) throw ApiError.notFound('Conversion event not found');
  await notifyChanged(domainId);
  return toConversionDto(config);
};
