import { reserveUsage, settleUsage } from '../../modules/billing/services/access.service.js';
import { ApiError } from '../../common/errors/ApiError.js';
import { Audit } from '../models/siteAudit.models.js';
import { siteAuditConfig } from '../config/siteAudit.config.js';

const operationId = audit => 'audit:' + audit._id;
const terminal = ['completed', 'failed', 'cancelled'];

export async function createReservedAudit(audit) {
  const result = await reserveUsage({
    ownerId: String(audit.ownerId), domainId: audit.projectId, operationId: operationId(audit),
    meter:audit.standaloneReport?'lighthouseRuns':'auditRuns', pages:audit.config.maxPages,
    trial:audit.trial, productCode:audit.legacyCode,
  }, async (session, grant) => {
    if (!audit.legacyCode) {
      audit.config.lighthouse.maxPages = Math.min(audit.config.lighthouse.maxPages, grant.limits.lighthouseRuns);
      audit.reportDays = grant.limits.reportDays;
    }
    await Audit.create([{ ...audit, billingPending: true }], { session });
  });
  if (result.duplicate) throw ApiError.conflict('This audit has already been reserved.');
}

export async function settleAudit(audit) {
  if (!audit?.billingPending || !terminal.includes(audit.status)) return;
  // Standalone reports settle with the report write. Release any unused reservation
  // when the scan ends without a report (for example, a robots exclusion).
  const state = !audit.standaloneReport && audit.status === 'completed' && audit.pagesCrawled > 0 ? 'consumed' : 'released';
  await settleUsage(String(audit.ownerId), operationId(audit), state);
  // A crash here is safe. The immutable operation can only settle once.
  await Audit.updateOne({ _id: audit._id, billingPending: true }, {
    $unset: { billingPending: 1 },
    ...(audit.reportDays && { $set: { reportExpiresAt:new Date(+(audit.completedAt || new Date()) + audit.reportDays*86400000) } })
  });
}

export async function failQueuedAudit(id) {
  const failed = await Audit.findOneAndUpdate({ _id: id, status: 'queued' }, {
    $set: { status: 'failed', errorCode: 'QUEUE_FAILED', errorDetail: 'Could not queue this audit.',
      failedPhase: 'queued', completedAt: new Date() },
  }, { returnDocument: 'after' }).lean();
  await settleAudit(failed);
  return Boolean(failed);
}

export async function recoverAuditUsage() {
  const cutoff = new Date(Date.now() - siteAuditConfig.audit.maxDurationHours * 3600000);
  const rows = await Audit.find({ billingPending: true, $or: [
    { status: { $in: terminal } }, { updatedAt: { $lt: cutoff } },
  ] }).select('ownerId status updatedAt billingPending standaloneReport reportDays pagesCrawled completedAt').limit(100).lean();
  for (let audit of rows) {
    try {
      if (!terminal.includes(audit.status)) {
        audit = await Audit.findOneAndUpdate({
          _id: audit._id, billingPending: true, status: audit.status, updatedAt: audit.updatedAt,
        }, { $set: { status: audit.status === 'cancelling' ? 'cancelled' : 'failed',
          completedAt: new Date(), errorCode: 'AUDIT_TIMEOUT', errorDetail: 'Audit stopped responding.' } },
        { returnDocument: 'after' }).lean();
      }
      await settleAudit(audit);
    } catch (err) {
      console.error('[audit billing] Recovery failed', audit?._id, err.message);
    }
  }
}
