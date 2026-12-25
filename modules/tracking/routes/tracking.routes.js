import { confirmSetup } from '../../billing/services/trials.js';
import express from 'express';
import isAuth from '../../../middleware/auth.middleware.js';
import {
  rateLimitAnalytics,
  requireTrackingKey,
  requireVerifiedDomain,
} from '../../../middleware/analyticsPublic.middleware.js';
import {
  validateEventPayload,
  validateIngestPayload,
} from '../../../validations/analytics/analytics.validation.js';
import {
  getTrackerScript,
  getTrackingScript,
  rotateTrackingKey,
} from '../controllers/tracker.controller.js';
import {
  ingestBatch,
  ingestBeacon,
  trackEvent,
  trackPresence,
} from '../controllers/ingest.controller.js';
import {
  disableKeyEvent,
  listKeyEvents,
  upsertKeyEvent,
} from '../controllers/keyEvents.controller.js';

const router = express.Router();

// Public: tracker script and beacons (requires valid trackingKey + verified domain)
router.get('/custom-tracker.js', getTrackerScript);
router.post('/batch/:domainId',rateLimitAnalytics,requireTrackingKey,requireVerifiedDomain,ingestBatch);
router.post('/setup/:domainId', rateLimitAnalytics, requireTrackingKey, requireVerifiedDomain, confirmSetup);
router.post(
  '/ingest/:domainId',
  rateLimitAnalytics,
  requireTrackingKey,
  requireVerifiedDomain,
  validateIngestPayload,
  ingestBeacon
);
router.post(
  '/event/events/:domainId',
  rateLimitAnalytics,
  requireTrackingKey,
  requireVerifiedDomain,
  validateEventPayload,
  trackEvent
);
router.post(
  '/presence/:domainId',
  rateLimitAnalytics,
  requireTrackingKey,
  requireVerifiedDomain,
  trackPresence
);

// Signed in: tracking code and key events
router.get('/website/:domainId/tracking-script', isAuth, getTrackingScript);
router.post('/website/:domainId/tracking-key/rotate', isAuth, rotateTrackingKey);
router.get('/website/key-events', isAuth, listKeyEvents);
router.post('/website/key-events', isAuth, upsertKeyEvent);
router.patch('/website/key-events/:eventName', isAuth, disableKeyEvent);

export default router;
