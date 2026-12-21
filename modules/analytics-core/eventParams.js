export const PARAM_TYPES = Object.freeze(['string', 'number', 'boolean']);

export const OPERATORS = Object.freeze({
  string: Object.freeze([
    'equals',
    'not_equals',
    'contains',
    'not_contains',
    'starts_with',
    'ends_with',
    'one_of',
    'matches_regex',
  ]),
  number: Object.freeze(['eq', 'neq', 'gt', 'gte', 'lt', 'lte']),
  boolean: Object.freeze(['is_true', 'is_false']),
});

export const OPERATOR_LABELS = Object.freeze({
  equals: 'equals',
  not_equals: 'does not equal',
  contains: 'contains',
  not_contains: 'does not contain',
  starts_with: 'starts with',
  ends_with: 'ends with',
  one_of: 'is one of',
  matches_regex: 'matches regex',
  eq: '=',
  neq: '≠',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  is_true: 'is true',
  is_false: 'is false',
});

export const NEGATED_OPERATORS = Object.freeze({
  not_equals: 'equals',
  not_contains: 'contains',
  neq: 'eq',
  is_false: 'is_true',
});

const param = (key, label, group, field, type = 'string') =>
  Object.freeze({ key, label, group, field, type, builtIn: true });

export const BUILT_IN_PARAMS = Object.freeze([
  param('event_name', 'Event name', 'Event', 'eventName'),
  param('page_location', 'Page location (URL)', 'Page', 'pageLocation'),
  param('page_title', 'Page title', 'Page', 'pageTitle'),
  param('page_referrer', 'Page referrer', 'Page', 'pageReferrer'),
  param('link_url', 'Link URL', 'Click', 'clickData.href'),
  param('element_id', 'Element ID', 'Click', 'clickData.elementId'),
  param('element_text', 'Element text', 'Click', 'clickData.elementText'),
  param('element_type', 'Element type', 'Click', 'clickData.elementType'),
  param('scroll_depth', 'Scroll depth (%)', 'Engagement', 'scrollDepth', 'number'),
  param('device_type', 'Device type', 'Device', 'deviceInfo.deviceType'),
  param('browser', 'Browser', 'Device', 'deviceInfo.browser'),
  param('os', 'Operating system', 'Device', 'deviceInfo.system'),
  param('language', 'Language', 'Device', 'deviceInfo.language'),
  param('channel', 'Channel', 'Traffic', 'channel'),
]);

export const BUILT_IN_BY_KEY = new Map(BUILT_IN_PARAMS.map((item) => [item.key, item]));

export const CUSTOM_PARAM_KEY = /^[a-z][a-z0-9_]{0,39}$/;
export const MAX_CUSTOM_PARAMS = 25;
export const MAX_PARAM_STRING_LENGTH = 500;

export const customParamField = (key) => `params.${key}`;

export const resolveParam = (key, customType) => {
  const builtIn = BUILT_IN_BY_KEY.get(key);
  if (builtIn) return { field: builtIn.field, type: builtIn.type, builtIn: true };
  if (CUSTOM_PARAM_KEY.test(String(key || '')) && PARAM_TYPES.includes(customType)) {
    return { field: customParamField(key), type: customType, builtIn: false };
  }
  return null;
};

export const typeOfValue = (value) => {
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number' && Number.isFinite(value)) return 'number';
  if (typeof value === 'string') return 'string';
  return null;
};

export const sanitizeEventParams = (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const clean = {};
  let count = 0;
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    if (count >= MAX_CUSTOM_PARAMS) break;
    const key = String(rawKey).trim().toLowerCase();
    if (!CUSTOM_PARAM_KEY.test(key) || BUILT_IN_BY_KEY.has(key)) continue;
    const type = typeOfValue(rawValue);
    if (!type) continue;
    clean[key] = type === 'string' ? rawValue.slice(0, MAX_PARAM_STRING_LENGTH) : rawValue;
    count += 1;
  }
  return count ? clean : undefined;
};
