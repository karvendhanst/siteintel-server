import { cityDatabase } from './utils/cityDatabase.js';
import 'dotenv/config';
import mongoose from 'mongoose';
import { connectDB } from '../config/db.js';
import { KillRabbit } from '../config/rabbitMQConsumer.js';
import { redisClient } from '../config/redis.js';
import {
  startAnalyticsConsumer,
  startSessionCleanupCron,
  stopSessionCleanupCron,
} from './service/analyticsConsumer.service.js';

connectDB();
cityDatabase().then(()=>startAnalyticsConsumer());
startSessionCleanupCron();

const gracefulShutdown = async (signal) => {
  console.log(`\n${signal} received. Shutting down analytics-worker gracefully...`);
  try {
    stopSessionCleanupCron();
    await KillRabbit();
    await mongoose.connection.close();
    if (redisClient.status === 'ready') await redisClient.quit();
    console.log('[analytics-worker] Shutdown complete.');
    process.exit(0);
  } catch (err) {
    console.error('[analytics-worker] Error during shutdown:', err.message);
    process.exit(1);
  }
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

process.on('unhandledRejection', (reason) => {
  console.error('[analytics-worker] Unhandled Rejection:', reason);
});

process.on('uncaughtException', (error) => {
  console.error('[analytics-worker] Uncaught Exception:', error);
  process.exit(1);
});
