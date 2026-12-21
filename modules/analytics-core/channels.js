import { normalizeHost } from '../../utils/analytics/url.utils.js';
import { escapeRegex } from './params.js';
import { toMarketingChannel as canonicalChannel } from '../../utils/analytics/acquisition.utils.js';

export const DIRECT_CHANNEL = 'Direct';
export const OTHER_CHANNELS_LABEL = 'Other';

export const CHANNEL_LABELS = Object.freeze([
  'Meta Ads',
  'Google Ads',
  'YouTube Ads',
  'Organic Search',
  'Organic Social',
  'Direct',
  'Referral',
  'Email',
  'Other',
]);

const hostKey = (value) => normalizeHost(value)?.replace(/:\d+$/, '') || null;

const SHARED_SECOND_LEVELS = new Set(['co', 'com', 'net', 'org', 'gov', 'ac', 'edu']);

const parentDomainOf = (host) => {
  const labels = host.split('.');
  if (labels.length < 3) return null;
  const parent = labels.slice(1);
  const sharedSuffix =
    parent.length === 2 && parent[1].length === 2 && SHARED_SECOND_LEVELS.has(parent[0]);
  return sharedSuffix ? null : parent.join('.');
};

export const buildOwnHosts = (websites = []) => {
  const hosts = new Set();
  for (const website of websites) {
    for (const value of [website?.url, website?.name]) {
      const host = hostKey(value);
      if (!host || !host.includes('.')) continue;
      hosts.add(host);
      const parent = parentDomainOf(host);
      if (parent) hosts.add(parent);
    }
  }
  return hosts;
};

export const isOwnHost = (source, ownHosts) => {
  const host = hostKey(source);
  if (!host || !ownHosts?.size) return false;
  for (const own of ownHosts) {
    if (host === own || host.endsWith(`.${own}`)) return true;
  }
  return false;
};

export const ownHostPattern = (ownHosts) =>
  ownHosts?.size ? `(^|\\.)(${[...ownHosts].map(escapeRegex).join('|')})$` : null;

export const toMarketingChannel = ({ channel, source, campaignName } = {}, ownHosts) => {
  const baseChannel = channel || DIRECT_CHANNEL;
  const normalizedSource = String(source || '')
    .trim()
    .toLowerCase();

  if (baseChannel === 'Referral' && !campaignName && isOwnHost(normalizedSource, ownHosts)) {
    return DIRECT_CHANNEL;
  }
  return canonicalChannel({ channel: baseChannel, source: normalizedSource });
};

export const sessionChannelOf = (session, ownHosts) =>
  toMarketingChannel(
    {
      channel: session?.channel,
      source: session?.campaignData?.campaign_source,
      campaignName: session?.campaignData?.campaign_name,
    },
    ownHosts
  );
