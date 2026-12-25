import amqp from 'amqplib';
import { EventEmitter } from 'node:events';
import { deliverView } from './services/outbox.js';
import { processPageView } from '../../worker/functions/pageView.processor.js';
import nodemailer from 'nodemailer';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import dns from 'node:dns/promises';
import mongoose from 'mongoose';
import express from 'express';
import cookieParser from 'cookie-parser';
import auth from '../auth/routes/auth.routes.js';
import domains from '../domains/routes/domain.routes.js';
import tracking from '../tracking/routes/tracking.routes.js';
import payments from './routes/payment.routes.js';
import pricing from './routes/publicPricing.routes.js';
import { redisClient } from '../../config/redis.js';
import { errorHandler } from '../../common/errors/errorHandler.js';
import { ensureIndexes } from './services/maintenance.js';
import { createReservedAudit,settleAudit } from '../../site-audit/services/auditBilling.js';
import { Audit } from '../../site-audit/models/siteAudit.models.js';

const uri = process.env.BILLING_TEST_URI;
test('fresh signup, website, independent trials, audit recovery and account isolation',{skip:!uri},async t=>{
  const url = new URL(uri);
  assert.equal(url.protocol,'mongodb:');
  assert.equal(url.hostname,'127.0.0.1');
  assert.equal(url.pathname,'/');
  url.pathname='/siteintel_test_'+randomUUID().replaceAll('-','');
  url.searchParams.set('directConnection','true');
  mongoose.set('transactionAsyncLocalStorage',true);
  await mongoose.connect(url.href,{serverSelectionTimeoutMS:5000});
  t.after(async()=>{await mongoose.disconnect();redisClient.disconnect();});
  await ensureIndexes();
  for (const name of ['connect','get','set','incr','expire','del','publish'])
    t.mock.method(redisClient,name,async()=>name==='get'?null:1);
  const app=express();
  app.use(express.json(),cookieParser());
  app.use('/auth',auth);
  app.use('/websites',domains);
  app.use('/tracking',tracking);
  app.use('/billing',payments);
  app.use('/products',pricing);
  const encryptionKey = Buffer.alloc(32,7);
  Object.assign(process.env,{SEO_ENABLED:'true',GOOGLE_GSC_CLIENT_ID:'fixture',GOOGLE_GSC_CLIENT_SECRET:'fixture',
    SEO_TOKEN_ENCRYPTION_KEY:encryptionKey.toString('base64'),SEO_FRONTEND_ORIGIN:'https://example.test',
    GOOGLE_GSC_REDIRECT_URI:'https://example.test/v1/seo/oauth2callback'});
  const {default:seo}=await import('../seo/routes.js');
  app.use('/seo',seo);
  app.use(errorHandler);
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>server.close());
  let cookie='',pin;
  const request=global.fetch;
  Object.assign(process.env, {
    SMTP_HOST:'smtp.gmail.com', SMTP_PORT:'587', SMTP_SECURE:'false',
    SMTP_USER:'sender@example.test', SMTP_PASS:'fixture', SMTP_FROM:'SiteIntel <sender@example.test>',
  });
  t.mock.method(nodemailer,'createTransport',options=>{
    assert.equal(options.requireTLS,true);
    assert.equal(options.secure,false);
    assert.equal(options.port,587);
    return {sendMail:async message=>{
      assert.equal(message.from,process.env.SMTP_FROM);
      pin=message.text.match(/\d{6}/)[0];
      return {accepted:[message.to]};
    }};
  });
  async function call(path,body,expected=200){
    const r=await request('http://127.0.0.1:'+server.address().port+path,{
      method:body?'POST':'GET',headers:{cookie,'content-type':'application/json',origin:'https://example.test'},
      body:body && JSON.stringify(body)});
    if (r.headers.has('set-cookie')) cookie=r.headers.get('set-cookie').split(';')[0];
    const result=r.status===204?{}:await r.json();
    assert.equal(r.status,expected,path+' '+(result.message||r.status));
    return path.startsWith('/seo/') ? result : result.data;
  }
  const account={name:'First user',email:'first@example.test',password:randomUUID()};
  await call('/auth/register',account,400);
  await call('/auth/register/code',{email:account.email});
  await call('/auth/register/code',{email:account.email},429);
  await call('/auth/register',{...account,code:'000000'},403);
  assert.equal(cookie,'');
  assert.equal(await mongoose.connection.collection('users').countDocuments(),0);
  const codes = mongoose.connection.collection('email_challenges');
  const key = { _id: 'signup:' + account.email };
  const originalPin = pin;
  await codes.updateOne(key, { $set: {expiresAt:new Date(0),sentAt:new Date(0)} });
  await call('/auth/register',{...account,code:originalPin},403);
  await call('/auth/register/code',{email:account.email});
  for (let i=0;i<5;i++) await call('/auth/register',{...account,code:'000000'},403);
  await call('/auth/register',{...account,code:pin},403);
  await codes.updateOne(key, { $set: {sentAt:new Date(0)} });
  await call('/auth/register/code',{email:account.email});
  assert.equal(cookie,'');
  const {user}=await call('/auth/register',{...account,code:pin},201);
  await call('/auth/register',{...account,code:pin},403);
  assert.equal((await call('/billing/trials')).emailVerified,true);
  assert.equal((await call('/auth/me')).user.id,user.id);
  assert.deepEqual(await call('/websites'),[]);
  assert.equal((await call('/products')).length,4);
  const body={domainName:'First website',domainUrl:'https://example.test'};
  const {domainId}=await call('/websites',body,201);
  await call('/websites',body,409);
  const input={domainId,code:'website_analytics'};
  await call('/billing/trials',input,403);
  const site=await mongoose.connection.collection('analytics_domains').findOne({domainId});
  t.mock.method(dns,'resolveTxt',async()=>[[site.verificationToken]]);
  assert.equal((await call('/websites/'+domainId+'/verify',{})).verified,true);
  const access=()=>call('/websites/'+domainId+'/access');
  assert.deepEqual(await access(),[]);
  assert.equal((await call('/billing/email',{})).verified,true);
  const setup=await call('/billing/trials',input);
  assert.deepEqual(await access(),[]);
  const proof={nonce:new URL(setup.url).hash.split('=')[1],trackingKey:site.trackingKey};
  await call('/tracking/setup/'+domainId,proof,204);
  await call('/tracking/setup/'+domainId,proof,409);
  const [grant]=await access();
  assert.equal(grant.remaining.analyticsEvents,2500);
  assert.equal(Date.parse(grant.expiresAt)-Date.parse(grant.startsAt),72*3600000);
  const event={trackingKey:site.trackingKey,eventId:randomUUID(),eventType:'custom',eventName:'sample',visitorId:randomUUID(),sessionId:randomUUID()};
  await call('/tracking/event/events/'+domainId,event,201);
  await call('/tracking/event/events/'+domainId,event,201);
  assert.equal((await access())[0].remaining.analyticsEvents,2499);
  await t.test('ingest publishes a page view and worker persists it exactly once', async t=>{
    const sent = [];
    const channel = Object.assign(new EventEmitter(), {
      assertQueue:async()=>{}, waitForConfirms:async()=>{},
      sendToQueue(queue,body){ sent.push({queue,...JSON.parse(body)}); return true; }
    });
    t.mock.method(amqp,'connect',async()=>Object.assign(new EventEmitter(),{createConfirmChannel:async()=>channel}));
    const view = {trackingKey:site.trackingKey,visitorId:event.visitorId,sessionId:event.sessionId,
      pageViewId:randomUUID(),pageUrl:'https://example.test/page',pageTitle:'Example',
      entryTime:Date.now()-5000,exitTime:Date.now(),timeOnPage:5,clicks:1,maxScroll:20};
    await call('/tracking/ingest/'+domainId,view,202);
    assert.equal(sent.length,1);
    assert.equal(sent[0].queue,'analytics_page_view_queue');
    await deliverView(sent[0].outboxId,processPageView);
    await deliverView(sent[0].outboxId,processPageView);
    const rows = mongoose.connection.collection('analytics_pagevisits');
    assert.equal(await rows.countDocuments({domainId,pageViewId:view.pageViewId}),1);
    assert.equal((await access())[0].remaining.analyticsEvents,2498);
  });
  const second=await call('/websites',{...body,domainUrl:'other.test'},201);
  const other=await mongoose.connection.collection('analytics_domains').findOne({domainId:second.domainId});
  dns.resolveTxt.mock.mockImplementation(async()=>[[other.verificationToken]]);
  await call('/websites/'+second.domainId+'/verify',{});
  await call('/billing/trials',{...input,domainId:second.domainId},409);
  assert.deepEqual(await call('/websites/'+second.domainId+'/access'),[]);
  const audit={_id:new mongoose.Types.ObjectId(),ownerId:user.id,projectId:domainId,status:'queued',trial:true,
    requestId:randomUUID(),startUrl:site.domain_url,config:{maxPages:5,lighthouse:{mode:'sample',maxPages:1}}};
  await createReservedAudit(audit);
  assert.equal((await call('/billing/trials')).used.length,2);
  await settleAudit({...audit,billingPending:true,status:'failed'});
  assert.deepEqual((await call('/billing/trials')).used,['website_analytics']);
  await createReservedAudit({...audit,_id:new mongoose.Types.ObjectId(),requestId:randomUUID()});
  assert.equal(await Audit.countDocuments(),2);
  for(let i=2;i<10;i++) await call('/websites',{...body,domainUrl:'site'+i+'.test'},201);
  await call('/websites',{...body,domainUrl:'extra.test'},409);
  const {seal}=await import('../seo/google.js');
  await mongoose.model('SearchConsoleConnection').create({_id:user.id,credential:seal(user.id,'fixture',encryptionKey)});
  let syncFailed=true;
  let reads=0;
  t.mock.method(globalThis,'fetch',async target=>{
    if(target.endsWith('/token')) return Response.json({access_token:'test',expires_in:3600});
    if(target.endsWith('/sites')) return Response.json({siteEntry:[{siteUrl:'sc-domain:example.test'}]});
    if(syncFailed) return Response.json({error:'unavailable'},{status:502});
    reads++;
    return Response.json({rows:[{clicks:7}]});
  });
  const trial={domainId,site:'sc-domain:example.test'};
  const state=()=>call('/seo/access?domainId='+domainId);
  await call('/seo/trial',{...trial,site:'sc-domain:another.test'},403);
  await call('/seo/trial',trial,502);
  assert.equal((await state()).eligible,true);
  syncFailed=false;
  await call('/seo/trial',trial);
  const report=await state();
  assert.equal(report.snapshot.rows.summary[0].clicks,7);
  assert.equal(Date.parse(report.snapshot.endDate)-Date.parse(report.snapshot.startDate),27*86400000);
  assert.equal((await call('/seo/access?domainId='+second.domainId)).active,false);
  await call('/seo/trial',trial,409);
  assert.equal(reads,7);
  await call('/auth/register/code',{email:'second@example.test'});
  await call('/auth/register',{...account,email:'second@example.test',code:pin},201);
  assert.deepEqual(await call('/websites'),[]);
  await call('/websites/'+domainId+'/access',undefined,403);
});
