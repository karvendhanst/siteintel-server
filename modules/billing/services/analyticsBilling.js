import { grantScope } from './paymentScope.js';
﻿import mongoose from 'mongoose';
import { ApiError } from '../../../common/errors/ApiError.js';
import Domain from '../../../models/analytics/AnalyticsDomain.model.js';
import { activateTrial } from './trials.js';
import { reservationFilter } from './access.service.js';

const DAY = 86400000;
const grants = () => mongoose.connection.collection('billing_grants');

export function retentionPolicy(rows, now = new Date(), history=false) {
  const valid = rows.filter(row => row.features?.analytics && row.limits?.retentionDays > 0 &&
    !row.revokedAt && row.startsAt <= now && (history || !row.expiresAt || row.expiresAt > now));
  if (!valid.length) throw new ApiError(402, 'MODULE_ACCESS_REQUIRED');
  const days = Math.max(...valid.map(row => row.limits.retentionDays));
  // UTC calendar days keep shared query cache keys stable across widget requests.
  const since = new Date(Math.floor(+now / DAY) * DAY - (days - 1) * DAY);
  return { days, since, csvExport: valid.some(row => row.features.csvExport) };
}

export function hasCapacity(row) {
  const meter = row.limits.analyticsPageviews ? 'analyticsPageviews' : 'analyticsEvents';
  return row.limits[meter] > (row.used?.[meter] ?? 0);
}

export async function analyticsPolicy(domainId, ownerId, session, mode='collect') {
  const domain = await Domain.findOne({domainId,...(ownerId && {ownerId:String(ownerId)}),isActive:true,verificationStatus:'verified'})
    .select('ownerId').session(session ?? null).lean();
  if (!domain) throw ApiError.notFound('DOMAIN_NOT_VERIFIED');
  ownerId = domain.ownerId;
  const now = new Date();
  const rows = await grants().find({
    ...grantScope(), ownerId: String(ownerId), domainIds: domainId, 'features.analytics': true, revokedAt: null,
    startsAt: { $lte: now },
    ...(mode !== 'history' && {$or:[{expiresAt:null},{expiresAt:{$gt:now}}]}),
  }, { session, projection: { features:1,limits:1,startsAt:1,expiresAt:1,used:1,version:1 } }).toArray();
  if (mode === 'history') {
    // Only the report path can read a previous period. Retention still bounds queries.
    return {...retentionPolicy(rows,now,true),ownerId:String(ownerId)};
  }
  if (!rows.length && mode === 'ingest' && session) {
    const prior = await grants().findOne({...grantScope(),ownerId:String(ownerId),domainIds:domainId,
      'features.analytics':true},{session,projection:{_id:1}});
    if (!prior) rows.push(await activateTrial(String(ownerId),domainId,'website_analytics',session));
  }
  const available = rows.filter(hasCapacity);
  if (!available.length) throw new ApiError(402,rows.length?'USAGE_LIMIT_EXCEEDED':'MODULE_ACCESS_REQUIRED');
  return { ...retentionPolicy(available,new Date()), ownerId:String(ownerId),
    pageviewsOnly:available.some(row=>row.version===2 && row.limits.analyticsPageviews) };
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
    const policy = await analyticsPolicy(domainId, null, session, 'ingest');
    const time = new Date(timestamp);
    if (!Number.isFinite(+time) || time < policy.since || +time > Date.now() + 300000) {
      throw ApiError.badRequest('Outside the analytics retention window.');
    }
    const expiresAt = new Date((Math.floor(+time / DAY) + policy.days) * DAY);
    const result = await persist(expiresAt);
    if (result.inserted && !(meter === 'analyticsEvents' && policy.pageviewsOnly)) {
      await debit(policy.ownerId,domainId,meter,session);
    }
    return result;
  });
}

export async function debit(ownerId,domainId,meter,session) {
  const now = new Date();
  const filter = reservationFilter(ownerId,domainId,'analyticsEvents',1,null,now);
  // New purchases count pageviews. Fall back to event-based legacy grants.
  if (meter === 'analyticsPageviews') {
    const pageviews = reservationFilter(ownerId,domainId,meter,1,null,now);
    const row = await grants().findOneAndUpdate({...pageviews,'limits.analyticsPageviews':{$gt:0}},
      {$inc:{'used.analyticsPageviews':1},$currentDate:{updatedAt:true}},{session,includeResultMetadata:false,sort:{trial:1,expiresAt:1}});
    if (row) return {grantId:row._id,meter};
    filter['limits.analyticsPageviews'] = {$exists:false};
  }
  const row = await grants().findOneAndUpdate(filter,{$inc:{'used.analyticsEvents':1}},
    {session,includeResultMetadata:false,sort:{expiresAt:1,_id:1}});
  if (!row) throw new ApiError(402,'USAGE_LIMIT_EXCEEDED');
  return {grantId:row._id,meter:'analyticsEvents'};
}
