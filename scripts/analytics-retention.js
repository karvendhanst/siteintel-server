import 'dotenv/config';
import mongoose from 'mongoose';
import Event from '../models/analytics/AnalyticsEvent.model.js';
import PageView from '../models/analytics/AnalyticsPageView.model.js';
import Session from '../models/analytics/AnalyticsSession.model.js';
import Visitor from '../models/analytics/AnalyticsVisitor.model.js';
import DailyStats from '../models/analytics/AnalyticsDailyStats.model.js';

const models = [Event, PageView, Session, Visitor, DailyStats];
const args = process.argv.slice(2);
if (!args.length) {
  console.log('Offline preview only. TTL on expiresAt would apply to:', models.map(m => m.collection.name));
} else if (args.length === 1 && args[0] === '--apply') {
  const uri = process.env.MONGO_URL || process.env.MONGODB_URL || process.env.MONGODB_URI;
  if (!uri) throw Error('Missing MongoDB configuration');
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  try {
    for (const model of models) {
      await model.collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    }
  } finally {
    await mongoose.disconnect();
  }
} else throw Error('Expected no arguments or --apply');
