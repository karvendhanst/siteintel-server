import { z } from 'zod';
import { ApiError } from '../../../common/errors/ApiError.js';

const HOSTNAME_REGEX =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export const normalizeDomainInput = (rawUrl) => {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) throw ApiError.badRequest('Domain URL is required');

  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw ApiError.badRequest('Invalid domain URL format');
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw ApiError.badRequest('Domain URL must use http or https');
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const allowPrivate = process.env.DOMAIN_VERIFY_ALLOW_PRIVATE_HOSTS === 'true';

  if (!allowPrivate && !HOSTNAME_REGEX.test(host)) {
    throw ApiError.badRequest('Please enter a valid public domain name (e.g. example.com)');
  }

  return {
    host,
    domain_url: `${parsed.protocol}//${host}`,
  };
};

const registerDomainSchema = z.object({
  domainName: z.string().trim().min(1, 'Domain name is required').max(120),
  domainUrl: z.string().trim().min(3, 'Domain URL is required').max(255),
  verificationMethod: z.enum(['dns_txt', 'meta_tag', 'well_known']).optional().default('dns_txt'),
  isEcommerce: z.boolean().optional().default(false),
  isGeneral: z.boolean().optional().default(true),
  allowedOrigins: z.array(z.string().trim().max(255)).max(20).optional().default([]),
});

const updateDomainSchema = z.object({
  domainName: z.string().trim().min(1).max(120).optional(),
  verificationMethod: z.enum(['dns_txt', 'meta_tag', 'well_known']).optional(),
  isActive: z.boolean().optional(),
  isEcommerce: z.boolean().optional(),
  isGeneral: z.boolean().optional(),
  allowedOrigins: z.array(z.string().trim().max(255)).max(20).optional(),
});

const verifyDomainSchema = z.object({
  method: z.enum(['dns_txt', 'meta_tag', 'well_known']).optional(),
});

const validateWith = (schema) => (req, _res, next) => {
  const result = schema.safeParse(req.body || {});
  if (!result.success) {
    const errors = result.error.issues.map((issue) => ({
      field: issue.path.join('.'),
      message: issue.message,
    }));
    return next(ApiError.badRequest(errors[0]?.message || 'Invalid request body', errors));
  }
  req.validatedBody = result.data;
  return next();
};

export const validateRegisterDomain = validateWith(registerDomainSchema);
export const validateUpdateDomain = validateWith(updateDomainSchema);
export const validateVerifyDomain = validateWith(verifyDomainSchema);
