import { config } from '../../config/siteAudit.config.js';
import { sha256Hex } from '../lib/hash.js';
import { classifyFetch } from './classifyFetch.js';
import { MAX_HTML_BYTES, readTextUpTo } from './httpBody.js';
import { analyzeHtml } from './pageAnalyzer.js';
import { safeFetch } from './urlPolicy.js';
import { normalizeUrl } from './urlUtils.js';

function parseLinkHeaderCanonical(linkHeader, pageUrl) {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(',')) {
    const match = part.match(/<([^>]+)>\s*;([^]*)/);
    if (match && /rel\s*=\s*"?canonical"?/i.test(match[2]))
      return normalizeUrl(match[1].trim(), pageUrl);
  }
  return null;
}

async function fetchPage(url, throttle, signal) {
  for (let attempt = 1; ; attempt++) {
    if (!(await throttle.ready())) return null;
    const startedAt = Date.now();
    const timeout = AbortSignal.timeout(config.audit.pageTimeoutMs);
    const response = await safeFetch(url, {
      headers: { Accept: 'text/html,application/xhtml+xml' },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response || !response.headers) {
      throw new Error(`Invalid HTTP response for ${url}`);
    }
    const result = { response, responseTimeMs: Date.now() - startedAt };
    if (response.status !== 429) {
      await throttle.recovered(url);
      return result;
    }
    const retry = await throttle.backoff(url, response.headers.get('retry-after'));
    if (!retry) return result;
    await response.body?.cancel();
  }
}

function emptyPageResult(input) {
  return {
    url: input.url,
    statusCode: input.statusCode,
    fetchClass: input.fetchClass,
    redirectUrl: input.redirectUrl ?? null,
    contentType: input.contentType ?? null,
    title: '',
    metaDescription: '',
    canonicalUrl: null,
    robotsMeta: null,
    xRobotsTag: input.xRobotsTag ?? null,
    headerCanonicalUrl: input.headerCanonicalUrl ?? null,
    ogTitle: null,
    ogDescription: null,
    ogImage: null,
    h1Count: 0,
    h2Count: 0,
    h3Count: 0,
    h4Count: 0,
    h5Count: 0,
    h6Count: 0,
    headingOrder: [],
    wordCount: 0,
    contentHash: null,
    isHtml: false,
    javascriptShell: false,
    imagesTotal: 0,
    imagesMissingAlt: 0,
    images: [],
    links: [],
    hasStructuredData: false,
    hreflangTags: [],
    isIndexable: false,
    responseTimeMs: input.responseTimeMs,
    crawlDepth: input.crawlDepth,
    inSitemap: input.inSitemap,
  };
}

export async function crawlPage(url, crawlDepth, inSitemap, throttle, signal) {
  const startTime = Date.now();
  try {
    const fetched = await fetchPage(url, throttle, signal);
    if (!fetched) return null;
    const { response, responseTimeMs } = fetched;
    const statusCode = response.status;
    const header = (name) => response.headers?.get?.(name) ?? null;
    const xRobotsTag = header('x-robots-tag');
    const headerCanonicalUrl = parseLinkHeaderCanonical(header('link'), url);
    const contentType = header('content-type') ?? '';
    const base = {
      url,
      statusCode,
      responseTimeMs,
      xRobotsTag,
      headerCanonicalUrl,
      crawlDepth,
      inSitemap,
      contentType,
    };

    if (statusCode >= 300 && statusCode < 400) {
      const location = header('location');
      await response.body?.cancel();
      return emptyPageResult({
        ...base,
        fetchClass: 'ok',
        redirectUrl: location ? normalizeUrl(location, url) : null,
      });
    }

    const isHtml = contentType.includes('text/html') || contentType.includes('application/xhtml');
    const body = isHtml ? await readTextUpTo(response, MAX_HTML_BYTES) : '';
    if (!isHtml) await response.body?.cancel();
    const fetchClass = classifyFetch(
      statusCode,
      Boolean(header('cf-mitigated')),
      body.slice(0, 4_000)
    );

    if (!isHtml || fetchClass !== 'ok' || statusCode >= 400) {
      return emptyPageResult({ ...base, fetchClass });
    }

    const analysis = analyzeHtml(body, url);
    const robotsDirectives = [analysis.robotsMeta, xRobotsTag]
      .filter(Boolean)
      .join(',')
      .toLowerCase();
    const headingCount = (level) => analysis.headingOrder.filter((h) => h === level).length;

    return {
      ...emptyPageResult({ ...base, fetchClass }),
      title: analysis.title,
      metaDescription: analysis.metaDescription,
      canonicalUrl: analysis.canonical
        ? (normalizeUrl(analysis.canonical, url) ?? analysis.canonical)
        : null,
      robotsMeta: analysis.robotsMeta,
      ogTitle: analysis.ogTitle,
      ogDescription: analysis.ogDescription,
      ogImage: analysis.ogImage,
      h1Count: analysis.h1s.filter((h) => h.length > 0).length,
      h2Count: headingCount(2),
      h3Count: headingCount(3),
      h4Count: headingCount(4),
      h5Count: headingCount(5),
      h6Count: headingCount(6),
      headingOrder: analysis.headingOrder,
      wordCount: analysis.wordCount,
      contentHash:
        analysis.bodyText && !analysis.javascriptShell ? sha256Hex(analysis.bodyText) : null,
      isHtml: true,
      javascriptShell: analysis.javascriptShell,
      imagesTotal: analysis.images.length,
      imagesMissingAlt: analysis.images.filter((img) => img.alt === null).length,
      images: analysis.images,
      links: analysis.links,
      hasStructuredData: analysis.hasStructuredData,
      hreflangTags: analysis.hreflangTags,
      isIndexable: !robotsDirectives.includes('noindex'),
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    console.warn(`crawl failed for ${url}: ${error.message}`);
    return emptyPageResult({
      url,
      statusCode: 0,
      fetchClass: 'error',
      responseTimeMs: Date.now() - startTime,
      crawlDepth,
      inSitemap,
    });
  }
}
