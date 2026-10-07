// Playwright CLI run-code function. Run only against the isolated QA server on 4333.
// Read this file as the run-code argument after opening a strata-launch CLI session.
async (page) => {
  const base = 'http://localhost:4333';
  const article = base + '/w/cache-invalidation-is-a-distributed-problem';
  const checks = [];
  const check = (name, ok) => {
    checks.push({ name, passed: Boolean(ok) });
    if (!ok) throw new Error(name);
  };
  page.setDefaultTimeout(12_000);
  await page.routeWebSocket(/ws:\/\/localhost:4333/, socket => socket.close());
  await page.goto(article);
  async function select() {
    const paragraph = page.locator('[data-block-type="paragraph"] p').first();
    await paragraph.scrollIntoViewIfNeeded();
    await paragraph.evaluate(el => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let text;
      while ((text = walker.nextNode())) if (text.textContent.length >= 40) break;
      if (!text) throw new Error('No paragraph text for selection');
      const range = document.createRange(); range.setStart(text, 0); range.setEnd(text, 35);
      const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await page.locator('[data-marginalia-note]').waitFor({ state: 'visible' });
  }
  await select();
  check('selection toolbar opens', await page.locator('[data-marginalia-affordance]').isVisible());
  await page.locator('[data-marginalia-note]').click();
  const dialog = page.getByRole('dialog', { name: 'Leave a note' });
  await dialog.locator('textarea').waitFor();
  check('composer focuses its note field', await dialog.locator('textarea').evaluate(el => el === document.activeElement));
  const kind = dialog.locator('[data-kinds] button').nth(1);
  await kind.focus();
  await page.keyboard.press('Enter');
  check('keyboard kind selection keeps focus', await dialog.locator('[data-kinds]').evaluate(el => el.contains(document.activeElement) && document.activeElement.getAttribute('aria-pressed') === 'true'));
  check('kind group has an accessible name', await dialog.locator('[data-kinds]').evaluate(el => el.getAttribute('role') === 'group' && document.getElementById(el.getAttribute('aria-labelledby'))?.textContent === 'What kind of note?'));
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  check('dismissal restores paragraph focus', await page.evaluate(() => document.activeElement.matches('[data-block-id]')));
  check('dismissal hides toolbar', !(await page.locator('[data-marginalia-affordance]').isVisible()));
  await page.setViewportSize({ width: 390, height: 844 });
  await select();
  await page.locator('[data-marginalia-note]').click();
  check('mobile composer stays within viewport', await dialog.evaluate(el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }));
  const body = 'Launch verified private composer ' + Date.now();
  await dialog.locator('textarea').fill(body);
  await dialog.locator('[data-private]').check();
  const responsePromise = page.waitForResponse(r => r.url().endsWith('/api/annotations') && r.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Post note', exact: true }).click();
  const response = await responsePromise;
  const result = await response.json();
  check('private note persists through real API', response.status() === 201 && Boolean(result.id));
  const card = page.locator(`[data-note-id="${result.id}"]`);
  await card.waitFor({ state: 'visible' });
  check('saved private note has its privacy label', (await card.textContent()).includes('Only you'));
  check('saved note has owner controls immediately', (await card.locator('details').count()) > 0);
  check('save closes composer and toolbar', !(await dialog.isVisible()) && !(await page.locator('[data-marginalia-affordance]').isVisible()));
  check('save renders exactly one persisted card', (await card.count()) === 1);
  await page.screenshot({ path: 'output/playwright/launch-reader/mobile.png', fullPage: false });
  return { checks, passed: checks.length, url: page.url(), viewport: page.viewportSize() };
}
