import { checkoutEnabled } from './razorpay.js';
import { products } from '../catalog.config.js';

function bundleEnabled(env) {
  const enabled = env.ALL_ACCESS_ENABLED === 'true' ||
    (env.ALL_ACCESS_ENABLED == null && env.RAZORPAY_MODE === 'test' && env.NODE_ENV !== 'production');
  return enabled;
}

export async function listProducts(code, env = process.env) {
  return products.filter(p => p.active && (!code || p.code === code)).map(p => {
    const offer = p.code === 'all_access' && bundleEnabled(env)
      ? { ...p, available: true, purchasable: true } : p;
    return { ...offer, checkoutEnabled: offer.available && offer.purchasable && checkoutEnabled(env) };
  });
}
