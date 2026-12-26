import {
  resolveAttribution,
  toMarketingChannel,
} from '../../utils/analytics/acquisition.utils.js';

// ─── Geo ──────────────────────────────────────────────────────────────────────

import { normalizeIp, publicIp } from '../../utils/analytics/clientIp.js';
import { cityDatabase } from './cityDatabase.js';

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

export function locationFields(geo) {
  const {country,countryCode,region,city,lat,lng,provider,source} = geo;
  return {country,countryCode,region,city,lat,lng,ipLocationProvider:provider,ipLocationSource:source};
}

const countries = new Intl.DisplayNames(['en'], { type:'region' });

export async function resolveGeoLocation(value, load = cityDatabase) {
  const ip = normalizeIp(value);
  if (!ip) return unknownGeo();
  if (!publicIp(ip)) return { ...unknownGeo('Localhost'), ip };
  const db = await load();
  const record = db?.get(ip);
  const code = record?.country?.iso_code;
  if (!code || !/^[A-Z]{2}$/.test(code) || code === 'ZZ') return { ...unknownGeo(), ip };
  return {
    ...unknownGeo(), ip, provider:'DB-IP', source:'city-lite',
    countryCode:code, country:record.country.names?.en || countries.of(code),
    region:record.subdivisions?.[0]?.names?.en || 'Unknown',
    city:record.city?.names?.en || 'Unknown',
    lat:record.location?.latitude ?? 0, lng:record.location?.longitude ?? 0,
  };
}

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
