import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Domain from '../../models/analytics/AnalyticsDomain.model.js';
import { Audit } from '../../site-audit/models/siteAudit.models.js';
import { executeReport, recoverReportUsage } from '../../site-audit/services/lighthouseBilling.js';

function fixture(t, allowance = 1) {
  const session = {};
  const ledger = new Map();
  let runs = 0;
  const grants = {
    findOneAndUpdate: async (filter, update) => {
      assert.equal(filter['features.lighthouse'], true);
      assert.equal(filter.domainIds, 'verified');
      assert.equal(update.$inc['used.lighthouseRuns'], 1);
      if (allowance < 1) return null;
      allowance--;
      return { _id: 'g' };
    },
    updateOne: async (_, update) => {
      allowance -= update.$inc['used.lighthouseRuns'];
      return { matchedCount: 1 };
    },
  };
  const operations = {
    findOne: async q => ledger.get(q._id),
    insertOne: async op => ledger.set(op._id, op),
    findOneAndUpdate: async (filter, update) => {
      const prior = ledger.get(filter._id);
      if (prior?.state !== filter.state) return null;
      ledger.set(filter._id, { ...prior, ...update.$set });
      return prior;
    },
    find: q => {
      assert.equal(q.meter, 'lighthouseRuns');
      assert.equal(q.state, 'reserved');
      assert.ok(q.createdAt.$lt < new Date());
      return { limit: () => ({ toArray: async () => [...ledger.values()] }) };
    },
  };
  t.mock.method(mongoose.connection, 'transaction', async fn => {
    const before = new Map(ledger);
    try { return await fn(session); }
    catch (err) {
      ledger.clear();
      for (const [k,v] of before) ledger.set(k,v);
      throw err;
    }
  });
  t.mock.method(mongoose.connection, 'collection', name => name === 'billing_grants' ? grants : operations);
  t.mock.method(Domain, 'findOne', () => ({ session: () => ({ lean: () => ({}) }) }));
  t.mock.method(Audit, 'exists', () => ({ session: async () => true }));
  const signal = { aborted: false };
  const args = {
    audit: { _id: 'a', ownerId: 'owner', projectId: 'verified', meterLighthouse: true },
    page: { _id: 'p', url: 'https://example.test' }, strategy: 'mobile', signal,
    run: async () => { runs++; return { summary: { performanceScore: 90 } }; },
    save: async doc => doc.commit(async s => assert.equal(s, session)),
  };
  return { args, runs: () => runs, left: () => allowance, ledger };
}

test('mobile and desktop are distinct and a redelivery cannot spend twice', async t => {
  const f = fixture(t, 2);
  assert.equal(await executeReport(f.args), 'completed');
  assert.equal(await executeReport(f.args), 'duplicate');
  assert.equal(await executeReport({ ...f.args, strategy: 'desktop' }), 'completed');
  assert.equal(f.runs(), 2);
  assert.equal(f.left(), 0);
});

test('quota denial skips Chrome and storage', async t => {
  const f = fixture(t, 0);
  assert.equal(await executeReport(f.args), 'unavailable');
  assert.equal(f.runs(), 0);
  assert.equal(f.ledger.size, 0);
});

for (const reason of ['runtime', 'launch', 'storage', 'abort']) {
  test(reason + ' failure restores the report allowance', async t => {
    const f = fixture(t);
    if (reason === 'runtime') f.args.run = async () => ({ summary: { runtimeError: 'no paint' } });
    if (reason === 'launch') f.args.run = async () => { throw Error('Chrome unavailable'); };
    if (reason === 'abort') f.args.run = async () => { f.args.signal.aborted = true; };
    if (reason === 'storage') {
      f.args.save = doc => doc.commit(async () => { throw Error('write failed'); });
      await assert.rejects(executeReport(f.args), /write failed/);
    } else assert.equal(await executeReport(f.args), reason === 'abort' ? 'cancelled' : 'failed');
    assert.equal(f.left(), 1);
    assert.equal([...f.ledger.values()][0].state, 'released');
  });
}

test('recovery fences out late results after restoring stale usage', async t => {
  const f = fixture(t);
  f.args.run = async () => {
    await recoverReportUsage();
    return { summary: {} };
  };
  await assert.rejects(executeReport(f.args), /reservation expired/);
  assert.equal(f.left(), 1);
});

test('legacy audits run without touching usage', async t => {
  const f = fixture(t, 0);
  f.args.audit.meterLighthouse = false;
  f.args.save = async doc => assert.equal(doc.commit, undefined);
  assert.equal(await executeReport(f.args), 'completed');
  assert.equal(f.ledger.size, 0);
});
