import { checkoutEnabled } from './razorpay.js';
import Product from '../../../models/billing/Product.model.js';
import { ApiError } from '../../../common/errors/ApiError.js';
import { productSchema } from '../catalog.config.js';

export function publicProduct(row) {
  const { _id, createdAt, ...fields } = row;
  const p = productSchema.parse(fields);
  if (p.status !== 'preview' && p.status !== 'published') return null;
  return {
    code: p.code, version: p.version, type: p.type, name: p.name,
    currency: p.currency, amountPaise: p.amountPaise, startingPrice: p.startingPrice,
    validityDays: p.validityDays, preview: p.status === 'preview',
    ...(p.status === 'published' && { scope: p.scope, features: p.features, limits: p.limits }),
    checkoutEnabled: p.status === 'published' && p.type !== 'trial' && checkoutEnabled(),
  };
}

export async function listProducts(code) {
  try {
    // A new draft must not hide a published entry. Retirement must hide all older versions.
    const rows = await Product.aggregate([
      { $match: { status: { $ne: 'draft' }, ...(code && { code }) } },
      { $sort: { code: 1, version: -1 } },
      { $group: { _id: '$code', product: { $first: '$$ROOT' } } },
      { $replaceRoot: { newRoot: '$product' } },
      { $sort: { displayOrder: 1, code: 1 } },
    ]).option({ maxTimeMS: 3000 });
    return rows.map(publicProduct).filter(Boolean);
  } catch (error) {
    console.error('[catalog] Read failed', error.name, error.code);
    throw ApiError.serviceUnavailable('Pricing is temporarily unavailable.');
  }
}
