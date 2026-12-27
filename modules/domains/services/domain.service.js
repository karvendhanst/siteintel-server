import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { websiteLimit } from '../../billing/catalog.config.js';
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
    process.env.ANALYTICS_SERVER_URL || 'http://localhost:' + (process.env.PORT || 5000)
  ).replace(/\/$/, '');

  return {
    domainId: domain.domainId,
    verificationStatus: domain.verificationStatus,
    isVerified: domain.verificationStatus === 'verified',
    trackingScript: `<script defer src="${analyticsBaseUrl}/v1/analytics/custom-tracker.js?v=4"
  data-site="${domain.domainId}"
  data-key="${domain.trackingKey || ''}"></script>`,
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

    return mongoose.connection.transaction(async session => {
      await mongoose.connection.collection('users').updateOne({ _id: new mongoose.Types.ObjectId(ownerId) },
        { $inc: { registryRevision: 1 } }, { session });
      if ((await DomainRepository.listByOwner(ownerId)).length >= websiteLimit) {
        throw new ApiError(409, 'DOMAIN_LIMIT_REACHED');
      }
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
    });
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
    const now = new Date();
    const paid = await mongoose.connection.collection('billing_grants').findOne({
      ownerId,domainIds:domainId,trial:{$ne:true},revokedAt:null,
      $or:[{expiresAt:{$gt:now}},{expiresAt:null,$expr:{$or:[
        {$gt:['$limits.auditRuns',{$ifNull:['$used.auditRuns',0]}]},
        {$and:[{$eq:['$code','LIGHTHOUSE_SINGLE']},{$gt:['$limits.lighthouseRuns',{$ifNull:['$used.lighthouseRuns',0]}]}]},
        {$gt:['$used.concurrentAudits',0]}
      ]}}]
    });
    if (paid) throw ApiError.conflict('This website still has purchased access or credits.');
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
    const updated = await mongoose.connection.transaction(async session=>{
      if (result.verified && domain.verificationStatus !== 'verified') {
        // Serialize successful verifications without letting a pending registration block the owner.
        await mongoose.connection.collection('domain_host_locks').updateOne({_id:domain.host},
          {$inc:{revision:1}},{session,upsert:true});
        const duplicate = await mongoose.connection.collection('analytics_domains').findOne({
          domainId:{$ne:domainId},host:domain.host,isActive:true,verificationStatus:'verified'
        },{session});
        if (duplicate) throw ApiError.conflict('This website is already verified in another account.');
      }
      return DomainRepository.updateByDomainId(domainId, ownerId, {
      verificationMethod: method,
      verificationStatus: result.verified ? 'verified' : 'failed',
      ...(result.verified && { verifiedAt: domain.verifiedAt || now }),
      lastCheckedAt: now,
      verificationError: result.verified ? null : result.error || 'Verification failed',
      });
    });

    if (!updated) throw ApiError.notFound('Domain not found');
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
