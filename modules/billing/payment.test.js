import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Domain from '../../models/analytics/AnalyticsDomain.model.js';
import { products } from './catalog.config.js';
import { createOrder, paymentState, processWebhook, verifyCheckout } from './services/payment.service.js';

const product = products[0];
const payment = { id: 'pay_123', order_id: 'order_123', amount: 4900, currency: 'INR',
  status: 'captured', captured: true, amount_refunded: 0 };
const sign = (data, key) => createHmac('sha256', key).update(data).digest('hex');

test('capture, pending, failure and provider mismatches', () => {
  const check = change => paymentState({ product, providerId: 'order_123' }, { ...payment, ...change }, payment.id);
  assert.equal(check({}), 'paid');
  assert.equal(check({ captured: false }), 'pending');
  assert.equal(check({ status: 'authorized' }), 'pending');
  assert.equal(check({ status: 'failed' }), 'failed');
  for (const change of [{ amount: 900 }, { currency: 'USD' }, { order_id: 'order_other' }, { id: 'pay_other' }]) {
    assert.throws(() => check(change), { statusCode: 409 });
  }
});

test('signed checkout and webhook replay issue one entitlement, full refund is terminal', async t => {
  const env = { RAZORPAY_KEY_ID: 'rzp_test_fixture', RAZORPAY_MODE:'test', RAZORPAY_KEY_SECRET: 'key',
    RAZORPAY_WEBHOOK_SECRET: 'hook', RAZORPAY_CHECKOUT_ENABLED: 'true' };
  for (const [k, v] of Object.entries(env)) {
    const previous = process.env[k];
    t.after(() => { if (previous === undefined) delete process.env[k]; else process.env[k] = previous; });
    process.env[k] = v;
  }
  let order, grant, remote = payment, creates = 0;
  const orders = {
    insertOne: async row => {
      if (order) throw Object.assign(new Error(), { code: 11000 });
      order = row;
    },
    findOne: async query => Object.entries(query).every(([k,v]) => order[k] === v) ? order : null,
    findOneAndUpdate: async (_, update) => Object.assign(order, update.$set),
    updateOne: async (_, update) => Object.assign(order, update.$set),
  };
  const grants = {
    find:()=>({toArray:async()=>[]}),
    insertOne: async row => { assert.equal(grant, undefined); grant = row; },
    updateOne: async (_, update) => Object.assign(grant, update.$set),
  };
  t.mock.method(mongoose.connection, 'transaction', fn => fn({}));
  t.mock.method(mongoose.connection, 'collection', name => name === 'users' ? {updateOne:async()=>({})} : name === 'billing_orders' ? orders : grants);
  t.mock.method(Domain, 'countDocuments', async filter => filter.ownerId === '507f191e810c19729de860ea' ? 1 : 0);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/orders')) {
      creates++;
      return Response.json({ ...JSON.parse(options.body), id: 'order_123', status: 'created' });
    }
    assert.ok(url.endsWith('/payments/pay_123'));
    return Response.json(remote);
  });
  const input = { code: product.code, version: 1, domainIds: [randomUUID()], requestId: randomUUID() };
  await assert.rejects(createOrder('507f191e810c19729de860ea', { ...input, amount: 1 }), { statusCode: 400 });
  await assert.rejects(createOrder('other', input), { statusCode: 403 });
  await assert.rejects(createOrder('507f191e810c19729de860ea', { ...input, version: 2 }), { statusCode: 409 });
  const result = await createOrder('507f191e810c19729de860ea', input);
  assert.equal(result.amount, 4900);
  assert.deepEqual(await createOrder('507f191e810c19729de860ea', input), result);
  assert.equal(creates, 1);
  const proof = { razorpay_order_id: 'order_123', razorpay_payment_id: 'pay_123',
    razorpay_signature: sign('order_123|pay_123', 'key') };
  await assert.rejects(verifyCheckout('other', proof), { statusCode: 404 });
  await assert.rejects(verifyCheckout('507f191e810c19729de860ea', { ...proof, razorpay_signature: '0'.repeat(64) }), { statusCode: 403 });
  const raw = Buffer.from(JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: payment } } }));
  await assert.rejects(processWebhook(Buffer.concat([raw, Buffer.from(' ')]), sign(raw, 'hook')), { statusCode: 403 });
  assert.equal(grant, undefined);
  assert.equal((await verifyCheckout('507f191e810c19729de860ea', proof)).state, 'paid');
  await processWebhook(raw, sign(raw, 'hook'));
  assert.equal(grant.expiresAt - grant.startsAt, 30 * 86400000);
  assert.deepEqual(grant.domainIds, input.domainIds);
  const refund = Buffer.from(JSON.stringify({ event: 'refund.processed', payload: { refund: { entity: { payment_id: payment.id } } } }));
  remote = { ...payment, status: 'refunded', amount_refunded: 4900 };
  await processWebhook(refund, sign(refund, 'hook'));
  assert.ok(grant.revokedAt);
  remote = payment;
  await processWebhook(raw, sign(raw, 'hook'));
  assert.equal(order.state, 'refunded');
});
