export const ENGAGED_SESSION_MIN_MS = 10 * 1000;

export const engagedWithoutKeyEventExpr = {
  $or: [
    { $gte: [{ $ifNull: ['$totalTimeMs', 0] }, ENGAGED_SESSION_MIN_MS] },
    { $gte: [{ $ifNull: ['$pageCount', 0] }, 2] },
  ],
};

export const isEngagedWithoutKeyEvent = (session) =>
  Number(session?.totalTimeMs || 0) >= ENGAGED_SESSION_MIN_MS ||
  Number(session?.pageCount || 0) >= 2;

export const bouncedSessionExpr = { $lte: [{ $ifNull: ['$pageCount', 0] }, 1] };

export const visitorKeyExpr = { $ifNull: ['$visitorId', '$sessionId'] };

export const toRate = (numerator, denominator, digits = 1) =>
  denominator > 0 ? Number(((numerator / denominator) * 100).toFixed(digits)) : null;

export const percentChange = (current, previous) => {
  if (current == null || previous == null) return null;
  if (previous === 0) return current === 0 ? 0 : 100;
  return Number((((current - previous) / previous) * 100).toFixed(1));
};
