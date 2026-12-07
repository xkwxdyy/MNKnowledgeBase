'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const controller = fs.readFileSync(resolveRuntimePath('knowledgebaseWebController.js'), 'utf8');
const utils = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');
const locatorStart = controller.indexOf('knowledgebaseWebController.prototype.focusFirstExcerptInDocument = ');
const locatorEnd = controller.indexOf('knowledgebaseWebController.prototype.copyMarkdownLink = ', locatorStart);
assert(locatorStart > 0 && locatorEnd > locatorStart);
async function locate({ primaryPage = 8, selectionPage, merged = false, pageCount = 20, changeWindow = false, missingController = false } = {}) {
  const jumps = [], source = { noteId: 'SOURCE', docMd5: 'DOC', startPage: primaryPage, comments: [] };
  if (selectionPage !== undefined) source.excerptPic = { selLst: [{ pageNo: selectionPage }] };
  const target = merged ? { noteId: 'TARGET', comments: [{ type: 'LinkNote', noteid: 'SOURCE' }] } : source;
  const util = { currentWindow: 'W', currentNotebookId: 'BOOK', currentDocmd5: changeWindow ? 'OTHER' : 'DOC',
    showHUD() {}, copyJSON() {}, openDoc(id) { this.currentDocmd5 = id; },
    async delay() { if (changeWindow) this.currentWindow = 'OTHER-WINDOW'; },
    currentDocController: missingController ? null : { document: { pageCount }, currPageIndex: -1, setPageAtIndex(index) { jumps.push(index); } },
  };
  const context = vm.createContext({ knowledgebaseWebController: function() {}, MNUtil: util,
    MNNote: { new: id => id === 'SOURCE' ? source : target }, MNComment: { getCommentType: () => 'mergedTextComment' } });
  vm.runInContext(controller.slice(locatorStart, locatorEnd), context);
  return { success: await new context.knowledgebaseWebController().focusFirstExcerptInDocument(target.noteId), jumps };
}
(async () => {
  {
    let options, completed = false;
    const start = controller.indexOf('knowledgebaseWebController.prototype.copyMarkdownLink = ');
    const end = controller.indexOf('// ========================================', start);
    const context = vm.createContext({ knowledgebaseWebController: function() {},
      MNNote: { new: () => ({ noteURL: 'note-url' }) },
      MNUtil: { showHUD() {}, copy() { throw Error('clipboard failed'); } },
      KnowledgeBaseUtils: { addErrorLog() {} },
      KnowledgeBaseTemplate: { copyMarkdownLinkWithQuickPhrases(note, text, opts) { options = opts; } },
    });
    vm.runInContext(controller.slice(start, end), context);
    const native = new context.knowledgebaseWebController();
    const pending = native.copyMarkdownLink('SOURCE').then(result => { completed = true; return result; });
    await Promise.resolve();
    assert.equal(completed, false, 'copy completion must await the menu choice');
    assert.equal(options.showSuccessHUD, false);
    options.onComplete(false);
    assert.equal(await pending, false, 'cancelling the copy menu cannot count as success');
    assert.equal(await native.copyNoteURL('SOURCE'), false, 'clipboard failures must propagate to action completion');
  }
  for (const merged of [false, true]) {
    assert.deepEqual((await locate({ merged })).jumps, [7], 'text excerpts must locate their actual source page');
    assert.deepEqual((await locate({ merged, selectionPage: 10 })).jumps, [9]);
    assert.deepEqual((await locate({ merged, selectionPage: NaN })).jumps, [7], 'invalid image page must retain the text-source fallback');
    assert.deepEqual((await locate({ merged, pageCount: 4 })).jumps, [3]);
  }
  for (const options of [{ changeWindow: true }, { missingController: true }]) {
    const result = await locate(options); assert.equal(result.success, false); assert.deepEqual(result.jumps, []);
  }
  const start = controller.indexOf('function runUndoGroupingWithoutGlobalDBRefresh(');
  const end = controller.indexOf('\nasync function refreshSearchMutationNotes', start);
  for (const mode of ['swallow', 'duplicate', 'deferred']) {
    let writes = 0, delayed;
    const context = vm.createContext({ Date, MNUtil: { currentNotebookId: 'BOOK', undoGroupingNotRefresh(fn) {
      if (mode === 'deferred') { delayed = fn; return; }
      try { fn(); if (mode === 'duplicate') fn(); } catch (_) {}
    } } });
    vm.runInContext(controller.slice(start, end), context);
    if (mode === 'swallow') assert.throws(() => context.runUndoGroupingWithoutGlobalDBRefresh(() => { throw Error('native callback failure'); }), /native callback failure/);
    if (mode === 'duplicate') { context.runUndoGroupingWithoutGlobalDBRefresh(() => { writes++; }); assert.equal(writes, 1); }
    if (mode === 'deferred') { assert.throws(() => context.runUndoGroupingWithoutGlobalDBRefresh(() => { writes++; }), /未完成/); delayed(); assert.equal(writes, 0); }
  }
  let deferred = 0, pending = true;
  const context = vm.createContext({ console, Map, Set, WeakMap, KnowledgeBaseUtils: {},
    KnowledgeBaseDefinitionConcept: { getRuntime: () => ({ isPending: () => pending, deferMakeCard() { deferred++; return true; } }) } });
  vm.runInContext(utils.slice(0, utils.indexOf('\nclass KnowledgeBaseIndexer')) + '\nthis.T=KnowledgeBaseTemplate;', context);
  context.T.shouldAutoAddToReview = () => false;
  context.T.assertMakeCardTemplateAvailable = () => { throw Error('reached synchronous make preflight'); };
  for (const method of ['makeNote', 'makeCard']) {
    pending = true;
    const call = () => method === 'makeNote' ? context.T.makeNote({ noteId: 'SOURCE' }, false, false, false, { requireSynchronous: true })
      : context.T.makeCard({ noteId: 'SOURCE' }, false, false, { requireSynchronous: true });
    assert.throws(call, /后台识别/); assert.equal(deferred, 0, 'search mutation must never register a later make callback');
    pending = false; assert.throws(call, /reached synchronous make preflight/); assert.equal(deferred, 0);
  }
  console.log('search read actions: document pages, context changes, native callback completion and synchronous make guards passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
