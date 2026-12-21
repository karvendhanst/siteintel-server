import { ApiError } from '../common/errors/ApiError.js';

export const ANALYTICS_SECTIONS = Object.freeze({
  plan: ['view'],
  marketing_reports: ['view'],
  social_reports: ['view'],
  seo_reports: ['view', 'update'],
  website_analytics: ['view', 'create', 'update', 'delete'],
  site_audit: ['view', 'create', 'delete'],
  ai_visibility: ['view', 'create', 'update', 'delete'],
  content_trends: ['view', 'create', 'update', 'delete'],
});

export const PERMISSION_DENIED_CODE = 'ANALYTICS_PERMISSION_DENIED';

const normalize = (privilege) => ({
  sections: Object.fromEntries(
    Object.entries(ANALYTICS_SECTIONS).map(([section, actions]) => [
      section,
      Object.fromEntries(
        actions.map((action) => [
          action,
          privilege?.analytics_reports?.[section]?.[action] === true,
        ])
      ),
    ])
  ),
  manageConnections: privilege?.connections?.manage_connections === true,
});

const OWNER_PERMISSIONS = Object.freeze({
  superAdmin: false,
  sections: Object.fromEntries(
    Object.entries(ANALYTICS_SECTIONS).map(([section, actions]) => [
      section,
      Object.fromEntries(actions.map((action) => [action, ['website_analytics','site_audit'].includes(section)])),
    ])
  ),
  manageConnections: false,
});

export const loadAnalyticsPermissions = async (user) =>
  user?._id ? OWNER_PERMISSIONS : normalize(null);

export const hasAnalyticsPermission = (permissions, section, action = 'view') => {
  if (permissions?.superAdmin) return true;
  const granted = permissions?.sections?.[section];
  if (!granted?.[action]) return false;
  return action === 'view' || granted.view === true;
};

export const analyticsPermissionError = (section, action) =>
  new ApiError(403, 'You do not have permission to perform this action', [
    { code: PERMISSION_DENIED_CODE, section, action },
  ]);

export const requireAnalyticsPermission = (section, action = 'view', options = {}) => {
  const pairs = Array.isArray(section) ? section : [[section, action]];
  const opts = Array.isArray(section) && typeof action === 'object' ? action : options;

  return async (req, _res, next) => {
    try {
      const permissions = await loadAnalyticsPermissions(req.userData);
      req.analyticsPermissions = permissions;

      const allowed =
        pairs.some(([s, a]) => hasAnalyticsPermission(permissions, s, a)) ||
        (opts.orManageConnections === true && permissions.manageConnections === true);

      if (!allowed) return next(analyticsPermissionError(pairs[0][0], pairs[0][1]));
      return next();
    } catch (error) {
      console.error('[analytics-server] Permission check failed:', error.message);
      return next(ApiError.serviceUnavailable('Unable to verify permissions'));
    }
  };
};

export default requireAnalyticsPermission;
