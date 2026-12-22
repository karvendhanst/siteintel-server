import mongoose from 'mongoose';

const analyticsVisitorSchema = new mongoose.Schema(
  {
    expiresAt: Date,
    domainId: { type: String, required: true },
    visitorId: { type: String, required: true },
    firstSeenAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
  },
  {
    collection: 'analytics_visitors',
  }
);

analyticsVisitorSchema.index({ domainId: 1, visitorId: 1 }, { unique: true });

analyticsVisitorSchema.index({ domainId: 1, firstSeenAt: 1 });

analyticsVisitorSchema.index({ domainId: 1, lastSeenAt: 1 });

const AnalyticsVisitor =
  mongoose.models.analytics_Visitor || mongoose.model('analytics_Visitor', analyticsVisitorSchema);

export default AnalyticsVisitor;
