import 'dotenv/config';
import { assertPaymentMode } from './modules/billing/services/razorpay.js';
import { ensureIndexes, startMaintenance } from './modules/billing/services/maintenance.js';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { createServer } from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import mongoose from 'mongoose';

import { connectDB } from './config/db.js';
import { errorHandler } from './common/errors/errorHandler.js';
import paymentRoutes, { webhook } from './modules/billing/routes/payment.routes.js';
import publicPricingRoutes from './modules/billing/routes/publicPricing.routes.js';
import authRoutes from './modules/auth/routes/auth.routes.js';
import seoRoutes from './modules/seo/routes.js';
import domainRoutes from './modules/domains/routes/domain.routes.js';
import trackingRoutes from './modules/tracking/routes/tracking.routes.js';
import webAnalyticsRoutes from './modules/web-analytics/routes/webAnalytics.routes.js';
import siteAuditRoutes from './site-audit/routes/siteAudit.routes.js';
import { siteAuditConfig } from './site-audit/config/siteAudit.config.js';
import { siteAuditEventHub } from './site-audit/messaging/siteAuditEventHub.js';
import { closeSiteAuditRabbit } from './site-audit/messaging/siteAuditQueue.js';
import { authenticateSocket } from './modules/analytics-core/socketAuth.js';
import { registerWebLiveSocket } from './modules/web-analytics/socket/webLive.socket.js';
import { redisClient, subscribeToAnalyticsUpdates } from './config/redis.js';
import { getPublisherHealth, initializeAnalyticsPublisher, killPublisher } from './config/analyticsQueue.js';


if (process.env.RAZORPAY_CHECKOUT_ENABLED === 'true') assertPaymentMode();
const app = express();
app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : false);
const httpServer = createServer(app);

// ─── Middleware ───────────────────────────────────────────────────────────────

app.post('/v1/billing/webhook', express.raw({ type: 'application/json', limit: '128kb', inflate: false }), webhook);
app.use(express.json({ limit: '64kb' }));
app.use(cookieParser());

// ─── CORS ─────────────────────────────────────────────────────────────────────

const allowedOrigins = (process.env.FRONTEND_ORIGINS || 'http://localhost:5173,http://localhost:3000')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const openCors = cors({ origin: '*' });
app.use('/v1/analytics/custom-tracker.js', openCors);
app.use('/v1/analytics/ingest', openCors);
app.use('/v1/analytics/event', openCors);
app.use('/v1/analytics/presence', openCors);
app.use('/v1/analytics/setup', openCors);

app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
  })
);

// ─── Database & Message Brokers ───────────────────────────────────────────────

await connectDB();
if (mongoose.connection.readyState !== 1) throw Error('MongoDB unavailable.');
const topology = await mongoose.connection.db.admin().command({hello:1});
if (!topology.setName && topology.msg !== 'isdbgrid') {
  throw Error('SiteIntel billing requires MongoDB replica-set or sharded transactions.');
}
await ensureIndexes();
startMaintenance();

// The subscriber uses a separate connection. Warm the request client before
// the first tracker request so readiness reflects the actual Redis connection.
redisClient.ping().catch(error => {
  console.error('[siteintel] Redis startup check failed:', error.message);
});

initializeAnalyticsPublisher().catch((error) => {
  console.error('[siteintel] Analytics RabbitMQ publisher init failed:', error.message);
});

if (siteAuditConfig.rabbitmq.url) {
  siteAuditEventHub.init().catch((err) => {
    console.error('[siteintel] Site Audit event hub startup error:', err.message);
  });
}

// ─── Unified Routes ───────────────────────────────────────────────────────────

app.use('/v1/public/products', publicPricingRoutes);
app.use('/v1/billing', paymentRoutes);
app.use('/v1/auth', authRoutes);
app.use('/v1/seo', seoRoutes);
app.use('/v1/analytics/domains', domainRoutes);
app.use('/v1/analytics/web', webAnalyticsRoutes);
app.use('/v1/analytics', trackingRoutes);
app.use('/api/site-audit', siteAuditRoutes);

// ─── Health Checks ────────────────────────────────────────────────────────────

app.get('/v1/health/live', (_req, res) => {
  res.status(200).json({ ok: true, service: 'siteintel-backend' });
});

app.get('/v1/health/ready', async (_req, res) => {
  const mongoReady = mongoose.connection.readyState === 1;
  let redisReady = redisClient.status === 'ready';
  try {
    if (redisReady) await redisClient.ping();
  } catch {
    redisReady = false;
  }
  const rabbitReady = getPublisherHealth().connected;
  const ready = mongoReady && redisReady && rabbitReady;
  res.status(ready ? 200 : 503).json({
    ok: ready,
    service: 'siteintel-backend',
    dependencies: { mongo: mongoReady, redis: redisReady, rabbitmq: rabbitReady },
  });
});

app.get('/v1/health', (_req, res) => {
  res.redirect(308, '/v1/health/live');
});

// ─── Global Error Handler ─────────────────────────────────────────────────────

app.use(errorHandler);

// ─── Socket.IO ────────────────────────────────────────────────────────────────

const io = new SocketIOServer(httpServer, {
  path: '/socket.io',
  cors: { origin: allowedOrigins, credentials: true },
  connectionStateRecovery: { maxDisconnectionDuration: 120000 },
});
const analyticsNamespace = io.of('/analytics');
analyticsNamespace.use(authenticateSocket);
analyticsNamespace.on('connection',socket=>socket.join('account:'+socket.user.userId));
app.locals.disconnectAccount = id => analyticsNamespace.in('account:'+id).disconnectSockets(true);

const webLiveSocket = registerWebLiveSocket(analyticsNamespace);

subscribeToAnalyticsUpdates((update) => webLiveSocket.handleUpdate(update)).catch((error) => {
  console.error('[siteintel] Analytics update subscription failed:', error.message);
});

// ─── Start & Graceful Shutdown ────────────────────────────────────────────────

const port = Number(process.env.PORT || 5000);
httpServer.listen(port, () => {
  console.log(`[siteintel-backend] Unified API running on port ${port}`);
});

const shutdown = async () => {
  console.log('[siteintel-backend] Shutting down gracefully...');
  httpServer.close();
  await killPublisher();
  await closeSiteAuditRabbit().catch(() => {});
  if (redisClient.status === 'ready') await redisClient.quit().catch(() => {});
  await mongoose.connection.close().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
