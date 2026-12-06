// Shared presentation contracts on real pages with synthetic host data only.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const imported = await import(process.env.MNKB_PLAYWRIGHT_MODULE || 'playwright-core');
const {chromium} = imported.chromium ? imported : imported.default;
const root = fileURLToPath(new URL('../', import.meta.url));
const output = process.env.MNKB_BROWSER_OUTPUT || path.join(root, '.tmp/workbench-ui-verification');
await fs.mkdir(output, {recursive: true});
const candidates = [
  ['template', 'template-workbench.html'], ['search', 'search.html'],
  ['research', 'question-research-workbench.html'], ['comments', 'comment-manager.html'],
  ['proof', 'proof-structure-workbench.html'], ['definition', 'definition-merge-workbench.html'],
  ['title', 'title-refactor-workbench.html'], ['htmlmd', 'htmlmd-studio.html'],
  ['synonyms', 'tests/fixtures/synonym-library-workbench.html'],
  ['demo', 'resources/scene-workflow-design/html-demo/index.html'],
  ['acceptance', 'resources/scene-workflow-design/html-demo/installed.html'],
];
const pages = [], skipped = [];
for (const entry of candidates) {
  try { await fs.access(path.join(root, entry[1])); pages.push(entry); }
  catch (error) {
    // Private design documents are optional in a public source checkout.
    if (error.code === 'ENOENT' && entry[1].startsWith('resources/scene-workflow-design/')) skipped.push(entry[1]);
    else throw error;
  }
}
const allowed = new Set(JSON.parse(await fs.readFile(path.join(root, 'build/payload.json'), 'utf8')));
pages.forEach(([, file]) => allowed.add(file));
const server = http.createServer(async (req, res) => {
  const file = decodeURIComponent(new URL(req.url, 'http://localhost').pathname.slice(1));
  if (!allowed.has(file)) return res.writeHead(404).end();
  try {
    res.setHeader('Content-Type', file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.json') ? 'application/json' : 'text/html');
    res.end(await fs.readFile(path.join(root, file)));
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const report = {checks: [], errors: [], screenshots: [], skipped};
const browser = await chromium.launch({executablePath: process.env.MNKB_BROWSER_EXECUTABLE || undefined, headless: true, args: ['--use-mock-keychain', '--password-store=basic']});
const frame = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
try {
  const context = await browser.newContext({reducedMotion: 'reduce'});
  await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await context.addInitScript(() => { window.MNKBBridge = {postMessage: () => true}; window.__nativeShim = () => true; });
  for (const [name, file] of pages.filter(([name]) => !process.env.MNKB_UI_PAGES || process.env.MNKB_UI_PAGES.split(',').includes(name))) {
    const page = await context.newPage();
    page.on('pageerror', e => report.errors.push({page: name, message: e.message}));
    await page.setViewportSize({width: 1440, height: 900});
    await page.goto(`${origin}/${file}`, {waitUntil: 'commit'});
    await page.waitForFunction(name => {
      if (name === 'template') return typeof window.loadTemplateWorkbenchData === 'function';
      if (name === 'search') return typeof window.setCardsForDataset === 'function';
      if (name === 'research') return typeof window.loadResearchWorkbenchData === 'function';
      if (name === 'comments') return window.Bridge?.loadCommentData && document.querySelector('.comment-workspace');
      if (name === 'proof') return typeof window.loadProofStructureWorkbenchData === 'function';
      if (name === 'definition') return typeof window.loadDefinitionMergeWorkbenchData === 'function';
      if (name === 'htmlmd') return document.querySelector('#primaryTypeList')?.children.length > 0;
      return document.readyState !== 'loading';
    }, name);
    await page.evaluate(name => {
      const title = '有界线性算子与紧性：定义、基本性质以及在连续映射下的结构保持';
      if (name === 'template') {
        window.loadTemplateWorkbenchData({noteId: 'ui-template', noteTitle: title});
        document.querySelector('[data-preset="basic"]').click();
      } else if (name === 'search') {
        window.setCardsForDataset('knowledge', Array.from({length: 12}, (_, i) => ({id: `ui-${i}`, title: `${title} ${i + 1}`, type: ['定义', '归类', '命题'][i % 3]})));
      } else if (name === 'research') {
        const node = (noteId, role, title, text) => ({noteId, role, title, revision: 'ui-rev', fields: [{name: role === 'question' ? '问题详情' : '思路详情', comments: [{index: 1, editable: true, type: 'TextNote', text}]}]});
        window.loadResearchWorkbenchData({entry: {noteId: 'ui-question'}, rootQuestion: node('ui-question', 'question', title, '连续映射在紧集上是否保持紧性？\n核对定义与每项假设。'), ideas: [node('ui-idea', 'idea', '从开覆盖定义开始', '先取像集的开覆盖，再取原像。')], summaries: []});
      } else if (name === 'comments') {
        window.Bridge.loadCommentData({noteId: 'ui-comments', noteTitle: title, revision: 'ui-rev', comments: Array.from({length: 18}, (_, index) => index === 4 ? {index, originalType: 'HtmlNote', type: 'HtmlComment', text: '<b>证明：</b>'} : {index, originalType: 'TextNote', type: 'textComment', text: `评论 ${index + 1}：从定义出发核对适用条件。保留原评论顺序，并检查长内容的换行与选择。`})});
      } else if (name === 'proof') {
        const comments = [
          {index: 1, detailedType: 'markdownComment', htmlMarkdownType: 'goal', htmlMarkdownContent: '证明连续映射保持紧性'},
          {index: 2, detailedType: 'markdownComment', htmlMarkdownType: 'step', htmlMarkdownContent: '取像集的开覆盖并考察原像'},
          {index: 3, detailedType: 'mergedMarkdownComment', markdown: true, text: '设 $f:X \\to Y$ 连续，且 $K \\subset X$ 紧。\n\n取 $f(K)$ 的任意开覆盖 $\\{U_i\\}_{i \\in I}$。连续性保证原像为开集。'},
          {index: 4, detailedType: 'textComment', text: '利用紧性选取有限子覆盖，再映回像集。核对结论仅依赖紧性与连续性。'},
          {index: 5, detailedType: 'markdownComment', htmlMarkdownType: 'check', htmlMarkdownContent: '检查定义域与值域条件。'},
        ];
        window.loadProofStructureWorkbenchData({noteId: 'ui-proof', noteTitle: title, revision: 'ui-rev', requestId: 1, field: {name: '证明', index: 0, startIndex: 1, endIndex: 5, commentIndices: comments.map(x => x.index)}, comments});
      } else if (name === 'definition') {
        const nodes = prefix => Array.from({length: 5}, (_, i) => ({noteId: `${prefix}-${i}`, title: `${title}：${['基本性质', '充分条件', '等价刻画', '典型例子', '相关命题'][i]}`, shortTitle: ['基本性质', '充分条件', '等价刻画', '典型例子', '相关命题'][i], subtype: '性质', knowledgeCount: i + 1, nestedCount: 0, depth: 0}));
        window.loadDefinitionMergeWorkbenchData({revision: 'ui-rev', canExecute: true, canSwap: true, errors: [], sourceDefinition: {noteId: 'ui-source', title}, targetDefinition: {noteId: 'ui-target', title: '紧空间与紧算子'}, sourceNodes: nodes('s'), targetNodes: nodes('t')});
      } else if (name === 'htmlmd') {
        window.studioFixture = {noteId: 'ui-htmlmd', noteTitle: title, revision: 'rev1', requestId: 1, uiContext: {preferredCommentIndex: 0}, comments: [{index: 0, originalType: 'TextNote', type: 'textComment', text: '从定义开始整理证明。'}]};
        window.firstStudioReceipt = window.Bridge.loadCommentData(window.studioFixture);
      }
    }, name);
    if (name === 'htmlmd') {
      assert.deepEqual(await page.evaluate(() => window.firstStudioReceipt), {accepted: true, requestId: 1, revision: 'rev1'});
      const editor = page.locator('#sourceTextarea');
      await editor.fill('未提交的编辑');
      const refresh = (requestId, extra = {}) => page.evaluate(([id, extra]) =>
        window.Bridge.loadCommentData({...window.studioFixture, uiContext: {}, requestId: id, ...extra}), [requestId, extra]);
      assert.equal((await refresh(2)).accepted, true);
      assert.equal((await refresh(1, {revision: 'older'})).accepted, false);
      assert.equal(await editor.inputValue(), '未提交的编辑');
      assert.equal((await refresh(3, {revision: 'rev3', comments: [{index: 0, originalType: 'TextNote', text: '新位置的其他评论'}]})).accepted, true);
      assert(await editor.isDisabled(), 'reused positions must lose the previous edit selection');
      const rows = [0, 1].map(index => ({index, originalType: 'TextNote', text: '批量修改'}));
      await refresh(4, {revision: 'rev4', uiContext: {preferredCommentIndex: 0}, comments: rows});
      const expectedMarkup = await page.locator('#markupOutput').inputValue();
      await page.locator('#selectAllBtn').click();
      await page.locator('#applyBatchBtn').click();
      await refresh(5, {revision: 'rev5', comments: rows.map(row => ({...row, markdown: true, text: expectedMarkup}))});
      assert.equal(await page.locator('.candidate-check:checked').count(), 2, 'verified batch edits keep their selection');
      const identified = {originalType: 'TextNote', index: 0, text: '相同文字', studioSourceKey: 'first'};
      await refresh(6, {revision: 'rev6', uiContext: {preferredCommentIndex: 0}, comments: [identified]});
      await refresh(7, {revision: 'rev7', comments: [{...identified, studioSourceKey: 'second'}]});
      assert(await editor.isDisabled(), 'identical text on a different native comment must not inherit the selection');
      report.checks.push('HtmlMD acknowledges snapshots, retains drafts and confirmed batch selections, and drops replaced selections');
    }
    if (name === 'comments') await page.waitForFunction(() => !state.isCommentsRendering);
    if (name === 'search') await page.waitForFunction(() => document.querySelectorAll('.card').length === 12 && !state.isRenderingResults);
    if (name === 'proof') {
      assert(await page.locator('#canvasPanel').isVisible(), 'structured proof opens on the map');
      await page.locator('#readMode').click();
      await page.locator('#readerBody mjx-container svg').first().waitFor();
    }
    for (const theme of ['light', 'dark']) {
      await page.emulateMedia({colorScheme: theme});
      await page.evaluate(theme => { if (document.documentElement.hasAttribute('data-theme')) document.documentElement.dataset.theme = theme; }, theme);
      for (const [width, height] of [[1440, 900], [1024, 768], [390, 844], [320, 600]]) {
        await page.setViewportSize({width, height});
        await frame(page);
        const layout = await page.evaluate(() => ({viewport: innerWidth, document: document.documentElement.scrollWidth, body: document.body.scrollWidth, font: getComputedStyle(document.body).fontFamily, overflow: [...document.querySelectorAll('body *')].map(el => ({el: el.tagName + '.' + el.className, right: el.getBoundingClientRect().right, width: el.getBoundingClientRect().width})).filter(x => x.right > innerWidth + 1).slice(0, 8)}));
        if (layout.document > width + 1 || layout.body > width + 1) await page.screenshot({path: path.join(output, `${name}-overflow.png`)});
        assert(layout.document <= width + 1 && layout.body <= width + 1, `${name}/${theme}/${width}: overflow ${JSON.stringify(layout)}`);
        assert(!/Times New Roman/.test(layout.font), `${name}: missing system typography`);
        if (name === 'research') {
          const title = await page.locator('.heading h1').boundingBox();
          assert(title.width >= Math.min(180, width - 32), `research title squeezed at ${width}: ${title.width}`);
          assert(title.height < 65, `research title stacked vertically at ${width}`);
        }
        if (name === 'template') {
          const action = await page.locator('#createBtn').boundingBox();
          assert(action.y >= 0 && action.y + action.height <= height + 1, `template action unreachable at ${width}`);
        }
        if (name === 'search') {
          const contrast = await page.locator('.card-type').first().evaluate(el => {
            const ctx = document.createElement('canvas').getContext('2d');
            const luminance = css => {
              ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = css; ctx.fillRect(0, 0, 1, 1);
              const rgb = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
              return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
            };
            const css = getComputedStyle(el), a = luminance(css.color), b = luminance(css.backgroundColor);
            return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
          });
          assert(contrast >= 4.5, `type label contrast too low: ${contrast}`);
        }
        report.checks.push({page: name, theme, width, height});
        if (theme === 'light' && (width === 1440 || width === 390) || theme === 'dark' && width === 390 && ['template', 'search', 'research', 'proof'].includes(name)) {
          const image = `${name}-${theme}-${width}.png`;
          await page.screenshot({path: path.join(output, image)});
          report.screenshots.push(image);
        }
      }
    }
    await page.emulateMedia({colorScheme: 'light'});
    await page.setViewportSize({width: 390, height: 844});
    if (name === 'research') {
      const editor = page.locator('.comment-editor').first();
      await editor.fill('修改后的证明思路：先核对定义，再构造有限子覆盖。');
      await page.locator('#saveBtn').click();
      await page.evaluate(() => Bridge.completeAction({success: false, message: '写入失败，草稿已保留'}));
      assert.equal(await editor.inputValue(), '修改后的证明思路：先核对定义，再构造有限子覆盖。');
      assert(await page.locator('#saveBtn').isEnabled());
      await page.locator('[data-note-id="ui-idea"]').click();
      await page.locator('[data-note-id="ui-question"]').click();
      assert.equal(await editor.inputValue(), '修改后的证明思路：先核对定义，再构造有限子覆盖。');
      await page.screenshot({path: path.join(output, 'research-save-failure.png')});
      report.checks.push({page: name, behavior: 'failed save and node switching preserve draft and retry'});
    } else if (name === 'search') {
      await page.evaluate(() => {
        applyFilterPanelState(false, {skipSave: true});
        dismissFilterPanel({restoreToggleFocus: true});
        document.getElementById('searchInput').focus();
        setRefreshReloading(true); setRefreshReloading(false);
      });
      await frame(page);
      assert(await page.locator('#searchInput').evaluate(el => el === document.activeElement), 'closing filters must not steal subsequent input focus');
      assert.equal(await page.locator('#refreshBtn svg').count(), 1);
      await page.locator('#searchInput').fill('紧性');
      await page.waitForFunction(() => !state.isRenderingResults);
      assert.equal(await page.locator('#toggleFiltersBtn').getAttribute('aria-expanded'), 'false');
      report.checks.push({page: name, behavior: 'static icons and saved filter collapse survive state updates'});
    } else if (name === 'demo') {
      await page.reload({waitUntil: 'domcontentloaded'});
      assert(await page.locator('#page-content').innerText());
      report.checks.push({page: name, behavior: 'generated demo remains runnable after reload'});
    }
    await page.close({runBeforeUnload: false});
    console.log(`PASS ${name}: light/dark, desktop/tablet/narrow widths`);
  }
  assert.deepEqual(report.errors, []);
  report.result = 'passed';
} catch (error) {
  report.result = 'failed';
  report.failure = error.stack;
  throw error;
} finally {
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
