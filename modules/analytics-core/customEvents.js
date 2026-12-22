import {
  NEGATED_OPERATORS,
  OPERATORS,
  MAX_PARAM_STRING_LENGTH,
  resolveParam,
} from './eventParams.js';
import { escapeRegex } from './params.js';

export const CUSTOM_EVENT_NAME = /^[a-z][a-z0-9_]{0,39}$/;
export const AUTOMATIC_EVENT_NAMES = Object.freeze([
  'first_visit',
  'session_start',
  'page_view',
  'scroll',
  'user_engagement',
  'cta_click',
]);
export const MAX_CONDITIONS = 10;
export const MAX_ONE_OF_VALUES = 50;
export const MAX_REGEX_LENGTH = 200;
export const DERIVED_EVENT_TYPE = 'derived';

const SOURCE_TYPES_EXCLUDED = Object.freeze([DERIVED_EVENT_TYPE]);

const NESTED_QUANTIFIER = /\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d)/;

export const regexProblem = (pattern) => {
  if (typeof pattern !== 'string' || !pattern) return 'Enter a regular expression';
  if (pattern.length > MAX_REGEX_LENGTH) return `Use at most ${MAX_REGEX_LENGTH} characters`;
  if (NESTED_QUANTIFIER.test(pattern)) return 'Nested repetition like (a+)+ is not allowed';
  try {
    new RegExp(pattern);
  } catch {
    return 'This is not a valid regular expression';
  }
  return null;
};

const cleanString = (value) => (typeof value === 'string' ? value.trim() : '');

const normalizeValue = (type, operator, rawValue) => {
  if (type === 'boolean') return { value: null };
  if (type === 'number') {
    const number =
      typeof rawValue === 'number' ? rawValue : Number(cleanString(String(rawValue ?? '')));
    if (rawValue === '' || rawValue == null || !Number.isFinite(number)) {
      return { error: 'Enter a number' };
    }
    return { value: number };
  }
  if (operator === 'one_of') {
    const list = (Array.isArray(rawValue) ? rawValue : [rawValue]).map(cleanString).filter(Boolean);
    const unique = [...new Set(list)];
    if (!unique.length) return { error: 'Add at least one value' };
    if (unique.length > MAX_ONE_OF_VALUES)
      return { error: `Use at most ${MAX_ONE_OF_VALUES} values` };
    if (unique.some((item) => item.length > MAX_PARAM_STRING_LENGTH)) {
      return { error: 'A value is too long' };
    }
    return { value: unique };
  }
  const text = cleanString(rawValue);
  if (!text) return { error: 'Enter a value' };
  if (text.length > MAX_PARAM_STRING_LENGTH) return { error: 'The value is too long' };
  if (operator === 'matches_regex') {
    const problem = regexProblem(text);
    if (problem) return { error: problem };
  }
  return { value: text };
};

export const normalizeDefinition = (input = {}) => {
  const errors = {};
  const name = cleanString(input.name).toLowerCase();
  if (!CUSTOM_EVENT_NAME.test(name)) {
    errors.name = 'Use 1–40 lowercase letters, numbers or underscores, starting with a letter';
  } else if (AUTOMATIC_EVENT_NAMES.includes(name)) {
    errors.name = 'This name is reserved for an automatically collected event';
  }

  const rawConditions = Array.isArray(input.conditions) ? input.conditions : [];
  if (!rawConditions.length) errors.conditions = 'Add at least one matching condition';
  if (rawConditions.length > MAX_CONDITIONS) {
    errors.conditions = `Use at most ${MAX_CONDITIONS} conditions`;
  }

  const conditions = rawConditions.slice(0, MAX_CONDITIONS).map((raw, index) => {
    const at = `conditions.${index}`;
    const paramKey = cleanString(raw?.param).toLowerCase();
    const resolved = resolveParam(paramKey, raw?.type);
    if (!resolved) {
      errors[`${at}.param`] = 'Choose a parameter';
      return null;
    }
    const operator = cleanString(raw?.operator);
    if (!OPERATORS[resolved.type].includes(operator)) {
      errors[`${at}.operator`] = 'Choose an operator';
      return null;
    }
    const { value, error } = normalizeValue(resolved.type, operator, raw?.value);
    if (error) {
      errors[`${at}.value`] = error;
      return null;
    }
    return {
      param: paramKey,
      type: resolved.type,
      operator,
      value,
      ignoreCase: resolved.type === 'string' ? raw?.ignoreCase !== false : false,
    };
  });

  if (Object.keys(errors).length) return { errors };
  return {
    value: {
      name,
      conditions,
      copyParams: input.copyParams !== false,
    },
    errors: null,
  };
};

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------
const getPath = (doc, path) =>
  path.split('.').reduce((current, key) => (current == null ? undefined : current[key]), doc);

const stringPattern = (operator, value) => {
  switch (operator) {
    case 'equals':
      return `^${escapeRegex(value)}$`;
    case 'contains':
      return escapeRegex(value);
    case 'starts_with':
      return `^${escapeRegex(value)}`;
    case 'ends_with':
      return `${escapeRegex(value)}$`;
    case 'matches_regex':
      return value;
    default:
      return null;
  }
};

const positiveOperatorOf = (operator) => NEGATED_OPERATORS[operator] || operator;

const matchesPositive = (actual, condition, operator) => {
  const { type, value, ignoreCase } = condition;
  if (type === 'boolean') return actual === true;
  if (type === 'number') {
    if (typeof actual !== 'number' || !Number.isFinite(actual)) return false;
    switch (operator) {
      case 'eq':
        return actual === value;
      case 'gt':
        return actual > value;
      case 'gte':
        return actual >= value;
      case 'lt':
        return actual < value;
      case 'lte':
        return actual <= value;
      default:
        return false;
    }
  }
  if (typeof actual !== 'string') return false;
  if (operator === 'one_of') {
    return ignoreCase
      ? value.some((item) => item.toLowerCase() === actual.toLowerCase())
      : value.includes(actual);
  }
  if (operator === 'equals' && !ignoreCase) return actual === value;
  return new RegExp(stringPattern(operator, value), ignoreCase ? 'i' : '').test(actual);
};

export const matchesCondition = (event, condition) => {
  const resolved = resolveParam(condition.param, condition.type);
  if (!resolved) return false;
  const actual = getPath(event, resolved.field);
  const positive = positiveOperatorOf(condition.operator);
  const result = matchesPositive(actual, condition, positive);
  return NEGATED_OPERATORS[condition.operator] ? !result : result;
};

export const matchesConditions = (event, conditions) =>
  Boolean(event) &&
  !SOURCE_TYPES_EXCLUDED.includes(event.eventType) &&
  conditions.length > 0 &&
  conditions.every((condition) => matchesCondition(event, condition));

const positiveMongo = (condition, operator) => {
  const { type, value, ignoreCase } = condition;
  if (type === 'boolean') return true;
  if (type === 'number') {
    if (operator === 'eq') return value;
    return { [`$${operator}`]: value };
  }
  if (operator === 'one_of') {
    return ignoreCase
      ? { $in: value.map((item) => new RegExp(`^${escapeRegex(item)}$`, 'i')) }
      : { $in: value };
  }
  if (operator === 'equals' && !ignoreCase) return value;
  return { $regex: stringPattern(operator, value), $options: ignoreCase ? 'i' : '' };
};

const negateMongo = (positive, condition, operator) => {
  if (condition.type === 'boolean') return { $ne: true };
  if (condition.type === 'number' && operator === 'eq') return { $ne: positive };
  if (condition.type === 'string' && operator === 'equals' && !condition.ignoreCase) {
    return { $ne: positive };
  }
  return { $not: positive };
};

export const conditionToMongo = (condition) => {
  const resolved = resolveParam(condition.param, condition.type);
  if (!resolved) return { _id: { $exists: false } };
  const positiveOperator = positiveOperatorOf(condition.operator);
  const positive = positiveMongo(condition, positiveOperator);
  return {
    [resolved.field]: NEGATED_OPERATORS[condition.operator]
      ? negateMongo(positive, condition, positiveOperator)
      : positive,
  };
};

export const conditionsToMongo = (conditions) => ({
  eventType: { $nin: SOURCE_TYPES_EXCLUDED },
  $and: conditions.map(conditionToMongo),
});

// ---------------------------------------------------------------------------
// Derived events
// ---------------------------------------------------------------------------
const COPIED_FIELDS = Object.freeze([
  'pageLocation',
  'pagePath',
  'pageTitle',
  'pageReferrer',
  'scrollDepth',
  'clickData',
  'userEngagement',
  'deviceInfo',
  'params',
]);

export const derivedEventKey = (definitionId, source) =>
  `derived:${definitionId}:${source.eventKey || source.eventId}`;

export const buildDerivedEvent = (source, definition, eventId) => {
  const definitionId = String(definition._id);
  const derived = {
    eventId,
    eventKey: derivedEventKey(definitionId, source),
    eventName: definition.name,
    eventType: DERIVED_EVENT_TYPE,
    domainId: source.domainId,
    ...(source.expiresAt && { expiresAt: source.expiresAt }),
    visitorId: source.visitorId ?? null,
    sessionId: source.sessionId ?? null,
    pageViewId: source.pageViewId ?? undefined,
    timestamp: source.timestamp ? new Date(source.timestamp) : new Date(),
    channel: source.channel ?? null,
    derivedFrom: {
      definitionId,
      sourceEventId: source.eventId ?? null,
      sourceEventName: source.eventName ?? source.eventType ?? null,
    },
  };
  if (definition.copyParams !== false) {
    for (const field of COPIED_FIELDS) {
      if (source[field] !== undefined) derived[field] = source[field];
    }
  }
  return derived;
};

export const deriveEvents = (source, definitions, newId) =>
  definitions
    .filter((definition) => matchesConditions(source, definition.conditions || []))
    .map((definition) => buildDerivedEvent(source, definition, newId()));
