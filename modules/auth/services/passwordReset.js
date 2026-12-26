import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import User from '../../../models/User.model.js';
import { AuthSession } from '../../../models/session.model.js';
import { redisClient } from '../../../config/redis.js';
import { mailConfigured, sendEmail } from '../../../config/mail.js';
import { resetCodeEmail, passwordChangedEmail } from '../../../config/emailTemplates.js';
import { ApiError } from '../../../common/errors/ApiError.js';
import { sendCode, withVerifiedCode } from './emailOtp.js';
import { hashToken, hashPassword, signupCodeSchema } from './auth.service.js';

const challenges = () => mongoose.connection.collection('email_challenges');
const resetId = user => 'reset:'+hashToken(user._id+':'+user.email+':'+user.passwordHash);
const grantId = token => 'reset-grant:'+hashToken(token);
const invalid = () => ApiError.forbidden('Reset expired or already used. Request a new code.');
export const verifyResetSchema = signupCodeSchema.extend({code:z.string().regex(/^\d{6}$/, 'Enter the six-digit code.')});
export const finishResetSchema = z.object({
  token:z.string().regex(/^[\w-]{43}$/, 'Request a new reset code.'),
  password:z.string().min(12,'Use at least 12 characters.').max(128)
});

async function throttle(action,ip,email,limit) {
  try {
    if (redisClient.status==='wait') await redisClient.connect();
    for (const [value,max] of [['ip:'+ip,limit*5],['email:'+email,limit]]) {
      const key='reset:'+action+':'+hashToken(value);
      const count=await redisClient.incr(key);
      if (count===1) await redisClient.expire(key,3600);
      if (count>max) throw new ApiError(429,'Too many attempts. Try again later.');
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw ApiError.serviceUnavailable('Password reset is temporarily unavailable.');
  }
}

const account = email => User.findOne({email,status:'active'}).select('+passwordHash').lean();

export async function requestReset({email},ip) {
  email=email.toLowerCase();
  if (!mailConfigured()) throw ApiError.serviceUnavailable('Password reset is temporarily unavailable.');
  await throttle('send',ip,email,6);
  // Return the same response before account lookup and SMTP delivery.
  setImmediate(async ()=>{
    try {
      const user=await account(email);
      if (user) await sendCode(resetId(user),email,resetCodeEmail);
    } catch (error) {
      if (error.statusCode!==429) console.error('[reset] Code delivery failed');
    }
  });
  return {retryAfter:60};
}

export async function verifyReset({email,code},ip) {
  email=email.toLowerCase();
  await throttle('verify',ip,email,25);
  const user=await account(email);
  if (!user) throw ApiError.forbidden('Invalid or expired code. Request a new code if needed.');
  const id=resetId(user);
  return withVerifiedCode(id,code,async session=>{
    const token=randomBytes(32).toString('base64url');
    await challenges().insertOne({_id:grantId(token),userId:user._id,source:id,
      expiresAt:new Date(Date.now()+5*60000)},{session});
    return {token};
  });
}

export async function finishReset({token,password}) {
  const result=await mongoose.connection.transaction(async session=>{
    const grant=await challenges().findOneAndDelete({_id:grantId(token),expiresAt:{$gt:new Date()}},
      {session,includeResultMetadata:false});
    if (!grant) throw invalid();
    const user=await User.findOne({_id:grant.userId,status:'active'}).select('+passwordHash').session(session).lean();
    if (!user || grant.source!==resetId(user)) throw invalid();
    const updated=await User.updateOne({_id:user._id,passwordHash:user.passwordHash,status:'active'},
      {$set:{passwordHash:hashPassword(password)}},{session});
    if (updated.matchedCount!==1) throw invalid();
    await AuthSession.deleteMany({userId:user._id},{session});
    return user;
  });
  sendEmail(result.email,passwordChangedEmail()).catch(()=>console.error('[reset] Notification failed'));
  return result._id;
}
