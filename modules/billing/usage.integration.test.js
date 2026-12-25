import test from 'node:test';
import assert from 'node:assert/strict';
import AnalyticsSession from '../../models/analytics/AnalyticsSession.model.js';
import { WebAnalyticsRepository } from '../web-analytics/repositories/webAnalytics.repository.js';
import { auditSummary } from '../../site-audit/repositories/siteAudit.queries.js';
import { verifyCheckout, processWebhook } from './services/payment.service.js';
import { products } from './catalog.config.js';
import { randomUUID, createHmac } from 'node:crypto';
import mongoose from 'mongoose';
import Domain from '../../models/analytics/AnalyticsDomain.model.js';
import { grantScope } from './services/paymentScope.js';
import { reserveUsage, settleUsage } from './services/access.service.js';
import { recordAnalytics } from './services/analyticsBilling.js';

// Opt in only with an isolated test replica set. Never use application credentials.
const uri = process.env.BILLING_TEST_URI;
test('replica set serializes the final unit, restores it once and rolls back analytics', { skip: !uri }, async t => {
  const url = new URL(uri);
  assert.equal(url.protocol, 'mongodb:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/');
  url.pathname = '/siteintel_test_' + randomUUID().replaceAll('-', '');
  url.searchParams.set('directConnection', 'true');
  mongoose.set('transactionAsyncLocalStorage', true);
  await mongoose.connect(url.toString(), { serverSelectionTimeoutMS: 3000, autoIndex: false });
  try {
    const db = mongoose.connection;
    const ownerId = String(new mongoose.Types.ObjectId());
    const domainId = randomUUID();
    await Domain.collection.insertOne({ ownerId, domainId, verificationStatus: 'verified', isActive: true });
    await db.createCollection('billing_operations');
    const grants = db.collection('billing_grants');
    await grants.insertOne({
      _id: 'fixture', code:'site_audit', ownerId, domainIds: [domainId], startsAt: new Date(0), expiresAt: null,
      features: { siteAudit: true, analytics: true }, used: {},
      limits: { auditRuns: 1, concurrentAudits: 1, pagesPerAudit: 5, analyticsEvents: 0, retentionDays: 1 },
    });
    const scopes = db.collection('billing_grants');
    const fixtures = [{paymentMode:'live'}, {paymentMode:'test'}, {}].map((fields,i)=>({
      ...fields, purchaseId:String(i), _id:'order'+i
    }));
    await scopes.insertMany(fixtures);
    const ids = env => scopes.distinct('_id',grantScope(env));
    assert.deepEqual((await ids({NODE_ENV:'production',RAZORPAY_MODE:'test'})).sort(),['fixture','order0']);
    assert.deepEqual((await ids({RAZORPAY_MODE:'test'})).sort(),['fixture','order1','order2']);
    await t.test('analytics schema, unique index, aggregation and audit pipelines', async () => {
      await AnalyticsSession.createIndexes();
      await assert.rejects(new AnalyticsSession({ domainId }).validate(), { name:'ValidationError' });
      const session = { domainId, sessionId:randomUUID(), visitorId:'visitor', pageCount:3 };
      await AnalyticsSession.create(session);
      await assert.rejects(AnalyticsSession.create(session), { code:11000 });
      const summary = await WebAnalyticsRepository.getSummary({ domainId });
      assert.equal(summary.visits,1);
      assert.equal(summary.views,3);
      const _id = new mongoose.Types.ObjectId();
      const report = await auditSummary({ _id, status:'running', pagesCrawled:0 });
      assert.equal(report.audit.id,String(_id));
    });
    const attempts = await Promise.allSettled(['a','b'].map(operationId => reserveUsage({
      ownerId, domainId, operationId, meter: 'auditRuns', pages: 5,
    })));
    assert.equal(attempts.filter(item => item.status === 'fulfilled').length, 1);
    assert.ok([402,409].includes(attempts.find(item => item.status === 'rejected').reason.statusCode));
    const op = await db.collection('billing_operations').findOne({ ownerId });
    const releases = await Promise.all([1, 2].map(() => settleUsage(ownerId, op.operationId, 'released')));
    assert.equal(releases.filter(Boolean).length, 1);
    const grant = await grants.findOne({ ownerId });
    assert.equal(grant.used.auditRuns, 0);
    assert.equal(grant.used.concurrentAudits, 0);

    const Source = mongoose.model('BillingTestSource', new mongoose.Schema({ domainId: String }));
    await Source.createCollection();
    await assert.rejects(recordAnalytics(domainId, 'analyticsEvents', Date.now(), async () => {
      await Source.create({ domainId });
      return { inserted: true };
    }), { statusCode: 402 });
    assert.equal(await Source.countDocuments(), 0);

    await t.test('concurrent live-mode callback and webhooks activate exactly once', async t => {
      const env = { NODE_ENV:'production', RAZORPAY_MODE:'live', RAZORPAY_CHECKOUT_ENABLED:'false',
        RAZORPAY_KEY_ID:'rzp_live_fixture', RAZORPAY_KEY_SECRET:'fixture-api-secret',
        RAZORPAY_WEBHOOK_SECRET:'fixture-hook-secret' };
      for (const [name,value] of Object.entries(env)) {
        const previous = process.env[name];
        t.after(()=>{ if (previous === undefined) delete process.env[name]; else process.env[name]=previous; });
        process.env[name] = value;
      }
      const product = products[0];
      const payment = {id:'pay_fixture',order_id:'order_fixture',amount:product.amountPaise,
        currency:product.currency,status:'captured',captured:true,amount_refunded:0};
      t.mock.method(globalThis,'fetch',async () => Response.json(payment));
      await db.collection('users').insertOne({_id:new mongoose.Types.ObjectId(ownerId)});
      await db.collection('billing_orders').insertOne({_id:'race',providerId:payment.order_id,
        ownerId,domainIds:[domainId],paymentMode:'live',key:env.RAZORPAY_KEY_ID,product,state:'ready'});
      const sign = (body,secret)=>createHmac('sha256',secret).update(body).digest('hex');
      const body = Buffer.from(JSON.stringify({event:'payment.captured',payload:{payment:{entity:payment}}}));
      const hook = ()=>processWebhook(body,sign(body,env.RAZORPAY_WEBHOOK_SECRET));
      await Promise.all([hook(),hook(),verifyCheckout(ownerId,{
        razorpay_order_id:payment.order_id,razorpay_payment_id:payment.id,
        razorpay_signature:sign(payment.order_id+'|'+payment.id,env.RAZORPAY_KEY_SECRET)
      })]);
      assert.equal(await grants.countDocuments({purchaseId:'race',paymentMode:'live'}),1);
      assert.equal((await db.collection('users').findOne({_id:new mongoose.Types.ObjectId(ownerId)})).billingRevision,1);
    });
  } finally {
    await mongoose.disconnect();
  }
});
