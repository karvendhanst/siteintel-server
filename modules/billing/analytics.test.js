import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Domain from '../../models/analytics/AnalyticsDomain.model.js';
import { recordAnalytics, restrictRanges, retentionPolicy } from './services/analyticsBilling.js';
import { productSchema, initialProducts } from './catalog.config.js';

const now = new Date('2026-07-10T16:30:00Z');
const active = {
  startsAt: new Date(0), expiresAt: null, features: { analytics: true, csvExport: false },
  limits: { retentionDays: 7 },
};

test('retention uses active grants only, excluding exact expiry and revocation', () => {
  const expired = { ...active, expiresAt: now, features: { analytics: true, csvExport: true } };
  const revoked = { ...active, revokedAt: now };
  assert.throws(() => retentionPolicy([expired, revoked], now), { statusCode: 402 });
  const policy = retentionPolicy([expired, active, revoked], now);
  assert.equal(policy.csvExport, false);
  assert.equal(policy.since.toISOString(), '2026-07-04T00:00:00.000Z');
  const longer = { ...active, limits: { retentionDays: 30 }, features: expired.features };
  assert.equal(retentionPolicy([active, longer], now).days, 30);
});

test('out-of-window ranges are refused and partial comparisons dropped', () => {
  const policy = retentionPolicy([active], now);
  const current = { start: new Date(0), end: now };
  const previous = { start: new Date(0), end: now };
  assert.equal(restrictRanges(current, previous, policy), null);
  assert.equal(current.start, policy.since);
  assert.throws(() => restrictRanges({ start: new Date(0), end: new Date(1) }, null, policy), { statusCode: 400 });
  assert.equal(restrictRanges(current, previous, null), previous);
});

test('analytics products need a retention decision', () => {
  const offer = { ...initialProducts[0], status: 'published',
    features: { ...active.features, siteAudit: false, lighthouse: false, reportDownload: false },
    limits: { websites: 1, analyticsPageviews: 5, analyticsEvents: 3, retentionDays: 0,
      auditRuns: 0, pagesPerAudit: 0, concurrentAudits: 0, lighthouseRuns: 0 } };
  assert.equal(productSchema.safeParse(offer).success, false);
  offer.limits.retentionDays = 7;
  assert.equal(productSchema.safeParse(offer).success, true);
});

function setup(t) {
  const before = process.env.BILLING_ENFORCE_ANALYTICS;
  const als = mongoose.get('transactionAsyncLocalStorage');
  process.env.BILLING_ENFORCE_ANALYTICS = 'true';
  mongoose.set('transactionAsyncLocalStorage', true);
  t.after(() => {
    if (before === undefined) delete process.env.BILLING_ENFORCE_ANALYTICS;
    else process.env.BILLING_ENFORCE_ANALYTICS = before;
    mongoose.set('transactionAsyncLocalStorage', Boolean(als));
  });
  const session = {};
  const charged = [];
  const grants = {
    find: filter => {
      assert.equal(filter.ownerId, 'owner');
      assert.equal(filter.domainIds, 'site');
      return { toArray: async () => [active] };
    },
    findOneAndUpdate: async (filter, change, options) => {
      assert.equal(options.session, session);
      assert.equal(filter['features.analytics'], true);
      assert.equal(filter.ownerId, 'owner');
      charged.push(change.$inc);
      return {};
    },
  };
  t.mock.method(mongoose.connection, 'transaction', callback => callback(session));
  t.mock.method(mongoose.connection, 'collection', () => grants);
  t.mock.method(Domain, 'findOne', filter => {
    assert.equal(filter.verificationStatus, 'verified');
    assert.equal(filter.isActive, true);
    return { select: () => ({ session: () => ({ lean: async () => ({ ownerId: 'owner' }) }) }) };
  });
  return { charged, grants };
}

for (const meter of ['analyticsPageviews', 'analyticsEvents']) {
  test(meter + ' counts inserts once and skips duplicates and failed writes', async t => {
    const { charged } = setup(t);
    await recordAnalytics('site', meter, Date.now(), async expires => {
      assert.ok(expires > new Date());
      return { inserted: true };
    });
    await recordAnalytics('site', meter, Date.now(), async () => ({ inserted: false }));
    await assert.rejects(recordAnalytics('site', meter, Date.now(), async () => { throw Error('write failed'); }), /write failed/);
    assert.deepEqual(charged, [{ ['used.' + meter]: 1 }]);
  });
}

test('quota denial aborts the transaction and stale beacons never reach persistence', async t => {
  const { grants } = setup(t);
  grants.findOneAndUpdate = async () => null;
  await assert.rejects(recordAnalytics('site', 'analyticsEvents', Date.now(), async () => ({ inserted: true })), { statusCode: 402 });
  await assert.rejects(recordAnalytics('site', 'analyticsEvents', 0, assert.fail), { statusCode: 400 });
  grants.find = () => ({ toArray: async () => [] });
  await assert.rejects(recordAnalytics('site', 'analyticsEvents', Date.now(), assert.fail), { statusCode: 402 });
});
