import lighthouse from 'lighthouse';
import { launch } from 'chrome-launcher';
import { findChrome } from './lib/chrome.mjs';
const chrome = await launch({ chromePath: findChrome(), chromeFlags: ['--headless=new', '--no-sandbox', '--disable-gpu'] });
try {
  const { lhr } = await lighthouse(process.argv.slice(2).find(arg => arg.startsWith('http')) || 'http://127.0.0.1:4420/w/cache-invalidation-is-a-distributed-problem', { port: chrome.port, logLevel: 'error' }, {
    extends: 'lighthouse:default', settings: { onlyCategories: ['performance'], throttlingMethod: 'devtools',
      throttling: { rttMs: 150, throughputKbps: 1638.4, cpuSlowdownMultiplier: 4, requestLatencyMs: 562.5, downloadThroughputKbps: 1474.56, uploadThroughputKbps: 675 },
      blockedUrlPatterns: process.argv.includes('--block-fonts') ? ['*.woff2', '*.woff'] : [],
    },
  });
  for (const name of ['largest-contentful-paint', 'first-contentful-paint', 'server-response-time', 'mainthread-work-breakdown', 'lcp-breakdown-insight', 'network-requests']) {
    const audit = lhr.audits[name];
    if (audit) console.log(JSON.stringify({ name, value: audit.numericValue, details: audit.details?.items }));
  }
} finally { await chrome.kill(); }
