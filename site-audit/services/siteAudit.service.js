import { createReservedAudit, failQueuedAudit, settleAudit } from './auditBilling.js';
import AnalyticsDomain from '../../models/analytics/AnalyticsDomain.model.js';
import mongoose from 'mongoose';
import { z } from 'zod';
import { siteAuditConfig } from '../config/siteAudit.config.js';
import { AppError } from '../engine/lib/errors.js';
import {
  Audit,
  LIGHTHOUSE_CATEGORIES,
  LIGHTHOUSE_MODES,
  LIGHTHOUSE_STRATEGIES,
} from '../models/siteAudit.models.js';
import { deleteAuditData } from '../engine/audit/repo.js';
import { normalizeAndValidateStartUrl } from '../engine/audit/urlPolicy.js';
import { isSiteAuditRabbitConfigured, publishAuditJob } from '../messaging/siteAuditQueue.js';

export const startAuditSchema = z.object({
  standaloneReport: z.boolean().optional(),
  projectId: z.string().trim().min(1).max(200),
  requestId: z.string().trim().min(1).max(200).optional(),
  maxPages: z.number().int().min(siteAuditConfig.audit.minPages).optional(),
  lighthouse: z
    .object({
      mode: z.enum(LIGHTHOUSE_MODES).optional(),
      strategies: z.array(z.enum(LIGHTHOUSE_STRATEGIES)).min(1).optional(),
      categories: z.array(z.enum(LIGHTHOUSE_CATEGORIES)).min(1).optional(),
      maxPages: z.number().int().min(1).nullable().optional(),
    })
    .optional(),
});

function lighthouseConfig(input = {}) {
  const mode = input.mode ?? siteAuditConfig.lighthouse.defaultMode;
  return {
    mode,
    strategies: [...new Set(input.strategies ?? siteAuditConfig.lighthouse.defaultStrategies)],
    categories: [...new Set(input.categories ?? LIGHTHOUSE_CATEGORIES)],
    maxPages: input.maxPages ?? (mode === 'sample' ? 10 : null),
  };
}

export async function startAudit(rawInput, ownerId) {
  if (!mongoose.isValidObjectId(ownerId)) throw new AppError('NOT_FOUND', 'Account not found.');
  const parsed = startAuditSchema.safeParse(rawInput);
  if (!parsed.success || 'url' in rawInput) {
    throw new AppError('VALIDATION_ERROR', 'Choose a registered domain and valid audit options.');
  }
  const input = parsed.data;
  const domain = await AnalyticsDomain.findOne({
    ownerId: String(ownerId),
    domainId: input.projectId,
    verificationStatus: 'verified',
    isActive: true,
  }).select('domain_url').lean();
  if (!domain) throw new AppError('NOT_FOUND', 'Choose an active, verified domain.');

  if (!isSiteAuditRabbitConfigured()) {
    throw new AppError(
      'INTERNAL_ERROR',
      'Site audit service is not configured (RABBITMQ_URL missing).'
    );
  }


  if (input.requestId) {
    const existing = await Audit.findOne({ ownerId, requestId: input.requestId }).lean();
    if (existing && existing.projectId !== input.projectId) {
      throw new AppError('CONFLICT', 'Request ID already used for another domain.');
    }
    if (existing) {
      return { auditId: String(existing._id), deduplicated: true };
    }
  }

  const maxPages = input.maxPages ?? siteAuditConfig.audit.defaultMaxPages;
  if (maxPages > siteAuditConfig.audit.maxPagesLimit) {
    throw new AppError(
      'AUDIT_PAGE_LIMIT_EXCEEDED',
      `Max pages cannot exceed ${siteAuditConfig.audit.maxPagesLimit}.`
    );
  }

  const startUrl = await normalizeAndValidateStartUrl(domain.domain_url);
  const auditId = new mongoose.Types.ObjectId();

  const meterLighthouse = process.env.BILLING_ENFORCE_LIGHTHOUSE === 'true';
  const lighthouse = lighthouseConfig(input.lighthouse);
  if (meterLighthouse && !input.lighthouse?.mode) lighthouse.mode = 'none';
  if (input.standaloneReport && (!meterLighthouse || maxPages !== 1 ||
      lighthouse.mode !== 'sample' || lighthouse.maxPages !== 1 || lighthouse.strategies.length !== 1)) {
    throw new AppError('VALIDATION_ERROR', 'Choose one page and one device for a single report.');
  }
  const document = {
    standaloneReport: !!input.standaloneReport,
    meterLighthouse,
    _id: auditId,
    ownerId,
    projectId: input.projectId,
    requestId: input.requestId ?? undefined,
    startUrl,
    status: 'queued',
    config: { maxPages, lighthouse },
  };

  const metered = process.env.BILLING_ENFORCE_AUDITS === 'true';
  try {
    if (metered || document.standaloneReport) await createReservedAudit(document);
    else await Audit.create(document);
  } catch (error) {
    // Racing submissions may lose either the request index or the last quota slot.
    if (input.requestId && (error.code === 11000 || error.statusCode === 402)) {
      const prior = await Audit.findOne({ ownerId, requestId: input.requestId }).lean();
      if (prior?.projectId === input.projectId) return { auditId: String(prior._id), deduplicated: true };
    }
    throw error;
  }

  try {
    await publishAuditJob({ type: 'audit.run', auditId: String(auditId) });
  } catch (error) {
    // A lost publisher confirmation can race a worker that already started.
    if (await failQueuedAudit(auditId)) throw new AppError('INTERNAL_ERROR', 'Could not queue the audit. Please retry.');
    const current = await getAuditOrThrow(auditId, ownerId);
    if (!['running', 'completed'].includes(current.status)) throw error;
  }

  return { auditId: String(auditId), deduplicated: false };
}

export async function getAuditOrThrow(auditId, ownerId = null) {
  if (!mongoose.isValidObjectId(auditId)) throw new AppError('NOT_FOUND', 'Audit not found.');
  if (!mongoose.isValidObjectId(ownerId)) throw new AppError('NOT_FOUND', 'Audit not found.');
  const filter = { _id: auditId, ownerId };
  const audit = await Audit.findOne(filter).lean();
  if (!audit) throw new AppError('NOT_FOUND', 'Audit not found.');
  return audit;
}

const ACTIVE = new Set(['queued', 'running']);

export async function cancelAudit(auditId, ownerId = null) {
  const audit = await getAuditOrThrow(auditId, ownerId);

  const flagged = await Audit.findOneAndUpdate(
    { _id: audit._id, status: { $in: [...ACTIVE] } },
    { $set: { status: 'cancelling' } },
    { returnDocument: 'after', projection: { _id: 1 } }
  ).lean();

  if (!flagged) {
    const current = await getAuditOrThrow(auditId, ownerId);
    if (current.status === 'cancelling' || current.status === 'cancelled') {
      return { auditId: String(current._id), status: current.status, alreadyRequested: true };
    }
    throw new AppError('CONFLICT', `Audit is already ${current.status}.`);
  }

  try {
    await publishAuditJob({ type: 'audit.cancel', auditId: String(audit._id) });
  } catch (err) {
    console.warn(`[site-audit] cancel message publish failed for ${audit._id}:`, err.message);
  }
  return { auditId: String(audit._id), status: 'cancelling' };
}

export async function deleteAudit(auditId, ownerId = null) {
  const audit = await getAuditOrThrow(auditId, ownerId);
  if (ACTIVE.has(audit.status) || audit.status === 'cancelling') {
    if (audit.billingPending) throw new AppError('CONFLICT', 'Cancel this audit and wait for it to stop before deleting it.');
    await publishAuditJob({ type: 'audit.cancel', auditId: String(audit._id) }).catch(() => {});
  }
  await settleAudit(audit);
  await deleteAuditData(audit._id);
  await Audit.deleteOne({ _id: audit._id });
  return { auditId: String(audit._id), deleted: true };
}
