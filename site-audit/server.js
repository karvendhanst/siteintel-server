import 'dotenv/config';
import express from 'express';
import cors from 'cors';

import connectDB from './config/db.js';
import { siteAuditConfig } from './config/siteAudit.config.js';
import { siteAuditEventHub } from './messaging/siteAuditEventHub.js';
import { closeSiteAuditRabbit } from './messaging/siteAuditQueue.js';
import siteAuditRoutes from './routes/siteAudit.routes.js';
import { errorHandler } from './middleware/errorHandler.js';

const app = express();

app.use(cors({ origin: true, credentials: true }));
app.use(express.json());

app.get('/', (_req, res) => {
  res.json({ ok: true, service: 'site-audit-api' });
});

app.use('/api/site-audit', siteAuditRoutes);

app.use(errorHandler);

const PORT = process.env.PORT || 5000;

const startServer = async () => {
  try {
    await connectDB();

    if (siteAuditConfig.rabbitmq.url) {
      siteAuditEventHub.init().catch((err) => {
        console.error('[siteAuditEventHub] Startup error:', err.message);
      });
    }

    const server = app.listen(PORT, () => {
      console.log(`Site Audit API server running on port ${PORT}`);
    });

    const shutdown = async () => {
      server.close();
      await closeSiteAuditRabbit();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (error) {
    console.error('Server startup failed:', error.message);
    process.exit(1);
  }
};

startServer();
