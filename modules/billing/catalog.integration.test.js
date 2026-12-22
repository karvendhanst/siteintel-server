// Optional database test. Run only against an isolated local replica set.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Product from '../../models/billing/Product.model.js';
import { listProducts } from './services/catalog.service.js';
import { launchProducts } from './launch.config.js';

const uri = process.env.CATALOG_TEST_URI;
test('catalog seeding, version selection and retirement', { skip: !uri }, async () => {
  const url = new URL(uri);
  assert.equal(url.protocol, 'mongodb:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/');
  url.pathname = '/catalog_test_' + randomUUID().replaceAll('-', '');
  const testUri = url.toString();
  const seed = () => execFileSync(process.execPath, ['scripts/seed-products.js', '--apply'], {
    env: { ...process.env, MONGO_URL: testUri }, encoding: 'utf8',
  });
  await mongoose.connect(testUri, { serverSelectionTimeoutMS: 5000 });
  try {
    assert.deepEqual(await listProducts(), []);
    assert.match(seed(), /Inserted 9/);
    assert.match(seed(), /Inserted 0/);
    assert.equal((await listProducts()).length, 8);
    const original = launchProducts[2];
    const next = { ...original, amountPaise: 5550, version: 3 };
    await Product.create(next);
    await assert.rejects(Product.create(next), { code: 11000 });
    await Product.create({ ...next, version: 4, status: 'draft' });
    assert.equal((await listProducts(original.code))[0].amountPaise, 5550);
    await Product.create({ ...next, version: 5, status: 'retired' });
    assert.deepEqual(await listProducts(original.code), []);
    assert.match(seed(), /Inserted 0/);
    assert.equal((await listProducts()).length, 7);
  } finally {
    await mongoose.disconnect();
  }
});
