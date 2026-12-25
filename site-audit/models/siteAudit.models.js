import mongoose from 'mongoose';

const { Schema } = mongoose;

export const AUDIT_STATUSES = [
  'queued',
  'running',
  'cancelling',
  'completed',
  'failed',
  'cancelled',
];
export const FETCH_CLASSES = ['ok', 'blocked', 'rate_limited', 'error'];
export const SEVERITIES = ['critical', 'warning', 'info'];
export const LIGHTHOUSE_MODES = ['all', 'sample', 'none'];
export const LIGHTHOUSE_STRATEGIES = ['mobile', 'desktop'];
export const LIGHTHOUSE_CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo'];

const auditSchema = new Schema(
  {
    ownerId: { type: Schema.Types.ObjectId, required: true, index: true },
    projectId: { type: String, default: null },
    reportExpiresAt: {type:Date,index:true},
    reportDays: Number,
    trial: Boolean,
    billingPending: Boolean,
    meterLighthouse: Boolean,
    standaloneReport: Boolean,
    reportClaimed: Boolean,
    lighthouseSkipped: Number,
    requestId: { type: String, default: undefined },
    startUrl: { type: String, required: true },
    status: { type: String, enum: AUDIT_STATUSES, default: 'queued' },
    workflowId: { type: String, default: null },
    config: {
      maxPages: { type: Number, required: true },
      lighthouse: {
        mode: { type: String, enum: LIGHTHOUSE_MODES, default: 'all' },
        strategies: { type: [String], enum: LIGHTHOUSE_STRATEGIES, default: ['mobile', 'desktop'] },
        categories: { type: [String], enum: LIGHTHOUSE_CATEGORIES, default: LIGHTHOUSE_CATEGORIES },
        maxPages: { type: Number, default: null },
      },
    },
    currentPhase: { type: String, default: 'queued' },
    origin: { type: String, default: null },
    robotsTxt: { type: String, default: null },
    pagesCrawled: { type: Number, default: 0 },
    pagesTotal: { type: Number, default: 0 },
    urlsSeen: { type: Number, default: 0 },
    startBlockedByRobots: { type: Boolean, default: false },
    lighthouseTotal: { type: Number, default: 0 },
    lighthouseCompleted: { type: Number, default: 0 },
    lighthouseFailed: { type: Number, default: 0 },
    crawl: {
      done: { type: Boolean, default: false },
      completed: { type: Boolean, default: false },
      stoppedBy: { type: String, default: null },
    },
    throttleState: { type: Schema.Types.Mixed, default: null },
    summaryCache: { type: Schema.Types.Mixed, default: null },
    issuesFinalized: { type: Boolean, default: false },
    errorCode: { type: String, default: null },
    errorDetail: { type: String, default: null },
    failedPhase: { type: String, default: null },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true }
);
auditSchema.index({ billingPending: 1, status: 1, updatedAt: 1 }, { partialFilterExpression: { billingPending: true } });
auditSchema.index({ createdAt: -1 });
auditSchema.index({ status: 1, createdAt: -1 });
auditSchema.index({ ownerId: 1, createdAt: -1 });
auditSchema.index({ ownerId: 1, requestId: 1 }, { unique: true, partialFilterExpression: { requestId: { $type: 'string' } } });

const auditPageSchema = new Schema(
  {
    _id: { type: String },
    auditId: { type: Schema.Types.ObjectId, required: true, index: true },
    url: { type: String, required: true },
    statusCode: { type: Number, default: null },
    fetchClass: { type: String, enum: FETCH_CLASSES, default: 'ok' },
    redirectUrl: { type: String, default: null },
    contentType: { type: String, default: null },
    title: { type: String, default: '' },
    metaDescription: { type: String, default: '' },
    canonicalUrl: { type: String, default: null },
    robotsMeta: { type: String, default: null },
    xRobotsTag: { type: String, default: null },
    headerCanonicalUrl: { type: String, default: null },
    ogTitle: { type: String, default: null },
    ogDescription: { type: String, default: null },
    ogImage: { type: String, default: null },
    h1Count: { type: Number, default: 0 },
    h2Count: { type: Number, default: 0 },
    h3Count: { type: Number, default: 0 },
    h4Count: { type: Number, default: 0 },
    h5Count: { type: Number, default: 0 },
    h6Count: { type: Number, default: 0 },
    wordCount: { type: Number, default: 0 },
    contentHash: { type: String, default: null },
    imagesTotal: { type: Number, default: 0 },
    imagesMissingAlt: { type: Number, default: 0 },
    internalLinkCount: { type: Number, default: 0 },
    externalLinkCount: { type: Number, default: 0 },
    hasStructuredData: { type: Boolean, default: false },
    hreflangTags: { type: [String], default: [] },
    isHtml: { type: Boolean, default: false },
    isIndexable: { type: Boolean, default: false },
    javascriptShell: { type: Boolean, default: false },
    lighthouseQueued: { type: Boolean, default: false },
    lighthouseBatch: { type: Number, default: null },
    crawledAt: { type: Date, default: Date.now },
  },
  { versionKey: false }
);
auditPageSchema.index({ auditId: 1, url: 1 });

const auditIssueSchema = new Schema(
  {
    _id: { type: String },
    auditId: { type: Schema.Types.ObjectId, required: true, index: true },
    pageId: { type: String, default: null },
    pageUrl: { type: String, required: true },
    issueType: { type: String, required: true },
    severity: { type: String, enum: SEVERITIES, required: true },
    severityRank: { type: Number, required: true },
    details: { type: Schema.Types.Mixed, default: null },
  },
  { versionKey: false }
);
auditIssueSchema.index({ auditId: 1, severityRank: 1, issueType: 1 });

const auditFrontierSchema = new Schema(
  {
    auditId: { type: Schema.Types.ObjectId, required: true },
    url: { type: String, required: true },
    depth: { type: Number, default: null },
    priority: { type: Number, default: 0 },
    inSitemap: { type: Boolean, default: false },
    state: { type: String, enum: ['pending', 'leased', 'crawled', 'failed'], default: 'pending' },
    chunkNo: { type: Number, default: null },
    workerId: { type: String, default: null },
    leaseExpiresAt: { type: Date, default: null },
    retryCount: { type: Number, default: 0 },
    lastError: { type: String, default: null },
  },
  { versionKey: false }
);
auditFrontierSchema.index({ auditId: 1, url: 1 }, { unique: true });
auditFrontierSchema.index({ auditId: 1, state: 1, priority: 1, _id: 1 });
auditFrontierSchema.index({ auditId: 1, state: 1, leaseExpiresAt: 1 });
auditFrontierSchema.index({ auditId: 1, state: 1, chunkNo: 1 });

const auditLinkSchema = new Schema(
  {
    _id: { type: String },
    auditId: { type: Schema.Types.ObjectId, required: true },
    url: { type: String, required: true },
    targets: { type: [String], default: [] },
  },
  { versionKey: false }
);
auditLinkSchema.index({ auditId: 1, targets: 1 });

const auditLighthouseSchema = new Schema(
  {
    _id: { type: String },
    auditId: { type: Schema.Types.ObjectId, required: true, index: true },
    pageId: { type: String, required: true },
    url: { type: String, required: true },
    strategy: { type: String, enum: LIGHTHOUSE_STRATEGIES, required: true },
    finalUrl: { type: String, default: null },
    lighthouseVersion: { type: String, default: null },
    performanceScore: { type: Number, default: null },
    accessibilityScore: { type: Number, default: null },
    bestPracticesScore: { type: Number, default: null },
    seoScore: { type: Number, default: null },
    fcpMs: { type: Number, default: null },
    lcpMs: { type: Number, default: null },
    tbtMs: { type: Number, default: null },
    cls: { type: Number, default: null },
    speedIndexMs: { type: Number, default: null },
    ttiMs: { type: Number, default: null },
    ttfbMs: { type: Number, default: null },
    findings: { type: Schema.Types.Mixed, default: [] },
    reportJsonFileId: { type: Schema.Types.ObjectId, default: null },
    reportHtmlFileId: { type: Schema.Types.ObjectId, default: null },
    runtimeError: { type: String, default: null },
    errorMessage: { type: String, default: null },
    durationMs: { type: Number, default: null },
    fetchedAt: { type: Date, default: Date.now },
  },
  { versionKey: false }
);

function model(name, schema) {
  schema.set('read', 'primary');
  return mongoose.models[name] ?? mongoose.model(name, schema);
}

export const Audit = model('Audit', auditSchema);
export const AuditPage = model('AuditPage', auditPageSchema);
export const AuditIssue = model('AuditIssue', auditIssueSchema);
export const AuditFrontier = model('AuditFrontier', auditFrontierSchema);
export const AuditLink = model('AuditLink', auditLinkSchema);
export const AuditLighthouse = model('AuditLighthouse', auditLighthouseSchema);

export function lighthouseReportBucket() {
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, {
    bucketName: 'lighthouse_reports',
    readPreference: 'primary',
  });
}
