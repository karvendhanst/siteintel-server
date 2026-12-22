import { catalogSchema, initialProducts } from './catalog.config.js';

const defaults = {
  version: 2, status: 'published', currency: 'INR', startingPrice: false,
  scope: 'domain', validityDays: null, type: 'one_time',
};

function offer(code, name, displayOrder, amountPaise, {
  websites = 1, views = 0, retentionDays = 0, audits = 0, pages = 0,
  reports = 0, type = 'one_time', validityDays = null,
}) {
  return {
    ...defaults, code, name, displayOrder, amountPaise, type, validityDays,
    scope: websites > 1 ? 'account' : 'domain',
    features: {
      analytics: views > 0, siteAudit: audits > 0, lighthouse: reports > 0,
      csvExport: type === 'pass', reportDownload: reports > 0 && type !== 'trial',
    },
    limits: {
      websites, analyticsPageviews: views, analyticsEvents: views, retentionDays,
      auditRuns: audits, pagesPerAudit: pages, lighthouseRuns: reports, concurrentAudits: audits ? 1 : 0,
    },
  };
}

function pass(code, name, order, price, websites, views, retentionDays, audits, pages) {
  return offer(code, name, order, price, {
    type: 'pass', validityDays: 30, websites, views, retentionDays, audits, pages, reports: audits,
  });
}

export const launchProducts = catalogSchema.parse([
  offer('DOMAIN_TRIAL', 'Free trial', 0, 0, {
    type: 'trial', validityDays: 7, views: 1000, retentionDays: 7, audits: 2, pages: 25, reports: 2,
  }),
  pass('STARTER_PASS', 'Starter Pass', 1, 4900, 1, 10000, 30, 5, 100),
  pass('BUSINESS_PASS', 'Business Pass', 2, 9900, 3, 50000, 90, 15, 250),
  pass('AGENCY_PASS', 'Agency Pass', 3, 24900, 10, 200000, 180, 50, 500),
  offer('LIGHTHOUSE_SINGLE', 'Lighthouse report', 4, 900, { reports: 1 }),
  offer('AUDIT_100', 'Site audit', 5, 1900, { audits: 1, pages: 100 }),
  offer('ANALYTICS_10K', 'Analytics pack', 6, 2900, { views: 10000, retentionDays: 30, validityDays: 30 }),
  offer('AUDIT_500', 'Extended site audit', 7, 3900, { audits: 1, pages: 500 }),
  { ...initialProducts.find(p => p.code === 'ONE_TIME_FROM'), version: 2, status: 'retired' },
]);
