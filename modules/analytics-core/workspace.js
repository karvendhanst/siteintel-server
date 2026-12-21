import mongoose from 'mongoose';
import { ApiError } from '../../common/errors/ApiError.js';
import AnalyticsDomain from '../../models/analytics/AnalyticsDomain.model.js';

export const getAuthenticatedWorkspaceId = (req) => {
  const workspaceId = req.user?.workspaceId || req.user?.workspace_id;
  if (!workspaceId || !mongoose.Types.ObjectId.isValid(workspaceId)) {
    throw ApiError.badRequest('Workspace ID is required.');
  }
  return new mongoose.Types.ObjectId(String(workspaceId));
};

export const getWorkspaceWebsites = async (workspaceObjectId) => {
  const domains = await AnalyticsDomain.find({
    workspaceId: String(workspaceObjectId),
    isActive: true,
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
