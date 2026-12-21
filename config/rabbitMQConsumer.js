import amqp from 'amqplib';
import { connectAmqpCluster } from './amqpCluster.js';

let connection = null;
let connecting = null;
let shuttingDown = false;
let channels = [];
const Channels = new Map();

export const isShuttingDown = () => shuttingDown;

const rabbitmqUrl =
  process.env.RABBITMQ_URL || process.env.RABBIT_MQ_CONNECTION_URL || 'amqp://localhost';

const MAX_RETRIES = 10;
const RETRY_DELAY = 5000;

export const createConnection = async () => {
  if (connection) return connection;
  if (!connecting) {
    connecting = connectWithRetry().finally(() => {
      connecting = null;
    });
  }
  return connecting;
};

const connectWithRetry = async () => {
  let retries = 0;

  while (true) {
    try {
      if (!connection) {
        connection = await connectAmqpCluster(rabbitmqUrl);

        connection.on('close', () => {
          connection = null;
          channels = [];
          Channels.clear();
          if (shuttingDown) return;
          console.error('[analytics-worker] RabbitMQ connection closed. Reconnecting...');
          createConnection().catch((error) => {
            console.error('[analytics-worker] RabbitMQ reconnect failed:', error.message);
          });
        });

        connection.on('error', (err) => {
          console.error('[analytics-worker] RabbitMQ connection error:', err.message);
        });

        console.log('[analytics-worker] Connected to RabbitMQ');
      }

      return connection;
    } catch (error) {
      retries++;
      console.error(
        `[analytics-worker] RabbitMQ connection failed (attempt ${retries}/${MAX_RETRIES}):`,
        error.message
      );

      if (retries >= MAX_RETRIES) {
        throw new Error('[analytics-worker] Could not connect to RabbitMQ after max retries');
      }

      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY));
    }
  }
};

export const createAndTrackChannel = async (conn, queueName, options = {}) => {
  if (Channels.has(queueName)) {
    return Channels.get(queueName);
  }

  const channel = await conn.createChannel();
  channels.push(channel);
  channel.on('close', () => {
    if (Channels.get(queueName) === channel) Channels.delete(queueName);
    channels = channels.filter((item) => item !== channel);
  });
  channel.on('error', (err) => {
    console.error(`[analytics-worker] Channel error on ${queueName}:`, err.message);
  });

  const deadLetterExchange = 'analytics.dead-letter';
  const deadLetterQueue =
    options.deadLetterQueue || `${queueName}.dead-letter`;
  await channel.assertExchange(deadLetterExchange, 'direct', { durable: true });
  await channel.assertQueue(deadLetterQueue, { durable: true });
  await channel.bindQueue(deadLetterQueue, deadLetterExchange, queueName);
  await channel.assertQueue(queueName, {
    durable: true,
    arguments: {
      'x-dead-letter-exchange': deadLetterExchange,
      'x-dead-letter-routing-key': queueName,
    },
  });

  await channel.prefetch(options.prefetch || 10);

  Channels.set(queueName, channel);
  console.log(`[analytics-worker] Channel ready for queue: ${queueName}`);
  return channel;
};

export const KillRabbit = async () => {
  shuttingDown = true;
  for (const channel of channels) {
    try {
      await channel.close();
    } catch (_) {}
  }
  if (connection) {
    try {
      await connection.close();
    } catch (_) {}
  }
  channels = [];
  Channels.clear();
  connection = null;
};

export const getConnection = () => connection;
