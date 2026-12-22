import { recordAnalytics } from '../../billing/services/analyticsBilling.js';
import crypto from 'node:crypto';
import { ApiError } from '../../../common/errors/ApiError.js';
import { publishAnalyticsUpdate } from '../../../config/redis.js';
import { normalizeOrigin } from '../../../utils/analytics/url.utils.js';
import { sanitizeEventParams } from '../../analytics-core/eventParams.js';
import { DomainService } from '../../domains/services/domain.service.js';
import { TrackingRepository } from '../repositories/tracking.repository.js';
import { writeDerivedEvents } from './customEventIngest.js';

const pathOf = (url) => {
  if (!url) return null;
  try {
    return new URL(url, 'http://localhost').pathname || '/';
  } catch {
    return null;
  }
};

const getChannelLabel = ({ bodyChannel, siteLocation, domain }) => {
  if (bodyChannel && bodyChannel !== 'direct' && bodyChannel !== 'Direct') {
    return bodyChannel;
  }
  return normalizeOrigin(siteLocation) || domain?.domain_url || domain?.domainName || 'Direct';
};

export class TrackingService {
  static async getTrackingScript(req, domainId) {
    return DomainService.getTrackingScript(req, domainId);
  }

  static async rotateTrackingKey(req, domainId) {
    return DomainService.rotateTrackingKey(req, domainId);
  }

  static async trackEvent(domain, body, referer) {
    if (!domain?.domainId) throw ApiError.notFound('Domain not found');

    const effectivePageLocation = body.pageLocation || referer || null;
    const effectivePageReferrer = body.pageReferrer || referer || null;
    const normalizedChannel = getChannelLabel({
      bodyChannel: body.channel,
      siteLocation: effectivePageLocation,
      domain,
    });
    const normalizedVisitedPages = Array.isArray(body.visitedPages)
      ? body.visitedPages.filter(Boolean)
      : [effectivePageLocation].filter(Boolean);

    const source = {
      eventId: body.eventId || crypto.randomUUID(),
      domainId: domain.domainId,
      visitorId: body.visitorId || null,
      sessionId: body.sessionId || null,
      eventName: String(body.eventName || body.eventType || '')
        .trim()
        .toLowerCase(),
      eventType: body.eventType,
      timestamp: body.timestamp ? new Date(body.timestamp) : new Date(),
      pageLocation: effectivePageLocation,
      pagePath: body.pagePath || pathOf(effectivePageLocation),
      pageTitle: body.pageTitle || null,
      pageReferrer: effectivePageReferrer,
      scrollDepth: body.scrollDepth ?? null,
      clickData: {
        target: body.target || body.elementId || null,
        elementId: body.elementId || null,
        elementText: body.elementText || null,
        elementType: body.elementType || null,
        href: body.href || null,
        pagePath: body.pagePath || null,
        x: body.x ?? null,
        y: body.y ?? null,
      },
      userEngagement: {
        interacted: Boolean(body.interacted),
        totalSessionTime: Number(body.totalSessionTime || 0),
        visitedPages: normalizedVisitedPages,
      },
      deviceInfo: {
        deviceType: body.deviceType || null,
        browser: body.browser || null,
        screenWidth: Number(body.screenWidth || 0) || null,
        screenHeight: Number(body.screenHeight || 0) || null,
        system: body.system || null,
        language: body.language || null,
      },
      channel: normalizedChannel,
      params: sanitizeEventParams(body.params),
    };
    const { event } = await recordAnalytics(domain.domainId, 'analyticsEvents', source.timestamp, async expiresAt => {
      const result = await TrackingRepository.upsertEvent({ ...source, expiresAt });
      if (result.inserted) await writeDerivedEvents(result.event);
      return result;
    });

    await publishAnalyticsUpdate({ domainId: domain.domainId, changed: ['event'] });
    return event.eventId;
  }
}
