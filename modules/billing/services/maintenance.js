import { grantScope } from './paymentScope.js';
import mongoose from 'mongoose';
import { recoverViews } from './outbox.js';
import { reconcilePending } from './payment.service.js';
import { analyticsEmail } from '../../../config/emailTemplates.js';
import { sendEmail, mailConfigured } from '../../../config/mail.js';
import { byCode,DAY } from '../catalog.config.js';
import User from '../../../models/User.model.js';
import Domain from '../../../models/analytics/AnalyticsDomain.model.js';
import { Audit } from '../../../site-audit/models/siteAudit.models.js';
import { deleteAuditData } from '../../../site-audit/engine/audit/repo.js';

const db = name=>mongoose.connection.collection(name);
const collections = ['analytics_events','analytics_pagevisits','analytics_sessions','analytics_visitors','analytics_daily_stats'];
const grace = byCode.website_analytics.limits.graceDays*DAY;

export async function ensureIndexes() {
  await db('analytics_domains').createIndex({host:1,verificationStatus:1,isActive:1});
  await db('billing_grants').createIndex({ownerId:1,domainIds:1,expiresAt:1});
  await db('billing_grants').createIndex({purchaseId:1},{sparse:true});
  await db('billing_trial_hosts').createIndex({trialId:1});
  await db('billing_orders').createIndex({providerId:1},{unique:true,partialFilterExpression:{providerId:{$type:'string'}}});
  await db('billing_orders').createIndex({paymentId:1},{unique:true,partialFilterExpression:{paymentId:{$type:'string'}}});
  await db('billing_orders').createIndex({state:1,checkedAt:1,createdAt:1});
  await db('billing_outbox').createIndex({nextAt:1},{sparse:true});
  await db('billing_outbox').createIndex({expiresAt:1},{expireAfterSeconds:0});
  await db('email_challenges').createIndex({expiresAt:1},{expireAfterSeconds:0});
  await db('seo_snapshots').createIndex({expiresAt:1},{expireAfterSeconds:0});
  await db('billing_trials').createIndex({ownerId:1,state:1});
  for (const name of collections) await db(name).createIndex({domainId:1,expiresAt:1});
}

async function notify(grant,domainId,kind,deletion) {
  const id = JSON.stringify([grant._id,domainId,kind]);
  const log = db('billing_notifications');
  const now = new Date();
  const prior = await log.findOne({_id:id});
  if (prior?.sentAt) return prior.sentAt;
  if (prior?.retryAt>now) return null;
  const user = await User.findById(grant.ownerId).select('email emailVerifiedAt').lean();
  const site = await Domain.findOne({ownerId:grant.ownerId,domainId}).select('host').lean();
  if (!user?.emailVerifiedAt || !site) return null;
  const claim = await log.updateOne({_id:id,sentAt:null,retryAt:prior?.retryAt||null},
    {$set:{retryAt:new Date(+now+3600000)}},{upsert:!prior});
  if (!claim.modifiedCount && !claim.upsertedCount) return null;
  await sendEmail(user.email,analyticsEmail(kind,site.host,grant,deletion));
  await log.updateOne({_id:id},{$set:{sentAt:now}});
  return now;
}

async function maintainSite(ownerId,domainId,now,cleanup) {
  const rows = await db('billing_grants').find({...grantScope(),ownerId,domainIds:domainId,'features.analytics':true,
    startsAt:{$lte:now},revokedAt:null}).sort({expiresAt:-1}).toArray();
  if (!rows.length) return;
  const active = rows.filter(row=>!row.expiresAt || row.expiresAt>now);
  const latest = rows[0];
  const email = mailConfigured();
  if (active.length && email) {
    for (const row of active) {
      const meter = row.limits.analyticsPageviews ? 'analyticsPageviews' : 'analyticsEvents';
      const ratio = (row.used[meter]||0)/row.limits[meter];
      if (ratio>=.8) await notify(row,domainId,ratio>=1?'full':'warning');
    }
  }
  if (!cleanup) return;
  if (!active.length) {
    const deletion = +latest.expiresAt+grace;
    if (!email || +now<deletion-7*DAY) return;
    const sent = await notify(latest,domainId,'expiry',new Date(Math.max(deletion,+now+7*DAY)));
    if (!sent || +now<Math.max(deletion,+sent+7*DAY)) return;
  }
  for (const name of collections) {
    await mongoose.connection.transaction(async session=>{
      // Serialize deletion with paid renewal and trial activation.
      const owner = await db('users').updateOne({_id:new mongoose.Types.ObjectId(ownerId)},{$inc:{retentionRevision:1}},{session});
      if (!owner.matchedCount) return;
      const protection = await db('billing_grants').findOne({ownerId,domainIds:domainId,'features.analytics':true,
        revokedAt:null,startsAt:{$lte:new Date()},$or:[{expiresAt:null},{expiresAt:{$gt:new Date()}}]},{session});
      if (!active.length && protection) return;
      const filter = {domainId,expiresAt:active.length ? {$lte:now} : {$type:'date'}};
      const batch = await db(name).find(filter,{session,projection:{_id:1}}).limit(1000).toArray();
      if (batch.length) await db(name).deleteMany({_id:{$in:batch.map(d=>d._id)}},{session});
    });
  }
}
export async function maintainReports() {
  const now = new Date();
  const cleanup = process.env.BILLING_RETENTION_ENABLED==='true';
  if (cleanup) {
    const expired = await Audit.find({reportExpiresAt:{$lte:now},billingPending:{$ne:true}}).limit(25).lean();
    for (const row of expired) await deleteAuditData(row._id);
  }
  if (!cleanup && !mailConfigured()) return;
  const sites = db('billing_grants').aggregate([
    {$match:{...grantScope(),'features.analytics':true,revokedAt:null}},{$unwind:'$domainIds'},
    {$group:{_id:{ownerId:'$ownerId',domainId:'$domainIds'}}}
  ]);
  for await (const {_id} of sites) {
    try { await maintainSite(_id.ownerId,_id.domainId,now,cleanup); }
    catch (err) { console.error('[billing] retention deferred',err.message); }
  }
}
export function startMaintenance() {
  for (const [task,ms] of [[recoverViews,30000],[reconcilePending,300000],[maintainReports,900000]]) {
    let busy=false;
    setInterval(async()=>{
      if (busy || mongoose.connection.readyState!==1) return;
      busy=true;
      try { await task(); }
      catch (err) { console.error('[billing]',task.name,err.message); }
      finally { busy=false; }
    },ms).unref();
  }
}
