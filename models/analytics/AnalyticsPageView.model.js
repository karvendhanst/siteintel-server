import mongoose from 'mongoose';

const analyticsPageViewSchema = new mongoose.Schema(
  {
    expiresAt: Date,
    domainId: { type: String, required: true },
    pageViewId: { type: String },
    sessionId: { type: String, required: true },
    visitorId: { type: String, default: null },

    pageUrl: { type: String, required: true },
    pageTitle: { type: String, default: 'Unknown' },

    entryTime: { type: Date, required: true },
    exitTime: { type: Date, default: null },
    isExit: { type: Boolean, default: false },

    timeOnPage: { type: Number, default: 0 },
    maxScroll: { type: Number, default: 0 },
    clicks: { type: Number, default: 0 },
    interacted: { type: Boolean, default: false },

    referrer: { type: String, default: null },
    ipAddress: { type: String, default: null },
  },
  { collection: 'analytics_pagevisits' }
);

analyticsPageViewSchema.index({ domainId: 1, pageViewId: 1 }, { unique: true, sparse: true });
analyticsPageViewSchema.index({ domainId: 1, entryTime: 1 });
analyticsPageViewSchema.index({ domainId: 1, sessionId: 1 });
analyticsPageViewSchema.index({ domainId: 1, visitorId: 1 });
analyticsPageViewSchema.index({ domainId: 1, pageUrl: 1, entryTime: 1 });
analyticsPageViewSchema.index({ domainId: 1, entryTime: 1, pageUrl: 1 });
analyticsPageViewSchema.index(
  { domainId: 1, sessionId: 1, pageUrl: 1, entryTime: 1 },
  { unique: true }
);

const AnalyticsPageView =
  mongoose.models.analytics_PageVisit ||
  mongoose.model('analytics_PageVisit', analyticsPageViewSchema);

export default AnalyticsPageView;
