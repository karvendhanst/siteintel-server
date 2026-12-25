// Access must survive a checkout pause or credential rotation.
// Before mode stamps, this module could only issue test purchases.
export function accessMode(env = process.env) {
  return env.NODE_ENV !== 'production' && env.RAZORPAY_MODE === 'test' ? 'test' : 'live';
}

export function grantScope(env = process.env) {
  const mode = accessMode(env);
  const legacy = { paymentMode: { $exists: false } };
  if (mode === 'live') legacy.purchaseId = { $exists: false };
  return { $and: [{ $or: [{ paymentMode: mode }, legacy] }] };
}
