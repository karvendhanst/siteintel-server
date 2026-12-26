import 'dotenv/config';
import mongoose from 'mongoose';
import Session from '../models/analytics/AnalyticsSession.model.js';
import { cityDatabase } from '../worker/utils/cityDatabase.js';
import { resolveGeoLocation, locationFields } from '../worker/utils/analytics.utils.js';

const domainId = process.argv.find(arg=>arg.startsWith('--domain='))?.slice(9);
const apply = process.argv.includes('--apply');
if (!domainId) throw Error('Specify --domain=<domainId>. Preview is read-only unless --apply is supplied.');
if (!await cityDatabase()) throw Error('No city database available');
const uri=process.env.MONGO_URL || process.env.MONGODB_URL || process.env.MONGODB_URI;
await mongoose.connect(uri,{autoIndex:false,autoCreate:false});
try {
  const filter={domainId,country:{$in:['Unknown','',null]},ipAddress:{$type:'string'},
    $or:[{expiresAt:null},{expiresAt:{$gt:new Date()}}]};
  let checked=0,matched=0,updated=0;
  const cursor=Session.find(filter).select('_id ipAddress').lean().cursor();
  for await (const row of cursor) {
    checked++;
    const result=await resolveGeoLocation(row.ipAddress);
    if (!result.countryCode) continue;
    matched++;
    if (apply) {
      const change=await Session.updateOne({...filter,_id:row._id,ipAddress:row.ipAddress},
        {$set:locationFields(result)},{timestamps:false});
      updated+=change.modifiedCount;
    }
  }
  console.log({preview:!apply,checked,matched,updated});
} finally {
  await mongoose.disconnect();
}

