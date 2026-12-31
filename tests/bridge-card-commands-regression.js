'use strict';

const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const sourceRoot = path.resolve(__dirname, '..');
const runtimeRoot = process.env.MNKB_BRIDGE_TEST_ROOT || sourceRoot;
const mod = require(resolveRuntimePath('KnowledgeBaseBridgeCardCommands.js', runtimeRoot));
const { COMMAND_ID, ADDON_OPTIONS_KEY, KEYS } = mod;
const main = fs.readFileSync(resolveRuntimePath('main.js', runtimeRoot), 'utf8');
const utils = fs.readFileSync(resolveRuntimePath('utils.js', runtimeRoot), 'utf8');
const payload = require('../build/build.js').loadPayload();
assert.ok(payload.includes('KnowledgeBaseBridgeCardCommands.js'));
assert.ok(main.includes("JSB.require('KnowledgeBaseBridgeCardCommands')"));
assert.equal((main.match(/\bqueryCardCommandsForNote\s*:/g) || []).length, 1);
assert.equal((main.match(/\brunCardCommandForNote\s*:/g) || []).length, 1);
assert.ok(main.includes('KnowledgeBasePlanEntry.commands(self, noteid)'));

function sourceBetween(startMarker, endMarker) {
  const start = utils.indexOf(startMarker);
  const end = utils.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, startMarker);
  return utils.slice(start, end);
}

function fixture({ color = 10, unsupported = false, pending = false, classificationResult = true,
  completeClassification = false } = {}) {
  const native = { noteId: 'TARGET', notebookId: 'STUDY', colorIndex: color };
  const control = { noteId: 'CARRIER', notebookId: 'STUDY', options: {} };
  const request = control.options[ADDON_OPTIONS_KEY] = {
    [KEYS.PENDING]: true,
    [KEYS.RPC_ID]: 'rpc-101',
    [KEYS.MESSAGE]: 'marginnote4app://addon/mnknowledgebase?action=makeCard&noteId=TARGET&addToReview=false',
  };
  const notes = new Map([[native.noteId, native], [control.noteId, control]]);
  const receipts = new Map();
  const counts = { scheduled: 0, writes: 0, dbSaves: 0 };
  const errors = [];
  const ctx = vm.createContext({
    KnowledgeBaseDefinitionConcept: {
      getRuntime: () => ({
        isPending: () => pending,
        deferMakeCard: () => {
          counts.scheduled++;
          return pending;
        },
      }),
    },
    counts, unsupported, classificationResult, completeClassification,
    MNUtil: { undoGrouping: fn => fn() },
  });
  // Load the actual production makeCard and readiness branches. Replace only native I/O.
  vm.runInContext(`globalThis.template = class {
    static types = {归类:{colorIndex:0}, 命题:{colorIndex:10}};
    static withImportedTemplateRepair() { return {handled:false}; }
    static shouldAutoAddToReview() { return true; }
    ${sourceBetween('  static getMakeCardReviewPolicy(requested)', '  /** Recursive review')}
    ${sourceBetween('  static enqueueMakeCardReview(note,', '  static getConfiguredReference')}
    static checkExcerptShellLocation() {}
    static getExistingDefinitionPropositionParent() { return null; }
    static assertMakeCardTemplateAvailable() {}
    static _beginMakeCardPerf() {}
    static _finishMakeCardPerf() {}
    static getQuickReadingMakeCardPolicy() { return {mode:unsupported?'unsupported':'rough',noteType:'命题'}; }
    static showQuickReadingUnsupportedColorHUD() {}
    static makeQuickReadingRoughCard(note) { counts.writes++; return note; }
    static _hasClassificationTemplate() { return completeClassification; }
    static linkParentNote() { return {synchronized:0,removed:0}; }
    static convertNoteToClassificationNote(note, directly, linkParentNote, preprocessNote, options) {
      if (completeClassification) return this._maintainClassificationNote(note, linkParentNote, options);
      if (!classificationResult) return undefined;
      counts.writes++;
      return note;
    }
    static runUndoGroupingWithoutGlobalDBRefresh(fn) { return fn(); }
    ${sourceBetween('  static assertSynchronousMakeAvailable(', '  static getExistingDefinitionPropositionParent(')}
    ${sourceBetween('  static _maintainClassificationNote(', '  /**\n   * 将选中的卡片变成归类卡片')}
    ${sourceBetween('  static makeCard(note,', '  /**\n   * 已合并模板的卡片制卡')}
  };`, ctx);

  const owner = {};
  const deps = {
    context: receiver => receiver === owner ? { studySetId:'STUDY', database:'test-db' } : null,
    getNote: id => notes.get(id),
    wrapNote: note => note,
    runMakeCard: (note, params) => mod.makeCardFromBroadcast(note, params, true, ctx.template),
    receiptPath: (context, rpcId) => context.database + '/' + rpcId,
    readReceipt: file => receipts.get(file) || null,
    writeReceipt: (file, value) => receipts.set(file, structuredClone(value)),
    saveDatabase: () => { counts.dbSaves++; },
    logError: error => { errors.push(error); },
  };
  return {
    request, control, notes, native, receipts, counts, deps, errors,
    query: (instance = owner, id = 'CARRIER') => mod.queryCardCommandsForNote(instance, id, deps),
    run: (instance = owner, id = 'CARRIER') => mod.runCardCommandForNote(instance, COMMAND_ID, id, deps),
    receipt: () => receipts.get('test-db/rpc-101'),
  };
}

test('successful synchronous makeCard returning the same card records a verified result', () => {
  const f = fixture();
  assert.deepEqual(f.query().map(command => command.id), [COMMAND_ID]);
  assert.equal(f.run(), true);
  assert.equal(f.receipt().state, 'completed');
  assert.equal(f.receipt().resultNoteId, 'TARGET');
  assert.equal(f.counts.writes, 1);
  assert.equal(f.counts.dbSaves, 1);
  assert.equal(f.counts.scheduled, 0);
});

test('unsupported reading color and empty classification output are skipped', () => {
  for (const f of [
    fixture({ unsupported: true }),
    fixture({ color: 0, classificationResult: false }),
  ]) {
    assert.equal(f.run(), false);
    assert.equal(f.receipt().state, 'skipped');
    assert.equal(f.counts.writes, 0);
    assert.equal(f.counts.dbSaves, 0);
  }
  const direct = fixture({ color: 0, classificationResult: false });
  direct.request[KEYS.MESSAGE] += '&linkParentNote=false';
  assert.equal(direct.run(), false);
  assert.equal(direct.receipt().state, 'skipped');
});

test('pending recognition is reported without queuing execution, including direct classification', () => {
  for (const f of [fixture({ pending: true }), fixture({ color: 0, pending: true })]) {
    f.request[KEYS.MESSAGE] += '&linkParentNote=false';
    assert.equal(f.run(), false);
    assert.equal(f.receipt().state, 'deferred');
    assert.equal(f.counts.scheduled, 0);
    assert.equal(f.counts.writes, 0);
    assert.deepEqual(f.query(), []);
  }
});

test('an already complete classification with no work queued is skipped', () => {
  for (const linkParentNote of [false, true]) {
    const f = fixture({ color: 0, completeClassification: true });
    f.request[KEYS.MESSAGE] += '&linkParentNote=' + linkParentNote;
    assert.equal(f.run(), false);
    assert.equal(f.receipt().state, 'skipped');
    assert.equal(f.counts.writes, 0);
    assert.equal(f.counts.dbSaves, 0);
  }
});

test('requires explicit in-scope target and rejects duplicate or unrelated broadcast parameters', () => {
  const f = fixture();
  assert.deepEqual(f.query({}), []);
  assert.equal(f.run({}), false);
  f.native.notebookId = 'OTHER';
  assert.equal(f.run(), false);
  f.native.notebookId = 'STUDY';
  f.native.originNoteId = 'REFERENCE-SOURCE';
  assert.equal(f.run(), false);
  delete f.native.originNoteId;
  for (const message of [
    'mnknowledgebase?action=makeCard',
    'mnknowledgebase?action=makeCard&noteId=TARGET&id=OTHER',
    'mnknowledgebase?action=makeCard&noteId=OTHER&noteId=TARGET',
    'mnknowledgebase?action=makeCard&noteId=TARGET&addToReview=maybe',
    'mnknowledgebase?action=appendImageComment&noteId=TARGET',
    'mntoolbar?action=custom9',
  ]) {
    f.request[KEYS.MESSAGE] = message;
    assert.deepEqual(f.query(), []);
    assert.equal(f.run(), false);
  }
  assert.equal(f.counts.writes, 0);
});

test('reentry and replay do not execute again, including after another request', () => {
  const f = fixture();
  const original = f.deps.runMakeCard;
  f.deps.runMakeCard = (note, params) => {
    assert.equal(f.run(), false);
    return original(note, params);
  };
  assert.equal(f.run(), true);
  assert.deepEqual(f.query(), []);
  assert.equal(f.run(), false);
  f.request[KEYS.RPC_ID] = 'rpc-102';
  assert.equal(f.run(), true);
  f.request[KEYS.RPC_ID] = 'rpc-101';
  assert.equal(f.run(), false);
  assert.equal(f.counts.writes, 2);
});

test('claim readback failure prevents mutation; result and receipt failure never report success', () => {
  const noClaim = fixture();
  noClaim.deps.writeReceipt = () => {};
  assert.equal(noClaim.run(), false);
  assert.equal(noClaim.counts.writes, 0);

  const saveFailed = fixture();
  saveFailed.deps.saveDatabase = () => false;
  assert.equal(saveFailed.run(), false);
  assert.equal(saveFailed.receipt().state, 'error');
  assert.equal(saveFailed.run(), false);
  assert.equal(saveFailed.counts.writes, 1);

  const noCompletionReceipt = fixture();
  const save = noCompletionReceipt.deps.writeReceipt;
  noCompletionReceipt.deps.writeReceipt = (file, value) => {
    if (value.state !== 'running') throw new Error('receipt failure');
    save(file, value);
  };
  assert.equal(noCompletionReceipt.run(), false);
  assert.equal(noCompletionReceipt.receipt().state, 'running');
  assert.equal(noCompletionReceipt.run(), false);
});

test('rechecks target eligibility after recording the request claim', () => {
  const f = fixture();
  const write = f.deps.writeReceipt;
  f.deps.writeReceipt = (file, value) => {
    write(file, value);
    if (value.state === 'running') f.notes.set('TARGET', { ...f.native, notebookId:'OTHER' });
  };
  assert.equal(f.run(), false);
  assert.equal(f.receipt().state, 'error');
  assert.equal(f.counts.writes, 0);
});

test('records replacement identity only when native lookup confirms it in the same study set', () => {
  const f = fixture();
  f.deps.runMakeCard = () => {
    f.notes.delete('TARGET');
    const result = { noteId:'REPLACEMENT', notebookId:'STUDY' };
    f.notes.set(result.noteId, result);
    return result;
  };
  assert.equal(f.run(), true);
  assert.equal(f.receipt().resultNoteId, 'REPLACEMENT');
  const missing = fixture();
  missing.deps.runMakeCard = () => ({noteId:'MISSING'});
  assert.equal(missing.run(), false);
  assert.equal(missing.receipt().state, 'error');
});

function lowLevelFixture(message, initialComments = [
  { type: 'LinkNote', text: 'excerpt-1' },
  { type: 'HtmlNote', text: '解释：' },
  { type: 'PaintNote', text: '' },
  { type: 'HtmlNote', text: 'Remark：' },
  { type: 'TextNote', text: 'marginnote3app://note/OLD' },
], { widthResult = { ok: true, updated: 1, skipped: [] }, hasWidthApi = true } = {}) {
  const comments = initialComments.map(c => ({ ...c }));
  const native = {
    noteId: 'TARGET',
    notebookId: 'STUDY',
    colorIndex: 3,
    comments,
    removeCommentsByIndexArr(indices) {
      for (const idx of indices) comments.splice(idx, 1);
    },
    moveCommentsByIndexArr(indices, targetIndex) {
      const sorted = indices.slice().sort((a, b) => a - b);
      const picked = sorted.map(i => comments[i]);
      const dest = targetIndex - sorted.filter(i => i < targetIndex).length;
      for (let i = sorted.length - 1; i >= 0; i--) comments.splice(sorted[i], 1);
      comments.splice(dest, 0, ...picked);
    },
  };
  const control = { noteId: 'CARRIER', notebookId: 'STUDY', options: {} };
  const request = control.options[ADDON_OPTIONS_KEY] = {
    [KEYS.PENDING]: true,
    [KEYS.RPC_ID]: 'rpc-ll-1',
    [KEYS.MESSAGE]: message,
  };
  const notes = new Map([[native.noteId, native], [control.noteId, control]]);
  const receipts = new Map();
  const calls = [];
  const widthCalls = [];
  const errors = [];
  let dbSaves = 0;
  const studyController = hasWidthApi ? {
    setMindMapNodeWidths(updates, notebookId) {
      widthCalls.push({ updates: JSON.parse(JSON.stringify(updates)), notebookId });
      return typeof widthResult === 'function' ? widthResult(updates, notebookId) : widthResult;
    },
  } : {};
  const template = {
    types: { 命题: { colorIndex: 10 }, 定义: { colorIndex: 2 } },
    runUndoGroupingWithoutGlobalDBRefresh(fn, opts) { calls.push({ fn: 'undo', feature: opts && opts.feature }); return fn(); },
    renewLinks(note) { calls.push({ fn: 'renewLinks', noteId: note.noteId }); },
    getCardMigrationParent() { return { noteId: 'PARENT' }; },
    toNoExcerptVersion(note, parent, opts) {
      calls.push({ fn: 'toNoExcerptVersion', noteId: note.noteId, parentId: parent && parent.noteId, opts });
      const replacement = { noteId: 'HOST_NOTE', notebookId: 'STUDY', comments };
      notes.set(replacement.noteId, replacement);
      return replacement;
    },
    ensureLegacyCardTemplate(note, noteType, opts) {
      calls.push({ fn: 'ensureLegacyCardTemplate', noteId: note.noteId, noteType, opts });
    },
    moveCommentsArrToField(note, idxArg, field, flag) {
      calls.push({ fn: 'moveCommentsArrToField', noteId: note.noteId, idxArg, field, flag });
      return field === '证明';
    },
    setNewImportedCardWidth(note) {
      calls.push({ fn: 'setNewImportedCardWidth', noteId: note.noteId });
      throw new Error('导入卡片宽度设置失败，请撤销本批导入后检查');
    },
  };
  const owner = {};
  const deps = {
    context: receiver => receiver === owner ? { studySetId: 'STUDY', database: 'test-db' } : null,
    getNote: id => notes.get(id),
    wrapNote: note => note,
    getStudyController: () => studyController,
    runMakeCard: () => { throw new Error('should not invoke runMakeCard'); },
    runAction: (note, params, actionDeps) => mod.runBridgeAction(note, params, true, template, actionDeps),
    receiptPath: (context, rpcId) => context.database + '/' + rpcId,
    readReceipt: file => receipts.get(file) || null,
    writeReceipt: (file, value) => receipts.set(file, structuredClone(value)),
    saveDatabase: () => { dbSaves += 1; return true; },
    logError: error => errors.push(error),
  };
  return {
    native, comments, request, calls, widthCalls, errors, notes, template, deps, studyController,
    dbSaves: () => dbSaves,
    query: () => mod.queryCardCommandsForNote(owner, 'CARRIER', deps),
    run: () => mod.runCardCommandForNote(owner, COMMAND_ID, 'CARRIER', deps),
    receipt: () => receipts.get('test-db/' + request[KEYS.RPC_ID]),
  };
}

test('removeComments deletes specified HtmlNote/TextNote indices and protects LinkNote and PaintNote', () => {
  const ok = lowLevelFixture('mnknowledgebase?action=removeComments&noteId=TARGET&indices=2,4,5&expectedCount=5');
  assert.deepEqual(ok.query().map(c => c.id), [COMMAND_ID]);
  assert.equal(ok.run(), true);
  assert.equal(ok.receipt().state, 'completed');
  assert.deepEqual(ok.comments.map(c => c.type), ['LinkNote', 'PaintNote']);

  // LinkNote excerpt is strictly forbidden
  const linkGuard = lowLevelFixture('mnknowledgebase?action=removeComments&noteId=TARGET&indices=1&expectedCount=5');
  assert.equal(linkGuard.run(), false);
  assert.equal(linkGuard.receipt().state, 'error');
  assert.equal(linkGuard.comments.length, 5);
  assert.match(String(linkGuard.errors[0]), /BRIDGE_EXCERPT_COMMENT_PROTECTED/);

  // PaintNote is rejected by default
  const paintGuard = lowLevelFixture('mnknowledgebase?action=removeComments&noteId=TARGET&indices=3&expectedCount=5');
  assert.equal(paintGuard.run(), false);
  assert.equal(paintGuard.comments.length, 5);
  assert.match(String(paintGuard.errors[0]), /BRIDGE_PAINT_COMMENT_PROTECTED/);

  // PaintNote allowed only with explicit allowPaint=true
  const paintOk = lowLevelFixture('mnknowledgebase?action=removeComments&noteId=TARGET&indices=3&expectedCount=5&allowPaint=true');
  assert.equal(paintOk.run(), true);
  assert.equal(paintOk.comments.length, 4);
  assert.equal(paintOk.comments.some(c => c.type === 'PaintNote'), false);

  // expectedCount mismatch blocks deletion
  const mismatch = lowLevelFixture('mnknowledgebase?action=removeComments&noteId=TARGET&indices=2&expectedCount=9');
  assert.equal(mismatch.run(), false);
  assert.equal(mismatch.comments.length, 5);
  assert.match(String(mismatch.errors[0]), /BRIDGE_COMMENT_COUNT_MISMATCH/);
});

const excerptHostId = '11111111-1111-1111-1111-111111111111';
const excerptMemberId = '22222222-2222-2222-2222-222222222222';
const excerptRevision = 'a'.repeat(64);
const excerptAction = 'mnknowledgebase?action=removeExcerptComment&noteId=' + excerptHostId +
  '&excerptId=' + excerptMemberId + '&expectedRevision=' + excerptRevision + '&index=1&expectedCount=5';

function excerptFixture(mode = 'remove') {
  const f = lowLevelFixture(excerptAction + '&mode=' + mode);
  f.notes.delete('TARGET');
  f.native.noteId = excerptHostId;
  f.notes.set(excerptHostId, f.native);
  const member = {
    noteId: excerptMemberId, notebookId: 'STUDY', groupNoteId: excerptHostId,
    startPage: 43, startPos: '10,20', docMd5: 'book', childNotes: [],
  };
  f.notes.set(excerptMemberId, member);
  f.comments[0].noteid = excerptMemberId;
  f.native.commentState = () => ({
    ok: true, noteid: excerptHostId, revision: excerptRevision,
    comments: f.comments.map((_, index) => ({ index: index + 1 })),
  });
  const removed = [];
  f.native.removeCommentByIndex = index => {
    removed.push(index);
    f.comments.splice(index, 1);
  };
  return { ...f, member, removed };
}

test('targeted excerpt command previews without saving and removes only its exact native LinkNote', () => {
  const preview = excerptFixture('preview');
  assert.equal(preview.run(), true);
  assert.equal(preview.receipt().excerptRemoval.mode, 'preview');
  assert.equal(preview.receipt().excerptRemoval.remainingCount, 5);
  assert.equal(preview.dbSaves(), 0);
  assert.deepEqual(preview.removed, []);
  const f = excerptFixture();
  const others = structuredClone(f.comments.slice(1));
  assert.deepEqual(f.query().map(c => c.id), [COMMAND_ID]);
  assert.equal(f.run(), true);
  assert.equal(f.receipt().state, 'completed');
  assert.deepEqual(f.receipt().excerptRemoval, {
    excerptId: excerptMemberId, index: 1, previousCount: 5, remainingCount: 4, mode: 'remove',
  });
  assert.deepEqual(f.removed, [0]);
  assert.deepEqual(f.comments, others);
  assert.equal(f.dbSaves(), 1);
  assert.equal(f.run(), false);
});

test('targeted excerpt command fails closed on stale state, competing identity or non-document rows', () => {
  for (const [change, expected] of [
    [f => { f.request[KEYS.MESSAGE] = f.request[KEYS.MESSAGE].replace(excerptRevision, 'b'.repeat(64)); }, /STATE_CHANGED/],
    [f => { f.comments.push({ type: 'TextNote' }); }, /STATE_CHANGED/],
    [f => { f.comments[0].type = 'TextNote'; }, /ROW_MISMATCH/],
    [f => { f.comments[1].noteid = excerptMemberId; }, /ROW_MISMATCH/],
    [f => { f.member.groupNoteId = 'OTHER'; }, /MEMBER_MISMATCH/],
    [f => { f.member.startPage = null; }, /MEMBER_MISMATCH/],
    [f => { f.member.childMindMap = {}; }, /MEMBER_MISMATCH/],
    [f => { f.template.runUndoGroupingWithoutGlobalDBRefresh = () => {}; }, /UNDO_GROUP_NOT_ENTERED/],
    [f => { f.template.runUndoGroupingWithoutGlobalDBRefresh = callback => { f.comments[1].text = 'new edit'; callback(); }; }, /STATE_CHANGED/],
  ]) {
    const f = excerptFixture();
    change(f);
    assert.equal(f.run(), false);
    assert.equal(f.receipt().state, 'error');
    assert.match(f.receipt().error, expected);
    assert.deepEqual(f.removed, []);
    assert.equal(f.dbSaves(), 0);
  }
  assert.equal(mod.parseBridgeActionMessage(excerptAction), null);
  assert.equal(mod.parseBridgeActionMessage(excerptAction + '&mode=remove&indices=1,2'), null);
  assert.equal(mod.parseBridgeActionMessage(excerptAction + '&mode=remove&allowPaint=true'), null);
});

test('targeted excerpt command rejects native deletion of the wrong row and inconsistent saved comments', () => {
  const wrong = excerptFixture();
  wrong.native.removeCommentByIndex = () => wrong.comments.pop();
  assert.equal(wrong.run(), false);
  assert.match(wrong.receipt().error, /REMOVAL_UNVERIFIED/);
  assert.equal(wrong.dbSaves(), 0);
  const changed = excerptFixture();
  changed.deps.saveDatabase = () => { changed.comments[0].text = 'unexpected save'; return true; };
  assert.equal(changed.run(), false);
  assert.match(changed.receipt().error, /REMOVAL_UNVERIFIED/);
});

test('moveComments reorders contiguous and non-contiguous indices cleanly', () => {
  const f = lowLevelFixture('mnknowledgebase?action=moveComments&noteId=TARGET&indices=2,5&toIndex=1&expectedCount=5');
  assert.equal(f.run(), true);
  assert.deepEqual(f.comments.map(c => c.text), ['excerpt-1', '解释：', 'marginnote3app://note/OLD', '', 'Remark：']);

  const bad = lowLevelFixture('mnknowledgebase?action=moveComments&noteId=TARGET&indices=2&toIndex=9&expectedCount=5');
  assert.equal(bad.run(), false);
  assert.match(String(bad.errors[0]), /BRIDGE_MOVE_TARGET_OUT_OF_RANGE/);
});

test('receipts reject wrong rows, ignored native moves and missing fields', () => {
  const deletion = lowLevelFixture('mnknowledgebase?action=removeComments&noteId=TARGET&indices=2');
  deletion.native.removeCommentsByIndexArr = () => deletion.comments.pop();
  const movement = lowLevelFixture('mnknowledgebase?action=moveComments&noteId=TARGET&indices=2&toIndex=5');
  movement.native.moveCommentsByIndexArr = () => {};
  const field = lowLevelFixture('mnknowledgebase?action=moveCommentToField&noteId=TARGET&field=missing&index=2');
  for (const f of [deletion, movement, field]) {
    assert.equal(f.run(), false);
    assert.equal(f.receipt().state, 'error');
  }
});

test('a missing or repeated native undo callback cannot apply an unacknowledged second write', () => {
  const native = {};
  const template = vm.runInNewContext('(class {' + sourceBetween(
    '  static runUndoGroupingWithoutGlobalDBRefresh(', '  static async runUndoGroupingWithoutGlobalDBRefreshAsync('
  ) + '})', { MNUtil: native });
  let writes = 0, pending;
  native.undoGroupingNotRefresh = fn => { pending = fn; };
  assert.throws(() => template.runUndoGroupingWithoutGlobalDBRefresh(() => writes++), /同步/);
  pending();
  assert.equal(writes, 0);
  native.undoGroupingNotRefresh = fn => { fn(); fn(); };
  template.runUndoGroupingWithoutGlobalDBRefresh(() => writes++);
  assert.equal(writes, 1);
});

test('renewLinks, toNoExcerpt, ensureTemplateFields and moveCommentToField execute cleanly via bus', () => {
  const rl = lowLevelFixture('mnknowledgebase?action=renewLinks&noteId=TARGET');
  assert.equal(rl.run(), true);
  assert.ok(rl.calls.some(c => c.fn === 'renewLinks'));

  const ne = lowLevelFixture('mnknowledgebase?action=toNoExcerpt&noteId=TARGET');
  assert.equal(ne.run(), true);
  assert.equal(ne.receipt().resultNoteId, 'HOST_NOTE');
  assert.ok(ne.calls.some(c => c.fn === 'toNoExcerptVersion'));

  const et = lowLevelFixture('mnknowledgebase?action=ensureTemplateFields&noteId=TARGET&noteType=%E5%91%BD%E9%A2%98');
  assert.equal(et.run(), true);
  assert.equal(et.native.colorIndex, 10);
  assert.ok(et.calls.some(c => c.fn === 'ensureLegacyCardTemplate' && c.noteType === '命题' && c.opts.preserveLinks === true));

  const etNoColor = lowLevelFixture('mnknowledgebase?action=ensureTemplateFields&noteId=TARGET&noteType=%E5%91%BD%E9%A2%98&setColor=false');
  assert.equal(etNoColor.run(), true);
  assert.equal(etNoColor.native.colorIndex, 3);

  const etBad = lowLevelFixture('mnknowledgebase?action=ensureTemplateFields&noteId=TARGET&noteType=UNKNOWN');
  assert.equal(etBad.run(), false);
  assert.equal(etBad.receipt().state, 'skipped');

  const mf = lowLevelFixture('mnknowledgebase?action=moveCommentToField&noteId=TARGET&field=%E8%AF%81%E6%98%8E&index=5');
  assert.equal(mf.run(), true);
  assert.ok(mf.calls.some(c => c.fn === 'moveCommentsArrToField' && c.field === '证明' && Array.isArray(c.idxArg) && c.idxArg[0] === 4));

  const sw = lowLevelFixture('mnknowledgebase?action=setWidth&noteId=TARGET');
  assert.equal(sw.run(), true);
  assert.equal(sw.calls.some(c => c.fn === 'setNewImportedCardWidth'), false);
  assert.deepEqual(sw.widthCalls, [{ updates: [{ noteId: 'TARGET', width: 1072 }], notebookId: 'STUDY' }]);
  assert.equal(sw.dbSaves(), 1);
  assert.equal(sw.receipt().state, 'completed');
  assert.equal(sw.receipt().applied, true);
  assert.equal(sw.receipt().changed, true);
  assert.equal(sw.receipt().unchanged, false);
  assert.equal(sw.receipt().updated, 1);
  assert.deepEqual(sw.receipt().skipped, []);
  assert.deepEqual(sw.errors, []);

  const swExplicit = lowLevelFixture('mnknowledgebase?action=setWidth&noteId=TARGET&width=1072');
  assert.equal(swExplicit.run(), true);
  assert.equal(swExplicit.calls.some(c => c.fn === 'setNewImportedCardWidth'), false);
  assert.deepEqual(swExplicit.widthCalls, [{ updates: [{ noteId: 'TARGET', width: 1072 }], notebookId: 'STUDY' }]);

  const swOther = lowLevelFixture('mnknowledgebase?action=setWidth&noteId=TARGET&width=880');
  assert.equal(swOther.run(), true);
  assert.equal(swOther.calls.some(c => c.fn === 'setNewImportedCardWidth'), false);
  assert.deepEqual(swOther.widthCalls, [{ updates: [{ noteId: 'TARGET', width: 880 }], notebookId: 'STUDY' }]);
  assert.equal(swOther.receipt().width, 880);
  assert.equal(swOther.receipt().changed, true);

  const swOutOfRange = lowLevelFixture('mnknowledgebase?action=setWidth&noteId=TARGET&width=50');
  assert.deepEqual(swOutOfRange.query(), []);
  assert.equal(swOutOfRange.run(), false);
});

test('setWidth treats already-at-width cards as idempotent success without errors or redundant saves', () => {
  for (const widthResult of [
    { ok: true, updated: 0, skipped: [] },
    { ok: true, updated: 0, skipped: [{ noteId: 'TARGET', reason: 'unchanged' }] },
  ]) {
    const f = lowLevelFixture('mnknowledgebase?action=setWidth&noteId=TARGET&width=1072', undefined, { widthResult });
    assert.equal(f.run(), true);
    assert.equal(f.dbSaves(), 0);
    assert.deepEqual(f.errors, []);
    assert.equal(f.calls.some(c => c.fn === 'setNewImportedCardWidth'), false);
    const r = f.receipt();
    assert.equal(r.state, 'completed');
    assert.equal(r.resultNoteId, 'TARGET');
    assert.equal(r.width, 1072);
    assert.equal(r.applied, true);
    assert.equal(r.changed, false);
    assert.equal(r.unchanged, true);
    assert.equal(r.updated, 0);
    assert.equal(r.reason, 'unchanged');
  }
});

test('setWidth returns structured skipped receipts for folded, unmounted, or unsupported cards without import errors or popups', () => {
  const cases = [
    {
      name: 'ok=true skipped collapsed',
      opts: { widthResult: { ok: true, updated: 0, skipped: [{ noteId: 'TARGET', reason: 'collapsed' }] } },
      expectedReason: 'collapsed',
    },
    {
      name: 'ok=false skipped unmounted',
      opts: { widthResult: { ok: false, updated: 0, skipped: [{ noteId: 'TARGET', reason: 'not_in_mindmap' }] } },
      expectedReason: 'not_in_mindmap',
    },
    {
      name: 'ok=false folded top-level reason without skipped array',
      opts: { widthResult: { ok: false, updated: 0, reason: 'folded' } },
      expectedReason: 'folded',
    },
    {
      name: 'ObjC NSDictionary proxy skipped entry',
      opts: {
        widthResult: {
          objectForKey(k) {
            return {
              ok: true,
              updated: 0,
              skipped: [{ objectForKey: sk => ({ noteId: 'TARGET', reason: 'node_not_mounted' }[sk]) }],
            }[k];
          },
        },
      },
      expectedReason: 'node_not_mounted',
    },
    {
      name: 'host lacks setMindMapNodeWidths',
      opts: { hasWidthApi: false },
      expectedReason: 'unsupported',
    },
  ];
  for (const c of cases) {
    for (const widthParam of ['', '&width=1072', '&width=900']) {
      const f = lowLevelFixture(`mnknowledgebase?action=setWidth&noteId=TARGET${widthParam}`, undefined, c.opts);
      assert.equal(f.run(), false, c.name);
      assert.deepEqual(f.errors, [], `${c.name} must not logError or pop HUD`);
      assert.equal(f.dbSaves(), 0, c.name);
      assert.equal(f.calls.some(call => call.fn === 'setNewImportedCardWidth'), false, c.name);
      const r = f.receipt();
      assert.equal(r.state, 'skipped', c.name);
      assert.equal(r.applied, false, c.name);
      assert.equal(r.changed, false, c.name);
      assert.equal(r.unchanged, false, c.name);
      assert.equal(r.updated, 0, c.name);
      assert.equal(r.reason, c.expectedReason, c.name);
      assert.deepEqual(r.skipped, [{ noteId: 'TARGET', reason: c.expectedReason }], c.name);
    }
  }
});

test('setWidth hard host failure never emits import-rollback wording and default Bridge logError disables HUD', () => {
  const f = lowLevelFixture('mnknowledgebase?action=setWidth&noteId=TARGET&width=1072', undefined, {
    widthResult: { ok: false, updated: 0, error: 'internal_layout_error' },
  });
  assert.equal(f.run(), false);
  assert.equal(f.errors.length, 1);
  assert.match(String(f.errors[0].message), /BRIDGE_SET_WIDTH_FAILED: internal_layout_error/);
  assert.doesNotMatch(String(f.errors[0].message), /导入卡片宽度设置失败/);
  assert.equal(f.receipt().state, 'error');
  assert.match(String(f.receipt().error), /BRIDGE_SET_WIDTH_FAILED: internal_layout_error/);
  assert.deepEqual(f.receipt().nativeResult, { ok: false, updated: 0, skipped: [], reason: 'internal_layout_error' });

  // Verify production defaultDeps().logError suppresses showHUD on Bridge RPC errors.
  const errorLogCalls = [];
  const win = {};
  const owner = { window: win };
  const control = {
    noteId: 'CARRIER',
    notebookId: 'STUDY',
    options: {
      [ADDON_OPTIONS_KEY]: {
        [KEYS.PENDING]: '1',
        [KEYS.RPC_ID]: 'rpc-hud-guard',
        [KEYS.MESSAGE]: 'mnknowledgebase?action=setWidth&noteId=TARGET&width=1072',
      },
    },
  };
  const target = { noteId: 'TARGET', notebookId: 'STUDY' };
  const receipts = new Map();
  const sandbox = vm.createContext({
    MNUtil: {
      currentWindow: win,
      currentNotebookId: 'STUDY',
      dbFolder: '/tmp/db',
      studyController: { setMindMapNodeWidths: () => null },
    },
    Database: {
      sharedInstance: () => ({
        getNoteById: id => ({ CARRIER: control, TARGET: target }[id] || null),
        savedb: () => true,
      }),
    },
    MNNote: { new: n => n },
    KnowledgeBaseTemplate: { runUndoGroupingWithoutGlobalDBRefresh: fn => fn() },
    KnowledgeBasePlanRuntime: {
      paths: () => ({ directory: '/tmp/plan' }),
      readJSON: file => receipts.get(file) || null,
      writeJSON: (file, value) => { receipts.set(file, structuredClone(value)); return true; },
    },
    KnowledgeBasePlanDigest: { sha256: s => 'hash-' + s.length },
    KnowledgeBaseUtils: {
      addErrorLog(error, source, info, showHUD) {
        errorLogCalls.push({ message: error && error.message, source, info, showHUD });
      },
    },
  });
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseBridgeMergeSingleExcerpt.js', runtimeRoot), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseBridgeActionMessage.js', runtimeRoot), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseBridgeResults.js', runtimeRoot), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseBridgeCardCommands.js', runtimeRoot), 'utf8'), sandbox);
  assert.equal(sandbox.KnowledgeBaseBridgeCardCommands.runCardCommandForNote(owner, COMMAND_ID, 'CARRIER'), false);
  assert.equal(errorLogCalls.length, 1);
  assert.equal(errorLogCalls[0].source, COMMAND_ID);
  assert.equal(errorLogCalls[0].showHUD, false);
  assert.match(errorLogCalls[0].message, /BRIDGE_SET_WIDTH_FAILED/);
  assert.doesNotMatch(errorLogCalls[0].message, /导入卡片宽度设置失败/);
});

function summaryFixture(action, opt = '&allowSummary=1') {
  const heading = text => ({type:'HtmlNote',text,html:'<!DOCTYPE html><html><head></head><body><p class="p1"><span>' + text + '</span></p></body></html>'});
  const f = lowLevelFixture('mnknowledgebase?noteId=TARGET&action=' + action + opt, [
    {type:'LinkNote',noteid:'NATIVE',commentId:'native-member'},
    {type:'TextNote',text:'marginnote3app://note/A/summary/0',commentId:'summary-text'},
    heading('证明'), {type:'TextNote',text:'A'}, {type:'TextNote',text:'marginnote3app://note/OLD'},
    {type:'TextNote',text:'marginnote4app://note/MISSING'}, {type:'TextNote',text:'B'}
  ]);
  const source = {
    noteId:'TEMPLATE', MNComments:[], comments:['解释','证明','应用'].map(text => ({...heading(text), rtf:'{\\rtf1 ' + text + '}'})),
    clone() {
      f.calls.push({ fn:'clone' });
      const comments = structuredClone(this.comments);
      const donor = { noteId:'DONOR', notebookId:'STUDY', title:'Template', comments,
        removeCommentsByIndexArr(indices) { for (const index of indices) comments.splice(index, 1); } };
      f.notes.set(donor.noteId,donor);
      return donor;
    }
  };
  f.source = source;
  f.deps.deleteNote = id => {
    assert.equal(id,'DONOR');
    f.calls.push({ fn:'deleteDonor' });
    f.notes.delete(id);
  };
  Object.assign(f.template, {
    getNoteType:() => '命题', requireMakeCardTemplate:() => source,
    parseNoteComments: n => ({htmlCommentsObjArr:n.comments.map((row,index) => ({...row,index})).filter(r => r.type === 'HtmlNote')}),
    getRawCommentIndicesForManagerIndices: (_, indices) => indices, normalizeFieldName:t => t.trim(),
    resolveClonedCommentIndicesBySourceIndices: (_, indices) => indices,
    resolveFieldName:f => f, getFieldInsertionIndex:() => 3, assertSynchronousMakeAvailable() {},
    changeTitle(n) { n.title = '制卡'; }, getFirstClassificationParentNote:() => null,
    shouldAutoAddToReview:() => false, syncFinalMakeCardIndex:() => ({success:true})
  });
  Object.assign(f.native, {summary:true,
    removeCommentByIndex(i) { f.comments.splice(i,1); },
    merge(copy) {
      assert.equal(copy.title, '');
      f.comments.push(...structuredClone(copy.comments));
    },
    appendNoteLink(n) { f.comments.push({type:'TextNote',text:'marginnote4app://note/' + n.noteId}); }
  });
  f.notes.set('OLD',{noteId:'OLD',groupNoteId:'NEW'});
  f.notes.set('NEW',{noteId:'NEW'});
  return f;
}

test('summary legacy rich headers upgrade at exact slots with native data and no writes on replay', () => {
  const action='ensureTemplateFields&noteType=命题&setColor=false&repairExistingOnly=true';
  const f = summaryFixture(action);
  const header = (text, native) => ({
    type:'HtmlNote', text, html:'<b>' + text + '</b>',
    ...(native ? { htmlSize:{width:0,height:0}, rtf:'{\\rtf1 ' + text + '}' } : { medialst:[], tag:'' })
  });
  const headings = ['证明','相关思考','相关链接','应用'];
  f.source.comments = headings.map(label => header(label, true));
  f.source.comments.splice(2,0,header('关键词',true));
  f.comments.splice(0, f.comments.length,
    ...['A','B','C'].map(id => ({type:'TextNote',text:'marginnote4app://note/' + id + '/summary/0'})),
    {type:'LinkNote',noteid:'EXCERPT',q_hpic:'opaque-media-ref'},
    {type:'TextNote',markdown:true,text:'题干'}, header('证明',false),
    {type:'TextNote',markdown:true,text:'证明正文'}, header('相关思考',false),
    {type:'TextNote',markdown:true,text:'问题'}, header('关键词：测试',true),
    header('相关链接',false), {type:'TextNote',text:'marginnote4app://note/RELATED'}, header('应用',false));
  const before = structuredClone(f.comments);
  const indices = [5,7,10,12];
  assert.equal(f.run(),true,f.receipt()?.error);
  assert.deepEqual(f.comments.map((row,i) => indices.includes(i) ? before[i] : row),before);
  assert.deepEqual(indices.map(i=>f.comments[i]), f.source.comments.filter(row=>row.text !== '关键词'));
  assert.equal(f.native.colorIndex,3);
  assert.equal(f.dbSaves(),1);
  const original = structuredClone(f.comments);
  f.request[KEYS.RPC_ID] = 'rpc-summary-replay';
  assert.equal(f.run(),true,f.receipt()?.error);
  assert.deepEqual(f.comments,original);
  assert.equal(f.calls.filter(call=>call.fn==='clone').length,1);
  assert.equal(f.dbSaves(),1);
});

test('summary repair with a swallowed native move removes only witnessed new headers', () => {
  const f = summaryFixture('ensureTemplateFields&noteType=命题&setColor=false');
  const before = structuredClone(f.comments);
  f.native.moveCommentsByIndexArr = () => {};
  assert.equal(f.run(),false);
  assert.equal(f.receipt().errorCode,'BRIDGE_SUMMARY_WRITE_UNVERIFIED');
  assert.equal(f.receipt().nativeResult.requiresUndo,false);
  assert.deepEqual(f.comments,before);
});

test('summary donor cleanup proves absence after index failure, a thrown merge, and a silent delete', () => {
  for (const failure of ['indices','merge','deleteNoOp']) {
    const f = summaryFixture('ensureTemplateFields&noteType=命题&setColor=false');
    const original = structuredClone(f.comments);
    if (failure !== 'merge') f.template.resolveClonedCommentIndicesBySourceIndices = () => [-1,-1,-1];
    else f.native.merge = () => { throw new Error('MERGE_BEFORE_CONSUME'); };
    if (failure === 'deleteNoOp') f.deps.deleteNote = () => true;
    assert.equal(f.run(),false);
    assert.equal(f.notes.has('DONOR'),failure === 'deleteNoOp');
    assert.equal(f.receipt().nativeResult.donorCleanup,failure === 'deleteNoOp' ? 'unverified' : 'removed');
    assert.equal(f.receipt().nativeResult.requiresUndo,failure === 'deleteNoOp');
    assert.equal(f.notes.get('TARGET'),f.native);
    assert.deepEqual(f.comments,original);
  }
});

function assertNativeAllocationCleanup(failure, expectedCode) {
  const f = summaryFixture('ensureTemplateFields&noteType=命题&setColor=false');
  const original = structuredClone(f.comments);
  const previous = { Database:global.Database, MNNote:global.MNNote };
  const reads = [], deleted = [];
  const getNote = f.deps.getNote;
  f.deps.getNote = id => { reads.push(id); return getNote(id); };
  const child = {noteId:'DONOR_CHILD',notebookId:'STUDY'};
  const donor = {noteId:'DONOR',notebookId:'STUDY',childNotes:failure === 'wrap' ? [] : [child]};
  f.source.clone = () => assert.fail('uses the native allocator when available');
  global.Database = {sharedInstance:()=>({
    cloneNotesToTopic(notes, bookId) {
      assert.deepEqual(notes,[f.source]);
      assert.equal(bookId,'STUDY');
      f.notes.set(donor.noteId,donor);
      if (donor.childNotes.length) f.notes.set(child.noteId,child);
      return [donor.noteId];
    },
    deleteBookNoteTree(id) {
      assert.equal(id,donor.noteId);
      deleted.push(id);
      f.notes.delete(id);
      f.notes.delete(child.noteId);
    },
  })};
  global.MNNote = {new(id) {
    assert.equal(id,donor.noteId);
    return failure === 'wrap' ? undefined : {
      note:donor, noteId:id,
      deleteDescendants() { throw new Error('DONOR_DESCENDANT_PRUNE_FAILED'); },
    };
  }};
  try {
    assert.equal(f.run(),false);
    assert.equal(f.receipt().errorCode,expectedCode);
    assert.equal(f.receipt().nativeResult.donorCleanup,'removed');
    assert.equal(f.receipt().nativeResult.requiresUndo,false);
    assert.equal(f.notes.has('DONOR'),false);
    assert.equal(f.notes.has('DONOR_CHILD'),false);
    assert.equal(f.notes.get('TARGET'),f.native);
    assert.ok(reads.filter(id=>id==='DONOR').length >= 3, 'allocated donor is read before wrapping, before cleanup and after delete');
    if (failure === 'prune') {
      assert.deepEqual(deleted,['DONOR']);
      assert.ok(reads.includes('DONOR_CHILD'), 'cloned descendants are verified absent after tree cleanup');
    } else assert.equal(f.calls.filter(({fn})=>fn==='deleteDonor').length,1);
    assert.deepEqual(f.comments,original);
    assert.equal(f.dbSaves(),0);
  } finally { Object.assign(global,previous); }
}

test('summary native donor is recovered when wrapping an allocated ID returns undefined', () => {
  assertNativeAllocationCleanup('wrap','BRIDGE_SUMMARY_TEMPLATE_COPY_INVALID');
});

test('summary native donor tree is recovered when pruning its allocated descendants throws', () => {
  assertNativeAllocationCleanup('prune','DONOR_DESCENDANT_PRUNE_FAILED');
});

test('summary native comment signatures detect opaque size changes and reject unknown objects before cloning', () => {
  const oldDatabase = global.Database;
  const dimensions = new WeakMap();
  class NativeSize {
    constructor(geometry) { dimensions.set(this,geometry); }
    get [Symbol.toStringTag]() { return 'NSConcreteValue'; }
    objCType() { return '{CGSize=dd}'; }
  }
  global.Database = { transArrayToJSCompatible: values => values.map(value => dimensions.get(value)) };
  try {
    const changed = summaryFixture('ensureTemplateFields&noteType=命题&setColor=false');
    const body = changed.comments[3];
    body.htmlSize = new NativeSize('{1, 2}');
    const merge = changed.native.merge;
    changed.native.merge = copy => {
      merge(copy);
      body.htmlSize = new NativeSize('{2, 2}');
    };
    assert.equal(changed.run(),false);
    assert.equal(changed.receipt().errorCode,'BRIDGE_SUMMARY_WRITE_UNVERIFIED');
    assert.equal(changed.receipt().nativeResult.requiresUndo,true);
    assert.equal(changed.dbSaves(),0);
    assert.equal(changed.notes.has('DONOR'),false);

    const unknown = summaryFixture('ensureTemplateFields&noteType=命题&setColor=false');
    unknown.comments[3].opaque = Object.create({});
    assert.equal(unknown.run(),false);
    assert.equal(unknown.receipt().errorCode,'BRIDGE_SUMMARY_FIELD_UNREADABLE');
    assert.equal(unknown.calls.some(({fn})=>fn==='clone'),false);
  } finally { global.Database = oldDatabase; }
});

function withNativeGeometry(check) {
  // Binary NSKeyedArchiver graphs shaped like the USB SQLite evidence.
  const archives = {
    rect: 'YnBsaXN0MDDUAQIDBAUGBwpYJHZlcnNpb25ZJGFyY2hpdmVyVCR0b3BYJG9iamVjdHMSAAGGoF8QD05TS2V5ZWRBcmNoaXZlctEICVRyb290gAGkCwwTFFUkbnVsbNMNDg8QERJaTlMucmVjdHZhbFYkY2xhc3NaTlMuc3BlY2lhbIACgAMQA18QFHt7MCwgMH0sIHsxMTIwLCA0OX190hUWFxhaJGNsYXNzbmFtZVgkY2xhc3Nlc1dOU1ZhbHVlohcZWE5TT2JqZWN0CBEaJCkyN0lMUVNYXmVwd4KEhoifpK+4wMMAAAAAAAABAQAAAAAAAAAaAAAAAAAAAAAAAAAAAAAAzA==',
    point: 'YnBsaXN0MDDUAQIDBAUGBwpYJHZlcnNpb25ZJGFyY2hpdmVyVCR0b3BYJG9iamVjdHMSAAGGoF8QD05TS2V5ZWRBcmNoaXZlctEICVRyb290gAGkCwwTFFUkbnVsbNMNDg8QERJbTlMucG9pbnR2YWxWJGNsYXNzWk5TLnNwZWNpYWyAAoADEAFWezAsIDB90hUWFxhaJGNsYXNzbmFtZVgkY2xhc3Nlc1dOU1ZhbHVlohcZWE5TT2JqZWN0CBEaJCkyN0lMUVNYXmVxeIOFh4mQlaCpsbQAAAAAAAABAQAAAAAAAAAaAAAAAAAAAAAAAAAAAAAAvQ==',
    size: 'YnBsaXN0MDDUAQIDBAUGBwpYJHZlcnNpb25ZJGFyY2hpdmVyVCR0b3BYJG9iamVjdHMSAAGGoF8QD05TS2V5ZWRBcmNoaXZlctEICVRyb290gAGkCwwTFFUkbnVsbNMNDg8QERJaTlMuc2l6ZXZhbFYkY2xhc3NaTlMuc3BlY2lhbIACgAMQAlZ7MCwgMH3SFRYXGFokY2xhc3NuYW1lWCRjbGFzc2VzV05TVmFsdWWiFxlYTlNPYmplY3QIERokKTI3SUxRU1heZXB3goSGiI+Un6iwswAAAAAAAAEBAAAAAAAAABoAAAAAAAAAAAAAAAAAAAC8',
    unknown: 'YnBsaXN0MDDUAQIDBAUGBwpYJHZlcnNpb25ZJGFyY2hpdmVyVCR0b3BYJG9iamVjdHMSAAGGoF8QD05TS2V5ZWRBcmNoaXZlctEICVRyb290gAGkCwwTFFUkbnVsbNMNDg8QERJaTlMucmVjdHZhbFYkY2xhc3NaTlMuc3BlY2lhbIACgAMQBF8QFHt7MCwgMH0sIHsxMTIwLCA0OX190hUWFxhaJGNsYXNzbmFtZVgkY2xhc3Nlc1dOU1ZhbHVlohcZWE5TT2JqZWN0CBEaJCkyN0lMUVNYXmVwd4KEhoifpK+4wMMAAAAAAAABAQAAAAAAAAAaAAAAAAAAAAAAAAAAAAAAzA==',
    wrongKey: 'YnBsaXN0MDDUAQIDBAUGBwpYJHZlcnNpb25ZJGFyY2hpdmVyVCR0b3BYJG9iamVjdHMSAAGGoF8QD05TS2V5ZWRBcmNoaXZlctEICVRyb290gAGkCwwTFFUkbnVsbNMNDg8QERJaTlMuc2l6ZXZhbFYkY2xhc3NaTlMuc3BlY2lhbIACgAMQA18QFHt7MCwgMH0sIHsxMTIwLCA0OX190hUWFxhaJGNsYXNzbmFtZVgkY2xhc3Nlc1dOU1ZhbHVlohcZWE5TT2JqZWN0CBEaJCkyN0lMUVNYXmVwd4KEhoifpK+4wMMAAAAAAAABAQAAAAAAAAAaAAAAAAAAAAAAAAAAAAAAzA==',
    wrongClass: 'YnBsaXN0MDDUAQIDBAUGBwpYJHZlcnNpb25ZJGFyY2hpdmVyVCR0b3BYJG9iamVjdHMSAAGGoF8QD05TS2V5ZWRBcmNoaXZlctEICVRyb290gAGkCwwTFFUkbnVsbNMNDg8QERJaTlMucmVjdHZhbFYkY2xhc3NaTlMuc3BlY2lhbIACgAMQA18QFHt7MCwgMH0sIHsxMTIwLCA0OX190hUWFxhaJGNsYXNzbmFtZVgkY2xhc3Nlc1xPdGhlck5TVmFsdWWiFxlYTlNPYmplY3QIERokKTI3SUxRU1heZXB3goSGiJ+kr7jFyAAAAAAAAAEBAAAAAAAAABoAAAAAAAAAAAAAAAAAAADR',
    malformed: 'YnBsaXN0MDDUAQIDBAUGBwpYJHZlcnNpb25ZJGFyY2hpdmVyVCR0b3BYJG9iamVjdHMSAAGGoF8QD05TS2V5ZWRBcmNoaXZlctEICVRyb290gAGkCwwTFFUkbnVsbNMNDg8QERJaTlMucmVjdHZhbFYkY2xhc3NaTlMuc3BlY2lhbIACgAMQA18QF3t7MCwgMH0sIHsxMTIwLCAxZTk5OX190hUWFxhaJGNsYXNzbmFtZVgkY2xhc3Nlc1dOU1ZhbHVlohcZWE5TT2JqZWN0CBEaJCkyN0lMUVNYXmVwd4KEhoiip7K7w8YAAAAAAAABAQAAAAAAAAAaAAAAAAAAAAAAAAAAAAAAzw==',
  };
  const previous = { NSKeyedArchiver: global.NSKeyedArchiver, Database: global.Database };
  const archived = new WeakMap(), projected = new WeakMap();
  class NativeValue { get [Symbol.toStringTag]() { return 'NSConcreteValue'; } }
  class EncodedValue extends NativeValue {
    objCType() { return projected.get(this).encoding; }
  }
  global.NSKeyedArchiver = { archivedDataWithRootObject: value => ({
    base64Encoding: () => archives[archived.get(value)]
  }) };
  global.Database = { transArrayToJSCompatible: values => values.map(value => projected.get(value)?.description) };
  const fromArchive = name => {
    const value = new NativeValue();
    archived.set(value, name);
    return value;
  };
  const fromEncoding = (encoding, description) => {
    const value = new EncodedValue();
    projected.set(value, { encoding, description });
    return value;
  };
  try {
    const rect = fromArchive('rect'), point = fromArchive('point'), size = fromArchive('size');
    const cocoaRect = '{_NSRect={_NSPoint=dd}{_NSSize=dd}}';
    const projectedRect = fromEncoding(cocoaRect, '{{139.03930541860859, 64.116051767386637}, {14.320336435355387, 333.27328431372547}}');
    const editedRect = fromEncoding(cocoaRect, '{{0, 0}, {1120, 50}}');
    const cocoaPoint = fromEncoding('{NSPoint=ff}', 'NSPoint: {0, 0}');
    const invalid = [
      ...['unknown', 'wrongKey', 'wrongClass', 'malformed'].map(fromArchive),
      fromEncoding(cocoaRect, '{{0, 0}, {1120, 49}'),
      fromEncoding('{CGRect={CGPoint=dd}{CGSize=ff}}', '{{0, 0}, {1120, 49}}'),
      Object.create({ objCType: () => cocoaRect }),
    ];
    check({ rect, projectedRect, editedRect, point, size, cocoaPoint, invalid });
  } finally {
    Object.assign(global, previous);
  }
}

function geometrySummaryFixture(rect, projectedRect, point, size, cocoaPoint) {
  const f = summaryFixture('ensureTemplateFields&noteType=命题&setColor=false');
  const link = f.comments[0], selections = [{ imgRect: rect, rect: projectedRect, origin: cocoaPoint }];
  link.q_hpic = { selLst: selections };
  f.comments[2].htmlSize = size;
  f.comments[2].rtf = f.source.comments[1].rtf;
  f.comments[3].origin = point;
  f.comments[3].index = 3;
  f.comments[3].type = 'SketchNote';
  f.comments[3].rect = rect;
  return { f, selection: selections[0] };
}

test('summary native nested geometry preserves excerpt and SketchNote rectangles, points and size', () => {
  withNativeGeometry(({ rect, projectedRect, point, size, cocoaPoint }) => {
    const { f, selection } = geometrySummaryFixture(rect, projectedRect, point, size, cocoaPoint);
    assert.equal(f.run(), true, f.receipt()?.error);
    assert.equal(f.receipt().state, 'completed');
    assert.equal(f.comments[0].q_hpic.selLst[0], selection);
    assert.equal(selection.imgRect, rect);
    assert.equal(selection.rect, projectedRect);
    assert.equal(f.comments.find(row => row.type === 'SketchNote').rect, rect);
  });
});

test('summary native geometry rejects changed coordinates and all cross-type replacements', () => {
  withNativeGeometry(({ rect, projectedRect, editedRect, point, size, cocoaPoint }) => {
    for (const [before, after] of [[rect, editedRect], [size, point], [point, size], [size, rect], [rect, point]]) {
      const { f, selection } = geometrySummaryFixture(before, projectedRect, point, size, cocoaPoint);
      const merge = f.native.merge;
      f.native.merge = copy => { merge(copy); selection.imgRect = after; };
      assert.equal(f.run(), false);
      assert.equal(f.receipt().errorCode, 'BRIDGE_SUMMARY_LINKS_CHANGED');
      assert.equal(f.dbSaves(), 0);
    }
  });
});

test('summary native geometry refuses unknown archiver specials, classes and malformed coordinates before writes', () => {
  withNativeGeometry(({ rect, projectedRect, point, size, cocoaPoint, invalid }) => {
    for (const value of invalid) {
      const { f } = geometrySummaryFixture(rect, value, point, size, cocoaPoint);
      assert.equal(f.run(), false);
      assert.equal(f.receipt().errorCode, 'BRIDGE_SUMMARY_FIELD_UNREADABLE');
      assert.equal(f.calls.some(({ fn }) => fn === 'clone'), false);
      assert.equal(f.dbSaves(), 0);
    }
  });
});

test('summary legacy-header repair rejects unknown stored metadata without dropping it', () => {
  const f = summaryFixture('ensureTemplateFields&noteType=命题&setColor=false');
  Object.defineProperty(f.comments[2],'persistedExtra',{value:'must survive',enumerable:false});
  assert.equal(f.run(),false);
  assert.equal(f.receipt().errorCode,'BRIDGE_SUMMARY_TEMPLATE_FIELD_UNRECOGNIZED');
  assert.equal(f.comments[2].persistedExtra,'must survive');
  assert.equal(f.calls.some(({fn})=>fn==='clone'),false);
  assert.equal(f.dbSaves(),0);
});

test('summary legacy repair preserves differently stored punctuation even when the field name and HTML match', () => {
  const f = summaryFixture('ensureTemplateFields&noteType=命题&setColor=false&repairExistingOnly=true');
  const normalize = sourceBetween('  static normalizeFieldName(fieldText) {','\n  /**');
  f.template.normalizeFieldName = vm.runInNewContext('(class {' + normalize + '}).normalizeFieldName');
  const old = f.comments[2];
  const template = f.source.comments.find(row=>row.text === '证明');
  old.text = '证明：';
  assert.equal(f.template.normalizeFieldName(old.text),template.text);
  assert.equal(old.html,template.html);
  assert.equal(f.run(),false);
  assert.equal(f.receipt().errorCode,'BRIDGE_SUMMARY_TEMPLATE_FIELD_UNRECOGNIZED');
  assert.equal(f.comments[2],old);
  assert.equal(f.comments[2].text,'证明：');
  assert.equal(f.calls.some(({fn})=>fn==='clone'),false);
  assert.equal(f.dbSaves(),0);
});

test('summary repair distinguishes missing, valid and corrupt RTF in strings and native bytes', () => {
  const data = text => ({ base64Encoding: () => Buffer.from(text,'utf8').toString('base64') });
  const valid = '{\\rtf1 {x} \\{ \\}}';
  const invalid = ['{\\rtf','{\\rtf1','{\\rtf1 {x}', '{\\rtf1 ok} trailing'];
  for (const binary of [false,true]) {
    for (const text of [valid,...invalid]) {
      const f = summaryFixture('ensureTemplateFields&noteType=命题&setColor=false&repairExistingOnly=true');
      f.comments[2].rtf = binary ? data(text) : text;
      assert.equal(f.run(),text===valid,f.receipt()?.error);
      if (text !== valid) assert.equal(f.receipt().errorCode,'BRIDGE_SUMMARY_RTF_UNREADABLE');
      assert.equal(f.calls.some(({fn})=>fn==='clone'),false);
      assert.equal(f.dbSaves(),0);
    }
  }
});

test('summary RPC opt-in covers the complete in-place action list and protects both native representations', () => {
  const actions = [
    ['makeCard&noteType=命题', f => { assert.equal(f.native.title,'制卡'); assert.equal(f.native.colorIndex,10); assert.deepEqual(f.comments.filter(c => c.type === 'HtmlNote').map(c => c.text),['解释','证明','应用']); }],
    ['ensureTemplateFields&noteType=命题&preserveLinks=false', f => { assert.equal(f.comments[2].text,'解释'); assert.equal(f.comments.at(-1).text,'应用'); }],
    ['moveComments&indices=7&toIndex=3', f => assert.equal(f.comments[3].text,'B')],
    ['moveCommentToField&field=证明&index=4', f => assert.equal(f.comments.at(-1).text,'A')],
    ['removeComments&indices=4,7', f => assert.equal(f.comments.length,5)],
    ['renewLinks', f => { assert.ok(f.comments.some(r => r.text === 'marginnote4app://note/NEW')); assert.ok(!f.comments.some(r => r.text?.endsWith('MISSING'))); }],
    ['setWidth&width=800', f => assert.equal(f.widthCalls.length,1)],
  ];
  for (const [action,check] of actions) {
    const denied = summaryFixture(action,'');
    const original = structuredClone(denied.comments);
    assert.deepEqual(denied.query(),[]);
    assert.equal(denied.run(),false);
    assert.equal(denied.receipt().errorCode,'BRIDGE_SUMMARY_OPT_IN_REQUIRED');
    assert.deepEqual(denied.comments,original);
    const f = summaryFixture(action);
    assert.equal(f.query().length,1);
    assert.equal(f.run(),true,action + ': ' + f.receipt()?.error);
    assert.deepEqual(f.comments.slice(0,2),original.slice(0,2));
    check(f);
  }
});

test('summary rejects protected members, crossing slots, replacement and stale native state', () => {
  for (const [action,code] of [
    ['removeComments&indices=4,1','LINK_PROTECTED'], ['removeComments&indices=7,2','LINK_PROTECTED'],
    ['moveComments&indices=7,1&toIndex=6','LINK_PROTECTED'], ['moveComments&indices=7&toIndex=1','LINK_POSITION'],
    ['moveCommentToField&field=证明&index=1','LINK_PROTECTED'], ['toNoExcerpt','MIGRATION_UNSAFE']
  ]) {
    const f = summaryFixture(action), original = structuredClone(f.comments);
    assert.equal(f.run(),false);
    assert.equal(f.receipt().errorCode,'BRIDGE_SUMMARY_' + code);
    assert.deepEqual(f.comments,original);
    assert.equal(f.dbSaves(),0);
  }
  const f = summaryFixture('moveCommentToField&field=摘录');
  f.template.getFieldInsertionIndex = () => 0;
  assert.equal(f.run(),false);
  assert.equal(f.receipt().errorCode,'BRIDGE_SUMMARY_LINK_POSITION');
  const stale = summaryFixture('removeComments&indices=7');
  stale.template.runUndoGroupingWithoutGlobalDBRefresh = fn => { stale.comments.unshift({type:'LinkNote',noteid:'late'}); return fn(); };
  assert.equal(stale.run(),false);
  assert.equal(stale.receipt().errorCode,'BRIDGE_SUMMARY_STATE_CHANGED');
  assert.equal(stale.comments.length,8);
});

test('summary document excerpt preview is read-only and targeted LinkNote removal always fails', () => {
  for (const mode of ['preview','remove']) {
    const f = excerptFixture(mode);
    f.native.summary = true;
    f.request[KEYS.MESSAGE] += '&allowSummary=true';
    const before = structuredClone(f.comments);
    assert.equal(f.run(),mode === 'preview');
    if (mode === 'remove') assert.equal(f.receipt().errorCode,'BRIDGE_SUMMARY_LINK_PROTECTED');
    assert.deepEqual(f.comments,before);
    assert.equal(f.dbSaves(),0);
  }
});

test('control-card receipts carry target classification failures across the existing terminal channel', () => {
  const {fixture,submap} = require('./bridge-merge-single-excerpt-regression');
  const f = fixture(), entry = submap(f);
  const rejected = f.preview(entry.noteId);
  assert.equal(rejected.receipt.state,'error');
  assert.equal(rejected.receipt.changed,false);
  assert.deepEqual(rejected.receipt.targetDiagnostic,{phase:'merge_preflight',failedCheck:'submap_root'});
  assert.deepEqual(f.run(rejected.message,rejected.requested).receipt,rejected.receipt);
 assert.equal(f.storeOpens,undefined);
 assert.equal(f.stats.groups + f.stats.merges + f.stats.saves,0);
});

function makeCardChainFixture() {
  const templateMerged = sourceBetween(
    '  static templateMergedCardMake(note,',
    '  /**\n   * 处理定义卡片与命题/例子卡片之间的链接',
  );
  const makeCard = sourceBetween('  static makeCard(note,', '  /**\n   * 已合并模板的卡片制卡');
  const linked = [];
  const ctx = vm.createContext({
    linked,
    KnowledgeBaseUtils: { log() {}, addErrorLog() {} },
    KnowledgeBaseDefinitionConcept: { getRuntime: () => ({ deferMakeCard: () => false }) },
  });
  vm.runInContext(`globalThis.Template = class {
    static types = {归类:{colorIndex:0},命题:{colorIndex:10},例子:{colorIndex:7}};
    static withImportedTemplateRepair(){ return {handled:false}; }
    static getMakeCardReviewPolicy(){ return {allowed:false,reason:'test'}; }
    static assertSynchronousMakeAvailable(){}
    static checkExcerptShellLocation(){}
    static getExistingDefinitionPropositionParent(){ return null; }
    static assertMakeCardTemplateAvailable(){}
    static _beginMakeCardPerf(){ return {}; }
    static _makeCardPerfNow(){ return 0; }
    static _recordMakeCardPerf(){}
    static _finishMakeCardPerf(){}
    static getQuickReadingMakeCardPolicy(){ return {mode:'full'}; }
    static getNoteType(note){ return note.type || null; }
    static getNoteTypeByColor(color){ return color===7?'例子':color===10?'命题':null; }
    static isIntermediateKnowledge(){ return false; }
    static isOldTemplateCard(){ return false; }
    static hasCompleteMakeCardFields(){ return false; }
    static refreshNotes(){}
    static sanitizeNoteCommentsForMake(){}
    static renewNote(note){ return note; }
    static mergeTemplateAndAutoMoveNoteContent(){}
    static changeTitle(){}
    static changeNoteColor(){}
    static moveClassificationLinksFromApplicationToRelatedField(){}
    static linkParentNote(note,force,accumulate,noteType){
      linked.push({noteId:note.noteId,colorIndex:note.colorIndex,noteType});
      note.comments.push({type:'TextNote',text:'parent-bucket-link:'+note.noteId,parentLink:true});
    }
    static autoMoveNewContent(){}
    static moveTaskCardLinksToRelatedField(){}
    static moveSummaryLinksToTop(){}
    static handleDefinitionPropositionLinks(){}
    static ensureProofLinkedNotesApplicationLinks(){}
    static cleanupMakeCardClassificationLinkFields(){}
    static queueIntermediateKnowledgeCompletion(){}
    static syncFinalMakeCardIndex(){ return {success:true}; }
    static completeIntermediateKnowledge(){}
    static shouldSuppressQuickReadingDefinitionIndexHUD(){ return false; }
    static runUndoGroupingWithoutGlobalDBRefresh(fn){ return fn(); }
    ${templateMerged}
    ${makeCard}
  };`, ctx);
  return { Template: ctx.Template, linked };
}

test('makeCardFromBroadcast passes linkParentNote through makeCard to templateMergedCardMake', () => {
  for (const colorIndex of [7, 10]) {
    for (const [params, expectLinked] of [
      [{ linkParentNote: false }, false],
      [{ linkParentNote: true }, true],
      [{}, true],
    ]) {
      const { Template, linked } = makeCardChainFixture();
      const note = {
        noteId: 'TARGET',
        notebookId: 'STUDY',
        colorIndex,
        type: colorIndex === 7 ? '例子' : '命题',
        comments: [],
      };
      const result = mod.makeCardFromBroadcast(note, {
        addToReview: false,
        reviewEverytime: false,
        ...params,
      }, true, Template);
      assert.equal(result, note);
      assert.equal(linked.length, expectLinked ? 1 : 0);
      assert.equal(note.comments.some(comment => comment.parentLink), expectLinked);
      if (expectLinked) assert.equal(linked[0].noteType, colorIndex === 7 ? '例子' : '命题');
    }
  }
});

function definitionLinkChainFixture() {
  const templateMerged = sourceBetween(
    '  static templateMergedCardMake(note,',
    '  /**\n   * 处理定义卡片与命题/例子卡片之间的链接',
  );
  const makeCard = sourceBetween('  static makeCard(note,', '  /**\n   * 已合并模板的卡片制卡');
  const handleLinks = sourceBetween(
    '  static handleDefinitionPropositionLinks(note,',
    '  /**\n   * 是否已经链接广义父卡片了',
  );
  const calls = { linkParentNote: [], moveField: [], appended: [] };
  const ctx = vm.createContext({
    calls,
    KnowledgeBaseUtils: { log() {}, addErrorLog() {} },
    KnowledgeBaseDefinitionConcept: { getRuntime: () => ({ deferMakeCard: () => false }) },
  });
  vm.runInContext(`globalThis.Template = class {
    static types = {归类:{colorIndex:0},命题:{colorIndex:10},例子:{colorIndex:7}};
    static withImportedTemplateRepair(){ return {handled:false}; }
    static getMakeCardReviewPolicy(){ return {allowed:false,reason:'test'}; }
    static assertSynchronousMakeAvailable(){}
    static checkExcerptShellLocation(){}
    static getExistingDefinitionPropositionParent(){ return null; }
    static assertMakeCardTemplateAvailable(){}
    static _beginMakeCardPerf(){ return {}; }
    static _makeCardPerfNow(){ return 0; }
    static _recordMakeCardPerf(){}
    static _finishMakeCardPerf(){}
    static getQuickReadingMakeCardPolicy(){ return {mode:'full'}; }
    static getNoteType(note){ return note && note.type || null; }
    static getNoteTypeByColor(color){ return color===7?'例子':color===10?'命题':null; }
    static isIntermediateKnowledge(){ return false; }
    static isOldTemplateCard(){ return false; }
    static hasCompleteMakeCardFields(){ return false; }
    static refreshNotes(){}
    static sanitizeNoteCommentsForMake(){}
    static renewNote(note){ return note; }
    static mergeTemplateAndAutoMoveNoteContent(){}
    static changeTitle(){}
    static changeNoteColor(){}
    static moveClassificationLinksFromApplicationToRelatedField(){}
    static linkParentNote(note,force,accumulate,noteType){
      calls.linkParentNote.push({noteId:note.noteId,force,accumulate,noteType});
    }
    static autoMoveNewContent(){}
    static moveTaskCardLinksToRelatedField(){}
    static moveSummaryLinksToTop(){}
    static ensureProofLinkedNotesApplicationLinks(){}
    static cleanupMakeCardClassificationLinkFields(){}
    static queueIntermediateKnowledgeCompletion(){}
    static syncFinalMakeCardIndex(){ return {success:true}; }
    static completeIntermediateKnowledge(){}
    static shouldSuppressQuickReadingDefinitionIndexHUD(){ return false; }
    static runUndoGroupingWithoutGlobalDBRefresh(fn){ return fn(); }
    static getNoteIndexInAnotherNote(note,anotherNote){
      return (anotherNote.comments || []).findIndex(c => c.type === 'linkComment' && c.text === note.noteId);
    }
    static moveCommentsArrToField(note,indexArr,field,toBottom){
      calls.moveField.push({noteId:note.noteId,indexArr:Array.from(indexArr),field,toBottom});
      return true;
    }
    ${handleLinks}
    ${templateMerged}
    ${makeCard}
  };`, ctx);
  return { Template: ctx.Template, calls };
}

test('linkParentNote=false skips definition mutual links on both ends for real parent-child pairs', () => {
  const pairs = [
    ['定义','例子',7],
    ['定义','命题',10],
    ['例子','定义',5],
    ['命题','定义',5],
  ];
  for (const [parentType,childType,childColor] of pairs) {
    for (const [params,expectLinked] of [
      [{ linkParentNote:false },false],
      [{ linkParentNote:true },true],
      [{},true],
    ]) {
      const { Template, calls } = definitionLinkChainFixture();
      const makeNote = (noteId,type,colorIndex) => ({
        noteId,notebookId:'STUDY',type,colorIndex,comments:[],
        appendNoteLink(other,linkType){
          calls.appended.push({from:noteId,to:other.noteId,linkType});
          this.comments.push({type:'linkComment',text:other.noteId,linkType});
        },
      });
      const parent = makeNote('PARENT',parentType,parentType==='例子'?7:parentType==='命题'?10:5);
      const child = makeNote('TARGET',childType,childColor);
      child.parentNote = parent;
      const result = mod.makeCardFromBroadcast(child, {
        addToReview:false,
        reviewEverytime:false,
        ...params,
      }, true, Template);
      assert.equal(result,child);
      const childLinks = child.comments.filter(c => c.type === 'linkComment');
      const parentLinks = parent.comments.filter(c => c.type === 'linkComment');
      if (!expectLinked) {
        assert.equal(childLinks.length,0,`${parentType}->${childType} child links`);
        assert.equal(parentLinks.length,0,`${parentType}->${childType} parent links`);
        assert.equal(calls.appended.length,0);
        assert.equal(calls.linkParentNote.length,0);
      } else {
        assert.deepEqual(childLinks.map(c => c.text),['PARENT']);
        assert.deepEqual(parentLinks.map(c => c.text),['TARGET']);
        assert.equal(calls.appended.length,2);
        assert.deepEqual(calls.linkParentNote.map(c => [c.noteId,c.noteType]),[['TARGET',childType]]);
      }
    }
  }
});
