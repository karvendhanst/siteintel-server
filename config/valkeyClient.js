import Redis from 'ioredis';

const REDIS_SCHEME = /^(redis|valkey|rediss|valkeys):\/\//i;

function parseHost(entry, defaultPort) {
  const value = entry.trim();

  if (!value) {
    throw new Error('VALKEY_URL contains an empty host');
  }

  let host;
  let port = defaultPort;

  if (value.startsWith('[')) {
    const closingBracket = value.indexOf(']');

    if (closingBracket === -1) {
      throw new Error(`Invalid IPv6 host: ${value}`);
    }

    host = value.slice(1, closingBracket);

    const remaining = value.slice(closingBracket + 1);

    if (remaining) {
      if (!remaining.startsWith(':')) {
        throw new Error(`Invalid host port: ${value}`);
      }

      port = Number(remaining.slice(1));
    }
  } else {
    const colonCount = (value.match(/:/g) || []).length;

    if (colonCount > 1) {
      throw new Error(`IPv6 hosts must use brackets: ${value}`);
    }

    const colon = value.lastIndexOf(':');

    if (colon !== -1) {
      host = value.slice(0, colon);
      port = Number(value.slice(colon + 1));
    } else {
      host = value;
    }
  }

  if (!host || !Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid Valkey host or port: ${value}`);
  }

  return { host, port };
}

function parseValkeyUrl(value) {
  const text = String(value || '').trim();
  const schemeMatch = REDIS_SCHEME.exec(text);

  if (!schemeMatch) {
    throw new Error('VALKEY_URL must start with redis://, valkey://, rediss:// or valkeys://');
  }

  const scheme = schemeMatch[1].toLowerCase();
  const isTls = scheme === 'rediss' || scheme === 'valkeys';

  let rest = text.slice(schemeMatch[0].length);

  const queryAt = rest.indexOf('?');

  const query = new URLSearchParams(queryAt === -1 ? '' : rest.slice(queryAt + 1));

  if (queryAt !== -1) {
    rest = rest.slice(0, queryAt);
  }

  const at = rest.lastIndexOf('@');

  const userInfo = at === -1 ? '' : rest.slice(0, at);
  const location = at === -1 ? rest : rest.slice(at + 1);

  const authColon = userInfo.indexOf(':');

  const username =
    authColon === -1
      ? decodeURIComponent(userInfo)
      : decodeURIComponent(userInfo.slice(0, authColon));

  const password = authColon === -1 ? undefined : decodeURIComponent(userInfo.slice(authColon + 1));

  const slash = location.indexOf('/');

  const hostList = slash === -1 ? location : location.slice(0, slash);

  const dbText = slash === -1 ? '' : location.slice(slash + 1);

  if (dbText && !/^\d+$/.test(dbText)) {
    throw new Error(`Invalid Valkey database number: ${dbText}`);
  }

  const db = dbText === '' ? 0 : Number(dbText);

  if (!Number.isSafeInteger(db) || db < 0) {
    throw new Error(`Invalid Valkey database number: ${dbText}`);
  }

  const entries = hostList
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  if (!entries.length) {
    throw new Error('VALKEY_URL does not contain any hosts');
  }

  const auth = {
    username: username || 'default',
    password: password || undefined,
    db,
  };

  const masterName = query.get('master');

  if (!masterName) {
    if (entries.length > 1) {
      throw new Error('Multiple hosts require ?master=<sentinel-master-name>');
    }

    return {
      ...parseHost(entries[0], 6379),
      ...auth,
      ...(isTls ? { tls: {} } : {}),
    };
  }

  const sentinels = entries.map((entry) => parseHost(entry, 26379));

  const sentinelUsername = query.get('sentinelUsername') || auth.username;

  const sentinelPassword = query.get('sentinelPassword') || auth.password;

  return {
    sentinels,
    name: masterName,

    ...auth,

    sentinelUsername,
    sentinelPassword,

    ...(isTls
      ? {
          tls: {},
          enableTLSForSentinelMode: true,
        }
      : {}),
  };
}

export function createValkeyClient(customOptions = {}) {
  const baseOptions = {
    lazyConnect: true,

    connectTimeout: 5000,
    commandTimeout: 5000,

    maxRetriesPerRequest: 1,

    retryStrategy(times) {
      return Math.min(times * 500, 5000);
    },

    ...customOptions,
  };

  const valkeyUrl = process.env.VALKEY_URL || process.env.REDIS_URL;

  if (valkeyUrl) {
    const parsed = parseValkeyUrl(valkeyUrl);

    const options = {
      ...parsed,
      ...baseOptions,
    };

    return new Redis(options);
  }

  const hosts = [
    ...(process.env.SENTINEL_HOSTS || '')
      .split(',')
      .map((host) => host.trim())
      .filter(Boolean),

    process.env.SENTINEL_HOST_1,
    process.env.SENTINEL_HOST_2,
    process.env.SENTINEL_HOST_3,
  ].filter(Boolean);

  const uniqueHosts = [...new Set(hosts)];

  if (uniqueHosts.length > 0) {
    const sentinelPort = Number(process.env.SENTINEL_PORT || 26379);

    if (!Number.isSafeInteger(sentinelPort) || sentinelPort < 1 || sentinelPort > 65535) {
      throw new Error('Invalid SENTINEL_PORT');
    }

    const sentinels = uniqueHosts.map((host) => {
      if (host.startsWith('[') || (host.match(/:/g) || []).length > 1) {
        return parseHost(host, sentinelPort);
      }

      return parseHost(host, sentinelPort);
    });

    const username = process.env.VALKEY_USERNAME || process.env.REDIS_USERNAME || 'default';

    const password = process.env.VALKEY_PASSWORD || process.env.REDIS_PASSWORD || undefined;

    const sentinelUsername = process.env.SENTINEL_USERNAME || username;

    const sentinelPassword = process.env.SENTINEL_PASSWORD || password;

    const db = Number(process.env.VALKEY_DB || process.env.REDIS_DB || 0);

    if (!Number.isSafeInteger(db) || db < 0) {
      throw new Error('Invalid VALKEY_DB / REDIS_DB');
    }

    return new Redis({
      sentinels,
      name: process.env.SENTINEL_MASTER_NAME || 'valkey-master',

      username,
      password,
      db,

      sentinelUsername,
      sentinelPassword,

      ...baseOptions,
    });
  }

  return new Redis({
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: Number(process.env.REDIS_PORT || 6379),

    username: process.env.REDIS_USERNAME || 'default',

    password: process.env.REDIS_PASSWORD || undefined,

    db: Number(process.env.REDIS_DB || 0),

    ...baseOptions,
  });
}
