import 'dotenv/config';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import driver from 'puppeteer-core';
import mongoose from 'mongoose';
import Domain from '../models/analytics/AnalyticsDomain.model.js';
import { paymentHistory } from '../modules/billing/services/history.service.js';

import { checkoutEnabled, razorpay } from '../modules/billing/services/razorpay.js';
import { createOrder, verifyCheckout, processWebhook } from '../modules/billing/services/payment.service.js';
import { describeAccess } from '../modules/billing/services/access.service.js';
import { listProducts } from '../modules/billing/services/catalog.service.js';

assert.equal(process.env.RAZORPAY_MODE, 'test');
assert.match(process.env.RAZORPAY_KEY_ID, /^rzp_test_[A-Za-z0-9]+$/);
assert.ok(checkoutEnabled());
assert.equal(process.env.NODE_ENV,'development');
const owner = randomUUID();
const site = { domainId: randomUUID(), host: 'example.test', isActive: true, verificationStatus: 'verified' };
const env = process.env;
await mongoose.connect(env.MONGO_URL || env.MONGODB_URL || env.MONGODB_URI,
  { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 8000 });
const db = mongoose.connection;
assert.equal(db.name,'test');
const orders = db.collection('billing_orders');
const grants = db.collection('billing_grants');
let grant, order, browser, testProof;
mock.method(Domain, 'countDocuments', async q => Number(q.ownerId === owner && q.domainId.$in[0] === site.domainId));
try {
  browser = await driver.launch({ executablePath: process.env.CHROME_PATH ||
  'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--disable-background-networking'] });
  const page = await browser.newPage();
  page.on('requestfailed',req=>{ if(req.url().startsWith('https://api.razorpay.com/')) console.log('provider network',req.failure()?.errorText); });
  await page.setViewport({width:1280,height:850});
  await page.setRequestInterception(true);
  page.on('request', async req => {
    const { hostname, pathname } = new URL(req.url());
    if (!['localhost','127.0.0.1'].includes(hostname)) return req.continue();
    if (pathname === '/billing' || /^\/assets\/[\w.-]+$/.test(pathname)) {
      const file = pathname === '/billing' ? '/index.html' : pathname;
      const contentType = { html:'text/html', css:'text/css', js:'text/javascript', svg:'image/svg+xml' }[file.split('.').pop()];
      return req.respond({ contentType, body: await readFile('../frontend/dist' + file) });
    }
    const headers = { 'access-control-allow-origin':'http://localhost:5173','access-control-allow-credentials':'true','access-control-allow-headers':'content-type','access-control-allow-methods':'GET, POST, OPTIONS' };
    if(req.method()==='OPTIONS') return req.respond({status:204,headers});
    let data;
    try {
      if (pathname.endsWith('/auth/me')) data = {user:{email:'test@example.test'}};
      else if (pathname.endsWith('/analytics/domains/')) data = [site];
      else if (pathname.endsWith('/access')) data = grant ? [describeAccess(grant,new Date())] : [];
      else if (pathname.endsWith('/public/products')) data = await listProducts();
      else if (pathname.endsWith('/billing/payments')) data = await paymentHistory(owner);
      else if (pathname.endsWith('/billing/orders')) {
        const input = JSON.parse(req.postData());
        assert.equal(input.code,'LIGHTHOUSE_SINGLE');
        data = await createOrder(owner,input);
        order = await orders.findOne({ownerId:owner});
        assert.equal(data.amount,900);
        console.log('Razorpay test order created, INR 9');
      } else if (pathname.endsWith('/billing/verify')) {
        testProof = JSON.parse(req.postData());
        data = await verifyCheckout(owner,testProof);
        grant = await grants.findOne({ownerId:owner});
        console.log('Verified checkout', data.state);
      } else return req.abort();
      return req.respond({ headers, contentType:'application/json', body:JSON.stringify({success:true,data}) });
    } catch (e) {
      console.log('Test endpoint failed',pathname,e.name,e.statusCode);
      return req.respond({headers,status:503,contentType:'application/json',body:'{}'});
    }
  });
  await page.goto('http://localhost:5173/billing?offer=LIGHTHOUSE_SINGLE');
  await page.waitForSelector('[role="dialog"]',{timeout:6000});
  await page.evaluate(() => [...document.querySelectorAll('[role="dialog"] button')].find(b => /Pay /.test(b.textContent)).click());
  const pause = ms => new Promise(resolve => setTimeout(resolve,ms));
  await page.waitForFrame(f=>f.url().startsWith('https://api.razorpay.com/'),{timeout:15000});
  const checkout = page.frames().find(f=>f.url().startsWith('https://api.razorpay.com/'));
  assert.ok(checkout,'Checkout missing');
  const click = async (frame, pattern) => {
    const target=await frame.evaluateHandle(re=>[...document.querySelectorAll('button,[role=button],label,span,div,p,a')].reverse()
      .find(el=>el.offsetWidth && el.offsetHeight && new RegExp(re,'i').test(el.innerText?.trim() || '')),pattern);
    if(!target.asElement()) return false;
    console.log('Test step',pattern);
    await target.asElement().click();
    await pause(2200);
    return true;
  };
  const fill = async (selector,value) => {
    for(const input of await checkout.$$(selector)) {
      if(await input.isVisible()) {
        await input.click({clickCount:3}); await input.type(value,{delay:85});return;
      }
    }
  };
  await checkout.waitForSelector('input[name=contact]', {visible:true,timeout:20000});
  await pause(600);
  await fill('input[name=contact]','9000090000');
  await fill('input[type=email]','test@example.com');
  await pause(500);
  await click(checkout,'^Continue$');
  await fill('input[type=email]','test@example.com');
  await pause(1200);
  await click(checkout,'^Net ?banking$');
  await checkout.waitForSelector('input[name=bank]',{timeout:10000});
  await click(checkout,'^IDBI$') || await click(checkout,'^Indian Overseas Bank$') || await checkout.click('input[type=radio]');
  await fill('input[type=email]','test@example.com');
  await click(checkout,'^(Pay|Proceed|Continue)( now| .9(\\.00)?| to pay)?$');
  for(let step=0;step<32 && !testProof;step++) {
    await pause(1000);
    for(const tab of await browser.pages()) {
      for(const f of tab.frames()) {
        if(f.url().startsWith('https://api.razorpay.com/')) {
          if(await click(f,'^Success$').catch(()=>false)) break;
        }
      }
    }
  }
  assert.ok(order,'Missing test order');
  for (let i=0;i<25 && !grant;i++) {
    await pause(1200);
    const payments = await razorpay('orders/' + order.providerId + '/payments');
    const payment = payments.items.find(item=>item.captured && item.status==='captured');
    if (!payment) continue;
    const raw=Buffer.from(JSON.stringify({event:'payment.captured',payload:{payment:{entity:payment}}}));
    const sig=createHmac('sha256',env.RAZORPAY_WEBHOOK_SECRET).update(raw).digest('hex');
    await processWebhook(raw,sig);
    grant = await grants.findOne({ownerId:owner});
    console.log('Reconciled via locally signed webhook');
  }
  order=await orders.findOne({ownerId:owner});
  assert.equal(order.state,'paid','Payment was not captured');
  if(!testProof) await page.reload();
  console.log('Browser callback received',Boolean(testProof));
  await page.waitForSelector('a[download]',{timeout:5000});
  const payment = await razorpay('payments/' + order.paymentId);
  const raw = Buffer.from(JSON.stringify({ event:'payment.captured',payload:{payment:{entity:payment}} }));
  const sig = createHmac('sha256',process.env.RAZORPAY_WEBHOOK_SECRET).update(raw).digest('hex');
  await processWebhook(raw,sig);
  assert.equal(await grants.countDocuments({ownerId:owner}),1);
  assert.equal((await paymentHistory(owner)).payments[0].paymentId,payment.id);
  assert.equal(describeAccess(grant,new Date()).remaining.lighthouseRuns,1);
  console.log('Receipt, entitlement and locally signed webhook replay passed');
} finally {
  await browser?.close();
  try {
    const fixture = { ownerId:owner, domainIds:site.domainId };
    await grants.deleteOne(fixture);
    await orders.deleteOne(fixture);
    assert.equal(await orders.countDocuments(fixture),0);
    assert.equal(await grants.countDocuments(fixture),0);
    console.log('Temporary billing fixtures removed');
  } finally { await mongoose.disconnect(); }
}