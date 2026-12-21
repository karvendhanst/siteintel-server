import EventEmitter from 'node:events';
import { redisClient } from '../../config/redis.js';

export const createRedisEventHub = (channel, label = channel) => {
  const local = new EventEmitter();
  local.setMaxListeners(0);
  let subscriber = null;

  const ensureSubscribed = () => {
    if (subscriber) return;
    subscriber = redisClient.duplicate();
    subscriber.on('error', (error) => {
      console.error(`[analytics-server][${label}] Subscriber error:`, error.message);
    });
    subscriber.on('message', (_channel, message) => {
      try {
        local.emit('event', JSON.parse(message));
      } catch (error) {
        console.error(`[analytics-server][${label}] Invalid event:`, error.message);
      }
    });
    Promise.resolve(subscriber.status === 'wait' ? subscriber.connect() : null)
      .then(() => subscriber.subscribe(channel))
      .catch((error) => {
        console.error(`[analytics-server][${label}] Subscribe failed:`, error.message);
        subscriber?.disconnect();
        subscriber = null;
      });
  };

  return {
    publish: async (payload) => {
      try {
        if (redisClient.status === 'wait') await redisClient.connect();
        await redisClient.publish(channel, JSON.stringify(payload));
      } catch (error) {
        console.error(`[analytics-server][${label}] Publish failed:`, error.message);
      }
    },
    subscribe: (listener) => {
      ensureSubscribed();
      local.on('event', listener);
      return () => local.off('event', listener);
    },
    listenerCount: () => local.listenerCount('event'),
  };
};
