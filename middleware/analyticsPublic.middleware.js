import crypto from 'node:crypto';
import createError from 'http-errors';
import AnalyticsDomain from '../models/analytics/AnalyticsDomain.model.js';
import { redisClient } from '../config/redis.js';

const DOMAIN_CACHE_TTL_SECONDS = 60;
const domainCacheKey = (domainId) => `analytics:domain:${domainId}`;

const getClientIp = (req) => {
  if (process.env.TRUST_PROXY === 'true') {
    return (
      req.headers['cf-connecting-ip'] ||
      req.headers['x-real-ip'] ||
      req.headers['x-forwarded-for']?.split(',')[0]?.trim()
    );
  }
  return req.socket?.remoteAddress || req.connection?.remoteAddress || 'unknown';
};

const timingSafeEqual = (left, right) => {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
};

const loadDomainForIngest = async (domainId) => {
  try {
    if (redisClient.status === 'wait') await redisClient.connect();
    const cached = await redisClient.get(domainCacheKey(domainId));
    if (cached) return JSON.parse(cached);
  } catch {
    // Fall through to DB lookup on cache miss/error
  }

  const domain = await AnalyticsDomain.findOne({ domainId })
    .select('+trackingKey ownerId domainId domainName domain_url host verificationStatus isActive allowedOrigins')
    .lean();

  if (domain) {
    try {
      await redisClient.set(
        domainCacheKey(domainId),
        JSON.stringify(domain),
        'EX',
        DOMAIN_CACHE_TTL_SECONDS
      );
    } catch {
      // Non-fatal cache write error
    }
  }

  return domain;
};

export const requireTrackingKey = async (req, _res, next) => {
  try {
    const suppliedKey = req.get('x-analytics-key') || req.body?.trackingKey;
    const domain = await loadDomainForIngest(req.params.domainId);

    if (!domain || !timingSafeEqual(suppliedKey, domain.trackingKey)) {
      return next(createError(401, 'Invalid analytics tracking key'));
    }

    req.analyticsDomain = domain;
    return next();
  } catch (error) {
    return next(error);
  }
};

export const requireVerifiedDomain = (req, _res, next) => {
  const domain = req.analyticsDomain;
  if (!domain) {
    return next(createError(404, 'Domain not found'));
  }
  if (!domain.isActive) {
    return next(createError(403, 'Analytics tracking is disabled for this domain'));
  }
  if (domain.verificationStatus !== 'verified') {
    return next(
      createError(403, 'Domain ownership must be verified before tracking events can be accepted')
    );
  }
  return next();
};

export const rateLimitAnalytics = async (req, res, next) => {
  try {
    if (redisClient.status === 'wait') await redisClient.connect();
    const maxRequests = Math.max(Number(120), 1);
    const windowSeconds = Math.max(Number(60), 1);
    const key = `analytics:rate:${req.params.domainId}:${getClientIp(req)}`;
    const count = await redisClient.incr(key);
    if (count === 1) await redisClient.expire(key, windowSeconds);
    res.set('X-RateLimit-Limit', String(maxRequests));
    res.set('X-RateLimit-Remaining', String(Math.max(maxRequests - count, 0)));
    if (count > maxRequests) {
      return next(createError(429, 'Analytics rate limit exceeded'));
    }
    return next();
  } catch {
    return next(createError(503, 'Analytics protection unavailable'));
  }
};
