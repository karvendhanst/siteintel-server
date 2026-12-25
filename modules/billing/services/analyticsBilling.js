import { grantScope } from './paymentScope.js';
﻿import mongoose from 'mongoose';
import { ApiError } from '../../../common/errors/ApiError.js';
import Domain from '../../../models/analytics/AnalyticsDomain.model.js';
import { reservationFilter } from './access.service.js';

const DAY = 86400000;
const grants = () => mongoose.connection.collection('billing_grants');

export function retentionPolicy(rows, now = new Date()) {
  const valid = rows.filter(row => row.features?.analytics && row.limits?.retentionDays > 0 &&
    !row.revokedAt && row.startsAt <= now && (!row.expiresAt || row.expiresAt > now));
  if (!valid.length) throw new ApiError(402, 'MODULE_ACCESS_REQUIRED');
  const days = Math.max(...valid.map(row => row.limits.retentionDays));
  // UTC calendar days keep shared query cache keys stable across widget requests.
  const since = new Date(Math.floor(+now / DAY) * DAY - (days - 1) * DAY);
  return { days, since, csvExport: valid.some(row => row.features.csvExport) };
}

export async function analyticsPolicy(domainId, ownerId, session) {
  const domain = await Domain.findOne({domainId,...(ownerId && {ownerId:String(ownerId)}),isActive:true,verificationStatus:'verified'})
    .select('ownerId').session(session ?? null).lean();
  if (!domain) throw ApiError.notFound('DOMAIN_NOT_VERIFIED');
  ownerId = domain.ownerId;
  const now = new Date();
  const rows = await grants().find({
    ...grantScope(), ownerId: String(ownerId), domainIds: domainId, 'features.analytics': true, revokedAt: null,
    startsAt: { $lte: now }, $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
  }, { session, projection: { features: 1, limits: 1, startsAt: 1, expiresAt: 1 } }).toArray();
  return { ...retentionPolicy(rows, now), ownerId: String(ownerId) };
}

export function restrictRanges(current, previous, policy) {
  if (!policy) return previous;
  if (current.end < policy.since) throw ApiError.badRequest('Choose dates within your analytics retention window.');
  if (current.start < policy.since) current.start = policy.since;
  // Avoid showing misleading percentage changes against an incomplete baseline.
  return previous && previous.start >= policy.since ? previous : null;
}

// The source collection's unique index is the idempotency record. Both source
// writes and quota updates roll back together, including on worker retries.
export async function recordAnalytics(domainId, meter, timestamp, persist) {
  if (!['analyticsPageviews', 'analyticsEvents'].includes(meter)) throw ApiError.badRequest('Invalid metric.');
  if (!mongoose.get('transactionAsyncLocalStorage')) throw ApiError.serviceUnavailable();
  return mongoose.connection.transaction(async session => {
    const policy = await analyticsPolicy(domainId, null, session);
    const time = new Date(timestamp);
    if (!Number.isFinite(+time) || time < policy.since || +time > Date.now() + 300000) {
      throw ApiError.badRequest('Outside the analytics retention window.');
    }
    const expiresAt = new Date((Math.floor(+time / DAY) + policy.days) * DAY);
    const result = await persist(expiresAt);
    if (result.inserted) {
      await debit(policy.ownerId,domainId,meter,session);
    }
    return result;
  });
}

export async function debit(ownerId,domainId,meter,session) {
  const now = new Date();
  const filter = reservationFilter(ownerId,domainId,'analyticsEvents',1,null,now);
  // Older purchases have a separate pageview meter.
  if (meter === 'analyticsPageviews') {
    const legacy = reservationFilter(ownerId,domainId,meter,1,null,now);
    const row = await grants().findOneAndUpdate({...legacy,'limits.analyticsPageviews':{$gt:0}},
      {$inc:{'used.analyticsPageviews':1}},{session,includeResultMetadata:false,sort:{expiresAt:1}});
    if (row) return {grantId:row._id,meter};
    filter['limits.analyticsPageviews'] = {$exists:false};
  }
  const row = await grants().findOneAndUpdate(filter,{$inc:{'used.analyticsEvents':1}},
    {session,includeResultMetadata:false,sort:{expiresAt:1,_id:1}});
  if (!row) throw new ApiError(402,'USAGE_LIMIT_EXCEEDED');
  return {grantId:row._id,meter:'analyticsEvents'};
}
