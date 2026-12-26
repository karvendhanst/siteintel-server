import express from 'express';
import isAuth from '../../../middleware/auth.middleware.js';
import { requestPasswordReset, verifyPasswordReset, resetPassword, login, logout, me, register, requestSignupCode } from '../controllers/auth.controller.js';

const router = express.Router();

router.post('/register/code', requestSignupCode);
router.post('/register', register);
router.post('/login', login);
router.post('/password-reset/code', requestPasswordReset);
router.post('/password-reset/verify', verifyPasswordReset);
router.post('/password-reset/complete', resetPassword);
router.post('/logout', logout);
router.get('/me', isAuth, me);

export default router;
