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
    '/analytics/domains': [site],
    '/analytics/domains/test/access': [{ ...product, trial:false, startsAt:new Date(), expiresAt:new Date(Date.now()+86400000), active: true, auditSlots: 1, remaining: { auditRuns: 3, lighthouseRuns: 2, analyticsPageviews: 9000, analyticsEvents: 8000 } }],
    '/public/products': products.map(p=>({...p,checkoutEnabled:p.available && p.purchasable})),
    '/billing/payments': { payments: [{ product, paymentId: 'pay_test', state: 'paid', paidAt: new Date() }] },
    '/billing/checkout-preview': { mode:'test', startsAt:new Date(), expiresAt:new Date(Date.now()+30*86400000), amountPaise:4900 },
    '/billing/orders': { mode:'test', key:'rzp_test_fixture', order_id:'order_fixture', amount: 4900, currency: 'INR' },
    '/billing/verify': { state: 'paid' },
  };
  const appOrigin = 'https://siteintelapp.vercel.app';
  let authenticated = false;
  let checkedDomains = false;
  page.on('request', async req => {
    const path = new URL(req.url()).pathname;
    const document = ['/login','/seo-reports','/register','/websites','/home','/overview','/billing', '/pricing', '/demo', '/analytics', '/audit'].includes(path);
    if (document || /^\/assets\/[\w.-]+$/.test(path)) {
      const file = document ? '/index.html' : path;
      const contentType = { html:'text/html', css:'text/css', js:'text/javascript', svg:'image/svg+xml' }[file.split('.').pop()];
      return req.respond({ contentType, body: await readFile((process.env.BILLING_TEST_DIST || '../frontend/dist') + file) });
    }
    if (path.startsWith('/v1/') || path.startsWith('/api/site-audit')) {
      if (new URL(req.url()).origin !== appOrigin) errors.push('Cross-site request to ' + path);
      if (authenticated && path === '/v1/analytics/domains') {
        const cookies = await page.cookies(req.url());
        checkedDomains = cookies.some(c=>c.name === 'wa_session_token' && c.httpOnly && c.secure && c.sameSite === 'Lax');
      }
    }
    if (path.endsWith('/site-audit/audits')) return req.respond({ contentType: 'application/json', body: '[]' });
    const key = Object.keys(routes).find(k => path.endsWith(k));
    const signedIn = key === '/auth/register' || key === '/auth/login';
    if (signedIn) authenticated = true;
    if (key) return req.respond({ contentType: 'application/json', headers: {
      ...(signedIn && {'set-cookie':'wa_session_token=fixture; Path=/; HttpOnly; Secure; SameSite=Lax'}),
      'access-control-allow-origin':'https://siteintelapp.vercel.app', 'access-control-allow-credentials':'true',
      'access-control-allow-headers':'content-type',
    }, body: JSON.stringify(key.startsWith('/seo/') ? routes[key] : { success: true, enforceAnalytics: true, enforceLighthouse: true, enforceAudits: true, data: routes[key] }) });
    return req.abort();
  });
  await page.evaluateOnNewDocument(() => {
    window.Razorpay = class {
      constructor(config) { this.open = () => config.handler({ razorpay_payment_id: 'pay_test' }); }
    };
  });
  await page.goto('https://siteintelapp.vercel.app/billing');
  page.on('pageerror',e=>console.error(e.message));
  const wait = text => page.waitForFunction(s => document.body.innerText.includes(s), { timeout: 5000 }, text);
  const checkHeader = async title => {
    const header = await page.evaluate(() => ({
      count: document.querySelectorAll('main h1').length,
      title: document.querySelector('main > header h1')?.textContent,
      description: document.querySelector('main > header p')?.textContent
    }));
    assert.equal(header.count, 1);
    assert.equal(header.title, title);
    assert.ok(header.description?.trim().length > 20);
  };
  await wait('events used');
  await checkHeader('Billing & Usage');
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
  routes['/billing/checkout-preview'].mode = 'live';
  Object.assign(routes['/billing/orders'], {mode:'live',key:'rzp_live_fixture'});
  await page.reload();
  await wait('events used');
  await click('renew analytics');
  await wait('Estimated access');
  assert.equal(await page.evaluate(()=>document.body.innerText.includes('Test checkout')),false);
  await click('pay ');
  await wait('Payment confirmed');
  await page.goto('https://siteintelapp.vercel.app/pricing');
  await wait('All Access checkout unavailable');
  assert.doesNotMatch(await page.evaluate(()=>document.body.innerText),/undefined pages/);
  const bundle=routes['/public/products'].find(p=>p.code==='all_access');
  Object.assign(bundle,{available:true,purchasable:true,checkoutEnabled:true});
  routes['/billing/checkout-preview'].amountPaise=bundle.amountPaise;
  routes['/billing/orders'].amount=bundle.amountPaise;
  await page.reload();
  await wait('Choose All Access');
  await page.click('a[href="/billing?offer=all_access"]');
  await wait('Buy All Access');
  await click('buy all access');
  await wait('Estimated access');
  await wait('Website Analytics, Site Audit and SEO Reports start together');
  const orderRequest=page.waitForRequest(req=>req.url().endsWith('/billing/orders'),{timeout:5000});
  await click('pay ');
  const selection=JSON.parse((await orderRequest).postData());
  assert.equal(selection.code,'all_access');
  assert.deepEqual(selection.domainIds,['test']);
  assert.equal(selection.immediate,false);
  await wait('Payment confirmed');
  console.log('Combined plan availability, order and simulated checkout passed.');
  assert.doesNotMatch(await page.evaluate(()=>document.body.innerText),/Starter Pass|Agency Pass/);
  routes['/auth/me']={user:null};
  routes['/auth/register/code']={sent:true,retryAfter:60};
  routes['/auth/register']={user:{name:'New user',email:'new@example.test'}};
  routes['/analytics/domains']=[];
  routes['/auth/login']=routes['/auth/register'];
  await page.goto(appOrigin+'/login');
  await wait('Sign in to SiteIntel');
  await page.type('input[type=email]','new@example.test');
  await page.type('input[type=password]','fixture-only');
  await page.click('button[type=submit]');
  await wait('Connect your first website');
  assert.ok(checkedDomains, 'Login must establish a session before loading domains');
  await page.deleteCookie({name:'wa_session_token',url:appOrigin});
  authenticated = checkedDomains = false;
  await page.goto(appOrigin+'/register');
  await wait('Create your account');
  const checkAuthSize = async () => {
    await page.evaluate(()=>document.fonts.ready);
    for(const [width,height] of [[1280,582],[1024,510],[375,667],[320,568]]) {
      await page.setViewport({width,height});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
        document.documentElement.scrollHeight<=innerHeight), 'Auth overflow at '+width+'x'+height);
    }
    await page.setViewport({width:1120,height:700});
  };
  await checkAuthSize();
  const captureAuth = async name => {
    await page.evaluate(()=>document.fonts.ready);
    await page.screenshot({path:'../'+name+'.png'});
  };
  if(process.env.AUTH_PREVIEW) {
    await page.setViewport({width:1120,height:700});
    await captureAuth('signup-dark');
    await page.click('button[aria-label="Switch to light mode"]');
    await captureAuth('signup-light');
    await page.click('.auth-tools a');
    await wait('Sign in to SiteIntel');
    await checkAuthSize();
    await page.setViewport({width:375,height:760});
    await captureAuth('login-mobile');
    await page.click('.auth-tools a');
    await wait('Create your account');
  }
  await page.type('input[autocomplete=name]','New user');
  await page.type('input[type=email]','new@example.test');
  await page.type('input[type=password]','fixture-only');
  await page.click('button[type=submit]');
  await wait('Verify your email');
  await wait('Resend in');
  await checkAuthSize();
  await page.setViewport({width:375,height:760});
  if(process.env.AUTH_PREVIEW) {
    await captureAuth('otp-mobile');
    await page.setViewport({width:1440,height:800});
  }
  assert.ok(await page.$eval('button[type=submit]',button=>button.disabled));
  const fields = '[role=group][aria-label="Six-digit verification code"] input';
  assert.equal((await page.$$(fields)).length,6);
  await page.type('input[autocomplete=one-time-code]','123456');
  assert.equal(await page.$$eval(fields,els=>els.map(e=>e.value).join('')),'123456');
  await page.keyboard.press('Backspace');
  assert.ok(await page.$eval('button[type=submit]',button=>button.disabled));
  await page.$eval(fields,el=>{
    const data=new DataTransfer();
    data.setData('text/plain','123 456');
    el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
  });
  await page.waitForSelector('button[type=submit]:enabled');
  await page.click('button[type=submit]');
  await wait('Connect your first website');
  assert.ok(checkedDomains, 'Expected a secure session for the domains request');
  await checkHeader('Home');
  assert.ok(await page.$('main svg image[href*="siteintel-mark"]'));
  if (process.env.SETUP_PREVIEW) {
    for (const mode of ['dark','light']) {
      await page.waitForSelector('main svg image');
      await new Promise(resolve=>setTimeout(resolve,400));
      await page.screenshot({path:'../setup-'+mode+'.png',clip:{x:565,y:140,width:540,height:365}});
      if(mode==='dark') await page.click('button[aria-label="Switch to light mode"]');
    }
  }
  await page.click('main a[href="/websites"]');
  await wait('Add Domain');
  await checkHeader('Domain Registration');
  await click('add domain');
  await wait('Register domain');
  for (const width of [320,375,768]){
    await page.setViewport({width,height:740});
    assert.ok(await page.$eval('[role="dialog"]',dialog=>dialog.scrollWidth<=dialog.clientWidth+1),'Domain form overflow at '+width);
  }
  await page.keyboard.press('Escape');
  routes['/auth/me']=routes['/auth/register'];
  routes['/billing/payments']={payments:[]};
  await page.goto('https://siteintelapp.vercel.app/billing');
  await wait('Manage access by website');
  // Exercise each setup illustration.
  for (const [path,label] of [['analytics','See how visitors find you'],['audit','Check your website health'],['seo-reports','Explore search performance']]) {
    await page.goto('https://siteintelapp.vercel.app/'+path);
    await wait(label);
    await checkHeader({analytics:'Analytics',audit:'Site Audit','seo-reports':'SEO Reports'}[path]);
  }
  await page.goto('https://siteintelapp.vercel.app/billing');
  routes['/analytics/domains']=[site];
  routes['/analytics/domains/test/access']=[];
  routes['/billing/trials'].emailVerified=false;
  await page.reload();
  await wait('Verify your email to start free trials');
  assert.ok(await page.evaluate(()=>[...document.querySelectorAll('button')].some(b=>/72-hour/i.test(b.innerText) && b.disabled)));
  routes['/seo/connection']={connected:false};
  await page.goto('https://siteintelapp.vercel.app/seo-reports');
  await wait('Connect Google Search Console');
  await checkHeader('SEO Reports');
  routes['/seo/connection']={connected:true};
  routes['/seo/access']={active:false,eligible:true,emailVerified:true,trial:{hours:24,historyDays:28}};
  routes['/seo/reports']=['sc-domain:example.test'];
  await page.reload();
  await wait('Start free SEO trial');
  routes['/seo/access']={active:true,expiresAt:new Date(Date.now()+86400000),snapshot:{site:'sc-domain:example.test',startDate:'2026-01-01',endDate:'2026-01-28',rows:{query:[{keys:['fixture query'],clicks:10}]}}};
  routes['/seo/trial']={success:true};
  await click('start free seo trial');
  await wait('fixture query');
  routes['/analytics/domains/test/access']=[{...product,active:true,expiresAt:new Date(Date.now()+86400000)}];
  routes['/analytics/web/summary']={metrics:[{key:'visitors',value:321},{key:'views',value:865}]};
  routes['/seo/access'].snapshot.rows.summary=[{clicks:75,impressions:500,ctr:0.15}];
  await page.goto(appOrigin+'/overview');
  await wait('321');
  await wait('15.00%');
  await checkHeader('Home');
  assert.equal(new URL(page.url()).pathname,'/home');
  for(const width of [320,768,1280]){
    await page.setViewport({width,height:740});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Home overflow at '+width);
  }
  console.log('Verified website Home metrics and legacy redirect passed.');
  console.log('SEO connection, property selection and trial snapshot passed.');
  console.log('New-user signup, empty website state and email gate passed.');
  assert.deepEqual(errors,[]);
  console.log('Responsive billing, receipts, mock checkout and catalog passed.');
} finally { await browser.close(); }
