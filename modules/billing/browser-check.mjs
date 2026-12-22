import { launchProducts } from './launch.config.js';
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
  const product = { checkoutEnabled: true, name: 'Starter Pass', version: 1, code: 'STARTER_PASS',
    type: 'pass', amountPaise: 4900, currency: 'INR', validityDays: 30, scope: 'domain',
    limits: { auditRuns: 5, pagesPerAudit: 20, concurrentAudits: 1, lighthouseRuns: 5, analyticsPageviews: 10000, analyticsEvents: 10000, retentionDays: 30 }, features: { siteAudit: true, analytics: true, lighthouse: true } };
  const routes = {
    '/auth/me': { user: { email: 'test@example.test' } },
    '/analytics/domains/': [site],
    '/analytics/domains/test/access': [{ ...product, active: true, auditSlots: 1, remaining: { auditRuns: 3, lighthouseRuns: 2, analyticsPageviews: 9000, analyticsEvents: 8000 } }],
    '/public/products': launchProducts.filter(p => p.status === 'published').map(p => ({ ...p, preview: false, checkoutEnabled: p.type !== 'trial' })),
    '/billing/payments': { payments: [{ product, paymentId: 'pay_test', state: 'paid', paidAt: new Date() }] },
    '/billing/orders': { amount: 4900, currency: 'INR' },
    '/billing/verify': { state: 'paid' },
  };
  let authRequests = 0, catalogs = 0;
  page.on('request', async req => {
    const path = new URL(req.url()).pathname;
    const document = ['/billing', '/pricing', '/demo', '/analytics', '/audit'].includes(path);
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
  await wait('Remaining usage');
  assert.equal(await page.evaluate(() => document.querySelectorAll('[role=meter]').length),4);
  await page.click('summary');
  await wait('Pages per audit');
  await page.click('summary');
  await page.waitForSelector('a[download]');
  for (const width of [360, 768, 1440]) {
    await page.setViewport({ width, height: 820 });
    await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth, { timeout: 2500 });
    console.log('Billing fits', width);
  }
  assert.equal(catalogs, 0);
  const click = text => page.evaluate(label => [...document.querySelectorAll('button')].find(b => b.textContent === label).click(), text);
  await page.setViewport({ width: 360, height: 820 });
  await click('Buy additional usage');
  await wait('Extended site audit');
  assert.doesNotMatch(await page.$eval('[role="dialog"]', el => el.textContent), /Business Pass/);
  await click('Review purchase');
  await wait('Pay ');
  const review = await page.$eval('[role="dialog"]', el => ({ text: el.textContent, boxes: el.querySelectorAll('input[type=checkbox]').length, fits: el.scrollWidth <= el.clientWidth }));
  assert.equal(review.boxes, 0);
  assert.ok(review.fits);
  assert.match(review.text, /example.test/);
  assert.doesNotMatch(review.text, /No automatic renewal/);
  await click('Back');
  await click('Close');
  await page.waitForSelector('[role="dialog"]', { hidden: true });
  await click('Upgrade or renew');
  await wait('Business Pass');
  assert.doesNotMatch(await page.$eval('[role="dialog"]', el => el.textContent), /Extended site audit/);
  await click('Renew pass');
  await wait('Pay ');
  await page.waitForSelector('[role="dialog"]');
  await page.evaluate(() => [...document.querySelectorAll('[role="dialog"] button')].find(b => /Pay /.test(b.textContent)).click());
  await wait('Payment confirmed');
  await page.setViewport({ width: 360, height: 820 });
  routes['/analytics/domains/test/access'][0].features = {siteAudit:true};
  for (const [path, label] of [['audit', '2 Lighthouse reports left'], ['analytics', 'Analytics access is inactive'],
    ['pricing', 'Starter Pass'], ['demo', 'Sample data']]) {
    const before = authRequests;
    await page.goto('http://localhost:5173/' + path);
    await wait(label);
    if (['pricing', 'demo'].includes(path)) assert.equal(authRequests, before);
    await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth, { timeout: 2500 });
    console.log('Mobile route passed', path);
  }
  await page.goto('http://localhost:5173/pricing');
  await wait('Extended site audit');
  for (const width of [360, 768, 1440]) {
    await page.setViewport({ width, height: 820 });
    await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth, { timeout: 2500 });
    assert.equal(await page.evaluate(() => document.querySelectorAll('article').length), 4);
  }
  await page.click('a[href="/billing?offer=BUSINESS_PASS"]');
  await page.waitForSelector('[role="dialog"]', { timeout: 4000 });
  assert.match(await page.$eval('[role="dialog"]', node => node.textContent), /Business Pass/);
  assert.ok(await page.$('[role="dialog"] input[type=checkbox]'));
  console.log('Pricing comparison and offer selection passed');
  const before = catalogs;
  routes['/analytics/domains/'] = [];
  await page.goto('http://localhost:5173/billing');
  await wait('Register domain');
  await page.waitForSelector('a[download]', { timeout: 3000 });
  assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /Upgrade or renew|Buy additional usage/i);
  routes['/billing/payments'].payments = [];
  await page.reload();
  await wait('Register domain');
  assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /Payment history/i);
  assert.equal(catalogs, before);
  console.log('Empty state, receipts without a website and on-demand catalog passed');
  assert.deepEqual(errors, []);
  console.log('Mock renewal passed');
} finally { await browser.close(); }
