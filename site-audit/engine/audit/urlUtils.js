export function normalizeUrl(url, base) {
  try {
    const parsed = new URL(url, base);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    parsed.hash = '';
    parsed.searchParams.sort();
    parsed.hostname = parsed.hostname.toLowerCase();
    return parsed.toString();
  } catch {
    return null;
  }
}

export function canonicalUrlKey(url) {
  try {
    const parsed = new URL(url);
    parsed.protocol = 'https:';
    parsed.hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
    parsed.hash = '';
    parsed.searchParams.sort();
    return parsed.toString();
  } catch {
    return url.toLowerCase();
  }
}

function effectivePort(parsed) {
  if (parsed.port) return parsed.port;
  return parsed.protocol === 'https:' ? '443' : '80';
}

function equivalentHosts(a, b) {
  const hostA = a.toLowerCase();
  const hostB = b.toLowerCase();
  return hostA === hostB || hostA === `www.${hostB}` || hostB === `www.${hostA}`;
}

export function isSameOrigin(url, origin) {
  try {
    const target = new URL(url);
    const base = new URL(origin);
    if (!equivalentHosts(target.hostname, base.hostname)) return false;
    if (base.protocol === target.protocol) return effectivePort(base) === effectivePort(target);
    return (
      base.protocol === 'http:' &&
      target.protocol === 'https:' &&
      effectivePort(base) === '80' &&
      effectivePort(target) === '443'
    );
  } catch {
    return false;
  }
}

export function detectUrlTemplate(pathname) {
  const segments = pathname
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      if (/^\d+$/.test(segment)) return ':id';
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment))
        return ':uuid';
      if (/^\d{4}-\d{2}-\d{2}$/.test(segment)) return ':date';
      if (segment.includes('-') && segment.split('-').length > 2) return ':slug';
      return segment;
    });
  return `/${segments.join('/')}`;
}

export function getOrigin(url) {
  return new URL(url).origin;
}

const NON_DOCUMENT_EXTENSIONS =
  /\.(?:jpe?g|png|gif|webp|avif|svg|ico|bmp|tiff?|heic|woff2?|ttf|otf|eot|mp4|webm|m4v|mov|avi|mp3|wav|ogg|m4a|flac|css|js|mjs|json|xml|txt|map|zip|gz|tgz|tar|rar|7z|dmg|exe)$/i;

export function isAuditablePageUrl(url) {
  try {
    const { pathname } = new URL(url);
    return !NON_DOCUMENT_EXTENSIONS.test(pathname) && !pathname.startsWith('/cdn-cgi/');
  } catch {
    return false;
  }
}
