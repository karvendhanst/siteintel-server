function int(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(value, fallback = false) {
  if (value == null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function list(value, fallback = []) {
  if (value == null || value === '') return fallback;

  if (Array.isArray(value)) {
    return value.map((part) => String(part).trim()).filter(Boolean);
  }

  if (typeof value === 'string') {
    return value
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
  }

  return fallback;
}

export const siteAuditConfig = {
  rabbitmq: {
    url: process.env.RABBITMQ_URL,
    jobsQueue: 'site-audit.jobs',
    eventsExchange: 'site-audit.events',
  },

  audit: {
    minPages: 1,
    maxDepth: Math.max(0,int(10)),
    defaultMaxPages: int(100),
    maxPagesLimit: int(1_000),
    crawlConcurrency: int(3),
    requestIntervalMs: int(500),
    pageTimeoutMs: int(15_000),
    maxDurationHours: int(24),
    userAgent: 'SiteAudit-Bot/1.0',
    allowPrivateHosts: bool(false),
    batchSize: int(25),
    leaseDurationMs: int(120_000),
    maxRetries: int(3),
  },

  lighthouse: {
    chromePath: process.env.CHROME_PATH || undefined,
    chromeFlags: list([
      '--headless=new',
      '--disable-quic',
      '--disable-gpu',
      '--disable-dev-shm-usage',
    ]),
    defaultMode: 'sample',
    defaultStrategies: list(['mobile', 'desktop']),
    saveReports: bool(true),
    runTimeoutMs: int(120_000),
    parallelism: Math.max(1,Math.min(2,Number(process.env.LIGHTHOUSE_CONCURRENCY)||1)),
  },
};

export { siteAuditConfig as config };
