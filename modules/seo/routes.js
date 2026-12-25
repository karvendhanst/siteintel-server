import express from 'express';
import mongoose from 'mongoose';
import { randomBytes, createHash } from 'node:crypto';
import isAuth from '../../middleware/auth.middleware.js';
import { google, performance, seal, open, ReportError } from './google.js';

const router = express.Router();
const connection = mongoose.model('SearchConsoleConnection', new mongoose.Schema({
  _id: String, credential: String, state: { type: String, index: true, sparse: true }, challenge: String, expires: Date
}, { timestamps: true }));
const { GOOGLE_GSC_CLIENT_ID: client_id, GOOGLE_GSC_CLIENT_SECRET: client_secret,
  GOOGLE_GSC_REDIRECT_URI: redirect_uri, SEO_FRONTEND_ORIGIN: origin } = process.env;
const key = Buffer.from(process.env.SEO_TOKEN_ENCRYPTION_KEY || '', 'base64');
const random = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('base64url');
const cookie = { httpOnly: true, sameSite: 'lax', secure: redirect_uri?.startsWith('https://'),
  path: '/v1/seo/oauth2callback' };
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
  if (process.env.SEO_ENABLED === 'false' || !client_id || !client_secret || !redirect_uri || !origin || key.length !== 32)
    return res.status(503).json({ message: 'Search Console integration is unavailable. Check server configuration.' });
  next();
});

router.get('/oauth2callback', async (req, res) => {
  const finish = status => res.redirect(new URL('/seo-reports?google=' + status, origin).href);
  const verifier = req.cookies?.seo_verifier;
  const { state, code, error } = req.query;
  if (!verifier || typeof state !== 'string' || !/^[\w-]{43}$/.test(state)) return finish('expired');
  try {
    const pending = await connection.findOneAndUpdate(
      { state, challenge: digest(verifier), expires: { $gt: new Date() } },
      { $unset: { challenge: 1, expires: 1 } });
    if (!pending) return finish('expired');
    res.clearCookie('seo_verifier', cookie);
    if (error || typeof code !== 'string') return finish('cancelled');
    const tokens = await exchange({ code, code_verifier: verifier, redirect_uri, grant_type: 'authorization_code' });
    if (!tokens.refresh_token) return finish('failed');
    const result = await connection.updateOne({ _id: pending._id, state },
      { $set: { credential: seal(pending._id, tokens.refresh_token, key) }, $unset: { state: 1 } });
    return finish(result.matchedCount ? 'connected' : 'expired');
  } catch {
    return finish('failed');
  }
});

router.use(isAuth);
const limits = new Map();
setInterval(() => limits.clear(), 60000).unref();
router.use((req, res, next) => {
  if (req.method !== 'GET' && req.headers.origin && req.headers.origin !== new URL(origin).origin)
    return res.sendStatus(403);
  req.owner = String(req.user.userId);
  const count = (limits.get(req.owner) || 0) + 1;
  limits.set(req.owner, count);
  if (count > 90) return res.status(429).json({ message: 'Too many requests. Retry in a minute.' });
  next();
});

router.post('/connect', async (req, res) => {
  const state = random();
  const verifier = random();
  const challenge = digest(verifier);
  await connection.updateOne({ _id: req.owner }, { $set: {
    state, challenge, expires: new Date(Date.now() + 600000)
  } }, { upsert: true });
  res.cookie('seo_verifier', verifier, { ...cookie, maxAge: 600000 });
  const params = new URLSearchParams({ client_id, redirect_uri, state, response_type: 'code',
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
router.post('/reports', async (req, res) => {
  const body = req.body || {};
  const { site, kind, inspectionUrl } = body;
  if (!['sites', 'sitemaps', 'inspect', 'performance'].includes(kind) ||
      (kind !== 'sites' && (typeof site !== 'string' || !/^(sc-domain:|https?:\/\/)/.test(site))) ||
      (kind === 'inspect' && (typeof inspectionUrl !== 'string' || !/^https?:\/\//.test(inspectionUrl))))
    throw new ReportError(400, 'Select a property and a valid report.');
  const query = kind === 'performance' && performance(body);
  const record = await connection.findById(req.owner).lean();
  if (!record?.credential) throw new ReportError(409, 'Connect Search Console first.');
  const access_token = await accessToken(record);
  const headers = { Authorization: 'Bearer ' + access_token, 'Content-Type': 'application/json' };
  const property = sites + '/' + encodeURIComponent(site);
  if (kind === 'sites') {
    const data = await google(sites, { headers });
    return res.json((data.siteEntry || []).filter(s => s.permissionLevel !== 'siteUnverifiedUser').map(s => s.siteUrl));
  }
  if (kind === 'sitemaps') return res.json((await google(property + '/sitemaps', { headers })).sitemap || []);
  const inspect = kind === 'inspect';
  const data = await google(inspect ? 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect'
    : property + '/searchAnalytics/query', { method: 'POST', headers,
      body: JSON.stringify(inspect ? { siteUrl: site, inspectionUrl } : query) });
  res.json(inspect ? data.inspectionResult : data.rows || []);
});

router.use((err, req, res, next) => {
  if (err instanceof ReportError) return res.status(err.status).json({ message: err.message });
  if (err.status === 401) return next(err);
  res.status(502).json({ message: 'Search Console is unavailable. Please retry.' });
});

export default router;
