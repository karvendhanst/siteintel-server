import crypto from 'node:crypto';
import { startTrial } from '../../billing/services/access.service.js';
import { ApiError } from '../../../common/errors/ApiError.js';
import { redisClient } from '../../../config/redis.js';
import { getAuthenticatedOwnerId } from '../../analytics-core/ownership.js';
import { DomainRepository } from '../repositories/domain.repository.js';
import {
  buildVerificationInstructions,
  verifyDomainOwnership,
} from './domainVerification.service.js';
import { normalizeDomainInput } from '../validations/domain.validation.js';

const newTrackingKey = () => crypto.randomBytes(32).toString('base64url');
const newVerificationToken = () => `wa-verify=${crypto.randomBytes(16).toString('hex')}`;
const newDomainId = () => crypto.randomUUID();

const domainCacheKey = (domainId) => `analytics:domain:${domainId}`;

export const invalidateDomainCache = async (domainId) => {
  try {
    if (redisClient.status === 'wait') await redisClient.connect();
    await redisClient.del(domainCacheKey(domainId));
  } catch (error) {
    console.warn('[analytics-server] Failed to invalidate domain cache:', error.message);
  }
};

const serializeDomain = (domain, { includeVerification = false } = {}) => {
  const base = {
    id: String(domain._id),
    domainId: domain.domainId,
    domainName: domain.domainName,
    domainUrl: domain.domain_url,
    host: domain.host,
    verificationStatus: domain.verificationStatus,
    verificationMethod: domain.verificationMethod,
    verifiedAt: domain.verifiedAt,
    lastCheckedAt: domain.lastCheckedAt,
    verificationError: domain.verificationError,
    isActive: domain.isActive,
    isEcommerce: domain.isEcommerce,
    isGeneral: domain.isGeneral,
    allowedOrigins: domain.allowedOrigins || [],
    createdAt: domain.createdAt,
    updatedAt: domain.updatedAt,
  };
  if (includeVerification && domain.verificationToken) {
    base.verification = buildVerificationInstructions(domain.host, domain.verificationToken);
  }
  return base;
};

export const buildTrackingScript = (domain) => {
  const analyticsBaseUrl = (
    process.env.ANALYTICS_SERVER_URL || 'http://localhost:5001'
  ).replace(/\/$/, '');

  return {
    domainId: domain.domainId,
    verificationStatus: domain.verificationStatus,
    isVerified: domain.verificationStatus === 'verified',
    trackingScript: `<script>window.NDEAnalytics=window.NDEAnalytics||{};NDEAnalytics.q=NDEAnalytics.q||[];NDEAnalytics.track=NDEAnalytics.track||function(){NDEAnalytics.q.push(arguments)};</script>
<script
  src="${analyticsBaseUrl}/v1/analytics/custom-tracker.js"
  data-tracker-server="${analyticsBaseUrl}"
  data-tracker-domain-id="${domain.domainId}"
  data-tracker-key="${domain.trackingKey || ''}"
  data-tracker-consent="required"
  defer></script>`,
  };
};

export class DomainService {
  static async list(req) {
    const ownerId = String(getAuthenticatedOwnerId(req));
    const domains = await DomainRepository.listByOwner(ownerId);
    return domains.map((domain) => serializeDomain(domain));
  }

  static async register(req, body) {
    const ownerId = String(getAuthenticatedOwnerId(req));
    const createdBy = req.user?.userId || req.user?._id;
    const { host, domain_url } = normalizeDomainInput(body.domainUrl);

    const existing = await DomainRepository.findByOwnerAndHost(ownerId, host);
    if (existing) {
      throw ApiError.conflict(`Domain "${host}" is already registered in your account.`);
    }

    const domain = await DomainRepository.create({
      domainName: body.domainName,
      domain_url,
      host,
      domainId: newDomainId(),
      trackingKey: newTrackingKey(),
      verificationToken: newVerificationToken(),
      verificationStatus: 'pending',
      verificationMethod: body.verificationMethod || 'dns_txt',
      ownerId,
      createdBy,
      isActive: true,
      isEcommerce: Boolean(body.isEcommerce),
      isGeneral: body.isGeneral ?? true,
      allowedOrigins: body.allowedOrigins || [],
    });

    return serializeDomain(domain, { includeVerification: true });
  }

  static async getById(req, domainId) {
    const ownerId = String(getAuthenticatedOwnerId(req));
    const domain = await DomainRepository.findByDomainIdAndOwner(domainId, ownerId, {
      includeSecrets: true,
    });
    if (!domain) throw ApiError.notFound('Domain not found');
    return serializeDomain(domain, { includeVerification: true });
  }

  static async update(req, domainId, body) {
    const ownerId = String(getAuthenticatedOwnerId(req));
    const updated = await DomainRepository.updateByDomainId(domainId, ownerId, body);
    if (!updated) throw ApiError.notFound('Domain not found');
    await invalidateDomainCache(domainId);
    return serializeDomain(updated);
  }

  static async remove(req, domainId) {
    const ownerId = String(getAuthenticatedOwnerId(req));
    const deleted = await DomainRepository.deleteByDomainId(domainId, ownerId);
    if (!deleted) throw ApiError.notFound('Domain not found');
    await invalidateDomainCache(domainId);
    return { domainId, deleted: true };
  }

  static async verify(req, domainId, body = {}) {
    const ownerId = String(getAuthenticatedOwnerId(req));
    const domain = await DomainRepository.findByDomainIdAndOwner(domainId, ownerId, {
      includeSecrets: true,
    });
    if (!domain) throw ApiError.notFound('Domain not found');

    const method = body.method || domain.verificationMethod || 'dns_txt';
    const result = await verifyDomainOwnership({
      host: domain.host,
      token: domain.verificationToken,
      method,
    });

    const now = new Date();
    const updated = await DomainRepository.updateByDomainId(domainId, ownerId, {
      verificationMethod: method,
      verificationStatus: result.verified ? 'verified' : 'failed',
      ...(result.verified && { verifiedAt: domain.verifiedAt || now }),
      lastCheckedAt: now,
      verificationError: result.verified ? null : result.error || 'Verification failed',
    });

    if (!updated) throw ApiError.notFound('Domain not found');
    await invalidateDomainCache(domainId);
    let trialSetupFailed = false;
    if (result.verified && updated.isActive) {
      try {
        await startTrial(updated);
      } catch (error) {
        trialSetupFailed = true;
        console.error('[billing] Trial setup failed', domainId, error.name, error.code);
      }
    }

    return {
      domain: serializeDomain(updated, { includeVerification: true }),
      verified: result.verified,
      ...(trialSetupFailed && { trialSetupFailed }),
      method,
      detail: result.detail || null,
      error: result.error || null,
    };
  }

  static async getTrackingScript(req, domainId) {
    const ownerId = String(getAuthenticatedOwnerId(req));
    const domain = await DomainRepository.findByDomainIdAndOwner(domainId, ownerId, {
      includeSecrets: true,
    });
    if (!domain) throw ApiError.notFound('Domain not found');
    return buildTrackingScript(domain);
  }

  static async rotateTrackingKey(req, domainId) {
    const ownerId = String(getAuthenticatedOwnerId(req));
    const updated = await DomainRepository.updateByDomainId(domainId, ownerId, {
      trackingKey: newTrackingKey(),
    });
    if (!updated) throw ApiError.notFound('Domain not found');
    await invalidateDomainCache(domainId);
    return { domainId, rotated: true };
  }
}
