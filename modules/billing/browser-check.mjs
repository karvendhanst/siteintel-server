import { products } from './catalog.config.js';
import browserDriver from 'puppeteer-core';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const browser = await browserDriver.launch({
  executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true, args: ['--disable-background-networking'],
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setRequestInterception(true);
  const site = { domainId: 'test', host: 'example.test', isActive: true, verificationStatus: 'verified' };
  const product = products[0];
  const routes = {
    '/billing/trials':{emailVerified:true,used:[],websiteLimit:10},
    '/auth/me': { user: { email: 'test@example.test' } },
    '/analytics/domains/': [site],
    '/analytics/domains/test/access': [{ ...product, trial:false, startsAt:new Date(), expiresAt:new Date(Date.now()+86400000), active: true, auditSlots: 1, remaining: { auditRuns: 3, lighthouseRuns: 2, analyticsPageviews: 9000, analyticsEvents: 8000 } }],
    '/public/products': products.map(p=>({...p,checkoutEnabled:p.available})),
    '/billing/payments': { payments: [{ product, paymentId: 'pay_test', state: 'paid', paidAt: new Date() }] },
    '/billing/checkout-preview': { startsAt:new Date(), expiresAt:new Date(Date.now()+30*86400000), amountPaise:4900 },
    '/billing/orders': { amount: 4900, currency: 'INR' },
    '/billing/verify': { state: 'paid' },
  };
  let authRequests = 0, catalogs = 0;
  page.on('request', async req => {
    const path = new URL(req.url()).pathname;
    const document = ['/register','/websites','/overview','/billing', '/pricing', '/demo', '/analytics', '/audit'].includes(path);
    if (document || /^\/assets\/[\w.-]+$/.test(path)) {
      const file = document ? '/index.html' : path;
      const contentType = { html:'text/html', css:'text/css', js:'text/javascript', svg:'image/svg+xml' }[file.split('.').pop()];
      return req.respond({ contentType, body: await readFile('../frontend/dist' + file) });
    }
    if (path.endsWith('/public/products')) catalogs++;
    if (path.endsWith('/auth/me')) authRequests++;
    if (path.endsWith('/site-audit/audits')) return req.respond({ contentType: 'application/json', body: '[]' });
    const key = Object.keys(routes).find(k => path.endsWith(k));
    if (key) return req.respond({ contentType: 'application/json', headers: {
      'access-control-allow-origin':'http://localhost:5173', 'access-control-allow-credentials':'true',
      'access-control-allow-headers':'content-type',
    }, body: JSON.stringify({ success: true, enforceAnalytics: true, enforceLighthouse: true, enforceAudits: true, data: routes[key] }) });
    return req.abort();
  });
  await page.evaluateOnNewDocument(() => {
    window.Razorpay = class {
      constructor(config) { this.open = () => config.handler({ razorpay_payment_id: 'pay_test' }); }
    };
  });
  await page.goto('http://localhost:5173/billing');
  const wait = text => page.waitForFunction(s => document.body.innerText.includes(s), { timeout: 5000 }, text);
  await wait('events used');
  await page.waitForSelector('a[download]');
  const click = text => page.evaluate(s=>[...document.querySelectorAll('button')].find(b=>b.innerText.toLowerCase().includes(s)).click(),text);
  for (const width of [360,768,1440]) {
    await page.setViewport({width,height:800});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  await click('renew analytics');
  await wait('Test checkout only');
  await wait('Estimated access');
  await click('pay ');
  await wait('Payment confirmed');
  await page.goto('http://localhost:5173/pricing');
  await wait('All Access');
  await wait('Coming Soon');
  assert.doesNotMatch(await page.evaluate(()=>document.body.innerText),/Starter Pass|Agency Pass/);
  routes['/auth/me']={user:null};
  routes['/auth/register/code']={sent:true,retryAfter:60};
  routes['/auth/register']={user:{name:'New user',email:'new@example.test'}};
  routes['/analytics/domains/']=[];
  await page.goto('http://localhost:5173/register');
  await wait('Create your account');
  await page.type('input[autocomplete=name]','New user');
  await page.type('input[type=email]','new@example.test');
  await page.type('input[type=password]','fixture-only');
  await page.click('button[type=submit]');
  await wait('Verify your email');
  await wait('Resend in');
  assert.ok(await page.$eval('button[type=submit]',button=>button.disabled));
  await page.type('input[autocomplete=one-time-code]','123456');
  await page.click('button[type=submit]');
  await wait('Connect your first website');
  await click('register domain');
  await wait('Add Domain');
  routes['/auth/me']=routes['/auth/register'];
  routes['/billing/payments']={payments:[]};
  await page.goto('http://localhost:5173/billing');
  await wait('Register or verify a website for free');
  routes['/analytics/domains/']=[site];
  routes['/analytics/domains/test/access']=[];
  routes['/billing/trials'].emailVerified=false;
  await page.reload();
  await wait('Verify your email to start free trials');
  assert.ok(await page.evaluate(()=>[...document.querySelectorAll('button')].some(b=>/72-hour/i.test(b.innerText) && b.disabled)));
  console.log('New-user signup, empty website state and email gate passed.');
  assert.deepEqual(errors,[]);
  console.log('Responsive billing, receipts, mock checkout and catalog passed.');
} finally { await browser.close(); }
