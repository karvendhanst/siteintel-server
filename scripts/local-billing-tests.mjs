// Ephemeral single-node test replica. No application .env or remote credentials.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {mkdtempDisposable} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import mongoose from 'mongoose';

const listener=createServer();
listener.listen(0,'127.0.0.1');
await once(listener,'listening');
const {port}=listener.address();
await new Promise(resolve=>listener.close(resolve));
const host='127.0.0.1:'+port;
const uri='mongodb://'+host+'/?directConnection=true';
await using fixture=await mkdtempDisposable(join(tmpdir(),'siteintel-test-'));
const mongod=spawn(process.env.MONGOD_PATH || 'mongod',
  ['--dbpath',fixture.path,'--port',String(port),'--bind_ip','127.0.0.1','--replSet','fixture','--logpath',join(fixture.path,'mongo.log')],
  {windowsHide:true,stdio:'inherit'});
const end=once(mongod,'exit');
const client=new mongoose.mongo.MongoClient(uri,{serverSelectionTimeoutMS:15000});
try {
  await client.connect();
  const admin=client.db('admin');
  await admin.command({replSetInitiate:{_id:'fixture',members:[{_id:0,host}]}});
  for(let n=0;n<100;n++) {
    if ((await admin.command({hello:1})).isWritablePrimary) break;
    await wait(100);
  }
  for(const name of ['usage','new-user']) {
    const child=spawn(process.execPath,['--test','--test-isolation=none','modules/billing/'+name+'.integration.test.js'],
      {windowsHide:true,stdio:'inherit',env:{...process.env,BILLING_TEST_URI:uri,RABBITMQ_URL:'amqp://127.0.0.1:1',VALKEY_URL:'redis://127.0.0.1:1'}});
    if ((await once(child,'exit'))[0]!==0) process.exitCode=1;
  }
} finally {
  if (mongod.exitCode===null) {
    await client.db('admin').command({shutdown:1,force:true,timeoutSecs:1}).catch(()=>{});
    const kill=setTimeout(()=>mongod.kill(),5000);
    await end;
    clearTimeout(kill);
  }
  await client.close();
}
