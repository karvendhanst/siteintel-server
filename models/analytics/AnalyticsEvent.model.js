import mongoose from 'mongoose';

const analyticsEventSchema = new mongoose.Schema(
  {
    eventId: { type: String, required: true },
    eventName: { type: String, trim: true, lowercase: true },
    eventKey: { type: String },
    pageViewId: { type: String },
    expiresAt: Date,
    domainId: { type: String, required: true },
    visitorId: { type: String, default: null },
    sessionId: { type: String, default: null },
    eventType: {
      type: String,
      required: true,
      enum: [
        'first_visit',
        'session_start',
        'page_view',
        'scroll',
        'click',
        'user_engagement',
        'custom',
        'conversion',
        'derived',
      ],
    },
    timestamp: { type: Date, default: Date.now },
    pageLocation: { type: String, default: null },
    pageReferrer: { type: String, default: null },
    scrollDepth: { type: Number, default: null },
    clickData: {
      target: { type: String, default: null },
      elementId: { type: String, default: null },
      elementText: { type: String, default: null },
      elementType: { type: String, default: null },
      href: { type: String, default: null },
      pagePath: { type: String, default: null },
      x: { type: Number, default: null },
      y: { type: Number, default: null },
    },
    userEngagement: {
      interacted: { type: Boolean, default: false },
      totalSessionTime: { type: Number, default: 0 },
      visitedPages: { type: [String], default: [] },
    },
    deviceInfo: {
      deviceType: { type: String, default: null },
      browser: { type: String, default: null },
      screenWidth: { type: Number, default: null },
      screenHeight: { type: Number, default: null },
      system: { type: String, default: null },
      language: { type: String, default: null },
    },
    channel: { type: String, default: null },
    pagePath: { type: String, default: null },
    pageTitle: { type: String, default: null },
    params: { type: mongoose.Schema.Types.Mixed, default: undefined },
    derivedFrom: {
      type: new mongoose.Schema(
        {
          definitionId: { type: String, required: true },
          sourceEventId: { type: String, default: null },
          sourceEventName: { type: String, default: null },
        },
        { _id: false }
      ),
      default: undefined,
    },
  },
  {
    collection: 'analytics_events',
  }
);

analyticsEventSchema.index({ domainId: 1, timestamp: 1 });
analyticsEventSchema.index({ domainId: 1, timestamp: 1, eventType: 1 });
analyticsEventSchema.index({ domainId: 1, visitorId: 1, timestamp: 1 });
analyticsEventSchema.index({ domainId: 1, sessionId: 1, timestamp: 1 });
analyticsEventSchema.index({ domainId: 1, eventType: 1, timestamp: 1 });
analyticsEventSchema.index({ domainId: 1, 'clickData.elementId': 1, timestamp: 1 });
analyticsEventSchema.index({ eventId: 1 });
analyticsEventSchema.index({ domainId: 1, eventName: 1, timestamp: 1 });
analyticsEventSchema.index(
  { domainId: 1, 'derivedFrom.definitionId': 1, timestamp: 1 },
  { partialFilterExpression: { eventType: 'derived' } }
);
analyticsEventSchema.index({ domainId: 1, eventId: 1 }, { unique: true });

analyticsEventSchema.index(
  { domainId: 1, eventKey: 1 },
  { unique: true, partialFilterExpression: { eventKey: { $type: 'string' } } }
);

const AnalyticsEvent =
  mongoose.models.analytics_Event || mongoose.model('analytics_Event', analyticsEventSchema);

export default AnalyticsEvent;
