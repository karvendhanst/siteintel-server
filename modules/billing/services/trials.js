import { sendCode, withVerifiedCode } from '../../auth/services/emailOtp.js';
import mongoose from 'mongoose';
import { randomBytes, createHash } from 'node:crypto';
import User from '../../../models/User.model.js';
import Domain from '../../../models/analytics/AnalyticsDomain.model.js';
import { ApiError } from '../../../common/errors/ApiError.js';
import { byCode, websiteLimit } from '../catalog.config.js';

const claims = () => mongoose.connection.collection('billing_trials');
const grants = () => mongoose.connection.collection('billing_grants');
const hash = value => createHash('sha256').update(value).digest('hex');
const key = (owner, code) => owner + ':' + code;
export async function verifiedDomain(ownerId, domainId, session) {
  if (typeof domainId !== 'string') throw ApiError.badRequest('Choose a website.');
  const domain = await Domain.findOne({ ownerId, domainId, isActive: true, verificationStatus: 'verified' })
    .session(session ?? null).lean();
  if (!domain) throw ApiError.forbidden('DOMAIN_NOT_VERIFIED');
  return domain;
}

export async function verifyEmail(ownerId, { code }) {
  const user = await User.findById(ownerId).lean();
  if (!user) throw ApiError.unauthorized();
  if (user.emailVerifiedAt) return { verified: true };
  const id = key(ownerId, user.email);
  if (code === undefined) return sendCode(id, user.email);
  return withVerifiedCode(id, code, async session => {
    const result = await User.updateOne({ _id: user._id, email: user.email },
      { $set: { emailVerifiedAt: new Date() } }, { session });
    if (!result.matchedCount) throw ApiError.conflict('Account email changed.');
    return { verified: true };
  });
}

export async function trialStatus(ownerId) {
  const user = await User.findById(ownerId).select('emailVerifiedAt').lean();
  const used = await claims().find({ ownerId, state:'active' }).project({code:1}).toArray();
  return { emailVerified: !!user?.emailVerifiedAt, websiteLimit, used: used.map(t=>t.code) };
}
export async function startTrial(ownerId,{domainId,code}) {
  if (code !== 'website_analytics') throw ApiError.forbidden('TRIAL_NOT_AVAILABLE');
  const domain = await verifiedDomain(ownerId, domainId);
  const status = await trialStatus(ownerId);
  if (!status.emailVerified) throw ApiError.forbidden('Verify your email first.');
  if (status.used.includes(code)) throw ApiError.conflict('TRIAL_ALREADY_USED');
  const nonce = randomBytes(32).toString('hex');
  try {
    await claims().updateOne({ _id:key(ownerId,code),state:'pending' }, { $set:{
      ownerId,domainId,code,state:'pending',digest:hash(nonce),expiresAt:new Date(Date.now()+900000)
    } }, {upsert:true});
  } catch (err) {
    if (err.code===11000) throw ApiError.conflict('TRIAL_ALREADY_USED');
    throw err;
  }
  const url = new URL(domain.domain_url);
  url.hash = 'siteintel-setup=' + nonce;
  return { url:url.href };
}

export async function activateTrial(ownerId,domainId,code,session,nonce) {
  const p = byCode[code];
  if (!p?.available || !p.active || !p.trial) throw ApiError.forbidden('TRIAL_NOT_AVAILABLE');
  await verifiedDomain(ownerId,domainId,session);
  if (!await User.exists({_id:ownerId,emailVerifiedAt:{$ne:null}}).session(session)) throw ApiError.forbidden('Verify your email first.');
  await mongoose.connection.collection('users').updateOne({_id:new mongoose.Types.ObjectId(ownerId)},
    {$inc:{billingRevision:1}},{session});
  const _id = key(ownerId,code);
  const startsAt = new Date();
  const expiresAt = p.trial.hours ? new Date(+startsAt+p.trial.hours*3600000) : null;
  const record = {ownerId,domainId,code,state:'active',startsAt,expiresAt};
  if (code === 'website_analytics') {
    if (typeof nonce !== 'string' || nonce.length !== 64) throw ApiError.forbidden('Invalid setup link.');
    const result = await claims().updateOne({_id,domainId,state:'pending',digest:hash(nonce),expiresAt:{$gt:startsAt}},
      {$set:record,$unset:{digest:1}},{session});
    if (!result.modifiedCount) throw ApiError.conflict('Invalid or expired setup link.');
  } else {
    if (await claims().findOne({_id},{session})) throw ApiError.conflict('TRIAL_ALREADY_USED');
    await claims().insertOne({_id,...record},{session});
  }
  const grant = { _id:'trial:'+_id, ownerId, domainIds:[domainId], code, trial:true, trialId:_id,
    name:p.name,version:p.version,features:p.features,limits:{...p.limits,...p.trial},used:{},startsAt,expiresAt };
  await grants().insertOne(grant,{session});
  return grant;
}

export async function confirmSetup(req,res) {
  const {ownerId,domainId,domain_url} = req.analyticsDomain;
  const origin = req.get('origin');
  const expected = new URL(domain_url);
  if (origin !== expected.origin && origin !== expected.protocol+'//www.'+expected.host) throw ApiError.forbidden('Invalid setup origin.');
  await mongoose.connection.transaction(session=>activateTrial(ownerId,domainId,'website_analytics',session,req.body.nonce));
  res.sendStatus(204);
}
