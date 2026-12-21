import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { ApiError } from '../../../common/errors/ApiError.js';
import { redisClient } from '../../../config/redis.js';
import User from '../../../models/User.model.js';
import { AuthSession } from '../../../models/session.model.js';

export const SESSION_COOKIE_NAME = 'wa_session_token';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

const hashPassword = (password) => {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
};

const verifyPassword = (password, storedHash) => {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  return keyBuf.length === derivedBuf.length && crypto.timingSafeEqual(keyBuf, derivedBuf);
};

export const registerSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(120),
  email: z.string().trim().email('Valid email is required').max(200),
  password: z.string().min(6, 'Password must be at least 6 characters').max(128),
  workspaceName: z.string().trim().min(1).max(120).optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().email('Valid email is required'),
  password: z.string().min(1, 'Password is required'),
});

const serializeUser = (user) => ({
  id: String(user._id),
  name: user.name,
  email: user.email,
  role: user.role || 'owner',
  workspace: {
    _id: String(user.workspace),
    id: String(user.workspace),
    name: user.workspaceName || 'Default Workspace',
  },
});

const createSession = async (userId) => {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  await AuthSession.create({
    token: tokenHash,
    userId,
    expiresAt,
  });

  return { rawToken, tokenHash, expiresAt };
};

export const setSessionCookie = (res, rawToken, expiresAt) => {
  res.cookie(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    expires: expiresAt,
  });
};

export const clearSessionCookie = (res) => {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
  });
};

export class AuthService {
  static async register(input) {
    const email = input.email.toLowerCase();
    const existing = await User.findOne({ email }).lean();
    if (existing) {
      throw ApiError.conflict('An account with this email already exists.');
    }

    const workspaceId = new mongoose.Types.ObjectId();
    const workspaceName = input.workspaceName || `${input.name}'s Workspace`;

    const user = await User.create({
      name: input.name,
      email,
      passwordHash: hashPassword(input.password),
      workspace: workspaceId,
      workspaceName,
      role: 'owner',
      status: 'active',
    });

    const session = await createSession(user._id);
    return { user: serializeUser(user), session };
  }

  static async login(input) {
    const email = input.email.toLowerCase();
    const user = await User.findOne({ email }).select('+passwordHash').lean();
    if (!user || !verifyPassword(input.password, user.passwordHash)) {
      throw ApiError.unauthorized('Invalid email or password');
    }
    if (['suspend', 'deleted', 'inactive'].includes(user.status || '')) {
      throw ApiError.unauthorized('User account is not active');
    }

    const session = await createSession(user._id);
    return { user: serializeUser(user), session };
  }

  static async logout(tokenHash) {
    if (!tokenHash) return;
    await AuthSession.deleteOne({ token: tokenHash });
    try {
      if (redisClient.status === 'wait') await redisClient.connect();
      await redisClient.del(`auth_session:${tokenHash}`);
    } catch {
      // Non-fatal cache cleanup error
    }
  }
}
