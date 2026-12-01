import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { findChrome } from './lib/chrome.mjs';
if (!process.env.PLAYWRIGHT_MODULE) throw new Error('Set PLAYWRIGHT_MODULE to the installed playwright/index.mjs.');
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const browser = await chromium.launch({ executablePath: findChrome(), headless: true });
try {
  for (const preference of ['sample', 'dnt', 'gpc']) {
    const context = await browser.newContext();
    await context.addInitScript((preference) => {
      Math.random = () => 0;
      Object.defineProperty(navigator, 'doNotTrack', { value: preference === 'dnt' ? '1' : '0' });
      Object.defineProperty(navigator, 'globalPrivacyControl', { value: preference === 'gpc' });
      window.__vitalsBodies = [];
      const send = navigator.sendBeacon.bind(navigator);
      navigator.sendBeacon = (url, body) => {
        if (url === '/api/vitals') body.text().then(text => window.__vitalsBodies.push(text));
        return send(url, body);
      };
    }, preference);
    const page = await context.newPage();
    const requests = [];
    page.on('request', request => { if (new URL(request.url()).pathname === '/api/vitals') requests.push(request); });
    await page.goto(process.env.BASE_URL || 'http://127.0.0.1:4421');
    await page.waitForTimeout(500);
    const response = preference === 'sample' ? page.waitForResponse(response => new URL(response.url()).pathname === '/api/vitals') : null;
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      dispatchEvent(new Event('pagehide'));
    });
    if (response) assert.equal((await response).status(), 204);
    await page.waitForTimeout(150);
    assert.equal(requests.length, preference === 'sample' ? 1 : 0, 'one sample per navigation, respecting opt-outs');
    if (requests.length) {
      // Chromium omits Blob beacon bodies from request.postData(). Capture the
      // Blob supplied to the native API, and separately assert HTTP acceptance.
      const body = JSON.parse(await page.evaluate(() => window.__vitalsBodies[0]));
      assert.equal(body.page, 'home');
      assert.equal(body.cls, 0);
      assert.ok(body.lcp > 0);
      assert.ok(Object.keys(body).every(key => ['page', 'device', 'lcp', 'cls', 'interaction'].includes(key)));
    }
    console.log(`ok ${preference}: numeric sample and privacy preferences`);
    await context.close();
  }
} finally { await browser.close(); }
