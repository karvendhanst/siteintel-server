import dns from 'node:dns';
import { Agent, fetch as undiciFetch } from 'undici';
import { config } from '../../config/siteAudit.config.js';
import { AppError } from '../lib/errors.js';

const BLOCKED_HOSTS = new Set([
  'localhost',
  'metadata.google.internal',
  'metadata',
  '169.254.169.254',
  '100.100.100.200',
]);
const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.localdomain', '.internal', '.home.arpa'];

function normalizeHost(hostname) {
  let host = String(hostname).toLowerCase().trim();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (host.includes('%')) host = host.split('%', 1)[0];
  if (host.endsWith('.')) host = host.slice(0, -1);
  return host;
}

function isPrivateIpv4(host) {
  const parts = normalizeHost(host).split('.').map(Number);
  if (parts.length !== 4 || parts.some((x) => !Number.isInteger(x) || x < 0 || x > 255))
    return false;
  const [a, b] = parts;
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && [0,168].includes(b)) ||
    (a === 198 && b === 51 && parts[2] === 100) ||
    (a === 203 && b === 0 && parts[2] === 113) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function mappedIpv4(host) {
  const value = normalizeHost(host);
  if (!value.startsWith('::ffff:')) return null;
  const mapped = value.slice(7);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(mapped)) return mapped;
  const segments = mapped.split(':').filter(Boolean);
  if (segments.length !== 2) return null;
  const high = Number.parseInt(segments[0], 16);
  const low = Number.parseInt(segments[1], 16);
  if (![high, low].every((n) => Number.isFinite(n) && n >= 0 && n <= 0xffff)) return null;
  return `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
}

function isPrivateIpv6(host) {
  const value = normalizeHost(host);
  if (value === '::1' || value === '::') return true;
  if (value.startsWith('fc') || value.startsWith('fd')) return true;
  if (/^fe[89ab]/.test(value)) return true;
  const v4 = mappedIpv4(value);
  if (v4) return isPrivateIpv4(v4);
  return value.includes(':') && (!/^[23][0-9a-f]{3}:/.test(value) || /^(2002:|2001:(db8|0):)/.test(value));
}

function isIpLiteral(host) {
  const value = normalizeHost(host);
  return /^\d+\.\d+\.\d+\.\d+$/.test(value) || value.includes(':');
}

export function isPrivateAddress(address) {
  return isPrivateIpv4(address) || isPrivateIpv6(address);
}

function isBlockedHost(hostname) {
  const host = normalizeHost(hostname);
  if (!host) return true;
  if (BLOCKED_HOSTS.has(host)) return true;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  return isIpLiteral(host) && isPrivateAddress(host);
}

export function isCrawlableUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  return config.audit.allowPrivateHosts || !isBlockedHost(parsed.hostname);
}

function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    if (!config.audit.allowPrivateHosts) {
      const blocked = addresses.find((entry) => isPrivateAddress(entry.address));
      if (blocked) {
        const refused = new Error(`Refusing to connect to private address for ${hostname}`);
        refused.code = 'ESSRFBLOCKED';
        return callback(refused);
      }
    }
    if (options?.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
}

const crawlerAgent = new Agent({
  connect: { lookup: safeLookup, timeout: 10_000 },
  headersTimeout: 20_000,
  bodyTimeout: 30_000,
  connections: 32,
});

export async function safeFetch(url, init = {}) {
  if (!isCrawlableUrl(url)) {
    const error = new Error(`URL is not crawlable: ${url}`);
    error.code = 'ESSRFBLOCKED';
    throw error;
  }
  return undiciFetch(url, {
    ...init,
    redirect: 'manual',
    dispatcher: crawlerAgent,
    headers: { 'User-Agent': config.audit.userAgent, ...init.headers },
  });
}

export async function normalizeAndValidateStartUrl(input) {
  let raw = String(input ?? '').trim();
  if (!raw) throw new AppError('VALIDATION_ERROR', 'A URL is required.');
  const scheme = raw.match(/^([a-z][a-z0-9+.-]*):\/\//i)?.[1];
  if (scheme && !/^https?$/i.test(scheme)) {
    throw new AppError('VALIDATION_ERROR', 'Only http(s) URLs can be audited.');
  }
  if (!scheme) raw = `https://${raw}`;

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new AppError('VALIDATION_ERROR', 'That is not a valid URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError('VALIDATION_ERROR', 'Only http(s) URLs can be audited.');
  }
  if (parsed.username || parsed.password) {
    throw new AppError('VALIDATION_ERROR', 'URLs with embedded credentials are not supported.');
  }
  if (!config.audit.allowPrivateHosts) {
    if (isBlockedHost(parsed.hostname)) throw new AppError('CRAWL_TARGET_BLOCKED');
    if (!isIpLiteral(parsed.hostname)) {
      let addresses = [];
      try {
        addresses = await dns.promises.lookup(normalizeHost(parsed.hostname), { all: true });
      } catch {
        throw new AppError('VALIDATION_ERROR', `Could not resolve ${parsed.hostname}.`);
      }
      if (addresses.some((entry) => isPrivateAddress(entry.address))) {
        throw new AppError('CRAWL_TARGET_BLOCKED');
      }
    }
  }
  parsed.hash = '';
  return parsed.toString();
}

const START_URL_REDIRECT_HOPS = 5;

export async function resolveStartUrlRedirects(startUrl) {
  let current = startUrl;
  for (let hop = 0; hop < START_URL_REDIRECT_HOPS; hop++) {
    let response;
    try {
      response = await safeFetch(current, { method: 'HEAD', signal: AbortSignal.timeout(10_000) });
    } catch {
      return current;
    }
    await response.body?.cancel();
    if (response.status < 300 || response.status >= 400) return current;
    const location = response.headers.get('location');
    if (!location) return current;
    let next;
    try {
      next = new URL(location, current).toString();
    } catch {
      return current;
    }
    current = await normalizeAndValidateStartUrl(next);
  }
  return current;
}
