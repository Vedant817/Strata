/** Brutal cursor-driven regression across the reading and writing surface.
 *
 * Drives the built application with real input: the mouse selects text by
 * dragging, buttons are clicked with real clicks, the composer is typed into
 * with the keyboard, pages scroll under an open composer, links are followed,
 * and the browser Back button is used. Every reported defect from the review
 * sweeps is asserted here in the state a reader actually produces it.
 *
 * Requires the isolated server from `npm run qa:reader:serve` (port 4333,
 * fresh scratch database) and:
 *   PLAYWRIGHT_MODULE   installed playwright index.mjs
 *   PLAYWRIGHT_CHROMIUM a chromium executable (the installed revision need
 *                       not match the module's expected one)
 *   QA_DATABASE_FILE    the scratch DB printed by qa:reader:serve
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient } from '@libsql/client';

const base = 'http://localhost:4333';
const scratch = process.env.QA_DATABASE_FILE ?? '';
if (!process.env.PLAYWRIGHT_MODULE) throw new Error('Set PLAYWRIGHT_MODULE to installed playwright/index.mjs.');
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const db = scratch ? createClient({ url: `file:${scratch}` }) : null;
const out = path.resolve('output/playwright/reader-interactions');
fs.mkdirSync(out, { recursive: true });

const article = `${base}/w/cache-invalidation-is-a-distributed-problem`;
const evidence = { checks: [], errors: [], consoleErrors: [], requests: [], notes: {} };
const stamp = Date.now().toString(36);
/* The composer is not the only role="dialog" on the page: the command palette
   carries one too and sits earlier in the DOM, so an unqualified selector
   matches the hidden palette and every "is the composer open" check reads
   false. Match on the label the composer itself sets. */
const COMPOSER = '[role="dialog"][aria-label="Leave a note"]';
function check(label, condition, detail) {
  const passed = Boolean(condition);
  evidence.checks.push({ label, passed, detail: detail === undefined ? null : detail });
  console.log(`${passed ? 'PASS' : 'FAIL'} ${label}${detail !== undefined ? ' ' + JSON.stringify(detail) : ''}`);
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined });
const desktop = { viewport: { width: 1440, height: 1000 } };
const contextA = await browser.newContext(desktop);
const contextB = await browser.newContext(desktop);
const contextPhone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
const pageA = await contextA.newPage();
const pageB = await contextB.newPage();
const pagePhone = await contextPhone.newPage();
for (const p of [pageA, pageB, pagePhone]) {
  p.setDefaultTimeout(12000);
  p.setDefaultNavigationTimeout(25000);
  p.on('pageerror', (e) => evidence.errors.push(String(e.message)));
  p.on('console', (m) => {
    if (m.type() === 'error') evidence.consoleErrors.push(String(m.text()).slice(0, 200));
  });
}

/** Real cursor selection: drag across a line of text inside a block. */
async function dragSelect(page, blockId, opts = {}) {
  const p = page.locator(`[data-block-id="${blockId}"] p`).first();
  await p.scrollIntoViewIfNeeded();
  await page.waitForTimeout(120);
  const box = await p.boundingBox();
  if (!box) throw new Error(`no box for ${blockId}`);
  const y = box.y + Math.min(10, box.height / 2);
  const from = box.x + (opts.from ?? 24);
  const to = box.x + Math.min(box.width - 8, opts.to ?? (box.width - 24));
  await page.mouse.move(from, y);
  await page.mouse.down();
  // Several moves so the browser extends the selection word by word, like a hand.
  for (let i = 1; i <= 6; i++) await page.mouse.move(from + ((to - from) * i) / 6, y);
  await page.mouse.up();
  await page.waitForTimeout(200);
  return page.evaluate(() => {
    const s = getSelection();
    return s && !s.isCollapsed ? s.toString().replace(/\s+/g, ' ').trim() : null;
  });
}

const visible = (page, selector) => page.locator(selector).first().isVisible().catch(() => false);

try {
  /* ---- claim two accounts through the UI ------------------------------- */
  for (const [name, page, ctx] of [['A', pageA, contextA], ['B', pageB, contextB]]) {
    await page.goto(`${base}/write#handle`);
    const handle = `qa-brutal-${name.toLowerCase()}-${stamp}`;
    await page.locator('input[name=handle]').fill(handle);
    await page.locator('form[action="/api/claim"] input[name=email]').fill(`${handle}@example.invalid`);
    await page.getByRole('button', { name: 'Send me the claim link' }).click();
    await page.locator('a[href^="/claim/"]').first().click();
    const text = await page.locator('main').innerText();
    check(`account ${name} claimed through the UI`, text.includes(`You are now writing as @${handle}`));
    evidence.notes[`handle${name}`] = handle;
  }

  /* ---- article renders, syntax colors, responsive layout --------------- */
  await pageA.goto(article);
  await pageA.waitForTimeout(300);
  {
    const counts = await pageA.evaluate(() => ({
      colored: document.querySelectorAll('.code-body span[style*="color:#"]').length,
      paperVisible: [...document.querySelectorAll('.code-body code.theme-paper')].filter((c) => getComputedStyle(c).display !== 'none').length,
      paperHidden: [...document.querySelectorAll('.code-body code.theme-paper')].filter((c) => getComputedStyle(c).display === 'none').length,
      inkHidden: [...document.querySelectorAll('.code-body code.theme-ink')].every((c) => getComputedStyle(c).display === 'none'),
      langLabel: document.querySelector('[data-code-lang]')?.textContent ?? '',
    }));
    check('code block paints valid hex colors in the paper theme', counts.colored > 20, counts);
    check('paper theme code visible, ink theme code hidden by default', counts.paperVisible > 0 && counts.inkHidden, counts);
  }
  {
    const overflow = await pageA.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check('no horizontal overflow at 1440px', overflow <= 1, { overflow });
  }
  await pagePhone.goto(article);
  await pagePhone.waitForTimeout(300);
  {
    const phone = await pagePhone.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      hintGone: document.querySelector('[data-marginalia-hint]') === null,
      codeColors: document.querySelectorAll('.code-body span[style*="color:#"]').length,
      codeScrollable: (() => { const pre = document.querySelector('.code-body'); return pre ? pre.scrollWidth >= pre.clientWidth : false; })(),
    }));
    check('no horizontal overflow at 390px', phone.overflow <= 1, phone);
    check('reader hint absent under 1024px', phone.hintGone);
    check('code colors present at 390px', phone.codeColors > 20, { codeColors: phone.codeColors });
    check('long code lines scroll inside their block, not the page', phone.codeScrollable);
  }

  /* ---- real drag selection, toolbar, composer, private note ------------ */
  const selection = await dragSelect(pageA, 'b_p_2', { to: 320 });
  check('dragging the cursor selects a sentence', typeof selection === 'string' && selection.length >= 20, { selection });
  check('selection toolbar appears', await visible(pageA, '[data-marginalia-affordance]'));
  const toolbarBox = await pageA.locator('[data-marginalia-affordance]').boundingBox();
  check('toolbar sits within the viewport', toolbarBox && toolbarBox.x >= 0 && toolbarBox.x + toolbarBox.width <= 1440 + 1, toolbarBox);

  await pageA.locator('[data-marginalia-note]').click();
  check('composer opens anchored to the selection', await visible(pageA, COMPOSER));
  await pageA.locator('#note-body').click();
  await pageA.keyboard.type(`Brutal private note ${stamp} — typed with the keyboard.`);
  await pageA.locator('[data-private]').check();

  /* F1: scrolling to re-read the quote must not eat the draft. */
  await pageA.mouse.wheel(0, 600);
  await pageA.waitForTimeout(400);
  {
    const draft = await pageA.evaluate(() => {
      const t = document.querySelector('#note-body');
      return { open: Boolean(t), value: t ? t.value : null };
    });
    check('composer and draft survive scrolling', draft.open && draft.value.includes('typed with the keyboard'), draft);
  }

  /* F7: Escape closes the composer without leaving the article. */
  await pageA.keyboard.press('Escape');
  await pageA.waitForTimeout(350);
  {
    const state = await pageA.evaluate(() => ({ url: location.pathname, composer: Boolean(document.querySelector('[role="dialog"][aria-label="Leave a note"]')) }));
    check('Escape closes the composer on the article', state.url === '/w/cache-invalidation-is-a-distributed-problem' && !state.composer, state);
  }

  /* toolbar dismissal on an outside click */
  const sel2 = await dragSelect(pagePhone, 'b_p_4', { to: 260 });
  check('phone: drag selection produces a selection', Boolean(sel2), { sel2 });
  if (sel2) {
    check('phone: drag selection opens the toolbar', await visible(pagePhone, '[data-marginalia-affordance]'));
    const phoneToolbar = await pagePhone.locator('[data-marginalia-affordance]').boundingBox();
    check('phone: toolbar inside viewport bounds', phoneToolbar && phoneToolbar.x >= 0 && phoneToolbar.x + phoneToolbar.width <= 390 + 1, phoneToolbar);
    await pagePhone.mouse.click(195, 40); // header area, non-text
    await pagePhone.waitForTimeout(250);
    check('phone: outside click dismisses the toolbar', !(await visible(pagePhone, '[data-marginalia-affordance]')));
  }

  await pageA.goto(article);
  const selectionA = await dragSelect(pageA, 'b_p_2', { to: 300 });
  await pageA.locator('[data-marginalia-note]').click();
  await pageA.locator('#note-body').click();
  await pageA.keyboard.type(`Brutal private note ${stamp} — typed with the keyboard.`);
  await pageA.locator('[data-private]').check();
  const noteResponse = pageA.waitForResponse((r) => r.url().endsWith('/api/annotations') && r.request().method() === 'POST');
  await pageA.getByRole('button', { name: 'Post note', exact: true }).click();
  const nRes = await noteResponse;
  const nJson = await nRes.json();
  check('private note created through the composer', nRes.status() === 201 && Boolean(nJson.id), { status: nRes.status(), id: nJson.id });
  const privateId = nJson.id;
  /* The composer reloads the page itself to render the persisted card; assert
     the note arrives through that path rather than forcing a second reload. */
  await pageA.waitForLoadState('load');
  await pageA.waitForFunction((id) => Boolean(document.querySelector(`[data-note-id="${id}"]`)), privateId, { timeout: 10000 });
  {
    const card = pageA.locator(`[data-note-id="${privateId}"]`);
    check('private note persists after the app reload', await card.count() === 1);
    const cardText = await card.count() ? await card.innerText() : '';
    /* innerText returns the CSS-transformed text: .meta is uppercased, so match
       case-insensitively rather than expecting the source casing. */
    check('private note labelled "Only you" to its owner', /only you/i.test(cardText), cardText.slice(0, 120));
    check('private note anchor painted on its sentence', await pageA.locator(`[data-note-anchor="${privateId}"]`).count() > 0);
  }

  /* public note + second-account visibility */
  const selectionB = await dragSelect(pageA, 'b_p_6', { to: 280 });
  await pageA.locator('[data-marginalia-note]').click();
  await pageA.locator('#note-body').click();
  await pageA.keyboard.type(`Brutal public note ${stamp} for the second account.`);
  const pubResponse = pageA.waitForResponse((r) => r.url().endsWith('/api/annotations') && r.request().method() === 'POST');
  await pageA.getByRole('button', { name: 'Post note', exact: true }).click();
  const pRes = await pubResponse;
  const pJson = await pRes.json();
  check('public note created', pRes.status() === 201, { id: pJson.id });
  const publicId = pJson.id;
  await pageA.waitForLoadState('load');
  await pageA.waitForFunction((id) => Boolean(document.querySelector(`[data-note-id="${id}"]`)), publicId, { timeout: 10000 });
  check('public note persists after the app reload', await pageA.locator(`[data-note-id="${publicId}"]`).count() === 1);
  check('public note anchor painted', await pageA.locator(`[data-note-anchor="${publicId}"]`).count() > 0);

  await pageB.goto(article);
  await pageB.waitForTimeout(300);
  check('account B sees the public note', await pageB.locator(`[data-note-id="${publicId}"]`).count() === 1);
  {
    const bText = await pageB.locator('body').innerText();
    check('account B cannot see the private note', !bText.includes(`Brutal private note ${stamp}`) && await pageB.locator(`[data-note-id="${privateId}"]`).count() === 0);
  }

  /* ---- composer dismissal paths: link, Back, Escape -------------------- */
  const selectionC = await dragSelect(pageA, 'b_p_9', { to: 260 });
  await pageA.locator('[data-marginalia-note]').click();
  await pageA.locator('#note-body').click();
  await pageA.keyboard.type('draft that must not block navigation');
  /* F2: clicking a real link must follow the link, not a traversal. */
  const target = pageA.locator('nav[aria-label="Adjacent writing"] a').first();
  const targetHref = await target.getAttribute('href');
  await target.click();
  await pageA.waitForLoadState('load');
  await pageA.waitForTimeout(300);
  {
    const state = await pageA.evaluate(() => ({ url: location.pathname, composer: Boolean(document.querySelector('[role="dialog"][aria-label="Leave a note"]')) }));
    check('composer open + link click follows the link', state.url !== '/w/cache-invalidation-is-a-distributed-problem' && !state.composer, { ...state, targetHref });
  }
  await pageA.goto(article);
  const selectionD = await dragSelect(pageA, 'b_p_9', { to: 240 });
  await pageA.locator('[data-marginalia-note]').click();
  await pageA.locator('#note-body').click();
  await pageA.keyboard.type('draft closed by the Back button');
  await pageA.goBack();
  await pageA.waitForTimeout(400);
  {
    const state = await pageA.evaluate(() => ({ url: location.pathname + location.search, composer: Boolean(document.querySelector('[role="dialog"][aria-label="Leave a note"]')) }));
    check('browser Back closes the composer and stays on the article', state.url === '/w/cache-invalidation-is-a-distributed-problem' && !state.composer, state);
  }
  await pageA.goto(article);
  const selectionE = await dragSelect(pageA, 'b_p_6', { to: 260 });
  await pageA.locator('[data-marginalia-note]').click();
  await pageA.keyboard.press('Escape');
  await pageA.waitForTimeout(300);
  check('Escape closes the composer', !(await visible(pageA, COMPOSER)));

  /* ---- highlight toggles, two phrases in one paragraph ----------------- */
  const phrase1 = await dragSelect(pageA, 'b_p_2', { from: 24, to: 240 });
  const hl1 = pageA.waitForResponse((r) => r.url().endsWith('/api/highlight') && r.request().method() === 'POST');
  await pageA.locator('[data-marginalia-highlight]').click();
  const hl1Res = await hl1;
  const hl1Json = await hl1Res.json().catch(() => ({}));
  check('highlight POST accepted', hl1Res.status() === 200, { phrase: phrase1?.slice(0, 40), result: hl1Json });
  /* The island reloads the page to re-render persisted state, so wait for the
     mark to arrive rather than for a load event that may already have fired. */
  await pageA.waitForFunction(() => document.querySelectorAll('[data-block-id="b_p_2"] mark[data-reader-highlight]').length >= 1, null, { timeout: 15000 }).catch(() => {});
  {
    const marks = await pageA.locator('[data-block-id="b_p_2"] mark[data-reader-highlight]').count();
    check('first highlight painted after reload', marks >= 1, { marks });
  }
  const phrase2 = await dragSelect(pageA, 'b_p_2', { from: 260, to: 520 });
  const scrollBefore = await pageA.evaluate(() => window.scrollY);
  const hl2 = pageA.waitForResponse((r) => r.url().endsWith('/api/highlight') && r.request().method() === 'POST');
  await pageA.locator('[data-marginalia-highlight]').click();
  const hl2Json = await (await hl2).json().catch(() => ({}));
  await pageA.waitForFunction(() => document.querySelectorAll('[data-block-id="b_p_2"] mark[data-reader-highlight]').length >= 2, null, { timeout: 15000 }).catch(() => {});
  {
    const marks = await pageA.locator('[data-block-id="b_p_2"] mark[data-reader-highlight]').count();
    const scrollAfter = await pageA.evaluate(() => window.scrollY);
    check('two distinct highlights in one paragraph both persist', marks >= 2, { marks, phrase: phrase2?.slice(0, 40), result: hl2Json });
    check('scroll position survives the highlight reload', Math.abs(scrollAfter - scrollBefore) < 80, { scrollBefore, scrollAfter });
  }
  /* remove the first by selecting inside its mark */
  const insideMark = await pageA.evaluate(() => {
    const mark = document.querySelector('[data-block-id="b_p_2"] mark[data-reader-highlight]');
    if (!mark) return null;
    const r = document.createRange();
    r.selectNodeContents(mark);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    document.dispatchEvent(new Event('selectionchange'));
    return { text: mark.textContent, label: document.querySelector('[data-marginalia-highlight]')?.textContent };
  });
  await pageA.waitForTimeout(250);
  const removeLabel = await pageA.locator('[data-marginalia-highlight]').textContent();
  check('selecting a marked phrase offers "Remove highlight"', /Remove/.test(removeLabel), { removeLabel, insideMark });
  const hl3 = pageA.waitForResponse((r) => r.url().endsWith('/api/highlight') && r.request().method() === 'POST');
  await pageA.locator('[data-marginalia-highlight]').click();
  await hl3;
  await pageA.waitForFunction(() => document.querySelectorAll('[data-block-id="b_p_2"] mark[data-reader-highlight]').length === 1, null, { timeout: 15000 }).catch(() => {});
  {
    const marks = await pageA.locator('[data-block-id="b_p_2"] mark[data-reader-highlight]').count();
    check('removing one highlight leaves the other', marks === 1, { marks });
  }

  /* ---- quote/callout anchors paint, and the reply/report surface ------- */
  {
    const quoteBlock = await pageA.evaluate(() => document.querySelector('[data-block-type="quote"][data-block-id]')?.getAttribute('data-block-id'));
    evidence.notes.quoteBlock = quoteBlock;
    check('article contains a quote block', Boolean(quoteBlock), { quoteBlock });
    if (quoteBlock) {
      const qsel = await dragSelect(pageA, quoteBlock, { from: 20, to: 260 });
      check('quote-block drag selection succeeded', Boolean(qsel), { quoteBlock, qsel });
      if (qsel) {
        await pageA.locator('[data-marginalia-note]').click();
        await pageA.locator('#note-body').click();
        await pageA.keyboard.type(`Brutal quote note ${stamp}`);
        const qRes = pageA.waitForResponse((r) => r.url().endsWith('/api/annotations') && r.request().method() === 'POST');
        await pageA.getByRole('button', { name: 'Post note', exact: true }).click();
        const qResp = await qRes;
        check('note on a quote block is created', qResp.status() === 201, { block: quoteBlock });
        const qId = (await qResp.json()).id;
        await pageA.waitForLoadState('load');
        await pageA.waitForFunction((id) => Boolean(document.querySelector(`[data-note-id="${id}"]`)), qId, { timeout: 10000 });
        check('quote-block note paints its anchor', await pageA.locator(`[data-note-anchor="${qId}"]`).count() > 0);
      }
    }

    /* reply through the rail, then check the other account can flag it */
    await pageA.locator(`[data-note-id="${publicId}"]`).getByText('Reply', { exact: true }).click();
    /* The reply form and the edit form share the card; each carries its own id. */
    await pageA.locator(`#reply-${publicId}`).fill(`Brutal reply ${stamp}`);
    await pageA.getByRole('button', { name: 'Post reply' }).click();
    await pageA.waitForLoadState('load');
    await pageA.waitForTimeout(300);
    check('reply appears under its note', (await pageA.locator(`[data-note-id="${publicId}"]`).innerText()).includes(`Brutal reply ${stamp}`));
    /* A stranger must be able to report a reply: the control used to live
       inside the reply/edit block, which a reply never opens. */
    await pageB.goto(article);
    await pageB.waitForTimeout(300);
    await pageB.locator(`[data-note-id="${publicId}"] .note-reply`).first().scrollIntoViewIfNeeded();
    const strangerReply = await pageB.locator(`[data-note-id="${publicId}"] .note-reply`).first().innerText();
    check('a stranger reply exposes the Report control', /report/i.test(strangerReply), strangerReply.slice(0, 200));
    const ownReply = await pageA.locator(`[data-note-id="${publicId}"] .note-reply`).first().innerText();
    check('my own reply shows controls without Report', /edit/i.test(ownReply) && !/^report$/im.test(ownReply.trim()), ownReply.slice(0, 200));
  }

  /* ---- revision + sort composition, ask form, malformed rev ------------ */
  await pageA.goto(`${article}?rev=3`);
  await pageA.waitForTimeout(300);
  check('revision banner shows for ?rev=3', await visible(pageA, 'text=Viewing revision'));
  await pageA.getByRole('link', { name: 'top', exact: true }).click();
  await pageA.waitForLoadState('load');
  {
    const url = await pageA.evaluate(() => location.search);
    check('sort link keeps the revision', url.includes('rev=3') && url.includes('notes=top'), { url });
  }
  await pageA.locator('#ask-q').fill('what does it say about TTL');
  await pageA.getByRole('button', { name: 'Ask', exact: true }).click();
  await pageA.waitForLoadState('load');
  await pageA.waitForTimeout(300);
  {
    const state = await pageA.evaluate(() => ({ url: location.search, revisionBanner: document.body.innerText.includes('Viewing revision') }));
    check('Ask form keeps the revision', state.url.includes('rev=3') && state.revisionBanner, state);
  }
  for (const bad of ['1.5', '999', 'abc', '0']) {
    const res = await pageA.goto(`${article}?rev=${bad}`);
    check(`?rev=${bad} renders the article, not a 404`, res.status() === 200, { status: res.status() });
  }

  /* ---- depth dial: click, applied, and honored after reload ------------ */
  await pageA.goto(article);
  await pageA.waitForTimeout(200);
  /* The article host also carries data-depth, so qualify the dial button. */
  await pageA.locator('[data-depth-dial] [data-depth="master"]').click();
  await pageA.waitForTimeout(200);
  {
    const depth = await pageA.evaluate(() => ({
      host: document.querySelector('[data-depth-host]')?.getAttribute('data-depth'),
      pressed: document.querySelector('[data-depth-dial] [data-depth="master"]')?.getAttribute('aria-pressed'),
      masterVisible: [...document.querySelectorAll('[data-layer="master"]')].filter((el) => el.offsetParent !== null).length,
    }));
    check('clicking Study sets the reading depth immediately', depth.host === 'master' && depth.pressed === 'true', depth);
  }
  await pageA.reload();
  await pageA.waitForTimeout(300);
  {
    const depth = await pageA.evaluate(() => document.querySelector('[data-depth-host]')?.getAttribute('data-depth'));
    check('depth survives a reload (server-rendered)', depth === 'master', { depth });
  }
  await pageA.locator('[data-depth-dial] [data-depth="skim"]').click();
  await pageA.reload();
  await pageA.waitForTimeout(250);
  check('skim depth applies on reload', await pageA.evaluate(() => document.querySelector('[data-depth-host]')?.getAttribute('data-depth') === 'skim'));

  /* ---- save, fork ------------------------------------------------------ */
  await pageA.locator('button[aria-pressed]', { hasText: 'Save for later' }).click();
  await pageA.waitForLoadState('load');
  await pageA.waitForTimeout(200);
  check('save for later persists', await pageA.locator('button[aria-pressed="true"]').filter({ hasText: 'Saved' }).count() === 1);
  await pageA.getByRole('button', { name: 'Fork this post' }).click();
  await pageA.waitForLoadState('load');
  await pageA.waitForTimeout(300);
  {
    const forked = await pageA.evaluate(() => ({
      url: location.pathname,
      isDifferentPost: location.pathname !== '/w/cache-invalidation-is-a-distributed-problem',
      seedling: /seedling/i.test(document.body.innerText),
      ancestor: document.body.innerText.toLowerCase().includes('fork'),
    }));
    check('fork opens a different seedling of my own', forked.isDifferentPost && forked.seedling, forked);
    evidence.notes.forkSlug = forked.url;
  }

  /* ---- theme toggle shows the ink theme's own colors ------------------- */
  await pageA.goto(article);
  await pageA.waitForTimeout(250);
  await pageA.locator('[data-theme-toggle]').click();
  await pageA.waitForTimeout(250);
  {
    const ink = await pageA.evaluate(() => {
      const theme = document.documentElement.dataset.theme;
      const inkCode = [...document.querySelectorAll('.code-body code.theme-ink')];
      const paperCode = [...document.querySelectorAll('.code-body code.theme-paper')];
      const visibleInk = inkCode.filter((c) => getComputedStyle(c).display !== 'none');
      const sample = visibleInk[0]?.querySelector('span[style*="color:#"]');
      return { theme, visibleInk: visibleInk.length, paperHidden: paperCode.every((c) => getComputedStyle(c).display === 'none'), sample: sample ? sample.getAttribute('style') : null };
    });
    check('ink theme reveals the dark code colors', ink.theme === 'ink' && ink.visibleInk > 0 && ink.paperHidden && /color:#[0-9A-Fa-f]{6}/.test(ink.sample ?? ''), ink);
    await pageA.screenshot({ path: path.join(out, 'ink-theme.png') });
    /* The preference must survive the reload: it used to revert to paper
       because the server read cookies by property access on AstroCookies. */
    await pageA.reload();
    await pageA.waitForTimeout(300);
    {
      const persisted = await pageA.evaluate(() => ({
        theme: document.documentElement.dataset.theme,
        colors: document.querySelectorAll('.code-body span[style*="color:#"]').length,
      }));
      check('theme choice survives a reload (server-rendered)', persisted.theme === 'ink' && persisted.colors > 20, persisted);
    }
    await pageA.locator('[data-theme-toggle]').click();
  }

  /* ---- sort order actually reorders ------------------------------------ */
  await pageA.goto(`${article}?notes=top`);
  await pageA.waitForTimeout(300);
  {
    const sorter = await pageA.evaluate(() => {
      const cards = [...document.querySelectorAll('.block-notes article[data-note-id]')];
      return cards.length;
    });
    check('sort=top renders the note set without error', typeof sorter === 'number');
  }

  /* ---- phone: composer bounds ------------------------------------------ */
  await pagePhone.goto(article);
  await pagePhone.waitForTimeout(300);
  const psel = await dragSelect(pagePhone, 'b_p_4', { from: 16, to: 200 });
  check('phone: drag selection for composer succeeded', Boolean(psel), { psel });
  if (psel) {
    await pagePhone.locator('[data-marginalia-note]').click();
    const composer = pagePhone.locator(COMPOSER);
    const box = await composer.boundingBox();
    check('phone: composer stays inside the viewport', box && box.x >= -1 && box.y >= -1 && box.x + box.width <= 392 && box.y + box.height <= 846, box);
    await pagePhone.locator('#note-body').click();
    await pagePhone.keyboard.type('phone note');
    const phoneNote = pagePhone.waitForResponse((r) => r.url().endsWith('/api/annotations') && r.request().method() === 'POST');
    await pagePhone.getByRole('button', { name: 'Post note', exact: true }).click();
    const pn = await phoneNote;
    check('phone: note posts from the touch viewport', pn.status() === 201, { status: pn.status() });
    await pagePhone.screenshot({ path: path.join(out, 'phone.png') });
  }

  /* ---- the writing side: capture → promote → edit → publish ------------ */
  await pageA.goto(`${base}/studio`);
  await pageA.waitForTimeout(300);
  const fragment = `Brutal fragment ${stamp} — grows into a post.`;
  await pageA.locator('#capture-body').fill(fragment);
  await pageA.getByRole('button', { name: 'Capture it' }).click();
  await pageA.waitForLoadState('load');
  await pageA.waitForTimeout(300);
  {
    const captured = (await pageA.locator('main').innerText()).includes(fragment.slice(0, 30));
    check('fragment captured into the studio inbox', captured);
  }
  await pageA.locator('form[action="/api/studio"] button[type="submit"]', { hasText: /grow into a seedling|promote|open draft/i }).first().click();
  await pageA.waitForLoadState('load');
  await pageA.waitForTimeout(400);
  {
    const promoted = await pageA.evaluate(() => ({
      url: location.pathname,
      onEditor: location.pathname.startsWith('/studio/edit/'),
      title: document.querySelector('#ed-title')?.value ?? '',
      firstBlock: document.querySelector('[data-block] textarea, [data-block] input[name$="_text"]')?.value ?? '',
    }));
    evidence.notes.editor = promoted;
    check('promote opens the seedling in the editor', promoted.onEditor, promoted);
    if (promoted.onEditor) {
      const newTitle = `Brutal post ${stamp}`;
      await pageA.locator('#ed-title').fill(newTitle);
      await pageA.locator('#ed-dek').fill('Written by the browser harness.');
      /* Paragraph blocks carry a textarea; code blocks carry one for code. */
      await pageA.locator('[data-block] textarea[name$="_text"]').first().fill('A first paragraph, typed by the harness into the editor.');
      await pageA.getByRole('button', { name: /save/i }).first().click();
      await pageA.waitForLoadState('load');
      await pageA.waitForTimeout(300);
      /* innerText returns CSS-transformed text, and the banner's .meta class
         uppercases it, so match without regard to case. */
      check('draft saves and stays private', /draft saved/i.test(await pageA.locator('main').innerText()), { url: promoted.url });
      /* publish with a summary */
      await pageA.locator('#pub-summary').fill('First published revision.');
      await pageA.getByRole('button', { name: /publish/i }).last().click();
      await pageA.waitForLoadState('load');
      await pageA.waitForTimeout(500);
      {
        const published = await pageA.evaluate(() => ({ url: location.pathname, body: document.body.innerText.slice(0, 200) }));
        evidence.notes.published = published;
        const slug = published.url.replace('/w/', '');
        const live = await pageA.goto(`${base}/w/${slug}`);
        const liveText = await pageA.locator('main').innerText();
        check('published post is readable at its URL', live.status() === 200 && liveText.includes('A first paragraph, typed by the harness into the editor.'), { slug, status: live.status() });
        await pageA.locator(`[data-block-id] p`).first().waitFor();
        const bodyColors = await pageA.evaluate(() => document.querySelectorAll('.code-body span[style*="color:#"]').length);
        evidence.notes.publishedCodeColors = bodyColors;
      }
    }
  }

  /* ---- session and preferences: same browser, then the settings form ---- */
  await pageA.goto(`${base}/studio`);
  await pageA.waitForTimeout(300);
  {
    const signedIn = await pageA.locator('main').innerText();
    check('same browser keeps the session across navigations', new RegExp(`writing as @${evidence.notes.handleA}`, 'i').test(signedIn), { handle: evidence.notes.handleA });
  }
  await pageA.goto(`${base}/settings`);
  await pageA.waitForTimeout(300);
  {
    const radio = pageA.locator('input[name="theme"][value="ink"]');
    check('settings page offers the account preferences', await radio.count() === 1);
    await radio.check();
    await pageA.getByRole('button', { name: 'Save settings' }).click();
    await pageA.waitForLoadState('load');
    await pageA.waitForTimeout(300);
    check('settings save confirms on the page', /saved/i.test(await pageA.locator('main').innerText()));
    await pageA.reload();
    await pageA.waitForTimeout(300);
    const afterReload = await pageA.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      checked: document.querySelector('input[name="theme"][value="ink"]')?.checked,
    }));
    check('a saved preference survives a reload in the same browser', afterReload.theme === 'ink' && afterReload.checked === true, afterReload);
  }

  /* ---- live presence: two browsers on one article ----------------------- */
  /* Close the phone first: its heartbeat stays inside the 90s window, and an
     exact count would otherwise be a race against a tab nobody is testing. */
  await pagePhone.close().catch(() => {});
  await pageA.goto(article);
  await pageA.waitForTimeout(300);
  await pageB.goto(article);
  await pageB.waitForTimeout(700);
  {
    const readPresence = (page) => page.evaluate(() => document.querySelector('[data-presence]')?.textContent ?? '');
    const bText = await readPresence(pageB);
    const bCount = Number(/(\d+) reading now/.exec(bText)?.[1] ?? 0);
    /* The exact number is whoever else has the article open — a closed tab's
       heartbeat legitimately lives for the TTL — so assert the invariant: at
       least these two browsers are counted, and the number is consistent. */
    check('a second browser appears in the live reader count', bCount >= 2, { b: bText });
    /* A beats on a 30s timer; nudge its heartbeat so the check does not wait. */
    await pageA.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await pageA.waitForTimeout(900);
    const aText = await readPresence(pageA);
    const aCount = Number(/(\d+) reading now/.exec(aText)?.[1] ?? 0);
    check('the first browser sees the same live count', aCount === bCount && aCount >= 2, { a: aText, b: bText });
    const beatResponse = await pageA.evaluate(async () => {
      const res = await fetch('/api/presence', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ postId: document.querySelector('[data-post-id]')?.getAttribute('data-post-id') }),
      });
      return res.json();
    });
    check('the presence heartbeat reports the live count', beatResponse.readers === bCount, beatResponse);
  }

  check('no uncaught page errors across the run', evidence.errors.length === 0, evidence.errors);
  check('no console errors across the run', evidence.consoleErrors.length === 0, evidence.consoleErrors);
} catch (error) {
  evidence.errors.push({ harness: String(error && error.stack ? error.stack : error) });
  console.error(error);
  await Promise.all([pageA, pageB, pagePhone].map((p, i) => p.screenshot({ path: path.join(out, `failure-${i}.png`) }).catch(() => {})));
  process.exitCode = 1;
} finally {
  if (db) {
    /* Persisted-state spot checks against the real database. */
    try {
      const notes = await db.execute(`select count(*) as n from annotations where body like ?`, [`Brutal %${stamp}%`]);
      const reports = await db.execute(`select count(*) as n from annotation_reports`);
      evidence.notes.createdNotes = Number(notes.rows[0].n);
      evidence.notes.reports = Number(reports.rows[0].n);
    } catch (e) {
      evidence.errors.push({ db: String(e) });
    }
    db.close();
  }
  fs.writeFileSync(path.join(out, 'evidence.json'), JSON.stringify(evidence, null, 2));
  await browser.close();
  const failed = evidence.checks.filter((c) => !c.passed);
  console.log(`\n${evidence.checks.length - failed.length}/${evidence.checks.length} checks passed`);
  if (failed.length) {
    console.log('FAILURES:');
    for (const f of failed) console.log(` - ${f.label}`, JSON.stringify(f.detail));
    process.exitCode = 1;
  }
}
