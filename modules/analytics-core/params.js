const MAX_TEXT_LENGTH = 120;

export const cleanText = (value, maxLength = MAX_TEXT_LENGTH) => {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text && text.length <= maxLength ? text : null;
};

export const cleanCountryCode = (value) =>
  typeof value === 'string' && /^[A-Za-z]{2}$/.test(value.trim())
    ? value.trim().toUpperCase()
    : null;

export const isValidTimezone = (zone) => {
  try {
    Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

export const resolveTimezone = (value) =>
  cleanText(value) && isValidTimezone(value) ? value : 'UTC';

export const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
