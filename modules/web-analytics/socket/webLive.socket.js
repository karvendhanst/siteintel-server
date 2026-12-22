import { analyticsPolicy } from '../../billing/services/analyticsBilling.js';
import {
  hasAnalyticsPermission,
  loadAnalyticsPermissions,
} from '../../../middleware/analyticsPermission.middleware.js';
import { buildOwnHosts } from '../../analytics-core/channels.js';
import { cleanText } from '../../analytics-core/params.js';
import { countPresent } from '../../analytics-core/presence.js';
import {
  getAuthenticatedOwnerId,
  getOwnerWebsites,
  scopeWebsites,
} from '../../analytics-core/ownership.js';
import { buildRealtime } from '../services/webAnalytics.service.js';
import { bumpWebDataVersion } from '../services/webDataVersion.service.js';

const LIVE_DEBOUNCE_MS = Number(process.env.ANALYTICS_SOCKET_DEBOUNCE_MS || 1000);
const CHANGED_THROTTLE_MS = Number(process.env.ANALYTICS_HISTORICAL_REFRESH_MS || 60000);
const PRESENCE_DEBOUNCE_MS = 250;
const PRESENCE_SWEEP_MS = 15 * 1000;

const roomOf = (domainId) => `web:domain:${domainId}`;

export const registerWebLiveSocket = (namespace) => {
  const websitesByDomain = new Map();
  const pendingLive = new Map();
  const changedState = new Map();
  const pendingPresence = new Map();
  const lastPresence = new Map();

  const livePayload = async (website, policy) => ({
    domainId: website.domainId,
    ...(await buildRealtime({
      policy, domainIds: [website.domainId],
      ownHosts: buildOwnHosts([website]),
    })),
  });

  const leaveWebRooms = (socket) => {
    for (const room of socket.rooms) {
      if (room.startsWith('web:domain:')) socket.leave(room);
    }
  };

  namespace.on('connection', (socket) => {
    socket.on('web:subscribe', async (payload = {}, ack) => {
      try {
        const domainId = cleanText(payload.domainId);
        if (!domainId) throw new Error('domainId is required');
        const permissions = await loadAnalyticsPermissions(socket.userData);
        if (!hasAnalyticsPermission(permissions, 'website_analytics', 'view')) {
          throw new Error('You do not have permission to view Website Analytics');
        }
        const websites = await getOwnerWebsites(getAuthenticatedOwnerId(socket));
        const [website] = scopeWebsites(websites, domainId);

        const policy = await analyticsPolicy(domainId);
        leaveWebRooms(socket);
        socket.join(roomOf(domainId));
        websitesByDomain.set(domainId, website);

        socket.emit('web:live', await livePayload(website, policy));
        ack?.({ success: true });
      } catch (error) {
        socket.emit('web:error', { message: error.message });
        ack?.({ success: false, message: error.message });
      }
    });

    socket.on('web:unsubscribe', () => leaveWebRooms(socket));
  });

  const hasListeners = (domainId) => (namespace.adapter.rooms.get(roomOf(domainId))?.size || 0) > 0;

  const canPush = async domainId => {
    try {
      return { policy: await analyticsPolicy(domainId) };
    } catch (error) {
      if (![402, 404].includes(error.statusCode)) throw error;
      namespace.in(roomOf(domainId)).socketsLeave(roomOf(domainId));
      websitesByDomain.delete(domainId);
      return false;
    }
  };

  const pushLive = async (domainId) => {
    const website = websitesByDomain.get(domainId);
    if (!website || !hasListeners(domainId)) {
      websitesByDomain.delete(domainId);
      return;
    }
    const access = await canPush(domainId);
    if (!access) return;
    namespace.to(roomOf(domainId)).emit('web:live', await livePayload(website, access.policy));
  };

  const emitChanged = (domainId) => {
    changedState.set(domainId, { lastAt: Date.now(), timer: null });
    namespace.to(roomOf(domainId)).emit('web:changed', {
      domainId,
      at: new Date().toISOString(),
    });
  };

  const queueChanged = (domainId) => {
    const state = changedState.get(domainId);
    const elapsed = Date.now() - (state?.lastAt || 0);
    if (elapsed >= CHANGED_THROTTLE_MS) return emitChanged(domainId);
    if (!state.timer) {
      state.timer = setTimeout(() => emitChanged(domainId), CHANGED_THROTTLE_MS - elapsed);
    }
    return undefined;
  };

  // "Users right now": emitted only when the number changes.
  const pushPresence = async (domainId) => {
    if (!hasListeners(domainId)) {
      lastPresence.delete(domainId);
      return;
    }
    if (!await canPush(domainId)) return;
    const activeVisitors = await countPresent(domainId);
    if (lastPresence.get(domainId) === activeVisitors) return;
    lastPresence.set(domainId, activeVisitors);
    namespace.to(roomOf(domainId)).emit('web:presence', { domainId, activeVisitors });
  };

  const queuePresence = (domainId) => {
    clearTimeout(pendingPresence.get(domainId));
    pendingPresence.set(
      domainId,
      setTimeout(() => {
        pendingPresence.delete(domainId);
        pushPresence(domainId).catch((error) => {
          console.error('[analytics-server][web-live] Presence push failed:', error.message);
        });
      }, PRESENCE_DEBOUNCE_MS)
    );
  };

  setInterval(() => {
    for (const domainId of websitesByDomain.keys()) queuePresence(domainId);
  }, PRESENCE_SWEEP_MS).unref();

  const handleUpdate = (update) => {
    const domainId = update?.domainId;
    if (!domainId) return;
    const presenceOnly = update.changed?.length === 1 && update.changed[0] === 'presence';
    if (!presenceOnly) bumpWebDataVersion(domainId);
    if (!hasListeners(domainId)) return;
    if (presenceOnly) {
      queuePresence(domainId);
      return;
    }
    clearTimeout(pendingLive.get(domainId));
    pendingLive.set(
      domainId,
      setTimeout(() => {
        pendingLive.delete(domainId);
        pushLive(domainId).catch((error) => {
          console.error('[analytics-server][web-live] Live push failed:', error.message);
        });
      }, LIVE_DEBOUNCE_MS)
    );
    queueChanged(domainId);
  };

  return { handleUpdate };
};
