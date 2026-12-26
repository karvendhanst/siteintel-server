import driver from 'puppeteer-core';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {products} from '../modules/billing/catalog.config.js';
import {pages} from '../../frontend/src/features/public/content.js';

const browser=await driver.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
try {
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',err=>errors.push(err.stack));
  page.on('console',msg=>{if(msg.type()==='error'&&!msg.text().includes('Failed to load resource'))errors.push(msg.text())});
  await page.setRequestInterception(true);
  let demo=false;
  page.on('request',async req=>{
    if(req.url().startsWith('data:image/'))return req.continue();
    const {pathname:path,hostname}=new URL(req.url());
    if(hostname==='fonts.googleapis.com')return req.respond({contentType:'text/css',body:''});
    if(hostname==='preview.pages.dev'&&(req.isNavigationRequest()||path.startsWith('/assets/'))){
      const file=req.isNavigationRequest()?(pages[path]?(path==='/'?'/index':path)+'.html':'/shell.html'):path;
      const contentType={html:'text/html',js:'text/javascript',css:'text/css',svg:'image/svg+xml'}[file.split('.').pop()];
      return req.respond({contentType,body:await readFile('../frontend/dist'+file)});
    }
    if(demo||!['/v1/auth/me','/v1/public/products'].includes(path)) errors.push(req.url());
    return req.respond({contentType:'application/json',body:JSON.stringify({success:true,data:path.endsWith('products')?products:{user:null}})});
  });
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const body=()=>page.evaluate(()=>document.body.innerText);
  for(const path of [...Object.keys(pages),'/demo','/demo/overview','/demo/home','/demo/analytics','/demo/audit','/demo/audit/scan-2','/demo/audit/scan-2/lighthouse/mobile','/demo/seo-reports']){
    demo=path.startsWith('/demo');
    await page.setViewport({width:375,height:810});
    await page.goto('https://preview.pages.dev'+path);
    await pause(demo?480:275);
    const content=await body();
    if(process.env.SI_SCREENSHOT && ['/','/demo/analytics','/docs','/pricing'].includes(path)){
      await pause(420);
      await page.screenshot({path:process.env.SI_SCREENSHOT+(path.split('/').pop()||'home')+'.png'});
    }
    console.log('Checked',path);
    assert.doesNotMatch(content,/sample data/i);
    if(await page.$('.si-hero') || path==='/pricing'){
      await page.waitForSelector('.si-offer[data-bundle="true"]',{timeout:3000});
      assert.match(await body(),/All Access checkout unavailable/);
      assert.doesNotMatch(await body(),/undefined pages/);
    }
    if(['/demo','/demo/overview','/demo/home'].includes(path)){
      await page.waitForFunction(()=>document.body.innerText.includes('6,616'),{timeout:3000});
      assert.equal(new URL(page.url()).pathname,'/demo/home');
      assert.match(await body(),/84\/100/);
      assert.match(await body(),/1,344/);
    }
    if(await page.$('.si-hero')){
      await page.setViewport({width:1266,height:588});
      await pause(150);
      assert.ok(await page.$eval('.si-preview',node=>node.getBoundingClientRect().bottom<=innerHeight),'Hero should fit short desktop viewport');
      assert.ok(await page.$eval('.si-hero + section .si-kicker',node=>node.getBoundingClientRect().top>=innerHeight),'Report heading should start below the fold');
      const navPosition=()=>page.$eval('.si-public nav',nav=>[nav.getBoundingClientRect().x,nav.getBoundingClientRect().y]);
      const initial=await navPosition();
      for(const label of ['Products','Resources']){
        await page.click('nav button[aria-label="'+label+'"]');
        await page.waitForSelector('[role="menu"]');
        assert.deepEqual(await navPosition(),initial);
        await page.keyboard.press('Escape');
        await page.waitForSelector('[role="menu"]',{hidden:true});
      }
      await page.evaluate(()=>window.scrollTo(0,220));
      await pause(100);
      assert.deepEqual(await navPosition(),initial);
      await page.evaluate(()=>window.scrollTo(0,0));
    }
    if(!content.includes(demo?'Live Demo':'Pricing')) errors.push('Missing content '+path);
    if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))errors.push('Overflow '+path);
    if(!demo&&!(await page.title()).includes(pages[path][0]))errors.push('Title '+path);
    for(const width of [320,414,768,1024,1266,1366,1600,375]){
      await page.setViewport({width,height:810});
      await pause(60);
      const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
      if(path==='/demo/analytics'){
        const clipped=await page.evaluate(()=>Array.from(document.querySelectorAll('main .MuiTypography-body2')).filter(n=>['Online now','Visit duration','Conv. rate','Conversions'].includes(n.textContent)&&n.scrollWidth>n.clientWidth+1).map(n=>n.textContent));
        if(clipped.length) errors.push(width+' '+clipped.join(','));
      }
      if(overflow>1)errors.push(path+' overflow '+overflow+' at '+width);
    }
    if(path==='/docs'){
      await page.type('input[type=search]','snippet');
      await pause(80);
      await page.evaluate(()=>document.querySelector('.si-page button').click());
      await pause(80);
      assert.match(await body(),/1 of 7 topics reviewed/);
    }
    if(path==='/'){
      await page.click('.visit-weeks button:first-child');
      await page.focus('.visit-plot input');
      await page.keyboard.press('ArrowRight');
      await pause(80);
      assert.match(await body(),/Day 6.*156 visits/);
      await page.click('.si-pills button:nth-child(2)');
      await page.click('.si-choice:nth-child(3)');
      await pause(80);
      assert.match(await body(),/Lighthouse .* Mobile/);
      await page.click('.si-pills button:first-child');
    }
    if(path==='/demo/analytics'|| path==='/demo/audit/scan-2'){
      assert.match(content,path.endsWith("analytics")?/6,616/:/Broken internal links/);
      const buttons=await page.$$('button');
      for(const b of buttons){
        const label=await b.evaluate(el=>el.innerText);
        if(['Pages & Crawlability','Lighthouse & Screenshots','Browsers','Devices','Channels','CTA clicks'].includes(label)){
          await b.click();await pause(140);
          if(label==="Pages & Crawlability") assert.match(await body(),/of 48/);
        }
      }
    }
    if(path==='/demo/seo-reports'){
      for(const label of ['Sitemaps','URL inspection','Inspect URL']){
        await page.evaluate(name=>[...document.querySelectorAll('button')].find(el=>el.innerText===name).click(),label);
        await pause(130);
        if(label==='Sitemaps')assert.match(await body(),/sitemap.xml/);
      }
      assert.match(await body(),/Indexed version/i);
    }
    if(path==='/demo/analytics'){
      await page.click('main header [role=combobox]');
      await page.waitForSelector('[data-value="7days"]');
      await page.click('[data-value="7days"]');
      await page.waitForFunction(()=>document.body.innerText.includes('Last 7 days') && document.body.innerText.includes('2,384'),{timeout:3000});
      await pause(300);
      await page.click('[aria-label="Filter by Country India"]');
      await pause(350);
      assert.match(page.url(),/filter=/);
      await page.click('button[aria-label="See all rows"]');
      await page.waitForSelector('[role="dialog"]',{timeout:2000});
    }
    if(path==='/'){
      await page.setViewport({width:1366,height:850});
      if(process.env.SI_SCREENSHOT){
        await page.evaluate(()=>window.scrollTo(0,0));
        await page.mouse.move(0,0);
        await page.click('.visit-weeks button:last-child');
        await pause(400);
        await page.screenshot({path:process.env.SI_SCREENSHOT+'desktop.png'});
        await page.click('button[aria-label="Switch to light mode"]');
        await pause(350);
        await page.screenshot({path:process.env.SI_SCREENSHOT+'light.png'});
      }
    }
  }
  assert.deepEqual([...new Set(errors)],[]);
} finally {await browser.close()}
