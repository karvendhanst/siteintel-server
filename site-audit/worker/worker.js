import { recoverReportUsage } from '../services/lighthouseBilling.js';
import { recoverAuditUsage } from '../services/auditBilling.js';
import 'dotenv/config';
import mongoose from 'mongoose';
import amqp from 'amqplib';
import { connectAmqpCluster } from '../config/amqpCluster.js';
import connectDB from '../config/db.js';
import { config } from '../config/siteAudit.config.js';
import { Audit } from '../models/siteAudit.models.js';
import { runAudit, markCancelled } from './pipeline/runAudit.js';
import {
  processCrawlBatch,
  processLighthouseJob,
  processFinalizeJob,
} from './pipeline/runBatch.js';

const JOBS_QUEUE = config.rabbitmq.jobsQueue;
const DLX = `${JOBS_QUEUE}.dlx`;

const activeAudits = new Map();

const CANCEL_POLL_MS = 2_000;

function watchForCancel(auditId, ctrl) {
  const timer = setInterval(async () => {
    try {
      const audit = await Audit.findById(auditId, { status: 1 }).lean();
      if (!audit || audit.status === 'cancelling' || audit.status === 'cancelled' || audit.status === 'failed') {
        ctrl.abort();
        clearInterval(timer);
      }
    } catch {
      // transient DB error — try again on the next tick
    }
  }, CANCEL_POLL_MS);
  return () => clearInterval(timer);
}

async function startWorker() {
  await connectDB();
  const recover = () => Promise.all([recoverAuditUsage(), recoverReportUsage()]).catch(err => console.error('[audit billing]', err.message));
  await recover();
  setInterval(recover, 60000).unref();

  const url = process.env.RABBITMQ_URL;
  if (!url) throw new Error('RABBITMQ_URL is not set');

  const connection = await connectAmqpCluster(url);
  connection.on('error', (err) => {
    console.error('[site-audit-worker] AMQP connection error:', err.message);
  });
  const channel = await connection.createChannel();

  await channel.assertExchange(DLX, 'fanout', { durable: true });
  await channel.assertQueue(`${JOBS_QUEUE}.dead`, { durable: true });
  await channel.bindQueue(`${JOBS_QUEUE}.dead`, DLX, '');
  await channel.assertQueue(JOBS_QUEUE, {
    durable: true,
    arguments: { 'x-dead-letter-exchange': DLX },
  });

  await channel.assertExchange(config.rabbitmq.eventsExchange, 'topic', { durable: true });

  await channel.prefetch(1);

  const consumer = await channel.consume(JOBS_QUEUE, async (msg) => {
    if (!msg) return;

    let job;
    try {
      job = JSON.parse(msg.content.toString('utf8'));
    } catch {
      console.warn('[site-audit-worker] Invalid message JSON — discarding');
      channel.nack(msg, false, false); // → dead-letter
      return;
    }

    const { type, auditId } = job;

    // ── audit.cancel ──────────────────────────────────────────────────────────
    if (type === 'audit.cancel') {
      let aborted = 0;
      for (const [key, ctrl] of activeAudits) {
        if (key === auditId || key.startsWith(`${auditId}:`)) {
          ctrl.abort();
          aborted++;
        }
      }
      if (aborted > 0) {
        console.log(`[site-audit-worker] Cancel signal sent for ${auditId}`);
      } else {
        // Nothing running here: close it out now; pending jobs will see 'cancelled' and skip.
        await markCancelled(auditId).catch(() => {});
      }
      channel.ack(msg);
      return;
    }

    // ── audit.crawl.batch ─────────────────────────────────────────────────────
    if (type === 'audit.crawl.batch') {
      const ctrl = new AbortController();
      activeAudits.set(`${auditId}:${job.batchId || 'batch'}`, ctrl);
      const stopWatch = watchForCancel(auditId, ctrl);
      try {
        await processCrawlBatch({
          auditId,
          batchId: job.batchId,
          workerId: `worker-${process.pid}-${Math.random().toString(36).slice(2, 7)}`,
          signal: ctrl.signal,
          channel,
        });
        channel.ack(msg);
      } catch (err) {
        console.error(`[site-audit-worker] Batch for ${auditId} failed:`, err.message);
        channel.nack(msg, false, false);
      } finally {
        stopWatch();
        activeAudits.delete(`${auditId}:${job.batchId || 'batch'}`);
      }
      return;
    }

    // ── audit.lighthouse ──────────────────────────────────────────────────────
    if (type === 'audit.lighthouse') {
      const ctrl = new AbortController();
      activeAudits.set(`${auditId}:lh`, ctrl);
      const stopWatch = watchForCancel(auditId, ctrl);
      try {
        await processLighthouseJob({ auditId, signal: ctrl.signal, channel });
        channel.ack(msg);
      } catch (err) {
        console.error(`[site-audit-worker] Lighthouse for ${auditId} failed:`, err.message);
        channel.nack(msg, false, false);
      } finally {
        stopWatch();
        activeAudits.delete(`${auditId}:lh`);
      }
      return;
    }

    // ── audit.finalize ────────────────────────────────────────────────────────
    if (type === 'audit.finalize') {
      try {
        await processFinalizeJob({ auditId });
        channel.ack(msg);
      } catch (err) {
        console.error(`[site-audit-worker] Finalize for ${auditId} failed:`, err.message);
        channel.nack(msg, false, false);
      }
      return;
    }

    // ── audit.run ─────────────────────────────────────────────────────────────
    if (type !== 'audit.run') {
      console.warn(`[site-audit-worker] Unknown job type: ${type} — discarding`);
      channel.nack(msg, false, false);
      return;
    }

    const ctrl = new AbortController();
    activeAudits.set(auditId, ctrl);
    const stopWatch = watchForCancel(auditId, ctrl);
    try {
      console.log(`[site-audit-worker] Starting audit ${auditId}`);
      await runAudit(auditId, ctrl.signal, channel, config);
      channel.ack(msg);
    } catch (err) {
      console.error(`[site-audit-worker] Audit ${auditId} failed:`, err.message);
      // Permanent failure — don't requeue, push to dead-letter
      channel.nack(msg, false, false);
    } finally {
      stopWatch();
      activeAudits.delete(auditId);
    }
  });

  console.log(`[site-audit-worker] Consuming from "${JOBS_QUEUE}"`);

  let shuttingDown = false;
  let shutdownPromise = null;
  const shutdown = async (signal) => {
    if (shutdownPromise) return shutdownPromise;
    shuttingDown = true;
    shutdownPromise = (async () => {
      console.log(`[site-audit-worker] ${signal} received; stopping gracefully`);
      await channel.cancel(consumer.consumerTag).catch(() => {});
      for (const controller of activeAudits.values()) controller.abort();
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      await channel.close().catch(() => {});
      await connection.close().catch(() => {});
    })();
    return shutdownPromise;
  };

  process.once('SIGINT', () => {
    shutdown('SIGINT').finally(() => process.exit(0));
  });
  process.once('SIGTERM', () => {
    shutdown('SIGTERM').finally(() => process.exit(0));
  });

  connection.on('close', () => {
    if (!shuttingDown) {
      console.error('[site-audit-worker] AMQP connection closed unexpectedly');
      process.exit(1);
    }
  });
}

startWorker().catch((err) => {
  console.error('[site-audit-worker] Fatal error:', err);
  process.exit(1);
});
