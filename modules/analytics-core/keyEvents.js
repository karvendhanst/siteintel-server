import AnalyticsEvent from '../../models/analytics/AnalyticsEvent.model.js';
import AnalyticsKeyEvent from '../../models/analytics/AnalyticsKeyEvent.model.js';

const AGGREGATE_OPTIONS = { allowDiskUse: true };
const LEGACY_FROM = new Date(0);
export const COUNTING_METHODS = Object.freeze(['event', 'session']);

export const periodsOf = (config) => {
  if (Array.isArray(config?.activePeriods) && config.activePeriods.length) {
    return config.activePeriods;
  }
  return config?.isKeyEvent ? [{ from: LEGACY_FROM, to: null }] : [];
};

export const isMarked = (config) => {
  const periods = periodsOf(config);
  return periods.length > 0 && !periods[periods.length - 1].to;
};

export const getKeyEventConfigs = async (domainIds) => {
  if (!domainIds.length) return [];
  return AnalyticsKeyEvent.find({
    domainId: { $in: domainIds },
    $or: [{ isKeyEvent: true }, { 'activePeriods.0': { $exists: true } }],
  })
    .select('domainId eventName isKeyEvent countingMethod activePeriods')
    .lean();
};

const periodMatch = ({ from, to }) => ({
  $gte: new Date(from),
  ...(to ? { $lt: new Date(to) } : {}),
});

export const keyEventMatchOf = (keyEventConfigs) => ({
  $or: [
    { eventType: 'conversion' },
    ...keyEventConfigs.flatMap((config) =>
      periodsOf(config).map((period) => ({
        domainId: config.domainId,
        eventName: config.eventName,
        timestamp: periodMatch(period),
      }))
    ),
  ],
});

export const getKeyEventSessionRefs = async ({ domainIds, range, keyEventConfigs }) => {
  if (!domainIds.length) return [];
  return AnalyticsEvent.aggregate(
    [
      {
        $match: {
          domainId: { $in: domainIds },
          timestamp: { $gte: range.start, $lte: range.end },
          sessionId: { $nin: [null, ''] },
          ...keyEventMatchOf(keyEventConfigs),
        },
      },
      {
        $group: {
          _id: { domainId: '$domainId', sessionId: '$sessionId' },
          firstConversionAt: { $min: '$timestamp' },
        },
      },
      {
        $project: {
          _id: 0,
          domainId: '$_id.domainId',
          sessionId: '$_id.sessionId',
          firstConversionAt: 1,
        },
      },
    ],
    AGGREGATE_OPTIONS
  );
};

// ---------------------------------------------------------------------------
// Marking / unmarking
// ---------------------------------------------------------------------------
const firstEventAt = async (domainId, eventName) => {
  const first = await AnalyticsEvent.findOne({ domainId, eventName })
    .sort({ timestamp: 1 })
    .select('timestamp')
    .lean();
  return first?.timestamp || null;
};

const explicitPeriods = async (existing) => {
  if (!existing) return [];
  if (Array.isArray(existing.activePeriods) && existing.activePeriods.length) {
    return existing.activePeriods.map((period) => ({ from: period.from, to: period.to || null }));
  }
  if (!existing.isKeyEvent) return [];
  const from =
    (await firstEventAt(existing.domainId, existing.eventName)) ||
    existing.enabledAt ||
    existing.createdAt ||
    LEGACY_FROM;
  return [{ from, to: null }];
};

export const markConversion = async ({ domainId, eventName, countingMethod, userId = null }) => {
  const existing = await AnalyticsKeyEvent.findOne({ domainId, eventName }).lean();
  const periods = await explicitPeriods(existing);
  const now = new Date();
  const open = periods.length && !periods[periods.length - 1].to;
  if (!open) periods.push({ from: now, to: null });

  return AnalyticsKeyEvent.findOneAndUpdate(
    { domainId, eventName },
    {
      $set: {
        isKeyEvent: true,
        disabledAt: null,
        activePeriods: periods,
        updatedBy: userId,
        ...(open ? {} : { enabledAt: now }),
        ...(COUNTING_METHODS.includes(countingMethod) ? { countingMethod } : {}),
      },
      $setOnInsert: { domainId, eventName, createdBy: userId },
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  ).lean();
};

export const unmarkConversion = async ({ domainId, eventName, userId = null }) => {
  const existing = await AnalyticsKeyEvent.findOne({ domainId, eventName }).lean();
  if (!existing) return null;
  const now = new Date();
  const periods = (await explicitPeriods(existing)).map((period) =>
    period.to ? period : { ...period, to: now }
  );
  return AnalyticsKeyEvent.findOneAndUpdate(
    { domainId, eventName },
    { $set: { isKeyEvent: false, disabledAt: now, activePeriods: periods, updatedBy: userId } },
    { returnDocument: 'after' }
  ).lean();
};

export const setCountingMethod = async ({ domainId, eventName, countingMethod, userId = null }) =>
  AnalyticsKeyEvent.findOneAndUpdate(
    { domainId, eventName },
    { $set: { countingMethod, updatedBy: userId } },
    { returnDocument: 'after' }
  ).lean();
