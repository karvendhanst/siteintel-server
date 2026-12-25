import AnalyticsDomain from '../../../models/analytics/AnalyticsDomain.model.js';

export class DomainRepository {
  static async listByOwner(ownerId) {
    return AnalyticsDomain.find({ ownerId: String(ownerId) })
      .sort({ createdAt: -1 })
      .lean();
  }

  static async findByDomainIdAndOwner(domainId, ownerId, { includeSecrets = false } = {}) {
    const query = AnalyticsDomain.findOne({
      domainId: String(domainId),
      ownerId: String(ownerId),
    });
    if (includeSecrets) query.select('+trackingKey +verificationToken');
    return query.lean();
  }

  static async findByDomainId(domainId, { includeSecrets = false } = {}) {
    const query = AnalyticsDomain.findOne({ domainId: String(domainId) });
    if (includeSecrets) query.select('+trackingKey +verificationToken');
    return query.lean();
  }

  static async findByOwnerAndHost(ownerId, host) {
    return AnalyticsDomain.findOne({
      ownerId: String(ownerId),
      host: String(host).toLowerCase(),
    }).lean();
  }

  static async create(data) {
    const created = await AnalyticsDomain.create(data);
    return created.toObject();
  }

  static async updateByDomainId(domainId, ownerId, update) {
    return AnalyticsDomain.findOneAndUpdate(
      { domainId: String(domainId), ownerId: String(ownerId) },
      { $set: update },
      { returnDocument: 'after' }
    ).lean();
  }

  static async deleteByDomainId(domainId, ownerId) {
    return AnalyticsDomain.findOneAndDelete({
      domainId: String(domainId),
      ownerId: String(ownerId),
    }).lean();
  }
}
