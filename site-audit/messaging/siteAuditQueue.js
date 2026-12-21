import { connectAmqpCluster } from '../config/amqpCluster.js';
import { siteAuditConfig } from '../config/siteAudit.config.js';
import { siteAuditEventHub } from './siteAuditEventHub.js';

const JOBS_QUEUE = siteAuditConfig.rabbitmq.jobsQueue;
const EVENTS_EXCHANGE = siteAuditConfig.rabbitmq.eventsExchange;
const DLX = `${JOBS_QUEUE}.dlx`;

let state = null;

async function connect() {
  const url = siteAuditConfig.rabbitmq.url;
  if (!url) throw new Error('RABBITMQ_URL is not configured for site-audit.');

  const connection = await connectAmqpCluster(url);
  const reset = () => {
    state = null;
  };
  connection.on('close', reset);
  connection.on('error', reset);

  const channel = await connection.createConfirmChannel();
  channel.on('close', reset);

  await channel.assertExchange(DLX, 'fanout', { durable: true });
  await channel.assertQueue(`${JOBS_QUEUE}.dead`, { durable: true });
  await channel.bindQueue(`${JOBS_QUEUE}.dead`, DLX, '');

  await channel.assertQueue(JOBS_QUEUE, {
    durable: true,
    arguments: { 'x-dead-letter-exchange': DLX },
  });

  await channel.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });

  console.log('[site-audit] RabbitMQ channel ready');
  return { connection, channel };
}

function getState() {
  if (!state) {
    state = connect().catch((err) => {
      state = null;
      throw err;
    });
  }
  return state instanceof Promise ? state : Promise.resolve(state);
}

export async function publishAuditJob(job) {
  const { channel } = await getState();
  const body = Buffer.from(JSON.stringify(job));
  channel.sendToQueue(JOBS_QUEUE, body, {
    persistent: true,
    contentType: 'application/json',
    messageId: `${job.type}:${job.auditId}:${Date.now()}`,
  });
  await channel.waitForConfirms();
}

export async function closeSiteAuditRabbit() {
  await siteAuditEventHub.close();
  const s = state;
  state = null;
  if (!s) return;
  try {
    const { connection } = await Promise.resolve(s);
    await connection.close();
  } catch {
    /* ignore */
  }
}

export function isSiteAuditRabbitConfigured() {
  return Boolean(siteAuditConfig.rabbitmq.url);
}
