import { connectAmqpCluster } from './amqpCluster.js';

let connection = null;
let connecting;
let recovery;
let stopped = false;
const opening = new Map();
const Channels = new Map();

const rabbitmqUrl = process.env.RABBITMQ_URL;

const RETRY_DELAY = 5000;
const DEFAULT_QUEUE = 'analytics_page_view_queue';
const ANALYTICS_DLX = 'analytics.dead-letter';

function scheduleRecovery() {
  if (stopped || recovery || !rabbitmqUrl) return;
  recovery = setTimeout(() => {
    recovery = null;
    initializeAnalyticsPublisher().catch(err =>
      console.error('[analytics-server] Publisher recovery failed:', err.message)
    );
  }, RETRY_DELAY);
  recovery.unref();
}

async function createConnection() {
  if (connection) return connection;
  if (connecting) return connecting;
  connecting = connectAmqpCluster(rabbitmqUrl, { timeout: 5000 }).then(async conn => {
    if (stopped) {
      await conn.close();
      throw new Error('Publisher stopped');
    }
    connection = conn;
    conn.on('error', err => console.error('[analytics-server] Publisher error:', err.message));
    conn.on('close', () => {
      if (connection !== conn) return;
      connection = null;
      Channels.clear();
      scheduleRecovery();
    });
    return conn;
  }).finally(() => { connecting = null; });
  return connecting;
}

const getChannel = async (queueName) => {
  if (stopped) throw new Error('Publisher stopped');
  if (Channels.has(queueName)) return Channels.get(queueName);
  if (!opening.has(queueName)) {
    opening.set(queueName, openChannel(queueName).catch(err => {
      scheduleRecovery();
      throw err;
    }).finally(() => opening.delete(queueName)));
  }
  return opening.get(queueName);
};

const openChannel = async (queueName) => {
  const conn = await createConnection();
  const ch = await conn.createConfirmChannel();
  ch.on('close', () => {
    if (Channels.get(queueName) === ch) {
      Channels.delete(queueName);
      if (queueName === DEFAULT_QUEUE) scheduleRecovery();
    }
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
  connected: Boolean(connection) && Channels.has(DEFAULT_QUEUE),
  channels: Channels.size,
});

export const killPublisher = async () => {
  stopped = true;
  clearTimeout(recovery);
  try {
    for (const ch of Channels.values()) await ch.close();
    if (connection) await connection.close();
  } catch (_) {}
  connection = null;
  Channels.clear();
};
