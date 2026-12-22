import mongoose from 'mongoose';
import { ApiError } from '../../../common/errors/ApiError.js';
import AnalyticsDomain from '../../../models/analytics/AnalyticsDomain.model.js';
import { listProducts } from './catalog.service.js';

const grants = () => mongoose.connection.collection('billing_grants');
const operations = () => mongoose.connection.collection('billing_operations');
const meters = new Map([
  ['auditRuns', 'siteAudit'], ['lighthouseRuns', 'lighthouse'],
  ['analyticsPageviews', 'analytics'], ['analyticsEvents', 'analytics'],
]);

async function verifiedDomain(ownerId, domainId, session) {
  const domain = await AnalyticsDomain.findOne({
    ownerId, domainId, isActive: true, verificationStatus: 'verified',
  }).session(session ?? null).lean();
  if (!domain) throw ApiError.notFound('Verified website not found.');
  return domain;
}

export function trialGrant(domain, product) {
  if (!domain?.isActive || domain.verificationStatus !== 'verified' ||
      !domain.verifiedAt || !product || product.preview !== false ||
      product.code !== 'DOMAIN_TRIAL' || product.type !== 'trial') return null;
  const startsAt = new Date(domain.verifiedAt);
  return {
    _id: 'trial:' + domain.host.toLowerCase().replace(/^www\./, '').replace(/\.$/, ''),
    ownerId: domain.ownerId, domainIds: [domain.domainId],
    code: product.code, version: product.version, name: product.name,
    features: product.features, limits: product.limits, used: {},
    startsAt, expiresAt: new Date(startsAt.getTime() + 7 * 86400000),
  };
}

export async function startTrial(domain) {
  const [product] = await listProducts('DOMAIN_TRIAL');
  const grant = trialGrant(domain, product);
  if (!grant) return;
  const { _id, ...fields } = grant;
  // Keep the claim after expiry, account deletion and domain removal.
  await grants().updateOne({ _id }, { $setOnInsert: fields }, { upsert: true });
}

export function describeAccess(grant, now) {
  const { code, name, startsAt, expiresAt, limits, features, used } = grant;
  const active = !grant.revokedAt && startsAt <= now && (!expiresAt || expiresAt > now);
  const remaining = {};
  for (const [meter, feature] of meters) {
    remaining[meter] = active && features[feature] ? Math.max(0, limits[meter] - (used[meter] ?? 0)) : 0;
  }
  const auditSlots = remaining.auditRuns ? Math.max(0, limits.concurrentAudits - (used.concurrentAudits ?? 0)) : 0;
  return { code, name, startsAt, expiresAt, active, auditSlots, revoked: Boolean(grant.revokedAt), websiteCount: grant.domainIds.length, limits, features, remaining };
}

export async function getAccess(ownerId, domainId) {
  await verifiedDomain(ownerId, domainId);
  const rows = await grants().find({ ownerId, domainIds: domainId }).sort({ startsAt: -1 }).toArray();
  const now = new Date();
  return rows.map(row => describeAccess(row, now));
}

export async function requireDownload(audit, feature) {
  const csv = feature === 'csvExport';
  const enabled = csv ? process.env.BILLING_ENFORCE_AUDITS : process.env.BILLING_ENFORCE_LIGHTHOUSE;
  if (enabled !== 'true') return;
  const ownerId = String(audit.ownerId);
  const domainId = audit.projectId;
  if (!domainId) throw ApiError.forbidden('A verified website is required.');
  await verifiedDomain(ownerId, domainId);
  const now = new Date();
  const grant = await grants().findOne({
    ownerId, domainIds: domainId, revokedAt: null, startsAt: { $lte: now },
    $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
    ['features.' + feature]: true,
    [csv ? 'features.siteAudit' : 'features.lighthouse']: true,
  }, { projection: { _id: 1 } });
  if (!grant) throw ApiError.forbidden('This download is not included with your active access.');
}

export function reservationFilter(ownerId, domainId, meter, amount, pages, now) {
  if (!meters.has(meter) || !Number.isSafeInteger(amount) || amount < 1 ||
      (meter === 'auditRuns' && (amount !== 1 || !Number.isSafeInteger(pages) || pages < 1))) {
    throw ApiError.badRequest('Invalid usage request.');
  }
  const checks = [
    { $gte: ['$limits.' + meter, { $add: [amount, { $ifNull: ['$used.' + meter, 0] }] }] },
  ];
  if (meter === 'auditRuns') {
    checks.push({ $gte: ['$limits.pagesPerAudit', pages] },
      { $gt: ['$limits.concurrentAudits', { $ifNull: ['$used.concurrentAudits', 0] }] });
  }
  return {
    ownerId, domainIds: domainId, revokedAt: null, startsAt: { $lte: now },
    $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
    ['features.' + meters.get(meter)]: true, $expr: { $and: checks },
  };
}

// Internal only. Use the same immutable operation ID across queue retries.
export async function reserveUsage({ ownerId, domainId, operationId, meter, amount = 1, pages = null, productCode }, onReserved) {
  if (typeof operationId !== 'string' || !operationId || operationId.length > 200) {
    throw ApiError.badRequest('Missing or invalid operation ID.');
  }
  const _id = JSON.stringify([ownerId, operationId]);
  return mongoose.connection.transaction(async session => {
    await verifiedDomain(ownerId, domainId, session);
    const filter = reservationFilter(ownerId, domainId, meter, amount, pages, new Date());
    if (productCode) filter.code = productCode;
    const prior = await operations().findOne({ _id }, { session });
    if (prior) {
      if (prior.domainId !== domainId || prior.meter !== meter || prior.amount !== amount || prior.pages !== pages) {
        throw ApiError.conflict('Operation ID already used.');
      }
      return { state: prior.state, duplicate: true };
    }
    const increments = { ['used.' + meter]: amount };
    if (meter === 'auditRuns') increments['used.concurrentAudits'] = 1;
    const grant = await grants().findOneAndUpdate(filter, { $inc: increments }, {
      session, sort: { expiresAt: 1, _id: 1 }, returnDocument: 'after', includeResultMetadata: false,
    });
    if (!grant) throw new ApiError(402, meter === 'auditRuns'
      ? 'No available audit slot for this page count. Check Usage & Billing or wait for a running audit to finish.'
      : 'No eligible access with sufficient remaining usage.');
    await operations().insertOne({
      _id, ownerId, domainId, operationId, grantId: grant._id, meter, amount, pages,
      state: 'reserved', createdAt: new Date(),
    }, { session });
    if (onReserved) await onReserved(session);
    return { state: 'reserved', duplicate: false };
  });
}

export function settlementChanges(operation, state) {
  const changes = {};
  if (operation.meter === 'auditRuns') changes['used.concurrentAudits'] = -1;
  if (state === 'released') changes['used.' + operation.meter] = -operation.amount;
  return changes;
}

export async function settleUsage(ownerId, operationId, state, onSettlement) {
  if (!['consumed', 'released'].includes(state)) throw ApiError.badRequest('Invalid settlement.');
  return mongoose.connection.transaction(async session => {
    const op = await operations().findOneAndUpdate(
      { _id: JSON.stringify([ownerId, operationId]), state: 'reserved' },
      { $set: { state, settledAt: new Date() } },
      { session, returnDocument: 'before', includeResultMetadata: false }
    );
    if (!op) return false;
    if (onSettlement) await onSettlement(session);
    const changes = settlementChanges(op, state);
    if (Object.keys(changes).length) {
      const result = await grants().updateOne({ _id: op.grantId }, { $inc: changes }, { session });
      if (!result.matchedCount) throw ApiError.internal('Missing access grant.');
    }
    return true;
  });
}
