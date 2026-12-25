import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Domain from '../../models/analytics/AnalyticsDomain.model.js';
import { assertPaymentMode, checkoutEnabled } from './services/razorpay.js';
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
  for (const change of [{ amount_refunded: -1 }, { amount_refunded: 5000 }, { amount: 900 }, { currency: 'USD' }, { order_id: 'order_other' }, { id: 'pay_other' }]) {
    assert.throws(() => check(change), { statusCode: 409 });
  }
});

const config = mode => ({ NODE_ENV:mode === 'live' ? 'production' : 'test',
  RAZORPAY_KEY_ID:'rzp_' + mode + '_fixture', RAZORPAY_MODE:mode, RAZORPAY_KEY_SECRET:'key',
  RAZORPAY_WEBHOOK_SECRET:'hook', RAZORPAY_CHECKOUT_ENABLED:'true' });

test('invalid configuration fails closed and does not disclose credentials', () => {
  for (const mode of ['test','live']) {
    const env = config(mode);
    assert.equal(checkoutEnabled(env),true);
    for (const change of [{RAZORPAY_MODE:undefined},{RAZORPAY_MODE:'sandbox'},
      {RAZORPAY_KEY_ID:'rzp_'+mode+'_'},{RAZORPAY_KEY_ID:config(mode==='live'?'test':'live').RAZORPAY_KEY_ID},
      {RAZORPAY_KEY_SECRET:''},{RAZORPAY_WEBHOOK_SECRET:undefined},{RAZORPAY_WEBHOOK_SECRET:'key'},
      {RAZORPAY_WEBHOOK_SECRET:' '},{RAZORPAY_KEY_SECRET:'secret\n'}]) {
      const invalid = {...env,...change};
      assert.equal(checkoutEnabled(invalid),false);
      assert.throws(()=>assertPaymentMode(invalid),{statusCode:503,message:'Invalid payment configuration.'});
    }
    for (const flag of [undefined,'false','TRUE','1',true]) {
      assert.equal(checkoutEnabled({...env,RAZORPAY_CHECKOUT_ENABLED:flag}),false);
    }
  }
  assert.equal(checkoutEnabled({...config('test'),NODE_ENV:'production'}),false);
});

for (const mode of ['test','live']) test(mode + ' signed checkout and webhook replay issue one entitlement, full refund is terminal', async t => {
  const env = config(mode);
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
  assert.equal(result.mode,mode);
  assert.equal(result.key,env.RAZORPAY_KEY_ID);
  assert.deepEqual(Object.keys(result).sort(),['amount','currency','description','key','mode','name','order_id']);
  assert.deepEqual(await createOrder('507f191e810c19729de860ea', input), result);
  assert.equal(creates, 1);
  const proof = { razorpay_order_id: 'order_123', razorpay_payment_id: 'pay_123',
    razorpay_signature: sign('order_123|pay_123', 'key') };
  await assert.rejects(verifyCheckout('other', proof), { statusCode: 404 });
  await assert.rejects(verifyCheckout('507f191e810c19729de860ea', { ...proof, razorpay_signature: '0'.repeat(64) }), { statusCode: 403 });
  const raw = Buffer.from(JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: payment } } }));
  await assert.rejects(processWebhook(Buffer.concat([raw, Buffer.from(' ')]), sign(raw, 'hook')), { statusCode: 403 });
  const other = mode === 'live' ? 'test' : 'live';
  order.paymentMode = other;
  await assert.rejects(processWebhook(raw, sign(raw,'hook')), {statusCode:409});
  delete order.paymentMode;
  order.key = config(other).RAZORPAY_KEY_ID;
  await assert.rejects(verifyCheckout('507f191e810c19729de860ea',proof),{statusCode:409});
  order.key = env.RAZORPAY_KEY_ID;
  order.paymentMode = mode;
  const send = async event => {
    const body = Buffer.from(JSON.stringify({event,payload:{payment:{entity:payment},order:{entity:{id:payment.order_id}}}}));
    await processWebhook(body,sign(body,'hook'));
  };
  remote = {...payment,status:'failed',captured:false};
  await send('payment.failed');
  assert.equal(order.lastAttempt.state,'failed');
  remote = payment;
  assert.equal(grant, undefined);
  assert.equal((await verifyCheckout('507f191e810c19729de860ea', proof)).state, 'paid');
  await processWebhook(raw, sign(raw, 'hook'));
  await send('order.paid');
  assert.equal(grant.paymentMode,mode);
  assert.equal(grant.expiresAt - grant.startsAt, 30 * 86400000);
  assert.deepEqual(grant.domainIds, input.domainIds);
  const refund = Buffer.from(JSON.stringify({ event: 'refund.processed', payload: { refund: { entity: { payment_id: payment.id } } } }));
  process.env.RAZORPAY_CHECKOUT_ENABLED = 'false';
  await assert.rejects(createOrder('507f191e810c19729de860ea',input),{statusCode:503});
  remote = {...payment,amount_refunded:500};
  await processWebhook(refund,sign(refund,'hook'));
  assert.equal(order.refundReview,true);
  assert.equal(grant.revokedAt,undefined);
  remote = { ...payment, status: 'refunded', amount_refunded: 4900 };
  await processWebhook(refund, sign(refund, 'hook'));
  assert.ok(grant.revokedAt);
  assert.equal(order.refundReview,false);
  await processWebhook(refund, sign(refund,'hook'));
  remote = payment;
  await processWebhook(raw, sign(raw, 'hook'));
  assert.equal(order.state, 'refunded');
});
