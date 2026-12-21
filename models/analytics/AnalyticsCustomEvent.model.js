import mongoose from 'mongoose';

const conditionSchema = new mongoose.Schema(
  {
    param: { type: String, required: true },
    type: { type: String, enum: ['string', 'number', 'boolean'], required: true },
    operator: { type: String, required: true },
    value: { type: mongoose.Schema.Types.Mixed, default: null },
    ignoreCase: { type: Boolean, default: true },
  },
  { _id: false }
);

const analyticsCustomEventSchema = new mongoose.Schema(
  {
    domainId: { type: String, required: true },
    workspaceId: { type: String, required: true },
    name: { type: String, required: true, trim: true, lowercase: true },
    conditions: { type: [conditionSchema], default: [] },
    copyParams: { type: Boolean, default: true },
    status: { type: String, enum: ['active', 'paused'], default: 'active' },
    version: { type: Number, default: 1 },
    createdBy: { type: String, default: null },
    updatedBy: { type: String, default: null },
  },
  { collection: 'analytics_custom_events', timestamps: true }
);

analyticsCustomEventSchema.index({ domainId: 1, name: 1 }, { unique: true });
analyticsCustomEventSchema.index({ domainId: 1, status: 1 });

const AnalyticsCustomEvent =
  mongoose.models.analytics_CustomEvent ||
  mongoose.model('analytics_CustomEvent', analyticsCustomEventSchema);

export default AnalyticsCustomEvent;
