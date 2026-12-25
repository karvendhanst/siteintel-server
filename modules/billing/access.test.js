import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Domain from '../../models/analytics/AnalyticsDomain.model.js';
import { describeAccess, reservationFilter, reserveUsage, settleUsage } from './services/access.service.js';

const domain = { ownerId: 'a', domainId: 'd', host: 'www.Example.com', isActive: true,
  verificationStatus: 'verified', verifiedAt: new Date('2026-01-01') };
test('exclusive expiry, revocation and remaining usage', () => {
  const grant = {startsAt:domain.verifiedAt,expiresAt:new Date('2026-01-08'),domainIds:['d'],
    used:{},limits:{auditRuns:2},features:{siteAudit:true}};
  grant.used.auditRuns = 1;
  assert.equal(describeAccess(grant, domain.verifiedAt).remaining.auditRuns, 1);
  assert.equal(describeAccess(grant, new Date('2026-01-08')).remaining.auditRuns, 0);
  assert.equal(describeAccess({ ...grant, revokedAt: new Date() }, domain.verifiedAt).active, false);
});

test('reject invalid charges and constrain audits by owner, website, pages and concurrency', () => {
  const filter = (meter, amount, pages) => reservationFilter('a', 'd', meter, amount, pages, new Date());
  assert.throws(() => filter('unknown', 1));
  assert.throws(() => filter('analyticsEvents', -1));
  assert.throws(() => filter('auditRuns', 1, 0));
  const query = filter('auditRuns', 1, 15);
  assert.equal(query.ownerId, 'a');
  assert.equal(query.domainIds, 'd');
  assert.equal(query['features.siteAudit'], true);
  assert.equal(query.$expr.$and.length, 3);
});

test('duplicate reservations and repeated failure delivery change counters once', async t => {
  const calls = [];
  let op;
  const grants = {
    findOne: async () => null,
    findOneAndUpdate: async (_, update) => { calls.push(update.$inc); return { _id: 'g' }; },
    updateOne: async (_, update) => { calls.push(update.$inc); return { matchedCount: 1 }; },
  };
  const operations = {
    findOne: async () => op,
    insertOne: async row => { op = row; },
    findOneAndUpdate: async (filter, update) => {
      if (op.state !== filter.state) return null;
      const prior = op;
      op = { ...op, ...update.$set };
      return prior;
    },
  };
  t.mock.method(mongoose.connection, 'transaction', fn => fn({}));
  t.mock.method(mongoose.connection, 'collection', name => name === 'billing_slots' ? {updateOne:async()=>({modifiedCount:1}),updateMany:async()=>({})} : name === 'billing_grants' ? grants : operations);
  t.mock.method(Domain, 'findOne', filter => ({ session: () => ({ lean: () => filter.ownerId === 'a' ? domain : null }) }));
  const request = { ownerId: 'a', domainId: 'd', operationId: 'job', meter: 'auditRuns', pages: 5 };
  await assert.rejects(reserveUsage({ ...request, ownerId: 'other' }), { statusCode: 403 });
  assert.equal((await reserveUsage(request)).duplicate, false);
  assert.equal((await reserveUsage(request)).duplicate, true);
  await assert.rejects(reserveUsage({ ...request, pages: 10 }), { statusCode: 409 });
  assert.equal(await settleUsage('a', 'job', 'released'), true);
  assert.equal(await settleUsage('a', 'job', 'released'), false);
  assert.deepEqual(calls, [
    { 'used.auditRuns': 1, 'used.concurrentAudits': 1 },
    { 'used.auditRuns': -1, 'used.concurrentAudits': -1 },
  ]);
});
