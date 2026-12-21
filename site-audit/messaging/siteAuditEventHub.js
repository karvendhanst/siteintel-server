import EventEmitter from 'node:events';
import { connectAmqpCluster } from '../config/amqpCluster.js';
import { siteAuditConfig } from '../config/siteAudit.config.js';

class SiteAuditEventHub extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);
    this.connection = null;
    this.channel = null;
    this.queueName = null;
    this.connecting = false;
    this.closed = false;
  }

  async init() {
    if (this.channel || this.connecting || this.closed) return;
    const url = siteAuditConfig.rabbitmq.url;
    if (!url) {
      console.warn(
        '[siteAuditEventHub] RABBITMQ_URL not configured. SSE events from RabbitMQ disabled.'
      );
      return;
    }

    this.connecting = true;
    try {
      this.connection = await connectAmqpCluster(url);

      const reset = () => {
        this.channel = null;
        this.connection = null;
        this.queueName = null;
        if (!this.closed) {
          setTimeout(() => this.init().catch(() => {}), 5000);
        }
      };

      this.connection.on('close', reset);
      this.connection.on('error', reset);

      this.channel = await this.connection.createChannel();
      this.channel.on('close', reset);

      const exchange = siteAuditConfig.rabbitmq.eventsExchange;
      await this.channel.assertExchange(exchange, 'topic', { durable: true });

      const q = await this.channel.assertQueue('', { exclusive: true, autoDelete: true });
      this.queueName = q.queue;

      await this.channel.bindQueue(this.queueName, exchange, 'audit.*');
      await this.channel.bindQueue(this.queueName, exchange, 'audit.#');

      await this.channel.consume(
        this.queueName,
        (msg) => {
          if (!msg) return;
          try {
            const content = JSON.parse(msg.content.toString('utf8'));
            const auditId = content.auditId || content.payload?.auditId;
            const eventType = content.type || msg.fields.routingKey;

            if (auditId) {
              this.emit(`audit:${auditId}`, { type: eventType, ...content });
            }
            this.emit('event', { type: eventType, ...content });
          } catch (err) {
            console.error('[siteAuditEventHub] Failed to process message:', err.message);
          }
        },
        { noAck: true }
      );

      console.log(
        `[siteAuditEventHub] Subscribed to ${exchange} on exclusive queue ${this.queueName}`
      );
    } catch (err) {
      console.error('[siteAuditEventHub] Connection failed:', err.message);
      this.channel = null;
      this.connection = null;
      if (!this.closed) {
        setTimeout(() => this.init().catch(() => {}), 5000);
      }
    } finally {
      this.connecting = false;
    }
  }

  async close() {
    this.closed = true;
    try {
      if (this.channel) await this.channel.close();
      if (this.connection) await this.connection.close();
    } catch {
      // ignore
    }
  }
}

export const siteAuditEventHub = new SiteAuditEventHub();
