import { redisClient } from '../../config/redis.js';

export const PRESENCE_TTL_MS = 70 * 1000;
const KEY_TTL_SECONDS = 5 * 60;

const keyOf = (domainId) => `analytics:presence:${domainId}`;
const memberOf = (visitorId, tabId) => `${visitorId}|${tabId}`;

const ready = async () => {
  if (redisClient.status === 'wait') await redisClient.connect();
};

export const markPresent = async (domainId, visitorId, tabId) => {
  await ready();
  const key = keyOf(domainId);
  const [[, added]] = await redisClient
    .multi()
    .zadd(key, Date.now() + PRESENCE_TTL_MS, memberOf(visitorId, tabId))
    .expire(key, KEY_TTL_SECONDS)
    .exec();
  return added === 1;
};

export const markGone = async (domainId, visitorId, tabId) => {
  await ready();
  return (await redisClient.zrem(keyOf(domainId), memberOf(visitorId, tabId))) === 1;
};

export const countPresent = async (domainId) => {
  try {
    await ready();
    const key = keyOf(domainId);
    const now = Date.now();
    const [, [, members]] = await redisClient
      .multi()
      .zremrangebyscore(key, '-inf', now)
      .zrange(key, 0, -1)
      .exec();
    return new Set(members.map((member) => member.split('|')[0])).size;
  } catch (error) {
    console.error('[analytics-server][presence] Redis read failed:', error.message);
    return 0;
  }
};
