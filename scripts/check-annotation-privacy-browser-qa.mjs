/** Real Chromium regression on the isolated server from check-annotation-privacy-qa.ts --serve.
 * Set PLAYWRIGHT_MODULE to playwright's index.mjs and QA_DATABASE_FILE to the reported scratch DB.
 * Browser accounts are claimed through the UI; no cookies or sessions are injected.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient } from '@libsql/client';
const base = 'http://localhost:4322';
const scratch = path.resolve(process.env.QA_DATABASE_FILE ?? '');
if (!scratch.startsWith(path.join(os.tmpdir(), 'strata-annotation-qa-')) || path.basename(scratch) !== 'qa.db') throw new Error('QA_DATABASE_FILE must name the unique scratch DB from the isolated QA harness.');
if (!process.env.PLAYWRIGHT_MODULE) throw new Error('Set PLAYWRIGHT_MODULE to installed playwright/index.mjs.');
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const db = createClient({ url: `file:${scratch}` });
const fixture = (await db.execute(`select b.id,b.text from blocks b join post_versions v on b.version_id=v.id join posts p on p.id=v.post_id where p.slug='cache-invalidation-is-a-distributed-problem' and b.block_id='b_p_2' order by v.version_number desc limit 1`)).rows[0];
if (!fixture) throw new Error('Seeded cache article required.');
const multiline = String(fixture.text).replace('cache, and', 'cache,\nand');
if (!multiline.includes('\n')) throw new Error('Fixture did not create a multiline source paragraph.');
await db.execute({ sql: 'update blocks set text=? where id=?', args: [multiline, fixture.id] });
const out = path.resolve('output/playwright/annotation-privacy-qa');
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const contexts = await Promise.all([browser.newContext({ viewport: { width: 1440, height: 1000 } }), browser.newContext({ viewport: { width: 1440, height: 1000 } })]);
const evidence = { sourceHasNewline: true, checks: [], requests: [], errors: [] };
const stamp = Date.now().toString(36);
function check(label, condition, detail) { evidence.checks.push({ label, passed: Boolean(condition), detail }); console.log(`${condition ? 'PASS' : 'FAIL'} ${label}${detail ? ' ' + JSON.stringify(detail) : ''}`); }
const pages = await Promise.all(contexts.map(c => c.newPage()));
for (const page of pages) {
  page.setDefaultTimeout(12000); page.setDefaultNavigationTimeout(20000);
  // Parent edits can trigger Astro HMR navigation mid-assertion. Disable only
  // the development reload socket; all application HTTP and persistence are real.
  await page.routeWebSocket(/ws:\/\/localhost:4322/, socket => socket.close());
}
const article = `${base}/w/cache-invalidation-is-a-distributed-problem`;
const privateBody = `QA browser private ${stamp}: owner only.`;
const publicBody = `QA browser public ${stamp}: shared note.`;
const multilineBody = `QA browser multiline ${stamp}: source newline survives reload.`;
async function select(page, block = 'b_p_2', chars = 83) {
  const p = page.locator(`[data-block-id="${block}"] p`).first();
  await p.scrollIntoViewIfNeeded();
  await page.waitForTimeout(150);
  return p.evaluate((el, len) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const first = walker.nextNode();
    const r = document.createRange(); r.setStart(first, 0);
    let end = first, remaining = len;
    while (end && remaining > end.textContent.length) { remaining -= end.textContent.length; end = walker.nextNode(); }
    if (!end) throw new Error('Selection exceeds paragraph');
    r.setEnd(end, remaining);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    document.dispatchEvent(new Event('selectionchange'));
    return { raw: s.toString(), normalized: s.toString().replace(/\s+/g, ' ').trim(), lines: r.getClientRects().length };
  }, chars);
}
async function createNote(page, body, isPrivate = false) {
  const selection = await select(page);
  await page.locator('[data-marginalia-note]').click({ force: true });
  await page.locator('#note-body').fill(body);
  if (isPrivate) await page.locator('[data-private]').check();
  const responsePromise = page.waitForResponse(r => r.url().endsWith('/api/annotations') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Post note', exact: true }).click();
  const response = await responsePromise; const json = await response.json();
  evidence.requests.push({ status: response.status(), body, payload: response.request().postDataJSON(), result: json });
  check('composer creates ' + (isPrivate ? 'private' : 'public') + ' note', response.status() === 201, { selection, json });
  await page.waitForTimeout(850);
  return json.id;
}
try {
  for (const [index, page] of pages.entries()) {
    page.on('pageerror', e => evidence.errors.push({ account: index, error: e.message }));
    await contexts[index].tracing.start({ screenshots: true, snapshots: true });
    await page.goto(`${base}/write#handle`);
    const handle = `qa-pw-${index}-${stamp}`;
    await page.locator('input[name=handle]').fill(handle);
    await page.locator('form[action="/api/claim"] input[name=email]').fill(`${handle}@example.invalid`);
    await page.getByRole('button', { name: 'Send me the claim link' }).click();
    await page.locator('a[href^="/claim/"]').first().click();
    check(`account ${index} claimed through browser`, (await page.locator('main').innerText()).includes(`You are now writing as @${handle}`));
  }
  const [a, b] = pages;
  await a.goto(article);
  const privateId = await createNote(a, privateBody, true);
  await a.reload();
  check('owner private note persists in article after reload', await a.locator(`[data-note-id="${privateId}"]`).count() === 1);
  await a.goto(`${base}/reader`);
  check('owner private note persists in reading memory', (await a.locator('main').innerText()).includes(privateBody));
  await a.goto(article);
  const publicId = await createNote(a, publicBody);
  await a.reload();
  check('owner public note persists after reload', await a.locator(`[data-note-id="${publicId}"]`).count() === 1);
  const multilineId = await createNote(a, multilineBody);
  await a.reload();
  const mark = a.locator(`[data-note-anchor="${multilineId}"]`);
  check('multiline source note retains anchor after reload', await mark.count() > 0, { quote: await mark.allTextContents() });
  await select(a, 'b_p_6', 75);
  const hlResponse = a.waitForResponse(r => r.url().endsWith('/api/highlight') && r.request().method() === 'POST');
  await a.locator('[data-marginalia-highlight]').click({ force: true, noWaitAfter: true });
  const hlRes = await hlResponse;
  check('browser creates highlight', hlRes.status() === 200);
  await a.reload();
  check('owner highlight painted after reload', await a.locator('[data-block-id="b_p_6"] mark[data-reader-highlight]').count() > 0);
  await a.locator('[data-note-id="' + privateId + '"]').scrollIntoViewIfNeeded();
  await a.screenshot({ path: path.join(out, 'owner.png') });
  await b.goto(article);
  check('second account sees public note', await b.locator(`[data-note-id="${publicId}"]`).count() === 1);
  check('second account cannot see private note or body', await b.locator(`[data-note-id="${privateId}"]`).count() === 0 && !(await b.locator('body').innerText()).includes(privateBody));
  check('second account cannot see owner highlight', await b.locator('[data-block-id="b_p_6"] mark[data-reader-highlight]').count() === 0);
  await b.locator(`[data-note-id="${publicId}"]`).scrollIntoViewIfNeeded();
  await b.screenshot({ path: path.join(out, 'second-account.png') });
  await b.goto(`${base}/reader`);
  check('second account reading memory excludes private note', !(await b.locator('main').innerText()).includes(privateBody));
  check('no browser page errors', evidence.errors.length === 0, evidence.errors);
} catch (e) {
  evidence.errors.push({ harness: e.stack }); console.error(e);
  for (const [i, p] of pages.entries()) await p.screenshot({ path: path.join(out, `failure-${i}.png`) }).catch(() => {});
  process.exitCode = 1;
} finally {
  await db.execute({ sql: 'update blocks set text=? where id=?', args: [fixture.text, fixture.id] });
  db.close();
  for (const [i, c] of contexts.entries()) { await c.tracing.stop({ path: path.join(out, `account-${i}-trace.zip`) }).catch(() => {}); }
  fs.writeFileSync(path.join(out, 'evidence.json'), JSON.stringify(evidence, null, 2));
  await browser.close();
  if (evidence.checks.some(c => !c.passed)) process.exitCode = 1;
}
