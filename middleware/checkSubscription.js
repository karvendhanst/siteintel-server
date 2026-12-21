import mongoose from 'mongoose';
import { redisClient } from '../config/redis.js';

const POS_TTL_MS = 120_000;
const NEG_TTL_MS = 20_000;
const REDIS_MS = 1000;
const DB_MS = 1500;
const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;

const MATCH_MODE = 'all';

const PRIORITY = {
  active: 7,
  pending_cancel: 6,
  trial: 5,
  grace_period: 4,
  processing: 3,
  past_due: 2,
  suspended: 2,
  data_retention: 2,
  expired: 1,
  cancelled: 1,
  terminated: 1,
};

const BLOCKED_USER_STATUS = new Set([
  'invited',
  'inactive',
  'suspend',
  'suspended',
  'deleted',
  'deletion_in_progress',
  'pending_deletion',
  'archiving',
  'disabled',
]);

const BLOCKED_DEL_STATUS = new Set([
  'DELETION_IN_PROGRESS',
  'PENDING_DELETION',
  'ARCHIVING',
  'COMPLETED',
]);

const LUA_SET = `
if (redis.call('GET', KEYS[2]) or '0') == ARGV[2]
  and (redis.call('GET', KEYS[3]) or '0') == ARGV[3]
  and (redis.call('GET', KEYS[4]) or '0') == ARGV[4] then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', tonumber(ARGV[5]))
  if KEYS[5] and KEYS[5] ~= '' then
    redis.call('SADD', KEYS[5], KEYS[1])
    redis.call('EXPIRE', KEYS[5], tonumber(ARGV[6]))
  end
  if KEYS[6] and KEYS[6] ~= '' then
    redis.call('SADD', KEYS[6], KEYS[1])
    redis.call('EXPIRE', KEYS[6], tonumber(ARGV[6]))
  end
  return 1
end
return 0`;

const norm = (v) =>
  String(v || '')
    .trim()
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .replace(/^nde[\s_-]+/, '')
    .replace(/[\s_-]+/g, '');

const toOid = (v) =>
  v instanceof mongoose.Types.ObjectId
    ? v
    : mongoose.Types.ObjectId.isValid(String(v || ''))
      ? new mongoose.Types.ObjectId(String(v))
      : null;

const toDate = (v) => {
  const d = v ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

const timeout = (p, ms) => {
  let t;
  return Promise.race([
    Promise.resolve().then(() => p),
    new Promise((_, rej) => {
      t = setTimeout(() => rej(new Error('timeout')), ms);
    }),
  ]).finally(() => clearTimeout(t));
};

const score = (d) => (!d ? -1 : (d.allowed ? 100 : 0) + (PRIORITY[d.effectiveStatus] || 0));

const deny = (res, status, code, message) =>
  res.status(status).json({ success: false, code, message });

const getTargets = () => {
  const raw = String(process.env.NDE_WEBSITE_ANALYTICS_PRODUCT_ID || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return raw;
};

async function getReadyRedis() {
  const redis = redisClient;
  if (!redis || typeof redis.get !== 'function') return null;
  if (redis.status === 'wait') {
    await timeout(redis.connect(), REDIS_MS);
  } else if (redis.status === 'connecting' || redis.status === 'connect') {
    await timeout(
      new Promise((resolve) => {
        const done = () => {
          redis.removeListener('ready', done);
          redis.removeListener('error', done);
          redis.removeListener('close', done);
          redis.removeListener('end', done);
          resolve();
        };
        redis.once('ready', done);
        redis.once('error', done);
        redis.once('close', done);
        redis.once('end', done);
      }),
      REDIS_MS
    );
  }
  return redis.status === 'ready' ? redis : null;
}

function evalLifecycle(sub, now) {
  const s = String(sub?.status || '')
    .trim()
    .toLowerCase();
  const isTrial = s === 'trial' || s === 'trialing';
  const end =
    (isTrial && toDate(sub?.trialEndsAt)) ||
    toDate(sub?.endDate) ||
    toDate(sub?.currentPeriodEnd) ||
    toDate(sub?.trialEndsAt);
  const grace = toDate(sub?.planSnapShot?.graceEndsAt || sub?.graceEndsAt);
  const retention = toDate(sub?.planSnapShot?.dataRetentionEndsAt || sub?.dataRetentionEndsAt);
  const cancelledAt = toDate(sub?.cancelledAt);
  const dates = { end, grace, retention };

  if (s === 'terminated' || s === 'cancelled') {
    return {
      allowed: false,
      httpStatus: 410,
      effectiveStatus: s,
      code: s === 'terminated' ? 'SUBSCRIPTION_TERMINATED' : 'SUBSCRIPTION_CANCELLED',
      reason: `Workspace subscription has been ${s}.`,
      ...dates,
    };
  }

  if (s === 'processing') {
    return {
      allowed: false,
      httpStatus: 409,
      effectiveStatus: s,
      code: 'SUBSCRIPTION_PROCESSING',
      reason: 'Subscription activation is still processing.',
      ...dates,
    };
  }

  if (['suspended', 'past_due', 'data_retention', 'expired'].includes(s)) {
    return {
      allowed: false,
      httpStatus: 402,
      effectiveStatus: s,
      code: `SUBSCRIPTION_${s.toUpperCase()}`,
      reason: `Subscription is ${s.replace('_', ' ')}. Please renew.`,
      ...dates,
    };
  }

  if (s === 'pending_cancel') {
    const ended = (cancelledAt && cancelledAt <= now) || (end && end <= now);
    return ended
      ? {
          allowed: false,
          httpStatus: 410,
          effectiveStatus: 'cancelled',
          code: 'SUBSCRIPTION_CANCELLED',
          reason: 'Subscription cancellation period has ended.',
          ...dates,
        }
      : { allowed: true, httpStatus: 200, effectiveStatus: 'pending_cancel', ...dates };
  }

  if (s === 'grace_period') {
    const deadline = grace || end;
    if (deadline && deadline > now) {
      return { allowed: true, httpStatus: 200, effectiveStatus: 'grace_period', ...dates };
    }
    if (retention && retention > now) {
      return {
        allowed: false,
        httpStatus: 402,
        effectiveStatus: 'data_retention',
        code: 'SUBSCRIPTION_DATA_RETENTION',
        reason: 'Grace period ended; subscription is in data retention.',
        ...dates,
      };
    }
    return {
      allowed: false,
      httpStatus: 402,
      effectiveStatus: 'expired',
      code: 'SUBSCRIPTION_EXPIRED',
      reason: 'Grace period has ended. Please renew.',
      ...dates,
    };
  }

  if (s === 'active' || isTrial) {
    if (!end || end > now) {
      return {
        allowed: true,
        httpStatus: 200,
        effectiveStatus: s === 'active' ? 'active' : 'trial',
        ...dates,
      };
    }
    if (grace && grace > now) {
      return { allowed: true, httpStatus: 200, effectiveStatus: 'grace_period', ...dates };
    }
    if (retention && retention > now) {
      return {
        allowed: false,
        httpStatus: 402,
        effectiveStatus: 'data_retention',
        code: 'SUBSCRIPTION_DATA_RETENTION',
        reason: 'Subscription is in data retention.',
        ...dates,
      };
    }
    return {
      allowed: false,
      httpStatus: 402,
      effectiveStatus: 'expired',
      code: 'SUBSCRIPTION_EXPIRED',
      reason: 'Subscription has expired. Please renew.',
      ...dates,
    };
  }

  return {
    allowed: false,
    httpStatus: 403,
    effectiveStatus: 'expired',
    code: 'UNSUPPORTED_SUBSCRIPTION_STATUS',
    reason: `Unsupported subscription status '${s}'.`,
    ...dates,
  };
}

function isRestricted(targetKeys, userSubs, groups, ouChain) {
  const keys = Array.from(targetKeys);
  const hasDisabled = (docs) => {
    const set = new Set(docs.flatMap((d) => (d?.disabled_apps || []).map(norm)));
    return keys.some((k) => set.has(k));
  };
  return hasDisabled(userSubs) || hasDisabled(groups) || hasDisabled(ouChain);
}

const checkSubscription = async (req, res, next) => {
  try {
    const workspaceId = req.userData?.workspaceId || req.user?.workspaceId;
    const userId = req.userData?.userId || req.user?.userId;
    const rawTargets = getTargets();

    if (!rawTargets.length) {
      return deny(res, 500, 'PRODUCT_IDS_NOT_CONFIGURED', 'Subscription product is not configured');
    }

    if (!workspaceId || !userId) {
      return deny(res, 401, 'UNAUTHORIZED_CONTEXT', 'Unauthorized: workspace or user missing');
    }

    const wsId = toOid(workspaceId);
    const uId = toOid(userId);
    if (!wsId || !uId) {
      return deny(res, 401, 'INVALID_CONTEXT', 'Unauthorized: invalid workspace or user ID');
    }

    const db = mongoose.connection?.db;
    if (!db) {
      return deny(res, 503, 'DB_UNAVAILABLE', 'Database connection is unavailable');
    }

    const wsStr = String(wsId);
    const uStr = String(uId);
    const cacheTag = [...rawTargets].sort().map(norm).join('_');
    let redis = null;
    let cache = null;

    // 1. Redis versioned cache lookup
    try {
      redis = await getReadyRedis();
      if (redis) {
        const keys = [
          `subscription:ver:ws:${wsStr}`,
          `subscription:ver:user:${uStr}`,
          'subscription:ver:catalog',
        ];
        const vals = await timeout(redis.mget(...keys), REDIS_MS);
        const v = {
          ws: String(vals?.[0] || '0'),
          user: String(vals?.[1] || '0'),
          catalog: String(vals?.[2] || '0'),
        };
        const key = `subscription:access:${wsStr}:${uStr}:user__${MATCH_MODE}__${cacheTag}:${v.ws}:${v.user}:${v.catalog}`;
        cache = { key, keys, v };

        const raw = await timeout(redis.get(key), REDIS_MS);
        if (raw) {
          const env = JSON.parse(raw);
          if (
            env?.ws === wsStr &&
            env?.user === uStr &&
            env?.logicalExpiresAtMs > Date.now() &&
            (!env.nextExpiry || Date.now() < env.nextExpiry)
          ) {
            req.subscription = env.decision.subscription || null;
            req.subscriptionId = env.decision.subscriptionId || null;
            if (!env.decision.allowed) {
              return deny(
                res,
                env.decision.httpStatus || 403,
                env.decision.code || 'ACCESS_DENIED',
                env.decision.reason || 'Access denied.'
              );
            }
            return next();
          }
        }
      }
    } catch (err) {
      console.warn('[analytics-server][checkSubscription] Redis read skipped:', err.message);
      cache = null;
    }

    // 2. MongoDB evaluation
    const now = new Date();
    const [products, wsSubs, userSubs, userDoc, members] = await Promise.all([
      db
        .collection('admin_products')
        .find({ isDeleted: { $ne: true } }, { maxTimeMS: DB_MS })
        .toArray(),
      db
        .collection('admin_subscriptions')
        .find({ workspaceId: wsId }, { sort: { createdAt: -1 }, maxTimeMS: DB_MS })
        .toArray(),
      db
        .collection('user_subscriptions')
        .find({ workspace: wsId, user: uId }, { maxTimeMS: DB_MS })
        .toArray(),
      db.collection('users').findOne(
        { _id: uId, workspace: wsId },
        {
          projection: {
            organizationalId: 1,
            status: 1,
            deletionStatus: 1,
            deletedAt: 1,
            isDeleted: 1,
            deleted: 1,
          },
          maxTimeMS: DB_MS,
        }
      ),
      db
        .collection('groupmembers')
        .find(
          { workspace_id: wsId, userId: uId, type: 'user' },
          { projection: { groupId: 1 }, maxTimeMS: DB_MS }
        )
        .toArray(),
    ]);

    const prodMap = new Map(products.map((p) => [String(p._id), p]));
    let nextExpiry = null;
    const subMap = new Map();
    for (const s of wsSubs) {
      const life = evalLifecycle(s, now);
      for (const dt of [life.end, life.grace, life.retention]) {
        if (dt && dt.getTime() > now.getTime() && (!nextExpiry || dt.getTime() < nextExpiry)) {
          nextExpiry = dt.getTime();
        }
      }
      subMap.set(String(s._id), { sub: s, life });
    }

    const userBlocked =
      !userDoc ||
      userDoc.isDeleted === true ||
      userDoc.deleted === true ||
      Boolean(userDoc.deletedAt) ||
      BLOCKED_DEL_STATUS.has(String(userDoc.deletionStatus || '')) ||
      BLOCKED_USER_STATUS.has(
        String(userDoc.status || '')
          .trim()
          .toLowerCase()
      );

    let decision;
    if (userBlocked) {
      decision = {
        allowed: false,
        httpStatus: 403,
        code: 'USER_ACCOUNT_BLOCKED',
        reason: 'User account is missing, suspended, or inactive.',
      };
    } else {
      const gIds = members.map((m) => toOid(m.groupId)).filter(Boolean);
      const ouId = toOid(userDoc.organizationalId);
      const [groups, ouAgg] = await Promise.all([
        gIds.length
          ? db
              .collection('groups')
              .find({ _id: { $in: gIds }, workspace_id: wsId }, { maxTimeMS: DB_MS })
              .toArray()
          : [],
        ouId
          ? db
              .collection('organizational_units')
              .aggregate(
                [
                  { $match: { _id: ouId, workspace_id: wsId } },
                  {
                    $graphLookup: {
                      from: 'organizational_units',
                      startWith: '$parentOrgUnitId',
                      connectFromField: 'parentOrgUnitId',
                      connectToField: '_id',
                      as: 'anc',
                      maxDepth: 30,
                      restrictSearchWithMatch: { workspace_id: wsId },
                    },
                  },
                ],
                { maxTimeMS: DB_MS }
              )
              .toArray()
          : [],
      ]);

      const ouChain = [];
      if (ouAgg[0]) {
        const byId = new Map([
          [String(ouAgg[0]._id), ouAgg[0]],
          ...(ouAgg[0].anc || []).map((a) => [String(a._id), a]),
        ]);
        for (
          let cur = ouId, seen = new Set();
          cur && !seen.has(String(cur)) && ouChain.length < 32;
        ) {
          seen.add(String(cur));
          const doc = byId.get(String(cur));
          if (!doc) break;
          ouChain.push(doc);
          cur = toOid(doc.parentOrgUnitId);
        }
      }

      const perProductResults = [];
      for (const target of rawTargets) {
        const targetIds = OBJECT_ID_RE.test(target)
          ? [target.toLowerCase()]
          : products
              .filter((p) =>
                [p.product_name, ...(p.prod_purchase_page_keys || [])]
                  .map(norm)
                  .includes(norm(target))
              )
              .map((p) => String(p._id));
        const matchedProds = targetIds.map((id) => prodMap.get(id)).filter(Boolean);
        const isInactive =
          !targetIds.length ||
          (matchedProds.length > 0 && matchedProds.every((p) => p.isActive === false));

        if (isInactive) {
          perProductResults.push({
            allowed: false,
            httpStatus: 403,
            code: 'PRODUCT_INACTIVE',
            reason: `Product ${target} is inactive or not found.`,
          });
          continue;
        }

        const targetKeys = new Set(
          [
            norm(target),
            ...targetIds,
            ...matchedProds.flatMap((p) =>
              [p.product_name, ...(p.prod_purchase_page_keys || [])].map(norm)
            ),
          ].filter(Boolean)
        );

        if (isRestricted(targetKeys, userSubs, groups, ouChain)) {
          perProductResults.push({
            allowed: false,
            httpStatus: 403,
            code: 'APP_DISABLED',
            reason: `Access to ${matchedProds[0]?.product_name || target} has been disabled for your account.`,
          });
          continue;
        }

        let best = null;
        let bestSub = null;
        for (const us of userSubs) {
          const entry = subMap.get(String(us.subscription));
          if (!entry) continue;
          const parent = entry.sub.productId ? prodMap.get(String(entry.sub.productId)) : null;
          if (parent && parent.isActive === false) continue;

          const covered = new Set([us.product, entry.sub.productId].filter(Boolean).map(String));
          for (const sp of [
            ...(entry.sub.suite_products || []),
            ...(parent?.suite_products || []),
          ]) {
            const id = sp?.productId?._id || sp?.productId || sp;
            if (id) covered.add(String(id));
          }

          const matchedActiveId = targetIds.find(
            (id) => covered.has(id) && (!prodMap.get(id) || prodMap.get(id).isActive !== false)
          );
          if (matchedActiveId && score(entry.life) > score(best)) {
            best = entry.life;
            bestSub = entry.sub;
          }
        }

        perProductResults.push(
          best
            ? { ...best, subscription: bestSub, subscriptionId: String(bestSub._id) }
            : {
                allowed: false,
                httpStatus: 403,
                code: 'NO_LICENSE_FOUND',
                reason: `No active user license found for ${matchedProds[0]?.product_name || target}.`,
              }
        );
      }

      if (MATCH_MODE === 'all') {
        const denied = perProductResults.find((r) => !r.allowed);
        decision = denied || perProductResults.reduce((a, b) => (score(b) > score(a) ? b : a));
      } else {
        decision = perProductResults.reduce((a, b) => (score(b) > score(a) ? b : a));
      }
    }

    if (!decision.allowed) {
      console.info('[analytics-server][checkSubscription] Denied', {
        workspaceId: wsStr,
        userId: uStr,
        targets: rawTargets,
        code: decision.code,
      });
    }

    // 3. Lua version-checked Redis write
    if (cache && redis) {
      const maxTtl = decision.allowed ? POS_TTL_MS : NEG_TTL_MS;
      const ttlMs = Math.min(maxTtl, nextExpiry ? nextExpiry - now.getTime() : maxTtl);
      if (ttlMs > 100) {
        const payload = JSON.stringify({
          ws: wsStr,
          user: uStr,
          logicalExpiresAtMs: now.getTime() + ttlMs,
          nextExpiry,
          decision,
        });
        const idxTtlSec = String(Math.ceil(ttlMs / 1000) + 30);
        await timeout(
          redis.eval(
            LUA_SET,
            6,
            cache.key,
            ...cache.keys,
            `subscription:idx:ws:${wsStr}`,
            `subscription:idx:user:${uStr}`,
            payload,
            cache.v.ws,
            cache.v.user,
            cache.v.catalog,
            String(Math.floor(ttlMs)),
            idxTtlSec
          ),
          REDIS_MS
        ).catch((err) => {
          console.warn('[analytics-server][checkSubscription] Redis write skipped:', err.message);
        });
      }
    }

    req.subscription = decision.subscription || null;
    req.subscriptionId = decision.subscriptionId || null;

    if (!decision.allowed) {
      return deny(
        res,
        decision.httpStatus || 403,
        decision.code || 'ACCESS_DENIED',
        decision.reason || 'Access denied.'
      );
    }
    return next();
  } catch (err) {
    console.error('[analytics-server][checkSubscription] Validation failed:', err.message);
    return deny(
      res,
      503,
      'SUBSCRIPTION_CHECK_UNAVAILABLE',
      'Subscription verification is unavailable'
    );
  }
};

export default checkSubscription;
