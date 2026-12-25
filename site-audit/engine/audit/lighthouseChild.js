import { startProxy } from './lighthouseProxy.js';
import * as chromeLauncher from 'chrome-launcher';
import lighthouse from 'lighthouse';
import desktopConfig from 'lighthouse/core/config/desktop-config.js';
import { summarizeLhr } from './lighthouseSummary.js';

let proxy;
let chrome = null;
let launching = null;
let terminating = false;
const killChrome = () => {
  try {
    proxy?.close();
    chrome?.kill();
  } catch {
    // already gone
  }
};
const finish = (message) => {
  killChrome();
  process.send?.(message, () => process.exit(0));
  setTimeout(() => process.exit(0), 2_000).unref();
};

process.on('unhandledRejection', (error) =>
  finish({ ok: false, error: `Lighthouse internal error: ${error?.message ?? error}` })
);
process.on('uncaughtException', (error) =>
  finish({ ok: false, error: `Lighthouse internal error: ${error?.message ?? error}` })
);
process.on('SIGTERM', async () => {
  terminating = true;
  if (!chrome && launching) await launching.catch(() => {});
  killChrome();
  process.exit(1);
});

process.once(
  'message',
  async ({ url, strategy, categories, saveReport, chromePath, chromeFlags, timeoutMs }) => {
    try {
      proxy = await startProxy();
      chromeFlags = [...chromeFlags,'--proxy-server=http://127.0.0.1:'+proxy.port,
        '--proxy-bypass-list=<-loopback>','--force-webrtc-ip-handling-policy=disable_non_proxied_udp'];
      launching = chromeLauncher.launch({ chromePath, chromeFlags, logLevel: 'silent' });
      chrome = await launching;
      if (terminating) return; // the SIGTERM handler closes it
      process.send({ chromePid: chrome.pid });
    } catch (error) {
      return finish({ ok: false, launchError: true, error: error?.message ?? String(error) });
    }
    const timer = setTimeout(
      () => finish({ ok: false, error: `Lighthouse timed out after ${timeoutMs} ms` }),
      timeoutMs
    );
    try {
      const result = await lighthouse(
        url,
        {
          port: chrome.port,
          output: saveReport ? ['json', 'html'] : 'json',
          logLevel: 'error',
          onlyCategories: categories,
          maxWaitForLoad: 45_000,
        },
        strategy === 'desktop' ? desktopConfig : undefined
      );
      clearTimeout(timer);
      if (!result?.lhr) return finish({ ok: false, error: 'Lighthouse returned no result' });
      const reports = Array.isArray(result.report) ? result.report : [result.report];
      finish({
        ok: true,
        summary: summarizeLhr(result.lhr),
        jsonReport: saveReport ? reports[0] : null,
        htmlReport: saveReport ? (reports[1] ?? null) : null,
      });
    } catch (error) {
      clearTimeout(timer);
      finish({ ok: false, error: error?.message ?? String(error) });
    }
  }
);
