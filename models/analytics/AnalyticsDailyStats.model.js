import mongoose from 'mongoose';

const analyticsDailyStatsSchema = new mongoose.Schema(
  {
    expiresAt: Date,
    domainId: { type: String, required: true },
    date: { type: String, required: true },

    sessions: { type: Number, default: 0 },
    pageViews: { type: Number, default: 0 },
    newVisitors: { type: Number, default: 0 },
    bounces: { type: Number, default: 0 },
    totalTimeMs: { type: Number, default: 0 },
    totalClicks: { type: Number, default: 0 },

    byDevice: { type: Map, of: Number, default: {} },

    byBrowser: { type: Map, of: Number, default: {} },

    byOs: { type: Map, of: Number, default: {} },

    byCountry: { type: Map, of: Number, default: {} },

    byCity: { type: Map, of: Number, default: {} },

    byChannel: { type: Map, of: Number, default: {} },

    byPage: { type: Map, of: Number, default: {} },

    byHour: { type: [Number], default: Array(24).fill(0) },
  },
  {
    collection: 'analytics_daily_stats',
    versionKey: false,
  }
);

analyticsDailyStatsSchema.index({ domainId: 1, date: 1 }, { unique: true });

analyticsDailyStatsSchema.index({ domainId: 1, date: -1 });

const AnalyticsDailyStats =
  mongoose.models.analytics_DailyStat ||
  mongoose.model('analytics_DailyStat', analyticsDailyStatsSchema);

export default AnalyticsDailyStats;
