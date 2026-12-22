import { z } from 'zod';

const count = z.number().int().nonnegative().safe();
const code = z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/);
const limits = z.object({
  websites: count,
  analyticsPageviews: count,
  analyticsEvents: count,
  retentionDays: count,
  auditRuns: count,
  pagesPerAudit: count,
  lighthouseRuns: count,
  concurrentAudits: count,
}).strict();

const features = z.object({
  analytics: z.boolean(),
  siteAudit: z.boolean(),
  lighthouse: z.boolean(),
  csvExport: z.boolean(),
  reportDownload: z.boolean(),
}).strict();

export const productSchema = z.object({
  code,
  version: count.min(1),
  name: z.string().trim().min(1).max(80),
  type: z.enum(['trial', 'one_time', 'pass']),
  status: z.enum(['draft', 'preview', 'published', 'retired']),
  amountPaise: count,
  currency: z.literal('INR'),
  startingPrice: z.boolean(),
  validityDays: count.min(1).nullable(),
  displayOrder: count,
  scope: z.enum(['domain', 'account']).nullable(),
  features: features.partial(),
  limits: limits.partial(),
}).strict().superRefine((p, ctx) => {
  function reject(message) {
    ctx.addIssue({ code: 'custom', message });
  }
  if (p.type === 'trial') {
    if (p.amountPaise !== 0 || p.validityDays !== 7 || p.scope !== 'domain') {
      reject('Trials require seven days of free domain access.');
    }
  } else if (p.amountPaise < 900) reject('Paid products start at INR 9.');
  if (p.type === 'pass' && p.validityDays !== 30) reject('Passes require 30 days of access.');
  if (p.startingPrice && p.type !== 'one_time') reject('Only one-time offers can have a starting price.');
  if (p.status !== 'published') return;
  if (!p.scope || p.startingPrice || !features.safeParse(p.features).success ||
      !limits.safeParse(p.limits).success) {
    reject('Publication requires an exact price, scope and all feature and limit decisions.');
    return;
  }
  const f = p.features;
  const l = p.limits;
  if (!f.analytics && !f.siteAudit && !f.lighthouse) reject('Enable at least one service.');
  if (!l.websites) reject('A product must support at least one website.');
  if (f.analytics && (!l.retentionDays || l.retentionDays > 100000)) reject('Analytics requires a valid retention period.');
  if (f.analytics && !l.analyticsPageviews) reject('Analytics requires a pageview allowance.');
  if (f.siteAudit && !(l.auditRuns && l.pagesPerAudit && l.concurrentAudits)) {
    reject('Audit access requires run, page and concurrency limits.');
  }
  if (f.lighthouse && !l.lighthouseRuns) reject('Lighthouse requires a run allowance.');
});

export const catalogSchema = z.array(productSchema).min(1).superRefine((products, ctx) => {
  const seen = new Set();
  for (const product of products) {
    if (seen.has(product.code)) ctx.addIssue({ code: 'custom', message: 'Duplicate product code' });
    seen.add(product.code);
  }
});

// Unknown benefits stay unset. A preview is never a grant or an orderable product.
const defaults = {
  version: 1, status: 'preview', currency: 'INR', scope: null, startingPrice: false,
  features: {}, limits: {},
};
export const initialProducts = catalogSchema.parse([
  { ...defaults, code: 'DOMAIN_TRIAL', name: 'Free trial', type: 'trial', amountPaise: 0,
    validityDays: 7, scope: 'domain', displayOrder: 0 },
  { ...defaults, code: 'ONE_TIME_FROM', name: 'One-time purchases', type: 'one_time',
    startingPrice: true, amountPaise: 900, validityDays: null, displayOrder: 1 },
  ...[['Starter', 4900], ['Business', 9900], ['Agency', 24900]].map(([name, amountPaise], i) => ({
    ...defaults, code: name.toUpperCase() + '_PASS', name: name + ' Pass', type: 'pass',
    amountPaise, validityDays: 30, displayOrder: i + 2,
  })),
]);
