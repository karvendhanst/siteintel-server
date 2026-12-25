import { createHmac, timingSafeEqual } from 'node:crypto';
import { ApiError } from '../../../common/errors/ApiError.js';

export function assertPaymentMode(env = process.env) {
  const { RAZORPAY_MODE: mode, RAZORPAY_KEY_ID: key, RAZORPAY_KEY_SECRET: api,
    RAZORPAY_WEBHOOK_SECRET: hook, RAZORPAY_CHECKOUT_ENABLED: enabled } = env;
  const validSecret = value => typeof value === 'string' && /^[!-~]+$/.test(value);
  if (!['test', 'live'].includes(mode) || (mode === 'test' && env.NODE_ENV === 'production') ||
      typeof key !== 'string' || !/^rzp_(test|live)_[a-zA-Z0-9]+$/.test(key) ||
      !key.startsWith('rzp_' + mode + '_') || !validSecret(api) || !validSecret(hook) ||
      new Set([key, api, hook]).size !== 3 || ![undefined, 'true', 'false'].includes(enabled)) {
    throw ApiError.serviceUnavailable('Invalid payment configuration.');
  }
  return mode;
}

export function checkoutEnabled(env = process.env) {
  if (env.RAZORPAY_CHECKOUT_ENABLED !== 'true') return false;
  try { assertPaymentMode(env); return true; } catch { return false; }
}

export function authenticateSignature(payload, signature, secret) {
  if (!secret) throw ApiError.serviceUnavailable('Payment verification unavailable.');
  if (typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature) ||
      !timingSafeEqual(createHmac('sha256', secret).update(payload).digest(), Buffer.from(signature, 'hex'))) {
    throw ApiError.forbidden('PAYMENT_VERIFICATION_FAILED');
  }
}

export async function razorpay(path, body) {
  assertPaymentMode();
  const { RAZORPAY_KEY_ID: key, RAZORPAY_KEY_SECRET: secret } = process.env;
  if (body && !checkoutEnabled()) throw ApiError.serviceUnavailable('Payment service unavailable.');
  try {
    const response = await fetch('https://api.razorpay.com/v1/' + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: 'Basic ' + Buffer.from(key + ':' + secret).toString('base64'),
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new Error('Provider error');
    return await response.json();
  } catch {
    throw ApiError.serviceUnavailable('Razorpay could not confirm this request.');
  }
}
