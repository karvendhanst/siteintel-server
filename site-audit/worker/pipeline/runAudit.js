import { byCode } from '../../../modules/billing/catalog.config.js';
import { verifiedDomain } from '../../../modules/billing/services/trials.js';
import { executeReport } from '../../services/lighthouseBilling.js';
import { settleAudit } from '../../services/auditBilling.js';
import mongoose from 'mongoose';
import { Audit, AuditLighthouse } from '../../models/siteAudit.models.js';
import { auditSummary } from '../queries.js';
import { crawlPage } from '../../engine/audit/crawlPage.js';
import { createCrawlThrottle } from '../../engine/audit/crawlThrottle.js';
import { discoverUrls, parseRobotsTxt } from '../../engine/audit/discovery.js';
import {
  findDuplicates,
  findRedirectChainsAndLoops,
  lighthouseIssues,
} from '../../engine/audit/issueChecks.js';
import * as repo from '../../engine/audit/repo.js';
import { isCrawlableUrl, resolveStartUrlRedirects } from '../../engine/audit/urlPolicy.js';
import {
  getOrigin,
  isAuditablePageUrl,
  isSameOrigin,
  normalizeUrl,
} from '../../engine/audit/urlUtils.js';
import { publishEvent } from '../../messaging/rabbit.js';
import { runLighthouse } from '../../engine/audit/lighthouseRunner.js';

const CHUNK_TARGET = 200;
const CHUNK_SOFT_DEADLINE_MS = 5 * 60_000;
const FIRST_PERSIST_BATCH = 5;
const PERSIST_BATCH = 25;
const MAX_QUEUED_PERSISTS = 2;

// ── helpers ──────────────────────────────────────────────────────────────────

function checkCancelled(signal, auditId) {
  if (signal.aborted) {
    throw Object.assign(new Error(`Audit ${auditId} cancelled`), { code: 'CANCELLED' });
  }
}

async function settleTerminal(audit) {
  try {
    await settleAudit(audit);
  } catch (error) {
    console.error('[audit billing] Settlement deferred', audit._id, error.message);
  }
}

async function markFailed(audit, message) {
  const failed = await Audit.updateOne(
    { _id: audit._id, status: { $in: ['queued', 'running'] } },
    {
      $set: {
        status: 'failed',
        errorCode: 'AUDIT_FAILED',
        errorDetail: String(message ?? 'unknown').slice(0, 2_000),
        failedPhase: audit.currentPhase,
        completedAt: new Date(),
      },
    }
  );
  if (!failed.matchedCount) return;
  await settleTerminal({ ...audit, status: 'failed' });
  await repo.cleanupScratch(audit._id);
  await publishEvent(
    'audit.failed',
    {
      auditId: String(audit._id),
      projectId: audit.projectId,
      status: 'failed',
      currentPhase: audit.currentPhase,
      message,
    },
    `${audit._id}:audit.failed`
  );
}

export async function markCancelled(auditId) {
  const audit = await Audit.findOneAndUpdate(
    { _id: auditId, status: { $in: ['queued', 'running', 'cancelling'] } },
    { $set: { status: 'cancelled', currentPhase: 'cancelled', completedAt: new Date() } },
    { returnDocument: 'after' }
  ).lean();
  if (!audit) {
    const current = await Audit.findById(auditId, { status: 1 }).lean();
    if (current?.status === 'cancelled') await repo.cleanupScratch(auditId);
    return;
  }
  await settleTerminal(audit);
  await repo.cleanupScratch(audit._id);
  await publishEvent(
    'audit.cancelled',
    {
      auditId: String(audit._id),
      projectId: audit.projectId,
      status: 'cancelled',
      currentPhase: 'cancelled',
    },
    `${audit._id}:audit.cancelled`
  );
}

async function loadAudit(auditId) {
  const audit = await Audit.findById(auditId).lean();
  if (!audit) throw Object.assign(new Error(`Audit ${auditId} not found`), { code: 'NOT_FOUND' });
  return audit;
}

// ── Phase 1: prepare ─────────────────────────────────────────────────────────

async function prepareAudit(audit, signal, config) {
  if (audit.origin) {
    // Already prepared (worker restart)
    const deadlineAt =
      (audit.startedAt ?? new Date()).getTime() + config.audit.maxDurationHours * 3_600_000;
    return { maxPages: audit.config.maxPages, lighthouse: audit.config.lighthouse, deadlineAt };
  }

  const startedAt = new Date();
  const started = await Audit.updateOne(
    { _id: audit._id, status: { $in: ['queued', 'running'] } },
    { $set: { status: 'running', currentPhase: 'discovery', startedAt } }
  );
  if (started.matchedCount === 0) {
    throw Object.assign(new Error(`Audit ${audit._id} cancelled`), { code: 'CANCELLED' });
  }

  checkCancelled(signal, audit._id);
  const startUrl = await resolveStartUrlRedirects(audit.startUrl);
  const origin = getOrigin(startUrl);
  const { urls, robotsText } = await discoverUrls(origin, audit.config.maxPages, signal);
  checkCancelled(signal, audit._id);

  const robots = parseRobotsTxt(origin, robotsText);
  const normalizedStart = normalizeUrl(startUrl) ?? startUrl;
  const seedStart = robots.isAllowed(normalizedStart) ? normalizedStart : null;
  const seeds = [
    ...new Set(
      urls
        .map((u) => normalizeUrl(u))
        .filter(
          (u) =>
            u &&
            isSameOrigin(u, origin) &&
            isCrawlableUrl(u) &&
            isAuditablePageUrl(u) &&
            robots.isAllowed(u)
        )
    ),
  ];

  await repo.seedFrontier(audit._id, seedStart, seeds);
  const { seen } = await repo.reconcileCounters(audit._id);

  await Audit.updateOne(
    { _id: audit._id },
    {
      $set: {
        startUrl: normalizedStart,
        origin,
        robotsTxt: robotsText,
        startBlockedByRobots: !robots.isAllowed(normalizedStart),
        pagesTotal: Math.min(seen, audit.config.maxPages),
        currentPhase: 'crawling',
      },
    }
  );

  const deadlineAt = startedAt.getTime() + config.audit.maxDurationHours * 3_600_000;
  await publishEvent(
    'audit.started',
    {
      auditId: String(audit._id),
      projectId: audit.projectId,
      status: 'running',
      currentPhase: 'crawling',
      startUrl: normalizedStart,
      urlsDiscovered: seen,
      pagesCrawled: 0,
      pagesTotal: Math.min(seen, audit.config.maxPages),
    },
    `${audit._id}:audit.started`
  );

  return { maxPages: audit.config.maxPages, lighthouse: audit.config.lighthouse, deadlineAt };
}

// ── Phase 2: crawl loop ───────────────────────────────────────────────────────

async function runCrawlLoop(auditId, setup, signal, config) {
  let chunkNo = 0;
  let stoppedBy = null;
  let crawlCompleted = false;

  const { maxPages, deadlineAt } = setup;

  while (!signal.aborted) {
    const audit = await loadAudit(auditId);
    if (audit.status !== 'running') {
      throw Object.assign(new Error(`Audit ${auditId} cancelled`), { code: 'CANCELLED' });
    }
    const robots = parseRobotsTxt(audit.origin, audit.robotsTxt);

    const before = await repo.crawlCounters(auditId);
    if (before.pending === 0 || before.attempted >= maxPages) {
      crawlCompleted = before.pending === 0;
      break;
    }

    if (Date.now() >= deadlineAt) {
      stoppedBy = 'crawl-time-limit';
      break;
    }

    const chunkDeadline = Math.min(Date.now() + CHUNK_SOFT_DEADLINE_MS, deadlineAt);
    const { urls: claimed } = await repo.claimChunk(
      auditId,
      chunkNo,
      Math.min(CHUNK_TARGET, maxPages - before.attempted)
    );
    if (claimed.length === 0) {
      crawlCompleted = true;
      break;
    }

    // Lightweight mode detection
    const { mode, maxPages: lighthouseCap } = audit.config.lighthouse;
    const streamLighthouse = mode === 'all' && !lighthouseCap;

    const depthByUrl = new Map(claimed.map((e) => [e.url, e.depth]));
    let batch = [];
    let persistThreshold = FIRST_PERSIST_BATCH;
    let persistChain = Promise.resolve();
    let persistError = null;
    let queuedPersists = 0;
    const inFlight = new Set();
    const deferred = [];
    let nextIndex = 0;
    let attemptedInChunk = 0;

    let previous = audit.throttleState ?? undefined;
    const throttle = createCrawlThrottle(
      chunkDeadline,
      previous,
      (state) => Audit.updateOne({ _id: audit._id }, { $set: { throttleState: state } }),
      signal
    );

    const flush = () => {
      if (!batch.length) return;
      const pages = batch;
      batch = [];
      persistThreshold = PERSIST_BATCH;
      queuedPersists++;
      persistChain = persistChain
        .then(() =>
          repo.persistCrawledBatch({
            auditId,
            origin: audit.origin,
            robots,
            pages,
            depthByUrl,
            maxPages,
            streamLighthouse,
          })
        )
        .catch((e) => {
          persistError ??= e;
        })
        .finally(() => {
          queuedPersists--;
        });
    };

    const launch = (entry) => {
      const p = crawlPage(entry.url, entry.depth, entry.inSitemap, throttle, signal)
        .then((page) => {
          if (!page) {
            deferred.push(entry.url);
            return;
          }
          attemptedInChunk++;
          batch.push(page);
          if (batch.length >= persistThreshold) flush();
        })
        .catch(() => {
          deferred.push(entry.url);
        })
        .finally(() => inFlight.delete(p));
      inFlight.add(p);
    };

    for (;;) {
      while (
        inFlight.size < config.audit.crawlConcurrency &&
        nextIndex < claimed.length &&
        Date.now() < chunkDeadline &&
        !signal.aborted &&
        !throttle.stopped &&
        !persistError &&
        queuedPersists <= MAX_QUEUED_PERSISTS
      ) {
        launch(claimed[nextIndex++]);
      }

      if (inFlight.size > 0) {
        await Promise.race(inFlight);
        continue;
      }
      if (queuedPersists > MAX_QUEUED_PERSISTS && nextIndex < claimed.length && !signal.aborted) {
        await persistChain;
        continue;
      }
      break;
    }
    flush();
    await persistChain;

    if (persistError) throw persistError;

    const unattempted = [...deferred, ...claimed.slice(nextIndex).map((e) => e.url)];
    await repo.releaseUrls(auditId, unattempted);
    const state = throttle.state;
    await Audit.updateOne({ _id: audit._id }, { $set: { throttleState: state } });

    const stats = await repo.crawlCounters(auditId);
    await publishEvent(
      'audit.progress',
      {
        auditId: String(auditId),
        projectId: audit.projectId,
        status: 'running',
        currentPhase: 'crawling',
        pagesCrawled: stats.attempted,
        pagesTotal: Math.min(stats.seen, maxPages),
      },
      `${auditId}:audit.progress:${chunkNo}`
    );

    if (throttle.stopped) {
      stoppedBy = 'crawl-rate-limited';
      break;
    }
    const outOfTime =
      unattempted.length > 0 &&
      Math.max(Date.now(), state.pausedUntil, state.nextRequestAt) >= deadlineAt;
    if (outOfTime) {
      stoppedBy = 'crawl-time-limit';
      break;
    }

    chunkNo++;
  }

  return { crawlCompleted, stoppedBy };
}

// ── Phase 3: Lighthouse ───────────────────────────────────────────────────────

export async function runLighthousePhase(auditId, setup, signal, config) {
  const { lighthouse: lhConfig } = setup;
  if (lhConfig.mode === 'none') return;

  const audit = await loadAudit(auditId);
  const selected = await repo.selectLighthousePages(audit);
  const total = selected * lhConfig.strategies.length;

  await Audit.updateOne(
    { _id: auditId },
    {
      $set: {
        currentPhase: 'lighthouse',
        lighthouseTotal: total,
        lighthouseCompleted: 0,
        lighthouseFailed: 0,
      },
    }
  );

  await publishEvent(
    'audit.lighthouse.progress',
    {
      auditId: String(auditId),
      projectId: audit.projectId,
      status: 'running',
      currentPhase: 'lighthouse',
      lighthouse: { total, completed: 0, failed: 0 },
    },
    `${auditId}:lh:start`
  );

  const BATCH = config.lighthouse.parallelism ?? 4;
  let batchNo = 0;
  let exhausted = false, recount = false;
  let completed = 0,
    failed = 0;

  while (!signal.aborted) {
    const pages = await repo.claimLighthouseBatch(auditId, batchNo, BATCH);
    if (!pages.length) break;

    const runs = pages.flatMap((page) =>
      lhConfig.strategies.map((strategy) => ({ page, strategy }))
    );

    // Process runs with controlled concurrency (2 at a time) so concurrent Chrome instances don't exhaust resources
    const CONCURRENCY = Math.min(config.lighthouse.parallelism ?? 2, 2);
    for (let i = 0; i < runs.length; i += CONCURRENCY) {
      if (signal.aborted) break;
      const slice = runs.slice(i, i + CONCURRENCY);
      const outcomes = await Promise.allSettled(slice.map(({ page, strategy }) =>
        executeReport({
          audit, page, strategy, signal, save: repo.saveLighthouseResult,
          run: () => runLighthouse({
            url: page.url, strategy, categories: lhConfig.categories,
            saveReport: config.lighthouse.saveReports, signal,
          }),
        })
      ));
      for (const outcome of outcomes) {
        if (outcome.status === 'rejected') {
          console.error('[lighthouse] Report unavailable', outcome.reason?.message);
          exhausted = true;
        } else if (outcome.value === 'unavailable') exhausted = true;
        else if (outcome.value === 'completed') completed++;
        else if (outcome.value === 'failed') failed++;
        else if (outcome.value === 'duplicate') recount = true;
      }
      if (exhausted) break;
    }

    if (recount || exhausted) {
      ({ completed, failed } = await repo.lighthouseCounts(auditId));
    }
    const skipped = exhausted ? Math.max(0, total - completed - failed) : 0;
    await Audit.updateOne(
      { _id: auditId },
      { $set: { lighthouseCompleted: completed, lighthouseFailed: failed,
        lighthouseSkipped: skipped, lighthouseTotal: total - skipped } }
    );
    await publishEvent(
      'audit.lighthouse.progress',
      {
        auditId: String(auditId),
        projectId: audit.projectId,
        status: 'running',
        currentPhase: 'lighthouse',
        lighthouse: { total: total - skipped, completed, failed, skipped },
      },
      auditId + ':lh:' + batchNo
    );
    if (exhausted) break;
    batchNo++;
  }
}

// ── Phase 4: finalize ─────────────────────────────────────────────────────────

export async function finalizeAudit(auditId, crawl) {
  const audit = await loadAudit(auditId);
  if (!['queued', 'running'].includes(audit.status)) {
    if (audit.status === 'cancelling') await markCancelled(auditId);
    return;
  }
  await Audit.updateOne({ _id: audit._id }, { $set: { currentPhase: 'finalizing' } });

  if (!audit.issuesFinalized) {
    const pages = await repo.loadSlimPages(auditId);
    const issues = [...findDuplicates(pages), ...findRedirectChainsAndLoops(pages)];

    for (const row of await repo.findBrokenLinks(auditId)) {
      issues.push({
        issueType: 'broken-internal-link',
        pageId: row.sourcePageId,
        pageUrl: row.sourceUrl,
        dedupeKey: row.targetUrl,
        details: { targetUrl: row.targetUrl, targetStatus: row.targetStatus },
      });
    }

    const hasShells =
      (await mongoose.model('AuditPage').exists({ auditId: audit._id, javascriptShell: true })) !=
      null;
    if (crawl.completed && !hasShells) {
      for (const row of await repo.findOrphanPages(auditId, audit.startUrl)) {
        issues.push({ issueType: 'orphan-page', pageId: row.pageId, pageUrl: row.url });
      }
    }
    if (crawl.stoppedBy)
      issues.push({ issueType: crawl.stoppedBy, pageId: null, pageUrl: audit.startUrl });
    if (audit.startBlockedByRobots)
      issues.push({
        issueType: 'start-url-blocked-by-robots',
        pageId: null,
        pageUrl: audit.startUrl,
      });

    for await (const result of AuditLighthouse.find({ auditId: audit._id }).lean().cursor()) {
      issues.push(...lighthouseIssues(result));
    }

    await repo.upsertIssues(auditId, issues);
    await Audit.updateOne({ _id: audit._id }, { $set: { issuesFinalized: true } });
  }

  await repo.cleanupScratch(auditId);

  const lhCounts = await repo.lighthouseCounts(auditId);
  const stats = await repo.crawlCounters(auditId);
  const final = {
    ...audit,
    status: 'completed',
    pagesCrawled: stats.attempted,
    pagesTotal: stats.attempted,
    lighthouseCompleted: lhCounts.completed,
    lighthouseFailed: lhCounts.failed,
    summaryCache: null,
  };
  const { audit: _view, ...summary } = await auditSummary(final);

  const done = await Audit.updateOne(
    { _id: audit._id, status: { $in: ['queued', 'running'] } },
    {
      $set: {
        status: 'completed',
        currentPhase: 'done',
        completedAt: new Date(),
        pagesCrawled: stats.attempted,
        pagesTotal: stats.attempted,
        'crawl.completed': crawl.completed,
        'crawl.stoppedBy': crawl.stoppedBy ?? null,
        lighthouseCompleted: lhCounts.completed,
        lighthouseFailed: lhCounts.failed,
        summaryCache: summary,
      },
    }
  );
  if (done.matchedCount === 0) {
    await markCancelled(auditId);
    return;
  }

  await settleTerminal({ ...audit, pagesCrawled: stats.attempted, status: 'completed' });
  await publishEvent(
    'audit.completed',
    {
      auditId: String(auditId),
      projectId: audit.projectId,
      status: 'completed',
      currentPhase: 'done',
      startUrl: audit.startUrl,
      pagesCrawled: stats.attempted,
      pagesTotal: stats.attempted,
      issuesFound: summary.issues.byType.reduce((n, r) => n + r.occurrences, 0),
      healthScore: summary.healthScore,
      crawlCompleted: crawl.completed,
      stoppedBy: crawl.stoppedBy ?? null,
      lighthouse: {
        total: audit.lighthouseTotal ?? 0,
        skipped: audit.lighthouseSkipped ?? 0,
        completed: lhCounts.completed,
        failed: lhCounts.failed,
      },
    },
    `${auditId}:audit.completed`
  );
}

// ── Main entry ────────────────────────────────────────────────────────────────

export async function runAudit(auditId, signal, _channel, config) {
  const audit = await loadAudit(auditId);

  if (['completed', 'failed', 'cancelled'].includes(audit.status)) {
    console.log(`[runAudit] ${auditId} already ${audit.status} — skipping`);
    return;
  }
  if (audit.status === 'cancelling') {
    await markCancelled(auditId);
    return;
  }

  try {
    await verifiedDomain(String(audit.ownerId),audit.projectId);
    if (audit.reportDays) {
      const limits = audit.trial ? byCode.site_audit.trial : byCode.site_audit.limits;
      const lh = audit.config.lighthouse;
      if (!audit.billingPending || audit.config.maxPages > limits.pagesPerAudit ||
          lh.mode !== 'sample' || lh.strategies.length !== 1 || !(lh.maxPages > 0 && lh.maxPages <= limits.lighthouseRuns)) {
        throw Error('Audit exceeds reserved limits.');
      }
    }
    const setup = await prepareAudit(audit, signal, config);
    checkCancelled(signal, auditId);

    const crawl = await runCrawlLoop(auditId, setup, signal, config);
    checkCancelled(signal, auditId);

    await runLighthousePhase(auditId, setup, signal, config);
    checkCancelled(signal, auditId);

    await finalizeAudit(auditId, crawl);
  } catch (err) {
    const fresh = await Audit.findById(auditId).lean();
    if (err.code === 'CANCELLED' || signal.aborted || fresh?.status === 'cancelling') {
      await markCancelled(auditId);
      return;
    }
    if (fresh) await markFailed(fresh, err.message);
    throw err;
  }
}
