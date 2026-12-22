import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import express from 'express';
import mongoose from 'mongoose';
import { errorHandler } from '../../common/errors/errorHandler.js';
import Domain from '../../models/analytics/AnalyticsDomain.model.js';
import { initialProducts } from './catalog.config.js';
import { releaseIssues } from './release.js';
import { requireDownload } from './services/access.service.js';
import { checkoutEnabled } from './services/razorpay.js';
import routes, { webhook } from './routes/payment.routes.js';

const sample = {
  NODE_ENV: 'production', FRONTEND_ORIGINS: 'https://app.example.test',
  MONGO_URL: 'mock', VALKEY_URL: 'mock', RABBITMQ_URL: 'mock',
  RAZORPAY_KEY_ID: 'rzp_live_fixture', RAZORPAY_KEY_SECRET: 'fixture-api',
  RAZORPAY_WEBHOOK_SECRET: 'fixture-hook', RAZORPAY_CHECKOUT_ENABLED: 'true',
  BILLING_ENFORCE_ANALYTICS: 'true', BILLING_ENFORCE_AUDITS: 'true', BILLING_ENFORCE_LIGHTHOUSE: 'true',
};

function configure(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const before = process.env[name];
    t.after(() => { if (before === undefined) delete process.env[name]; else process.env[name] = before; });
    process.env[name] = value;
  }
}

test('production check rejects previews and distinguishes configuration from deployment', () => {
  assert.equal(releaseIssues(sample, initialProducts).length, 5);
  const products = initialProducts.map(p => ({
    ...p, status: 'published', startingPrice: false, scope: 'domain',
    features: { siteAudit: true, analytics: false, lighthouse: false, csvExport: false, reportDownload: false },
    limits: { websites: 1, auditRuns: 1, concurrentAudits: 1, pagesPerAudit: 1, retentionDays: 0,
      analyticsEvents: 0, analyticsPageviews: 0, lighthouseRuns: 0 },
  }));
  assert.deepEqual(releaseIssues(sample, products), []);
  const issues = releaseIssues({ ...sample, RAZORPAY_WEBHOOK_SECRET: sample.RAZORPAY_KEY_SECRET,
    FRONTEND_ORIGINS: '*' }, products);
  assert.equal(issues.length, 2);
  assert.ok(!issues.join().includes(sample.RAZORPAY_KEY_SECRET));
});

test('live checkout is closed when any meter is off', t => {
  configure(t, sample);
  assert.ok(checkoutEnabled());
  for (const key of Object.keys(sample).filter(k => k.startsWith('BILLING_'))) {
    process.env[key] = 'false';
    assert.equal(checkoutEnabled(), false);
    process.env[key] = 'true';
  }
});

test('downloads require the same active grant to cover the service and download', async t => {
  configure(t, sample);
  const audit = { ownerId: 'owner', projectId: 'site' };
  t.mock.method(Domain, 'findOne', filter => {
    assert.equal(filter.ownerId, 'owner');
    assert.equal(filter.verificationStatus, 'verified');
    return { session: () => ({ lean: async () => ({}) }) };
  });
  let allow = false;
  t.mock.method(mongoose.connection, 'collection', () => ({
    findOne: async filter => {
      assert.equal(filter.ownerId, 'owner');
      assert.equal(filter.domainIds, 'site');
      assert.equal(filter.revokedAt, null);
      assert.ok(filter.$or[1].expiresAt.$gt instanceof Date);
      assert.ok(filter['features.siteAudit'] && filter['features.csvExport'] ||
        filter['features.lighthouse'] && filter['features.reportDownload']);
      return allow ? { _id: 'grant' } : null;
    },
  }));
  for (const feature of ['csvExport', 'reportDownload']) {
    allow = false;
    await assert.rejects(requireDownload(audit, feature), { statusCode: 403 });
    allow = true;
    await requireDownload(audit, feature);
  }
});

test('billing HTTP endpoints reject anonymous users and verify original webhook bytes', async t => {
  configure(t, sample);
  const app = express();
  app.post('/webhook', express.raw({ type: 'application/json', inflate: false }), webhook);
  app.use(express.json(), routes, errorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const root = 'http://127.0.0.1:' + server.address().port;
  for (const path of ['/orders','/verify','/payments']) {
    const response = await fetch(root + path, { method: path === '/payments' ? 'GET' : 'POST' });
    assert.equal(response.status, 401);
  }
  const body = '{ "event" : "ignored" }';
  const signature = createHmac('sha256', sample.RAZORPAY_WEBHOOK_SECRET).update(body).digest('hex');
  const send = payload => fetch(root + '/webhook', { method: 'POST', body: payload,
    headers: { 'content-type': 'application/json', 'x-razorpay-signature': signature } });
  assert.equal((await send(body)).status, 200);
  assert.equal((await send(body + ' ')).status, 403);
});

test('explicit Razorpay test mode rejects live credentials and production checkout', async () => {
  const { assertPaymentMode } = await import('./services/razorpay.js');
  const env = { RAZORPAY_MODE:'test', RAZORPAY_KEY_ID:'rzp_test_fixture', NODE_ENV:'development' };
  assert.doesNotThrow(() => assertPaymentMode(env));
  assert.throws(() => assertPaymentMode({ ...env, RAZORPAY_KEY_ID:'rzp_live_fixture' }), { statusCode:503 });
  assert.throws(() => assertPaymentMode({ ...env, NODE_ENV:'production' }), { statusCode:503 });
});
