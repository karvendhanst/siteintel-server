const SEARCH_SOURCES = new Map([
  ['google', 'google'],
  ['google.com', 'google'],
  ['google.co.uk', 'google'],
  ['google.co.in', 'google'],
  ['bing', 'bing'],
  ['bing.com', 'bing'],
  ['yahoo', 'yahoo'],
  ['yahoo.com', 'yahoo'],
  ['duckduckgo', 'duckduckgo'],
  ['duckduckgo.com', 'duckduckgo'],
  ['baidu', 'baidu'],
  ['yandex', 'yandex'],
]);

const SOCIAL_SOURCES = new Map([
  ['facebook', 'facebook'],
  ['facebook.com', 'facebook'],
  ['m.facebook.com', 'facebook'],
  ['fb', 'facebook'],
  ['instagram', 'instagram'],
  ['instagram.com', 'instagram'],
  ['ig', 'instagram'],
  ['l.instagram.com', 'instagram'],
  ['l.facebook.com', 'facebook'],
  ['lm.facebook.com', 'facebook'],
  ['twitter', 'twitter'],
  ['x', 'twitter'],
  ['t.co', 'twitter'],
  ['linkedin', 'linkedin'],
  ['linkedin.com', 'linkedin'],
  ['tiktok', 'tiktok'],
  ['tiktok.com', 'tiktok'],
  ['pinterest', 'pinterest'],
  ['pinterest.com', 'pinterest'],
  ['snapchat', 'snapchat'],
  ['snapchat.com', 'snapchat'],
]);

const EMAIL_SOURCES = new Set(['newsletter', 'email', 'mailchimp', 'sendgrid']);

const hostFrom = (value) => {
  if (!value) return null;
  try {
    const url = /^https?:\/\//i.test(String(value)) ? String(value) : `https://${value}`;
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
};

const sourceKey = (value) => {
  const source = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^www\./, '');
  if (!source) return '';
  if (source.includes('.')) {
    const host = hostFrom(source);
    if (host) return host;
  }
  return source;
};

const normalizeSource = (value) => {
  const source = sourceKey(value);
  if (SEARCH_SOURCES.has(source)) return SEARCH_SOURCES.get(source);
  if (SOCIAL_SOURCES.has(source)) return SOCIAL_SOURCES.get(source);
  if (source === 'whatsapp' || source === 'wa.me' || source === 'api.whatsapp.com') {
    return 'whatsapp';
  }
  if (EMAIL_SOURCES.has(source)) return source === 'email' ? 'newsletter' : source;
  return source;
};

const PAID_MEDIUMS = new Set(['cpc', 'ppc', 'paid', 'paid_search', 'search_ads', 'paid_social']);
const META_SOURCES = new Set(['facebook', 'fb', 'instagram', 'ig', 'meta', 'messenger']);
const GOOGLE_SOURCES = new Set(['google', 'google.com', 'googleads', 'adwords', 'gads']);
const YOUTUBE_SOURCES = new Set(['youtube', 'youtube.com', 'yt']);

export const toMarketingChannel = ({ channel, source, medium } = {}) => {
  const base = String(channel || '').trim();
  const normalizedSource = normalizeSource(source);
  const normalizedMedium = clean(medium);

  if (
    [
      'Meta Ads',
      'Google Ads',
      'YouTube Ads',
      'Organic Search',
      'Organic Social',
      'Direct',
      'Referral',
      'Email',
      'Other',
    ].includes(base)
  ) {
    return base;
  }
  if (base === 'Direct' || !base) return 'Direct';
  if (
    PAID_MEDIUMS.has(normalizedMedium) ||
    ['Paid Search', 'Paid Social', 'Display'].includes(base)
  ) {
    if (YOUTUBE_SOURCES.has(normalizedSource)) return 'YouTube Ads';
    if (GOOGLE_SOURCES.has(normalizedSource)) return 'Google Ads';
    if (META_SOURCES.has(normalizedSource)) return 'Meta Ads';
    return 'Other';
  }
  if (['Organic Search', 'Organic Social', 'Referral', 'Email'].includes(base)) return base;
  return 'Other';
};

const parseUtm = (url) => {
  if (!url) return {};
  try {
    const parsed = new URL(String(url), 'http://localhost');
    const params = parsed.searchParams;
    return {
      campaignID: params.get('utm_id'),
      campaign_source: params.get('utm_source'),
      campaign_medium: params.get('utm_medium'),
      campaign_name: params.get('utm_campaign'),
      campaign_term: params.get('utm_term'),
      campaign_content: params.get('utm_content'),
      link: String(url),
    };
  } catch {
    return {};
  }
};

const hasCampaignValue = (data = {}) =>
  Boolean(
    data.campaignID ||
    data.campaign_source ||
    data.campaign_medium ||
    data.campaign_name ||
    data.campaign_term ||
    data.campaign_content
  );

const clean = (value) =>
  String(value || '')
    .trim()
    .toLowerCase();

const classifyFromSourceMedium = (source, medium) => {
  const src = normalizeSource(source);
  const med = clean(medium);

  if (med === 'organic')
    return { channel: 'Organic Search', source: src || 'google', medium: 'organic' };
  if (['cpc', 'ppc', 'paid', 'paid_search', 'search_ads'].includes(med)) {
    if (SOCIAL_SOURCES.has(src)) return { channel: 'Paid Social', source: src, medium: 'cpc' };
    return { channel: 'Paid Search', source: src, medium: 'cpc' };
  }
  if (['paid_social', 'social_paid', 'paidsocial'].includes(med)) {
    return { channel: 'Paid Social', source: src, medium: 'paid_social' };
  }
  if (['organic_social', 'social', 'social-network', 'social-media'].includes(med)) {
    return { channel: 'Organic Social', source: src, medium: 'organic_social' };
  }
  if (['messaging', 'whatsapp'].includes(med)) {
    return { channel: 'Organic Social', source: src || 'whatsapp', medium: 'messaging' };
  }
  if (['email', 'e-mail', 'newsletter'].includes(med)) {
    return { channel: 'Email', source: src || 'newsletter', medium: 'email' };
  }
  if (['referral', 'link'].includes(med))
    return { channel: 'Referral', source: src, medium: 'referral' };
  if (med === 'affiliate') return { channel: 'Affiliates', source: src, medium: 'affiliate' };
  if (['display', 'banner', 'cpm'].includes(med)) {
    return { channel: 'Display', source: src, medium: 'display' };
  }

  if (SEARCH_SOURCES.has(src)) return { channel: 'Organic Search', source: src, medium: 'organic' };
  if (SOCIAL_SOURCES.has(src))
    return { channel: 'Organic Social', source: src, medium: 'organic_social' };
  if (src === 'whatsapp') return { channel: 'Organic Social', source: src, medium: 'messaging' };
  if (EMAIL_SOURCES.has(src))
    return { channel: 'Email', source: src === 'email' ? 'newsletter' : src, medium: 'email' };
  if (src) return { channel: 'Referral', source: src, medium: 'referral' };
  return null;
};

export const resolveAttribution = ({
  utm = null,
  campaignData = null,
  pageUrl = null,
  referrer = null,
} = {}) => {
  const hasExplicitUtm =
    utm &&
    Boolean(
      utm.utm_id ||
      utm.utm_source ||
      utm.utm_medium ||
      utm.utm_campaign ||
      utm.utm_term ||
      utm.utm_content ||
      hasCampaignValue(utm)
    );
  const explicit = hasExplicitUtm
    ? {
        campaignID: utm.utm_id ?? utm.campaignID,
        campaign_source: utm.utm_source ?? utm.campaign_source,
        campaign_medium: utm.utm_medium ?? utm.campaign_medium,
        campaign_name: utm.utm_campaign ?? utm.campaign_name,
        campaign_term: utm.utm_term ?? utm.campaign_term,
        campaign_content: utm.utm_content ?? utm.campaign_content,
        link: pageUrl || utm.link || null,
      }
    : null;
  const existing = campaignData && hasCampaignValue(campaignData) ? campaignData : null;
  const pageCampaign = parseUtm(pageUrl);
  const campaign = explicit || existing || (hasCampaignValue(pageCampaign) ? pageCampaign : null);
  const referrerHost = hostFrom(referrer);
  const pageHost = hostFrom(pageUrl);
  const effectiveReferrerHost = referrerHost && referrerHost === pageHost ? null : referrerHost;
  const resolved = classifyFromSourceMedium(
    campaign?.campaign_source || effectiveReferrerHost,
    campaign?.campaign_medium
  );
  const attribution = resolved || { channel: 'Direct', source: 'direct', medium: 'none' };

  return {
    ...attribution,
    campaignData: campaign
      ? {
          ...campaign,
          campaign_source: attribution.source === 'direct' ? null : attribution.source,
          campaign_medium: attribution.medium === 'none' ? null : attribution.medium,
          link: campaign.link || pageUrl || null,
        }
      : {
          campaignID: null,
          campaign_source: attribution.source === 'direct' ? null : attribution.source,
          campaign_medium: attribution.medium === 'none' ? null : attribution.medium,
          campaign_name: null,
          campaign_term: null,
          campaign_content: null,
          link: null,
        },
  };
};

export const normalizeAcquisitionSource = normalizeSource;
