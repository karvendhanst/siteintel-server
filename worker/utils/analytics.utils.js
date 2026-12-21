import {
  resolveAttribution,
  toMarketingChannel,
} from '../../utils/analytics/acquisition.utils.js';

// ─── Geo ──────────────────────────────────────────────────────────────────────

const PRIVATE_IPS = new Set(['::1', '127.0.0.1', '::ffff:127.0.0.1']);
const isPrivateIp = (ip) =>
  PRIVATE_IPS.has(ip) || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);

const unknownGeo = (label = 'Unknown') => ({
  provider: null,
  ip: null,
  country: label,
  countryCode: null,
  region: label,
  city: label,
  lat: 0,
  lng: 0,
  isp: null,
  ipType: null,
  isVpn: false,
  isTor: false,
  isProxy: false,
  isDatacenter: false,
  source: 'fallback',
  resolvedAt: new Date(),
});

const normalizeLocation = (payload, ip) => {
  const data = payload?.data;
  if (!payload?.success || !data) return null;
  return {
    provider: data.provider || null,
    ip: data.ip || ip,
    country: data.country || 'Unknown',
    countryCode: data.country_code || null,
    region: data.region || 'Unknown',
    city: data.city || 'Unknown',
    lat: Number.isFinite(Number(data.lat)) ? Number(data.lat) : 0,
    lng: Number.isFinite(Number(data.lon)) ? Number(data.lon) : 0,
    isp: data.isp || null,
    ipType: data.ipType || null,
    isVpn: Boolean(data.isVpn),
    isTor: Boolean(data.isTor),
    isProxy: Boolean(data.isProxy),
    isDatacenter: Boolean(data.isDatacenter),
    source: payload.source || 'api',
    resolvedAt: new Date(),
  };
};

export const resolveGeoLocation = async (ipAddress) => {
  const cleanIp = String(ipAddress || '')
    .replace(/^::ffff:/, '')
    .trim();
  if (!cleanIp) return unknownGeo();
  if (isPrivateIp(cleanIp)) return { ...unknownGeo('Localhost'), ip: cleanIp };

  const baseUrl = String(process.env.AUTH_SERVER_URL || '').replace(/\/$/, '');
  if (!baseUrl) {
    console.error('[analytics-worker] BETTER_AUTH_URL / AUTH_SERVER_URL is not configured');
    return { ...unknownGeo(), ip: cleanIp };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  try {
    const url = new URL(`${baseUrl}/auth/public/get-location`);
    url.searchParams.set('ip', cleanIp);
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`location API returned ${response.status}`);
    return normalizeLocation(await response.json(), cleanIp) || { ...unknownGeo(), ip: cleanIp };
  } catch (err) {
    console.error(`[analytics-worker] Location lookup failed for ${cleanIp}:`, err.message);
    return { ...unknownGeo(), ip: cleanIp };
  } finally {
    clearTimeout(timeout);
  }
};

// ─── URL normalisation ────────────────────────────────────────────────────────

export const normalizePathname = (url) => {
  if (!url) return '/';
  try {
    return new URL(url, 'http://localhost').pathname || '/';
  } catch {
    return '/';
  }
};

export const parseOSDetailsFromUA = (ua = '') => {
  const value = String(ua);
  const windows = value.match(/windows nt ([\d.]+)/i);
  if (windows) {
    const versions = { '10.0': '10', 6.3: '8.1', 6.2: '8', 6.1: '7' };
    return { os: 'Windows', osVersion: versions[windows[1]] || windows[1] };
  }
  const android = value.match(/android[\s/]([\d.]+)/i);
  if (android) return { os: 'Android', osVersion: android[1] };
  const ios = value.match(/(?:cpu (?:iphone )?os|iphone os)[\s/]([\d_]+)/i);
  if (ios) return { os: 'iOS', osVersion: ios[1].replace(/_/g, '.') };
  const mac = value.match(/mac os x[\s/]?([\d_\.]*)/i);
  if (mac) return { os: 'macOS', osVersion: mac[1]?.replace(/_/g, '.') || null };
  if (/linux/i.test(value)) return { os: 'Linux', osVersion: null };
  return { os: 'Unknown', osVersion: null };
};

const parseCampaignData = (urlStr) => resolveAttribution({ pageUrl: urlStr }).campaignData;

// ─── Channel classification ───────────────────────────────────────────────────

export const classifyChannel = ({ channel, referrer, campaignData }) => {
  return toMarketingChannel(resolveAttribution({ campaignData, referrer }));
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

export { parseCampaignData };

export const utcDateString = (dateVal) => new Date(dateVal).toISOString().slice(0, 10);

export const utcHour = (dateVal) => new Date(dateVal).getUTCHours();
