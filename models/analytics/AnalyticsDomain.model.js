import mongoose from 'mongoose';

const analyticsDomainSchema = new mongoose.Schema(
  {
    domainName: { type: String, required: true, trim: true },
    domain_url: { type: String, required: true, trim: true },
    host: { type: String, required: true, trim: true, lowercase: true },
    domainId: { type: String, required: true, unique: true, index: true },
    trackingKey: { type: String, required: true, select: false },
    workspaceId: { type: String, required: true, index: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },

    // Standalone ownership verification state
    verificationStatus: {
      type: String,
      enum: ['pending', 'verified', 'failed'],
      default: 'pending',
      index: true,
    },
    verificationMethod: {
      type: String,
      enum: ['dns_txt', 'meta_tag', 'well_known'],
      default: 'dns_txt',
    },
    verificationToken: { type: String, required: true, select: false },
    verifiedAt: { type: Date, default: null },
    lastCheckedAt: { type: Date, default: null },
    verificationError: { type: String, default: null },

    isActive: { type: Boolean, default: true, index: true },
    isEcommerce: { type: Boolean, default: false },
    isGeneral: { type: Boolean, default: true },
    allowedOrigins: { type: [String], default: [] },
  },
  {
    collection: 'analytics_domains',
    timestamps: true,
  }
);

analyticsDomainSchema.index({ workspaceId: 1, host: 1 }, { unique: true });
analyticsDomainSchema.index({ workspaceId: 1, domain_url: 1 }, { unique: true });

const AnalyticsDomain =
  mongoose.models.analytics_Domain || mongoose.model('analytics_Domain', analyticsDomainSchema);

export default AnalyticsDomain;
