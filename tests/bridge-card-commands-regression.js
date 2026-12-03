'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const sourceRoot = path.resolve(__dirname, '..');
const runtimeRoot = process.env.MNKB_BRIDGE_TEST_ROOT || sourceRoot;
const mod = require(path.join(runtimeRoot, 'KnowledgeBaseBridgeCardCommands.js'));
const { COMMAND_ID, ADDON_OPTIONS_KEY, KEYS } = mod;
const main = fs.readFileSync(path.join(runtimeRoot, 'main.js'), 'utf8');
const utils = fs.readFileSync(path.join(runtimeRoot, 'utils.js'), 'utf8');
const payload = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'build/payload.json'), 'utf8'));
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
