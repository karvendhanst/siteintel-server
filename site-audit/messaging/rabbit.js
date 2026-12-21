import { connectAmqpCluster } from '../config/amqpCluster.js';
import { config } from '../config/siteAudit.config.js';

let channelPromise = null;

export function isRabbitConfigured() {
  return Boolean(config.rabbitmq.url);
}

async function connect() {
  const connection = await connectAmqpCluster(config.rabbitmq.url);
  const reset = () => {
    channelPromise = null;
  };
  connection.on('close', reset);
  connection.on('error', reset);
  const channel = await connection.createConfirmChannel();
  channel.on('close', reset);
  await channel.assertExchange(config.rabbitmq.eventsExchange, 'topic', { durable: true });
  return { connection, channel };
}

function getChannel() {
  channelPromise ??= connect().catch((error) => {
    channelPromise = null;
    throw error;
  });
  return channelPromise;
}

export async function publishEvent(type, payload, eventId) {
  if (!isRabbitConfigured()) return;
  try {
    const { channel } = await getChannel();
    const body = {
      eventId: eventId ?? `${payload.auditId}:${type}:${Date.now()}`,
      type,
      at: new Date().toISOString(),
      ...payload,
    };
    channel.publish(config.rabbitmq.eventsExchange, type, Buffer.from(JSON.stringify(body)), {
      persistent: true,
      contentType: 'application/json',
      messageId: body.eventId,
      type,
    });
    await channel.waitForConfirms();
  } catch (error) {
    console.warn(`rabbitmq publish ${type} failed: ${error.message}`);
  }
}

export async function closeRabbit() {
  const current = channelPromise;
  channelPromise = null;
  if (!current) return;
  try {
    const { connection } = await current;
    await connection.close();
  } catch {
    // already closed
  }
}
