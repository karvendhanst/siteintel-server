import { catalogSchema } from './catalog.config.js';

const switches = ['BILLING_ENFORCE_AUDITS', 'BILLING_ENFORCE_LIGHTHOUSE', 'BILLING_ENFORCE_ANALYTICS'];
export const meteringEnabled = env => switches.every(name => env[name] === 'true');

function secureOrigins(value) {
  try {
    return value.split(',').every(entry => {
      const url = new URL(entry.trim());
      return url.protocol === 'https:' && url.origin === entry.trim();
    });
  } catch { return false; }
}

export function releaseIssues(env, products) {
  const issues = [];
  const require = (condition, message) => { if (!condition) issues.push(message); };
  require(env.NODE_ENV === 'production', 'NODE_ENV must be production for secure cookies.');
  require(secureOrigins(env.FRONTEND_ORIGINS), 'Configure explicit HTTPS frontend origins.');
  require(env.MONGO_URL || env.MONGODB_URL || env.MONGODB_URI, 'MongoDB connection setting missing.');
  require(env.RABBITMQ_URL, 'RabbitMQ connection setting missing.');
  require(env.VALKEY_URL || env.REDIS_URL || env.REDIS_HOST || env.SENTINEL_HOSTS || env.SENTINEL_HOST_1,
    'Redis or Valkey connection setting missing.');
  require(env.DOMAIN_VERIFY_ALLOW_PRIVATE_HOSTS !== 'true', 'Disable private host verification.');
  require(/^rzp_live_[A-Za-z0-9]+$/.test(env.RAZORPAY_KEY_ID || ''), 'Live Razorpay key ID missing.');
  require(env.RAZORPAY_KEY_SECRET && env.RAZORPAY_WEBHOOK_SECRET &&
    env.RAZORPAY_KEY_SECRET !== env.RAZORPAY_WEBHOOK_SECRET, 'Configure distinct Razorpay API and webhook secrets.');
  require(meteringEnabled(env), 'Audit, Lighthouse and analytics enforcement must all be enabled for live checkout.');
  require(env.RAZORPAY_CHECKOUT_ENABLED === 'true', 'Checkout is disabled.');

  const result = catalogSchema.safeParse(products);
  if (!result.success) return [...issues, 'Invalid product configuration. Run catalog:validate for details.'];
  const published = result.data.filter(p => p.status === 'published');
  require(published.some(p => p.type === 'trial' && p.code === 'DOMAIN_TRIAL'), 'Published seven-day domain trial missing.');
  require(published.some(p => p.type === 'one_time' && p.amountPaise === 900), 'Published INR 9 one-time offer missing.');
  for (const [code, price] of [['STARTER_PASS',4900],['BUSINESS_PASS',9900],['AGENCY_PASS',24900]]) {
    require(published.some(p => p.type === 'pass' && p.code === code && p.amountPaise === price),
      'Missing or incorrectly priced published ' + code + '.');
  }
  for (const item of published) {
    if (item.scope === 'domain' && item.limits.websites !== 1) issues.push(item.code + ' must cover exactly one domain.');
    if (item.features.siteAudit && item.limits.pagesPerAudit > 1000) issues.push(item.code + ' exceeds the audit page cap.');
  }
  return issues;
}
