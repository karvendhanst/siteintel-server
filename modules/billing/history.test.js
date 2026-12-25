import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { accessMode } from './services/paymentScope.js';
import { paymentHistory } from './services/history.service.js';
import { receipt, openCheckout } from '../../../frontend/src/features/billing/checkout.js';

test('history enforces account and settled state filters, projects public fields and pages results', async t => {
  const cursor = {
    find(query, { projection }) {
      assert.deepEqual(query, { ownerId: 'customer', key: new RegExp('^rzp_' + accessMode() + '_'), paymentMode: { $in: [accessMode(), null] }, state: { $in: ['paid', 'refunded'] } });
      assert.equal(projection._id, 0);
      assert.equal(projection.key, undefined);
      assert.equal(projection['product.amountPaise'], 1);
      return this;
    },
    sort() { return this; },
    skip(value) { assert.equal(value, 10); return this; },
    limit(value) { assert.equal(value, 11); return this; },
    toArray: async () => Array.from({ length: 11 }, (_, id) => ({ id })),
  };
  t.mock.method(mongoose.connection, 'collection', () => cursor);
  const result = await paymentHistory('customer', '2');
  assert.equal(result.payments.length, 10);
  assert.equal(result.hasMore, true);
  for (const page of ['0', '-1', ['1'], '2.5', '1000000']) {
    await assert.rejects(paymentHistory('customer', page), { statusCode: 400 });
  }
});

test('receipts preserve paise and refund details, checkout rejects changed amount', () => {
  const product = { name: 'Report', currency: 'INR', amountPaise: 925 };
  const text = receipt({ product, paymentId: 'pay_test', providerId: 'order_test',
    state: 'refunded', refundedAt: '2026-10-10' });
  assert.match(text, /INR 9\.25/);
  assert.match(text, /Refunded: 2026-10-10/);
  assert.match(text, /pay_test/);
  const order = {mode:'live',key:'rzp_live_fixture',order_id:'order_123',currency:'INR',amount:950};
  assert.throws(() => openCheckout(order, product, 'live'), /Price changed/);
  assert.throws(() => openCheckout(order, product, 'test'), /configuration changed/);
});
