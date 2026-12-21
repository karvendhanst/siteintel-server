import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { asyncHandler } from '../../../common/errors/asyncHandler.js';
import { TrackingService } from '../services/tracking.service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TRACKER_PATH = path.resolve(__dirname, '../../../public/analytics/custom-tracker.js');

// The tracker script loaded by customer websites.
export const getTrackerScript = asyncHandler(async (_req, res) => {
  res.type('application/javascript');
  return res.sendFile(TRACKER_PATH);
});

export const getTrackingScript = asyncHandler(async (req, res) => {
  const data = await TrackingService.getTrackingScript(req, req.params.domainId);
  return res.status(200).json({ success: true, data });
});

export const rotateTrackingKey = asyncHandler(async (req, res) => {
  const data = await TrackingService.rotateTrackingKey(req, req.params.domainId);
  return res.status(200).json({ success: true, data });
});
