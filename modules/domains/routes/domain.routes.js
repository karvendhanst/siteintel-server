import express from 'express';
import isAuth from '../../../middleware/auth.middleware.js';
import { redisClient } from '../../../config/redis.js';
import { ApiError } from '../../../common/errors/ApiError.js';
import {
  deleteDomain,
  getDomain,
  getDomainTrackingScript,
  listDomains,
  registerDomain,
  rotateDomainTrackingKey,
  updateDomain,
  verifyDomain,
} from '../controllers/domain.controller.js';
import {
  validateRegisterDomain,
  validateUpdateDomain,
  validateVerifyDomain,
} from '../validations/domain.validation.js';

const router = express.Router();

const rateLimitVerify = async (req, _res, next) => {
  try {
    if (redisClient.status === 'wait') await redisClient.connect();
    const max = Math.max(Number(10), 1);
    const windowSeconds = Math.max(Number(60), 1);
    const key = `analytics:verify:rate:${req.params.domainId}:${req.user?.workspaceId || 'anon'}`;
    const count = await redisClient.incr(key);
    if (count === 1) await redisClient.expire(key, windowSeconds);
    if (count > max) {
      return next(new ApiError(429, 'Too many verification attempts. Please try again shortly.'));
    }
    return next();
  } catch {
    return next();
  }
};

router.use(isAuth);

router.get('/', listDomains);
router.post('/', validateRegisterDomain, registerDomain);
router.get('/:domainId', getDomain);
router.patch('/:domainId', validateUpdateDomain, updateDomain);
router.delete('/:domainId', deleteDomain);
router.post('/:domainId/verify', rateLimitVerify, validateVerifyDomain, verifyDomain);
router.get('/:domainId/tracking-script', getDomainTrackingScript);
router.post('/:domainId/tracking-key/rotate', rotateDomainTrackingKey);

export default router;
