import { analyticsPolicy } from '../../billing/services/analyticsBilling.js';
import { asyncHandler } from '../../../common/errors/asyncHandler.js';
import AnalyticsEvent from '../../../models/analytics/AnalyticsEvent.model.js';
import AnalyticsKeyEvent from '../../../models/analytics/AnalyticsKeyEvent.model.js';
import { markConversion, unmarkConversion } from '../../analytics-core/keyEvents.js';
import { bumpWebDataVersion } from '../../web-analytics/services/webDataVersion.service.js';
import {
  getAuthenticatedOwnerId,
  getOwnerWebsites,
} from '../../analytics-core/ownership.js';

const EVENT_NAME = /^[a-z0-9_\-.]+$/;
const DISCOVERY_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
const CUSTOM_EVENT_TYPES = ['custom', 'conversion', 'click'];

const allowedDomainIds = async (req) =>
  (await getOwnerWebsites(getAuthenticatedOwnerId(req))).map((website) =>
    String(website.domainId)
  );

const normalizeName = (value) =>
  String(value || '')
    .trim()
    .toLowerCase();

export const listKeyEvents = asyncHandler(async (req, res) => {
  const allowed = await allowedDomainIds(req);
  const domainId = req.query.domainId ? String(req.query.domainId) : null;
  const domainIds = domainId ? allowed.filter((id) => id === domainId) : allowed;

  const windows = await Promise.all(domainIds.map(async domainId => {
    let policy;
    try {
      policy = await analyticsPolicy(domainId, getAuthenticatedOwnerId(req),null,'history');
    } catch (error) {
      if (error.statusCode === 402) return null;
      throw error;
    }
    return { domainId, timestamp: { $gte: new Date(Math.max(Date.now() - DISCOVERY_WINDOW_MS, +policy?.since || 0)) } };
  }));
  const visible = windows.filter(Boolean);
  const [data, discovered] = await Promise.all([
    AnalyticsKeyEvent.find({ domainId: { $in: domainIds } })
      .sort({ eventName: 1 })
      .lean(),
    visible.length ? AnalyticsEvent.distinct('eventName', {
      $or: visible,
      eventType: { $in: CUSTOM_EVENT_TYPES },
    }) : [],
  ]);

  return res.json({
    success: true,
    data,
    meta: { discovered: [...new Set(discovered.map(normalizeName).filter(Boolean))].sort() },
  });
});

export const upsertKeyEvent = asyncHandler(async (req, res) => {
  const domainId = String(req.body?.domainId || '');
  const eventName = normalizeName(req.body?.eventName);
  if (!domainId || !(await allowedDomainIds(req)).includes(domainId)) {
    return res.status(403).json({ success: false, message: 'Website is not accessible' });
  }
  if (!eventName || !EVENT_NAME.test(eventName)) {
    return res.status(400).json({ success: false, message: 'A valid eventName is required' });
  }
  await analyticsPolicy(domainId,getAuthenticatedOwnerId(req));
  const userId = req.user?.userId ? String(req.user.userId) : null;
  const data =
    req.body?.isKeyEvent === false
      ? await unmarkConversion({ domainId, eventName, userId })
      : await markConversion({ domainId, eventName, userId });
  await bumpWebDataVersion(domainId);
  return res.json({ success: true, data });
});

export const disableKeyEvent = asyncHandler(async (req, res) => {
  const domainId = String(req.body?.domainId || req.query.domainId || '');
  const eventName = normalizeName(req.params.eventName);
  if (!(await allowedDomainIds(req)).includes(domainId)) {
    return res.status(403).json({ success: false, message: 'Website is not accessible' });
  }
  await analyticsPolicy(domainId,getAuthenticatedOwnerId(req));
  const userId = req.user?.userId ? String(req.user.userId) : null;
  const data = await unmarkConversion({ domainId, eventName, userId });
  await bumpWebDataVersion(domainId);
  return res.json({ success: true, data });
});
