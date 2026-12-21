import { redisClient } from '../../../config/redis.js';

const versionKey = (domainId) => `analytics:web:version:${domainId}`;

export const readWebDataVersion = async (domainId) => {
  if (!domainId) return 0;
  try {
    return Number(await redisClient.get(versionKey(domainId))) || 0;
  } catch (error) {
    console.error('[analytics-server][web] Data version read failed:', error.message);
    return 0;
  }
};

export const bumpWebDataVersion = async (domainId) => {
  try {
    await redisClient.incr(versionKey(domainId));
  } catch (error) {
    console.error('[analytics-server][web] Data version bump failed:', error.message);
  }
};
