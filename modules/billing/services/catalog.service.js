import { checkoutEnabled } from './razorpay.js';
import { products } from '../catalog.config.js';

export async function listProducts(code) {
  return products.filter(p => p.active && (!code || p.code === code))
    .map(p => ({ ...p, checkoutEnabled: p.available && p.purchasable && checkoutEnabled() }));
}
