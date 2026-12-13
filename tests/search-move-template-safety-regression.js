'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(resolveRuntimePath('knowledgebaseWebController.js'), 'utf8');
const reviewQueueSource = fs.readFileSync(resolveRuntimePath('KnowledgeBaseReviewQueue.js'), 'utf8');
const start = source.indexOf('knowledgebaseWebController.prototype.executeAction = async function(');
const end = source.indexOf('\n// ========================================\n// Native → JS', start);
assert.ok(start >= 0 && end > start);
const production = source.slice(start, end);
const moveActions = [
  'moveFocusNoteToTargetNoteAsChild', 'moveFocusNoteToTargetNoteAsChildAndLocate',
  'moveFocusNoteToTargetNoteAsChildAndMakeNote', 'moveFocusNoteToTargetNoteAsChildAndMakeNoteAndLocate',
  'moveFocusNoteToTargetNoteAsChildAndMakeNoteAndAddToReview', 'moveFocusNoteToTargetNoteAsChildAndMakeNoteAndAddToReviewAndLocate',
];
const templateActions = ['addTemplateToTargetNoteAndMoveFocusNoteAsChild', 'addTemplateToTargetNoteAndMoveFocusNoteAsChildAndLocate'];
function fixture(options = {}) {
  const registry = new Map(), events = [], receipts = [], hud = [];
  let inUndo = false, selected, nativeController, deferredUndo;
  const reviewed = new Set();
  const cachedWrappers = new Map();
  const wrap = native => {
    if (!native || !options.cachedWrappers) return native;
    if (cachedWrappers.has(native.noteId)) return cachedWrappers.get(native.noteId);
    const target = { note: native };
    const wrapper = new Proxy(target, {
      get(owner, key) { if (key === 'note') return owner.note; const value = owner.note[key]; return typeof value === 'function' ? value.bind(owner.note) : value; },
      set(owner, key, value) { if (key === 'note') owner.note = value; else owner.note[key] = value; return true; },
    });
    cachedWrappers.set(native.noteId, wrapper); return wrapper;
  };
  function note(id, notebookId = 'BOOK') {
    const value = { noteId: id, notebookId, noteTitle: id, type: '命题', comments: [], childNotes: [], parentNote: null,
      excerptText: '', excerptPic: null, addChild(child) {
        events.push(['addChild', this.noteId, child.noteId, inUndo]);
        if (this.notebookId !== child.notebookId || options.silentMove) return;
        if (child.parentNote) child.parentNote.childNotes = child.parentNote.childNotes.filter(n => n !== child);
        child.parentNote = this; this.childNotes.push(child);
      }, focusInMindMap() { events.push(['focus', id]); }, refresh() {},
    };
    value.note = value; registry.set(id, value); return value;
  }
  const parent = note('P'), sourceNote = note('B'), target = note('A', options.crossNotebook ? 'OTHER' : 'BOOK');
  parent.childNotes.push(sourceNote); sourceNote.parentNote = parent;
  if (options.descendant) sourceNote.addChild(target);
  if (options.same) registry.set('A', sourceNote);
  if (options.children) sourceNote.addChild(note('CHILD'));
  if (options.image) sourceNote.excerptPic = { paint: 'IMAGE', selLst: [] };
  events.length = 0; selected = options.selectedTarget ? target : sourceNote;
  const util = { currentNotebookId: 'BOOK', currentWindow: 'window', getNoteById: id => registry.get(String(id)),
    undoGrouping(fn) { events.push(['undo']); if (options.skipUndo) return; if (options.deferUndo) { deferredUndo = fn; return; } const previous = inUndo; inUndo = true; try { fn(); if (options.repeatUndo) fn(); } catch (error) { if (!options.swallowUndo) throw error; } finally { inUndo = previous; } },
    showHUD(message) { hud.push(String(message)) }, copyJSON() {}, log() {}, delay: async () => {},
    focusNoteInMindMapById(id) { events.push(['focus', id]); },
  };
  nativeController = { notebookController: { notebookId: 'BOOK' }, isNoteInReview: id => reviewed.has(id) };
  const template = {
    getNoteType: n => n && n.type,
    getSafeComments: n => n.comments,
    assertMakeCardTemplateAvailable() { events.push(['preflight']); if (options.missingTemplate) throw Error('missing template'); },
    assertSynchronousMakeAvailable() { if (options.pendingMake) throw Error('background extraction pending'); },
    async prepareCardMigrationSelection(notes, fallback, opts) {
      events.push(['selection', fallback.noteId]); assert.equal(opts.preferFallback, true);
      selected = fallback;
      if (options.duringSelection) options.duringSelection({ registry, sourceNote, target, util });
    },
    linkParentNote(n) { events.push(['link', n.noteId, inUndo]); if (options.failLink) throw Error('link failed'); },
    toNoExcerptVersion(n, destination, opts) {
      assert.equal(opts.createChildUndoGrouping, false);
      events.push(['convert', n.noteId, inUndo]);
      if (!options.image) return n;
      const converted = note('FINAL'); converted.comments = [{ type: 'LinkNote', noteid: n.noteId, q_hpic: n.excerptPic }];
      converted.parentNote = n.parentNote; n.parentNote.childNotes = n.parentNote.childNotes.map(c => c === n ? converted : c);
      for (const child of n.childNotes) { child.parentNote = converted; converted.childNotes.push(child); } n.childNotes = [];
      n.groupNoteId = converted.noteId; n.parentNote = null; return converted;
    },
    makeNote(n, review, every, focus, opts) { assert.equal(opts.requireSynchronous, true); assert.equal(opts.undoGrouping, false);
      events.push(['make', n.noteId, review, focus, inUndo]); if (options.failMake) throw Error('make failed');
      if (options.addArchive) n.addChild(note('ARCHIVE'));
      if (options.dropChild) { n.childNotes[0].parentNote = null; n.childNotes = []; }
      return n; },
    shouldAutoAddToReview: () => options.autoReview !== false,
    async addTemplate(targetNote, focus, hooks = {}) {
      events.push(['prompt']);
      if (options.cancel) return null;
      if (options.duringPrompt) options.duringPrompt({ registry, sourceNote, target, util });
      let created;
      util.undoGrouping(() => {
        if (hooks.beforeCreate) hooks.beforeCreate();
        created = note('CLASS', util.currentNotebookId); created.type = '归类'; targetNote.addChild(created);
        events.push(['created', created.noteId, inUndo]);
        if (hooks.afterCreate) hooks.afterCreate(created);
      });
      return created;
    },
  };
  const context = vm.createContext({ console, Map, Set, WeakMap, Array, Object, String, Number, Boolean, Date, Math, Promise,
    knowledgebaseWebController: function() {}, normalizeNoteIdValue: x => x == null ? '' : String(x).toUpperCase(),
    getNoteIdFromParams: params => params.id,
    MNNote: { new(value) { return wrap(value && typeof value === 'object' ? registry.get(value.noteId) : registry.get(String(value))); }, getFocusNote: () => wrap(selected), getFocusNotes: () => [wrap(selected)] },
    MNUtil: util, KnowledgeBaseTemplate: template, KnowledgeBaseConfig: { config: {} },
    KnowledgeBaseUtils: { log() {}, addErrorLog() {}, emitRuntimeLog() {} }, MNLog: { error() {} }, global: {},
    Application: { sharedInstance: () => ({ studyController: () => nativeController }) },
    Database: { sharedInstance: () => ({ getNoteById: id => registry.get(id) }) },
    NSNotificationCenter: { defaultCenter: () => ({ postNotificationNameObjectUserInfo(name, controller, payload) { events.push(['review', payload.note.noteId, inUndo]); if (!options.failReview) reviewed.add(payload.note.noteId); return undefined; } }) },
    MNCommand: { executeBuiltInCommand() { events.push(['legacyReview', selected.noteId]); return true; } },
    window: { completeSidebarAction(payload) { receipts.push(payload); } },
  });
  vm.runInContext(reviewQueueSource, context);
  vm.runInContext(production, context);
  if (options.reviewReceipt) context.KnowledgeBaseReviewQueue = { run: () => Promise.resolve(options.reviewReceipt) };
  const controller = new context.knowledgebaseWebController(); controller.searchFocusNoteId = 'B';
  controller.runJavaScript = async script => vm.runInContext(script, context);
  controller.removeMissingSearchCardIndex = async () => {};
  controller.shouldAutoCloseAfterAction = () => false;
  controller.autoCloseAfterAction = () => {};
  const run = action => controller.executeAction({ host: action, params: { id: options.same ? 'B' : 'A',
    sidebarSection: action.startsWith('addTemplate') ? 'template' : 'move', sidebarRequestId: 'REQUEST' } });
  return { registry, events, receipts, hud, sourceNote, target, parent, util, run, flushUndo: () => deferredUndo && deferredUndo() };
}
async function rejectedBeforeWrite(action, options, reason) {
  const h = fixture(options); await h.run(action);
  assert.equal(h.receipts.at(-1)?.success, false, `${action}: ${reason}`);
  assert.equal(h.events.some(e => ['addChild', 'convert', 'make', 'link', 'review', 'legacyReview', 'created'].includes(e[0])), false, `${action}: ${reason} must precede all writes`);
  return h;
}
(async () => {
  for (const action of [...moveActions, ...templateActions]) {
    await rejectedBeforeWrite(action, { crossNotebook: true }, 'cross-notebook destination');
    await rejectedBeforeWrite(action, { descendant: true }, 'destination in source subtree');
    await rejectedBeforeWrite(action, { same: true }, 'same source and destination');
  }
  for (const action of moveActions) {
    const h = fixture({ silentMove: true }); await h.run(action);
    assert.equal(h.receipts.at(-1)?.success, false, action);
    assert.equal(h.sourceNote.parentNote, h.parent);
    assert.equal(h.events.some(e => ['convert', 'make', 'link', 'review', 'legacyReview'].includes(e[0])), false, `${action}: a silently refused native move must stop all later mutations`);
  }
  for (const action of moveActions) {
    for (const options of [{ skipUndo: true }, { deferUndo: true }]) {
      const h = fixture(options); await h.run(action); assert.equal(h.receipts.at(-1)?.success, false);
      h.flushUndo(); assert.equal(h.events.some(e => e[0] === 'addChild'), false, 'a late native callback must not mutate after failure');
    }
    const repeated = fixture({ repeatUndo: true }); await repeated.run(action);
    assert.equal(repeated.receipts.at(-1)?.success, true);
    assert.equal(repeated.events.filter(e => e[0] === 'addChild').length, 1, 'repeated native callbacks cannot repeat a move');
  }
  for (const action of moveActions) {
    const h = fixture({ selectedTarget: true }); await h.run(action);
    assert.equal(h.receipts.at(-1)?.success, true, action);
    assert.equal(h.sourceNote.parentNote, h.target, action);
    assert.equal(h.events.filter(e => e[0] === 'addChild').length, 1, action);
    assert.equal(h.events.some(e => e[0] === 'legacyReview'), false, `${action}: selection-based review must not run`);
    const review = h.events.filter(e => e[0] === 'review');
    assert.equal(review.length, action.includes('AddToReview') ? 1 : 0, action);
    if (review.length) assert.equal(review[0][1], 'B', action);
  }
  for (const action of moveActions.filter(a => a.includes('MakeNote'))) {
    await rejectedBeforeWrite(action, { missingTemplate: true }, 'missing configured template');
    await rejectedBeforeWrite(action, { pendingMake: true }, 'background concept extraction pending');
    for (const duringSelection of [({ util }) => { util.currentNotebookId = 'OTHER'; },
      ({ registry }) => registry.delete('A'), ({ sourceNote }) => sourceNote.comments.push({ text: 'changed during selection' })]) {
      await rejectedBeforeWrite(action, { duringSelection }, 'changed context while preparing the safe native selection');
    }
    const h = fixture({ image: true, children: true, selectedTarget: true }); await h.run(action);
    assert.equal(h.receipts.at(-1)?.success, true, action);
    assert.equal(h.registry.get('FINAL').parentNote, h.target);
    assert.deepEqual(h.registry.get('FINAL').childNotes.map(n => n.noteId), ['CHILD']);
    const made = h.events.find(e => e[0] === 'make'); assert.equal(made[1], 'FINAL'); assert.equal(made[2], false);
    const selectionIndex = h.events.findIndex(e => e[0] === 'selection'), writeIndex = h.events.findIndex(e => e[0] === 'addChild');
    assert(selectionIndex >= 0 && selectionIndex < writeIndex, 'safe selection must complete before the native move/conversion');
    if (action.includes('AddToReview')) assert.equal(h.events.find(e => e[0] === 'review')[1], 'FINAL');
    if (action.endsWith('Locate')) assert.equal(h.events.find(e => e[0] === 'focus')[1], 'FINAL');
    const archive = fixture({ addArchive: true, children: true }); await archive.run(action);
    assert.equal(archive.receipts.at(-1)?.success, true, 'intentional legacy archives must not look like a lost subtree');
    assert.deepEqual(archive.sourceNote.childNotes.map(n => n.noteId), ['CHILD', 'ARCHIVE']);
    const lost = fixture({ dropChild: true, children: true }); await lost.run(action);
    assert.equal(lost.receipts.at(-1)?.success, false); assert.equal(lost.receipts.at(-1)?.uncertain, true);
  }
  for (const action of moveActions.filter(a => a.includes('AddToReview'))) {
    // A pure truncation (no failures) must still surface the unprocessed remainder.
    const truncated = fixture({ selectedTarget: true, reviewReceipt: {
      status: 'truncated', truncated: true, rootStatus: 'added', added: ['B'], skipped: ['X', 'Y'], failed: [] } });
    await truncated.run(action);
    assert.equal(truncated.receipts.at(-1)?.success, true, `${action}: truncation must keep the made card`);
    assert.equal(truncated.hud.length, 1, `${action}: pure truncation must show a HUD`);
    assert.match(truncated.hud[0], /制卡已完成/, action);
    assert.match(truncated.hud[0], /已加入 1 张/, action);
    assert.match(truncated.hud[0], /已跳过 2 张/, action);
    assert.match(truncated.hud[0], /失败 0 张/, action);
    assert.match(truncated.hud[0], /超限未处理/, action);
    // Truncation with local failures reports both the failure count and the remainder.
    const truncatedFailed = fixture({ selectedTarget: true, reviewReceipt: {
      status: 'truncated', truncated: true, rootStatus: 'added', added: ['B'], skipped: ['X'],
      failed: [{ noteId: 'Z', reason: 'review-not-confirmed' }] } });
    await truncatedFailed.run(action);
    assert.equal(truncatedFailed.receipts.at(-1)?.success, true, action);
    assert.equal(truncatedFailed.hud.length, 1, action);
    assert.match(truncatedFailed.hud[0], /失败 1 张/, action);
    assert.match(truncatedFailed.hud[0], /超限未处理/, action);
    // A partial receipt without truncation also reports the split counts.
    const partial = fixture({ selectedTarget: true, reviewReceipt: {
      status: 'partial', truncated: false, rootStatus: 'added', added: ['B'], skipped: ['X'],
      failed: [{ noteId: 'Z', reason: 'review-not-confirmed' }] } });
    await partial.run(action);
    assert.equal(partial.receipts.at(-1)?.success, true, action);
    assert.equal(partial.hud.length, 1, action);
    assert.match(partial.hud[0], /复习未全部完成/, action);
    assert.match(partial.hud[0], /已加入 1 张/, action);
    assert.match(partial.hud[0], /已跳过 1 张/, action);
    assert.match(partial.hud[0], /失败 1 张/, action);
    const failed = fixture({ failReview: true }); await failed.run(action);
    assert.equal(failed.receipts.at(-1)?.success, false);
    assert.equal(failed.receipts.at(-1)?.uncertain, true);
    assert.equal(failed.events.filter(e => e[0] === 'review').length, 1, 'unconfirmed membership must not resend the notification');
    const paused = fixture({ autoReview: false }); await paused.run(action);
    assert.equal(paused.receipts.at(-1)?.success, true); assert.equal(paused.events.some(e => e[0] === 'review'), false);
  }
  for (const action of moveActions) {
    const h = fixture({ swallowUndo: true, failLink: !action.includes('MakeNote'), failMake: action.includes('MakeNote') }); await h.run(action);
    assert.equal(h.receipts.at(-1)?.success, false, `${action}: swallowed callback exceptions cannot become success`);
    assert.match(h.receipts.at(-1)?.message || '', /撤销/);
    assert.equal(h.events.some(e => e[0] === 'review'), false);
  }
  for (const action of templateActions) {
    for (const duringPrompt of [({ util }) => { util.currentNotebookId = 'OTHER'; }, ({ registry }) => registry.delete('B'), ({ registry }) => registry.delete('A'), ({ sourceNote }) => sourceNote.comments.push({ type: 'TextNote', text: 'changed while prompting' }), ({ sourceNote, target }) => { sourceNote.childNotes.push(target); target.parentNote = sourceNote; }, ({ target }) => { target.noteTitle = 'changed target'; }]) {
      await rejectedBeforeWrite(action, { duringPrompt }, 'changed source/notebook during template prompt');
    }
    for (const duringPrompt of [({ sourceNote }) => { sourceNote.docMd5 = 'OTHER-DOCUMENT'; },
      ({ sourceNote }) => { sourceNote.startPage = 99; },
      ({ sourceNote }) => { sourceNote.parentNote = { noteId: 'NEW-PARENT' }; },
      ({ registry, sourceNote }) => { const replacement = { ...sourceNote, comments: [{ type: 'TextNote', text: 'replacement native record' }] }; replacement.note = replacement; registry.set('B', replacement); }]) {
      await rejectedBeforeWrite(action, { duringPrompt, cachedWrappers: true }, 'fresh native content/anchor/parent changed while prompting');
    }
    const cancelled = fixture({ cancel: true }); await cancelled.run(action); assert.equal(cancelled.receipts.at(-1)?.success, false); assert.equal(cancelled.events.some(e => e[0] === 'addChild'), false);
    const h = fixture(); await h.run(action); assert.equal(h.receipts.at(-1)?.success, true); assert.equal(h.sourceNote.parentNote?.noteId, 'CLASS');
    assert.equal(h.events.filter(e => e[0] === 'undo').length, 1, 'template creation and source movement share the same native group');
    assert.equal(h.events.filter(e => ['addChild','link'].includes(e[0])).every(e => e.at(-1) === true), true);
    const swallowed = fixture({ swallowUndo: true, failLink: true }); await swallowed.run(action);
    assert.equal(swallowed.receipts.at(-1)?.success, false);
    assert.equal(swallowed.receipts.at(-1)?.uncertain, true);
  }
  console.log('search move/template safety: all actions, native failures, stale prompts, directed review and final object identity passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
