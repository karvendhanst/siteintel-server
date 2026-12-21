import crypto from 'node:crypto';
import { ApiError } from '../../../common/errors/ApiError.js';
import { redisClient } from '../../../config/redis.js';
import { getAuthenticatedWorkspaceId } from '../../analytics-core/workspace.js';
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
  const consent = 'true' ? 'required' : 'granted';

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
  data-tracker-consent="${consent}"
  defer></script>`,
  };
};

export class DomainService {
  static async list(req) {
    const workspaceId = String(getAuthenticatedWorkspaceId(req));
    const domains = await DomainRepository.listByWorkspace(workspaceId);
    return domains.map((domain) => serializeDomain(domain));
  }

  static async register(req, body) {
    const workspaceId = String(getAuthenticatedWorkspaceId(req));
    const createdBy = req.user?.userId || req.user?._id;
    const { host, domain_url } = normalizeDomainInput(body.domainUrl);

    const existing = await DomainRepository.findByWorkspaceAndHost(workspaceId, host);
    if (existing) {
      throw ApiError.conflict(`Domain "${host}" is already registered in this workspace.`);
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
      workspaceId,
      createdBy,
      isActive: true,
      isEcommerce: Boolean(body.isEcommerce),
      isGeneral: body.isGeneral ?? true,
      allowedOrigins: body.allowedOrigins || [],
    });

    return serializeDomain(domain, { includeVerification: true });
  }

  static async getById(req, domainId) {
    const workspaceId = String(getAuthenticatedWorkspaceId(req));
    const domain = await DomainRepository.findByDomainIdAndWorkspace(domainId, workspaceId, {
      includeSecrets: true,
    });
    if (!domain) throw ApiError.notFound('Domain not found');
    return serializeDomain(domain, { includeVerification: true });
  }

  static async update(req, domainId, body) {
    const workspaceId = String(getAuthenticatedWorkspaceId(req));
    const updated = await DomainRepository.updateByDomainId(domainId, workspaceId, body);
    if (!updated) throw ApiError.notFound('Domain not found');
    await invalidateDomainCache(domainId);
    return serializeDomain(updated);
  }

  static async remove(req, domainId) {
    const workspaceId = String(getAuthenticatedWorkspaceId(req));
    const deleted = await DomainRepository.deleteByDomainId(domainId, workspaceId);
    if (!deleted) throw ApiError.notFound('Domain not found');
    await invalidateDomainCache(domainId);
    return { domainId, deleted: true };
  }

  static async verify(req, domainId, body = {}) {
    const workspaceId = String(getAuthenticatedWorkspaceId(req));
    const domain = await DomainRepository.findByDomainIdAndWorkspace(domainId, workspaceId, {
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
    const updated = await DomainRepository.updateByDomainId(domainId, workspaceId, {
      verificationMethod: method,
      verificationStatus: result.verified ? 'verified' : 'failed',
      verifiedAt: result.verified ? now : domain.verifiedAt,
      lastCheckedAt: now,
      verificationError: result.verified ? null : result.error || 'Verification failed',
    });

    await invalidateDomainCache(domainId);

    return {
      domain: serializeDomain(updated, { includeVerification: true }),
      verified: result.verified,
      method,
      detail: result.detail || null,
      error: result.error || null,
    };
  }

  static async getTrackingScript(req, domainId) {
    const workspaceId = String(getAuthenticatedWorkspaceId(req));
    const domain = await DomainRepository.findByDomainIdAndWorkspace(domainId, workspaceId, {
      includeSecrets: true,
    });
    if (!domain) throw ApiError.notFound('Domain not found');
    return buildTrackingScript(domain);
  }

  static async rotateTrackingKey(req, domainId) {
    const workspaceId = String(getAuthenticatedWorkspaceId(req));
    const updated = await DomainRepository.updateByDomainId(domainId, workspaceId, {
      trackingKey: newTrackingKey(),
    });
    if (!updated) throw ApiError.notFound('Domain not found');
    await invalidateDomainCache(domainId);
    return { domainId, rotated: true };
  }
}
