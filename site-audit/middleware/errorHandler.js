import { ZodError } from 'zod';
import { AppError } from '../engine/lib/errors.js';

export const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

export function errorHandler(err, _req, res, _next) {
  if (err instanceof ZodError) {
    const details = err.issues.map((i) => ({
      path: i.path.join('.'),
      message: i.message,
    }));
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: details.map((d) => `${d.path || 'input'}: ${d.message}`).join('; '),
        details,
      },
    });
  }

  if (err instanceof AppError) {
    return res.status(err.status).json({
      error: {
        code: err.code,
        message: err.message,
        details: err.details,
      },
    });
  }

  const status = err.statusCode || err.status || 500;
  const message = err.message || 'Unexpected server error.';
  if (status >= 500) {
    console.error('[API Error]', err);
  }

  return res.status(status).json({
    error: {
      code: err.code || (status === 404 ? 'NOT_FOUND' : 'INTERNAL_ERROR'),
      message,
      details: err.details,
    },
  });
}
