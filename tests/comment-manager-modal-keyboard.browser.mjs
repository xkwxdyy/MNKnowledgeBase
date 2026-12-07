// Production modal layout with a visual viewport independent of the layout viewport.
import { fulfillRuntimeRequest } from './support/runtime-browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const {chromium} = await import(process.env.MNKB_PLAYWRIGHT_MODULE || 'playwright-core');
const output = process.env.MNKB_BROWSER_OUTPUT ? new URL('file://' + process.env.MNKB_BROWSER_OUTPUT.replace(/\/$/, '') + '/') : new URL('../.tmp/comment-modal-keyboard-20261031/', import.meta.url);
await fs.mkdir(output, {recursive: true});
const commentManagerURL = 'http://comment-manager.test/comment-manager.html';
const browser = await chromium.launch({ args: ['--use-mock-keychain', '--password-store=basic'],executablePath: process.env.MNKB_BROWSER_EXECUTABLE || undefined, headless: true});
try {
  const page = await browser.newPage({viewport: {width: 1000, height: 650}, hasTouch: true});
  const errors = [], results = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.keyboardViewport = Object.assign(new EventTarget(), {height: 650, offsetTop: 0});
    Object.defineProperty(window, 'visualViewport', {value: window.keyboardViewport});
  });
  await page.route('http://comment-manager.test/**', fulfillRuntimeRequest);
  await page.goto(commentManagerURL);
  await page.evaluate(() => {
    postToNative = () => {};
    Bridge.loadCommentData({noteId: 'keyboard-fixture', revision: 'r1', comments: [
      {index: 0, type: 'textComment', originalType: 'TextNote', text: '显示文本'},
      {index: 1, type: 'textComment', originalType: 'TextNote', text: '链接材料'},
    ]});
    replaceSelection([0, 1]); updateUI(); openInlineMergeModal();
  });
  await page.locator('#mergeCookingText').focus();
  await page.locator('#mergeBuilderText').fill('还是局部凸的');
  await page.locator('#mergeBuilderLink').fill('marginnote4app://note/synthetic');
  for (const [height, offsetTop, event] of [[300, 0, 'resize'], [260, 120, 'scroll'], [400, 30, 'resize'], [650, 0, 'resize']]) {
    for (const id of ['mergeBuilderText', 'mergeBuilderLink', 'mergeCookingText']) {
      await page.evaluate(({height, offsetTop, event, id}) => {
        Object.assign(window.keyboardViewport, {height, offsetTop});
        document.getElementById(id).focus({preventScroll: true});
        window.keyboardViewport.dispatchEvent(new Event(event));
      }, {height, offsetTop, event, id});
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const geometry = await page.evaluate(id => {
        const input = document.getElementById(id), body = input.closest('.modal-body');
        const rect = input.getBoundingClientRect(), bounds = body.getBoundingClientRect();
        const overlay = input.closest('.modal-overlay').getBoundingClientRect();
        const footer = input.closest('.modal').querySelector('.modal-footer').getBoundingClientRect();
        return {top: rect.top, bottom: rect.bottom, bodyTop: bounds.top, bodyBottom: bounds.bottom,
          overlayTop: overlay.top, overlayBottom: overlay.bottom, footerBottom: footer.bottom,
          focused: document.activeElement.id};
      }, id);
      assert.equal(geometry.focused, id);
      assert.equal(geometry.overlayTop, offsetTop);
      assert.equal(geometry.overlayBottom, height + offsetTop);
      assert(geometry.top >= geometry.bodyTop - 1, JSON.stringify({id, height, geometry}));
      if (id !== 'mergeCookingText') assert(geometry.bottom <= geometry.bodyBottom + 1, JSON.stringify({id, height, geometry}));
      assert(geometry.footerBottom <= height + offsetTop, JSON.stringify(geometry));
      results.push({height, offsetTop, id, ...geometry});
    }
    if (height === 300) await page.screenshot({path: new URL('keyboard-visible.png', output).pathname});
  }
  assert.equal(await page.locator('#mergeBuilderText').inputValue(), '还是局部凸的');
  assert.equal(await page.locator('#mergeBuilderLink').inputValue(), 'marginnote4app://note/synthetic');
  await page.locator('#mergeInsertInlineLinkBtn').click();
  assert.equal(await page.locator('#mergeCookingText').inputValue(), '[还是局部凸的](marginnote4app://note/synthetic)');
  assert.equal(await page.locator('#mergeInlineConfirmBtn').isEnabled(), true);
  await page.locator('#mergeInlineCancelBtn').click();
  assert.equal(await page.locator('#mergeInlineModal').getAttribute('aria-hidden'), 'true');
  assert.deepEqual(errors, []);
  await fs.writeFile(new URL('browser.json', output), JSON.stringify({results, errors}, null, 2));
  console.log('comment modal keyboard: viewport resize, pan, focus, retained input, insertion and cancel passed');
} finally { await browser.close(); }
