import { fork } from 'node:child_process';
import { accessSync, constants as fsConstants } from 'node:fs';
import { config } from '../../config/siteAudit.config.js';

export { summarizeLhr } from './lighthouseSummary.js';

const CHILD = new URL('./lighthouseChild.js', import.meta.url);
const HARD_KILL_GRACE_MS = 15_000;

export class ChromeLaunchError extends Error {
  constructor(cause) {
    super(`Chrome failed to launch: ${cause?.message ?? cause}`);
    this.name = 'ChromeLaunchError';
  }
}

function killChromeTree(pid) {
  const targets = process.platform === 'win32' ? [pid] : [-pid, pid];
  for (const target of targets) {
    try {
      process.kill(target, 'SIGKILL');
    } catch {
      // already gone
    }
  }
}
const CLEANUP_GRACE_MS = 10_000;

export async function runLighthouse({ url, strategy, categories, saveReport, signal }) {
  let chromePath = config.lighthouse.chromePath;
  if (config.lighthouse.chromePath) {
    try {
      accessSync(config.lighthouse.chromePath, fsConstants.X_OK);
    } catch {
      console.warn(
        `[lighthouse] CHROME_PATH ${config.lighthouse.chromePath} is unavailable; using auto-discovery`
      );
      chromePath = undefined;
    }
  }

  const timeoutMs = config.lighthouse.runTimeoutMs;
  const child = fork(CHILD, [], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], execArgv: [] });
  let chromePid = null;
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-2_000);
  });

  try {
    return await new Promise((resolve, reject) => {
      let settled = false;
      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(hardKill);
        signal?.removeEventListener('abort', onAbort);
        fn(value);
      };
      const onAbort = () => settle(reject, new Error('Lighthouse run cancelled')); // finally sends SIGTERM
      const hardKill = setTimeout(() => {
        child.kill('SIGKILL');
        settle(reject, new Error(`Lighthouse timed out after ${timeoutMs} ms`));
      }, timeoutMs + HARD_KILL_GRACE_MS);
      signal?.addEventListener('abort', onAbort, { once: true });

      child.on('message', (message) => {
        if (!message || typeof message !== 'object') return;
        if (message.chromePid) {
          chromePid = message.chromePid;
          return;
        }
        if (!('ok' in message)) {
          // Ignore Node internal messages
          return;
        }
        if (message.ok) {
          settle(resolve, {
            summary: message.summary,
            jsonReport: message.jsonReport,
            htmlReport: message.htmlReport,
          });
        } else if (message.launchError) {
          settle(reject, new ChromeLaunchError(new Error(message.error)));
        } else {
          settle(
            reject,
            new Error(message.error || JSON.stringify(message) || 'Unknown child error')
          );
        }
      });
      child.on('error', (error) => settle(reject, new ChromeLaunchError(error)));
      child.on('exit', (code, sig) => {
        settle(reject, new Error(`Lighthouse process exited (${sig ?? code}) ${stderr.trim()}`));
      });
      child.send({
        url,
        strategy,
        categories,
        saveReport,
        chromePath,
        chromeFlags: config.lighthouse.chromeFlags,
        timeoutMs,
      });
    });
  } finally {
    const alive = () => child.exitCode === null && child.signalCode === null;
    if (alive()) child.kill('SIGTERM');
    if (chromePid) killChromeTree(chromePid);
    setTimeout(() => {
      if (alive()) child.kill('SIGKILL');
      if (chromePid) killChromeTree(chromePid);
    }, CLEANUP_GRACE_MS).unref();
  }
}
