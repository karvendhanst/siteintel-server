import { asyncHandler } from '../../../common/errors/asyncHandler.js';
import AnalyticsEvent from '../../../models/analytics/AnalyticsEvent.model.js';
import AnalyticsKeyEvent from '../../../models/analytics/AnalyticsKeyEvent.model.js';
import { markConversion, unmarkConversion } from '../../analytics-core/keyEvents.js';
import { bumpWebDataVersion } from '../../web-analytics/services/webDataVersion.service.js';
import {
  getAuthenticatedWorkspaceId,
  getWorkspaceWebsites,
} from '../../analytics-core/workspace.js';

const EVENT_NAME = /^[a-z0-9_\-.]+$/;
const DISCOVERY_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
const CUSTOM_EVENT_TYPES = ['custom', 'conversion', 'click'];

const allowedDomainIds = async (req) =>
  (await getWorkspaceWebsites(getAuthenticatedWorkspaceId(req))).map((website) =>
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

  const [data, discovered] = await Promise.all([
    AnalyticsKeyEvent.find({ domainId: { $in: domainIds } })
      .sort({ eventName: 1 })
      .lean(),
    AnalyticsEvent.distinct('eventName', {
      domainId: { $in: domainIds },
      eventType: { $in: CUSTOM_EVENT_TYPES },
      timestamp: { $gte: new Date(Date.now() - DISCOVERY_WINDOW_MS) },
    }),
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
  const userId = req.user?.userId ? String(req.user.userId) : null;
  const data = await unmarkConversion({ domainId, eventName, userId });
  await bumpWebDataVersion(domainId);
  return res.json({ success: true, data });
});
