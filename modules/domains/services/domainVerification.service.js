import dns from 'node:dns/promises';
import net from 'node:net';
import { Parser } from 'htmlparser2';

const VERIFICATION_PREFIX = 'wa-verify=';
const DNS_RECORD_PREFIX = '_analytics-verify';
const META_TAG_NAME = 'analytics-verification';
const WELL_KNOWN_PATH = '/.well-known/analytics-verification.txt';
const MAX_HTML_BYTES = 256 * 1024; // 256 KB cap for meta tag verification
const DEFAULT_TIMEOUT_MS = 8000;

const getTimeoutMs = () =>
  Math.max(1000, Math.min(Number(DEFAULT_TIMEOUT_MS), 15000));

const allowPrivateHosts = () => process.env.DOMAIN_VERIFY_ALLOW_PRIVATE_HOSTS === 'true';

const isPrivateIPv4 = (ip) => {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
};

const isPrivateIPv6 = (ip) => {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
  if (normalized.startsWith('fe80:')) return true;
  if (normalized.startsWith('::ffff:')) {
    return isPrivateIPv4(normalized.slice('::ffff:'.length));
  }
  return false;
};

const isBlockedIp = (ip) => {
  const version = net.isIP(ip);
  if (version === 4) return isPrivateIPv4(ip);
  if (version === 6) return isPrivateIPv6(ip);
  return true;
};

const assertSafeHost = async (hostname) => {
  if (allowPrivateHosts()) return;
  if (hostname === 'localhost' || hostname.endsWith('.local')) {
    throw new Error('Private or local hosts cannot be verified');
  }
  if (net.isIP(hostname) && isBlockedIp(hostname)) {
    throw new Error('Private IP addresses cannot be verified');
  }
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  if (!records.length) throw new Error(`Could not resolve DNS for ${hostname}`);
  for (const record of records) {
    if (isBlockedIp(record.address)) {
      throw new Error('Domain resolves to a private or reserved IP address');
    }
  }
};

const readBoundedText = async (response, maxBytes) => {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        break;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
};

const safeFetch = async (url, maxRedirects = 3) => {
  let currentUrl = new URL(url);

  for (let redirects = 0; redirects <= maxRedirects; redirects++) {
    if (!['http:', 'https:'].includes(currentUrl.protocol)) {
      throw new Error('Unsupported redirect protocol');
    }
    await assertSafeHost(currentUrl.hostname);

    const response = await fetch(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(getTimeoutMs()),
      headers: { 'User-Agent': 'WebsiteAnalyticsVerifier/1.0' },
    });

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location || redirects === maxRedirects) {
        throw new Error('Too many redirects while verifying domain');
      }
      currentUrl = new URL(location, currentUrl);
      continue;
    }

    return response;
  }

  throw new Error('Verification request failed');
};

export const buildVerificationInstructions = (host, token) => {
  const value = token.startsWith(VERIFICATION_PREFIX) ? token : `${VERIFICATION_PREFIX}${token}`;
  return {
    dns_txt: {
      recordType: 'TXT',
      host: `${DNS_RECORD_PREFIX}.${host}`,
      alternateHost: host,
      value,
    },
    meta_tag: {
      url: `https://${host}/`,
      name: META_TAG_NAME,
      content: value,
      tag: `<meta name="${META_TAG_NAME}" content="${value}" />`,
    },
    well_known: {
      url: `https://${host}${WELL_KNOWN_PATH}`,
      path: WELL_KNOWN_PATH,
      content: value,
    },
  };
};

export const verifyDnsTxt = async (host, expectedValue) => {
  const targets = [`${DNS_RECORD_PREFIX}.${host}`, host];
  for (const target of targets) {
    try {
      const records = await dns.resolveTxt(target);
      const flat = records.map((chunks) => chunks.join('').trim());
      if (flat.includes(expectedValue)) {
        return { verified: true, detail: `Matched TXT record on ${target}` };
      }
    } catch (error) {
      if (!['ENOTFOUND', 'ENODATA', 'ESERVFAIL'].includes(error.code)) {
        return { verified: false, error: `DNS lookup error on ${target}: ${error.message}` };
      }
    }
  }
  return {
    verified: false,
    error: `TXT record "${expectedValue}" not found on ${DNS_RECORD_PREFIX}.${host} or ${host}`,
  };
};

export const verifyMetaTag = async (host, expectedValue) => {
  const candidates = [`https://${host}/`, `http://${host}/`];
  let lastError = 'Could not reach website';

  for (const url of candidates) {
    try {
      const response = await safeFetch(url);
      if (!response.ok) {
        lastError = `HTTP ${response.status} from ${url}`;
        continue;
      }
      const html = await readBoundedText(response, MAX_HTML_BYTES);
      let matched = false;
      const parser = new Parser({
        onopentag(name, attribs) {
          if (
            name === 'meta' &&
            String(attribs.name || '').toLowerCase() === META_TAG_NAME &&
            String(attribs.content || '').trim() === expectedValue
          ) {
            matched = true;
          }
        },
      });
      parser.write(html);
      parser.end();

      if (matched) return { verified: true, detail: `Matched meta tag on ${url}` };
      lastError = `Meta tag "${META_TAG_NAME}" with expected token not found on ${url}`;
    } catch (error) {
      lastError = error.message;
    }
  }

  return { verified: false, error: lastError };
};

export const verifyWellKnownFile = async (host, expectedValue) => {
  const candidates = [`https://${host}${WELL_KNOWN_PATH}`, `http://${host}${WELL_KNOWN_PATH}`];
  let lastError = 'Could not reach verification file';

  for (const url of candidates) {
    try {
      const response = await safeFetch(url);
      if (!response.ok) {
        lastError = `HTTP ${response.status} from ${url}`;
        continue;
      }
      const text = (await readBoundedText(response, 4096)).trim();
      if (text === expectedValue || text.split(/\r?\n/).map((l) => l.trim()).includes(expectedValue)) {
        return { verified: true, detail: `Matched verification file at ${url}` };
      }
      lastError = `File at ${url} does not contain expected verification token`;
    } catch (error) {
      lastError = error.message;
    }
  }

  return { verified: false, error: lastError };
};

export const verifyDomainOwnership = async ({ host, token, method }) => {
  const expectedValue = token.startsWith(VERIFICATION_PREFIX)
    ? token
    : `${VERIFICATION_PREFIX}${token}`;

  if (method === 'dns_txt') return verifyDnsTxt(host, expectedValue);
  if (method === 'meta_tag') return verifyMetaTag(host, expectedValue);
  if (method === 'well_known') return verifyWellKnownFile(host, expectedValue);
  throw new Error(`Unsupported verification method: ${method}`);
};
