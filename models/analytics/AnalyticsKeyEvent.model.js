import mongoose from 'mongoose';

const activePeriodSchema = new mongoose.Schema(
  {
    from: { type: Date, required: true },
    to: { type: Date, default: null },
  },
  { _id: false }
);

const analyticsKeyEventSchema = new mongoose.Schema(
  {
    domainId: { type: String, required: true },
    eventName: { type: String, required: true, trim: true, lowercase: true },
    enabledAt: { type: Date, default: Date.now },
    disabledAt: { type: Date, default: null },
    isKeyEvent: { type: Boolean, default: true },
    countingMethod: { type: String, enum: ['event', 'session'], default: 'event' },
    activePeriods: { type: [activePeriodSchema], default: undefined },
    createdBy: { type: String, default: null },
    updatedBy: { type: String, default: null },
  },
  { collection: 'analytics_key_events', timestamps: true }
);

analyticsKeyEventSchema.index({ domainId: 1, eventName: 1 }, { unique: true });

const AnalyticsKeyEvent =
  mongoose.models.analytics_KeyEvent ||
  mongoose.model('analytics_KeyEvent', analyticsKeyEventSchema);

export default AnalyticsKeyEvent;
