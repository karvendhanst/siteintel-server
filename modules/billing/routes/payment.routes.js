import { paymentHistory } from '../services/history.service.js';
import { Router } from 'express';
import isAuth from '../../../middleware/auth.middleware.js';
import { redisClient } from '../../../config/redis.js';
import { ApiError } from '../../../common/errors/ApiError.js';
import { getAuthenticatedOwnerId } from '../../analytics-core/ownership.js';
import { createOrder, verifyCheckout, processWebhook } from '../services/payment.service.js';

export async function webhook(req, res) {
  await processWebhook(req.body, req.get('x-razorpay-signature'));
  res.sendStatus(200);
}

const router = Router();
router.use(isAuth);
router.get('/payments', async (req, res) => {
  const data = await paymentHistory(String(getAuthenticatedOwnerId(req)), req.query.page);
  res.set('Cache-Control', 'private, no-store').json({ success: true, data });
});
function handle(action) {
  return async (req, res) => {
    if (!req.is('application/json')) throw ApiError.badRequest('Expected JSON.');
    const owner = String(getAuthenticatedOwnerId(req));
    const key = 'billing:' + action.name + ':' + owner + ':' + Math.floor(Date.now() / 60000);
    try {
      const count = await redisClient.incr(key);
      if (count === 1) await redisClient.expire(key, 120);
      if (count > 20) throw new ApiError(429, 'Please wait before retrying checkout.');
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw ApiError.serviceUnavailable('Checkout temporarily unavailable.');
    }
    const data = await action(owner, req.body);
    res.set('Cache-Control', 'private, no-store').json({ success: true, data });
  };
}
router.post('/orders', handle(createOrder));
router.post('/verify', handle(verifyCheckout));
export default router;
