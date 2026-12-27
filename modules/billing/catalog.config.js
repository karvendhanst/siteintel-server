
export const DAY = 86400000;
export const websiteLimit = Number(1);
if (!Number.isSafeInteger(websiteLimit) || websiteLimit < 1) throw Error('Invalid WEBSITE_LIMIT');
const analytics = { analyticsPageviews: 50000, retentionDays: 90, graceDays: 30 };
const lighthouseRuns = Number(5);
if (!Number.isInteger(lighthouseRuns) || lighthouseRuns < 1 || lighthouseRuns > 100) throw Error("Invalid AUDIT_LIGHTHOUSE_PAGES");
const audit = { auditRuns: 5, concurrentAudits: 1, pagesPerAudit: 100, lighthouseRuns, reportDays: 90 };
const seo = { properties: 1, historyDays: 90 };
function product(code, name, description, limits, trial, modules = [code]) {
  const bundle = modules.length > 1;
  const available = !bundle;
  return {
    code, name, description, version: 2, scope: 'domain', modules, available, purchasable: !bundle && code !== 'seo_reports', active: true,
    type: bundle ? 'bundle' : 'module', billingType: code === 'seo_reports' ? 'free' : 'one_time',
    currency: 'INR', amountPaise: bundle ? 7900 : code === 'seo_reports' ? 0 : 4900, validityDays: code === 'seo_reports' ? null : 30,
    limits: { websites: 1, ...limits }, trial,
    features: { analytics: !!limits.analyticsPageviews, siteAudit: !!limits.auditRuns,
      lighthouse: !!limits.lighthouseRuns, seo: !!limits.properties, csvExport: true, reportDownload: true }
  };
}
export const products = [
  product('website_analytics','Website Analytics','Explore live visitors, acquisition, pages, devices and conversions.',
    analytics, { hours: 72, analyticsPageviews: 5000 }),
  product('site_audit','Site Audit','Find broken links, technical SEO issues and performance improvements.',
    audit, { auditRuns: 1, pagesPerAudit: 5, lighthouseRuns: 1, reportDays: 30 }),
  product('seo_reports','SEO Reports','Compare search performance and discover opportunities with Search Console.',
    seo, null),
  product('all_access','All Access','Analytics and an independent audit pack. SEO Reports are always free.',
    { ...analytics, ...audit }, null, ['website_analytics','site_audit'])
].map((p,i) => ({ ...p, displayOrder: i + 1 }));
export const byCode = Object.fromEntries(products.map(p => [p.code,p]));
