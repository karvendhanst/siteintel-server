import { Audit, AuditFrontier } from '../../models/siteAudit.models.js';
import * as repo from '../../engine/audit/repo.js';
import { crawlPage } from '../../engine/audit/crawlPage.js';
import { createCrawlThrottle } from '../../engine/audit/crawlThrottle.js';
import { parseRobotsTxt } from '../../engine/audit/discovery.js';
import { publishEvent } from '../../messaging/rabbit.js';
import { runLighthousePhase, finalizeAudit, markCancelled } from './runAudit.js';
import { config } from '../../config/siteAudit.config.js';

export async function processCrawlBatch({
  auditId,
  batchId,
  workerId = `worker-${process.pid}`,
  signal,
  channel,
}) {
  const audit = await Audit.findById(auditId).lean();
  if (!audit || ['cancelled', 'failed', 'completed'].includes(audit.status)) {
    return { ok: false, reason: 'terminal_state' };
  }
  if (audit.status === 'cancelling') {
    await markCancelled(auditId);
    return { ok: false, reason: 'cancelled' };
  }

  const batchSize = audit.config?.batchSize ?? config.audit.batchSize ?? 25;
  const leaseDurationMs = config.audit.leaseDurationMs ?? 120_000;

  const claimedUrls = await repo.claimBatch({
    auditId,
    limit: batchSize,
    workerId,
    leaseDurationMs,
  });

  if (!claimedUrls.length) {
    await checkCrawlCompletion({ auditId, signal, channel });
    return { ok: true, processed: 0 };
  }

  const robots = parseRobotsTxt(audit.origin, audit.robotsTxt);
  const deadlineAt = Date.now() + (config.audit.maxDurationHours ?? 24) * 3_600_000;
  const throttle = createCrawlThrottle(
    deadlineAt,
    audit.throttleState ?? undefined,
    (state) => Audit.updateOne({ _id: auditId }, { $set: { throttleState: state } }),
    signal
  );

  const crawledPages = [];
  const failedUrls = [];
  const processedUrls = claimedUrls.map((r) => r.url);

  const heartbeat = setInterval(
    () => {
      repo
        .renewLease({
          auditId,
          urls: processedUrls,
          workerId,
          leaseDurationMs,
        })
        .catch(() => {});
    },
    Math.max(10_000, leaseDurationMs / 3)
  );

  try {
    for (const item of claimedUrls) {
      if (signal?.aborted) break;

      try {
        const page = await crawlPage(item.url, item.depth, item.inSitemap, throttle, signal);

        if (page) crawledPages.push(page);
      } catch (err) {
        console.error(
          `[site-audit-worker] Crawl failed for ${item.url}:`,
          err.stack || err.message
        );
        if (item.retryCount >= (config.audit.maxRetries ?? 3)) {
          failedUrls.push({ url: item.url, error: err });
        } else {
          // Will be reclaimed automatically upon lease expiration
        }
      }
    }

    if (signal?.aborted) {
      await markCancelled(auditId);
      return { ok: false, reason: 'cancelled' };
    }

    if (crawledPages.length > 0) {
      await repo.persistCrawledBatch({
        auditId,
        pages: crawledPages,
        origin: audit.origin,
        robots,
        streamLighthouse: false,
      });
    }

    if (failedUrls.length > 0) {
      for (const f of failedUrls) {
        await repo.markUrlsFailed({ auditId, urls: [f.url], error: f.error });
      }
    }

    const stats = await repo.crawlCounters(auditId);
    await publishEvent(
      'audit.progress',
      {
        auditId: String(auditId),
        projectId: audit.projectId,
        status: 'running',
        currentPhase: 'crawling',
        pagesCrawled: stats.attempted,
        pagesTotal: Math.min(stats.seen, audit.config.maxPages),
      },
      `${auditId}:audit.progress:${batchId || Date.now()}`
    );

    if (stats.pending > 0 && channel) {
      const JOBS_QUEUE = config.rabbitmq?.jobsQueue ?? 'site-audit.jobs';
      const batchesNeeded = Math.min(Math.ceil(stats.pending / batchSize), 4);
      for (let i = 0; i < batchesNeeded; i++) {
        channel.sendToQueue(
          JOBS_QUEUE,
          Buffer.from(
            JSON.stringify({
              type: 'audit.crawl.batch',
              auditId: String(auditId),
              batchId: `${Date.now()}-${i}`,
            })
          ),
          { persistent: true, contentType: 'application/json' }
        );
      }
    }

    await checkCrawlCompletion({ auditId, signal, channel });

    return { ok: true, processed: crawledPages.length };
  } finally {
    clearInterval(heartbeat);
  }
}

async function checkCrawlCompletion({ auditId, signal, channel }) {
  const remaining = await AuditFrontier.countDocuments({
    auditId,
    state: { $in: ['pending', 'leased'] },
  });

  if (remaining === 0) {
    const claimed = await Audit.findOneAndUpdate(
      {
        _id: auditId,
        currentPhase: 'crawling',
        status: 'running',
      },
      {
        $set: { currentPhase: 'lighthouse' },
      },
      { returnDocument: 'after' }
    );

    if (claimed && channel) {
      const JOBS_QUEUE = config.rabbitmq?.jobsQueue ?? 'site-audit.jobs';
      channel.sendToQueue(
        JOBS_QUEUE,
        Buffer.from(JSON.stringify({ type: 'audit.lighthouse', auditId: String(auditId) })),
        { persistent: true, contentType: 'application/json' }
      );
    }
  }
}

export async function processLighthouseJob({ auditId, signal, channel }) {
  const audit = await Audit.findById(auditId).lean();
  if (!audit || ['cancelled', 'failed', 'completed'].includes(audit.status)) return;
  if (audit.status === 'cancelling') {
    await markCancelled(auditId);
    return;
  }

  const setup = {
    maxPages: audit.config.maxPages,
    lighthouse: audit.config.lighthouse,
    deadlineAt: Date.now() + 3600_000,
  };

  await runLighthousePhase(auditId, setup, signal, config);

  if (signal?.aborted) {
    await markCancelled(auditId);
    return;
  }

  // Transition to finalize
  if (channel) {
    const JOBS_QUEUE = config.rabbitmq?.jobsQueue ?? 'site-audit.jobs';
    channel.sendToQueue(
      JOBS_QUEUE,
      Buffer.from(JSON.stringify({ type: 'audit.finalize', auditId: String(auditId) })),
      { persistent: true, contentType: 'application/json' }
    );
  }
}

export async function processFinalizeJob({ auditId }) {
  const audit = await Audit.findById(auditId).lean();
  if (!audit || ['cancelled', 'failed', 'completed'].includes(audit.status)) return;
  if (audit.status === 'cancelling') {
    await markCancelled(auditId);
    return;
  }

  const claimed = await Audit.findOneAndUpdate(
    { _id: auditId, status: { $in: ['queued', 'running'] }, currentPhase: { $ne: 'done' } },
    { $set: { currentPhase: 'finalizing' } },
    { returnDocument: 'after' }
  );

  if (claimed) {
    await finalizeAudit(auditId, { completed: true, stoppedBy: null });
  }
}
