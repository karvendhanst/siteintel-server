import crypto from 'node:crypto';
import createError from 'http-errors';
import { Types } from 'mongoose';
import UserModel from '../models/User.model.js';
import { AuthSession } from '../models/session.model.js';
import { redisClient } from '../config/redis.js';

export const SESSION_COOKIE_NAME = 'wa_session_token';

export const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

export const getSessionByToken = async (token) => {
  const session = await AuthSession.findOne({ token }).lean();
  if (!session) return null;

  if (new Date() > new Date(session.expiresAt)) {
    await AuthSession.deleteOne({ _id: session._id });
    return { code: 'EXPIRED_TIME' };
  }

  return session;
};

export const updateUserLastSeen = async (userId) => {
  try {
    if (redisClient.status === 'wait') await redisClient.connect();
    const cacheKey = `user_last_seen:${userId.toString()}`;
    const shouldUpdate = await redisClient.set(cacheKey, '1', 'EX', 600, 'NX');
    if (!shouldUpdate) return;
    await UserModel.updateOne({ _id: userId }, { $set: { lastSeen: new Date() } });
  } catch {
    // Non-fatal lastSeen update
  }
};

const attachAuth = (req, authData) => {
  const userId = new Types.ObjectId(String(authData._id));
  const workspaceId = new Types.ObjectId(String(authData.workspace._id));
  const sessionId = authData.sessionId;

  req.userData = {
    ...authData,
    userId,
    workspaceId,
    sessionId,
  };

  req.user = {
    userId,
    _id: userId,
    workspace_id: workspaceId,
    workspaceId,
    sessionId,
  };
};

export const isAuth = async (req, _res, next) => {
  try {
    const rawCookie =
      req.cookies?.[SESSION_COOKIE_NAME] ||
      req.cookies?.['__Secure-auth.session_token']?.split('.')[0];

    const rawToken =
      rawCookie ||
      req.headers?.authorization?.split(' ')[1] ||
      req.query?.token ||
      null;

    if (!rawToken) {
      return next(createError(401, 'Unauthorized'));
    }

    const token = hashToken(rawToken);
    const cacheKey = `auth_session:${token}`;

    try {
      if (redisClient.status === 'wait') await redisClient.connect();
      const cached = await redisClient.get(cacheKey);
      if (cached) {
        const authData = JSON.parse(cached);
        attachAuth(req, { ...authData, token });
        updateUserLastSeen(req.user.userId);
        return next();
      }
    } catch {
      // Fall through to DB lookup
    }

    const dbSession = await getSessionByToken(token);
    if (!dbSession) {
      return next(createError(401, 'Invalid or expired session token'));
    }
    if (dbSession.code === 'EXPIRED_TIME') {
      return next(createError(401, { code: 'EXPIRED_TIME', message: 'Session expired' }));
    }

    const user = await UserModel.findById(dbSession.userId).lean();
    if (!user) {
      return next(createError(401, 'User not found'));
    }
    if (['suspend', 'deleted', 'inactive'].includes(user.status || '')) {
      return next(createError(401, 'User account is not active'));
    }
    if (!user.workspace || !Types.ObjectId.isValid(String(user.workspace))) {
      return next(createError(400, 'Workspace ID missing'));
    }

    const responseData = {
      _id: user._id,
      name: user.name,
      email: user.email,
      role: user.role || 'owner',
      status: user.status,
      sessionId: dbSession._id,
      workspace: {
        id: user.workspace,
        _id: user.workspace,
        name: user.workspaceName || 'Default Workspace',
      },
    };

    try {
      await redisClient.set(cacheKey, JSON.stringify(responseData), 'EX', 300);
    } catch {
      // Non-fatal cache write
    }

    attachAuth(req, { ...responseData, token });
    updateUserLastSeen(req.user.userId);
    return next();
  } catch (error) {
    console.error('[analytics-server] Authentication error:', error.message);
    return next(createError(401, 'Authorization failed'));
  }
};

export default isAuth;
