import express from 'express';
import isAuth from '../../../middleware/auth.middleware.js';
import {
  exportBreakdown,
  getAiReferrals,
  getBotTraffic,
  getBreakdown,
  getContext,
  getConversionBreakdown,
  getCtaClicks,
  getRealtime,
  getSummary,
  getTimeseries,
  getVisitors,
} from '../controllers/webAnalytics.controller.js';
import {
  deleteConversion,
  getConversions,
  getDefinitions,
  getEventCatalog,
  getEventParams,
  getParamValues,
  patchConversion,
  postConversion,
  postDefinition,
  postDefinitionPreview,
  putDefinition,
  removeDefinition,
} from '../controllers/webEvents.controller.js';

const router = express.Router();

router.use(isAuth);

router.get('/context', getContext);
router.get('/summary', getSummary);
router.get('/timeseries', getTimeseries);
router.get('/breakdown', getBreakdown);
router.get('/breakdown/export', exportBreakdown);
router.get('/realtime', getRealtime);
router.get('/visitors', getVisitors);
router.get('/cta-clicks', getCtaClicks);
router.get('/bot-traffic', getBotTraffic);
router.get('/ai-referrals', getAiReferrals);
router.get('/conversions/breakdown', getConversionBreakdown);

router.get('/events/:domainId/catalog', getEventCatalog);
router.get('/events/:domainId/params', getEventParams);
router.get('/events/:domainId/param-values', getParamValues);
router.get('/events/:domainId/definitions', getDefinitions);
router.post('/events/:domainId/definitions', postDefinition);
router.post('/events/:domainId/definitions/preview', postDefinitionPreview);
router.put('/events/:domainId/definitions/:id', putDefinition);
router.delete('/events/:domainId/definitions/:id', removeDefinition);
router.get('/events/:domainId/conversions', getConversions);
router.post('/events/:domainId/conversions', postConversion);
router.patch('/events/:domainId/conversions/:eventName', patchConversion);
router.delete('/events/:domainId/conversions/:eventName', deleteConversion);

export default router;
