import { Parser } from 'htmlparser2';
import { isSameOrigin, normalizeUrl } from './urlUtils.js';

const SKIPPED_LINK_PROTOCOLS = /^(javascript:|mailto:|tel:|#)/;
const NON_CONTENT_TAGS = new Set(['script', 'style', 'noscript', 'svg']);
const HEADING_LEVELS = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 };
const MAX_ANCHOR_CHARS = 200;
const MAX_EXTRACTED_LINKS = 1_000;
const MAX_EXTRACTED_IMAGES = 1_000;
const APP_ROOT_IDS = new Set(['root', 'app', '__next', '__nuxt']);
const BLOCK_TAGS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'br',
  'caption',
  'dd',
  'details',
  'dialog',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'summary',
  'table',
  'td',
  'th',
  'tr',
  'ul',
]);

const SPACELESS_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const wordSegmenter = new Intl.Segmenter(undefined, { granularity: 'word' });

function countWords(text) {
  let count = 0;
  for (const token of text.split(/\s+/)) {
    if (!token) continue;
    if (!SPACELESS_SCRIPT.test(token)) {
      count += 1;
      continue;
    }
    for (const segment of wordSegmenter.segment(token)) {
      if (segment.isWordLike) count += 1;
    }
  }
  return count;
}

export function analyzeHtml(html, pageUrl) {
  let title = null;
  let titleDepth = 0;
  let titleDone = false;
  let noscriptDepth = 0;
  let metaDescription = null;
  let canonical = null;
  let robotsMeta = null;
  let ogTitle = null;
  let ogDescription = null;
  let ogImage = null;
  let hasStructuredData = false;
  let hasAppRoot = false;
  let hasExecutableScript = false;
  const hreflangTags = [];
  const h1s = [];
  const headingOrder = [];
  let openH1 = null;
  const images = [];
  const linksByTarget = new Map();
  let openAnchor = null;

  let suppressDepth = 0;
  let bodyDepth = 0;
  let headDepth = 0;
  let sawBody = false;
  const bodyParts = [];
  const fallbackParts = [];

  const addVisibleText = (text) => {
    if (suppressDepth > 0) return;
    if (bodyDepth > 0) bodyParts.push(text);
    else if (headDepth === 0) fallbackParts.push(text);
  };

  const handleMetaTag = (attribs) => {
    const content = attribs.content;
    const metaName = attribs.name?.toLowerCase();
    if (metaName === 'description') metaDescription ??= content?.trim() ?? '';
    else if (metaName === 'robots') robotsMeta ??= content ?? null;
    else if (attribs.property === 'og:title') ogTitle ??= content ?? null;
    else if (attribs.property === 'og:description') ogDescription ??= content ?? null;
    else if (attribs.property === 'og:image') ogImage ??= content ?? null;
  };

  const handleLinkTag = (attribs) => {
    const rel = attribs.rel?.toLowerCase();
    if (rel === 'canonical') canonical ??= attribs.href ?? null;
    else if (rel === 'alternate' && attribs.hreflang) hreflangTags.push(attribs.hreflang);
  };

  const closeAnchor = () => {
    if (!openAnchor) return;
    const { href, rel, text } = openAnchor;
    openAnchor = null;
    if (linksByTarget.size >= MAX_EXTRACTED_LINKS) return;
    const resolved = normalizeUrl(href, pageUrl);
    if (!resolved || linksByTarget.has(resolved)) return;
    const anchor = text.join('').replace(/\s+/g, ' ').trim().slice(0, MAX_ANCHOR_CHARS);
    linksByTarget.set(resolved, {
      targetUrl: resolved,
      anchor: anchor || null,
      isInternal: isSameOrigin(resolved, pageUrl),
      isNofollow: rel.split(/\s+/).includes('nofollow'),
    });
  };

  const parser = new Parser({
    onopentag(name, attribs) {
      if (NON_CONTENT_TAGS.has(name)) suppressDepth += 1;
      if (name === 'noscript') noscriptDepth += 1;
      if (noscriptDepth > 0) return;
      if (BLOCK_TAGS.has(name)) addVisibleText(' ');
      if (headDepth === 0 && suppressDepth === 0) {
        hasAppRoot ||= APP_ROOT_IDS.has(attribs.id) || name === 'app-root';
      }
      switch (name) {
        case 'title':
          if (!titleDone && suppressDepth === 0) {
            titleDepth += 1;
            if (title === null) title = '';
          }
          break;
        case 'head':
          headDepth += 1;
          break;
        case 'body':
          bodyDepth += 1;
          sawBody = true;
          break;
        case 'meta':
          handleMetaTag(attribs);
          break;
        case 'link':
          handleLinkTag(attribs);
          break;
        case 'img':
          if (images.length < MAX_EXTRACTED_IMAGES) {
            images.push({ src: attribs.src ?? null, alt: 'alt' in attribs ? attribs.alt : null });
          }
          break;
        case 'script':
          hasExecutableScript ||= [
            '',
            'module',
            'text/javascript',
            'application/javascript',
          ].includes(attribs.type?.toLowerCase() ?? '');
          if (attribs.type === 'application/ld+json') hasStructuredData = true;
          break;
        case 'a': {
          closeAnchor();
          const href = attribs.href;
          if (href && !SKIPPED_LINK_PROTOCOLS.test(href)) {
            openAnchor = { href, rel: attribs.rel?.toLowerCase() ?? '', text: [] };
          }
          break;
        }
        default:
          break;
      }
      const level = HEADING_LEVELS[name];
      if (level !== undefined) {
        headingOrder.push(level);
        if (level === 1 && openH1 === null) openH1 = [];
      }
    },
    ontext(text) {
      if (suppressDepth > 0) return;
      if (titleDepth > 0) {
        if (title !== null) title += text;
        return;
      }
      if (openH1) openH1.push(text);
      if (openAnchor) openAnchor.text.push(text);
      addVisibleText(text);
    },
    onclosetag(name) {
      if (NON_CONTENT_TAGS.has(name) && suppressDepth > 0) suppressDepth -= 1;
      if (name === 'noscript' && noscriptDepth > 0) {
        noscriptDepth -= 1;
        return;
      }
      if (noscriptDepth > 0) return;
      if (BLOCK_TAGS.has(name)) addVisibleText(' ');
      if (name === 'title' && titleDepth > 0) {
        titleDepth -= 1;
        if (titleDepth === 0) titleDone = true;
      }
      if (name === 'head' && headDepth > 0) headDepth -= 1;
      if (name === 'body' && bodyDepth > 0) bodyDepth -= 1;
      if (name === 'a') closeAnchor();
      if (name === 'h1' && openH1) {
        h1s.push(openH1.join('').trim());
        openH1 = null;
      }
    },
  });
  parser.write(html);
  parser.end();

  const bodyText = (sawBody ? bodyParts : fallbackParts).join('').replace(/\s+/g, ' ').trim();
  const wordCount = countWords(bodyText);

  return {
    title: (title ?? '').trim(),
    metaDescription: metaDescription ?? '',
    canonical,
    robotsMeta,
    ogTitle,
    ogDescription,
    ogImage,
    h1s,
    headingOrder,
    wordCount,
    bodyText,
    javascriptShell:
      hasAppRoot &&
      hasExecutableScript &&
      wordCount < 20 &&
      headingOrder.length === 0 &&
      linksByTarget.size === 0 &&
      images.length === 0,
    images,
    links: Array.from(linksByTarget.values()),
    hasStructuredData,
    hreflangTags,
  };
}
