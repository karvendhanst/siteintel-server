import amqp from 'amqplib';
import { connectAmqpCluster } from './amqpCluster.js';

let connection = null;
let channel = null;
const Channels = new Map();

const rabbitmqUrl = process.env.RABBITMQ_URL;

const MAX_RETRIES = 10;
const RETRY_DELAY = 5000;
const DEFAULT_QUEUE = 'analytics_page_view_queue';
const ANALYTICS_DLX = 'analytics.dead-letter';

const createConnection = async () => {
  let retries = 0;
  while (true) {
    try {
      if (!connection) {
        connection = await connectAmqpCluster(rabbitmqUrl);

        connection.on('close', () => {
          console.error('[analytics-server] RabbitMQ publisher connection closed. Reconnecting...');
          connection = null;
          channel = null;
          Channels.clear();
        });
        connection.on('error', (err) => {
          console.error('[analytics-server] RabbitMQ publisher error:', err.message);
        });

        console.log('[analytics-server] RabbitMQ publisher connected');
      }
      return connection;
    } catch (err) {
      retries++;
      console.error(
        `[analytics-server] RabbitMQ connect failed (${retries}/${MAX_RETRIES}):`,
        err.message
      );
      if (retries >= MAX_RETRIES) throw new Error('Could not connect to RabbitMQ');
      await new Promise((r) => setTimeout(r, RETRY_DELAY));
    }
  }
};

const getChannel = async (queueName) => {
  if (Channels.has(queueName)) return Channels.get(queueName);

  const conn = await createConnection();
  const ch = await conn.createConfirmChannel();
  ch.on('close', () => {
    if (Channels.get(queueName) === ch) Channels.delete(queueName);
  });
  ch.on('error', (err) => {
    console.error(
      `[analytics-server] RabbitMQ publisher channel error (${queueName}):`,
      err.message
    );
  });

  await ch.assertQueue(queueName, {
    durable: true,
    arguments: {
      'x-dead-letter-exchange': ANALYTICS_DLX,
      'x-dead-letter-routing-key': queueName,
    },
  });
  Channels.set(queueName, ch);
  return ch;
};

export const initializeAnalyticsPublisher = async () => {
  await getChannel(DEFAULT_QUEUE);
};

export const publishToAnalyticsQueue = async (queueName, payload, options = {}) => {
  try {
    const ch = await getChannel(queueName);
    const accepted = ch.sendToQueue(queueName, Buffer.from(JSON.stringify(payload)), {
      persistent: true,
      contentType: 'application/json',
      ...options,
    });
    if (!accepted) throw new Error('RabbitMQ publisher buffer is full');
    await ch.waitForConfirms();
  } catch (err) {
    console.error('[analytics-server] Failed to publish to analytics queue:', err.message);
    throw err;
  }
};

export const publishBatchToAnalyticsQueue = async (queueName, items) => {
  if (!items.length) return;
  const ch = await getChannel(queueName);
  for (const { payload, options = {} } of items) {
    const accepted = ch.sendToQueue(queueName, Buffer.from(JSON.stringify(payload)), {
      persistent: true,
      contentType: 'application/json',
      ...options,
    });
    if (!accepted) await new Promise((resolve) => ch.once('drain', resolve));
  }
  await ch.waitForConfirms();
};

export const getPublisherHealth = () => ({
  connected: Boolean(connection),
  channels: Channels.size,
});

export const killPublisher = async () => {
  try {
    for (const ch of Channels.values()) await ch.close();
    if (connection) await connection.close();
  } catch (_) {}
  connection = null;
  channel = null;
  Channels.clear();
};
