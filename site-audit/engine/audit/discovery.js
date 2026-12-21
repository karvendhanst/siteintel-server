import robotsParser from 'robots-parser';
import { XMLParser } from 'fast-xml-parser';
import { config } from '../../config/siteAudit.config.js';
import { createRateLimitWait } from './crawlThrottle.js';
import { readBodyCapped } from './httpBody.js';
import { isCrawlableUrl, safeFetch } from './urlPolicy.js';
import { isSameOrigin, normalizeUrl } from './urlUtils.js';

const SITEMAP_FETCH_TIMEOUT_MS = 15_000;
const MAX_ROBOTS_TXT_BYTES = 500 * 1024;
const MAX_SITEMAP_DEPTH = 3;
const MAX_SITEMAP_DOCS = 300;
const SITEMAP_CONCURRENCY = 5;
const SITEMAP_RETRIES = 1;
const MAX_SITEMAP_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECT_HOPS = 5;

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  isArray: (name) => name === 'sitemap' || name === 'url',
});

async function fetchFollowingRedirects(url, timeoutMs, signal) {
  const deadline = Date.now() + timeoutMs;
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    const timeout = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
    const response = await safeFetch(current, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response.status < 300 || response.status >= 400) return { response, finalUrl: current };
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location) return null;
    let next;
    try {
      next = new URL(location, current).toString();
    } catch {
      return null;
    }
    if (!isCrawlableUrl(next)) return null;
    current = next;
  }
  return null;
}

async function fetchRobotsTxtText(origin, waitForRateLimit, signal) {
  try {
    const fetchRobots = () => fetchFollowingRedirects(`${origin}/robots.txt`, 10_000, signal);
    let fetched = await fetchRobots();
    if (fetched?.response.status === 429 && (await waitForRateLimit(fetched.response))) {
      fetched = await fetchRobots();
    }
    if (!fetched?.response.ok) {
      await fetched?.response.body?.cancel();
      return null;
    }
    return (await fetched.response.text()).slice(0, MAX_ROBOTS_TXT_BYTES);
  } catch (error) {
    console.warn('robots.txt fetch failed:', error.message);
    return null;
  }
}

export function parseRobotsTxt(origin, text) {
  if (text === null || text === undefined) return { isAllowed: () => true, sitemapUrls: [] };
  const robots = robotsParser(`${origin}/robots.txt`, text);
  const agent = config.audit.userAgent.split('/')[0];
  return {
    isAllowed: (url) => robots.isAllowed(url, agent) ?? true,
    sitemapUrls: robots.getSitemaps(),
  };
}

function looksLikeSitemap(contentType, body) {
  if (contentType?.toLowerCase().includes('xml')) return true;
  const trimmed = body.trimStart().toLowerCase();
  return (
    trimmed.startsWith('<?xml') ||
    trimmed.startsWith('<urlset') ||
    trimmed.startsWith('<sitemapindex')
  );
}

function locations(entries) {
  if (!entries) return [];
  return (Array.isArray(entries) ? entries : [entries])
    .map((entry) =>
      entry && typeof entry === 'object' && typeof entry.loc === 'string' ? entry.loc : null
    )
    .filter(Boolean);
}

async function fetchSitemapDocument(sitemapUrl, waitForRateLimit, signal) {
  const empty = { nestedSitemaps: [], pageUrls: [] };
  const normalized = normalizeUrl(sitemapUrl);
  if (!normalized) return empty;
  for (let attempt = 0; attempt <= SITEMAP_RETRIES; attempt++) {
    if (signal?.aborted) return empty;
    try {
      const fetched = await fetchFollowingRedirects(normalized, SITEMAP_FETCH_TIMEOUT_MS, signal);
      if (!fetched) return empty;
      const { response } = fetched;
      const finalUrl = normalizeUrl(fetched.finalUrl, normalized);
      if (!finalUrl || !isSameOrigin(finalUrl, normalized)) {
        await response.body?.cancel();
        return empty;
      }
      if (
        response.status === 429 &&
        attempt < SITEMAP_RETRIES &&
        (await waitForRateLimit(response))
      )
        continue;
      if (!response.ok) {
        await response.body?.cancel();
        return empty;
      }
      const body = await readBodyCapped(response, MAX_SITEMAP_BYTES);
      if (body === null || !looksLikeSitemap(response.headers.get('content-type'), body))
        return empty;
      const parsed = xmlParser.parse(body);
      const toUrls = (entries) =>
        locations(entries)
          .map((loc) => normalizeUrl(loc, finalUrl))
          .filter(Boolean);
      return {
        nestedSitemaps: toUrls(parsed?.sitemapindex?.sitemap),
        pageUrls: toUrls(parsed?.urlset?.url),
      };
    } catch (error) {
      if (error?.name !== 'TimeoutError' || attempt === SITEMAP_RETRIES) return empty;
    }
  }
  return empty;
}

export async function discoverUrls(origin, maxPages, signal) {
  const waitForRateLimit = createRateLimitWait();
  const robotsText = await fetchRobotsTxtText(origin, waitForRateLimit, signal);
  const robots = parseRobotsTxt(origin, robotsText);

  const sources = new Set(robots.sitemapUrls);
  sources.add(`${origin}/sitemap.xml`);
  const maxDiscovered = Math.min(Math.max(maxPages * 20, 500), 200_000);
  const allUrls = new Set();
  const queue = Array.from(sources)
    .map((url) => normalizeUrl(url, origin))
    .filter((url) => url && isSameOrigin(url, origin))
    .map((url) => ({ url, depth: MAX_SITEMAP_DEPTH }));
  const seenDocs = new Set();
  let fetchedDocs = 0;

  while (
    queue.length > 0 &&
    allUrls.size < maxDiscovered &&
    fetchedDocs < MAX_SITEMAP_DOCS &&
    !signal?.aborted
  ) {
    const batch = queue.splice(0, SITEMAP_CONCURRENCY);
    await Promise.all(
      batch.map(async ({ url, depth }) => {
        if (depth <= 0 || seenDocs.has(url)) return;
        seenDocs.add(url);
        fetchedDocs += 1;
        const result = await fetchSitemapDocument(url, waitForRateLimit, signal);
        for (const pageUrl of result.pageUrls) {
          if (allUrls.size >= maxDiscovered) break;
          if (isSameOrigin(pageUrl, origin)) allUrls.add(pageUrl);
        }
        if (depth <= 1) return;
        for (const nested of result.nestedSitemaps) {
          if (isSameOrigin(nested, origin) && !seenDocs.has(nested))
            queue.push({ url: nested, depth: depth - 1 });
        }
      })
    );
  }
  return { urls: Array.from(allUrls), robotsText };
}
