import { aiAssistantExpr } from './aiAssistants.js';

export const NONE_VALUE = '(none)';
export const DIRECT_REFERRER = 'Direct / None';

const valueOrNone = (field) => ({
  $cond: [{ $in: [{ $ifNull: [`$${field}`, null] }, [null, '']] }, NONE_VALUE, `$${field}`],
});

export const referrerHostExpr = (ownPattern) => {
  const host = {
    $let: {
      vars: {
        match: {
          $regexFind: {
            input: '$$raw',
            regex: '^(?:[a-z][a-z0-9+.-]*:)?//(?:www\\.)?([^/:?#]+)',
            options: 'i',
          },
        },
      },
      in: { $toLower: { $ifNull: [{ $arrayElemAt: ['$$match.captures', 0] }, '$$raw'] } },
    },
  };
  return {
    $let: {
      vars: { raw: { $ifNull: ['$referrer', ''] } },
      in: {
        $cond: [
          { $eq: ['$$raw', ''] },
          DIRECT_REFERRER,
          {
            $let: {
              vars: { host },
              in: ownPattern
                ? {
                    $cond: [
                      { $regexMatch: { input: '$$host', regex: ownPattern } },
                      DIRECT_REFERRER,
                      '$$host',
                    ],
                  }
                : '$$host',
            },
          },
        ],
      },
    },
  };
};

const osVersionExpr = {
  $let: {
    vars: { os: valueOrNone('os'), version: { $ifNull: ['$osVersion', ''] } },
    in: {
      $cond: [
        { $or: [{ $eq: ['$$version', ''] }, { $eq: ['$$os', NONE_VALUE] }] },
        '$$os',
        { $concat: ['$$os', ' ', { $toString: '$$version' }] },
      ],
    },
  },
};

const sessionField = (field, label) => ({
  scope: 'session',
  field,
  label,
  expr: valueOrNone(field),
});

export const DIMENSIONS = Object.freeze({
  channel: { scope: 'session', label: 'Channel', computed: 'channel' },
  referrer: { scope: 'session', label: 'Referrer', computed: 'referrer' },
  utm_source: sessionField('campaignData.campaign_source', 'UTM source'),
  utm_medium: sessionField('campaignData.campaign_medium', 'UTM medium'),
  utm_campaign: sessionField('campaignData.campaign_name', 'UTM campaign'),
  utm_content: sessionField('campaignData.campaign_content', 'UTM content'),
  utm_term: sessionField('campaignData.campaign_term', 'UTM term'),
  country: { ...sessionField('country', 'Country'), codeField: 'countryCode' },
  region: {
    ...sessionField('region', 'Region'),
    parents: { country: 'country', code: 'countryCode' },
  },
  city: {
    ...sessionField('city', 'City'),
    parents: { country: 'country', code: 'countryCode', region: 'region' },
  },
  browser: sessionField('browser', 'Browser'),
  os: sessionField('os', 'OS'),
  os_version: {
    scope: 'session',
    label: 'OS version',
    computed: 'os_version',
    expr: osVersionExpr,
  },
  ai_assistant: {
    scope: 'session',
    label: 'AI assistant',
    computed: 'ai_assistant',
    expr: aiAssistantExpr(NONE_VALUE),
  },
  device: sessionField('device', 'Device'),
  page: { scope: 'pageview', field: 'pageUrl', label: 'Page' },
  title: { scope: 'pageview', field: 'pageTitle', label: 'Page title' },
  entry_page: { scope: 'entry', field: 'pageUrl', label: 'Entry page' },
  exit_page: { scope: 'exit', field: 'pageUrl', label: 'Exit page' },
});

export const FILTER_OPERATORS = Object.freeze(['is', 'is_not', 'contains']);
export const SORT_KEYS = Object.freeze([
  'visitors',
  'visits',
  'views',
  'bounceRate',
  'visitDuration',
  'timeOnPage',
]);
export const INTERVALS = Object.freeze(['hour', 'day', 'week', 'month']);

export const CUSTOM_EVENT_TYPES = Object.freeze(['custom', 'conversion', 'click']);
