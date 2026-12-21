import { isAuth } from '../../middleware/auth.middleware.js';

export const authenticateSocket = async (socket, next) => {
  const authToken =
    socket.handshake.auth?.token || socket.handshake.headers?.authorization?.split(' ')[1];
  const cookieHeader = socket.handshake.headers?.cookie || '';
  const cookies = Object.fromEntries(
    cookieHeader
      .split(';')
      .map((part) => part.trim().split('=').map(decodeURIComponent))
      .filter(([key]) => key)
  );
  const req = {
    cookies,
    headers: { authorization: authToken ? `Bearer ${authToken}` : undefined },
    query: {},
  };
  try {
    await new Promise((resolve, reject) => {
      Promise.resolve(
        isAuth(req, {}, (error) => {
          if (error) return reject(error);
          socket.user = req.user;
          socket.userData = req.userData;
          return resolve();
        })
      ).catch(reject);
    });
    return next();
  } catch (error) {
    console.error('[analytics-server][Socket] Authentication failed:', error.message);
    return next(error);
  }
};
