import mongoose from 'mongoose';

const analyticsSessionSchema = new mongoose.Schema(
  {
    expiresAt: Date,
    domainId: { type: String, required: true },
    sessionId: { type: String, required: true },
    visitorId: { type: String, default: null },

    startTime: { type: Date, default: Date.now },
    lastActivity: { type: Date, default: Date.now },
    endTime: { type: Date, default: null },
    sessionEnded: { type: Boolean, default: false },

    pageCount: { type: Number, default: 0 },
    totalTimeMs: { type: Number, default: 0 },
    maxScroll: { type: Number, default: 0 },
    totalClicks: { type: Number, default: 0 },
    interacted: { type: Boolean, default: false },

    ipAddress: { type: String, default: null },
    userAgent: { type: String, default: '' },
    device: { type: String, default: 'Desktop' },
    browser: { type: String, default: null },
    os: { type: String, default: null },
    osVersion: { type: String, default: null },
    language: { type: String, default: null },
    screenWidth: { type: Number, default: 0 },
    screenHeight: { type: Number, default: 0 },

    country: { type: String, default: 'Unknown' },
    countryCode: { type: String, default: null },
    region: { type: String, default: 'Unknown' },
    city: { type: String, default: 'Unknown' },
    lat: { type: Number, default: 0 },
    lng: { type: Number, default: 0 },
    ipLocationProvider: { type: String, default: null },
    ipLocationSource: { type: String, default: null },
    isp: { type: String, default: null },
    ipType: { type: String, default: null },
    isVpn: { type: Boolean, default: false },
    isTor: { type: Boolean, default: false },
    isProxy: { type: Boolean, default: false },
    isDatacenter: { type: Boolean, default: false },

    channel: { type: String, default: 'Direct' },
    referrer: { type: String, default: null },
    campaignData: {
      campaignID: { type: String, default: null },
      campaign_source: { type: String, default: null },
      campaign_medium: { type: String, default: null },
      campaign_name: { type: String, default: null },
      campaign_term: { type: String, default: null },
      campaign_content: { type: String, default: null },
      link: { type: String, default: null },
    },

    chatNowSessionId: { type: String, default: null },
  },
  { collection: 'analytics_sessions' }
);

analyticsSessionSchema.index({ domainId: 1, sessionId: 1 }, { unique: true });
analyticsSessionSchema.index({ domainId: 1, visitorId: 1 });
analyticsSessionSchema.index({ domainId: 1, startTime: 1 });
analyticsSessionSchema.index({ domainId: 1, startTime: 1, channel: 1 });
analyticsSessionSchema.index({ domainId: 1, startTime: 1, device: 1 });
analyticsSessionSchema.index({ domainId: 1, startTime: 1, country: 1 });
analyticsSessionSchema.index({ domainId: 1, sessionEnded: 1, lastActivity: 1 });

const AnalyticsSession =
  mongoose.models.analytics_Session || mongoose.model('analytics_Session', analyticsSessionSchema);

export default AnalyticsSession;
