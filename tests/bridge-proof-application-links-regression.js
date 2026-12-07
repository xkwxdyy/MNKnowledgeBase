'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const bridge = require(resolveRuntimePath('KnowledgeBaseBridgeCardCommands.js'));
const { snapshot } = require(resolveRuntimePath('KnowledgeBaseSummaryCard.js'));
const KnowledgeBasePlanCore = require(resolveRuntimePath('KnowledgeBasePlanCore.js'));
const source = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');
const templateSource = source.slice(0, source.indexOf('\nclass KnowledgeBaseIndexer'));
const action = 'ensureProofApplicationLinks';
const message = suffix => `mnknowledgebase?action=${action}${suffix}`;
const url = id => `marginnote4app://note/${id}`;
const field = text => ({ type: 'HtmlNote', text });
const link = id => ({ type: 'TextNote', text: url(id) });
const md = (...ids) => ({ type: 'TextNote', markdown: true, text: ids.map(id => `[ref](${url(id)})`).join(' ') });

function commentType(raw) {
  if (raw.type === 'HtmlNote') return 'HtmlComment';
  if (raw.type === 'TextNote' && raw.text.startsWith('marginnote4app://note/')) {
    return raw.text.endsWith('/summary/0') ? 'summaryComment' : 'linkComment';
  }
  return raw.markdown ? 'markdownComment' : raw.type;
}

function fixture() {
  const notes = new Map();
  const journal = new Map();
  const events = [];
  const writes = [];
  const errors = [];
  const options = {};
  const state = { inUndo: false, serial: 0, fullRefreshes: 0, saves: 0 };
  const MNUtil = {
    currentNotebookId: 'BOOK',
    undoGroupingNotRefresh(run, notebookId) {
      assert.equal(notebookId, 'BOOK');
      assert.equal(state.inUndo, false);
      events.push('undo');
      state.inUndo = true;
      try { run(); } finally { state.inUndo = false; }
    },
    undoGrouping() { assert.fail('automatic refresh from an undo group'); },
    refreshAfterDBChanged() { state.fullRefreshes++; },
    app: {
      refreshAfterDBChanged(notebookId) {
        assert.ok(notebookId);
        assert.equal(state.inUndo, false);
        events.push(`refresh:${notebookId}`);
      },
    },
    showHUD() { assert.fail('unexpected HUD from RPC'); },
  };
  const ctx = vm.createContext({ MNUtil, KnowledgeBasePlanCore,
    HtmlMarkdownUtils: { isHtmlMDComment: () => false },
    MNComment: { getCommentType: commentType, new: raw => ({ ...raw, type: commentType(raw) }) },
    MNNote: { new: note => typeof note === 'string' ? notes.get(note) : note },
  });
  const template = vm.runInContext(`${templateSource}\nKnowledgeBaseTemplate;`, ctx);

  function note(noteId, comments, notebookId = 'BOOK') {
    const value = {
      noteId, comments, notebookId, title: '【命题 >> 示例】',
      get MNComments() { return this.comments.map(ctx.MNComment.new); },
      appendNoteLink(sourceNote, direction) {
        assert.ok(state.inUndo);
        assert.equal(direction, 'To');
        events.push(`append:${noteId}`);
        this.comments.push(link(sourceNote.noteId));
      },
      sortCommentsByNewIndices(destinations) {
        assert.ok(state.inUndo);
        events.push(`move:${noteId}`);
        const reordered = [];
        destinations.forEach((dest, src) => { reordered[dest] = this.comments[src]; });
        this.comments = reordered;
      },
      removeCommentsByIndexArr(indices) {
        assert.ok(state.inUndo);
        for (const index of indices) this.comments.splice(index, 1);
      },
    };
    notes.set(noteId, value);
    return value;
  }
  const control = note('CONTROL', []);
  control.options = { [bridge.ADDON_OPTIONS_KEY]: options };
  control.setAddonValueForKey = (value, key) => {
    writes.push([key, value]);
    if (value === null) delete options[key]; else options[key] = value;
    return true;
  };
  const src = note('SOURCE', []);
  const owner = {};
  const deps = {
    context: receiver => receiver === owner ? { studySetId: 'BOOK', database: 'fixture' } : null,
    getNote: id => notes.get(id),
    wrapNote: raw => raw,
    runAction: (wrapped, params, actionDeps) => bridge.runBridgeAction(wrapped, params, true, template, actionDeps),
    receiptPath: (_, id) => id,
    readReceipt: id => journal.get(id) || null,
    writeReceipt: (id, value) => journal.set(id, structuredClone(value)),
    saveDatabase() { state.saves++; return true; },
    logError(error) { errors.push(error); },
  };
  return { src, note, control, options, events, errors, state,
    stage(suffix, id = `rpc-${++state.serial}`) {
      Object.assign(options, { bridgeRpcPending: '1', bridgeRpcId: id, bridgeRpcMessage: message(suffix) });
    },
    run: () => bridge.runCardCommandForNote(owner, bridge.COMMAND_ID, control.noteId, deps),
    query: () => bridge.queryCardCommandsForNote(owner, control.noteId, deps),
    broadcast: msg => bridge.runPendingBroadcast(owner, msg, deps),
    receipt() {
      assert.equal(options.bridgeRpcResultId, options.bridgeRpcId);
      assert.deepEqual(writes.at(-1), ['bridgeRpcPending', null]);
      const value = JSON.parse(options.bridgeRpcResult);
      assert.deepEqual(value, journal.get(options.bridgeRpcId));
      return value;
    },
  };
}

function assertCounts(receipt, checked, added, skipped) {
  assert.equal(receipt.state, 'completed');
  assert.equal(receipt.resultNoteId, 'SOURCE');
  assert.deepEqual([receipt.checked, receipt.added, receipt.skipped], [checked, added, skipped]);
}

test('both source parameter names resolve to the same Bridge action', () => {
  for (const suffix of ['&noteId=SOURCE', '&id=SOURCE']) {
    const parsed = bridge.parseBridgeActionMessage('marginnote4app://addon/' + message(suffix));
    assert.deepEqual({ ...parsed }, { action, noteId: 'SOURCE' });
    const f = fixture();
    f.stage(suffix);
    assert.equal(f.query()[0].id, bridge.COMMAND_ID);
    assert.equal(f.run(), true);
    assertCounts(f.receipt(), 0, 0, 0);
    assert.deepEqual(f.events, ['undo']);
    assert.equal(f.state.saves, 0);
  }
});

test('malformed IDs and missing source records have terminal error receipts', () => {
  const f = fixture();
  for (const suffix of ['', '&noteId=', '&id=BAD%2FID', '&id=SOURCE&noteId=SOURCE', '&noteId=SOURCE&unexpected=1']) {
    assert.equal(bridge.parseBridgeActionMessage(message(suffix)), null);
    f.stage(suffix);
    assert.equal(f.run(), false);
    assert.equal(f.receipt().errorCode, 'BRIDGE_INVALID_PARAMS');
  }
  for (const id of ['MISSING', 'FOREIGN']) {
    f.note('FOREIGN', [], 'OTHER-BOOK');
    f.stage(`&noteId=${id}`);
    assert.equal(f.run(), false);
    assert.equal(f.receipt().errorCode, 'BRIDGE_TARGET_UNAVAILABLE');
  }
  assert.deepEqual(f.events, []);
  assert.equal(f.state.saves, 0);
});

test('proof and counterexample targets are deduplicated and only changed notebooks refresh', () => {
  const f = fixture();
  const a = f.note('TARGET-A', [field('应用：'), field('相关思考')]);
  const b = f.note('TARGET-B', [field('应用'), field('题干')], 'UPSTREAM');
  const c = f.note('TARGET-C', [field('应用')], 'UPSTREAM');
  const existing = f.note('EXISTING', [field('应用'), md('source')]);
  const noField = f.note('NO-FIELD', [field('题干')], 'SKIPPED-BOOK');
  const ignored = f.note('IGNORED', [field('应用')]);
  f.src.comments = [field('题干'), link('IGNORED'), field('证明'), link('TARGET-A'),
    md('target-a', 'MISSING', 'source', 'NO-FIELD'), field('反例'), md('TARGET-B', 'target-b', 'EXISTING', 'TARGET-C'),
    field('相关思考'), md('IGNORED')];
  const original = structuredClone(f.src.comments);
  f.stage('&noteId=SOURCE');
  assert.equal(f.run(), true, String(f.errors.at(-1)));
  assertCounts(f.receipt(), 7, 3, 4);
  assert.deepEqual(f.src.comments, original);
  assert.deepEqual(a.comments, [field('应用：'), link('SOURCE'), field('相关思考')]);
  assert.deepEqual(b.comments, [field('应用'), link('SOURCE'), field('题干')]);
  assert.deepEqual(c.comments, [field('应用'), link('SOURCE')]);
  assert.deepEqual(existing.comments, [field('应用'), md('source')]);
  assert.deepEqual(noField.comments, [field('题干')]);
  assert.deepEqual(ignored.comments, [field('应用')]);
  assert.deepEqual(f.events, ['undo', 'append:TARGET-A', 'move:TARGET-A', 'append:TARGET-B', 'move:TARGET-B',
    'append:TARGET-C', 'refresh:BOOK', 'refresh:UPSTREAM']);
  assert.equal(f.state.saves, 1);
  f.events.length = 0;
  f.stage('&noteId=SOURCE');
  assert.equal(f.run(), true);
  assertCounts(f.receipt(), 7, 0, 7);
  assert.deepEqual(f.events, ['undo']);
  assert.equal(f.state.saves, 1);
  assert.equal(f.state.fullRefreshes, 0);
});

test('summary sources are read and cited summary targets are skipped with protected slots intact', () => {
  const f = fixture();
  const prefix = [link('LONG-SUMMARY-ID/summary/0'), { type: 'LinkNote', noteid: 'EXCERPT' }, link('OTHER-SUMMARY/summary/0')];
  const target = f.note('SUMMARY', [...prefix, field('应用'), md('OTHER')]);
  target.summary = true;
  f.src.summary = true;
  const ordinary = f.note('ORDINARY', [field('应用')]);
  f.src.comments = [...prefix, field('反例'), md('ORDINARY', 'SUMMARY')];
  const beforeSource = snapshot(f.src);
  const beforeTarget = snapshot(target);
  f.stage('&id=SOURCE');
  assert.equal(f.run(), true, String(f.errors.at(-1)));
  assertCounts(f.receipt(), 2, 1, 1);
  assert.deepEqual(ordinary.comments, [field('应用'), link('SOURCE')]);
  f.stage('&id=SOURCE&allowSummary=1');
  assert.equal(f.run(), true);
  assertCounts(f.receipt(), 2, 0, 2);
  assert.equal(snapshot(f.src), beforeSource);
  assert.equal(snapshot(target), beforeTarget);
  assert.deepEqual(target.comments, [...prefix, field('应用'), md('OTHER')]);
  f.control.summary = true;
  f.stage('&id=SOURCE');
  assert.deepEqual(f.query(), []);
  assert.equal(f.run(), false);
});

test('native append failure becomes an error with no save or refresh', () => {
  const f = fixture();
  const target = f.note('TARGET', [field('应用')]);
  target.appendNoteLink = () => {};
  f.src.comments = [field('证明'), link('TARGET')];
  f.stage('&noteId=SOURCE');
  assert.equal(f.run(), false);
  assert.equal(f.receipt().errorCode, 'BRIDGE_ACTION_FAILED');
  assert.deepEqual(f.events, ['undo']);
  assert.equal(f.state.saves, 0);
});

test('a swallowed move removes only the verified new link and allows a clean retry', () => {
  const f = fixture();
  const before = [field('应用'), field('题干'), link('SOURCE')];
  const target = f.note('TARGET', structuredClone(before));
  const sort = target.sortCommentsByNewIndices;
  target.sortCommentsByNewIndices = () => {};
  f.src.comments = [field('证明'), link('TARGET')];
  f.stage('&noteId=SOURCE');
  assert.equal(f.run(), false);
  assert.equal(f.receipt().errorCode, 'BRIDGE_ACTION_FAILED');
  assert.deepEqual(target.comments, before);
  assert.deepEqual(f.events, ['undo', 'append:TARGET']);
  assert.equal(f.state.saves, 0);
  target.sortCommentsByNewIndices = sort;
  f.stage('&noteId=SOURCE');
  assert.equal(f.run(), true, String(f.errors.at(-1)));
  assertCounts(f.receipt(), 1, 1, 0);
  assert.deepEqual(target.comments, [field('应用'), link('SOURCE'), field('题干'), link('SOURCE')]);
});

test('managed broadcasts require the matching pending request and replay the receipt without another write', () => {
  const f = fixture();
  const destination = f.note('TARGET', [field('应用')]);
  f.src.comments = [field('证明'), link('TARGET')];
  const canonical = message('&noteId=SOURCE');
  assert.equal(f.broadcast(canonical), false);
  f.stage('&noteId=SOURCE');
  assert.equal(f.broadcast(canonical), false);
  f.src.options = f.control.options;
  f.src.setAddonValueForKey = f.control.setAddonValueForKey;
  assert.equal(f.broadcast(canonical + '&allowSummary=true'), false);
  assert.equal(f.broadcast('marginnote4app://addon/' + canonical), true, String(f.errors.at(-1)));
  const original = f.receipt();
  assertCounts(original, 1, 1, 0);
  f.stage('&noteId=SOURCE', original.rpcId);
  assert.equal(f.broadcast(canonical), true);
  assert.deepEqual(f.receipt(), original);
  assert.deepEqual(destination.comments, [field('应用'), link('SOURCE')]);
  assert.equal(f.state.saves, 1);
});
