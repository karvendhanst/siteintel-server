import mongoose from 'mongoose';
import { reserveUsage, settleUsage } from '../../modules/billing/services/access.service.js';
import { siteAuditConfig } from '../config/siteAudit.config.js';
import { deterministicId } from '../engine/lib/hash.js';
import { Audit } from '../models/siteAudit.models.js';

// A page and strategy identify the same report across RabbitMQ redeliveries.
export async function executeReport({ audit, page, strategy, signal, run, save }) {
  const ownerId = String(audit.ownerId);
  const operationId = audit.standaloneReport ? 'audit:' + audit._id : 'lighthouse:' + deterministicId(audit._id, page._id, strategy);
  const metered = audit.meterLighthouse === true;
  if (signal.aborted) return 'cancelled';
  if (audit.standaloneReport) {
    const claim = await Audit.updateOne({
      _id: audit._id, status: 'running', billingPending: true, reportClaimed: { $ne: true },
    }, { $set: { reportClaimed: true } });
    if (!claim.matchedCount) return 'duplicate';
  } else if (metered) {
    try {
      const reservation = await reserveUsage({
        ownerId, operationId, domainId: audit.projectId, meter: 'lighthouseRuns',
      });
      if (reservation.duplicate) return 'duplicate';
    } catch (error) {
      if (error.statusCode === 402 || error.statusCode === 404) return 'unavailable';
      throw error;
    }
  }

  const start = Date.now();
  let settled = false;
  try {
    if (signal.aborted) return 'cancelled';
    let result;
    try {
      result = await run();
      if (!result?.summary) throw new Error('No Lighthouse summary returned.');
    } catch (error) {
      result = { errorMessage: error.message || 'Lighthouse failed.' };
    }
    if (signal.aborted) return 'cancelled';
    const failed = Boolean(result.errorMessage || result.summary?.runtimeError);
    // GridFS writes happen before this callback. Publish the report document and
    // settle the reservation in one transaction so a retry cannot double-charge.
    const commit = metered ? async persist => {
      settled = await settleUsage(ownerId, operationId, failed ? 'released' : 'consumed', async session => {
        if (signal.aborted || !await Audit.exists({
          _id: audit._id, status: { $in: ['queued', 'running'] },
        }).session(session)) throw new Error('Audit is no longer running.');
        await persist(session);
      });
      if (!settled) throw new Error('Report reservation expired.');
    } : undefined;

    await save({
      auditId: audit._id, pageId: page._id, url: page.url, strategy, ...result,
      durationMs: Date.now() - start, commit,
    });
    return failed ? 'failed' : 'completed';
  } finally {
    if (metered && !settled) await settleUsage(ownerId, operationId, 'released');
  }
}

export async function recoverReportUsage() {
  const cutoff = new Date(Date.now() - siteAuditConfig.lighthouse.runTimeoutMs - 300000);
  const stale = await mongoose.connection.collection('billing_operations').find({
    state: 'reserved', meter: 'lighthouseRuns', operationId: /^lighthouse:/, createdAt: { $lt: cutoff },
  }, { projection: { ownerId: 1, operationId: 1 } }).limit(100).toArray();
  for (const op of stale) {
    if (op.operationId) await settleUsage(op.ownerId, op.operationId, 'released');
  }
}
