import AnalyticsEvent from '../../../models/analytics/AnalyticsEvent.model.js';
import AnalyticsSession from '../../../models/analytics/AnalyticsSession.model.js';

export class TrackingRepository {
  static async findSession(domainId, sessionId) {
    return AnalyticsSession.findOne({ domainId, sessionId });
  }

  static async upsertEvent(data) {
    const result = await AnalyticsEvent.findOneAndUpdate(
      { domainId: data.domainId, eventId: data.eventId },
      { $setOnInsert: data },
      {
        upsert: true,
        returnDocument: 'after',
        setDefaultsOnInsert: true,
        includeResultMetadata: true,
        lean: true,
      }
    );
    return { event: result.value, inserted: Boolean(result.lastErrorObject?.upserted) };
  }
}
