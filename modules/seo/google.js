import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';

export class ReportError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function seal(owner, token, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(owner));
  const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

export function open(owner, stored, key) {
  const bytes = Buffer.from(stored, 'base64');
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(owner));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString();
}

export async function google(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15000) });
  const data = await response.json();
  if (response.ok) return data;
  if (data.error === 'invalid_grant' || response.status === 401)
    throw new ReportError(403, 'Google access expired. Reconnect Search Console.');
  if (response.status === 429 || /quota|rateLimit/i.test(data.error?.errors?.[0]?.reason))
    throw new ReportError(429, 'Google request limit reached. Try again later.');
  if (response.status === 403)
    throw new ReportError(403, 'Check property permissions and whether the Search Console API is enabled.');
  if (response.status === 400 && data.error?.message)
    throw new ReportError(400, data.error.message);
  throw new ReportError(502, 'Google could not load this report. Try again later.');
}

export function performance({ startDate, endDate, type, dimension, offset = 0 }) {
  const valid = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
  if (!valid(startDate) || !valid(endDate) || startDate > endDate ||
      Date.parse(endDate) - Date.parse(startDate) > 490 * 86400000 ||
      !['web','news','image','video','discover','googleNews'].includes(type) ||
      !['summary','date','page','query','country','device','searchAppearance'].includes(dimension) ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > 2147483647)
    throw new ReportError(400, 'Check the search type, dimension and date range (up to 16 months).');
  return { startDate, endDate, type, dimensions: dimension === 'summary' ? [] : [dimension],
    rowLimit: 1000, startRow: offset };
}
