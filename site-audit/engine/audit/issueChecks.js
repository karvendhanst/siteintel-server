const TITLE_MAX_CHARS = 60;
const TITLE_MIN_CHARS = 10;
const META_DESCRIPTION_MAX_CHARS = 160;
const META_DESCRIPTION_MIN_CHARS = 70;
const THIN_CONTENT_WORDS = 150;
const SLOW_RESPONSE_MS = 1500;
const DEEP_PAGE_DEPTH = 5;
const MAX_FLAGGED_TEXT_CHARS = 100;
const DUPLICATE_GROUP_SAMPLE = 3;

const truncate = (text) =>
  text.length > MAX_FLAGGED_TEXT_CHARS ? `${text.slice(0, MAX_FLAGGED_TEXT_CHARS)}…` : text;

function hasHeadingLevelSkip(headingOrder) {
  for (let i = 1; i < headingOrder.length; i++) {
    if (headingOrder[i] > headingOrder[i - 1] + 1) return true;
  }
  return false;
}

export function runPageReporters(page) {
  const issues = [];
  const report = (issueType, details) =>
    issues.push({ issueType, pageId: page.id, pageUrl: page.url, details });

  if (page.fetchClass === 'blocked') {
    report('blocked-page', { statusCode: page.statusCode });
    return issues;
  }
  if (page.fetchClass === 'rate_limited') {
    report('rate-limited-page', { statusCode: page.statusCode });
    return issues;
  }
  if (page.fetchClass === 'error') return issues;
  if (page.statusCode >= 500) {
    report('server-error', { statusCode: page.statusCode });
    return issues;
  }
  if (page.statusCode >= 400) {
    report('broken-page', { statusCode: page.statusCode });
    return issues;
  }
  if (page.statusCode >= 300) return issues;

  if (page.responseTimeMs > SLOW_RESPONSE_MS) {
    report('slow-response', { responseTimeMs: page.responseTimeMs });
  }
  if (!page.isHtml) return issues;

  if (!page.isIndexable) {
    report('noindex-page', { robotsMeta: page.robotsMeta, xRobotsTag: page.xRobotsTag });
  }
  if (
    page.canonicalUrl &&
    page.headerCanonicalUrl &&
    page.canonicalUrl !== page.headerCanonicalUrl
  ) {
    report('canonical-conflict', {
      htmlCanonical: page.canonicalUrl,
      headerCanonical: page.headerCanonicalUrl,
    });
  }
  const effectiveCanonical = page.canonicalUrl ?? page.headerCanonicalUrl;
  if (effectiveCanonical && effectiveCanonical !== page.url) {
    report('canonicalized-page', { canonicalUrl: effectiveCanonical });
  }
  if (page.crawlDepth !== null && page.crawlDepth >= DEEP_PAGE_DEPTH) {
    report('deep-page', { crawlDepth: page.crawlDepth });
  }

  if (page.javascriptShell) {
    report('javascript-rendering-suspected', { wordCount: page.wordCount });
    return issues;
  }

  if (!page.title || !page.title.trim()) report('missing-title');
  else if (page.title.length > TITLE_MAX_CHARS)
    report('title-too-long', {
      length: page.title.length,
      max: TITLE_MAX_CHARS,
      title: truncate(page.title),
    });
  else if (page.title.length < TITLE_MIN_CHARS)
    report('title-too-short', {
      length: page.title.length,
      min: TITLE_MIN_CHARS,
      title: page.title,
    });

  if (!page.metaDescription || !page.metaDescription.trim()) report('missing-meta-description');
  else if (page.metaDescription.length > META_DESCRIPTION_MAX_CHARS)
    report('meta-description-too-long', {
      length: page.metaDescription.length,
      max: META_DESCRIPTION_MAX_CHARS,
      description: truncate(page.metaDescription),
    });
  else if (page.metaDescription.length < META_DESCRIPTION_MIN_CHARS)
    report('meta-description-too-short', {
      length: page.metaDescription.length,
      min: META_DESCRIPTION_MIN_CHARS,
      description: page.metaDescription,
    });

  if (page.h1Count === 0) report('missing-h1');
  else if (page.h1Count > 1) report('multiple-h1', { h1Count: page.h1Count });
  if (hasHeadingLevelSkip(page.headingOrder)) report('heading-order-skip');

  if (page.isIndexable && page.wordCount < THIN_CONTENT_WORDS) {
    report('thin-content', { wordCount: page.wordCount });
  }
  if (page.imagesMissingAlt > 0) {
    report('images-missing-alt', {
      imagesMissingAlt: page.imagesMissingAlt,
      imagesTotal: page.imagesTotal,
      samples: page.images
        .filter((img) => img.alt === null)
        .slice(0, 5)
        .map((img) => img.src),
    });
  }
  if (page.isIndexable && page.links.length === 0) report('no-outgoing-links');
  return issues;
}

function isDuplicateCandidate(page) {
  const okPage =
    page.fetchClass === 'ok' &&
    page.statusCode !== null &&
    page.statusCode >= 200 &&
    page.statusCode < 300;
  if (!okPage || !page.isIndexable) return false;
  const effectiveCanonical = page.canonicalUrl ?? page.headerCanonicalUrl;
  return !effectiveCanonical || effectiveCanonical === page.url;
}

export function findDuplicates(pages) {
  const candidates = pages.filter(isDuplicateCandidate);
  const issues = [];
  const emitGroups = (keyOf, issueType) => {
    const groups = new Map();
    for (const page of candidates) {
      const key = keyOf(page);
      if (!key) continue;
      const group = groups.get(key);
      if (group) group.push(page);
      else groups.set(key, [page]);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      for (const page of group) {
        issues.push({
          issueType,
          pageId: page._id,
          pageUrl: page.url,
          details: {
            groupSize: group.length,
            otherUrls: group
              .filter((other) => other._id !== page._id)
              .slice(0, DUPLICATE_GROUP_SAMPLE)
              .map((other) => other.url),
          },
        });
      }
    }
  };
  emitGroups((page) => page.title || null, 'duplicate-title');
  emitGroups((page) => page.metaDescription || null, 'duplicate-meta-description');
  emitGroups((page) => (page.wordCount > 0 ? page.contentHash : null), 'duplicate-content');
  return issues;
}

export function findRedirectChainsAndLoops(pages) {
  const redirects = new Map();
  for (const page of pages) {
    if (page.statusCode >= 300 && page.statusCode < 400 && page.redirectUrl) {
      redirects.set(page.url, page);
    }
  }
  const redirectTargets = new Set(Array.from(redirects.values(), (page) => page.redirectUrl));
  const issues = [];
  const walked = new Set();

  for (const [url, head] of redirects) {
    if (redirectTargets.has(url)) continue;
    const hops = [url];
    const seen = new Set(hops);
    walked.add(url);
    let current = head.redirectUrl;
    let isLoop = false;
    while (current) {
      if (seen.has(current)) {
        isLoop = true;
        hops.push(current);
        break;
      }
      hops.push(current);
      seen.add(current);
      if (redirects.has(current)) walked.add(current);
      current = redirects.get(current)?.redirectUrl ?? null;
    }
    if (isLoop) {
      issues.push({
        issueType: 'redirect-loop',
        pageId: head._id,
        pageUrl: url,
        details: { hops },
      });
    } else if (hops.length > 2) {
      issues.push({
        issueType: 'redirect-chain',
        pageId: head._id,
        pageUrl: url,
        details: { hops, finalUrl: hops[hops.length - 1] },
      });
    }
  }

  for (const [url, page] of redirects) {
    if (walked.has(url)) continue;
    const cycle = [];
    let current = url;
    while (current && !walked.has(current)) {
      walked.add(current);
      cycle.push(current);
      current = redirects.get(current)?.redirectUrl ?? null;
    }
    issues.push({
      issueType: 'redirect-loop',
      pageId: page._id,
      pageUrl: url,
      details: { hops: [...cycle, url] },
    });
  }
  return issues;
}

const LH_POOR_PERFORMANCE = 50;
const LH_POOR_LCP_MS = 4000;
const LH_POOR_CLS = 0.25;
const LH_POOR_TBT_MS = 600;
const LH_LOW_ACCESSIBILITY = 80;
const LH_LOW_SEO = 80;

export function lighthouseIssues(result) {
  const issues = [];
  const report = (issueType, details) =>
    issues.push({
      issueType,
      pageId: result.pageId,
      pageUrl: result.url,
      dedupeKey: result.strategy,
      details: { strategy: result.strategy, lighthouseResultId: result._id, ...details },
    });

  if (result.errorMessage || result.runtimeError) {
    report('lighthouse-run-failed', { error: result.runtimeError ?? result.errorMessage });
    return issues;
  }
  if (result.performanceScore != null && result.performanceScore < LH_POOR_PERFORMANCE)
    report('lighthouse-poor-performance', { score: result.performanceScore });
  if (result.lcpMs != null && result.lcpMs > LH_POOR_LCP_MS)
    report('lighthouse-slow-lcp', { lcpMs: Math.round(result.lcpMs) });
  if (result.cls != null && result.cls > LH_POOR_CLS)
    report('lighthouse-layout-shift', { cls: Number(result.cls.toFixed(3)) });
  if (result.tbtMs != null && result.tbtMs > LH_POOR_TBT_MS)
    report('lighthouse-high-blocking-time', { tbtMs: Math.round(result.tbtMs) });
  if (result.accessibilityScore != null && result.accessibilityScore < LH_LOW_ACCESSIBILITY)
    report('lighthouse-low-accessibility', { score: result.accessibilityScore });
  if (result.seoScore != null && result.seoScore < LH_LOW_SEO)
    report('lighthouse-low-seo', { score: result.seoScore });
  return issues;
}
