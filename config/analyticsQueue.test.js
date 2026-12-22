import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import amqp from 'amqplib';

test('publisher shares startup and recovers after disconnect without a new visit', async t => {
  const previous = process.env.RABBITMQ_URL;
  process.env.RABBITMQ_URL = 'amqp://example.invalid';
  t.after(() => {
    if (previous === undefined) delete process.env.RABBITMQ_URL;
    else process.env.RABBITMQ_URL = previous;
  });
  const publisher = await import('./analyticsQueue.js');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const connections = [];
  const connect = t.mock.method(amqp, 'connect', async () => {
    const conn = new EventEmitter();
    connections.push(conn);
    conn.close = async () => conn.emit('close');
    conn.createConfirmChannel = async () => Object.assign(new EventEmitter(), {
      assertQueue: async () => {},
      close() { this.emit('close'); },
    });
    return conn;
  });
  await Promise.all(Array.from({ length: 5 }, () => publisher.initializeAnalyticsPublisher()));
  assert.equal(connect.mock.callCount(), 1);
  await connections[0].close();
  assert.equal(publisher.getPublisherHealth().connected, false);
  t.mock.timers.tick(5000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(publisher.getPublisherHealth().connected, true);
  await publisher.killPublisher();
  t.mock.timers.tick(5000);
  assert.equal(connect.mock.callCount(), 2);
});
