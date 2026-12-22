import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../common/errors/ApiError.js';
import Domain from '../../../models/analytics/AnalyticsDomain.model.js';
import { listProducts } from './catalog.service.js';
import { authenticateSignature, checkoutEnabled, razorpay } from './razorpay.js';

const orders = () => mongoose.connection.collection('billing_orders');
const grants = () => mongoose.connection.collection('billing_grants');
const paymentId = z.string().regex(/^pay_[a-zA-Z0-9]{1,64}$/);
const orderInput = z.object({
  code: z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/),
  version: z.number().int().positive(),
  domainIds: z.array(z.string().uuid()).min(1),
  requestId: z.string().uuid(),
}).strict();
const confirmation = z.object({
  razorpay_order_id: z.string().regex(/^order_[a-zA-Z0-9]{1,64}$/),
  razorpay_payment_id: paymentId,
  razorpay_signature: z.string().length(64),
}).strict();

function parse(schema, input) {
  const result = schema.safeParse(input);
  if (!result.success) throw ApiError.badRequest('Invalid payment request.');
  return result.data;
}

function checkout(order) {
  if (order.state !== 'ready') throw ApiError.conflict('Order is ' + order.state + '.');
  return { key: order.key, order_id: order.providerId, amount: order.product.amountPaise,
    currency: order.product.currency, name: 'SiteIntel', description: order.product.name };
}

export async function createOrder(ownerId, input) {
  const { code, version, domainIds, requestId } = parse(orderInput, input);
  if (!checkoutEnabled()) throw ApiError.serviceUnavailable('Checkout is unavailable.');
  const [product] = await listProducts(code);
  if (!product?.checkoutEnabled || product.version !== version) {
    throw ApiError.conflict('Offer unavailable or changed. Refresh pricing.');
  }
  domainIds.sort();
  if (domainIds.length > product.limits.websites || (product.scope === 'domain' && domainIds.length !== 1) ||
      new Set(domainIds).size !== domainIds.length) throw ApiError.badRequest('Invalid website selection.');
  const count = await Domain.countDocuments({ ownerId, domainId: { $in: domainIds },
    verificationStatus: 'verified', isActive: true });
  if (count !== domainIds.length) throw ApiError.forbidden('Select your verified websites.');

  const _id = createHash('sha256').update(ownerId + ':' + requestId).digest('hex').slice(0, 40);
  const order = { _id, ownerId, product, domainIds, key: process.env.RAZORPAY_KEY_ID,
    state: 'creating', createdAt: new Date() };
  try {
    await orders().insertOne(order);
  } catch (error) {
    if (error.code !== 11000) throw error;
    const existing = await orders().findOne({ _id, ownerId });
    if (!existing || existing.product.code !== code || existing.product.version !== version ||
        existing.domainIds.join() !== domainIds.join()) throw ApiError.conflict('Request ID already used.');
    return checkout(existing);
  }

  const body = { amount: product.amountPaise, currency: product.currency, receipt: _id, partial_payment: false };
  let remote;
  try {
    remote = await razorpay('orders', body);
  } catch (error) {
    await orders().updateOne({ _id, state: 'creating' }, { $set: { state: 'unconfirmed' } });
    throw error;
  }
  if (!/^order_[a-zA-Z0-9]{1,64}$/.test(remote.id) || remote.receipt !== _id ||
      remote.currency !== body.currency || remote.amount !== body.amount || remote.status !== 'created') {
    throw ApiError.serviceUnavailable('Unable to confirm order.');
  }
  const ready = await orders().findOneAndUpdate({ _id, state: 'creating' },
    { $set: { providerId: remote.id, state: 'ready' } }, { returnDocument: 'after', includeResultMetadata: false });
  if (!ready) throw ApiError.conflict('Order status changed.');
  return checkout(ready);
}

export function paymentState(order, payment, id) {
  if (payment.id !== id || payment.order_id !== order.providerId ||
      payment.amount !== order.product.amountPaise || payment.currency !== order.product.currency) {
    throw ApiError.conflict('Payment does not match this order.');
  }
  if (payment.status === 'refunded' || payment.amount_refunded === payment.amount) return 'refunded';
  if (payment.status === 'failed') return 'failed';
  if (payment.status !== 'captured' || payment.captured !== true) return 'pending';
  return 'paid';
}

async function reconcile(order, id, fetched) {
  const remote = fetched ?? await razorpay('payments/' + parse(paymentId, id));
  const state = paymentState(order, remote, id);
  if (state === 'pending' || state === 'failed') return { state };
  return mongoose.connection.transaction(async session => {
    const current = await orders().findOne({ _id: order._id }, { session });
    if (!current || (current.paymentId && current.paymentId !== id)) {
      throw ApiError.conflict('Conflicting payment. Review required.');
    }
    if (current.state === 'refunded' || current.state === state) return { state: current.state };
    const now = new Date();
    const _id = 'purchase:' + order._id;
    await orders().updateOne({ _id: order._id }, {
      $set: { state, paymentId: id, [state + 'At']: now },
    }, { session });
    if (state === 'paid') {
      const { code, name, version, limits, features, validityDays } = current.product;
      await grants().insertOne({
        _id, code, name, version, limits, features, ownerId: current.ownerId, domainIds: current.domainIds,
        startsAt: now, expiresAt: validityDays === null ? null : new Date(+now + validityDays * 86400000),
        used: {},
      }, { session });
    } else {
      await grants().updateOne({ _id }, { $set: { revokedAt: now } }, { session });
    }
    return { state };
  });
}

export async function verifyCheckout(ownerId, input) {
  const data = parse(confirmation, input);
  const order = await orders().findOne({ ownerId, providerId: data.razorpay_order_id });
  if (!order) throw ApiError.notFound('Order not found.');
  authenticateSignature(order.providerId + '|' + data.razorpay_payment_id,
    data.razorpay_signature, process.env.RAZORPAY_KEY_SECRET);
  return reconcile(order, data.razorpay_payment_id);
}

export async function processWebhook(raw, signature) {
  if (!Buffer.isBuffer(raw)) throw ApiError.badRequest('Expected JSON.');
  authenticateSignature(raw, signature, process.env.RAZORPAY_WEBHOOK_SECRET);
  let event;
  try { event = JSON.parse(raw.toString('utf8')); }
  catch { throw ApiError.badRequest('Invalid webhook payload.'); }
  if (!['payment.captured', 'order.paid', 'refund.processed'].includes(event?.event)) return;
  const refund = event.event === 'refund.processed';
  const id = parse(paymentId, refund ? event.payload?.refund?.entity?.payment_id : event.payload?.payment?.entity?.id);
  const fetched = refund ? await razorpay('payments/' + id) : undefined;
  const providerId = refund ? fetched.order_id : event.payload?.payment?.entity?.order_id;
  if (typeof providerId !== 'string') throw ApiError.badRequest('Invalid order.');
  const order = await orders().findOne({ providerId });
  if (!order) return;
  if (refund && !fetched.amount_refunded) throw ApiError.serviceUnavailable('Refund pending.');
  const result = await reconcile(order, id, fetched);
  if (result.state === 'pending') throw ApiError.serviceUnavailable('Capture pending.');
}
