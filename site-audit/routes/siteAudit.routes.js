import express from 'express';
import isAuth from '../../middleware/auth.middleware.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import * as ctrl from '../controllers/siteAudit.controller.js';

const router = express.Router();

// Public metadata
router.get('/issue-types', asyncHandler(ctrl.getIssueTypes));
router.get('/limits', asyncHandler(ctrl.getLimits));

// All workspace audit endpoints require unified SiteIntel session authentication
router.use(isAuth);

// Audit list & creation
router.get('/audits', asyncHandler(ctrl.listAudits));
router.get('/audits/events', asyncHandler(ctrl.streamAllAuditEvents));
router.post('/audits', asyncHandler(ctrl.createAudit));

// Single-audit read
router.get('/audits/:auditId', asyncHandler(ctrl.getAudit));
router.get('/audits/:auditId/events', asyncHandler(ctrl.streamAuditEvents));
router.get('/audits/:auditId/summary', asyncHandler(ctrl.getAuditSummary));
router.get('/audits/:auditId/progress', asyncHandler(ctrl.getAuditProgress));
router.get('/audits/:auditId/page-map', asyncHandler(ctrl.getPageMap));

// Issues
router.get('/audits/:auditId/issues', asyncHandler(ctrl.listIssues));
router.get('/audits/:auditId/issues.csv', asyncHandler(ctrl.downloadIssuesCsv));

// Pages
router.get('/audits/:auditId/pages', asyncHandler(ctrl.listPages));
router.get('/audits/:auditId/pages/:pageId', asyncHandler(ctrl.getPage));

// Lighthouse
router.get('/audits/:auditId/lighthouse', asyncHandler(ctrl.listLighthouse));
router.get('/audits/:auditId/lighthouse/:runId', asyncHandler(ctrl.getLighthouseRun));
router.get(
  '/audits/:auditId/lighthouse/:runId/screenshots',
  asyncHandler(ctrl.getLighthouseScreenshots)
);
router.get(
  '/audits/:auditId/lighthouse/:runId/report.:format',
  asyncHandler(ctrl.getLighthouseReport)
);

// Crawlability
router.get('/audits/:auditId/crawlability', asyncHandler(ctrl.getCrawlability));

// Lifecycle
router.post('/audits/:auditId/cancel', asyncHandler(ctrl.cancelAudit));
router.delete('/audits/:auditId', asyncHandler(ctrl.deleteAudit));

export default router;
