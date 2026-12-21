const badRequest = (message) => {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
};

const isUuid = (value) =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

const assertBoundedString = (value, name, maxLength) => {
  if (value != null && (typeof value !== 'string' || value.length > maxLength)) {
    throw badRequest(`${name} is invalid`);
  }
};

const assertFiniteNumber = (value, name, min, max) => {
  if (value == null || value === '') return;
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) {
    throw badRequest(`${name} is invalid`);
  }
};

export const validateTrackingPayload = (req, _res, next) => {
  try {
    if (!req.params.domainId) {
      throw badRequest('domainId is required');
    }

    if (!req.body?.siteLocation) {
      throw badRequest('siteLocation is required');
    }

    assertBoundedString(req.body.siteLocation, 'siteLocation', 2048);
    assertBoundedString(req.body.trackingKey, 'trackingKey', 128);
    assertFiniteNumber(req.body.timeSpent, 'timeSpent', 0, 86400);
    assertFiniteNumber(req.body.scrollDepth, 'scrollDepth', 0, 100);
    assertFiniteNumber(req.body.clickCount, 'clickCount', 0, 1000000);

    next();
  } catch (error) {
    next(error);
  }
};

export const validateEventPayload = (req, _res, next) => {
  try {
    if (!req.params.domainId) {
      throw badRequest('domainId is required');
    }

    if (!req.body?.eventType) {
      throw badRequest('eventType is required');
    }
    assertBoundedString(req.body.trackingKey, 'trackingKey', 128);

    if (req.body.eventId != null && !isUuid(req.body.eventId)) {
      throw badRequest('eventId must be a UUID');
    }
    assertBoundedString(req.body.eventName, 'eventName', 120);
    assertBoundedString(req.body.pageLocation, 'pageLocation', 2048);
    assertBoundedString(req.body.pageReferrer, 'pageReferrer', 2048);
    assertBoundedString(req.body.pagePath, 'pagePath', 2048);
    assertBoundedString(req.body.pageTitle, 'pageTitle', 512);
    if (req.body.params != null) {
      const { params } = req.body;
      if (typeof params !== 'object' || Array.isArray(params) || Object.keys(params).length > 50) {
        throw badRequest('params is invalid');
      }
    }
    if (req.body.timestamp != null) {
      const timestamp = new Date(req.body.timestamp);
      if (Number.isNaN(timestamp.getTime()) || timestamp.getTime() > Date.now() + 5 * 60 * 1000) {
        throw badRequest('timestamp is invalid');
      }
    }

    next();
  } catch (error) {
    next(error);
  }
};

// Validates the new unified beacon payload from tracker v2
export const validateIngestPayload = (req, _res, next) => {
  try {
    if (!req.params.domainId) {
      throw badRequest('domainId is required');
    }

    if (!req.body?.visitorId) {
      throw badRequest('visitorId is required');
    }

    if (!req.body?.sessionId) {
      throw badRequest('sessionId is required');
    }

    if (!req.body?.pageUrl) {
      throw badRequest('pageUrl is required');
    }

    if (!isUuid(req.body.visitorId) || !isUuid(req.body.sessionId)) {
      throw badRequest('visitorId and sessionId must be UUIDs');
    }
    if (req.body.pageViewId != null && !isUuid(req.body.pageViewId)) {
      throw badRequest('pageViewId must be a UUID');
    }
    assertBoundedString(req.body.pageUrl, 'pageUrl', 2048);
    assertBoundedString(req.body.pageTitle, 'pageTitle', 512);
    assertBoundedString(req.body.attributionReferrer, 'attributionReferrer', 2048);
    assertBoundedString(req.body.attributionLandingUrl, 'attributionLandingUrl', 2048);
    if (req.body.utm != null) {
      if (typeof req.body.utm !== 'object' || Array.isArray(req.body.utm)) {
        throw badRequest('utm is invalid');
      }
      for (const field of [
        'utm_id',
        'utm_source',
        'utm_medium',
        'utm_campaign',
        'utm_term',
        'utm_content',
      ]) {
        assertBoundedString(req.body.utm[field], `utm.${field}`, 256);
      }
    }
    assertFiniteNumber(req.body.maxScroll, 'maxScroll', 0, 100);
    assertFiniteNumber(req.body.clicks, 'clicks', 0, 1000000);
    assertFiniteNumber(req.body.timeOnPage, 'timeOnPage', 0, 86400);

    next();
  } catch (error) {
    next(error);
  }
};
