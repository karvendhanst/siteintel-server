export const customEventVersionKey = (domainId) => `analytics:custom-events:version:${domainId}`;

const MAX_AGE_MS = 5 * 60 * 1000;

export const createCustomEventCache = ({ Model, redis, logPrefix = '[analytics]' }) => {
  const entries = new Map();

  const readVersion = async (domainId) => {
    try {
      if (redis.status === 'wait') await redis.connect();
      return (await redis.get(customEventVersionKey(domainId))) || '0';
    } catch (error) {
      console.error(`${logPrefix} Custom event version read failed:`, error.message);
      return null;
    }
  };

  const load = (domainId) =>
    Model.find({ domainId, status: 'active' })
      .select('_id domainId name conditions copyParams version')
      .lean();

  return {
    async get(domainId) {
      if (!domainId) return [];
      const version = await readVersion(domainId);
      const cached = entries.get(domainId);
      const fresh =
        cached &&
        Date.now() - cached.loadedAt < MAX_AGE_MS &&
        (version === null || cached.version === version);
      if (fresh) return cached.definitions;

      const definitions = await load(domainId);
      entries.set(domainId, { definitions, version, loadedAt: Date.now() });
      return definitions;
    },
  };
};
