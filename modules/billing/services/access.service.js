import { byCode } from '../catalog.config.js';
import { grantScope } from './paymentScope.js';
import mongoose from 'mongoose';
import { ApiError } from '../../../common/errors/ApiError.js';
import { verifiedDomain, activateTrial } from './trials.js';

const grants = () => mongoose.connection.collection('billing_grants');
const operations = () => mongoose.connection.collection('billing_operations');
const meters = new Map([
  ['auditRuns', 'siteAudit'], ['lighthouseRuns', 'lighthouse'],
  ['analyticsPageviews', 'analytics'], ['analyticsEvents', 'analytics'],
]);

export function describeAccess(grant, now) {
  const { code, name, startsAt, expiresAt, limits, features, used = {} } = grant;
  const active = !grant.revokedAt && startsAt <= now && (!expiresAt || expiresAt > now);
  const remaining = {};
  for (const [meter, feature] of meters) {
    remaining[meter] = active && features[feature] ? Math.max(0, (limits[meter] ?? 0) - (used[meter] ?? 0)) : 0;
  }
  const auditSlots = remaining.auditRuns ? Math.max(0, limits.concurrentAudits - (used.concurrentAudits ?? 0)) : 0;
  const meter = features.analytics ? (limits.analyticsPageviews ? 'analyticsPageviews' : 'analyticsEvents') : 'auditRuns';
  const status = grant.revokedAt ? 'REVOKED' : startsAt > now ? 'SCHEDULED' :
    !active ? (grant.trial ? 'TRIAL_EXPIRED' : 'EXPIRED') :
    limits[meter] && !remaining[meter] ? 'LIMIT_REACHED' : grant.trial ? 'TRIAL_ACTIVE' : 'ACTIVE';
  return { status, used, version:grant.version, productKey:grant.productKey || code, trial: !!grant.trial, code, name, startsAt, expiresAt, active, auditSlots, revoked: Boolean(grant.revokedAt), websiteCount: grant.domainIds.length, limits, features, remaining };
}

export function productStates(rows) {
  function state(feature) {
    const grants = rows.filter(g=>g.features[feature]);
    return grants.find(g=>g.active && g.status!=='LIMIT_REACHED')?.status ||
      grants.find(g=>g.active)?.status || grants[0]?.status || 'NOT_PURCHASED';
  }
  return {website_analytics:state('analytics'),site_audit:state('siteAudit'),seo_reports:'FREE'};
}

export async function getAccess(ownerId, domainId) {
  await verifiedDomain(ownerId, domainId);
  const rows = await grants().find({ ...grantScope(), ownerId, domainIds: domainId }).sort({ startsAt: -1 }).toArray();
  const now = new Date();
  return rows.map(row => describeAccess(row, now));
}

export async function requireDownload(audit) {
  if (audit.reportExpiresAt && audit.reportExpiresAt <= new Date()) throw ApiError.forbidden('MODULE_ACCESS_EXPIRED');
  await verifiedDomain(String(audit.ownerId),audit.projectId);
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
    ...grantScope(), ownerId, domainIds: domainId, revokedAt: null, startsAt: { $lte: now },
    $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
    ['features.' + meters.get(meter)]: true, $expr: { $and: checks },
  };
}

// Internal only. Use the same immutable operation ID across queue retries.
export async function reserveUsage({ ownerId, domainId, operationId, meter, amount = 1, pages = null, trial = false, productCode }, onReserved) {
  if (typeof operationId !== 'string' || !operationId || operationId.length > 200) {
    throw ApiError.badRequest('Missing or invalid operation ID.');
  }
  const _id = JSON.stringify([ownerId, operationId]);
  return mongoose.connection.transaction(async session => {
    await verifiedDomain(ownerId, domainId, session);
    const filter = reservationFilter(ownerId, domainId, meter, amount, pages, new Date());
    if (productCode) filter.code = productCode;
    else if (meter === 'auditRuns') filter.code = {$in:['site_audit','all_access']};
    const prior = await operations().findOne({ _id }, { session });
    if (prior) {
      if (prior.domainId !== domainId || prior.meter !== meter || prior.amount !== amount || prior.pages !== pages) {
        throw ApiError.conflict('Operation ID already used.');
      }
      return { state: prior.state, duplicate: true };
    }
    if (meter === 'auditRuns') {
      const slots = mongoose.connection.collection('billing_slots');
      for (const [id,max] of [['global',Number(process.env.MAX_ACTIVE_AUDITS || 2)],[ownerId,1]]) {
        await slots.updateOne({_id:id},{$setOnInsert:{count:0}},{session,upsert:true});
        const lock = await slots.updateOne({_id:id,count:{$lt:max}},{$inc:{count:1}},{session});
        if (!lock.modifiedCount) throw ApiError.conflict('Audit capacity reached. Try again shortly.');
      }
      if (trial) {
        if (pages > byCode.site_audit.trial.pagesPerAudit) throw ApiError.badRequest('Trial page limit exceeded.');
        const row = await activateTrial(ownerId,domainId,'site_audit',session);
        filter._id = row._id;
        // The new trial starts after the initial reservation filter was built.
        filter.startsAt = { $lte: row.startsAt };
      } else filter.trial = { $ne:true };
    }
    const increments = { ['used.' + meter]: amount };
    if (meter === 'auditRuns') increments['used.concurrentAudits'] = 1;
    const expiring = meter === 'auditRuns' && await grants().findOne({...filter,expiresAt:{$gt:new Date()}},{session});
    if (expiring) filter.expiresAt = {$gt:new Date()};
    const grant = await grants().findOneAndUpdate(filter, { $inc: increments, $currentDate:{updatedAt:true} }, {
      session, sort: { expiresAt: 1, _id: 1 }, returnDocument: 'after', includeResultMetadata: false,
    });
    if (!grant) throw new ApiError(402, meter === 'auditRuns'
      ? 'AUDIT_CREDIT_REQUIRED'
      : 'No eligible access with sufficient remaining usage.');
    await operations().insertOne({
      _id, ownerId, domainId, operationId, grantId: grant._id, trialId: grant.trialId, meter, amount, pages,
      state: 'reserved', createdAt: new Date(),
    }, { session });
    if (onReserved) await onReserved(session, grant);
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
    if (op.meter === 'auditRuns') {
      await mongoose.connection.collection('billing_slots').updateMany({_id:{$in:['global',ownerId]},count:{$gt:0}},{$inc:{count:-1}},{session});
      if (op.trialId && state === 'released') {
        await mongoose.connection.collection('billing_trial_hosts').deleteOne({trialId:op.trialId},{session});
        await mongoose.connection.collection('billing_trials').deleteOne({_id:op.trialId},{session});
        await grants().deleteOne({_id:op.grantId},{session});
        return true;
      }
    }
    const changes = settlementChanges(op, state);
    if (Object.keys(changes).length) {
      const result = await grants().updateOne({ _id: op.grantId }, { $inc: changes, $currentDate:{updatedAt:true} }, { session });
      if (!result.matchedCount) throw ApiError.internal('Missing access grant.');
    }
    return true;
  });
}
