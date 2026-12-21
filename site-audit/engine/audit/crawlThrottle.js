import { config } from '../../config/siteAudit.config.js';

const MAX_429_RETRIES = 1;
const MAX_REFUSED_URLS = 3;
const FIRST_DELAY_MS = 30_000;
const MAX_INTERVAL_MS = 10_000;
const RECOVERY_PAGES = 20;
const MAX_COOLDOWN_MS = 2 * 60 * 60_000;
const DISCOVERY_WAIT_MS = 60_000;
const DISCOVERY_WAIT_BUDGET_MS = 120_000;

export function parseRetryAfterMs(header) {
  if (!header) return null;
  const value = header.trim();
  if (/^\d+$/.test(value)) return Math.min(Number(value) * 1_000, MAX_COOLDOWN_MS + 1);
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}

export function createCrawlThrottle(deadlineAt, previous, persist, signal) {
  const minInterval = Math.max(0, config.audit.requestIntervalMs);
  const state = {
    intervalMs: minInterval,
    nextRequestAt: 0,
    pausedUntil: 0,
    givenUpRun: 0,
    served: 0,
    cooldownMs: 0,
    ...previous,
    refusals: { ...previous?.refusals },
  };
  let checkpoint = Promise.resolve();
  const snapshot = () => ({ ...state, refusals: { ...state.refusals } });
  const save = () => {
    const saved = snapshot();
    checkpoint = checkpoint.then(() => persist?.(saved));
    return checkpoint;
  };
  const stopped = () => state.givenUpRun >= MAX_REFUSED_URLS || state.cooldownMs > MAX_COOLDOWN_MS;

  const pause = async (url, count, retryAfter) => {
    state.served = 0;
    if (count === 1)
      state.intervalMs = Math.min(MAX_INTERVAL_MS, Math.max(state.intervalMs, 250) * 2);
    if (count > MAX_429_RETRIES) {
      delete state.refusals[url];
      state.givenUpRun += 1;
    } else {
      state.refusals[url] = count;
    }
    const delayMs = Math.max(
      state.intervalMs,
      parseRetryAfterMs(retryAfter) ?? FIRST_DELAY_MS * 2 ** state.givenUpRun
    );
    const now = Date.now();
    const pausedUntil = Math.max(state.pausedUntil, now + delayMs);
    state.cooldownMs += pausedUntil - Math.max(now, state.pausedUntil);
    state.pausedUntil = pausedUntil;
    await save();
  };

  return {
    async ready() {
      while (!stopped() && !signal?.aborted) {
        await checkpoint;
        const now = Date.now();
        const readyAt = Math.max(state.pausedUntil, state.nextRequestAt);
        if (now >= deadlineAt || readyAt >= deadlineAt) return false;
        if (readyAt <= now) {
          state.nextRequestAt = now + state.intervalMs; // reserve synchronously
          return true;
        }
        await new Promise((resolve) => setTimeout(resolve, readyAt - now));
      }
      return false;
    },
    async backoff(url, retryAfter) {
      const count = (state.refusals[url] ?? 0) + 1;
      await pause(url, count, retryAfter);
      return !stopped() && count <= MAX_429_RETRIES;
    },
    async recovered(url) {
      state.served += 1;
      delete state.refusals[url];
      const normalPace = state.served >= RECOVERY_PAGES && state.intervalMs > minInterval;
      if (normalPace) state.intervalMs = minInterval;
      if (state.givenUpRun === 0 && !normalPace) return;
      state.givenUpRun = 0;
      await save();
    },
    get stopped() {
      return stopped();
    },
    get state() {
      return snapshot();
    },
  };
}

export function createRateLimitWait() {
  let pausedUntil = 0;
  let waitedMs = 0;
  return async (response) => {
    const now = Date.now();
    const delayMs = Math.min(
      parseRetryAfterMs(response.headers.get('retry-after')) ?? DISCOVERY_WAIT_MS,
      DISCOVERY_WAIT_MS
    );
    const until = Math.max(pausedUntil, now + delayMs);
    const added = until - Math.max(now, pausedUntil);
    if (waitedMs + added > DISCOVERY_WAIT_BUDGET_MS) return false;
    waitedMs += added;
    pausedUntil = until;
    await response.body?.cancel();
    await new Promise((resolve) => setTimeout(resolve, until - now));
    return true;
  };
}
