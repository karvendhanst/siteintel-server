import { requireDownload } from '../../modules/billing/services/access.service.js';
import zlib from 'node:zlib';
import createError from 'http-errors';
import { siteAuditConfig } from '../config/siteAudit.config.js';
import { Audit, lighthouseReportBucket } from '../models/siteAudit.models.js';
import { ISSUE_TYPES } from '../engine/audit/issueTypes.js';
import * as service from '../services/siteAudit.service.js';
import * as queries from '../repositories/siteAudit.queries.js';
import { siteAuditEventHub } from '../messaging/siteAuditEventHub.js';
import {
  historyQuerySchema,
  issuesQuerySchema,
  lighthouseQuerySchema,
  pagesQuerySchema,
  parseQuery,
} from '../validations/siteAudit.validation.js';

const csvCell = (value) => {
  const raw =
    value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  const text = /^[=+\-@\t\r\n]/.test(raw) ? "'" + raw : raw;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export async function getIssueTypes(_req, res) {
  res.json(ISSUE_TYPES);
}

export async function getLimits(_req, res) {
  res.json({
    minPages: siteAuditConfig.audit.minPages,
    maxPages: siteAuditConfig.audit.maxPagesLimit,
    defaultMaxPages: siteAuditConfig.audit.defaultMaxPages,
    lighthouse: {
      mode: siteAuditConfig.lighthouse.defaultMode,
      strategies: siteAuditConfig.lighthouse.defaultStrategies,
    },
  });
}

export async function createAudit(req, res) {
  const result = await service.startAudit(req.body, req.user.userId);
  res.status(result.deduplicated ? 200 : 202).json(result);
}

export async function listAudits(req, res) {
  const q = parseQuery(historyQuerySchema, req.query);
  const filter = {$or:[{reportExpiresAt:null},{reportExpiresAt:{$gt:new Date()}}]};
  filter.ownerId = req.user.userId;
  if (q.projectId) filter.projectId = q.projectId;
  if (q.status) filter.status = q.status;
  const audits = await Audit.find(filter, { robotsTxt: 0, throttleState: 0 })
    .sort({ createdAt: -1 })
    .limit(q.limit)
    .lean();
  res.json(audits.map(queries.auditView));
}

export async function streamAllAuditEvents(req, res) {
  const projectId = req.query.projectId ? String(req.query.projectId) : null;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();

  const sendEvent = (event, data) => {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      // client disconnected
    }
  };

  sendEvent('connected', { ok: true });

  const onGlobalEvent = async (msg) => {
    if (projectId && msg.projectId && msg.projectId !== projectId) return;
    const auditId = msg.auditId || msg.payload?.auditId;
    if (!/^[a-f0-9]{24}$/i.test(String(auditId)) || !await Audit.exists({ _id: String(auditId), ownerId: req.user.userId, ...(projectId && { projectId }) }).catch(() => false)) return;
    sendEvent(msg.type || 'audit.change', msg);
  };

  siteAuditEventHub.on('event', onGlobalEvent);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      cleanup();
    }
  }, 15_000);

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    clearInterval(heartbeat);
    siteAuditEventHub.removeListener('event', onGlobalEvent);
  };

  req.on('close', cleanup);
  req.on('end', cleanup);
  res.on('close', cleanup);
  res.on('finish', cleanup);
}

export async function getAudit(req, res) {
  const audit = await service.getAuditOrThrow(req.params.auditId, req.user.userId);
  res.json(queries.auditView(audit));
}

export async function streamAuditEvents(req, res) {
  const auditId = String(req.params.auditId);
  const audit = await service.getAuditOrThrow(auditId, req.user.userId);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();

  const sendEvent = (event, data) => {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      // client disconnected
    }
  };

  const initialView = queries.auditView(audit);
  sendEvent('audit.snapshot', initialView);

  const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
  if (TERMINAL.has(audit.status)) {
    res.end();
    return;
  }

  const eventName = `audit:${auditId}`;
  const onAuditMessage = (msg) => {
    const type = msg.type || 'audit.progress';
    sendEvent(type, msg);

    if (
      type === 'audit.completed' ||
      type === 'audit.failed' ||
      type === 'audit.cancelled' ||
      TERMINAL.has(msg.status)
    ) {
      cleanup();
      res.end();
    }
  };

  siteAuditEventHub.on(eventName, onAuditMessage);

  const heartbeatTimer = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      cleanup();
    }
  }, 15_000);

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    clearInterval(heartbeatTimer);
    siteAuditEventHub.removeListener(eventName, onAuditMessage);
  };

  req.on('close', cleanup);
  req.on('end', cleanup);
  res.on('close', cleanup);
  res.on('finish', cleanup);
}

export async function getAuditSummary(req, res) {
  const audit = await service.getAuditOrThrow(req.params.auditId, req.user.userId);
  res.json(await queries.auditSummary(audit));
}

export async function getAuditProgress(req, res) {
  const audit = await service.getAuditOrThrow(req.params.auditId, req.user.userId);
  res.json({
    audit: queries.auditView(audit),
    recentPages: await queries.recentPages(audit._id),
  });
}

export async function getPageMap(req, res) {
  const audit = await service.getAuditOrThrow(req.params.auditId, req.user.userId);
  res.json(await queries.pageMap(audit._id));
}

export async function listIssues(req, res) {
  const audit = await service.getAuditOrThrow(req.params.auditId, req.user.userId);
  const q = parseQuery(issuesQuerySchema, req.query);
  res.json(await queries.listIssues(audit._id, q));
}

export async function downloadIssuesCsv(req, res) {
  const audit = await service.getAuditOrThrow(req.params.auditId, req.user.userId);
  await requireDownload(audit, 'csvExport');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="audit-${audit._id}-issues.csv"`);
  res.write('severity,issue_type,title,page_url,details\n');
  for await (const issue of queries.issuesCursor(audit._id)) {
    const title = ISSUE_TYPES[issue.issueType]?.title ?? issue.issueType;
    res.write(
      `${[issue.severity, issue.issueType, title, issue.pageUrl, issue.details].map(csvCell).join(',')}\n`
    );
  }
  res.end();
}

export async function listPages(req, res) {
  const audit = await service.getAuditOrThrow(req.params.auditId, req.user.userId);
  const q = parseQuery(pagesQuerySchema, req.query);
  res.json(await queries.listPages(audit._id, q));
}

export async function getPage(req, res) {
  const audit = await service.getAuditOrThrow(req.params.auditId, req.user.userId);
  const detail = await queries.pageDetail(audit._id, req.params.pageId);
  if (!detail) throw createError(404, 'Page not found in this audit.');
  res.json(detail);
}

export async function listLighthouse(req, res) {
  const audit = await service.getAuditOrThrow(req.params.auditId, req.user.userId);
  const q = parseQuery(lighthouseQuerySchema, req.query);
  res.json(await queries.listLighthouse(audit._id, q));
}

export async function getLighthouseRun(req, res) {
  const audit = await service.getAuditOrThrow(req.params.auditId, req.user.userId);
  const result = await queries.lighthouseResult(audit._id, req.params.runId);
  if (!result) throw createError(404, 'Lighthouse result not found.');
  res.json(result);
}

export async function getLighthouseReport(req, res) {
  const format = req.params.format;
  if (format !== 'html' && format !== 'json') throw createError(404, 'Unknown report format.');
  const audit = await service.getAuditOrThrow(req.params.auditId, req.user.userId);
  const result = await queries.lighthouseResult(audit._id, req.params.runId);
  await requireDownload(audit, 'reportDownload');
  const fileId = format === 'html' ? result?.reportHtmlFileId : result?.reportJsonFileId;
  if (!fileId) throw createError(404, 'No stored report for this run.');
  const bucket = lighthouseReportBucket();
  const [file] = await bucket.find({ _id: fileId }).toArray();
  if (!file) throw createError(404, 'Report file is missing.');
  res.setHeader(
    'Content-Type',
    format === 'html' ? 'text/html; charset=utf-8' : 'application/json'
  );
  res.setHeader('Vary', 'Accept-Encoding');
  if (format === 'html') {
    res.setHeader('Content-Security-Policy', 'sandbox allow-scripts allow-popups allow-downloads');
  }
  const stream = bucket.openDownloadStream(fileId);
  stream.on('error', () => res.destroy());
  const gzipped = file.metadata?.encoding === 'gzip';
  if (gzipped && /\bgzip\b/.test(req.get('accept-encoding') ?? '')) {
    res.setHeader('Content-Encoding', 'gzip');
    stream.pipe(res);
  } else if (gzipped) {
    stream.pipe(zlib.createGunzip()).pipe(res);
  } else {
    stream.pipe(res);
  }
}

export async function getLighthouseScreenshots(req, res) {
  const audit = await service.getAuditOrThrow(req.params.auditId, req.user.userId);
  const result = await queries.lighthouseResult(audit._id, req.params.runId);
  if (!result) throw createError(404, 'Lighthouse result not found.');

  const empty = { finalScreenshot: null, filmstrip: [], fullPageScreenshot: null };
  if (!result.reportJsonFileId) return res.json(empty);

  const bucket = lighthouseReportBucket();
  const [file] = await bucket.find({ _id: result.reportJsonFileId }).toArray();
  if (!file) return res.json(empty);

  const chunks = [];
  for await (const chunk of bucket.openDownloadStream(result.reportJsonFileId)) chunks.push(chunk);
  const raw = Buffer.concat(chunks);
  const text = (file.metadata?.encoding === 'gzip' ? zlib.gunzipSync(raw) : raw).toString('utf8');

  let lhr;
  try {
    lhr = JSON.parse(text);
  } catch {
    return res.json(empty);
  }

  const finalData = lhr?.audits?.['final-screenshot']?.details?.data;
  const thumbnails = lhr?.audits?.['screenshot-thumbnails']?.details?.items;
  const fullPage = lhr?.fullPageScreenshot?.screenshot;

  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.json({
    finalScreenshot: typeof finalData === 'string' ? finalData : null,
    filmstrip: Array.isArray(thumbnails)
      ? thumbnails
          .filter((item) => typeof item?.data === 'string')
          .map((item) => ({ timingMs: item.timing ?? null, data: item.data }))
      : [],
    fullPageScreenshot:
      typeof fullPage?.data === 'string'
        ? { data: fullPage.data, width: fullPage.width ?? null, height: fullPage.height ?? null }
        : null,
  });
}

export async function getCrawlability(req, res) {
  const audit = await service.getAuditOrThrow(req.params.auditId, req.user.userId);
  res.json(await queries.crawlabilityReport(audit));
}

export async function cancelAudit(req, res) {
  res.status(202).json(await service.cancelAudit(req.params.auditId, req.user.userId));
}

export async function deleteAudit(req, res) {
  res.json(await service.deleteAudit(req.params.auditId, req.user.userId));
}
