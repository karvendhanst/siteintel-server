import { asyncHandler } from '../../../common/errors/asyncHandler.js';
import { ApiError } from '../../../common/errors/ApiError.js';
import {
  AuthService,
  clearSessionCookie,
  hashToken,
  loginSchema,
  registerSchema,
  SESSION_COOKIE_NAME,
  setSessionCookie,
} from '../services/auth.service.js';

const parseOrThrow = (schema, body) => {
  const result = schema.safeParse(body || {});
  if (!result.success) {
    throw ApiError.badRequest(result.error.issues[0]?.message || 'Invalid request body');
  }
  return result.data;
};

export const register = asyncHandler(async (req, res) => {
  const data = parseOrThrow(registerSchema, req.body);
  const { user, session } = await AuthService.register(data);
  setSessionCookie(res, session.rawToken, session.expiresAt);
  return res.status(201).json({ success: true, data: { user } });
});

export const login = asyncHandler(async (req, res) => {
  const data = parseOrThrow(loginSchema, req.body);
  const { user, session } = await AuthService.login(data);
  setSessionCookie(res, session.rawToken, session.expiresAt);
  return res.status(200).json({ success: true, data: { user } });
});

export const logout = asyncHandler(async (req, res) => {
  const rawToken =
    req.cookies?.[SESSION_COOKIE_NAME] ||
    req.cookies?.['__Secure-auth.session_token']?.split('.')[0] ||
    req.headers?.authorization?.split(' ')[1];
  if (rawToken) {
    await AuthService.logout(hashToken(rawToken));
  }
  clearSessionCookie(res);
  return res.status(200).json({ success: true, data: { loggedOut: true } });
});

export const me = asyncHandler(async (req, res) => {
  return res.status(200).json({
    success: true,
    data: {
      user: {
        id: String(req.userData._id),
        name: req.userData.name,
        email: req.userData.email,
        role: req.userData.role || 'owner',
        workspace: req.userData.workspace,
      },
    },
  });
});
