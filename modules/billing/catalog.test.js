import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { initialProducts, catalogSchema, productSchema } from './catalog.config.js';
import { publicProduct } from './services/catalog.service.js';
import routes from './routes/publicPricing.routes.js';
import Product from '../../models/billing/Product.model.js';
import { errorHandler } from '../../common/errors/errorHandler.js';

const [trial, single, starter] = initialProducts;

test('confirmed prices and validity are stored in integer paise and days', async () => {
  assert.deepEqual(initialProducts.map(p => p.amountPaise), [0, 900, 4900, 9900, 24900]);
  assert.deepEqual(initialProducts.map(p => p.validityDays), [7, null, 30, 30, 30]);
  for (const product of initialProducts) {
    const document = new Product(product);
    await document.validate();
    const dto = publicProduct(document.toObject());
    assert.equal(dto.checkoutEnabled, false);
    assert.equal(dto.preview, true);
    for (const key of ['_id', 'createdAt', 'features', 'limits', 'status']) assert(!(key in dto));
  }
});

test('invalid prices, durations, incomplete benefits and unknown fields fail validation', () => {
  for (const item of [
    { ...trial, amountPaise: 1 }, { ...trial, validityDays: 8 }, { ...single, amountPaise: 899 },
    { ...starter, currency: 'USD' }, { ...starter, amountPaise: 4900.5 },
    { ...starter, validityDays: 29 }, { ...starter, status: 'published' },
    { ...single, status: 'published' }, { ...starter, limits: { auditRuns: -1 } },
    { ...starter, limits: { unknown: 2 } }, { ...starter, autoRenew: true },
  ]) assert.equal(productSchema.safeParse(item).success, false);
  assert.equal(catalogSchema.safeParse([trial, trial]).success, false);
});

test('drafts and retired products stay private', () => {
  for (const status of ['draft', 'retired']) assert.equal(publicProduct({ ...starter, status }), null);
});

test('explicitly configured products expose benefits without enabling checkout', () => {
  const configured = { ...starter, scope: 'domain', status: 'published',
    features: { analytics: false, siteAudit: true, lighthouse: false, csvExport: false, reportDownload: false },
    limits: { websites: 1, analyticsPageviews: 0, analyticsEvents: 0, retentionDays: 1,
      auditRuns: 1, pagesPerAudit: 1, concurrentAudits: 1, lighthouseRuns: 0 },
  };
  assert.equal(publicProduct(configured).limits.auditRuns, 1);
  assert.equal(publicProduct(configured).checkoutEnabled, false);
  configured.limits.auditRuns = 0;
  assert.throws(() => publicProduct(configured));
});

test('public routes validate codes, return visible products only and handle failures', async t => {
  const app = express();
  app.use('/v1/public/products', routes);
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1/public/products';
  const mock = t.mock.method(Product, 'aggregate', pipeline => ({
    option: async () => initialProducts.filter(p => !pipeline[0].$match.code || pipeline[0].$match.code === p.code),
  }));
  const list = await fetch(endpoint);
  assert.equal(list.status, 200);
  assert.equal((await list.json()).data.length, 5);
  assert.equal((await (await fetch(endpoint + '/starter_pass')).json()).data.amountPaise, 4900);
  assert.equal((await fetch(endpoint + '/unknown')).status, 404);
  assert.equal((await fetch(endpoint + '/bad!')).status, 404);
  assert.equal(mock.mock.callCount(), 3);
  mock.mock.mockImplementation(() => { throw Error('private database details'); });
  const unavailable = await fetch(endpoint);
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.text()).includes('private database details'), false);
});

test('launch catalog upgrades previews exactly once and protects custom entries', async () => {
  const { launchProducts } = await import('./launch.config.js');
  const { needsRevision } = await import('./revisions.js');
  const current = new Map(initialProducts.map(p => [p.code, p]));
  const apply = () => launchProducts.filter(item => {
    if (!needsRevision(current.get(item.code), item)) return false;
    current.set(item.code, item);
    return true;
  });
  assert.equal(apply().length, 9);
  assert.equal(apply().length, 0);
  const visible = [...current.values()].map(publicProduct).filter(Boolean);
  assert.equal(visible.length, 8);
  assert.deepEqual(visible.filter(p => p.type === 'one_time').map(p => p.amountPaise), [900,1900,2900,3900]);
  assert.throws(() => needsRevision({ ...trial, name: 'Custom' }, launchProducts[0]), /Custom revision/);
  for (const p of visible) {
    assert.equal(p.limits.analyticsEvents, p.limits.analyticsPageviews);
    if (p.features.siteAudit) assert.equal(p.limits.concurrentAudits, 1);
    await new Product(current.get(p.code)).validate();
  }
  const pack = current.get('ANALYTICS_10K');
  assert.equal(pack.validityDays, 30);
  assert.equal(pack.limits.retentionDays, 30);
});
