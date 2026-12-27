import {createReservedAudit,recoverAuditUsage,settleAudit} from '../../site-audit/services/auditBilling.js';
import {Audit} from '../../site-audit/models/siteAudit.models.js';
import {requireDownload} from './services/access.service.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import mongoose from 'mongoose';
import {acceptView,deliverView} from './services/outbox.js';
import {killPublisher} from '../../config/analyticsQueue.js';
import {backfill} from './migrate-v2.js';
import {paymentHistory} from './services/history.service.js';
import {DAY} from './catalog.config.js';
import {dismissCheckout,processWebhook,createOrder,previewOrder} from './services/payment.service.js';
import {analyticsPolicy,recordAnalytics} from './services/analyticsBilling.js';
import {getAccess,reserveUsage,settleUsage} from './services/access.service.js';
import {trialStatus} from './services/trials.js';
import {invoiceFor} from './services/invoice.js';

test('Billing v2 on disposable localhost replica set', {skip:process.env.SI_LOCAL_TEST !== '1'}, async t=>{
  Object.assign(process.env,{NODE_ENV:'test',RAZORPAY_MODE:'test',RAZORPAY_KEY_ID:'rzp_test_local',
    RAZORPAY_KEY_SECRET:'local-test-api',RAZORPAY_WEBHOOK_SECRET:'local-test-webhook',
    RAZORPAY_CHECKOUT_ENABLED:'true',ALL_ACCESS_ENABLED:'true'});
  const uri='mongodb://127.0.0.1:27381/';
  mongoose.set('transactionAsyncLocalStorage',true);
  await mongoose.connect(uri+'billing_test_'+randomUUID().replaceAll('-','')+'?replicaSet=siLocal',{serverSelectionTimeoutMS:7000});
  t.after(()=>mongoose.disconnect());
  const db=name=>mongoose.connection.collection(name);
  const owner=new mongoose.Types.ObjectId(),ownerId=String(owner),domainId=randomUUID();
  await db('users').insertOne({_id:owner,emailVerifiedAt:new Date(),email:'test@example.com'});
  await db('analytics_domains').insertOne({ownerId,domainId,host:'www.site.example',verificationStatus:'verified',isActive:true});
  const grants=db('billing_grants');
  const view=(meter='analyticsPageviews',inserted=true)=>recordAnalytics(domainId,meter,new Date(),async()=>({inserted}));
  const audit=(operationId,trial=false,pages=trial?5:100)=>reserveUsage({ownerId,domainId,meter:'auditRuns',operationId,pages,trial});
  await t.test('ownership, first event, no charge for custom events or duplicate writes',async()=>{
    await assert.rejects(getAccess(String(new mongoose.Types.ObjectId()),domainId));
    await assert.rejects(analyticsPolicy(domainId,ownerId));
    await view('analyticsEvents');
    await view();await view('analyticsPageviews',false);
    const [trial]=await getAccess(ownerId,domainId);
    assert.equal(trial.expiresAt-trial.startsAt,3*DAY);
    assert.equal(trial.remaining.analyticsPageviews,4999);
    assert.equal(trial.status,'TRIAL_ACTIVE');
    await grants.updateOne({trial:true},{$set:{'used.analyticsPageviews':5000}});
    await assert.rejects(view());
    await assert.rejects(view('analyticsEvents'));
    await grants.updateOne({trial:true},{$set:{expiresAt:new Date(0),'used.analyticsPageviews':1}});
    await assert.rejects(view());
    assert.equal((await analyticsPolicy(domainId,ownerId,null,'history')).days,90);
  });
  await t.test('independent limited audit, failure release, trial locks',async()=>{
    await assert.rejects(audit('oversize',true,6));
    await audit('trial',true);await settleUsage(ownerId,'trial','released');
    await audit('retry',true);await settleUsage(ownerId,'retry','consumed');
    await assert.rejects(audit('again',true));
    assert.equal((await trialStatus(ownerId,domainId)).used.length,2);
    const other=String(new mongoose.Types.ObjectId()),site=randomUUID();
    await db('analytics_domains').insertOne({ownerId:other,domainId:site,host:'site.example',verificationStatus:'verified',isActive:true});
    assert.equal((await trialStatus(other,site)).used.length,2);
  });
  let payment,sequence=0;
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if(init.method==='POST') return Response.json({...JSON.parse(init.body),id:'order_'+(++sequence),status:'created'});
    assert.ok(url.endsWith('/'+payment.id));
    return Response.json(payment);
  });
  const send=async event=>{
    const raw=Buffer.from(JSON.stringify({event,payload:{payment:{entity:payment},refund:{entity:{payment_id:payment.id}}}}));
    const sig=createHmac('sha256',process.env.RAZORPAY_WEBHOOK_SECRET).update(raw).digest('hex');
    return processWebhook(raw,sig);
  };
  const buy=async(code,price)=>{
    const input={code,version:2,domainIds:[domainId]};
    const preview=await previewOrder(ownerId,input);
    assert.equal(preview.amountPaise,price);
    const order=await createOrder(ownerId,{...input,requestId:randomUUID(),expectedAmountPaise:price});
    payment={id:'pay_'+sequence,order_id:order.order_id,status:'captured',captured:true,currency:'INR',amount:price,amount_refunded:0};
    await Promise.all([send('payment.captured'),send('payment.captured')]);
    return preview;
  };
  await t.test('full-price purchases, duplicate webhooks, early renewal and pack dates',async()=>{
    await buy('website_analytics',4900);
    await view();
    await buy('site_audit',4900);
    const preview=await buy('all_access',7900);
    assert.ok(preview.startsAt>preview.auditStartsAt);
    const rows=(await getAccess(ownerId,domainId)).filter(g=>!g.trial);
    assert.equal(rows.length,4);
    assert.equal(rows.find(g=>g.code==='website_analytics').remaining.analyticsPageviews,49999);
    assert.equal(rows.filter(g=>g.features.siteAudit).reduce((a,g)=>a+g.remaining.auditRuns,0),10);
    assert.equal(rows.filter(g=>g.status==='SCHEDULED').length,1);
    assert.ok((await invoiceFor(ownerId,payment.id)).length>500);
  });
  await t.test('atomic reservation, earliest pack first and idempotent settlement',async()=>{
    await assert.rejects(audit('large',false,101));
    const attempts=await Promise.allSettled(['a','b'].map(id=>audit(id)));
    assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);
    const winner=attempts[0].status==='fulfilled'?'a':'b';
    assert.equal((await audit(winner)).duplicate,true);
    assert.equal((await grants.findOne({code:'site_audit',purchaseId:{$exists:true}})).used.auditRuns,1);
    assert.equal(await settleUsage(ownerId,winner,'released'),true);
    assert.equal(await settleUsage(ownerId,winner,'released'),false);
  });
  await t.test('worker recovery releases a stale job and retained reports survive pack expiry',async()=>{
    const make=()=>({_id:new mongoose.Types.ObjectId(),ownerId:owner,projectId:domainId,startUrl:'https://site.example',
      status:'queued',config:{maxPages:100,lighthouse:{mode:'sample',maxPages:100,strategies:['mobile']}}});
    const stale=make();
    await createReservedAudit(stale);
    assert.equal(stale.config.lighthouse.maxPages,Number(5));
    await Audit.collection.updateOne({_id:stale._id},{$set:{updatedAt:new Date(0)}});
    await recoverAuditUsage();
    assert.equal((await Audit.findById(stale._id)).status,'failed');
    const pack={code:'site_audit',purchaseId:{$exists:true}};
    assert.equal((await grants.findOne(pack)).used.auditRuns,0);
    const done=make();
    await createReservedAudit(done);
    const report=await Audit.findByIdAndUpdate(done._id,{$set:{status:'completed',pagesCrawled:100}},{returnDocument:'after'}).lean();
    await settleAudit(report);
    assert.equal((await grants.findOne(pack)).used.auditRuns,1);
    await grants.updateOne(pack,{$set:{expiresAt:new Date(0)}});
    await requireDownload(await Audit.findById(done._id).lean());
  });
  await t.test('partial review, full refund and delayed capture replay',async()=>{
    payment.amount_refunded=100;await send('refund.processed');
    assert.equal(await grants.countDocuments({revokedAt:{$exists:true}}),0);
    payment.amount_refunded=7900;await send('refund.processed');
    payment.amount_refunded=0;await send('payment.captured');
    assert.equal(await grants.countDocuments({revokedAt:{$exists:true}}),2);
    assert.equal(await db('billing_orders').countDocuments({ownerId}),3);
  });
  await t.test('outbox replay while publisher unavailable, duplicate delivery and quota race',async()=>{
    await killPublisher();
    const data={domainId,pageViewId:randomUUID()};
    const log=t.mock.method(console,'error',()=>{});
    try { await Promise.all([acceptView(ownerId,data),acceptView(ownerId,data)]); }
    finally { log.mock.restore(); }
    let deliveries=0;
    const deliver=()=>deliverView(domainId+':'+data.pageViewId,async(_,commit)=>commit(async()=>{
      deliveries++;return {inserted:true};
    }));
    await deliver();await deliver();
    assert.equal(deliveries,1);
    const paid={code:'website_analytics',purchaseId:{$exists:true}};
    assert.equal((await grants.findOne(paid)).used.analyticsPageviews,2);
    await grants.updateOne(paid,{$set:{'used.analyticsPageviews':49999}});
    const concurrent=await Promise.allSettled([view(),view(),view()]);
    assert.equal(concurrent.filter(r=>r.status==='fulfilled').length,1);
    assert.equal((await grants.findOne(paid)).used.analyticsPageviews,50000);
  });
  await t.test('migration dry run, repeated apply and preservation of legacy payments',async()=>{
    const claim={_id:'legacy',ownerId,domainId:randomUUID(),state:'active',code:'site_audit'};
    await db('analytics_domains').insertOne({ownerId,domainId:claim.domainId,host:'legacy.example',domain_url:'https://legacy.example'});
    await db('billing_trials').insertOne(claim);
    const before=await db('billing_orders').find().toArray();
    assert.equal((await backfill(mongoose.connection.db)).missing,1);
    assert.equal((await backfill(mongoose.connection.db,true)).inserted,1);
    assert.equal((await backfill(mongoose.connection.db,true)).inserted,0);
    assert.deepEqual(await db('billing_orders').find().toArray(),before);
  });
  await t.test('forged, cancelled and failed payments cannot create access',async()=>{
    const count=await grants.countDocuments();
    const input={code:'site_audit',version:2,domainIds:[domainId],requestId:randomUUID()};
    await assert.rejects(createOrder(ownerId,{...input,expectedAmountPaise:1}));
    await assert.rejects(createOrder(ownerId,{...input,version:1}));
    await assert.rejects(createOrder(ownerId,{...input,code:'seo_reports'}));
    const order=await createOrder(ownerId,input);
    await dismissCheckout(ownerId,{orderId:order.order_id});
    assert.equal((await paymentHistory(ownerId)).payments[0].state,'cancelled');
    await assert.rejects(processWebhook(Buffer.from('{}'),'0'.repeat(64)));
    payment={...payment,order_id:order.order_id,id:'pay_failed',amount:4900,status:'failed',captured:false};
    await send('payment.failed');
    assert.equal((await paymentHistory(ownerId)).payments[0].state,'failed');
    assert.equal(await grants.countDocuments(),count);
  });
});
