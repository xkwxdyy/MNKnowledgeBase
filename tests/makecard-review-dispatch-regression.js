#!/usr/bin/env node
'use strict';

const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const utilsSource = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');
const queueSource = fs.readFileSync(resolveRuntimePath('KnowledgeBaseReviewQueue.js'), 'utf8');
const bridge = require(resolveRuntimePath('KnowledgeBaseBridgeCardCommands.js'));
const classEnd = utilsSource.indexOf('\nclass KnowledgeBaseIndexer');
assert.notEqual(classEnd, -1, 'Cannot locate the real KnowledgeBaseTemplate class');

function card(id, extra = {}) {
  const note = {
    noteId: id, notebookId: 'STUDY', colorIndex: 10, comments: [],
    noteTitle: '【命题 >> 桥】' + id, title: '【命题 >> 桥】' + id, links: [],
    focusInMindMap() {}, addChild() {}, refresh() {},
    ...extra,
  };
  note.note = note;
  return note;
}

// Real makeCard dispatch: no reading scene, focus on A, Bridge names B.
function fixture(extraCards = []) {
  const notes = new Map(), notifications = [], hud = [], commands = [], reviewed = new Set();
  const focus = card('A');
  const target = card('B', { links: ['C'] });
  const child = card('C');
  for (const note of [focus, target, child, ...extraCards]) notes.set(note.noteId, note);
  const win = {};
  const controller = { notebookController: { notebookId: 'STUDY' }, isNoteInReview: id => reviewed.has(String(id)) };
  const context = vm.createContext({
    console, Map, Set, WeakMap, Array, Object, String, Number, Boolean, Date, Math, Promise, JSON,
    KnowledgeBaseConfig: { config: {} },
    KnowledgeBaseUtils: { log() {}, addErrorLog(error) { throw error } },
    MNUtil: {
      currentWindow: win, currentNotebookId: 'STUDY', currentNotebook: 'STUDY',
      delay: async () => {}, isNoteInReview: id => reviewed.has(String(id)),
      showHUD(message) { hud.push(String(message)) }, undoGrouping(block) { return block() },
      getNoteById: id => notes.get(String(id)) || null,
    },
    MNCommand: { executeBuiltInCommand(command) { commands.push(command); return true } },
    Application: { sharedInstance: () => ({ studyController: () => controller }) },
    Database: { sharedInstance: () => ({ getNoteById: id => notes.get(String(id)) || null }) },
    MNNote: { new: note => note, getFocusNote: () => focus, getFocusNotes: () => [focus] },
    NSNotificationCenter: {
      defaultCenter: () => ({
        postNotificationNameObjectUserInfo(name, targetController, info) {
          const noteId = String(info.note.noteId);
          notifications.push({ name, noteId, target: targetController });
          reviewed.add(noteId);
        },
      }),
    },
  });
  vm.runInContext(utilsSource.slice(0, classEnd) + '\nthis.Template = KnowledgeBaseTemplate', context);
  vm.runInContext(queueSource, context);
  const queue = context.KnowledgeBaseReviewQueue, tasks = [];
  context.KnowledgeBaseReviewQueue = {
    admitTypes: queue.admitTypes, expandTypes: queue.expandTypes, handlesProofChain: queue.handlesProofChain,
    run(note, options) {
      const task = queue.run(note, options);
      tasks.push(task);
      return task;
    },
  };
  const Template = context.Template;
  Object.assign(Template, {
    assertMakeCardTemplateAvailable() {},
    _beginMakeCardPerf() { return null }, _finishMakeCardPerf() {}, _recordMakeCardPerf() {},
    _makeCardPerfNow() { return 0 },
    getQuickReadingMakeCardPolicy() { return { mode: 'normal', noteType: '命题' } },
    getNoteType() { return '命题' },
    sanitizeNoteCommentsForMake() {},
    renewNote(note) { return note },
    mergeTemplateAndAutoMoveNoteContent() {},
    templateMergedCardMake() {},
    syncFinalMakeCardIndex() {},
    shouldSuppressQuickReadingDefinitionIndexHUD() { return false },
    processNote(note) { return note },
    extractNoteLinkUrlsFromField(note, field) { return field === '证明' ? (note.links || []) : [] },
    extractNoteIdFromLinkUrl(url) { return url },
  });
  return { context, Template, notes, notifications, hud, commands, reviewed, focus, target, child, tasks };
}

async function makeThroughBridge(harness, params = {}) {
  const made = bridge.makeCardFromBroadcast(harness.target, { addToReview: true, ...params }, false, harness.Template);
  await Promise.all(harness.tasks);
  return made;
}

(async () => {
  {
    // Bridge names B with recursiveReview=false: the queue must send only to B.
    const harness = fixture();
    const made = await makeThroughBridge(harness, { recursiveReview: false });
    assert.equal(made, harness.target, 'makeCard must return the processed card');
    assert.deepEqual(harness.notifications.map(item => item.noteId), ['B'],
      'only the explicit note B may receive a directed notification');
    assert.deepEqual(harness.commands, [], 'the selection-based legacy command must not run');
    assert.equal(harness.notifications.some(item => item.noteId === 'A'), false,
      'the focused card A must never be notified');
    assert.equal(harness.notifications.some(item => item.noteId === 'C'), false,
      'single-card mode must not follow the proof chain');
  }

  {
    // The default recursive mode still follows the proof chain, which proves the flag matters.
    const harness = fixture();
    await makeThroughBridge(harness, {});
    assert.deepEqual(harness.notifications.map(item => item.noteId), ['B', 'C']);
    assert.deepEqual(harness.commands, []);
  }

  {
    // Manual make-card consumes a pure truncation receipt and keeps the made card.
    const harness = fixture();
    let task = null;
    harness.context.KnowledgeBaseReviewQueue = {
      run() {
        return Promise.resolve({ status: 'truncated', truncated: true, rootStatus: 'added',
          added: ['B'], skipped: ['X', 'Y'], failed: [] });
      },
    };
    const made = harness.Template.makeCard(harness.target, true, false,
      { undoGrouping: false, recursiveReview: false, onReviewTask: value => { task = value } });
    assert.equal(made, harness.target, 'a truncated review receipt must not fail card creation');
    await task;
    assert.equal(harness.hud.length, 1, 'a pure truncation still needs a clear HUD');
    assert.match(harness.hud[0], /卡片已制好/);
    assert.match(harness.hud[0], /超限未处理/);
    assert.match(harness.hud[0], /已加入 1 张/);
    assert.match(harness.hud[0], /已跳过 2 张/);
    assert.match(harness.hud[0], /失败 0 张/);
  }

  {
    // Truncation together with local failures reports both counts.
    const harness = fixture();
    let task = null;
    harness.context.KnowledgeBaseReviewQueue = {
      run() {
        return Promise.resolve({ status: 'truncated', truncated: true, rootStatus: 'added',
          added: ['B'], skipped: ['X'], failed: [{ noteId: 'Y', reason: 'review-not-confirmed' }] });
      },
    };
    const made = harness.Template.makeCard(harness.target, true, false,
      { undoGrouping: false, recursiveReview: false, onReviewTask: value => { task = value } });
    assert.equal(made, harness.target);
    await task;
    assert.equal(harness.hud.length, 1);
    assert.match(harness.hud[0], /超限未处理/);
    assert.match(harness.hud[0], /失败 1 张/);
  }

  {
    // A partial receipt without truncation reports added, skipped and failed counts.
    const harness = fixture();
    let task = null;
    harness.context.KnowledgeBaseReviewQueue = {
      run() {
        return Promise.resolve({ status: 'partial', truncated: false, rootStatus: 'added',
          added: ['B'], skipped: ['X'], failed: [{ noteId: 'Y', reason: 'review-not-confirmed' }] });
      },
    };
    const made = harness.Template.makeCard(harness.target, true, false,
      { undoGrouping: false, recursiveReview: false, onReviewTask: value => { task = value } });
    assert.equal(made, harness.target);
    await task;
    assert.equal(harness.hud.length, 1);
    assert.match(harness.hud[0], /复习未全部完成/);
    assert.match(harness.hud[0], /已加入 1 张/);
    assert.match(harness.hud[0], /已跳过 1 张/);
    assert.match(harness.hud[0], /失败 1 张/);
  }

  console.log('make-card review dispatch regression: explicit single-card routing, focused selection isolation, and truncated/partial receipts passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
