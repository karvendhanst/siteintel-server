import { siteAuditConfig } from '../../config/siteAudit.config.js';
import zlib from 'node:zlib';
import mongoose from 'mongoose';
import { lighthouseReportBucket } from '../../models/siteAudit.models.js';
import { deterministicId } from '../lib/hash.js';
import {
  Audit,
  AuditFrontier,
  AuditIssue,
  AuditLighthouse,
  AuditLink,
  AuditPage,
} from '../../models/siteAudit.models.js';
import { runPageReporters } from './issueChecks.js';
import { SEVERITY_ORDER, severityOf } from './issueTypes.js';
import { isCrawlableUrl } from './urlPolicy.js';
import {
  canonicalUrlKey,
  detectUrlTemplate,
  isAuditablePageUrl,
  isSameOrigin,
} from './urlUtils.js';

const MAX_STORED_LINKS_PER_PAGE = 500;
const MAX_DISCOVERED_PER_BATCH = 20_000;
const BROKEN_LINK_ISSUE_CAP = 5_000;
const SEED_BATCH = 2_000;

const oid = (id) => new mongoose.Types.ObjectId(String(id));


export async function seedFrontier(auditId, startUrl, sitemapUrls) {
  const auditOid = oid(auditId);
  if (startUrl) {
    await AuditFrontier.updateOne(
      { auditId: auditOid, url: startUrl },
      { $setOnInsert: { depth: 0, priority: 0, inSitemap: false, state: 'pending' } },
      { upsert: true }
    );
  }
  for (let i = 0; i < sitemapUrls.length; i += SEED_BATCH) {
    const ops = sitemapUrls.slice(i, i + SEED_BATCH).map((url) => ({
      updateOne: {
        filter: { auditId: auditOid, url },
        update: {
          $set: { inSitemap: true },
          $setOnInsert: { depth: null, priority: 1, state: 'pending' },
        },
        upsert: true,
      },
    }));
    await AuditFrontier.bulkWrite(ops, { ordered: false });
  }
}

export async function frontierStats(auditId) {
  const rows = await AuditFrontier.aggregate([
    { $match: { auditId: oid(auditId) } },
    { $group: { _id: '$state', n: { $sum: 1 } } },
  ]);
  const by = Object.fromEntries(rows.map((row) => [row._id, row.n]));

  const attempted = await AuditPage.countDocuments({ auditId: oid(auditId) });
  const pending = by.pending ?? 0;
  return {
    attempted,
    pending,
    seen: Math.max(attempted, (by.pending ?? 0) + (by.leased ?? 0) + (by.crawled ?? 0)),
  };
}

export async function crawlCounters(auditId) {
  return frontierStats(auditId);
}

export async function reconcileCounters(auditId) {
  const stats = await frontierStats(auditId);
  await Audit.updateOne(
    { _id: oid(auditId) },
    { $set: { pagesCrawled: stats.attempted, urlsSeen: stats.seen } }
  );
  return stats;
}

export async function claimChunk(auditId, chunkNo, limit) {
  const auditOid = oid(auditId);
  const project = { url: 1, depth: 1, inSitemap: 1 };
  const existing = await AuditFrontier.find(
    { auditId: auditOid, chunkNo, state: 'leased' },
    project
  ).lean();
  if (existing.length > 0) return { urls: existing, isRetry: true };
  if (await AuditFrontier.exists({ auditId: auditOid, chunkNo, state: 'crawled' })) {
    return { urls: [], isRetry: true };
  }
  if (limit <= 0) return { urls: [], isRetry: false };

  await AuditFrontier.updateMany(
    { auditId: auditOid, state: 'leased', chunkNo: { $lt: chunkNo } }, // index {auditId, state, chunkNo}
    { $set: { state: 'pending', chunkNo: null } }
  );
  const linkPending = await AuditFrontier.exists({
    auditId: auditOid,
    state: 'pending',
    priority: 0,
  });
  const fresh = await AuditFrontier.find(
    { auditId: auditOid, state: 'pending', priority: linkPending ? 0 : 1 },
    project
  )
    .sort({ _id: 1 })
    .limit(limit)
    .lean();
  if (fresh.length > 0) {
    await AuditFrontier.updateMany(
      { _id: { $in: fresh.map((row) => row._id) } },
      { $set: { state: 'leased', chunkNo } }
    );
  }
  return { urls: fresh, isRetry: false };
}

export async function releaseUrls(auditId, urls) {
  if (urls.length === 0) return;
  await AuditFrontier.updateMany(
    { auditId: oid(auditId), url: { $in: urls }, state: 'leased' },
    { $set: { state: 'pending', chunkNo: null, workerId: null, leaseExpiresAt: null } }
  );
}

export async function claimBatch({
  auditId,
  limit = 25,
  workerId = 'worker-1',
  leaseDurationMs = 120_000,
}) {
  const auditOid = oid(auditId);
  const now = new Date();
  const leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);

  await AuditFrontier.updateMany(
    {
      auditId: auditOid,
      state: 'leased',
      leaseExpiresAt: { $lt: now },
    },
    {
      $set: { state: 'pending', workerId: null, leaseExpiresAt: null },
      $inc: { retryCount: 1 },
    }
  );

  const claimed = [];
  for (let i = 0; i < limit; i++) {
    const linkPending = await AuditFrontier.exists({
      auditId: auditOid,
      state: 'pending',
      priority: 0,
    });
    const priorityQuery = linkPending ? { priority: 0 } : {};

    const doc = await AuditFrontier.findOneAndUpdate(
      {
        auditId: auditOid,
        state: 'pending',
        ...priorityQuery,
      },
      {
        $set: {
          state: 'leased',
          workerId,
          leaseExpiresAt,
        },
      },
      {
        sort: { priority: 1, _id: 1 },
        returnDocument: 'after',
        projection: { url: 1, depth: 1, inSitemap: 1, retryCount: 1 },
      }
    ).lean();

    if (!doc) {
      if (linkPending) {
        const anyDoc = await AuditFrontier.findOneAndUpdate(
          {
            auditId: auditOid,
            state: 'pending',
          },
          {
            $set: {
              state: 'leased',
              workerId,
              leaseExpiresAt,
            },
          },
          {
            sort: { priority: 1, _id: 1 },
            returnDocument: 'after',
            projection: { url: 1, depth: 1, inSitemap: 1, retryCount: 1 },
          }
        ).lean();
        if (!anyDoc) break;
        claimed.push(anyDoc);
        continue;
      }
      break;
    }
    claimed.push(doc);
  }

  return claimed;
}

export async function renewLease({ auditId, urls, workerId, leaseDurationMs = 120_000 }) {
  if (!urls?.length) return;
  const now = new Date();
  const leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);
  await AuditFrontier.updateMany(
    {
      auditId: oid(auditId),
      url: { $in: urls },
      workerId,
      state: 'leased',
    },
    {
      $set: { leaseExpiresAt },
    }
  );
}

export async function markUrlsFailed({ auditId, urls, error = null }) {
  if (!urls?.length) return;
  await AuditFrontier.updateMany(
    { auditId: oid(auditId), url: { $in: urls } },
    {
      $set: {
        state: 'failed',
        lastError: String(error?.message || error || 'Crawl failed').slice(0, 500),
      },
    }
  );
}

// ---------------------------------------------------------- persistence ----

const isLighthouseEligible = (page) =>
  page.fetchClass === 'ok' && page.isHtml && page.statusCode >= 200 && page.statusCode < 300;

function toPageDoc(page, auditId, streamLighthouse) {
  const internal = page.links.filter((link) => link.isInternal).length;
  const { links, images, headingOrder, id, ...fields } = page;
  return {
    auditId: oid(auditId),
    ...fields,
    lighthouseQueued: Boolean(streamLighthouse && isLighthouseEligible(page)),
    internalLinkCount: internal,
    externalLinkCount: links.length - internal,
    crawledAt: new Date(),
  };
}

export function issueId(auditId, issue) {
  return deterministicId(auditId, issue.issueType, issue.pageUrl, issue.dedupeKey ?? '');
}

export async function upsertIssues(auditId, issues) {
  const auditOid = oid(auditId);
  for (let i = 0; i < issues.length; i += 1_000) {
    const ops = issues.slice(i, i + 1_000).map((issue) => {
      const _id = issueId(auditId, issue);
      return {
        replaceOne: {
          filter: { _id },
          replacement: {
            _id,
            auditId: auditOid,
            pageId: issue.pageId ?? null,
            pageUrl: issue.pageUrl,
            issueType: issue.issueType,
            severity: severityOf(issue.issueType),
            severityRank: SEVERITY_ORDER[severityOf(issue.issueType)],
            details: issue.details ?? null,
          },
          upsert: true,
        },
      };
    });
    if (ops.length > 0) await AuditIssue.bulkWrite(ops, { ordered: false });
  }
}

function shouldQueue(url, origin, robots) {
  return (
    isSameOrigin(url, origin) &&
    isCrawlableUrl(url) &&
    isAuditablePageUrl(url) &&
    robots.isAllowed(url)
  );
}

export async function persistCrawledBatch({
  auditId,
  origin,
  robots,
  pages,
  depthByUrl,
  maxPages,
  streamLighthouse,
}) {
  const auditOid = oid(auditId);
  for (const page of pages) page.id = deterministicId(auditId, page.url);

  await AuditPage.bulkWrite(
    pages.map((page) => ({
      updateOne: {
        filter: { _id: page.id },
        update: { $set: toPageDoc(page, auditId, streamLighthouse) },
        upsert: true,
      },
    })),
    { ordered: false }
  );
  await upsertIssues(auditId, pages.flatMap(runPageReporters));

  const linkOps = [];
  const discovered = new Map();
  for (const page of pages) {
    const depth = depthByUrl.get(page.url) ?? null;
    const childDepth = (depth ?? 0) + 1;
    const targets = [];
    for (const link of page.links) {
      if (!link.isInternal) continue;
      if (targets.length < MAX_STORED_LINKS_PER_PAGE) targets.push(link.targetUrl);
      if (
        childDepth <= siteAuditConfig.audit.maxDepth &&
        discovered.size < MAX_DISCOVERED_PER_BATCH &&
        !discovered.has(link.targetUrl) &&
        shouldQueue(link.targetUrl, origin, robots)
      ) {
        discovered.set(link.targetUrl, childDepth);
      }
    }
    if (targets.length > 0) {
      linkOps.push({
        replaceOne: {
          filter: { _id: page.id },
          replacement: { _id: page.id, auditId: auditOid, url: page.url, targets },
          upsert: true,
        },
      });
    }
    if (
      page.redirectUrl &&
      !discovered.has(page.redirectUrl) &&
      shouldQueue(page.redirectUrl, origin, robots)
    ) {
      discovered.set(page.redirectUrl, depth);
    }
  }
  if (linkOps.length > 0) await AuditLink.bulkWrite(linkOps, { ordered: false });

  const crawled = await AuditFrontier.updateMany(
    { auditId: auditOid, url: { $in: pages.map((page) => page.url) }, state: { $ne: 'crawled' } },
    { $set: { state: 'crawled' } }
  );

  const frontierOps = [];
  for (const [url, depth] of discovered) {
    frontierOps.push({
      updateOne: {
        filter: { auditId: auditOid, url },
        update: { $setOnInsert: { depth, priority: 0, inSitemap: false, state: 'pending' } },
        upsert: true,
      },
    });
    if (depth !== null) {
      frontierOps.push({
        updateOne: {
          filter: { auditId: auditOid, url, state: 'pending', depth: null },
          update: { $set: { depth, priority: 0 } },
        },
      });
    }
  }
  const newlySeen =
    frontierOps.length > 0
      ? (await AuditFrontier.bulkWrite(frontierOps, { ordered: false })).upsertedCount
      : 0;

  const attempted = await AuditPage.countDocuments({ auditId: auditOid });
  const counters = await Audit.findOneAndUpdate(
    { _id: auditOid },
    { $set: { pagesCrawled: attempted }, $inc: { urlsSeen: newlySeen } },
    { returnDocument: 'after', projection: { pagesCrawled: 1, urlsSeen: 1 } }
  ).lean();
  if (counters) {
    await Audit.updateOne(
      { _id: auditOid },
      { $set: { pagesTotal: Math.min(counters.urlsSeen, maxPages) } }
    );
  }
  return { attempted: counters?.pagesCrawled ?? 0, seen: counters?.urlsSeen ?? 0 };
}

// ------------------------------------------------------ link-graph checks ----

export async function findBrokenLinks(auditId) {
  const auditOid = oid(auditId);
  return AuditPage.aggregate([
    { $match: { auditId: auditOid, fetchClass: 'ok', statusCode: { $gte: 400 } } },
    {
      $lookup: {
        from: AuditLink.collection.name,
        localField: 'url',
        foreignField: 'targets',
        pipeline: [{ $match: { auditId: auditOid } }, { $project: { url: 1 } }],
        as: 'sources',
      },
    },
    { $unwind: '$sources' },
    {
      $project: {
        _id: 0,
        sourcePageId: '$sources._id',
        sourceUrl: '$sources.url',
        targetUrl: '$url',
        targetStatus: '$statusCode',
      },
    },
    { $sort: { sourcePageId: 1, targetUrl: 1 } },
    { $limit: BROKEN_LINK_ISSUE_CAP },
  ]).allowDiskUse(true);
}

export async function findOrphanPages(auditId, startUrl) {
  const auditOid = oid(auditId);
  return AuditPage.aggregate([
    {
      $match: {
        auditId: auditOid,
        fetchClass: 'ok',
        statusCode: { $gte: 200, $lt: 300 },
        url: { $ne: startUrl },
      },
    },
    {
      $lookup: {
        from: AuditLink.collection.name,
        localField: 'url',
        foreignField: 'targets',
        let: { pageUrl: '$url' },
        pipeline: [
          { $match: { auditId: auditOid } },
          // Self-links don't rescue a page.
          { $match: { $expr: { $ne: ['$url', '$$pageUrl'] } } },
          { $limit: 1 },
          { $project: { _id: 1 } },
        ],
        as: 'inbound',
      },
    },
    { $match: { inbound: { $size: 0 } } },
    {
      $lookup: {
        from: AuditPage.collection.name,
        localField: 'url',
        foreignField: 'redirectUrl',
        pipeline: [{ $match: { auditId: auditOid } }, { $limit: 1 }, { $project: { _id: 1 } }],
        as: 'redirectedFrom',
      },
    },
    { $match: { redirectedFrom: { $size: 0 } } },
    { $project: { _id: 0, pageId: '$_id', url: 1 } },
  ]).allowDiskUse(true);
}

export function loadSlimPages(auditId) {
  return AuditPage.find(
    { auditId: oid(auditId), javascriptShell: { $ne: true } },
    {
      url: 1,
      statusCode: 1,
      fetchClass: 1,
      redirectUrl: 1,
      title: 1,
      metaDescription: 1,
      contentHash: 1,
      wordCount: 1,
      isIndexable: 1,
      canonicalUrl: 1,
      headerCanonicalUrl: 1,
    }
  ).lean();
}

// ------------------------------------------------------------ Lighthouse ----

const lighthouseEligible = (auditOid) => ({
  auditId: auditOid,
  fetchClass: 'ok',
  isHtml: true,
  statusCode: { $gte: 200, $lt: 300 },
});

function samplePages(pages, startUrl, limit) {
  const startKey = canonicalUrlKey(startUrl);
  const selected = new Map();
  const start = pages.find((page) => canonicalUrlKey(page.url) === startKey);
  const templates = new Set();
  if (start) {
    selected.set(start._id, start);
    templates.add(detectUrlTemplate(new URL(start.url).pathname));
  }
  for (const page of pages) {
    if (selected.size >= limit) break;
    const template = detectUrlTemplate(new URL(page.url).pathname);
    if (templates.has(template)) continue;
    templates.add(template);
    selected.set(page._id, page);
  }
  return [...selected.keys()];
}

export async function selectLighthousePages(audit) {
  const auditOid = oid(audit._id);
  const { mode, maxPages } = audit.config.lighthouse;
  await AuditPage.updateMany(
    { auditId: auditOid, $or: [{ lighthouseQueued: true }, { lighthouseBatch: { $ne: null } }] },
    { $set: { lighthouseQueued: false, lighthouseBatch: null } }
  );
  if (mode === 'none') return 0;

  let ids;
  if (mode === 'sample') {
    const pages = await AuditPage.find(lighthouseEligible(auditOid), { url: 1 })
      .sort({ crawledAt: 1 })
      .lean();
    ids = samplePages(pages, audit.startUrl, maxPages ?? 10);
  } else {
    const query = AuditPage.find(lighthouseEligible(auditOid), { _id: 1 }).sort({ crawledAt: 1 });
    if (maxPages) query.limit(maxPages);
    ids = (await query.lean()).map((page) => page._id);
  }
  for (let i = 0; i < ids.length; i += 5_000) {
    await AuditPage.updateMany(
      { _id: { $in: ids.slice(i, i + 5_000) } },
      { $set: { lighthouseQueued: true } }
    );
  }
  return ids.length;
}

export async function claimLighthouseBatch(auditId, batchNo, limit) {
  const auditOid = oid(auditId);
  const existing = await AuditPage.find(
    { auditId: auditOid, lighthouseBatch: batchNo },
    { url: 1 }
  ).lean();
  if (existing.length > 0) return existing;
  const fresh = await AuditPage.find(
    { auditId: auditOid, lighthouseQueued: true, lighthouseBatch: null },
    { url: 1 }
  )
    .sort({ crawledAt: 1 })
    .limit(limit)
    .lean();
  if (fresh.length > 0) {
    await AuditPage.updateMany(
      { _id: { $in: fresh.map((page) => page._id) } },
      { $set: { lighthouseBatch: batchNo } }
    );
  }
  return fresh;
}

export function countLighthousePages(auditId) {
  return AuditPage.countDocuments({ auditId: oid(auditId), lighthouseQueued: true });
}

export async function lighthouseCounts(auditId) {
  const auditOid = oid(auditId);
  const [completed, failed] = await Promise.all([
    AuditLighthouse.countDocuments({ auditId: auditOid, errorMessage: null, runtimeError: null }),
    AuditLighthouse.countDocuments({
      auditId: auditOid,
      $or: [{ errorMessage: { $ne: null } }, { runtimeError: { $ne: null } }],
    }),
  ]);
  return { completed, failed };
}

async function deleteReportFiles(filter) {
  const bucket = lighthouseReportBucket();
  const files = await bucket.find(filter, { projection: { _id: 1 } }).toArray();
  for (const file of files) await bucket.delete(file._id).catch(() => {});
}

function uploadReport(filename, content, metadata) {
  const bucket = lighthouseReportBucket();
  const body = zlib.gzipSync(content, { level: 6 });
  return new Promise((resolve, reject) => {
    const stream = bucket.openUploadStream(`${filename}.gz`, {
      metadata: { ...metadata, encoding: 'gzip' },
    });
    stream.once('error', reject);
    stream.once('finish', () => resolve(stream.id));
    stream.end(body);
  });
}

export async function saveLighthouseResult({
  auditId,
  pageId,
  url,
  strategy,
  summary,
  jsonReport,
  htmlReport,
  errorMessage,
  durationMs,
  commit,
}) {
  const _id = deterministicId(auditId, pageId, strategy);
  await deleteReportFiles({ 'metadata.resultId': _id });
  const metadata = { auditId: String(auditId), resultId: _id };
  const reportJsonFileId = jsonReport
    ? await uploadReport(`${_id}.json`, jsonReport, { ...metadata, kind: 'json' })
    : null;
  const reportHtmlFileId = htmlReport
    ? await uploadReport(`${_id}.html`, htmlReport, { ...metadata, kind: 'html' })
    : null;
  const doc = {
    _id,
    auditId: oid(auditId),
    pageId,
    url,
    strategy,
    ...(summary ?? {}),
    reportJsonFileId,
    reportHtmlFileId,
    errorMessage: errorMessage ?? null,
    durationMs: durationMs ?? null,
    fetchedAt: new Date(),
  };
  const persist = session => AuditLighthouse.replaceOne({ _id }, doc, { upsert: true, session });
  if (commit) await commit(persist);
  else await persist();
  return doc;
}

// --------------------------------------------------------------- cleanup ----

export async function cleanupScratch(auditId) {
  const auditOid = oid(auditId);
  await Promise.all([
    AuditFrontier.deleteMany({ auditId: auditOid }),
    AuditLink.deleteMany({ auditId: auditOid }),
  ]);
}

export async function deleteAuditData(auditId) {
  const auditOid = oid(auditId);
  await Promise.all([
    AuditPage.deleteMany({ auditId: auditOid }),
    AuditIssue.deleteMany({ auditId: auditOid }),
    AuditLighthouse.deleteMany({ auditId: auditOid }),
    AuditFrontier.deleteMany({ auditId: auditOid }),
    AuditLink.deleteMany({ auditId: auditOid }),
    deleteReportFiles({ 'metadata.auditId': String(auditId) }),
  ]);
  await Audit.deleteOne({ _id: auditOid });
}
