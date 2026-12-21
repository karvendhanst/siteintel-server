import mongoose from 'mongoose';
import { ApiError } from '../../common/errors/ApiError.js';
import AnalyticsDomain from '../../models/analytics/AnalyticsDomain.model.js';

export const getAuthenticatedOwnerId = (req) => {
  const ownerId = req.user?.userId;
  if (!ownerId || !mongoose.Types.ObjectId.isValid(ownerId)) {
    throw ApiError.badRequest('Owner ID is required.');
  }
  return new mongoose.Types.ObjectId(String(ownerId));
};

export const getOwnerWebsites = async (ownerObjectId) => {
  const domains = await AnalyticsDomain.find({
    ownerId: String(ownerObjectId),
    isActive: true,
    verificationStatus: 'verified',
  })
    .select('_id domainId domainName domain_url host verificationStatus verifiedAt isActive')
    .sort({ createdAt: -1 })
    .lean();

  return domains.map((domain) => ({
    websiteId: String(domain._id),
    domainId: domain.domainId,
    name: domain.domainName || domain.host || domain.domainId,
    url: domain.domain_url || (domain.host ? `https://${domain.host}` : null),
    host: domain.host,
    verificationStatus: domain.verificationStatus,
    verifiedAt: domain.verifiedAt,
    isActive: domain.isActive,
  }));
};

export const scopeWebsites = (websites, requestedDomainId) => {
  if (!requestedDomainId) return websites;
  const scoped = websites.filter((website) => website.domainId === requestedDomainId);
  if (!scoped.length) throw ApiError.forbidden('Website access denied');
  return scoped;
};
