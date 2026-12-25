import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../../public/analytics/custom-tracker.js', import.meta.url), 'utf8');

for (const compact of [true, false]) test((compact ? 'Compact' : 'Legacy') + ' tag respects consent and sends one credential-free visit', () => {
  const values = new Map();
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  const requests = [];
  const attrs = compact ? { 'data-site': 'example', 'data-key': 'test-key' } : {
    'data-tracker-server': 'https://collector.example',
    'data-tracker-domain-id': 'example',
    'data-tracker-key': 'test-key',
    'data-tracker-consent': 'required',
  };
  function load() {
    const panels = [];
    function element() {
      return {
        children:[], style:{}, setAttribute(){},
        appendChild(child){ this.children.push(child); },
        addEventListener(name,fn){ this[name]=fn; },
        remove(){ panels.splice(panels.indexOf(this),1); },
      };
    }
    const callbacks = {};
    const page = {
      location: Object.assign(new URL('https://site.example/'), { reload() {} }),
      document: {
        body:{ appendChild(panel){ panels.push(panel); } }, createElement:element,
        currentScript: { src: 'https://collector.example/v1/analytics/custom-tracker.js?v=2', getAttribute: key => attrs[key] },
        visibilityState: 'visible', title: 'Test', referrer: '', addEventListener() {},
      },
      addEventListener(name, fn) { callbacks[name] = fn; },
      navigator: { userAgent: 'Chrome/130' }, history: {}, screen: {},
      localStorage: storage, sessionStorage: storage, crypto, URL, URLSearchParams,
      setInterval: () => 1, clearInterval() {},
      async fetch(url, options) {
        requests.push({ url, options });
        return { ok: true };
      },
    };
    page.window = page;
    runInNewContext(source, page);
    return { page, callbacks, panels };
  }
  if (compact) {
    attrs['data-consent-ui']='external';
    assert.equal(load().panels.length,0);
    delete attrs['data-consent-ui'];
    const denied = load();
    assert.equal(denied.panels.length,1);
    denied.panels[0].children[1].click();
    assert.equal(denied.panels.length,0);
    assert.equal(load().panels.length,0);
    assert.equal(requests.length,0);
    assert.equal(values.has('analytics_vid_example'),false);
    values.clear();
    load().panels[0].children[2].click();
  } else load().page.SiteIntel.grantConsent();
  assert.equal(requests.length, 0);
  const { page, callbacks } = load();
  page.document.visibilityState = 'hidden';
  callbacks.visibilitychange();
  callbacks.beforeunload();
  const visits = requests.filter(r => r.url === 'https://collector.example/v1/analytics/ingest/example');
  assert.equal(visits.length, 1);
  assert.equal(JSON.parse(visits[0].options.body).pageUrl, 'https://site.example/');
  assert.ok(requests.every(r => r.options.credentials === 'omit' && r.options.keepalive));
  page.SiteIntel.optOut();
  requests.length = 0;
  load();
  assert.equal(requests.length, 0);
});
