'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const mainSource = fs.readFileSync(resolveRuntimePath('main.js'), 'utf8');

function between(source, first, last) {
  const start = source.indexOf(first);
  const end = source.indexOf(last, start);
  assert.ok(start >= 0 && end > start, `Missing marker: ${first}`);
  return source.slice(start, end);
}

const handler = between(mainSource, '    onAddonBroadcast: async function (sender) {', '\n  }, \n  \n  /*=== 类成员');

const windowObj = {};
const owner = { window: windowObj };
const hudMessages = [];
const errors = [];
const makeCalls = [];
const classificationCalls = [];
const undoCalls = [];
const focusCalls = [];

const notes = {
  'NOTE-1': {
    noteId: 'NOTE-1',
    notebookId: 'STUDY',
    noteTitle: '【定义 >> 测试】; 局部逆',
    focusInMindMap(duration) {
      focusCalls.push({ noteId: 'NOTE-1', duration });
    },
  },
  'FOCUS-1': {
    noteId: 'FOCUS-1',
    notebookId: 'STUDY',
    noteTitle: '【命题 >> 焦点测试】结论成立',
    focusInMindMap(duration) {
      focusCalls.push({ noteId: 'FOCUS-1', duration });
    },
  },
  'CLS-1': {
    noteId: 'CLS-1',
    notebookId: 'STUDY',
    noteTitle: '“局部道路连通拓扑空间 X”相关命题',
    colorIndex: 0,
    focusInMindMap(duration) {
      focusCalls.push({ noteId: 'CLS-1', duration });
    },
  },
  'EX-1': {
    noteId: 'EX-1',
    notebookId: 'STUDY',
    noteTitle: '【例子 >> 双证法】测试例子',
    colorIndex: 7,
    focusInMindMap(duration) {
      focusCalls.push({ noteId: 'EX-1', duration });
    },
  },
  'PROP-1': {
    noteId: 'PROP-1',
    notebookId: 'STUDY',
    noteTitle: '【命题 >> 测试】结论成立',
    colorIndex: 10,
    focusInMindMap(duration) {
      focusCalls.push({ noteId: 'PROP-1', duration });
    },
  },
};

let currentFocus = notes['FOCUS-1'];
let focusReads = 0;
let widthResult = { ok: true, updated: 1, skipped: [] };
const widthCalls = [];

const context = vm.createContext({
  self: owner,
  MNNote: {
    new(id) {
      return notes[id] || null;
    },
    getFocusNote() {
      focusReads++;
      return currentFocus;
    },
  },
  MNUtil: {
    currentWindow: windowObj,
    currentNotebookId: 'STUDY',
    studyController: {
      setMindMapNodeWidths(updates, notebookId) {
        widthCalls.push({ updates: JSON.parse(JSON.stringify(updates)), notebookId });
        return widthResult;
      },
    },
    parseURL(urlString) {
      const url = new URL(urlString);
      const params = {};
      // Match MNUtil.parseURL: NSURL supplies query and fragment separately.
      // Decode each original key/value, then interpret JSON-valued parameters.
      for (const pair of url.search.slice(1).split('&').filter(Boolean)) {
        const separator = pair.indexOf('=');
        const key = decodeURIComponent(separator < 0 ? pair : pair.slice(0,separator));
        const value = separator < 0 ? '' : decodeURIComponent(pair.slice(separator+1));
        try { params[key] = JSON.parse(value); } catch (_) { params[key] = value; }
      }
      const pathComponents = url.pathname.split(/\/|%2f/i).filter(Boolean).map(decodeURIComponent);
      return { scheme: url.protocol.slice(0, -1), pathComponents, params,
        query:url.search.slice(1), fragment:url.hash.slice(1) };
    },
    showHUD(msg) {
      hudMessages.push(msg);
    },
  },
  KnowledgeBaseTemplate: {
    types: { 归类: { colorIndex: 0 } },
    runUndoGroupingWithoutGlobalDBRefresh(fn, opts) {
      undoCalls.push(opts);
      fn();
    },
    convertNoteToClassificationNote(targetNote, directly, linkParentNote, preprocessNote, opts) {
      classificationCalls.push({ noteId: targetNote.noteId, directly, linkParentNote, preprocessNote, opts });
      return targetNote;
    },
    makeCard(targetNote, addToReview, reviewEverytime, opts) {
      makeCalls.push({ noteId: targetNote.noteId, addToReview, reviewEverytime, opts });
      return targetNote;
    },
    setNewImportedCardWidth() {
      throw new Error('导入卡片宽度设置失败，请撤销本批导入后检查');
    },
  },
  KnowledgeBaseUtils: {
    addErrorLog(error, source) {
      errors.push({ source, message: error && error.message ? error.message : String(error) });
    },
  },
  MNKnowledgeBaseClass: { prototype: {} },
  KnowledgeBaseTitleRename: {},
  KBToolbarUsage: {},
  KnowledgeBasePlanEntry: {},
});

vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseBridgeActionMessage.js'), 'utf8'), context);
vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseBridgeCardCommands.js'), 'utf8'), context);
vm.runInContext('globalThis.receiver = ({\n' + handler + '\n});', context);

(async () => {
  // 1. Explicit addToReview=false keeps card out of review and does not focus by default.
  await context.receiver.onAddonBroadcast({
    userInfo: { message: 'mnknowledgebase?action=makeCard&noteId=NOTE-1&addToReview=false' },
  });
  assert.equal(makeCalls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(makeCalls[0])), {
    noteId: 'NOTE-1',
    addToReview: false,
    reviewEverytime: false,
    opts: { noteType: null, linkParentNote: true, silent: true, throwOnFailure: true },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(undoCalls[0])), {
    feature: 'mnknowledgebase.broadcast.makeCard',
    finalRefreshAfterDBChanged: true,
  });
  assert.equal(focusCalls.length, 0);

  // 2. Explicit addToReview=true, reviewEverytime=true, focus=true, and noteType.
  await context.receiver.onAddonBroadcast({
    userInfo: {
      message: 'mnknowledgebase?action=makeCard&noteId=NOTE-1&addToReview=true&reviewEverytime=true&focus=true&noteType=%E5%AE%9A%E4%B9%89',
    },
  });
  assert.equal(makeCalls.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(makeCalls[1])), {
    noteId: 'NOTE-1',
    addToReview: true,
    reviewEverytime: true,
    opts: { noteType: '定义', linkParentNote: true, silent: true, throwOnFailure: true },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(focusCalls)), [{ noteId: 'NOTE-1', duration: 0.3 }]);

  // 3. Omitting addToReview defaults to true.
  await context.receiver.onAddonBroadcast({
    userInfo: { message: 'mnknowledgebase?action=makeCard&noteId=NOTE-1' },
  });
  assert.equal(makeCalls.length, 3);
  assert.equal(makeCalls[2].addToReview, true);
  assert.equal(makeCalls[2].reviewEverytime, false);
  assert.equal(makeCalls[2].opts.linkParentNote, true);
  assert.equal('recursiveReview' in makeCalls[2].opts, false, 'omitted recursiveReview must keep the legacy option shape');

  // 4. Omitting noteId falls back to MNNote.getFocusNote().
  await context.receiver.onAddonBroadcast({
    userInfo: { message: 'mnknowledgebase?action=makeCard&addToReview=false' },
  });
  assert.equal(makeCalls.length, 4);
  assert.equal(makeCalls[3].noteId, 'FOCUS-1');
  assert.equal(makeCalls[3].addToReview, false);

  // 5. Missing target note shows HUD and does not call makeCard.
  currentFocus = null;
  await context.receiver.onAddonBroadcast({
    userInfo: { message: 'mnknowledgebase?action=makeCard&noteId=MISSING&addToReview=false' },
  });
  assert.equal(makeCalls.length, 4);
  assert.equal(hudMessages.at(-1), '未找到目标卡片');

  // 6. Classification card with linkParentNote=false merges template in-place without linkParentNote.
  await context.receiver.onAddonBroadcast({
    userInfo: { message: 'mnknowledgebase?action=makeCard&noteId=CLS-1&addToReview=false&linkParentNote=false' },
  });
  assert.equal(makeCalls.length, 4);
  assert.equal(classificationCalls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(classificationCalls[0])), {
    noteId: 'CLS-1',
    directly: true,
    linkParentNote: false,
    preprocessNote: true,
    opts: { undoGrouping: false, silent: true, throwOnFailure: true },
  });

  // 7. Classification card omitting linkParentNote still routes through makeCard.
  await context.receiver.onAddonBroadcast({
    userInfo: { message: 'mnknowledgebase?action=makeCard&noteId=CLS-1&addToReview=false' },
  });
  assert.equal(classificationCalls.length, 1);
  assert.equal(makeCalls.length, 5);
  assert.equal(makeCalls[4].noteId, 'CLS-1');
  assert.equal(makeCalls[4].addToReview, false);

  // 8. setWidth via broadcast handles normal, already-at-width, and folded/skipped without errors or HUD popups.
  const hudBeforeSetWidth = hudMessages.length;
  for (const res of [
    { ok: true, updated: 1, skipped: [] },
    { ok: true, updated: 0, skipped: [] },
    { ok: true, updated: 0, skipped: [{ noteId: 'NOTE-1', reason: 'collapsed' }] },
  ]) {
    widthResult = res;
    await context.receiver.onAddonBroadcast({
      userInfo: { message: 'mnknowledgebase?action=setWidth&noteId=NOTE-1&width=1072' },
    });
  }
  assert.equal(widthCalls.length, 3);
  assert.equal(hudMessages.length, hudBeforeSetWidth);

  currentFocus = notes['FOCUS-1'];
  const beforeMode = makeCalls.length;
  const focusReadsBeforeMode = focusReads;
  const undoCallsBeforeMode = undoCalls.length;
  for (const message of [
    'mnknowledgebase?resultMode=terminal&action=makeCard#anchor',
    'mnknowledgebase?action=makeCard&resultMode=terminal#anchor',
    'mnknowledgebase?resultMode=term%23inal&action=makeCard#anchor',
    'mnknowledgebase?resultMode=terminal&action=%22makeCard%22#anchor',
    'mnknowledgebase/?resultMode=terminal&action=makeCard#anchor',
    'mnknowledgebase/extra?action=makeCard&resultMode=',
    'mnknowledgebase/?action=makeCard&result%4Dode=terminal',
    'mnknowledgebase/?resultMode=terminal&action=makeCard&resultMode=',
    'mnknowledge%62ase%2Fextra?action=makeCard&resultMode=terminal',
    'MNKnowledgeBase/extra?action=ensureTemplateFields&resultMode',
    'mnknowledgebase/extra?action=mergeSingleExcerpt',
  ]) {
    assert.equal(await context.receiver.onAddonBroadcast({userInfo:{message}}), false, message);
    assert.equal(focusReads, focusReadsBeforeMode, message);
    assert.equal(undoCalls.length, undoCallsBeforeMode, message);
    assert.equal(makeCalls.length, beforeMode, message);
  }
  await context.receiver.onAddonBroadcast({
    userInfo:{message:'mnknowledgebase?action=makeCard&noteType=tag%23literal#resultMode=terminal'},
  });
  assert.equal(makeCalls.length,beforeMode+1);
  assert.equal(makeCalls.at(-1).noteId,'FOCUS-1');
  assert.equal(makeCalls.at(-1).opts.noteType,'tag#literal');
  await context.receiver.onAddonBroadcast({
    userInfo:{message:'mnknowledgebase/extra?action=makeCard#resultMode=terminal'},
  });
  assert.equal(makeCalls.length, beforeMode + 2);
  assert.equal(makeCalls.at(-1).noteId, 'FOCUS-1');

  // 9. recursiveReview is forwarded only when explicitly present.
  await context.receiver.onAddonBroadcast({
    userInfo: { message: 'mnknowledgebase?action=makeCard&recursiveReview=false&addToReview=true' },
  });
  assert.equal(makeCalls.length, beforeMode + 3);
  assert.equal(makeCalls.at(-1).opts.recursiveReview, false);
  await context.receiver.onAddonBroadcast({
    userInfo: { message: 'mnknowledgebase?action=makeCard&recursiveReview=true&addToReview=true' },
  });
  assert.equal(makeCalls.length, beforeMode + 4);
  assert.equal(makeCalls.at(-1).opts.recursiveReview, true);

  // 10. Non-classification example and proposition cards forward linkParentNote=false.
  for (const noteId of ['EX-1', 'PROP-1']) {
    await context.receiver.onAddonBroadcast({
      userInfo: { message: `mnknowledgebase?action=makeCard&noteId=${noteId}&addToReview=false&linkParentNote=false` },
    });
    assert.equal(makeCalls.at(-1).noteId, noteId);
    assert.equal(makeCalls.at(-1).opts.linkParentNote, false);
    for (const suffix of ['', '&linkParentNote=true']) {
      await context.receiver.onAddonBroadcast({
        userInfo: { message: `mnknowledgebase?action=makeCard&noteId=${noteId}&addToReview=false${suffix}` },
      });
      assert.equal(makeCalls.at(-1).noteId, noteId);
      assert.equal(makeCalls.at(-1).opts.linkParentNote, true);
    }
  }

  assert.deepEqual(errors, []);

  console.log('broadcast-make-card-regression passed: legacy focus and reserved parameters across URL paths and fragments');
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
