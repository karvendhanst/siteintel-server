import AnalyticsDomain from '../../../models/analytics/AnalyticsDomain.model.js';

export class DomainRepository {
  static async listByWorkspace(workspaceId) {
    return AnalyticsDomain.find({ workspaceId: String(workspaceId) })
      .sort({ createdAt: -1 })
      .lean();
  }

  static async findByDomainIdAndWorkspace(domainId, workspaceId, { includeSecrets = false } = {}) {
    const query = AnalyticsDomain.findOne({
      domainId: String(domainId),
      workspaceId: String(workspaceId),
    });
    if (includeSecrets) query.select('+trackingKey +verificationToken');
    return query.lean();
  }

  static async findByDomainId(domainId, { includeSecrets = false } = {}) {
    const query = AnalyticsDomain.findOne({ domainId: String(domainId) });
    if (includeSecrets) query.select('+trackingKey +verificationToken');
    return query.lean();
  }

  static async findByWorkspaceAndHost(workspaceId, host) {
    return AnalyticsDomain.findOne({
      workspaceId: String(workspaceId),
      host: String(host).toLowerCase(),
    }).lean();
  }

  static async create(data) {
    const created = await AnalyticsDomain.create(data);
    return created.toObject();
  }

  static async updateByDomainId(domainId, workspaceId, update) {
    return AnalyticsDomain.findOneAndUpdate(
      { domainId: String(domainId), workspaceId: String(workspaceId) },
      { $set: update },
      { new: true }
    ).lean();
  }

  static async deleteByDomainId(domainId, workspaceId) {
    return AnalyticsDomain.findOneAndDelete({
      domainId: String(domainId),
      workspaceId: String(workspaceId),
    }).lean();
  }
}
