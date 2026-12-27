import {test} from 'node:test';
import assert from 'node:assert/strict';
import {byCode, DAY} from './catalog.config.js';
import {listProducts} from './services/catalog.service.js';
import {describeAccess,productStates} from './services/access.service.js';
import {paymentState,periodStart,splitPurchase} from './services/payment.service.js';

test('catalog prices and limits, no dependency on Google credentials',async()=>{
  const offers=await listProducts(null,{ALL_ACCESS_ENABLED:'true'});
  assert.deepEqual(offers.map(p=>p.amountPaise),[4900,4900,0,7900]);
  assert.equal(offers[3].purchasable,true);
  assert.equal(offers[2].purchasable,false);
  assert.equal(offers[2].validityDays,null);
  assert.equal(offers[0].limits.analyticsPageviews,50000);
  assert.equal(offers[1].limits.auditRuns,5);
  assert.equal(offers[1].limits.pagesPerAudit,100);
  assert.equal(offers[1].trial.pagesPerAudit,5);
  assert.equal(offers[1].trial.auditRuns,1);
});
test('SEO stays free before purchase, after expiry and after revocation',()=>{
  const now=new Date();
  assert.equal(productStates([]).seo_reports,'FREE');
  assert.equal(productStates([]).site_audit,'NOT_PURCHASED');
  const grant={...byCode.website_analytics,trial:false,domainIds:['example'],startsAt:new Date(+now-DAY),expiresAt:now};
  assert.deepEqual(productStates([describeAccess(grant,now)]),{website_analytics:'EXPIRED',site_audit:'NOT_PURCHASED',seo_reports:'FREE'});
  assert.equal(productStates([describeAccess({...grant,revokedAt:now},now)]).seo_reports,'FREE');
});
test('early renewal cannot reset exhausted paid allowance and v1 remains intact',()=>{
  const now=new Date(), expiresAt=new Date(+now+DAY);
  const old={...byCode.website_analytics,trial:false,version:1,startsAt:now,expiresAt,limits:{analyticsEvents:10},used:{analyticsEvents:10}};
  assert.deepEqual(periodStart(byCode.website_analytics,[old],now,true),expiresAt);
  assert.deepEqual(periodStart(byCode.site_audit,[old],now),now);
  assert.deepEqual(splitPurchase(old,30),[old]);
});
test('provider order, currency, amount and capture must agree',()=>{
  const order={providerId:'order_1',product:byCode.all_access};
  const payment={id:'pay_1',order_id:order.providerId,amount:7900,amount_refunded:0,currency:'INR',status:'captured',captured:true};
  for(const bad of [{order_id:'order_2'},{id:'pay_2'},{amount:4900},{currency:'USD'}])
    assert.throws(()=>paymentState(order,{...payment,...bad},payment.id));
  assert.equal(paymentState(order,{...payment,captured:false},payment.id),'pending');
});
