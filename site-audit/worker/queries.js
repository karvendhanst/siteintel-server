import mongoose from 'mongoose';
import { ISSUE_TYPES, SEVERITY_ORDER } from '../engine/audit/issueTypes.js';
import { AuditIssue, AuditLighthouse, AuditPage } from '../models/siteAudit.models.js';

const SEVERITY_NAMES = Object.fromEntries(
  Object.entries(SEVERITY_ORDER).map(([name, rank]) => [rank, name])
);

const NON_HTML_PAGE_TYPES = [
  'blocked-page',
  'rate-limited-page',
  'server-error',
  'broken-page',
  'redirect-chain',
  'redirect-loop',
];

const oid = (id) => new mongoose.Types.ObjectId(String(id));
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function auditView(audit) {
  return {
    id: String(audit._id),
    projectId: audit.projectId,
    trial: !!audit.trial,
    reportExpiresAt: audit.reportExpiresAt,
    startUrl: audit.startUrl,
    status: audit.status,
    currentPhase: audit.currentPhase,
    config: audit.config,
    pagesCrawled: audit.pagesCrawled,
    pagesTotal: audit.pagesTotal,
    lighthouse: {
      total: audit.lighthouseTotal,
      completed: audit.lighthouseCompleted,
      failed: audit.lighthouseFailed,
      skipped: audit.lighthouseSkipped ?? 0,
    },
    crawl: audit.crawl,
    error:
      audit.status === 'failed'
        ? { code: audit.errorCode, detail: audit.errorDetail, phase: audit.failedPhase }
        : null,
    workflowId: audit.workflowId,
    createdAt: audit.createdAt,
    startedAt: audit.startedAt,
    completedAt: audit.completedAt,
  };
}

export async function auditSummary(audit) {
  if (audit.status === 'completed' && audit.summaryCache) {
    return { audit: auditView(audit), ...audit.summaryCache, cached: true };
  }
  const auditId = audit._id;
  const okHtml = { fetchClass: 'ok', isHtml: true, statusCode: { $gte: 200, $lt: 300 } };
  const [byType, okPages, problemPageRows, lighthouse, responseRows, lighthouseAllRows] =
    await Promise.all([
      AuditIssue.aggregate([
        { $match: { auditId } },
        {
          $group: {
            _id: { t: '$issueType', u: '$pageUrl' },
            rank: { $first: '$severityRank' },
            n: { $sum: 1 },
          },
        },
        {
          $group: {
            _id: '$_id.t',
            rank: { $first: '$rank' },
            pages: { $sum: 1 },
            occurrences: { $sum: '$n' },
          },
        },
      ]).allowDiskUse(true),
      AuditPage.countDocuments({ auditId, ...okHtml }),
      AuditIssue.aggregate([
        {
          $match: {
            auditId,
            severityRank: { $lte: SEVERITY_ORDER.warning },
            pageId: { $ne: null },
            issueType: { $nin: NON_HTML_PAGE_TYPES },
          },
        },
        { $group: { _id: '$pageId' } },
        { $count: 'n' },
      ]).allowDiskUse(true),
      AuditLighthouse.aggregate([
        { $match: { auditId, errorMessage: null, runtimeError: null } },
        {
          $group: {
            _id: '$strategy',
            runs: { $sum: 1 },
            performance: { $avg: '$performanceScore' },
            accessibility: { $avg: '$accessibilityScore' },
            bestPractices: { $avg: '$bestPracticesScore' },
            seo: { $avg: '$seoScore' },
            lcpMs: { $avg: '$lcpMs' },
            cls: { $avg: '$cls' },
            tbtMs: { $avg: '$tbtMs' },
          },
        },
      ]),
      AuditPage.aggregate([
        { $match: { auditId, fetchClass: 'ok', responseTimeMs: { $ne: null } } },
        { $group: { _id: null, avg: { $avg: '$responseTimeMs' } } },
      ]),
      AuditLighthouse.aggregate([
        { $match: { auditId } },
        {
          $group: {
            _id: null,
            runs: { $sum: 1 },
            failed: {
              $sum: {
                $cond: [
                  { $or: [{ $ne: ['$errorMessage', null] }, { $ne: ['$runtimeError', null] }] },
                  1,
                  0,
                ],
              },
            },
            performance: { $avg: '$performanceScore' },
            accessibility: { $avg: '$accessibilityScore' },
            bestPractices: { $avg: '$bestPracticesScore' },
            seo: { $avg: '$seoScore' },
          },
        },
      ]),
    ]);

  const issueTypes = byType
    .map((row) => ({
      issueType: row._id,
      severity: SEVERITY_NAMES[row.rank],
      title: ISSUE_TYPES[row._id]?.title ?? row._id,
      explanation: ISSUE_TYPES[row._id]?.explanation ?? null,
      howToFix: ISSUE_TYPES[row._id]?.howToFix ?? null,
      pages: row.pages,
      occurrences: row.occurrences,
    }))
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.pages - a.pages);

  const bySeverity = { critical: 0, warning: 0, info: 0 };
  for (const row of issueTypes) bySeverity[row.severity] += row.occurrences;

  const round = (value, digits = 0) => (value == null ? null : Number(value.toFixed(digits)));
  const lighthouseAverages = Object.fromEntries(
    lighthouse.map((row) => [
      row._id,
      {
        runs: row.runs,
        performance: round(row.performance),
        accessibility: round(row.accessibility),
        bestPractices: round(row.bestPractices),
        seo: round(row.seo),
        lcpMs: round(row.lcpMs),
        cls: round(row.cls, 3),
        tbtMs: round(row.tbtMs),
      },
    ])
  );

  const problemPages = problemPageRows[0]?.n ?? 0;
  const healthScore = okPages > 0 ? Math.round((100 * (okPages - problemPages)) / okPages) : null;

  const all = lighthouseAllRows[0];
  return {
    audit: auditView(audit),
    healthScore,
    avgResponseTimeMs: round(responseRows[0]?.avg ?? null),
    issues: { bySeverity, byType: issueTypes },
    lighthouse: lighthouseAverages,
    lighthouseOverall: all
      ? {
          runs: all.runs,
          failed: all.failed,
          performance: round(all.performance),
          accessibility: round(all.accessibility),
          bestPractices: round(all.bestPractices),
          seo: round(all.seo),
        }
      : null,
  };
}

export async function listIssues(auditId, { severity, type, pageId, page = 1, pageSize = 100 }) {
  const filter = { auditId: oid(auditId) };
  if (severity) filter.severity = severity;
  if (type) filter.issueType = type;
  if (pageId) filter.pageId = pageId;
  const [items, total] = await Promise.all([
    AuditIssue.find(filter)
      .sort({ severityRank: 1, issueType: 1, pageUrl: 1 })
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .lean(),
    AuditIssue.countDocuments(filter),
  ]);
  return {
    total,
    page,
    pageSize,
    items: items.map((issue) => ({
      id: issue._id,
      issueType: issue.issueType,
      severity: issue.severity,
      title: ISSUE_TYPES[issue.issueType]?.title ?? issue.issueType,
      explanation: ISSUE_TYPES[issue.issueType]?.explanation ?? null,
      howToFix: ISSUE_TYPES[issue.issueType]?.howToFix ?? null,
      pageId: issue.pageId,
      pageUrl: issue.pageUrl,
      details: issue.details,
    })),
  };
}

export function issuesCursor(auditId) {
  return AuditIssue.find({ auditId: oid(auditId) })
    .sort({ severityRank: 1, issueType: 1, pageUrl: 1 })
    .lean()
    .cursor();
}

const PAGE_SORTS = {
  url: 'url',
  status: 'statusCode',
  title: 'title',
  h1: 'h1Count',
  words: 'wordCount',
  images: 'imagesTotal',
  speed: 'responseTimeMs',
  crawled: 'crawledAt',
};

export async function listPages(
  auditId,
  { search, status, sort = 'crawled', dir = 'asc', page = 1, pageSize = 100 }
) {
  const filter = { auditId: oid(auditId) };
  if (search) filter.url = { $regex: escapeRegex(search), $options: 'i' };
  if (status === '2xx') filter.statusCode = { $gte: 200, $lt: 300 };
  if (status === '3xx') filter.statusCode = { $gte: 300, $lt: 400 };
  if (status === '4xx') filter.statusCode = { $gte: 400, $lt: 500 };
  if (status === '5xx') filter.statusCode = { $gte: 500 };
  if (status === 'blocked' || status === 'rate_limited' || status === 'error')
    filter.fetchClass = status;
  const [items, total] = await Promise.all([
    AuditPage.find(filter)
      .sort({ [PAGE_SORTS[sort] ?? 'crawledAt']: dir === 'desc' ? -1 : 1, _id: 1 })
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .lean(),
    AuditPage.countDocuments(filter),
  ]);
  return { total, page, pageSize, items };
}

export async function pageDetail(auditId, pageId) {
  const page = await AuditPage.findOne({ _id: pageId, auditId: oid(auditId) }).lean();
  if (!page) return null;
  const [issues, lighthouse] = await Promise.all([
    listIssues(auditId, { pageId, pageSize: 1_000 }),
    AuditLighthouse.find({ auditId: oid(auditId), pageId }).lean(),
  ]);
  return { page, issues: issues.items, lighthouse };
}

export async function listLighthouse(
  auditId,
  { strategy, status, sort = 'performance', dir, page = 1, pageSize = 100 }
) {
  const filter = { auditId: oid(auditId) };
  if (strategy) filter.strategy = strategy;
  if (status === 'ok') Object.assign(filter, { errorMessage: null, runtimeError: null });
  if (status === 'failed')
    filter.$or = [{ errorMessage: { $ne: null } }, { runtimeError: { $ne: null } }];
  const sortField =
    {
      performance: 'performanceScore',
      accessibility: 'accessibilityScore',
      bestPractices: 'bestPracticesScore',
      seo: 'seoScore',
      lcp: 'lcpMs',
      cls: 'cls',
      tbt: 'tbtMs',
      ttfb: 'ttfbMs',
      url: 'url',
      device: 'strategy',
    }[sort] ?? 'performanceScore';
  const worstFirst = ['lcp', 'cls', 'tbt', 'ttfb'].includes(sort) ? -1 : 1;
  const direction = dir ? (dir === 'desc' ? -1 : 1) : worstFirst;
  const [items, total] = await Promise.all([
    AuditLighthouse.find(filter, { findings: 0 })
      .sort({ [sortField]: direction, _id: 1 })
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .lean(),
    AuditLighthouse.countDocuments(filter),
  ]);
  return { total, page, pageSize, items };
}

export function lighthouseResult(auditId, resultId) {
  return AuditLighthouse.findOne({ _id: resultId, auditId: oid(auditId) }).lean();
}

function pageKind(page) {
  if (page.fetchClass !== 'ok' || page.statusCode === 0 || page.statusCode >= 400) return 'error';
  if (page.statusCode >= 300) return 'redirect';
  return page.isHtml ? 'page' : 'file';
}

export async function pageMap(auditId, limit = 5_000) {
  const id = oid(auditId);
  const [pages, worst, total] = await Promise.all([
    AuditPage.find({ auditId: id }, { url: 1, statusCode: 1, fetchClass: 1, isHtml: 1 })
      .sort({ crawledAt: 1 })
      .limit(limit)
      .lean(),
    AuditIssue.aggregate([
      { $match: { auditId: id, pageId: { $ne: null } } },
      { $group: { _id: '$pageId', rank: { $min: '$severityRank' } } },
    ]).allowDiskUse(true),
    AuditPage.countDocuments({ auditId: id }),
  ]);
  const rankByPage = new Map(worst.map((row) => [row._id, row.rank]));
  return {
    total,
    items: pages.map((page) => ({
      id: page._id,
      url: page.url,
      statusCode: page.statusCode,
      kind: pageKind(page),
      worst: SEVERITY_NAMES[rankByPage.get(page._id)] ?? null,
    })),
  };
}

export function recentPages(auditId, limit = 50) {
  return AuditPage.find(
    { auditId: oid(auditId) },
    { url: 1, statusCode: 1, title: 1, crawledAt: 1 }
  )
    .sort({ crawledAt: -1 })
    .limit(limit)
    .lean();
}

/** Crawlability aggregation — derived from AuditPage + AuditIssue, no extra storage needed. */
export async function crawlabilityReport(audit) {
  const auditId = oid(audit._id);
  const [
    brokenLinks,
    redirectChains,
    redirectLoops,
    orphanPages,
    noindexPages,
    canonicalConflicts,
    depthCounts,
    sitemapCount,
  ] = await Promise.all([
    AuditIssue.find(
      { auditId, issueType: 'broken-internal-link' },
      { pageUrl: 1, details: 1 }
    ).lean(),
    AuditIssue.find({ auditId, issueType: 'redirect-chain' }, { pageUrl: 1, details: 1 }).lean(),
    AuditIssue.find({ auditId, issueType: 'redirect-loop' }, { pageUrl: 1, details: 1 }).lean(),
    AuditPage.find(
      { auditId, crawlDepth: null, fetchClass: 'ok', statusCode: { $gte: 200, $lt: 300 } },
      { url: 1, crawlDepth: 1, inSitemap: 1 }
    ).lean(),
    AuditPage.find(
      { auditId, isIndexable: false, fetchClass: 'ok', statusCode: { $gte: 200, $lt: 300 } },
      { url: 1, robotsMeta: 1, xRobotsTag: 1 }
    ).lean(),
    AuditIssue.find(
      { auditId, issueType: 'canonical-conflict' },
      { pageUrl: 1, details: 1 }
    ).lean(),
    AuditPage.aggregate([
      { $match: { auditId, crawlDepth: { $ne: null } } },
      { $group: { _id: '$crawlDepth', count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]),
    AuditPage.countDocuments({ auditId, inSitemap: true }),
  ]);

  return {
    robotsTxt: audit.robotsTxt ?? null,
    sitemapDiscovered: sitemapCount > 0,
    sitemapPageCount: sitemapCount,
    brokenInternalLinks: { count: brokenLinks.length, items: brokenLinks.slice(0, 200) },
    redirectChains: { count: redirectChains.length, items: redirectChains.slice(0, 200) },
    redirectLoops: { count: redirectLoops.length, items: redirectLoops.slice(0, 200) },
    orphanPages: { count: orphanPages.length, items: orphanPages.slice(0, 200) },
    noindexPages: { count: noindexPages.length, items: noindexPages.slice(0, 200) },
    canonicalConflicts: {
      count: canonicalConflicts.length,
      items: canonicalConflicts.slice(0, 200),
    },
    crawlDepthDistribution: depthCounts.map((row) => ({ depth: row._id, count: row.count })),
  };
}
