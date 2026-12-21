const CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo'];

const METRIC_AUDITS = {
  fcpMs: 'first-contentful-paint',
  lcpMs: 'largest-contentful-paint',
  tbtMs: 'total-blocking-time',
  cls: 'cumulative-layout-shift',
  speedIndexMs: 'speed-index',
  ttiMs: 'interactive',
  ttfbMs: 'server-response-time',
};

const METRIC_DISPLAY = {
  fcp: 'first-contentful-paint',
  lcp: 'largest-contentful-paint',
  tbt: 'total-blocking-time',
  cls: 'cumulative-layout-shift',
  speedIndex: 'speed-index',
  tti: 'interactive',
  ttfb: 'server-response-time',
};

const DIAGNOSTIC_AUDIT_KEYS = new Set([
  'largest-contentful-paint-element',
  'layout-shifts',
  'diagnostics',
  'metrics',
  'network-requests',
  'network-rtt',
  'network-server-latency',
  'main-thread-tasks',
  'screenshot-thumbnails',
  'final-screenshot',
  'script-treemap-data',
  'resource-summary',
]);

const MAX_ITEMS = 10;
const SEVERITY_RANK = { critical: 0, warning: 1, info: 2 };

const percent = (score) =>
  typeof score === 'number' && !Number.isNaN(score) ? Math.round(score * 100) : null;
const numeric = (audit) => (typeof audit?.numericValue === 'number' ? audit.numericValue : null);
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

function compactItem(item) {
  const preferred = [
    'url',
    'source',
    'nodeLabel',
    'snippet',
    'totalBytes',
    'wastedBytes',
    'wastedMs',
    'label',
    'value',
  ];
  const output = {};
  for (const key of preferred) if (item[key] != null) output[key] = item[key];
  if (Object.keys(output).length === 0) {
    for (const [key, value] of Object.entries(item).slice(0, 6)) output[key] = value;
  }
  return JSON.stringify(output);
}

export function lighthouseSeverity({ score, impactMs, impactBytes }) {
  if ((impactMs ?? 0) >= 300 || (impactBytes ?? 0) >= 150_000) return 'critical';
  if (score != null && score < 50) return 'critical';
  if ((impactMs ?? 0) >= 100 || (impactBytes ?? 0) >= 50_000) return 'warning';
  if (score != null && score < 90) return 'warning';
  return 'info';
}

function extractFindings(lhr) {
  const findings = [];
  for (const category of CATEGORIES) {
    const refs = lhr.categories?.[category]?.auditRefs;
    for (const ref of Array.isArray(refs) ? refs : []) {
      const audit = lhr.audits?.[ref?.id];
      if (!audit || DIAGNOSTIC_AUDIT_KEYS.has(ref.id)) continue;
      const mode = audit.scoreDisplayMode ?? null;
      if (mode === 'numeric') continue;
      const score = percent(audit.score);
      const pass =
        score == null ||
        score >= 90 ||
        ['notApplicable', 'informative', 'manual', 'error'].includes(mode);
      if (pass) continue;
      const impactMs =
        typeof audit.details?.overallSavingsMs === 'number' ? audit.details.overallSavingsMs : null;
      const impactBytes =
        typeof audit.details?.overallSavingsBytes === 'number'
          ? audit.details.overallSavingsBytes
          : null;
      const rawItems = audit.details?.items;
      const items = (Array.isArray(rawItems) ? rawItems : isRecord(rawItems) ? [rawItems] : [])
        .filter(isRecord)
        .slice(0, MAX_ITEMS)
        .map(compactItem);
      findings.push({
        id: ref.id,
        category,
        title: audit.title ?? ref.id,
        description: audit.description ?? '',
        severity: lighthouseSeverity({ score, impactMs, impactBytes }),
        score,
        scoreDisplayMode: mode,
        displayValue: audit.displayValue ?? null,
        savingsMs: impactMs,
        savingsBytes: impactBytes,
        items,
      });
    }
  }
  return findings.sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      (b.savingsMs ?? 0) - (a.savingsMs ?? 0) ||
      (a.score ?? 100) - (b.score ?? 100)
  );
}

export function summarizeLhr(lhr) {
  const categories = lhr.categories ?? {};
  const summary = {
    finalUrl: lhr.finalDisplayedUrl ?? lhr.finalUrl ?? null,
    lighthouseVersion: lhr.lighthouseVersion ?? null,
    runtimeError: lhr.runtimeError ? `${lhr.runtimeError.code}: ${lhr.runtimeError.message}` : null,
    performanceScore: percent(categories.performance?.score),
    accessibilityScore: percent(categories.accessibility?.score),
    bestPracticesScore: percent(categories['best-practices']?.score),
    seoScore: percent(categories.seo?.score),
    findings: extractFindings(lhr),
    metrics: Object.fromEntries(
      Object.entries(METRIC_DISPLAY).map(([name, id]) => [
        name,
        lhr.audits?.[id]?.displayValue ?? null,
      ])
    ),
  };
  for (const [field, auditId] of Object.entries(METRIC_AUDITS)) {
    summary[field] = numeric(lhr.audits?.[auditId]);
  }
  return summary;
}
