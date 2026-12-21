import mongoose, { Types } from 'mongoose';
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

const PRIVILEGE_COLLECTION = 'profile_previleges';

const isSuperAdmin = (userData) =>
  userData?.isSuperAdmin === true ||
  (userData?.profile?.auth_name || userData?.role) === 'super_admin';

const toObjectId = (value) => {
  const id = value?._id || value;
  return id && Types.ObjectId.isValid(String(id)) ? new Types.ObjectId(String(id)) : null;
};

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

const ALL_GRANTED = Object.freeze({
  superAdmin: true,
  sections: Object.fromEntries(
    Object.entries(ANALYTICS_SECTIONS).map(([section, actions]) => [
      section,
      Object.fromEntries(actions.map((action) => [action, true])),
    ])
  ),
  manageConnections: true,
});

const findAdminPrivilege = async (profileId, workspaceId) => {
  const collection = mongoose.connection.collection(PRIVILEGE_COLLECTION);
  const projection = { analytics_reports: 1, connections: 1 };
  const base = { productname: 'admin', profileId, productId: null };

  if (workspaceId) {
    const own = await collection.findOne({ ...base, workspaceId }, { projection });
    if (own) return own;
  }
  return collection.findOne({ ...base, workspaceId: null }, { projection });
};

export const loadAnalyticsPermissions = async (userData) => {
  if (isSuperAdmin(userData)) return ALL_GRANTED;

  const profileId = toObjectId(userData?.profile);
  const workspaceId = toObjectId(userData?.workspaceId || userData?.workspace?._id);
  if (!profileId) return { superAdmin: false, ...normalize(null) };

  return { superAdmin: false, ...normalize(await findAdminPrivilege(profileId, workspaceId)) };
};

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
