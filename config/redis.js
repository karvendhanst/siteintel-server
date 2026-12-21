import { createValkeyClient } from './valkeyClient.js';

const redisClient = createValkeyClient();

redisClient.on('connect', () => {
  console.log('[analytics-server][Valkey/Redis] Connected successfully');
});

redisClient.on('ready', () => {
  console.log('[analytics-server][Valkey/Redis] Client is ready');
});

redisClient.on('reconnecting', (delay) => {
  console.warn(`[analytics-server][Valkey/Redis] Reconnecting in ${delay}ms`);
});

redisClient.on('error', (err) => {
  console.error('[analytics-server][Valkey/Redis] Connection error:', err.message);
});

export { redisClient };

export const ANALYTICS_UPDATE_CHANNEL = 'analytics:dashboard:updated';

async function ensureRedisConnected(client) {
  if (client.status === 'wait') {
    await client.connect();
  }
}

export const publishAnalyticsUpdate = async (payload) => {
  try {
    await ensureRedisConnected(redisClient);

    await redisClient.publish(ANALYTICS_UPDATE_CHANNEL, JSON.stringify(payload));
  } catch (error) {
    console.error(
      '[analytics-server][Valkey/Redis] Failed to publish analytics update:',
      error.message
    );
  }
};

export const subscribeToAnalyticsUpdates = async (handler) => {
  const subscriber = redisClient.duplicate();

  subscriber.on('error', (err) => {
    console.error('[analytics-server][Valkey/Redis] Subscriber error:', err.message);
  });

  subscriber.on('reconnecting', (delay) => {
    console.warn(`[analytics-server][Valkey/Redis] Subscriber reconnecting in ${delay}ms`);
  });

  try {
    await ensureRedisConnected(subscriber);

    await subscriber.subscribe(ANALYTICS_UPDATE_CHANNEL);

    console.log('[analytics-server][Valkey/Redis] Subscribed to analytics updates');

    subscriber.on('message', async (channel, message) => {
      if (channel !== ANALYTICS_UPDATE_CHANNEL) return;

      try {
        const payload = JSON.parse(message);

        await handler(payload);
      } catch (error) {
        console.error(
          '[analytics-server][Valkey/Redis] Failed to process analytics update:',
          error.message
        );
      }
    });

    return subscriber;
  } catch (error) {
    console.error('[analytics-server][Valkey/Redis] Subscription failed:', error.message);

    try {
      await subscriber.quit();
    } catch {
      subscriber.disconnect();
    }

    throw error;
  }
};
