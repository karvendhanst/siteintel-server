import { grantScope } from './paymentScope.js';
import mongoose from 'mongoose';
import { publishToAnalyticsQueue } from '../../../config/analyticsQueue.js';
import { analyticsPolicy, debit } from './analyticsBilling.js';
import { ApiError } from '../../../common/errors/ApiError.js';
import { DAY } from '../catalog.config.js';
const jobs = () => mongoose.connection.collection('billing_outbox');
const grants = () => mongoose.connection.collection('billing_grants');
const queue = 'analytics_page_view_queue';

export async function acceptView(ownerId, payload) {
  const {domainId,pageViewId} = payload;
  const _id = domainId+':'+pageViewId;
  const now = new Date();
  const entry = new Date(payload.entryTime ?? now), exit = new Date(payload.exitTime ?? now);
  if (!Number.isFinite(+entry) || !Number.isFinite(+exit) || exit < entry || +exit > +now+300000)
    throw ApiError.badRequest('Invalid page times.');
  try {
    await mongoose.connection.transaction(async session => {
      if (await jobs().findOne({_id},{session})) return;
      const policy = await analyticsPolicy(domainId,ownerId,session,'ingest');
      if (entry < policy.since) throw ApiError.badRequest('Outside history window.');
      const charge = await debit(ownerId,domainId,'analyticsPageviews',session);
      await jobs().insertOne({_id,...charge,domainId,ownerId,payload,attempts:0,nextAt:now,
        expiresAt:new Date(+entry+policy.days*DAY),createdAt:now},{session});
    });
  } catch (err) {
    if (err.code !== 11000 || !await jobs().findOne({_id})) throw err;
  }
  await dispatch(_id);
}

async function dispatch(_id) {
  const job = await jobs().findOneAndUpdate({_id,nextAt:{$lte:new Date()},attempts:{$lt:6}},
    {$inc:{attempts:1},$set:{nextAt:new Date(Date.now()+120000)}},{includeResultMetadata:false});
  if (!job) return;
  try {
    await publishToAnalyticsQueue(queue,{domainId:job.domainId,outboxId:_id});
  } catch (error) {
    console.error('[tracking] durable delivery deferred',error.message);
  }
}

export async function deliverView(id, process) {
  const job = await jobs().findOne({_id:id,nextAt:{$exists:true}});
  if (!job) return;
  await process(job.payload, async persist => mongoose.connection.transaction(async session=>{
    const active = await jobs().updateOne({_id:id,nextAt:{$exists:true}},
      {$set:{completedAt:new Date()},$unset:{payload:1,nextAt:1}},{session});
    if (!active.modifiedCount) return;
    const grant = await grants().findOne({...grantScope(), _id:job.grantId,revokedAt:null},{session});
    if (!grant) throw new ApiError(402,'MODULE_ACCESS_REQUIRED');
    const result = await persist(job.expiresAt);
    if (!result.inserted) await release(job,session);
    return result;
  }));
}
async function release(job,session) {
  await grants().updateOne({_id:job.grantId},{$inc:{['used.'+job.meter]:-1}},{session});
}
export async function recoverViews() {
  const rows = await jobs().find({nextAt:{$lte:new Date()}}).limit(100).toArray();
  for (const job of rows) {
    if (job.attempts < 6) await dispatch(job._id);
    else await mongoose.connection.transaction(async session=>{
      const result = await jobs().deleteOne({_id:job._id,nextAt:job.nextAt},{session});
      if (result.deletedCount) await release(job,session);
    });
  }
}
