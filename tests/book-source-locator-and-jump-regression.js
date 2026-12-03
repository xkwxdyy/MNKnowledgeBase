'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = process.env.MNKB_TEST_ROOT || path.resolve(__dirname, '..');
const mainSource = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
const webControllerSource = fs.readFileSync(path.join(root, 'knowledgebaseWebController.js'), 'utf8');
const searchResultsSource = fs.readFileSync(path.join(root, 'scripts/search/app-ui-results.js'), 'utf8');
const searchInteractionsSource = fs.readFileSync(path.join(root, 'scripts/search/app-ui-interactions.js'), 'utf8');

(async () => {
  // 1. Verify menu item & JSB selector parity for openBookReadingLibrary:
  assert.match(mainSource, /openBookReadingLibrary:\s*async\s*function\s*\(button\)/, 'JSB instance method openBookReadingLibrary: must be defined');
  assert.match(mainSource, /indentedTableItem\(['"]📖 书目顺读库（按节推送 Pinner）['"],\s*['"]openBookReadingLibrary:['"]\)/, 'Quick access menu must wire openBookReadingLibrary:');

  // 2. Verify attachCardSourceOccurrences enriches search/export cards without mutating originals
  const attachStart = mainSource.indexOf('MNKnowledgeBaseClass.prototype.attachCardSourceOccurrences = function');
  const attachEnd = mainSource.indexOf('MNKnowledgeBaseClass.prototype.buildActualSearchIndexExportData = function');
  assert(attachStart > 0 && attachEnd > attachStart);
  const attachCtx = vm.createContext({
    MNKnowledgeBaseClass: function() {},
    KnowledgeBaseChapterPrep: {
      loadCardSourceLocators: () => ({
        schema: 'mnkb.card-source-locators.v1',
        updatedAt: 100,
        byCardId: {
          CARD_1: [
            { bookId: 'fixture_volume_a', bookTitle: '示例教材甲', docMd5: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', itemRef: 'Thm 1.1', printedPage: 7, pdfPage: 10, hasProof: true }
          ]
        }
      })
    }
  });
  vm.runInContext(mainSource.slice(attachStart, attachEnd), attachCtx);
  const origCard1 = { id: 'CARD_1', title: 'Frostman' };
  const origCard2 = { id: 'CARD_2', title: 'Other' };
  const enriched = attachCtx.MNKnowledgeBaseClass.prototype.attachCardSourceOccurrences([origCard1, origCard2]);
  assert.equal(origCard1.sourceOccurrences, undefined, 'Must not mutate source card object in place');
  assert.equal(enriched[0].sourceOccurrences.length, 1);
  assert.equal(enriched[0].sourceOccurrences[0].pdfPage, 10);
  assert.equal(enriched[1].sourceOccurrences, undefined);

  // 3. Verify openDocumentAtPage & focusFirstExcerptInDocument fallback when card has NO excerpt block
  const focusStart = webControllerSource.indexOf('knowledgebaseWebController.prototype.focusFirstExcerptInDocument = async function');
  const copyStart = webControllerSource.indexOf('knowledgebaseWebController.prototype.copyMarkdownLink = async function');
  assert(focusStart > 0 && copyStart > focusStart);

  const openedDocs = [];
  const jumpedPages = [];
  const alertCalls = [];
  let currentDocMd5 = '';
  const wcCtx = vm.createContext({
    Number, String, Array, Set, Promise, Error, Math,
    knowledgebaseWebController: function() {},
    MNNote: {
      new: id => (id === 'EXCERPTLESS_SINGLE' || id === 'EXCERPTLESS_MULTI')
        ? { noteId: id, comments: [] }
        : null
    },
    KnowledgeBaseChapterPrep: {
      getCardSourceOccurrences: id => {
        if (id === 'EXCERPTLESS_SINGLE') {
          return [{ bookTitle: '示例教材乙', docMd5: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', itemRef: '定理 2.1', printedPage: 11, pdfPage: 14 }];
        }
        if (id === 'EXCERPTLESS_MULTI') {
          return [
            { bookTitle: '示例教材甲', docMd5: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', itemRef: 'Thm 1.1', pdfPage: 10 },
            { bookTitle: '示例教材丙', docMd5: 'cccccccccccccccccccccccccccccccc', itemRef: 'Thm 3.1', pdfPage: 30 }
          ];
        }
        return [];
      }
    },
    UIAlertView: {
      showWithTitleMessageStyleCancelButtonTitleOtherButtonTitlesTapBlock(title, msg, style, cancel, buttons, cb) {
        alertCalls.push({ title, buttons: Array.from(buttons) });
        cb(null, 2); // Pick second book (Sample C p.30)
      }
    },
    MNUtil: {
      currentWindow: {},
      currentNotebookId: 'NB_1',
      get currentDocmd5() { return currentDocMd5; },
      docMapSplitMode: 0,
      openDoc(md5) {
        openedDocs.push(md5);
        // Simulate MarginNote storing lowercase docMd5 internally
        currentDocMd5 = String(md5).toLowerCase();
      },
      delay: async () => {},
      showHUD() {},
      copyJSON() {},
      currentDocController: {
        document: { pageCount: 500 },
        currPageIndex: 0,
        setPageAtIndex(idx) {
          this.currPageIndex = idx;
          jumpedPages.push(idx);
        }
      }
    }
  });
  vm.runInContext(webControllerSource.slice(focusStart, copyStart), wcCtx);
  const controller = new wcCtx.knowledgebaseWebController();

  // 3a. Single-book excerpt-less card jumps directly without alert, converting 1-based pdfPage=14 to 0-based pageIndex=13
  const okSingle = await controller.focusFirstExcerptInDocument('EXCERPTLESS_SINGLE');
  assert.equal(okSingle, true);
  assert.equal(wcCtx.MNUtil.docMapSplitMode, 1, 'Pure mindmap mode switches to split view on PDF jump');
  assert.equal(jumpedPages[0], 13);
  assert.equal(alertCalls.length, 0);

  // 3b. Multi-book excerpt-less card prompts book selector and jumps to chosen book (Sample C pdfPage=30 -> index 29)
  const okMulti = await controller.focusFirstExcerptInDocument('EXCERPTLESS_MULTI');
  assert.equal(okMulti, true);
  assert.equal(alertCalls.length, 1);
  assert.equal(alertCalls[0].buttons.length, 2);
  assert.equal(jumpedPages[1], 29);

  // The original study set and window still own the asynchronously displayed source menu.
  const originalWindow = wcCtx.MNUtil.currentWindow;
  for (const change of ['notebook', 'window', 'database', 'removed']) {
    const navigationCount = openedDocs.length;
    const pageCount = jumpedPages.length;
    wcCtx.UIAlertView.showWithTitleMessageStyleCancelButtonTitleOtherButtonTitlesTapBlock = (...args) => {
      if (change === 'notebook') wcCtx.MNUtil.currentNotebookId = 'OTHER';
      else if (change === 'window') wcCtx.MNUtil.currentWindow = {};
      else if (change === 'database') wcCtx.MNUtil.dbFolder = '/another-db';
      else wcCtx.KnowledgeBaseChapterPrep.getCardSourceOccurrences = () => [];
      args.at(-1)(null, 1);
    };
    assert.equal(await controller.focusFirstExcerptInDocument('EXCERPTLESS_MULTI'), false);
    assert.equal(openedDocs.length, navigationCount);
    assert.equal(jumpedPages.length, pageCount);
    wcCtx.MNUtil.currentNotebookId = 'NB_1';
    wcCtx.MNUtil.currentWindow = originalWindow;
    delete wcCtx.MNUtil.dbFolder;
  }

  const zip = require('node:zlib');
  const urls = [];
  const errors = [];
  const util = wcCtx.MNUtil;
  util.showHUD = message => errors.push(String(message));
  wcCtx.NSURL = { URLWithString: url => url };
  util.compressAndEncode = data => zip.gzipSync(JSON.stringify(data)).toString('base64');
  util.app = { openURL(url) {
    const prefix = 'marginnote4app://uistatus/';
    assert.ok(url.startsWith(prefix));
    urls.push(JSON.parse(zip.gunzipSync(Buffer.from(decodeURIComponent(url.slice(prefix.length)), 'base64'))));
  } };
  const dc = util.currentDocController;
  dc.pageNoFromIndex = n => n + 12;
  dc.indexFromPageNo = n => n - 12;
  const target = 'b'.repeat(64);
  for (const fraction of [0, '0.33', 1]) {
    assert.equal(await controller.openDocumentAtPage(target, 42, fraction), true);
    assert.deepEqual(urls.at(-1), {topicid:'NB_1', bookmd5:target, booksplit:1,
      booklocation:{currpage:53,currpagepercent:Number(fraction)}});
  }
  const count = urls.length;
  for (const fraction of [null, '', 'x', true, -1, 1.01]) assert.equal(await controller.openDocumentAtPage(target, 42, fraction), false);
  for (const page of [0, 501, 2.5, undefined]) assert.equal(await controller.openDocumentAtPage(target, page, 0.4), false);
  assert.equal(urls.length, count);
  dc.indexFromPageNo = () => -1;
  assert.equal(await controller.openDocumentAtPage(target, 42, 0.5), true);
  assert.equal(urls.length, count);
  assert.equal(jumpedPages.at(-1), 41);
  assert.match(errors.at(-1), /无法定位段落/);
  util.openDoc = () => {};
  assert.equal(await controller.openDocumentAtPage('c'.repeat(64), 48, 0.5), false);
  assert.equal(jumpedPages.at(-1), 41);
  assert.equal(urls.length, count);
  util.openDoc = () => { util.currentNotebookId = 'NOW_ANOTHER'; };
  assert.equal(await controller.openDocumentAtPage('c'.repeat(64), 10, 0.4), false);
  assert.match(errors.at(-1), /学习集已变化/);
  assert.equal(urls.length, count);

  // 4. Verify search WebView inspector hook & bridge action wiring
  assert.match(searchResultsSource, /inspector-section--sources/, 'Inspector must render sourceOccurrences section');
  assert.match(searchInteractionsSource, /openBookSourcePage/, 'Inspector click must dispatch openBookSourcePage bridge call');
  assert.match(webControllerSource, /case "openBookSourcePage":/, 'WebController must handle openBookSourcePage');

  assert.match(searchResultsSource, /inspectorPageFraction = String\(occ.pageFraction\)/);
  assert.match(searchInteractionsSource, /pageFraction: Number\(rawFraction\)/);
  assert.match(webControllerSource, /config.params.pageFraction/);
  console.log('Book source locator, menu binding, and excerpt-less PDF page jump regression passed.');
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
