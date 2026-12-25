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
  code: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
  version: z.number().int().positive(),
  domainIds: z.array(z.string().uuid()).min(1),
  immediate: z.boolean().default(false),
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

async function validateSelection(ownerId,{code,version,domainIds}) {
  if (!checkoutEnabled()) throw ApiError.serviceUnavailable('Checkout is unavailable.');
  const [product] = await listProducts(code);
  if (!product?.checkoutEnabled || product.version !== version) {
    throw ApiError.conflict('PRODUCT_UNAVAILABLE');
  }
  domainIds.sort();
  if (domainIds.length > product.limits.websites || (product.scope === 'domain' && domainIds.length !== 1) ||
      new Set(domainIds).size !== domainIds.length) throw ApiError.badRequest('Invalid website selection.');
  const count = await Domain.countDocuments({ ownerId, domainId: { $in: domainIds },
    verificationStatus: 'verified', isActive: true });
  if (count !== domainIds.length) throw ApiError.forbidden('Select your verified websites.');

  return product;
}

export async function previewOrder(ownerId,input) {
  const selection = parse(orderInput.omit({requestId:true}),input);
  const product = await validateSelection(ownerId,selection);
  const now = new Date();
  const rows = await grants().find({ownerId,domainIds:selection.domainIds[0],expiresAt:{$gt:now}}).toArray();
  const startsAt = periodStart(product,rows,now,selection.immediate);
  const expiresAt = product.validityDays ? new Date(+startsAt+product.validityDays*86400000) : null;
  return {startsAt,expiresAt,amountPaise:product.amountPaise,currency:product.currency,taxPaise:0};
}

export async function createOrder(ownerId,input) {
  const selection = parse(orderInput,input);
  const {code,version,domainIds,requestId,immediate} = selection;
  const product = await validateSelection(ownerId,selection);
  const _id = createHash('sha256').update(ownerId + ':' + requestId).digest('hex').slice(0, 40);
  const order = { _id, ownerId, product, domainIds, immediate, key: process.env.RAZORPAY_KEY_ID,
    state: 'creating', createdAt: new Date() };
  try {
    await orders().insertOne(order);
  } catch (error) {
    if (error.code !== 11000) throw error;
    const existing = await orders().findOne({ _id, ownerId });
    if (!existing || existing.immediate !== immediate || existing.product.code !== code || existing.product.version !== version ||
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
    throw ApiError.conflict('PAYMENT_VERIFICATION_FAILED');
  }
  if (payment.status === 'refunded' || payment.amount_refunded === payment.amount) return 'refunded';
  if (payment.status === 'failed') return 'failed';
  if (payment.status !== 'captured' || payment.captured !== true) return 'pending';
  return 'paid';
}

export function periodStart(product, rows, now, immediate = false) {
  if (!product.validityDays) return now;
  const paid = rows.filter(g => !g.revokedAt && !g.trial && g.code !== 'DOMAIN_TRIAL' &&
    g.expiresAt > now && ((product.features.analytics && g.features.analytics) ||
    (product.features.seo && g.features.seo)));
  if (immediate && product.code === 'website_analytics' && paid.length &&
    paid.every(g => g.startsAt <= now && g.used?.analyticsEvents >= g.limits.analyticsEvents)) return now;
  return new Date(Math.max(+now,...paid.map(g=>+g.expiresAt)));
}

async function reconcile(order, id, fetched) {
  const remote = fetched ?? await razorpay('payments/' + parse(paymentId, id));
  const state = paymentState(order, remote, id);
  if (state === 'pending' || state === 'failed') {
    await orders().updateOne({_id:order._id,state:'ready'},{$set:{lastAttempt:{id,state,at:new Date()}}});
    return { state };
  }
  return mongoose.connection.transaction(async session => {
    const current = await orders().findOne({ _id: order._id }, { session });
    if (!current || (current.paymentId && current.paymentId !== id)) {
      throw ApiError.conflict('Conflicting payment. Review required.');
    }
    if (remote.amount_refunded > 0 && state !== 'refunded') {
      await orders().updateOne({_id:order._id},{$set:{refundReview:true,amountRefunded:remote.amount_refunded}},{session});
    }
    if (current.state === 'refunded' || current.state === state) return { state: current.state };
    const now = new Date();
    const _id = 'purchase:' + order._id;
    await orders().updateOne({ _id: order._id }, {
      $set: { state, paymentId: id, [state + 'At']: now },
    }, { session });
    if (state === 'paid') {
      const { code, name, version, limits, features, validityDays } = current.product;
      const {ownerId,domainIds} = current;
      // Serialize captures for the same site before calculating a renewal.
      await mongoose.connection.collection('users').updateOne({_id:new mongoose.Types.ObjectId(ownerId)},
        {$inc:{billingRevision:1}},{session});
      const rows = await grants().find({ownerId,domainIds:domainIds[0],expiresAt:{$gt:now}}, {session}).toArray();
      const startsAt = periodStart(current.product,rows,now,current.immediate);
      await grants().insertOne({
        _id, code, name, version, limits, features, ownerId, domainIds, purchaseId:current._id,
        startsAt, expiresAt: validityDays == null ? null : new Date(+startsAt + validityDays * 86400000),
        used: {}, createdAt:now
      }, {session});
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
  if (!['payment.failed', 'payment.captured', 'order.paid', 'refund.processed'].includes(event?.event)) return;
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

// Repair missed callbacks using the provider's captured payment, never client state.
export async function reconcilePending() {
  if (!checkoutEnabled()) return;
  const now = new Date();
  const pending = await orders().find({state:'ready',key:process.env.RAZORPAY_KEY_ID,
    createdAt:{$lt:new Date(+now-120000),$gt:new Date(+now-7*86400000)},
    $or:[{checkedAt:null},{checkedAt:{$lt:new Date(+now-900000)}}]
  }).sort({checkedAt:1}).limit(5).toArray();
  for (const order of pending) {
    const lock = await orders().updateOne({_id:order._id,state:'ready',checkedAt:order.checkedAt||null},{$set:{checkedAt:now}});
    if (!lock.modifiedCount) continue;
    const remote = await razorpay('orders/'+order.providerId+'/payments');
    const item = remote.items?.find(p=>['captured','refunded'].includes(p.status));
    if (item) await reconcile(order,parse(paymentId,item.id),item);
  }
}
