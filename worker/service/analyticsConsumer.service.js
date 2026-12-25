import { deliverView } from '../../modules/billing/services/outbox.js';
import {
  createConnection,
  createAndTrackChannel,
  isShuttingDown,
} from '../../config/rabbitMQConsumer.js';
import { processPageView, closeInactiveSessions } from '../functions/pageView.processor.js';
import { publishAnalyticsUpdate } from '../../config/redis.js';

export const ANALYTICS_QUEUE =  'analytics_page_view_queue';
const RETRY_QUEUE = `${ANALYTICS_QUEUE}.retry`;
const MAX_RETRIES = Math.max(Number(3), 0);
const RETRY_DELAY_MS = Math.max(Number(5000), 1000);
const PREFETCH_COUNT = Math.max(Number(50), 1);
const CONSUMER_RESTART_DELAY_MS = 5000;

const safely = (action, label) => {
  try {
    action();
    return true;
  } catch (error) {
    console.error(`[analytics-worker] Could not ${label}:`, error.message);
    return false;
  }
};

let activeChannel = null;
let starting = false;
let cleanupTimer = null;

const scheduleConsumerRestart = (delayMs) => {
  if (isShuttingDown()) return;
  setTimeout(startAnalyticsConsumer, delayMs);
};

export const startAnalyticsConsumer = async () => {
  if (starting || activeChannel || isShuttingDown()) return;
  starting = true;
  try {
    const connection = await createConnection();
    const channel = await createAndTrackChannel(connection, ANALYTICS_QUEUE, {
      prefetch: PREFETCH_COUNT,
    });
    channel.once('close', () => {
      if (activeChannel !== channel) return;
      activeChannel = null;
      console.error('[analytics-worker] Consumer channel closed. Restarting consumer...');
      scheduleConsumerRestart(CONSUMER_RESTART_DELAY_MS);
    });
    activeChannel = channel;

    await channel.assertQueue(RETRY_QUEUE, {
      durable: true,
      arguments: {
        'x-message-ttl': RETRY_DELAY_MS,
        'x-dead-letter-exchange': '',
        'x-dead-letter-routing-key': ANALYTICS_QUEUE,
      },
    });
    await channel.prefetch(PREFETCH_COUNT);

    console.log(
      `[analytics-worker] Listening on queue=${ANALYTICS_QUEUE} prefetch=${PREFETCH_COUNT} maxRetries=${MAX_RETRIES} retryDelayMs=${RETRY_DELAY_MS}`
    );

    await channel.consume(ANALYTICS_QUEUE, async (msg) => {
      if (!msg) return;

      let jobData;
      try {
        jobData = JSON.parse(msg.content.toString());
      } catch (parseErr) {
        console.error('[analytics-worker] Failed to parse message:', parseErr.message);
        safely(() => channel.nack(msg, false, false), 'reject malformed message');
        return;
      }

      try {
        if (jobData.outboxId) await deliverView(jobData.outboxId,processPageView);
        else await processPageView(jobData);
        await publishAnalyticsUpdate({
          domainId: jobData.domainId,
          changed: ['visitor', 'session', 'page_view', 'event', 'daily_stats'],
        });
        safely(() => channel.ack(msg), 'ack message');
      } catch (err) {
        if ([400, 402, 404].includes(err.statusCode)) {
          safely(() => channel.ack(msg), 'ack rejected beacon');
          return;
        }
        console.error('[analytics-worker] Failed to process page view:', err.message);
        const retryCount = Number(msg.properties.headers?.['x-retry-count'] || 0);
        if (retryCount < MAX_RETRIES) {
          const scheduled = safely(
            () =>
              channel.sendToQueue(RETRY_QUEUE, msg.content, {
                persistent: true,
                contentType: msg.properties.contentType || 'application/json',
                headers: {
                  ...(msg.properties.headers || {}),
                  'x-retry-count': retryCount + 1,
                },
              }),
            'schedule retry'
          );
          if (scheduled) safely(() => channel.ack(msg), 'ack retried message');
          else safely(() => channel.nack(msg, false, true), 'requeue message');
        } else {
          safely(() => channel.nack(msg, false, false), 'dead-letter message');
        }
      }
    });
  } catch (error) {
    activeChannel = null;
    console.error('[analytics-worker] Consumer initialisation failed:', error.message);
    scheduleConsumerRestart(10_000);
  } finally {
    starting = false;
  }
};

export const startSessionCleanupCron = () => {
  const INTERVAL_MS = 5 * 60 * 1000;

  const run = async () => {
    try {
      await closeInactiveSessions();
    } catch (err) {
      console.error('[analytics-worker] Session cleanup error:', err.message);
    }
  };

  run();
  cleanupTimer = setInterval(run, INTERVAL_MS);
  console.log('[analytics-worker] Session cleanup cron started (every 5 min)');
};

export const stopSessionCleanupCron = () => {
  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = null;
  }
};
