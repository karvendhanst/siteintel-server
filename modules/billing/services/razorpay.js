import { meteringEnabled } from '../release.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { ApiError } from '../../../common/errors/ApiError.js';

export function assertPaymentMode(env = process.env) {
  const mode = env.RAZORPAY_MODE;
  if (mode && (!['test', 'live'].includes(mode) ||
      !env.RAZORPAY_KEY_ID?.startsWith('rzp_' + mode + '_') ||
      (mode === 'test' && env.NODE_ENV === 'production'))) {
    throw ApiError.serviceUnavailable('Razorpay mode and environment do not match.');
  }
}

export function checkoutEnabled() {
  try { assertPaymentMode(); } catch { return false; }
  const env = process.env;
  if (env.RAZORPAY_KEY_ID?.startsWith('rzp_live_') && !meteringEnabled(env)) return false;
  return Boolean(env.RAZORPAY_CHECKOUT_ENABLED === 'true' && env.RAZORPAY_KEY_ID &&
    env.RAZORPAY_KEY_SECRET && env.RAZORPAY_WEBHOOK_SECRET &&
    env.RAZORPAY_KEY_SECRET !== env.RAZORPAY_WEBHOOK_SECRET);
}

export function authenticateSignature(payload, signature, secret) {
  if (!secret) throw ApiError.serviceUnavailable('Payment verification unavailable.');
  if (typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature) ||
      !timingSafeEqual(createHmac('sha256', secret).update(payload).digest(), Buffer.from(signature, 'hex'))) {
    throw ApiError.forbidden('Invalid payment signature.');
  }
}

export async function razorpay(path, body) {
  assertPaymentMode();
  const { RAZORPAY_KEY_ID: key, RAZORPAY_KEY_SECRET: secret } = process.env;
  if (!key || !secret) throw ApiError.serviceUnavailable('Payment service unavailable.');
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
