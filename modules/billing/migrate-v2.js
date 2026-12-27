import mongoose from 'mongoose';
import { pathToFileURL } from 'node:url';
import { trialHostKey } from './services/hostKey.js';

// Only add missing normalized-host locks. Never edit a trial, order or grant.
export async function backfill(db,apply=false) {
  const locks=db.collection('billing_trial_hosts');
  const result={apply,existing:0,missing:0,inserted:0,unresolved:0,sharedHosts:0};
  const claims=db.collection('billing_trials').find({state:'active',code:{$in:['website_analytics','site_audit']}})
    .sort({startsAt:1,_id:1});
  const seen=new Set();
  for await (const claim of claims) {
    const site=await db.collection('analytics_domains').findOne({domainId:claim.domainId,ownerId:claim.ownerId},{projection:{host:1}});
    if (!site?.host) {
      if (await locks.findOne({trialId:claim._id})) result.existing++;
      else result.unresolved++;
      continue;
    }
    const _id=trialHostKey(site.host,claim.code);
    if (seen.has(_id)) { result.sharedHosts++; continue; }
    seen.add(_id);
    if (await locks.findOne({_id})) { result.existing++; continue; }
    result.missing++;
    if (apply) {
      const change=await locks.updateOne({_id},{$setOnInsert:{trialId:claim._id,code:claim.code,
        createdAt:new Date(),source:'v2-backfill'}},{upsert:true});
      result.inserted+=change.upsertedCount;
    }
  }
  return result;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const args=process.argv.slice(2);
  if (!process.env.MONGO_URL || args.length>1 || args.some(a=>!['--apply','--dry-run'].includes(a)))
    throw Error('Set MONGO_URL with an explicit database and pass --dry-run or --apply');
  if (!/^mongodb(?:\+srv)?:\/\/[^/]+\/[^/?]+/.test(process.env.MONGO_URL)) throw Error('Database name required');
  const client=new mongoose.mongo.MongoClient(process.env.MONGO_URL);
  try {
    const result=await backfill(client.db(),args.includes('--apply'));
    console.log(JSON.stringify(result));
    if (result.unresolved || result.sharedHosts) process.exitCode=2;
  } finally { await client.close(); }
}
