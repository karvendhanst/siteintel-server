import { checkoutEnabled } from './razorpay.js';
import { products } from '../catalog.config.js';

function bundleEnabled(env) {
  const enabled = env.ALL_ACCESS_ENABLED === 'true' ||
    (env.ALL_ACCESS_ENABLED == null && env.RAZORPAY_MODE === 'test' && env.NODE_ENV !== 'production');
  return Boolean(enabled && env.SEO_ENABLED !== 'false' && env.GOOGLE_GSC_CLIENT_ID &&
    env.GOOGLE_GSC_CLIENT_SECRET && env.GOOGLE_GSC_REDIRECT_URI && env.SEO_FRONTEND_ORIGIN &&
    Buffer.from(env.SEO_TOKEN_ENCRYPTION_KEY || '', 'base64').length === 32);
}

export async function listProducts(code, env = process.env) {
  return products.filter(p => p.active && (!code || p.code === code)).map(p => {
    const offer = p.code === 'all_access' && bundleEnabled(env)
      ? { ...p, available: true, purchasable: true } : p;
    return { ...offer, checkoutEnabled: offer.available && offer.purchasable && checkoutEnabled(env) };
  });
}
