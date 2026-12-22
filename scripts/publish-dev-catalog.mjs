import 'dotenv/config';
import mongoose from 'mongoose';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { launchProducts } from '../modules/billing/launch.config.js';
import { needsRevision } from '../modules/billing/revisions.js';
import { listProducts } from '../modules/billing/services/catalog.service.js';
import { checkoutEnabled } from '../modules/billing/services/razorpay.js';
import { startTrial, describeAccess } from '../modules/billing/services/access.service.js';
import { randomUUID } from 'node:crypto';
const e=process.env;
assert.equal(e.NODE_ENV,'development');
assert.equal(e.RAZORPAY_MODE,'test');
assert.ok(checkoutEnabled());
assert.ok(e.RAZORPAY_KEY_ID.startsWith('rzp_test_'));
const { EJSON } = mongoose.mongo.BSON;
const encode = v => EJSON.stringify(v,{relaxed:false});
await mongoose.connect(e.MONGO_URL||e.MONGODB_URL||e.MONGODB_URI,{autoIndex:false,autoCreate:false,serverSelectionTimeoutMS:10000});
try {
 const db=mongoose.connection;
 assert.equal(db.name,'test');
 const c=db.collection('billing_products');
 const rows=()=>c.find({}).sort({_id:1}).toArray();
 const before=await rows();
 assert.ok(before.length>=5 && before.every(x=>launchProducts.some(p=>p.code===x.code)));
 const indexes=await c.indexes();
 assert.ok(indexes.some(x=>x.unique && x.key.code===1 && x.key.version===-1));
 const snapshot=encode({database:db.name,collection:c.name,indexes,documents:before});
 const file='backups/pricing-'+Date.now()+'.ejson';
 await mkdir('backups',{recursive:true});
 await writeFile(file,snapshot,{flag:'wx',mode:0o600});
 const saved=await readFile(file,'utf8');
 assert.equal(saved,snapshot);
 assert.equal(encode(EJSON.parse(saved,{relaxed:false}).documents),encode(before));
 console.log('Verified backup',file,before.length);
 for (let run=0;run<2;run++) {
  const count=await db.transaction(async session=>{
   const existing=await c.find({},{session}).sort({_id:1}).toArray();
   if (!run) assert.equal(encode(existing),encode(before));
   const inserts=[];
   for(const item of launchProducts) {
    const last=existing.filter(x=>x.code===item.code).sort((a,b)=>b.version-a.version)[0];
    const {_id,createdAt,...fields}=last||{};
    if(needsRevision(last && fields,item)) inserts.push({...item,createdAt:new Date()});
   }
   if (inserts.length) await c.insertMany(inserts,{session});
   return inserts.length;
  });
  console.log('Inserted',count);
  if(run) assert.equal(count,0);
 }
 const visible=await listProducts();
 assert.equal(new Set(visible.map(p=>p.code)).size,8);
 assert.equal(visible.length,8);
 assert.equal(visible.filter(p=>p.checkoutEnabled).length,7);
 console.log('Verified 8 offers, 7 test checkouts');
 const domain={domainId:randomUUID(),host:randomUUID()+'.invalid',ownerId:randomUUID(),isActive:true,verificationStatus:'verified',verifiedAt:new Date()};
 const grants=db.collection('billing_grants');
 const key={_id:'trial:'+domain.host,ownerId:domain.ownerId};
 try {
  await startTrial(domain);
  await startTrial({...domain,verifiedAt:new Date(Date.now()+10000)});
  const trial=await grants.findOne(key);
  assert.equal(+trial.startsAt,+domain.verifiedAt);
  assert.equal(+trial.expiresAt-+trial.startsAt,7*86400000);
  assert.equal(describeAccess(trial,new Date()).remaining.auditRuns,2);
  assert.equal(describeAccess(trial,trial.expiresAt).active,false);
  console.log('Trial issuance, repeat verification and expiry passed');
 } finally {
  await grants.deleteOne(key);
  assert.equal(await grants.countDocuments(key),0);
  console.log('Isolated trial removed');
 }
} finally {await mongoose.disconnect()}
