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
  url: z.string().trim().min(1).max(2048),
  projectId: z.string().trim().min(1).max(200).optional(),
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

export async function startAudit(rawInput, workspaceId = null) {
  if (!isSiteAuditRabbitConfigured()) {
    throw new AppError(
      'INTERNAL_ERROR',
      'Site audit service is not configured (RABBITMQ_URL missing).'
    );
  }

  const input = startAuditSchema.parse(rawInput);

  if (input.requestId) {
    const existing = await Audit.findOne({ requestId: input.requestId }).lean();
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

  const startUrl = await normalizeAndValidateStartUrl(input.url);
  const auditId = new mongoose.Types.ObjectId();

  await Audit.create({
    _id: auditId,
    workspaceId: workspaceId ? new mongoose.Types.ObjectId(String(workspaceId)) : null,
    projectId: input.projectId ?? null,
    requestId: input.requestId ?? undefined,
    startUrl,
    status: 'queued',
    config: { maxPages, lighthouse: lighthouseConfig(input.lighthouse) },
  });

  await publishAuditJob({ type: 'audit.run', auditId: String(auditId) });

  return { auditId: String(auditId), deduplicated: false };
}

export async function getAuditOrThrow(auditId, workspaceId = null) {
  if (!mongoose.isValidObjectId(auditId)) throw new AppError('NOT_FOUND', 'Audit not found.');
  const filter = { _id: auditId };
  if (workspaceId) {
    filter.workspaceId = new mongoose.Types.ObjectId(String(workspaceId));
  }
  const audit = await Audit.findOne(filter).lean();
  if (!audit) throw new AppError('NOT_FOUND', 'Audit not found.');
  return audit;
}

const ACTIVE = new Set(['queued', 'running']);

export async function cancelAudit(auditId, workspaceId = null) {
  const audit = await getAuditOrThrow(auditId, workspaceId);

  const flagged = await Audit.findOneAndUpdate(
    { _id: audit._id, status: { $in: [...ACTIVE] } },
    { $set: { status: 'cancelling' } },
    { returnDocument: 'after', projection: { _id: 1 } }
  ).lean();

  if (!flagged) {
    const current = await getAuditOrThrow(auditId, workspaceId);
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

export async function deleteAudit(auditId, workspaceId = null) {
  const audit = await getAuditOrThrow(auditId, workspaceId);
  if (ACTIVE.has(audit.status) || audit.status === 'cancelling') {
    await publishAuditJob({ type: 'audit.cancel', auditId: String(audit._id) }).catch(() => {});
  }
  await deleteAuditData(audit._id);
  await Audit.deleteOne({ _id: audit._id });
  return { auditId: String(audit._id), deleted: true };
}
