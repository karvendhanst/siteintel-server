import { grantScope } from './paymentScope.js';
﻿import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../common/errors/ApiError.js';
import Domain from '../../../models/analytics/AnalyticsDomain.model.js';
import { listProducts } from './catalog.service.js';
import { assertPaymentMode, authenticateSignature, checkoutEnabled, razorpay } from './razorpay.js';

const orders = () => mongoose.connection.collection('billing_orders');
const grants = () => mongoose.connection.collection('billing_grants');
const paymentId = z.string().regex(/^pay_[a-zA-Z0-9]{1,64}$/);
const orderInput = z.object({
  code: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
  version: z.number().int().positive(),
  domainIds: z.array(z.string().uuid()).min(1),
  immediate: z.boolean().default(false),
  expectedAmountPaise: z.number().int().positive().optional(),
  upgradeFrom: z.string().max(100).optional(),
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

function checkOrderMode(order) {
  const mode = assertPaymentMode();
  if ((order.paymentMode !== undefined && order.paymentMode !== mode) ||
      typeof order.key !== 'string' || !order.key.startsWith('rzp_' + mode + '_')) {
    throw ApiError.conflict('Payment environment mismatch.');
  }
  return mode;
}

function checkout(order) {
  const mode = checkOrderMode(order);
  if (!checkoutEnabled() || order.key !== process.env.RAZORPAY_KEY_ID) {
    throw ApiError.serviceUnavailable('Checkout unavailable.');
  }
  if (order.upgrade && Date.now() - order.createdAt > 900000) throw ApiError.conflict('Upgrade quote expired. Review the updated total.');
  if (order.state !== 'ready') throw ApiError.conflict('Order is ' + order.state + '.');
  return { mode, key: order.key, order_id: order.providerId, amount: order.product.amountPaise,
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

export function upgradeSource(rows, now) {
  const paid = rows.filter(g => !g.revokedAt && !g.trial && g.code !== 'DOMAIN_TRIAL' &&
    g.expiresAt > now && (g.features.analytics || g.features.seo));
  const [source] = paid;
  if (paid.length === 1 && source.code === 'website_analytics' && source.purchaseId &&
      source.domainIds.length === 1 && source.startsAt <= now && source.limits.analyticsEvents > 0) return source;
}

async function quote(ownerId, selection, product) {
  const now = new Date();
  const domainIds = selection.domainIds[0];
  const rows = await grants().find({...grantScope(), ownerId, domainIds, expiresAt:{$gt:now}}).toArray();
  const startsAt = periodStart(product,rows,now);
  const expiresAt = new Date(+startsAt+product.validityDays*86400000);
  return {mode:assertPaymentMode(),startsAt,expiresAt,amountPaise:product.amountPaise,
    ...(product.features.siteAudit && {auditStartsAt:now,auditExpiresAt:new Date(+now+product.validityDays*86400000)}),
    currency:product.currency,taxPaise:0};
}

export async function previewOrder(ownerId,input) {
  const selection = parse(orderInput.omit({requestId:true,expectedAmountPaise:true,upgradeFrom:true}),input);
  return quote(ownerId,selection,await validateSelection(ownerId,selection));
}

export async function createOrder(ownerId,input) {
  const selection = parse(orderInput,input);
  const {code,version,domainIds,requestId,immediate,expectedAmountPaise,upgradeFrom} = selection;
  const catalog = await validateSelection(ownerId,selection);
  const _id = createHash('sha256').update(ownerId + ':' + requestId).digest('hex').slice(0, 40);
  function reuse(existing) {
    if (!existing || existing.immediate !== immediate || existing.product.code !== code || existing.product.version !== version ||
        existing.domainIds.join() !== domainIds.join() || existing.upgrade?.upgradeFrom !== upgradeFrom ||
        (expectedAmountPaise !== undefined && existing.product.amountPaise !== expectedAmountPaise))
      throw ApiError.conflict('Request ID already used.');
    return checkout(existing);
  }
  const existing = await orders().findOne({_id,ownerId});
  if (existing) return reuse(existing);
  if (upgradeFrom || immediate || (expectedAmountPaise !== undefined && expectedAmountPaise !== catalog.amountPaise))
    throw ApiError.conflict('Review the full price and scheduled period before paying.');
  const product = catalog;
  const order = { _id, ownerId, product, domainIds, immediate, paymentMode: assertPaymentMode(), key: process.env.RAZORPAY_KEY_ID,
    state:'creating', createdAt:new Date() };
  try {
    await orders().insertOne(order);
  } catch (error) {
    if (error.code !== 11000) throw error;
    return reuse(await orders().findOne({_id,ownerId}));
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
  if (!payment || !Number.isSafeInteger(payment.amount) || payment.amount <= 0 ||
      !Number.isSafeInteger(payment.amount_refunded) || payment.amount_refunded < 0 ||
      payment.amount_refunded > payment.amount || payment.id !== id || payment.order_id !== order.providerId ||
      payment.amount !== order.product.amountPaise || payment.currency !== order.product.currency) {
    throw ApiError.conflict('PAYMENT_VERIFICATION_FAILED');
  }
  if (payment.amount_refunded === payment.amount) return 'refunded';
  if (payment.status === 'refunded') throw ApiError.conflict('Inconsistent refund amount.');
  if (payment.status === 'failed') return 'failed';
  if (payment.status !== 'captured' || payment.captured !== true) return 'pending';
  return 'paid';
}

// Use the order snapshot even if the catalog has since changed.
export function splitPurchase(grant, days) {
  if (grant.version !== 2 || grant.code !== 'all_access') return [grant];
  const {analyticsPageviews, retentionDays, graceDays, ...audit} = grant.limits;
  return [
    {...grant, productKey:'website_analytics', features:{...grant.features,siteAudit:false,lighthouse:false},
      limits:{websites:grant.limits.websites,analyticsPageviews,retentionDays,graceDays}},
    {...grant, _id:grant._id+':audit', productKey:'site_audit', features:{...grant.features,analytics:false},
      limits:audit, startsAt:grant.createdAt, expiresAt:new Date(+grant.createdAt+days*86400000)}
  ];
}

export function periodStart(product, rows, now, immediate = false) {
  if (!product.validityDays) return now;
  const paid = rows.filter(g => !g.revokedAt && !g.trial && g.code !== 'DOMAIN_TRIAL' &&
    g.expiresAt > now && ((product.features.analytics && g.features.analytics) ||
    (product.features.seo && g.features.seo)));
  if (product.version === 1 && immediate && product.code === 'website_analytics' && paid.length &&
    paid.every(g => g.startsAt <= now && g.used?.analyticsEvents >= g.limits.analyticsEvents)) return now;
  return new Date(Math.max(+now,...paid.map(g=>+g.expiresAt)));
}

async function reconcile(order, id, fetched) {
  checkOrderMode(order);
  const remote = fetched ?? await razorpay('payments/' + parse(paymentId, id));
  const state = paymentState(order, remote, id);
  if (state === 'pending' || state === 'failed') {
    await orders().updateOne({_id:order._id,state:'ready'},{$set:{lastAttempt:{id,state,at:new Date()}}});
    return { state };
  }
  const result = await mongoose.connection.transaction(async session => {
    const current = await orders().findOne({ _id: order._id }, { session });
    if (!current || (current.paymentId && current.paymentId !== id)) {
      throw ApiError.conflict('Conflicting payment. Review required.');
    }
    const paymentMode = checkOrderMode(current);
    paymentState(current, remote, id);
    if (current.state === 'refunded') return { state: current.state };
    if (remote.amount_refunded > 0 && state !== 'refunded') {
      await orders().updateOne({_id:order._id},{$set:{refundReview:true,amountRefunded:remote.amount_refunded}},{session});
    }
    if (current.state === state) return { state: current.upgradeReview ? 'review' : current.state };
    const now = new Date();
    const _id = 'purchase:' + order._id;
    await orders().updateOne({ _id: order._id }, {
      $set: { state, paymentId: id, [state + 'At']: now,
        ...(state === 'refunded' && { refundReview: false, amountRefunded: remote.amount_refunded }) },
    }, { session });
    if (state === 'paid') {
      const { code, name, version, limits, features, validityDays } = current.product;
      const {ownerId,domainIds} = current;
      // Serialize captures for the same site before calculating a renewal.
      await mongoose.connection.collection('users').updateOne({_id:new mongoose.Types.ObjectId(ownerId)},
        {$inc:{billingRevision:1}},{session});
      const rows = await grants().find({...grantScope(), ownerId,domainIds:domainIds[0],expiresAt:{$gt:now}}, {session}).toArray();
      if (current.upgrade) {
        const source = upgradeSource(rows,now);
        const initiated = remote.created_at ? remote.created_at * 1000 : +now;
        const valid = source?.purchaseId === current.upgrade.upgradeFrom &&
          initiated <= +current.createdAt + 900000 &&
          await orders().findOne({_id:source.purchaseId,ownerId,state:'paid',refundReview:{$ne:true}},{session});
        if (!valid) {
          await orders().updateOne({_id:current._id},{$set:{upgradeReview:true,refundReview:true}},{session});
          return {state:'review'};
        }
        await grants().updateOne({_id:source._id},{$set:{revokedAt:now,upgradedBy:current._id}},{session});
      }
      const startsAt = current.upgrade ? now : periodStart(current.product,rows,now,current.immediate);
      const grant = {
        _id, paymentMode, code, name, version, limits, features, ownerId, domainIds, purchaseId:current._id,
        startsAt, expiresAt: validityDays == null ? null : new Date(+startsAt + validityDays * 86400000),
        used: {}, createdAt:now, updatedAt:now
      };
      await grants().insertMany(splitPurchase(grant,validityDays), {session});
    } else {
      await grants().updateMany({ purchaseId:current._id,ownerId:current.ownerId }, { $set: { revokedAt: now,updatedAt:now } }, {session});
      if (current.upgrade && !current.upgradeReview) {
        const purchaseId = current.upgrade.upgradeFrom;
        if (await orders().findOne({_id:purchaseId,state:'paid',refundReview:{$ne:true}},{session})) {
          await grants().updateOne({purchaseId,upgradedBy:current._id},
            {$unset:{revokedAt:'',upgradedBy:''}},{session});
        }
      }
    }
    return { state };
  });
  console.info(JSON.stringify({event:'billing.reconciled',order:order._id,mode:order.paymentMode,
    state:result.state,refundPaise:remote.amount_refunded}));
  return result;
}

// Dismissal is informative only. A later verified capture always wins.
export async function dismissCheckout(ownerId,input) {
  const {orderId} = parse(z.object({orderId:z.string().regex(/^order_[a-zA-Z0-9]{1,64}$/)}).strict(),input);
  await orders().updateOne({ownerId,providerId:orderId,paymentMode:assertPaymentMode(),state:'ready'},
    {$set:{dismissedAt:new Date()}});
  return {success:true};
}

export async function verifyCheckout(ownerId, input) {
  const data = parse(confirmation, input);
  const order = await orders().findOne({ ownerId, providerId: data.razorpay_order_id });
  if (!order) throw ApiError.notFound('Order not found.');
  checkOrderMode(order);
  authenticateSignature(order.providerId + '|' + data.razorpay_payment_id,
    data.razorpay_signature, process.env.RAZORPAY_KEY_SECRET);
  return reconcile(order, data.razorpay_payment_id);
}

export async function processWebhook(raw, signature) {
  if (!Buffer.isBuffer(raw)) throw ApiError.badRequest('Expected JSON.');
  assertPaymentMode();
  authenticateSignature(raw, signature, process.env.RAZORPAY_WEBHOOK_SECRET);
  let event;
  try { event = JSON.parse(raw.toString('utf8')); }
  catch { throw ApiError.badRequest('Invalid webhook payload.'); }
  if (!['payment.failed', 'payment.captured', 'order.paid', 'refund.processed'].includes(event?.event)) return;
  const refund = event.event === 'refund.processed';
  const id = parse(paymentId, refund ? event.payload?.refund?.entity?.payment_id : event.payload?.payment?.entity?.id);
  const fetched = refund ? await razorpay('payments/' + id) : undefined;
  const providerId = refund ? fetched.order_id : event.payload?.payment?.entity?.order_id;
  if (typeof providerId !== 'string' || !/^order_[a-zA-Z0-9]{1,64}$/.test(providerId) ||
      (event.payload?.order && event.payload.order.entity?.id !== providerId)) throw ApiError.badRequest('Invalid order.');
  const order = await orders().findOne({ providerId });
  if (!order) return;
  if (refund && !fetched.amount_refunded) throw ApiError.serviceUnavailable('Refund pending.');
  const result = await reconcile(order, id, fetched);
  if (result.state === 'pending') throw ApiError.serviceUnavailable('Capture pending.');
}

// Repair missed callbacks using the provider's captured payment, never client state.
export async function reconcilePending() {
  try { assertPaymentMode(); } catch { return; }
  const now = new Date();
  const pending = await orders().find({state:'ready',key:process.env.RAZORPAY_KEY_ID,
    createdAt:{$lt:new Date(+now-120000),$gt:new Date(+now-7*86400000)},
    $or:[{checkedAt:null},{checkedAt:{$lt:new Date(+now-900000)}}]
  }).sort({checkedAt:1}).limit(5).toArray();
  for (const order of pending) {
    if (order.paymentMode !== undefined && order.paymentMode !== process.env.RAZORPAY_MODE) continue;
    const lock = await orders().updateOne({_id:order._id,state:'ready',checkedAt:order.checkedAt||null},{$set:{checkedAt:now}});
    if (!lock.modifiedCount) continue;
    const remote = await razorpay('orders/'+order.providerId+'/payments');
    const item = remote.items?.find(p=>['captured','refunded'].includes(p.status));
    if (item) await reconcile(order,parse(paymentId,item.id),item);
  }
}
