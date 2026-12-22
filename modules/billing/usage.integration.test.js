import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Domain from '../../models/analytics/AnalyticsDomain.model.js';
import { reserveUsage, settleUsage } from './services/access.service.js';
import { recordAnalytics } from './services/analyticsBilling.js';

// Opt in only with an isolated test replica set. Never use application credentials.
const uri = process.env.BILLING_TEST_URI;
test('replica set serializes the final unit, restores it once and rolls back analytics', { skip: !uri }, async () => {
  const url = new URL(uri);
  assert.equal(url.protocol, 'mongodb:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/');
  url.pathname = '/siteintel_test_' + randomUUID().replaceAll('-', '');
  url.searchParams.set('directConnection', 'true');
  mongoose.set('transactionAsyncLocalStorage', true);
  process.env.BILLING_ENFORCE_ANALYTICS = 'true';
  await mongoose.connect(url.toString(), { serverSelectionTimeoutMS: 3000, autoIndex: false });
  try {
    const db = mongoose.connection;
    const ownerId = String(new mongoose.Types.ObjectId());
    const domainId = randomUUID();
    await Domain.collection.insertOne({ ownerId, domainId, verificationStatus: 'verified', isActive: true });
    await db.createCollection('billing_operations');
    const grants = db.collection('billing_grants');
    await grants.insertOne({
      _id: 'fixture', ownerId, domainIds: [domainId], startsAt: new Date(0), expiresAt: null,
      features: { siteAudit: true, analytics: true }, used: {},
      limits: { auditRuns: 1, concurrentAudits: 1, pagesPerAudit: 5, analyticsEvents: 0, retentionDays: 1 },
    });
    const attempts = await Promise.allSettled(['a','b'].map(operationId => reserveUsage({
      ownerId, domainId, operationId, meter: 'auditRuns', pages: 5,
    })));
    assert.equal(attempts.filter(item => item.status === 'fulfilled').length, 1);
    assert.equal(attempts.find(item => item.status === 'rejected').reason.statusCode, 402);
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
  } finally {
    await mongoose.disconnect();
  }
});
