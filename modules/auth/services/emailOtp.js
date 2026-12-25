import { randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import mongoose from 'mongoose';
import { sendEmail } from '../../../config/mail.js';
import { ApiError } from '../../../common/errors/ApiError.js';

const derive = promisify(scrypt);
const challenges = () => mongoose.connection.collection('email_challenges');
const invalid = () => ApiError.forbidden('Invalid or expired code. Request a new code if needed.');

export async function sendCode(id, email) {
  const code = String(randomInt(100000, 1000000));
  const salt = randomBytes(24).toString('hex');
  const digest = (await derive(code, salt, 32)).toString('hex');
  const now = Date.now();
  try {
    await challenges().updateOne(
      { _id: id, sentAt: { $lte: new Date(now - 60000) } },
      { $set: { salt, digest, attempts: 0, sentAt: new Date(now), expiresAt: new Date(now + 600000) } },
      { upsert: true }
    );
  } catch (error) {
    if (error.code === 11000) throw new ApiError(429, 'Wait one minute before resending.');
    throw error;
  }
  try {
    await sendEmail(email, 'Verify your SiteIntel email',
      'Your SiteIntel verification code is ' + code + '. It expires in 10 minutes. Never share this code. If you did not request it, ignore this email.');
  } catch (error) {
    await challenges().deleteOne({ _id: id, salt });
    throw error;
  }
  return { sent: true, retryAfter: 60 };
}

export async function withVerifiedCode(id, code, complete) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw ApiError.badRequest('Enter the six-digit code.');
  // Count failed attempts outside the transaction so a failed verification cannot undo them.
  const challenge = await challenges().findOneAndUpdate(
    { _id: id, expiresAt: { $gt: new Date() }, attempts: { $lt: 5 } },
    { $inc: { attempts: 1 } }, { includeResultMetadata: false }
  );
  if (!challenge) throw invalid();
  const digest = await derive(code, challenge.salt, 32);
  if (!timingSafeEqual(digest, Buffer.from(challenge.digest, 'hex'))) throw invalid();
  return mongoose.connection.transaction(async session => {
    const consumed = await challenges().deleteOne({
      _id: id, salt: challenge.salt, expiresAt: { $gt: new Date() },
    }, { session });
    if (!consumed.deletedCount) throw invalid();
    return complete(session);
  });
}
