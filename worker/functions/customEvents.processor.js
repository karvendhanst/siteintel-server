import crypto from 'node:crypto';
import AnalyticsEvent from '../../models/analytics/AnalyticsEvent.model.js';
import AnalyticsCustomEvent from '../../models/analytics/AnalyticsCustomEvent.model.js';
import { redisClient } from '../../config/redis.js';
import { createCustomEventCache } from '../../modules/analytics-core/customEventCache.js';
import { deriveEvents } from '../../modules/analytics-core/customEvents.js';

const definitionCache = createCustomEventCache({
  Model: AnalyticsCustomEvent,
  redis: redisClient,
  logPrefix: '[analytics-worker]',
});

export const writeDerivedEvents = async (domainId, sourceEvents) => {
  if (!sourceEvents.length) return 0;
  try {
    const definitions = await definitionCache.get(domainId);
    if (!definitions.length) return 0;
    const derived = sourceEvents.flatMap((source) =>
      deriveEvents(source, definitions, () => crypto.randomUUID())
    );
    if (!derived.length) return 0;
    await AnalyticsEvent.bulkWrite(
      derived.map((event) => ({
        updateOne: {
          filter: { domainId: event.domainId, eventKey: event.eventKey },
          update: { $setOnInsert: event },
          upsert: true,
        },
      })),
      { ordered: false }
    );
    return derived.length;
  } catch (error) {
    if (error.code !== 11000) {
      console.error(`[analytics-worker] Failed to write custom events: ${error.message}`);
    }
    return 0;
  }
};
