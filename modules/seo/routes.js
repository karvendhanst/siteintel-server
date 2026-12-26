import { grantScope } from '../billing/services/paymentScope.js';
﻿import { verifiedDomain, activateTrial, trialStatus } from '../billing/services/trials.js';
import { byCode, DAY } from '../billing/catalog.config.js';
import express from 'express';
import mongoose from 'mongoose';
import { randomBytes, createHash } from 'node:crypto';
import isAuth from '../../middleware/auth.middleware.js';
import { google, performance, seal, open, ReportError } from './google.js';

const router = express.Router();
const connection = mongoose.model('SearchConsoleConnection', new mongoose.Schema({
  _id: String, credential: String, state: { type: String, index: true, sparse: true }, challenge: String, expires: Date,
  frontendOrigin: String, redirectUri: String
}, { timestamps: true }));
const { GOOGLE_GSC_CLIENT_ID: client_id, GOOGLE_GSC_CLIENT_SECRET: client_secret,
  SEO_FRONTEND_ORIGIN } = process.env;
function parseFrontendOrigins(value = '') {
  const origins = new Set();
  for (const entry of value.split(',')) {
    const candidate = entry.trim();
    if (!candidate) continue;
    let parsed;
    try { parsed = new URL(candidate); }
    catch { throw new Error('SEO_FRONTEND_ORIGIN must contain valid origins.'); }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password ||
        parsed.pathname !== '/' || parsed.search || parsed.hash)
      throw new Error('SEO_FRONTEND_ORIGIN must contain only HTTP(S) origins without paths.');
    origins.add(parsed.origin);
  }
  return [...origins];
}
const frontendOrigins = parseFrontendOrigins(SEO_FRONTEND_ORIGIN);
const key = Buffer.from(process.env.SEO_TOKEN_ENCRYPTION_KEY || '', 'base64');
const random = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('base64url');
const callbackUri = origin => new URL('/v1/seo/oauth2callback', origin).href;
const cookie = origin => ({ httpOnly: true, sameSite: 'lax', secure: origin.startsWith('https://'),
  path: '/v1/seo/oauth2callback' });
const exchange = params => google('https://oauth2.googleapis.com/token', {
  method: 'POST', body: new URLSearchParams({ client_id, client_secret, ...params })
});

// Concurrent dashboard requests share one exchange. A new credential always gets a new cache key.
const tokens = new Map();
function accessToken(record) {
  const id = digest(record.credential);
  const cached = tokens.get(id);
  if (cached?.expires > Date.now()) return cached.promise;
  if (tokens.size >= 500) tokens.delete(tokens.keys().next().value);
  const entry = { expires: Date.now() + 20000 };
  entry.promise = exchange({ grant_type: 'refresh_token',
    refresh_token: open(record._id, record.credential, key) }).then(data => {
    if (!data.access_token) throw new Error('Missing access token');
    entry.expires = Date.now() + Math.max(0, Math.min(300, data.expires_in - 60)) * 1000;
    return data.access_token;
  }).catch(error => {
    tokens.delete(id);
    throw error;
  });
  tokens.set(id, entry);
  return entry.promise;
}

router.use((req, res, next) => {
  res.set({ 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' });
  if (process.env.SEO_ENABLED === 'false' || !client_id || !client_secret || !frontendOrigins.length || key.length !== 32)
    return res.status(503).json({ message: 'Search Console integration is unavailable. Check server configuration.' });
  next();
});

router.get('/oauth2callback', async (req, res) => {
  const finish = (status, origin = frontendOrigins[0]) =>
    res.redirect(new URL('/seo-reports?google=' + status, origin).href);
  let returnOrigin = frontendOrigins[0];
  const verifier = req.cookies?.seo_verifier;
  const { state, code, error } = req.query;
  if (!verifier || typeof state !== 'string' || !/^[\w-]{43}$/.test(state)) return finish('expired');
  try {
    const pending = await connection.findOneAndUpdate(
      { state, challenge: digest(verifier), expires: { $gt: new Date() } },
      { $unset: { challenge: 1, expires: 1 } });
    if (!pending || !frontendOrigins.includes(pending.frontendOrigin) ||
        pending.redirectUri !== callbackUri(pending.frontendOrigin)) return finish('expired');
    returnOrigin = pending.frontendOrigin;
    res.clearCookie('seo_verifier', cookie(pending.frontendOrigin));
    if (error || typeof code !== 'string') return finish('cancelled', pending.frontendOrigin);
    const tokens = await exchange({
      code, code_verifier: verifier, redirect_uri: pending.redirectUri, grant_type: 'authorization_code'
    });
    if (!tokens.refresh_token) return finish('failed', pending.frontendOrigin);
    const result = await connection.updateOne({ _id: pending._id, state },
      { $set: { credential: seal(pending._id, tokens.refresh_token, key) }, $unset: { state: 1 } });
    return finish(result.matchedCount ? 'connected' : 'expired', pending.frontendOrigin);
  } catch {
    return finish('failed', returnOrigin);
  }
});

router.use(isAuth);
const limits = new Map();
setInterval(() => limits.clear(), 60000).unref();
router.use((req, res, next) => {
  if (req.method !== 'GET' && req.headers.origin && !frontendOrigins.includes(req.headers.origin))
    return res.sendStatus(403);
  req.owner = String(req.user.userId);
  const count = (limits.get(req.owner) || 0) + 1;
  limits.set(req.owner, count);
  if (count > 90) return res.status(429).json({ message: 'Too many requests. Retry in a minute.' });
  next();
});

router.post('/connect', async (req, res) => {
  const frontendOrigin = req.get('origin');
  if (!frontendOrigins.includes(frontendOrigin)) return res.sendStatus(403);
  const redirectUri = callbackUri(frontendOrigin);
  const state = random();
  const verifier = random();
  const challenge = digest(verifier);
  await connection.updateOne({ _id: req.owner }, { $set: {
    state, challenge, expires: new Date(Date.now() + 600000), frontendOrigin, redirectUri
  } }, { upsert: true });
  res.cookie('seo_verifier', verifier, { ...cookie(frontendOrigin), maxAge: 600000 });
  const params = new URLSearchParams({ client_id, redirect_uri: redirectUri, state, response_type: 'code',
    scope: 'https://www.googleapis.com/auth/webmasters.readonly', access_type: 'offline',
    prompt: 'consent select_account', code_challenge: challenge, code_challenge_method: 'S256' });
  res.json({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + params });
});

router.delete('/connection', async (req, res) => {
  const removed = await connection.findOneAndDelete({ _id: req.owner });
  if (removed?.credential) tokens.delete(digest(removed.credential));
  res.sendStatus(204);
});

router.get('/connection', async (req, res) => {
  const linked = await connection.exists({ _id: req.owner, credential: { $exists: true } });
  res.json({ connected: Boolean(linked) });
});

const sites = 'https://www.googleapis.com/webmasters/v3/sites';
const snapshots = () => mongoose.connection.collection('seo_snapshots');
const product = byCode.seo_reports;
const day = days => new Intl.DateTimeFormat('sv-SE', { timeZone:'America/Los_Angeles' })
  .format(new Date(Date.now() - days * DAY));

export function matchesHost(property, host) {
  if (typeof property !== 'string') return false;
  if (property.startsWith('sc-domain:')) return property.slice(10).toLowerCase() === host;
  try {
    const url = new URL(property);
    return ['https:', 'http:'].includes(url.protocol) && url.hostname.replace(/^www\./, '') === host;
  } catch { return false; }
}

async function seoGrant(ownerId, domainId) {
  const now = new Date();
  return mongoose.connection.collection('billing_grants').findOne({
    ...grantScope(), ownerId, domainIds: domainId, 'features.seo': true, revokedAt:null,
    startsAt:{$lte:now}, expiresAt:{$gt:now}
  }, {sort:{trial:1}});
}

async function properties(headers,host) {
  const data = await google(sites,{headers});
  return (data.siteEntry || []).filter(s=>s.permissionLevel!=='siteUnverifiedUser' && matchesHost(s.siteUrl,host))
    .map(s=>s.siteUrl);
}

router.get('/access', async (req,res)=>{
  const {domainId} = req.query;
  await verifiedDomain(req.owner,domainId);
  const grant = await seoGrant(req.owner,domainId);
  const status = await trialStatus(req.owner);
  const snapshot = grant?.trial && await snapshots().findOne({_id:grant._id,ownerId:req.owner,domainId});
  res.json({
    eligible: !status.used.includes(product.code), emailVerified: status.emailVerified,
    trial: product.trial, active: !!grant, expiresAt:grant?.expiresAt,
    snapshot: snapshot && {site:snapshot.site, startDate:snapshot.startDate,endDate:snapshot.endDate,rows:snapshot.rows}
  });
});

router.post('/trial', async (req,res)=>{
  const {domainId,site} = req.body || {};
  const owner = req.owner;
  const domain = await verifiedDomain(owner,domainId);
  if (!matchesHost(site,domain.host)) throw new ReportError(403,'Choose a property for this website.');
  const status = await trialStatus(owner);
  if (!status.emailVerified || status.used.includes(product.code) || await seoGrant(owner,domainId))
    throw new ReportError(409,'This trial is unavailable.');
  const record = await connection.findById(owner).lean();
  if (!record?.credential) throw new ReportError(409,'Connect Google first.');
  const lock = 'seo-sync:'+owner;
  const nonce = random();
  const leases = mongoose.connection.collection('seo_sync_locks');
  try {
    await leases.updateOne({_id:lock,until:{$lte:new Date()}},
      {$set:{nonce,until:new Date(Date.now()+180000)}},{upsert:true});
  } catch (error) {
    if (error.code===11000) throw new ReportError(409,'A synchronization is already running.');
    throw error;
  }
  try {
    const headers = {Authorization:'Bearer '+await accessToken(record),'Content-Type':'application/json'};
    if (!(await properties(headers,domain.host)).includes(site)) throw new ReportError(403,'Google has not authorized this property.');
    const endDate = day(3), startDate = day(2+product.trial.historyDays);
    const rows = {};
    for (const dimension of ['summary','date','query','page','country','device','searchAppearance']) {
      const query = performance({startDate,endDate,type:'web',dimension});
      const result = await google(sites+'/'+encodeURIComponent(site)+'/searchAnalytics/query',
        {method:'POST',headers,body:JSON.stringify(query)});
      rows[dimension] = result.rows || [];
    }
    await mongoose.connection.transaction(async session=>{
      if (!await connection.exists({_id:owner,credential:record.credential}).session(session))
        throw new ReportError(409,'Google connection changed. Please retry.');
      const grant = await activateTrial(owner,domainId,product.code,session);
      await snapshots().insertOne({_id:grant._id,ownerId:owner,domainId,site,startDate,endDate,rows,
        expiresAt:new Date(+grant.expiresAt+product.limits.seoGraceDays*DAY)},{session});
    });
    res.json({success:true});
  } finally { await leases.deleteOne({_id:lock,nonce}); }
});
router.post('/reports', async (req, res) => {
  const body = req.body || {};
  const { site, kind, inspectionUrl } = body;
  if (!['sites', 'sitemaps', 'inspect', 'performance'].includes(kind) ||
      (kind !== 'sites' && (typeof site !== 'string' || !/^(sc-domain:|https?:\/\/)/.test(site))) ||
      (kind === 'inspect' && (typeof inspectionUrl !== 'string' || !/^https?:\/\//.test(inspectionUrl))))
    throw new ReportError(400, 'Select a property and a valid report.');
  const domain = await verifiedDomain(req.owner,body.domainId);
  const query = kind === 'performance' && performance(body);
  const record = await connection.findById(req.owner).lean();
  if (!record?.credential) throw new ReportError(409, 'Connect Search Console first.');
  if (kind === 'sites') {
    const headers = {Authorization:'Bearer '+await accessToken(record)};
    return res.json(await properties(headers,domain.host));
  }
  const grant = await seoGrant(req.owner,body.domainId);
  if (!grant || grant.trial) throw new ReportError(402,'Use your active SEO report snapshot or activate paid access.');
  if (!matchesHost(site,domain.host) || (inspectionUrl && !matchesHost(inspectionUrl,domain.host)))
    throw new ReportError(403,'Select a property for this website.');
  if (query && (query.startDate < day(grant.limits.historyDays-1) || query.endDate > day(0)))
    throw new ReportError(400,'Choose dates within your SEO history window.');
  const headers = {Authorization:'Bearer '+await accessToken(record),'Content-Type':'application/json'};
  if (!(await properties(headers,domain.host)).includes(site)) throw new ReportError(403,'Property unavailable.');
  const property = sites + '/' + encodeURIComponent(site);
  if (kind === 'sitemaps') return res.json((await google(property + '/sitemaps', { headers })).sitemap || []);
  const inspect = kind === 'inspect';
  const data = await google(inspect ? 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect'
    : property + '/searchAnalytics/query', { method: 'POST', headers,
      body: JSON.stringify(inspect ? { siteUrl: site, inspectionUrl } : query) });
  res.json(inspect ? data.inspectionResult : data.rows || []);
});

router.use((err, req, res, next) => {
  if (err instanceof ReportError) return res.status(err.status).json({ message: err.message });
  if (err.statusCode || err.status === 401) return next(err);
  res.status(502).json({ message: 'Search Console is unavailable. Please retry.' });
});

export default router;
