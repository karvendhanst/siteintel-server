import express from 'express';
import isAuth from '../../../middleware/auth.middleware.js';
import { login, logout, me, register } from '../controllers/auth.controller.js';

const router = express.Router();

router.post('/register', register);
router.post('/login', login);
router.post('/logout', logout);
router.get('/me', isAuth, me);

export default router;
