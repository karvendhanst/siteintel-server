import { recordAnalytics } from '../../modules/billing/services/analyticsBilling.js';
import crypto from 'node:crypto';
import AnalyticsVisitor from '../../models/analytics/AnalyticsVisitor.model.js';
import AnalyticsSession from '../../models/analytics/AnalyticsSession.model.js';
import AnalyticsPageView from '../../models/analytics/AnalyticsPageView.model.js';
import AnalyticsDailyStats from '../../models/analytics/AnalyticsDailyStats.model.js';
import AnalyticsEvent from '../../models/analytics/AnalyticsEvent.model.js';
import AnalyticsIpLocation from '../../models/analytics/AnalyticsIpLocation.model.js';
import {
  resolveGeoLocation,
  normalizePathname,
  utcDateString,
  utcHour,
  parseOSDetailsFromUA,
} from '../utils/analytics.utils.js';
import {
  resolveAttribution,
  toMarketingChannel,
} from '../../utils/analytics/acquisition.utils.js';
import { writeDerivedEvents } from './customEvents.processor.js';

const MAX_PAGE_LOCATION_LENGTH = 2048;

const safeCounterKey = (value, fallback = 'Unknown') =>
  String(value || fallback)
    .replace(/[.$]/g, (character) => (character === '.' ? '%2E' : '%24'))
    .split(String.fromCharCode(0))
    .join('%00')
    .slice(0, 200);

const upsertedEventsOf = (events, result) => {
  const upserted = result?.upsertedIds ?? result?.result?.upsertedIds;
  if (!upserted) return [];
  return Object.keys(upserted)
    .map((index) => events[Number(index)])
    .filter(Boolean);
};

export const processPageView = async (data, settle) => {
  const now = new Date();

  const cleanIp = String(data.ipAddress || '')
    .replace(/^::ffff:/, '')
    .trim();
  let geo = cleanIp ? await AnalyticsIpLocation.findOne({ ip: cleanIp }).lean() : null;
  if (!geo && cleanIp) {
    const resolvedGeo = await resolveGeoLocation(cleanIp);
    try {
      geo = await AnalyticsIpLocation.findOneAndUpdate(
        { ip: cleanIp },
        { $setOnInsert: { ...resolvedGeo, ip: cleanIp } },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
      ).lean();
    } catch (err) {
      if (err.code !== 11000) throw err;
      geo = await AnalyticsIpLocation.findOne({ ip: cleanIp }).lean();
    }
  }
  geo ||= await resolveGeoLocation(null);
  if (settle) return settle(expiresAt => persistPageView(data,geo,now,expiresAt));
  return recordAnalytics(data.domainId, 'analyticsPageviews', data.entryTime ?? now,
    expiresAt => persistPageView(data, geo, now, expiresAt));
};

async function persistPageView(data, geo, now, expiresAt) {
  const attribution = resolveAttribution({
    utm: data.utm,
    pageUrl: data.attributionLandingUrl || data.pageUrl,
    referrer: data.attributionReferrer || data.referrer,
  });
  const campaignData = attribution.campaignData;
  const channel = toMarketingChannel(attribution);
  const attributionReferrer = data.attributionReferrer || data.referrer || null;

  const entryTime = data.entryTime ? new Date(data.entryTime) : now;
  const exitTime = data.exitTime ? new Date(data.exitTime) : now;
  if (expiresAt && (!Number.isFinite(+exitTime) || exitTime < entryTime || +exitTime > +now + 300000)) {
    throw Object.assign(new Error('Invalid page times.'), { statusCode: 400 });
  }
  const pageUrl = normalizePathname(data.pageUrl);
  const pageViewId =
    data.pageViewId ||
    crypto
      .createHash('sha256')
      .update(
        [data.domainId, data.visitorId, data.sessionId, pageUrl, entryTime.getTime()].join('|')
      )
      .digest('hex');
  const date = utcDateString(exitTime);
  const hour = utcHour(exitTime);
  const timeOnPageSeconds = Number(data.timeOnPage || 0);
  const timeOnPageMs = Math.round(timeOnPageSeconds * 1000);
  const clickCount = Number(data.clicks || 0);
  const maxScroll = Number(data.maxScroll || 0);
  const parsedOS = parseOSDetailsFromUA(data.userAgent || '');
  const resolvedOsVersion = data.osVersion || parsedOS.osVersion || null;

  if (expiresAt) {
    const known = await AnalyticsPageView.findOne({ domainId: data.domainId, pageViewId })
      .select('visitorId sessionId pageUrl').lean();
    if (known && (known.visitorId !== data.visitorId || known.sessionId !== data.sessionId || known.pageUrl !== pageUrl)) {
      throw Object.assign(new Error('Conflicting pageview.'), { statusCode: 400 });
    }
  }
  const visitorResult = await AnalyticsVisitor.findOneAndUpdate(
    { domainId: data.domainId, visitorId: data.visitorId },
    {
      $setOnInsert: { firstSeenAt: exitTime },
      $max: { lastSeenAt: exitTime, ...(expiresAt && { expiresAt }) },
    },
    { upsert: true, returnDocument: 'after', includeResultMetadata: true }
  );
  const isNewVisitor = Boolean(visitorResult.lastErrorObject?.upserted);

  const sessionResult = await AnalyticsSession.findOneAndUpdate(
    { domainId: data.domainId, sessionId: data.sessionId },
    {
      $setOnInsert: {
        visitorId: data.visitorId,
        startTime: entryTime,
        expiresAt,
        ipAddress: data.ipAddress || null,
        userAgent: data.userAgent || '',
        device: data.device || 'Desktop',
        browser: data.browser || null,
        os: data.os || parsedOS.os,
        language: data.language || null,
        screenWidth: Number(data.screenW || 0),
        screenHeight: Number(data.screenH || 0),
        country: geo.country,
        countryCode: geo.countryCode || null,
        region: geo.region,
        city: geo.city,
        lat: geo.lat,
        lng: geo.lng,
        ipLocationProvider: geo.provider || null,
        ipLocationSource: geo.source || null,
        isp: geo.isp || null,
        ipType: geo.ipType || null,
        isVpn: Boolean(geo.isVpn),
        isTor: Boolean(geo.isTor),
        isProxy: Boolean(geo.isProxy),
        isDatacenter: Boolean(geo.isDatacenter),
        channel,
        referrer: attributionReferrer,
        campaignData: campaignData || {},
        chatNowSessionId: data.ChatNowsessionId || null,
      },
      $set: {
        lastActivity: exitTime,
        sessionEnded: false,
        osVersion: resolvedOsVersion,
        ...(data.interacted ? { interacted: true } : {}),
      },
      $max: {
        maxScroll,
      },
    },
    { upsert: true, returnDocument: 'after', includeResultMetadata: true }
  );
  const isNewSession = Boolean(sessionResult.lastErrorObject?.upserted);

  if (!isNewSession && channel !== 'Direct') {
    await AnalyticsSession.updateOne(
      {
        domainId: data.domainId,
        sessionId: data.sessionId,
        channel: 'Direct',
        $and: [
          {
            $or: [
              { 'campaignData.campaign_source': { $exists: false } },
              { 'campaignData.campaign_source': null },
              { 'campaignData.campaign_source': '' },
            ],
          },
          {
            $or: [{ referrer: { $exists: false } }, { referrer: null }, { referrer: '' }],
          },
        ],
      },
      { $set: { channel, referrer: attributionReferrer, campaignData } }
    );
  }

  let pageViewResult;
  const previousPageView = await AnalyticsPageView.findOne({
    domainId: data.domainId,
    pageViewId,
  })
    .select('timeOnPage clicks')
    .lean();
  try {
    pageViewResult = await AnalyticsPageView.updateOne(
      { domainId: data.domainId, pageViewId },
      {
        $setOnInsert: {
          pageViewId,
          expiresAt,
          sessionId: data.sessionId,
          pageUrl,
          entryTime,
          isExit: false,
          visitorId: data.visitorId,
          ...(data.pageTitle ? {} : { pageTitle: 'Unknown' }),
          referrer: data.referrer || null,
          ipAddress: data.ipAddress || null,
        },
        $set: {
          interacted: Boolean(data.interacted),
          ...(data.pageTitle ? { pageTitle: data.pageTitle } : {}),
        },
        $max: {
          exitTime,
          timeOnPage: timeOnPageSeconds,
          maxScroll,
          clicks: clickCount,
        },
      },
      { upsert: true }
    );
  } catch (err) {
    if (expiresAt || err.code !== 11000) throw err;
  }
  const isNewPageView = Boolean(pageViewResult?.upsertedCount);
  const previousTimeOnPageSeconds = Number(previousPageView?.timeOnPage || 0);
  const previousClickCount = Number(previousPageView?.clicks || 0);
  const timeOnPageDeltaMs = Math.max(0, timeOnPageMs - previousTimeOnPageSeconds * 1000);
  const clickCountDelta = Math.max(0, clickCount - previousClickCount);

  if (isNewPageView || timeOnPageDeltaMs > 0 || clickCountDelta > 0) {
    await AnalyticsSession.updateOne(
      { domainId: data.domainId, sessionId: data.sessionId },
      {
        $inc: {
          pageCount: isNewPageView ? 1 : 0,
          totalTimeMs: isNewPageView ? timeOnPageMs : timeOnPageDeltaMs,
          totalClicks: isNewPageView ? clickCount : clickCountDelta,
        },
        $max: { maxScroll },
        $set: {
          lastActivity: exitTime,
          sessionEnded: false,
          ...(data.interacted ? { interacted: true } : {}),
        },
      }
    );
  }

  if (isNewPageView) {
    await AnalyticsPageView.updateMany(
      { domainId: data.domainId, sessionId: data.sessionId, pageViewId: { $ne: pageViewId } },
      { $set: { isExit: false } }
    );
  }

  if (
    isNewPageView ||
    isNewSession ||
    isNewVisitor ||
    timeOnPageDeltaMs > 0 ||
    clickCountDelta > 0
  ) {
    const dailyUpdate = {
      ...(expiresAt && { $max: { expiresAt } }),
      $inc: {
        pageViews: isNewPageView ? 1 : 0,
        sessions: isNewSession ? 1 : 0,
        newVisitors: isNewVisitor ? 1 : 0,
        totalTimeMs: isNewPageView ? timeOnPageMs : timeOnPageDeltaMs,
        totalClicks: isNewPageView ? clickCount : clickCountDelta,
        [`byDevice.${safeCounterKey(data.device, 'Desktop')}`]: isNewSession ? 1 : 0,
        [`byBrowser.${safeCounterKey(data.browser)}`]: isNewSession ? 1 : 0,
        [`byOs.${safeCounterKey(data.os)}`]: isNewSession ? 1 : 0,
        [`byCountry.${safeCounterKey(geo.country)}`]: isNewSession ? 1 : 0,
        [`byCity.${safeCounterKey(geo.city)}`]: isNewSession ? 1 : 0,
        [`byChannel.${safeCounterKey(channel)}`]: isNewSession ? 1 : 0,
        [`byPage.${safeCounterKey(pageUrl, '/')}`]: isNewPageView ? 1 : 0,
      },
    };

    dailyUpdate.$inc[`byHour.${hour}`] = isNewSession ? 1 : 0;

    await AnalyticsDailyStats.updateOne({ domainId: data.domainId, date }, dailyUpdate, {
      upsert: true,
    });
  }

  // ─── Synthesize Legacy Events for Dashboard ────────────────────────────────
  const eventsToInsert = [];
  const baseEvent = {
    expiresAt,
    pageViewId,
    domainId: data.domainId,
    visitorId: data.visitorId,
    sessionId: data.sessionId,
    pageLocation: String(data.pageUrl || pageUrl).slice(0, MAX_PAGE_LOCATION_LENGTH),
    pagePath: pageUrl,
    pageTitle: data.pageTitle || null,
    pageReferrer: data.referrer || null,
    deviceInfo: {
      deviceType: data.device || 'Desktop',
      browser: data.browser || null,
      screenWidth: Number(data.screenW || 0),
      screenHeight: Number(data.screenH || 0),
      system: data.os || null,
      language: data.language || null,
    },
    channel,
  };

  if (isNewVisitor) {
    eventsToInsert.push({
      ...baseEvent,
      eventKey: `visitor:${data.visitorId}:first_visit`,
      eventId: crypto.randomUUID(),
      eventType: 'first_visit',
      eventName: 'first_visit',
      timestamp: entryTime,
    });
  }
  if (isNewSession) {
    eventsToInsert.push({
      ...baseEvent,
      eventKey: `session:${data.sessionId}:session_start`,
      eventId: crypto.randomUUID(),
      eventType: 'session_start',
      eventName: 'session_start',
      timestamp: entryTime,
    });
  }

  if (isNewPageView) {
    eventsToInsert.push({
      ...baseEvent,
      eventKey: `pageview:${pageViewId}:page_view`,
      eventId: crypto.randomUUID(),
      eventType: 'page_view',
      eventName: 'page_view',
      timestamp: entryTime,
    });
  }

  if (isNewPageView && maxScroll > 0) {
    eventsToInsert.push({
      ...baseEvent,
      eventKey: `pageview:${pageViewId}:scroll`,
      eventId: crypto.randomUUID(),
      eventType: 'scroll',
      eventName: 'scroll',
      timestamp: exitTime,
      scrollDepth: maxScroll,
    });
  }
  if (isNewPageView && data.interacted) {
    eventsToInsert.push({
      ...baseEvent,
      eventKey: `pageview:${pageViewId}:user_engagement`,
      eventId: crypto.randomUUID(),
      eventType: 'user_engagement',
      eventName: 'user_engagement',
      timestamp: exitTime,
      userEngagement: { interacted: true },
    });
  }

  if (eventsToInsert.length > 0) {
    let insertedEvents = eventsToInsert;
    try {
      const result = await AnalyticsEvent.bulkWrite(
        eventsToInsert.map((event) => ({
          updateOne: {
            filter: { domainId: event.domainId, eventKey: event.eventKey },
            update: { $setOnInsert: event },
            upsert: true,
          },
        })),
        { ordered: false }
      );
      insertedEvents = upsertedEventsOf(eventsToInsert, result);
    } catch (err) {
      if (expiresAt) throw err;
      insertedEvents = upsertedEventsOf(eventsToInsert, err.result);
      if (err.code !== 11000) {
        console.error(`[analytics-worker] Failed to upsert synthesized events: ${err.message}`);
      }
    }
    await writeDerivedEvents(data.domainId, insertedEvents);
  }

  if (process.env.LOG_LEVEL === 'debug') {
    process.stdout.write(
      `[analytics-worker] Processed: domain=${data.domainId} visitor=${data.visitorId}` +
        ` session=${data.sessionId} page=${pageUrl}` +
        ` newVisitor=${isNewVisitor} newSession=${isNewSession} newPageView=${isNewPageView}\n`
    );
  }

  return { inserted: isNewPageView, isNewVisitor, isNewSession, isNewPageView };
};

export const closeInactiveSessions = async () => {
  const cutoff = new Date(Date.now() - 30 * 60 * 1000);
  const inactiveQuery = {
    sessionEnded: false,
    lastActivity: { $lt: cutoff, $ne: null },
  };
  const inactiveSessions = await AnalyticsSession.find(inactiveQuery)
    .select('_id domainId sessionId startTime lastActivity pageCount interacted expiresAt')
    .lean();

  if (inactiveSessions.length === 0) return;

  const closedSessions = (
    await Promise.all(
      inactiveSessions.map(async (session) => {
        const closed = await AnalyticsSession.findOneAndUpdate(
          { _id: session._id, sessionEnded: false },
          { $set: { sessionEnded: true, endTime: session.lastActivity } },
          { returnDocument: 'after' }
        ).lean();
        if (!closed) return null;

        await AnalyticsPageView.findOneAndUpdate(
          { domainId: session.domainId, sessionId: session.sessionId },
          { $set: { isExit: true } },
          { sort: { entryTime: -1, _id: -1 } }
        );
        return session;
      })
    )
  ).filter(Boolean);

  const bounceCounts = new Map();
  for (const session of closedSessions) {
    const isBounce = Number(session.pageCount || 0) <= 1 && !session.interacted;
    if (!isBounce || !session.startTime) continue;
    const date = utcDateString(session.startTime);
    const key = `${session.domainId}|${date}`;
    bounceCounts.set(key, {
      domainId: session.domainId,
      date,
      expiresAt: session.expiresAt,
      count: (bounceCounts.get(key)?.count || 0) + 1,
    });
  }

  if (bounceCounts.size > 0) {
    await AnalyticsDailyStats.bulkWrite(
      Array.from(bounceCounts.values()).map(({ domainId, date, count, expiresAt }) => ({
        updateOne: {
          filter: { domainId, date },
          update: { $inc: { bounces: count }, ...(expiresAt && { $max: { expiresAt } }) },
          upsert: true,
        },
      }))
    );
  }

  if (closedSessions.length > 0) {
    process.stdout.write(
      `[analytics-worker] Closed ${closedSessions.length} inactive sessions` +
        ` and recorded ${Array.from(bounceCounts.values()).reduce((sum, row) => sum + row.count, 0)} bounces\n`
    );
  }
};
