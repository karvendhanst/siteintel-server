import { validateIngestPayload, validateEventPayload } from '../../../validations/analytics/analytics.validation.js';
import crypto from 'node:crypto';
import { analyticsPolicy } from '../../billing/services/analyticsBilling.js';
import { asyncHandler } from '../../../common/errors/asyncHandler.js';
import { acceptView } from '../../billing/services/outbox.js';
import { publishAnalyticsUpdate } from '../../../config/redis.js';
import { TrackingService } from '../services/tracking.service.js';
import { markGone, markPresent } from '../../analytics-core/presence.js';

const STORED_EVENT_TYPES = ['first_visit', 'custom', 'conversion'];

const getClientIp = (req) =>
  req.headers['cf-connecting-ip'] ||
  req.headers['x-real-ip'] ||
  req.headers['x-forwarded-for']?.split(',').shift()?.trim() ||
  req.socket?.remoteAddress ||
  req.connection?.remoteAddress ||
  null;

// Current tracker v2: one beacon per page view (sent on page hide / SPA navigation).
export const ingestBeacon = asyncHandler(async (req, res) => {
  const { domainId } = req.params;
  const { trackingKey: _trackingKey, ...safeBody } = req.body;

  await acceptView(req.analyticsDomain.ownerId, {
    ...safeBody,
    domainId,
    pageViewId: safeBody.pageViewId || (safeBody.entryTime ? crypto.createHash('sha256').update(JSON.stringify([domainId,safeBody.visitorId,safeBody.sessionId,safeBody.pageUrl,safeBody.entryTime])).digest('hex') : crypto.randomUUID()),
    ipAddress: getClientIp(req),
    userAgent: req.headers['user-agent'] || '',
  });

  return res.status(202).json({ success: true, queued: true });
});

const PRESENCE_ID = /^[A-Za-z0-9-]{8,64}$/;

// Live presence ping: active tab heartbeat or leave event.
export const trackPresence = asyncHandler(async (req, res) => {
  const { domainId } = req.params;
  const { visitorId, tabId, state } = req.body || {};
  if (!PRESENCE_ID.test(String(visitorId)) || !PRESENCE_ID.test(String(tabId))) {
    return res.status(400).json({ success: false, message: 'visitorId and tabId are required' });
  }

  if (state !== 'leave') await analyticsPolicy(domainId, req.analyticsDomain.ownerId);
  const changed =
    state === 'leave'
      ? await markGone(domainId, visitorId, tabId)
      : await markPresent(domainId, visitorId, tabId);
  if (changed) await publishAnalyticsUpdate({ domainId, changed: ['presence'] });

  return res.status(204).end();
});

// Custom / conversion events. Other event types are synthesized by the worker from page views.
export const trackEvent = asyncHandler(async (req, res) => {
  const { domainId } = req.params;
  if (!STORED_EVENT_TYPES.includes(req.body.eventType)) {
    return res.status(200).json({ success: true, skipped: true });
  }

  const eventId = await TrackingService.trackEvent(
    req.analyticsDomain,
    req.body,
    req.headers.referer || null
  );
  return res.status(201).json({ success: true, eventId });
});

// Explicit per-item outcomes allow clients to retry only failed IDs.
export const ingestBatch = asyncHandler(async (req,res)=>{
  const events = req.body?.events;
  if (!Array.isArray(events) || !events.length || events.length>25) {
    return res.status(400).json({success:false,message:'Expected 1 to 25 events.'});
  }
  const results=[];
  const {domainId,ownerId} = req.analyticsDomain;
  for (const body of events) {
    try {
      const view = !!body?.pageViewId;
      if (!view && (!body?.eventId || !STORED_EVENT_TYPES.includes(body.eventType))) {
        results.push({status:400}); continue;
      }
      const validate = view ? validateIngestPayload : validateEventPayload;
      await new Promise((resolve,reject)=>validate({body,params:req.params},res,err=>err?reject(err):resolve()));
      if (view) {
        const {trackingKey, ...fields}=body;
        await acceptView(ownerId,{...fields,domainId,ipAddress:getClientIp(req),userAgent:req.get('user-agent')||''});
      } else await TrackingService.trackEvent(req.analyticsDomain,body,req.get('referer'));
      results.push({status:202});
    } catch (error) {
      results.push({status:error.statusCode||503});
    }
  }
  res.status(207).json({results});
});
