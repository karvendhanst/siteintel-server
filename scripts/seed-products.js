import { launchProducts } from '../modules/billing/launch.config.js';
import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { needsRevision } from '../modules/billing/revisions.js';
import mongoose from 'mongoose';
import Product from '../models/billing/Product.model.js';
import { catalogSchema } from '../modules/billing/catalog.config.js';

async function run() {
  const args = process.argv.slice(2);
  const file = args.find(arg => arg.startsWith('--file='));
  if (args.some(arg => arg !== '--apply' && arg !== file)) throw Error('Unknown option');
  const products = file
    ? catalogSchema.parse(JSON.parse(await readFile(file.slice(7), 'utf8')))
    : launchProducts;
  for (const item of products) await new Product(item).validate();
  console.table(products.map(({ code, version, status, amountPaise, validityDays }) =>
    ({ code, version, status, amountPaise, validityDays })));
  if (!args.includes('--apply')) {
    console.log('Validated locally. No database connection or writes.');
    return;
  }

  const uri = process.env.MONGO_URL || process.env.MONGODB_URL || process.env.MONGODB_URI;
  if (!uri) throw Error('MongoDB connection is not configured');
  await mongoose.connect(uri, { autoCreate: false, autoIndex: false, serverSelectionTimeoutMS: 5000 });
  try {
    await Product.createIndexes();
    const orders = mongoose.connection.collection('billing_orders');
    await orders.createIndex({ providerId: 1 }, { unique: true, sparse: true });
    await orders.createIndex({ paymentId: 1 }, { unique: true, sparse: true });
    await orders.createIndex({ ownerId: 1, createdAt: -1 });
    await mongoose.connection.collection('billing_grants').createIndex({ ownerId: 1, domainIds: 1 });
    await mongoose.connection.collection('billing_operations').createIndex({ state: 1, createdAt: 1 });
    const inserts = [];
    for (const item of products) {
      const last = await Product.findOne({ code: item.code }).sort({ version: -1 })
        .select('-_id -createdAt').lean();
      if (needsRevision(last, item, Boolean(file))) inserts.push(item);
    }
    if (inserts.length) {
      await mongoose.connection.transaction(async session => {
        await Product.insertMany(inserts, { session, ordered: true });
      });
    }
    console.log('Inserted ' + inserts.length + ' new product versions.');
  } finally {
    await mongoose.disconnect();
  }
}

run().catch(error => {
  if (error.name === 'ZodError') console.error(error.issues);
  else console.error(error.name === 'Error' ? error.message : 'Catalog operation failed: ' + error.name);
  process.exitCode = 1;
});
