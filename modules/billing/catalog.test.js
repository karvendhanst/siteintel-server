import test from 'node:test';
import assert from 'node:assert/strict';
import { listProducts } from './services/catalog.service.js';
import { byCode } from './catalog.config.js';
import { periodStart } from './services/payment.service.js';

test('only the four site products are listed and unfinished products stay locked',async()=>{
  const rows=await listProducts(undefined,{});
  assert.deepEqual(rows.map(p=>[p.code,p.amountPaise,p.available]),[
    ['website_analytics',4900,true],['site_audit',4900,true],['seo_reports',4900,true],['all_access',9900,false]]);
  assert.ok(rows.every(p=>p.limits.websites===1 && (p.available || !p.checkoutEnabled)));
  assert.equal(byCode.website_analytics.trial.analyticsEvents,2500);
  assert.equal(byCode.website_analytics.limits.analyticsEvents,25000);
  assert.equal(byCode.site_audit.validityDays,null);
  assert.equal(byCode.all_access.trial,null);
  assert.equal(rows[2].checkoutEnabled,false);
});
test('renewal preserves periods and allows early activation only on exhaustion',()=>{
  const now=new Date(100), end=new Date(200);
  const p=byCode.website_analytics;
  const row={...p,trial:false,startsAt:new Date(0),expiresAt:end,used:{analyticsEvents:10}};
  assert.deepEqual(periodStart(p,[row],now,true),end);
  assert.deepEqual(periodStart(p,[{...row,trial:true}],now),now);
  row.used.analyticsEvents=p.limits.analyticsEvents;
  assert.deepEqual(periodStart(p,[row],now),end);
  assert.deepEqual(periodStart(p,[row],now,true),now);
  assert.deepEqual(periodStart(byCode.site_audit,[row],now),now);
  assert.deepEqual(periodStart(byCode.all_access,[row,{...row,features:{seo:true},expiresAt:new Date(300)}],now),new Date(300));
});

test('combined checkout requires configured SEO and explicit live enablement',async()=>{
  const env={NODE_ENV:'test',RAZORPAY_MODE:'test',RAZORPAY_KEY_ID:'rzp_test_fixture',
    RAZORPAY_KEY_SECRET:'fixture-api',RAZORPAY_WEBHOOK_SECRET:'fixture-hook',RAZORPAY_CHECKOUT_ENABLED:'true',
    GOOGLE_GSC_CLIENT_ID:'fixture',GOOGLE_GSC_CLIENT_SECRET:'fixture',GOOGLE_GSC_REDIRECT_URI:'https://app.example/callback',
    SEO_FRONTEND_ORIGIN:'https://app.example',SEO_TOKEN_ENCRYPTION_KEY:Buffer.alloc(32).toString('base64')};
  const bundle=async config=>(await listProducts('all_access',config))[0];
  const offer=await bundle(env);
  assert.equal(offer.checkoutEnabled,true);
  assert.equal(offer.amountPaise,9900);
  assert.equal(offer.validityDays,30);
  assert.ok(offer.features.analytics && offer.features.siteAudit && offer.features.seo);
  assert.equal((await listProducts('seo_reports',env))[0].checkoutEnabled,false);
  const live={...env,NODE_ENV:'production',RAZORPAY_MODE:'live',RAZORPAY_KEY_ID:'rzp_live_fixture'};
  assert.equal((await bundle(live)).checkoutEnabled,false);
  const enabled={...live,ALL_ACCESS_ENABLED:'true'};
  assert.equal((await bundle(enabled)).checkoutEnabled,true);
  for(const overrides of [{SEO_ENABLED:'false'},{SEO_TOKEN_ENCRYPTION_KEY:''},{RAZORPAY_CHECKOUT_ENABLED:'false'},{ALL_ACCESS_ENABLED:'false'}]){
    assert.equal((await bundle({...enabled,...overrides})).checkoutEnabled,false);
  }
});
