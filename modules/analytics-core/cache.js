import crypto from 'node:crypto';
import { redisClient } from '../../config/redis.js';

const DEFAULT_TTL_SECONDS = Number(process.env.MARKETING_ANALYTICS_CACHE_TTL_SECONDS || 60);
const SHARED_LOAD_TTL_MS = 30 * 1000;

const sharedLoads = new Map();

export const cacheKeyOf = (...parts) =>
  crypto.createHash('sha1').update(JSON.stringify(parts)).digest('hex');

export const sharedLoad = (key, loader) => {
  const cached = sharedLoads.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.promise;

  const promise = Promise.resolve()
    .then(loader)
    .catch((error) => {
      sharedLoads.delete(key);
      throw error;
    });
  sharedLoads.set(key, { promise, expiresAt: Date.now() + SHARED_LOAD_TTL_MS });

  if (sharedLoads.size > 500) {
    const now = Date.now();
    for (const [entryKey, entry] of sharedLoads) {
      if (entry.expiresAt <= now) sharedLoads.delete(entryKey);
    }
  }
  return promise;
};

export const createResponseCache = (prefix, defaultTtlSeconds = DEFAULT_TTL_SECONDS) => {
  const label = prefix.replace(/:$/, '');

  return async (key, loader, ttlSeconds = defaultTtlSeconds) => {
    const redisKey = `${prefix}${key}`;
    try {
      const hit = await redisClient.get(redisKey);
      if (hit) return JSON.parse(hit);
    } catch (error) {
      console.error(`[analytics-server][${label}] Cache read failed:`, error.message);
    }

    const value = await loader();

    try {
      await redisClient.set(redisKey, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (error) {
      console.error(`[analytics-server][${label}] Cache write failed:`, error.message);
    }
    return value;
  };
};
