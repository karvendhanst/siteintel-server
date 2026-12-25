
export const DAY = 86400000;
export const websiteLimit = Number(process.env.WEBSITE_LIMIT || 10);
if (!Number.isSafeInteger(websiteLimit) || websiteLimit < 1) throw Error('Invalid WEBSITE_LIMIT');
const analytics = { analyticsEvents: 25000, retentionDays: 90, graceDays: 30 };
const audit = { auditRuns: 1, concurrentAudits: 1, pagesPerAudit: 100, lighthouseRuns: 3, reportDays: 90 };
const seo = { properties: 1, historyDays: 90, seoGraceDays: 30 };
function product(code, name, description, limits, trial, modules = [code]) {
  const bundle = modules.length > 1;
  const available = !bundle;
  return {
    code, name, description, version: 1, scope: 'domain', modules, available, purchasable: !modules.includes('seo_reports'), active: true,
    type: bundle ? 'bundle' : 'module', billingType: code === 'site_audit' ? 'one_time' : 'prepaid',
    currency: 'INR', amountPaise: bundle ? 9900 : 4900, validityDays: code === 'site_audit' ? null : 30,
    limits: { websites: 1, ...limits }, trial,
    features: { analytics: !!limits.analyticsEvents, siteAudit: !!limits.auditRuns,
      lighthouse: !!limits.lighthouseRuns, seo: !!limits.properties, csvExport: true, reportDownload: true }
  };
}
export const products = [
  product('website_analytics','Website Analytics','Explore live visitors, acquisition, pages, devices and conversions.',
    analytics, { hours: 72, analyticsEvents: 2500 }),
  product('site_audit','Site Audit','Find broken links, technical SEO issues and performance improvements.',
    audit, { pagesPerAudit: 5, lighthouseRuns: 1, reportDays: 30 }),
  product('seo_reports','SEO Reports','Compare search performance and discover opportunities with Search Console.',
    seo, { hours: 24, historyDays: 28, syncs: 1 }),
  product('all_access','All Access','Analytics, SEO Reports and one audit credit that expires with the bundle.',
    { ...analytics, ...audit, ...seo }, null, ['website_analytics','site_audit','seo_reports'])
].map((p,i) => ({ ...p, displayOrder: i + 1 }));
export const byCode = Object.fromEntries(products.map(p => [p.code,p]));
