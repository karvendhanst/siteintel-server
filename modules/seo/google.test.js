import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import express from 'express';
import mongoose from 'mongoose';
import cookieParser from 'cookie-parser';
import { seal, open, performance } from './google.js';

test('encrypted credentials are bound to the SiteIntel owner', () => {
  const key = randomBytes(32);
  const stored = seal('one', 'secret', key);
  assert.equal(open('one', stored, key), 'secret');
  assert.throws(() => open('two', stored, key));
  assert.throws(() => open('one', stored, randomBytes(32)));
});

test('only supported dates, dimensions and offsets reach Google', () => {
  const input = { startDate: '2026-01-01', endDate: '2026-01-28', type: 'web', dimension: 'page' };
  assert.deepEqual(performance(input).dimensions, ['page']);
  for (const change of [{ offset: -1 }, { startDate: '2025-02-29' }, { dimension: 'unknown' }, { type: 'invalid' }])
    assert.throws(() => performance({ ...input, ...change }));
});

test('consent, replay protection, scoped reports and disconnect', async t => {
  Object.assign(process.env, { GOOGLE_GSC_CLIENT_ID: 'test', GOOGLE_GSC_CLIENT_SECRET: 'test',
    SEO_FRONTEND_ORIGIN: 'http://localhost, http://app.example.test',
    SEO_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'), SEO_ENABLED: 'true' });
  const { default: routes, matchesHost } = await import('./routes.js');
  const { redisClient } = await import('../../config/redis.js');
  const owner = new mongoose.Types.ObjectId().toString();
  t.mock.method(redisClient, 'connect', async () => {});
  t.mock.method(redisClient, 'get', async () => JSON.stringify({ _id: owner }));
  t.mock.method(redisClient, 'set', async () => 'cached');
  assert.equal(matchesHost('sc-domain:example.org','example.org'),true);
  assert.equal(matchesHost('https://example.org.attacker.test/','example.org'),false);
  const Domain = mongoose.model('analytics_Domain');
  t.mock.method(Domain,'findOne',filter=>({session:()=>({lean:async()=>filter.ownerId===owner && filter.domainId==='site' ? {host:'example.org'} : null})}));
  let grant = null;
  t.mock.method(mongoose.connection,'collection',name=>{
    assert.equal(name,'billing_grants');
    return {findOne:async filter=>{
      assert.equal(filter.ownerId,owner);
      assert.equal(filter.domainIds,'site');
      return grant;
    }};
  });
  const model = mongoose.model('SearchConsoleConnection');
  let row;
  t.mock.method(model, 'updateOne', async (filter, update) => {
    assert.equal(filter._id, owner);
    if (filter.state) assert.equal(filter.state, row.state);
    row = { ...row, _id: owner, ...update.$set };
    return { matchedCount: 1 };
  });
  t.mock.method(model, 'findOneAndUpdate', async filter => {
    if (filter.state !== row.state || filter.challenge !== row.challenge) return null;
    delete row.challenge;
    return row;
  });
  t.mock.method(model, 'findById', id => ({ lean: () => id === owner ? row : null }));
  t.mock.method(model, 'findOneAndDelete', async filter => {
    assert.equal(filter._id, owner);
    const old = row;
    row = null;
    return old;
  });
  const app = express().use(cookieParser(), express.json()).use('/v1/seo', routes);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const request = global.fetch;
  const call = (path, method, body, cookie = 'wa_session_token=test', origin = 'http://localhost') =>
    request('http://127.0.0.1:' + server.address().port + '/v1/seo/' + path, {
      redirect: 'manual', method, headers: { cookie, origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url.endsWith('/token')) {
      if (options.body.has('code')) {
        assert.equal(options.body.get('redirect_uri'), 'http://app.example.test/v1/seo/oauth2callback');
        return Response.json({ refresh_token: 'fake-refresh' });
      }
      return Response.json({ access_token: 'fake-access', expires_in: 3600 });
    }
    assert.equal(options.headers.Authorization, 'Bearer fake-access');
    if (url.endsWith('/sites')) return Response.json({siteEntry:[{siteUrl:'sc-domain:example.org'},{siteUrl:'sc-domain:another.org'}]});
    assert.ok(url.endsWith('/sites/sc-domain%3Aexample.org/searchAnalytics/query'));
    return Response.json({ rows: [{ clicks: 4 }] });
  });
  assert.equal((await call('connect', 'POST', {}, 'wa_session_token=test', 'http://untrusted.example')).status, 403);
  const connect = await call('connect', 'POST', {}, 'wa_session_token=test', 'http://app.example.test');
  const authUrl = new URL((await connect.json()).url);
  assert.equal(authUrl.searchParams.get('redirect_uri'), 'http://app.example.test/v1/seo/oauth2callback');
  const cookie = connect.headers.get('set-cookie').split(';')[0];
  const callback = 'oauth2callback?code=fake&state=' + authUrl.searchParams.get('state');
  const finish = async value => (await call(callback, 'GET', undefined, value)).headers.get('location');
  assert.match(await finish('seo_verifier=wrong'), /expired/);
  assert.match(await finish(cookie), /^http:\/\/app\.example\.test\/seo-reports\?google=connected$/);
  assert.match(await finish(cookie), /expired/);
  assert.notEqual(row.credential, 'fake-refresh');
  const report = { domainId:'site', kind: 'performance', site: 'sc-domain:example.org', dimension: 'summary',
    startDate: new Date(Date.now()-7*86400000).toISOString().slice(0,10), endDate:new Date(Date.now()-3*86400000).toISOString().slice(0,10), type: 'web' };
  assert.deepEqual(await (await call('reports','POST',{domainId:'site',kind:'sites'})).json(),['sc-domain:example.org']);
  assert.equal((await call('reports','POST',report)).status,402);
  grant={limits:{historyDays:90}};
  assert.equal((await call('reports','POST',{...report,site:'sc-domain:another.org'})).status,403);
  assert.deepEqual(await (await call('reports', 'POST', report)).json(), [{ clicks: 4 }]);
  assert.equal((await call('connection', 'DELETE')).status, 204);
  assert.equal((await call('reports', 'POST', report)).status, 409);
});
