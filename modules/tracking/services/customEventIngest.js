import crypto from 'node:crypto';
import { redisClient } from '../../../config/redis.js';
import AnalyticsCustomEvent from '../../../models/analytics/AnalyticsCustomEvent.model.js';
import AnalyticsEvent from '../../../models/analytics/AnalyticsEvent.model.js';
import { createCustomEventCache } from '../../analytics-core/customEventCache.js';
import { deriveEvents } from '../../analytics-core/customEvents.js';

const definitionCache = createCustomEventCache({
  Model: AnalyticsCustomEvent,
  redis: redisClient,
  logPrefix: '[analytics-server]',
});

export const writeDerivedEvents = async (sourceEvent) => {
  try {
    const definitions = await definitionCache.get(sourceEvent.domainId);
    if (!definitions.length) return 0;
    const derived = deriveEvents(sourceEvent, definitions, () => crypto.randomUUID());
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
      console.error('[analytics-server] Failed to write custom events:', error.message);
    }
    return 0;
  }
};
