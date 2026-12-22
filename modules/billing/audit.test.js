import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Domain from '../../models/analytics/AnalyticsDomain.model.js';
import { Audit } from '../../site-audit/models/siteAudit.models.js';
import { createReservedAudit, settleAudit, failQueuedAudit, recoverAuditUsage } from '../../site-audit/services/auditBilling.js';

function fixture(t) {
  const session = {};
  const audit = { _id: 'a1', ownerId: 'owner', projectId: 'site', config: { maxPages: 10 }, status: 'queued' };
  const calls = [];
  let op;
  const grants = {
    findOneAndUpdate: async (filter, update, options) => {
      assert.equal(options.session, session);
      assert.equal(filter.domainIds, 'site');
      assert.equal(filter.ownerId, 'owner');
      assert.equal(filter['features.siteAudit'], true);
      assert.deepEqual(filter.$expr.$and[1], { $gte: ['$limits.pagesPerAudit', 10] });
      calls.push(update.$inc);
      return { _id: 'grant' };
    },
    updateOne: async (_, update) => { calls.push(update.$inc); return { matchedCount: 1 }; },
  };
  const operations = {
    findOne: async () => op,
    insertOne: async data => { op = data; },
    findOneAndUpdate: async (filter, update) => {
      assert.equal(filter._id, op._id);
      if (op.state !== filter.state) return null;
      const old = op;
      op = { ...op, ...update.$set };
      return old;
    },
  };
  t.mock.method(mongoose.connection, 'transaction', fn => fn(session));
  t.mock.method(mongoose.connection, 'collection', name => name === 'billing_grants' ? grants : operations);
  t.mock.method(Domain, 'findOne', () => ({ session: () => ({ lean: () => ({}) }) }));
  t.mock.method(Audit, 'create', async ([doc], options) => {
    assert.equal(options.session, session);
    assert.equal(doc.billingPending, true);
    Object.assign(audit, doc);
  });
  t.mock.method(Audit, 'updateOne', async () => ({}));
  return { audit, calls, grants };
}

test('no eligible grant stops creation before enqueue', async t => {
  const { audit, grants } = fixture(t);
  grants.findOneAndUpdate = async () => null;
  await assert.rejects(createReservedAudit(audit), { statusCode: 402 });
  assert.equal(Audit.create.mock.callCount(), 0);
});

for (const status of ['completed', 'cancelled', 'failed']) {
  test('reserve once and settle ' + status + ' exactly once', async t => {
    const { audit, calls } = fixture(t);
    await createReservedAudit(audit);
    await assert.rejects(createReservedAudit(audit), { statusCode: 409 });
    assert.equal(Audit.create.mock.callCount(), 1);
    await settleAudit(audit);
    assert.equal(calls.length, 1);
    audit.status = status;
    await settleAudit(audit);
    await settleAudit(audit);
    assert.deepEqual(calls, [
      { 'used.auditRuns': 1, 'used.concurrentAudits': 1 },
      { 'used.concurrentAudits': -1, ...(status !== 'completed' && { 'used.auditRuns': -1 }) },
    ]);
  });
}

test('lost publish acknowledgement cannot refund a running job', async t => {
  const { audit, calls } = fixture(t);
  await createReservedAudit(audit);
  t.mock.method(Audit, 'findOneAndUpdate', query => {
    assert.equal(query.status, 'queued');
    return { lean: () => null };
  });
  assert.equal(await failQueuedAudit(audit._id), false);
  assert.equal(calls.length, 1);
});

test('worker sweep restores an abandoned reservation', async t => {
  const { audit, calls } = fixture(t);
  await createReservedAudit(audit);
  t.mock.method(Audit, 'find', () => ({ select: () => ({ limit: () => ({ lean: () => [audit] }) }) }));
  t.mock.method(Audit, 'findOneAndUpdate', (query, update) => {
    assert.equal(query.billingPending, true);
    return { lean: () => ({ ...audit, ...update.$set }) };
  });
  await recoverAuditUsage();
  assert.equal(calls[1]['used.auditRuns'], -1);
});

test('standalone report reserves only its purchased Lighthouse unit and restores unused access', async t => {
  const { audit, calls, grants } = fixture(t);
  audit.standaloneReport = true;
  grants.findOneAndUpdate = async (filter, update) => {
    assert.equal(filter.code, 'LIGHTHOUSE_SINGLE');
    assert.equal(filter['features.lighthouse'], true);
    assert.deepEqual(update.$inc, { 'used.lighthouseRuns': 1 });
    return { _id: 'g' };
  };
  await createReservedAudit(audit);
  audit.status = 'completed';
  await settleAudit(audit);
  assert.deepEqual(calls, [{ 'used.lighthouseRuns': -1 }]);
});
