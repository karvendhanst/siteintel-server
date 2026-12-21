export const ISSUE_TYPES = {
  'blocked-page': {
    severity: 'critical',
    title: 'Crawler was blocked',
    explanation:
      'The site returned a bot challenge or access denial (e.g. a WAF challenge or a 403) instead of the page. The page could not be audited, and search engine crawlers may face similar friction.',
    howToFix:
      "Allowlist the audit crawler's user agent (AUDIT_USER_AGENT) or its egress IPs in your WAF / bot-protection rules, then re-run the audit.",
  },
  'javascript-rendering-suspected': {
    severity: 'warning',
    title: 'Content may require JavaScript',
    explanation:
      "The page's HTML contains a JavaScript app container with very little readable content and no headings, links, or images. Content checks were skipped because this HTML may not represent the complete page.",
    howToFix:
      'Serve important content and navigation in the initial HTML using server-side rendering or prerendering. The Lighthouse run for this page (if enabled) shows the rendered result.',
  },
  'rate-limited-page': {
    severity: 'warning',
    title: 'Rate limited (429)',
    explanation:
      "The server answered 429 Too Many Requests, so this page could not be audited. The crawler paused for the server's Retry-After and tried once more before moving on.",
    howToFix:
      'Raise the rate limit for the audit crawler, or allowlist its user agent in your rate-limiting rules. Re-running with a larger AUDIT_REQUEST_INTERVAL_MS also helps.',
  },
  'crawl-rate-limited': {
    severity: 'warning',
    title: 'Crawl stopped early: rate limit',
    explanation:
      'The site refused several pages in a row with 429 Too Many Requests, or kept the crawler waiting too long, so the crawl stopped. This report is incomplete.',
    howToFix: "Re-run after the site's rate limit resets, or allowlist the audit crawler.",
  },
  'crawl-time-limit': {
    severity: 'warning',
    title: 'Crawl stopped early: time limit',
    explanation:
      'The crawl reached its maximum duration (AUDIT_MAX_DURATION_HOURS) and stopped. This report is incomplete; URLs not fetched are not recorded as broken.',
    howToFix: 'Re-run with a lower page limit, or raise AUDIT_MAX_DURATION_HOURS.',
  },
  'start-url-blocked-by-robots': {
    severity: 'critical',
    title: 'Start URL is blocked by robots.txt',
    explanation:
      'robots.txt disallows the start URL for the audit crawler, so the crawl could not begin there. Search engines that obey the same rule cannot crawl it either.',
    howToFix:
      'If the page should be crawled, remove the matching Disallow rule from robots.txt (or add an Allow rule), then re-run the audit.',
  },
  'server-error': {
    severity: 'critical',
    title: 'Server error (5xx)',
    explanation:
      'The page returned a 5xx server error. Search engines that repeatedly see server errors crawl the site less and may drop the page from the index.',
    howToFix:
      'Check the server logs for this URL and fix the underlying error. If the page is gone, return a 404/410 or redirect it instead.',
  },
  'broken-internal-link': {
    severity: 'critical',
    title: 'Broken internal link',
    explanation:
      'This page links to an internal URL that returns an error status (4xx/5xx). Broken links waste crawl budget, leak link equity, and frustrate users.',
    howToFix:
      'Update the link to the correct live URL, or remove it. If the target moved, link directly to the new URL rather than relying on a redirect.',
  },
  'missing-title': {
    severity: 'critical',
    title: 'Missing title tag',
    explanation:
      'The page has no <title>. The title is the strongest on-page relevance signal and the headline shown in search results.',
    howToFix: 'Add a unique, descriptive <title> of roughly 50–60 characters.',
  },
  'broken-page': {
    severity: 'warning',
    title: 'Page returns an error (4xx)',
    explanation:
      'This crawled URL returned a client error (e.g. 404). If it is referenced from your sitemap or other pages, crawlers keep wasting requests on it.',
    howToFix:
      'Restore the page, or remove it from the sitemap and internal links and consider a 301 redirect to the closest live page.',
  },
  'duplicate-title': {
    severity: 'warning',
    title: 'Duplicate title',
    explanation:
      'Multiple pages share the same title tag, so they compete with each other and are harder to tell apart in search results.',
    howToFix:
      'Write a unique title for each page; include the distinguishing attribute in templates.',
  },
  'duplicate-meta-description': {
    severity: 'warning',
    title: 'Duplicate meta description',
    explanation:
      'Multiple pages share the same meta description, so search results show identical snippets.',
    howToFix: 'Write a unique meta description per page, or remove the duplicated one.',
  },
  'duplicate-content': {
    severity: 'warning',
    title: 'Duplicate page content',
    explanation:
      'Two or more URLs serve identical visible text. Search engines index one version and split ranking signals across the duplicates.',
    howToFix:
      'Pick the canonical URL, add rel=canonical from the others, and 301-redirect duplicates where possible (trailing slashes, parameters, http/https, www variants).',
  },
  'missing-meta-description': {
    severity: 'warning',
    title: 'Missing meta description',
    explanation:
      'The page has no meta description; search engines will assemble a snippet from page text.',
    howToFix: 'Add a meta description of roughly 70–160 characters that summarizes the page.',
  },
  'missing-h1': {
    severity: 'warning',
    title: 'Missing H1 heading',
    explanation: 'The page has no H1, which weakens topical clarity for users and search engines.',
    howToFix: "Add a single H1 that states the page's main topic.",
  },
  'multiple-h1': {
    severity: 'warning',
    title: 'Multiple H1 headings',
    explanation:
      'More than one H1 dilutes the main-topic signal and usually indicates a templating mistake.',
    howToFix: 'Keep one H1 for the main heading; demote the others to H2/H3.',
  },
  'redirect-chain': {
    severity: 'warning',
    title: 'Redirect chain',
    explanation:
      'Reaching the final page requires two or more consecutive redirects. Each hop adds latency, leaks link equity, and burns crawl budget.',
    howToFix: 'Point the first URL (and internal links) directly at the final destination.',
  },
  'redirect-loop': {
    severity: 'warning',
    title: 'Redirect loop',
    explanation: 'This redirect eventually points back to itself, so the URL never resolves.',
    howToFix: 'Break the cycle so the chain terminates at a real 200 page.',
  },
  'canonical-conflict': {
    severity: 'warning',
    title: 'Conflicting canonical signals',
    explanation:
      'The HTML <link rel=canonical> and the HTTP Link header declare different canonical URLs. Search engines may ignore both.',
    howToFix: 'Declare one canonical URL in exactly one place.',
  },
  'thin-content': {
    severity: 'warning',
    title: 'Thin content',
    explanation: 'The page has very little visible text (under 150 words). Thin pages rarely rank.',
    howToFix:
      'Expand the page with useful content, noindex it, or consolidate it into a stronger page.',
  },
  'images-missing-alt': {
    severity: 'warning',
    title: 'Images missing alt text',
    explanation: 'One or more images lack alt attributes, hurting accessibility and image search.',
    howToFix: 'Add descriptive alt text; use alt="" only for purely decorative images.',
  },
  'orphan-page': {
    severity: 'warning',
    title: 'Orphan page',
    explanation:
      'No crawled page links to this URL; it was only discoverable via the sitemap. Orphans get little crawl attention and no internal link equity.',
    howToFix: 'Link to this page from relevant pages, or remove it from the sitemap.',
  },
  'no-outgoing-links': {
    severity: 'warning',
    title: 'Page has no outgoing links',
    explanation:
      'The page contains no links at all: a dead end for crawlers, users and link equity.',
    howToFix: 'Add links to related pages, the parent category, or the homepage.',
  },
  'title-too-long': {
    severity: 'info',
    title: 'Title too long',
    explanation: 'The title exceeds ~60 characters and will be truncated in search results.',
    howToFix: 'Shorten the title to roughly 50–60 characters, front-loading key words.',
  },
  'title-too-short': {
    severity: 'info',
    title: 'Title too short',
    explanation: 'The title is under ~10 characters, usually too generic to attract clicks.',
    howToFix: 'Expand the title into a descriptive phrase of roughly 30–60 characters.',
  },
  'meta-description-too-long': {
    severity: 'info',
    title: 'Meta description too long',
    explanation: 'The meta description exceeds ~160 characters and will be truncated.',
    howToFix: 'Trim it to roughly 70–160 characters.',
  },
  'meta-description-too-short': {
    severity: 'info',
    title: 'Meta description too short',
    explanation: 'The meta description is under ~70 characters and wastes snippet space.',
    howToFix: 'Expand it to roughly 70–160 characters.',
  },
  'heading-order-skip': {
    severity: 'info',
    title: 'Heading levels skip',
    explanation: 'The heading hierarchy skips levels (e.g. H4 directly after H2).',
    howToFix: 'Make headings descend one level at a time (H1 → H2 → H3).',
  },
  'slow-response': {
    severity: 'info',
    title: 'Slow server response',
    explanation:
      'The HTML response took over 1.5 seconds, which drags down every downstream performance metric.',
    howToFix: 'Investigate server/database time and caching for this route.',
  },
  'noindex-page': {
    severity: 'info',
    title: 'Page is noindex',
    explanation:
      'The page asks search engines not to index it (robots meta or X-Robots-Tag). Often intentional.',
    howToFix: 'If this page should rank, remove the noindex directive.',
  },
  'canonicalized-page': {
    severity: 'info',
    title: 'Canonicalized to another URL',
    explanation:
      'The page declares a different URL as its canonical, so that URL is indexed instead.',
    howToFix: 'If this page should rank on its own, set its canonical to itself.',
  },
  'deep-page': {
    severity: 'info',
    title: 'Page is deep in the site structure',
    explanation: 'The page is 5+ clicks from the homepage, so it is crawled less often.',
    howToFix: 'Link to it from higher-level pages (hubs, categories, navigation).',
  },

  // ----- Lighthouse (self-hosted) -----
  'lighthouse-poor-performance': {
    severity: 'warning',
    title: 'Poor Lighthouse performance score',
    explanation: "Lighthouse scored this page's performance below 50 (red band).",
    howToFix:
      "Open the page's Lighthouse report and work through the listed opportunities, largest savings first.",
  },
  'lighthouse-slow-lcp': {
    severity: 'warning',
    title: 'Slow Largest Contentful Paint',
    explanation:
      "Lab LCP is over 4 seconds (Core Web Vitals 'poor' threshold). The main content appears late.",
    howToFix:
      'Optimize the LCP element: preload it, compress/resize images, cut render-blocking CSS/JS, improve TTFB.',
  },
  'lighthouse-layout-shift': {
    severity: 'warning',
    title: 'High Cumulative Layout Shift',
    explanation:
      "CLS is above 0.25 (Core Web Vitals 'poor' threshold): content jumps while loading.",
    howToFix:
      'Reserve space for images, ads and embeds (width/height or aspect-ratio); avoid inserting content above existing content.',
  },
  'lighthouse-high-blocking-time': {
    severity: 'warning',
    title: 'High Total Blocking Time',
    explanation:
      'TBT is above 600 ms: the main thread is blocked by long JavaScript tasks, hurting interactivity (INP).',
    howToFix:
      'Split long tasks, defer non-critical JavaScript, and remove unused code and third-party scripts.',
  },
  'lighthouse-low-accessibility': {
    severity: 'warning',
    title: 'Low Lighthouse accessibility score',
    explanation: 'Lighthouse scored accessibility below 80.',
    howToFix: "Fix the failing accessibility audits listed in the page's Lighthouse findings.",
  },
  'lighthouse-low-seo': {
    severity: 'warning',
    title: 'Low Lighthouse SEO score',
    explanation: 'Lighthouse scored SEO basics below 80.',
    howToFix: "Fix the failing SEO audits listed in the page's Lighthouse findings.",
  },
  'lighthouse-run-failed': {
    severity: 'info',
    title: 'Lighthouse could not test the page',
    explanation:
      'Chrome could not load or measure this page (timeout, error page, or a non-HTML response).',
    howToFix:
      'Open the URL in a browser to confirm it loads; check the stored error message for details.',
  },
};

export const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 };

export function getIssueDescriptor(issueType) {
  return ISSUE_TYPES[issueType] ?? null;
}

export function severityOf(issueType) {
  return ISSUE_TYPES[issueType]?.severity ?? 'info';
}
