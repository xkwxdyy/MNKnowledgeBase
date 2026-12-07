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
        if (state.failRefresh === notebookId) throw new Error('refresh failed');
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
    saveDatabase() {
      state.saves++;
      if (state.failSave === 'throw') throw new Error('save failed');
      return !state.failSave;
    },
    logError(error) { errors.push(error); },
  };
  return { src, note, control, options, events, errors, state, template,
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
  ordinary.appendNoteLink = source => ordinary.comments.push(link(`${source.noteId}/summary/0`));
  f.src.comments = [...prefix, field('反例'), md('ORDINARY', 'SUMMARY')];
  const beforeSource = snapshot(f.src);
  const beforeTarget = snapshot(target);
  f.stage('&id=SOURCE');
  assert.equal(f.broadcast(message('&id=SOURCE')), false);
  assert.equal(f.options.bridgeRpcPending, '1');
  assert.deepEqual(f.events, []);
  assert.equal(f.run(), true, String(f.errors.at(-1)));
  assertCounts(f.receipt(), 2, 1, 1);
  assert.deepEqual(ordinary.comments, [field('应用'), link('SOURCE/summary/0')]);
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

test('native summary URLs and HTML backlinks match existing links by the base note ID', () => {
  const f = fixture();
  const existing = f.note('EXISTING', [field('应用'), link('source/summary/0')]);
  const rich = f.note('RICH', [field('应用'), { ...field('已在应用'), html: `<a href='${url('source/summary/0')}'>来源</a>` }]);
  const target = f.note('NEW', [field('应用')]);
  f.src.comments = [field('证明'), link('NEW/summary/0'), link('EXISTING/summary/0'), link('RICH/summary/0'),
    field('反例'), md('new', 'existing/summary/0')];
  const prior = [structuredClone(existing.comments), structuredClone(rich.comments)];
  f.stage('&id=SOURCE');
  assert.equal(f.run(), true);
  assertCounts(f.receipt(), 3, 1, 2);
  assert.deepEqual([existing.comments, rich.comments], prior);
  assert.deepEqual(target.comments, [field('应用'), link('SOURCE')]);
  f.stage('&id=SOURCE');
  assert.equal(f.run(), true);
  assertCounts(f.receipt(), 3, 0, 3);
});

test('rich HTML is scanned as body and does not end the proof field', () => {
  const f = fixture();
  const rich = { ...field('相关思考'), html: `<p>相关思考 <a HREF="${url('FROM-HTML/summary/0')}">引理</a></p>` };
  const fromHtml = f.note('FROM-HTML', [field('应用'), rich, field('相关链接')]);
  const later = f.note('LATER', [field('应用')]);
  const ignored = f.note('IGNORED', [field('应用')]);
  f.src.comments = [field('证明'), rich, link('LATER'), field('题干'), link('IGNORED')];
  f.stage('&id=SOURCE');
  assert.equal(f.run(), true);
  assertCounts(f.receipt(), 2, 2, 0);
  assert.deepEqual(fromHtml.comments, [field('应用'), rich, link('SOURCE'), field('相关链接')]);
  assert.deepEqual(later.comments, [field('应用'), link('SOURCE')]);
  assert.deepEqual(ignored.comments, [field('应用')]);
});

test('custom HTML headings terminate proof and application fields', () => {
  const f = fixture();
  const heading = { ...field('补充讨论'), html: '<p>补充讨论</p>' };
  const target = f.note('TARGET', [field('应用'), heading, link('SOURCE')]);
  const ignored = f.note('IGNORED', [field('应用')]);
  f.src.comments = [field('证明'), link('TARGET'), heading, link('IGNORED')];
  f.stage('&id=SOURCE');
  assert.equal(f.run(), true);
  assertCounts(f.receipt(), 1, 1, 0);
  assert.deepEqual(target.comments, [field('应用'), link('SOURCE'), heading, link('SOURCE')]);
  assert.deepEqual(ignored.comments, [field('应用')]);
});

test('HTML text anchors count and commented anchors do not affect links or field boundaries', () => {
  const f = fixture();
  const anchor = id => `<a href="${url(id)}">引用</a>`;
  const target = f.note('ACTIVE', [field('应用'), { ...field('回链正文'), htmlText: anchor('SOURCE') }]);
  const hidden = f.note('HIDDEN', [field('应用')]);
  const ignored = f.note('IGNORED', [field('应用')]);
  const following = f.note('FOLLOWING', [field('应用')]);
  f.src.comments = [field('证明'), { ...field(anchor('HIDDEN')), html: `<p data-sample='${anchor('HIDDEN')}'>正文</p>`,
    htmlText: `<!-- ${anchor('HIDDEN')} -->${anchor('ACTIVE')}` },
    { ...md('FOLLOWING'), text: `${md('FOLLOWING').text} <!-- ${anchor('HIDDEN')} -->` },
    { ...field('补充讨论'), html: `<!-- ${anchor('HIDDEN')} --><p>补充讨论</p>` }, link('IGNORED')];
  f.stage('&id=SOURCE');
  assert.equal(f.run(), true);
  assertCounts(f.receipt(), 2, 1, 1);
  assert.equal(target.comments.length, 2);
  assert.deepEqual(following.comments, [field('应用'), link('SOURCE')]);
  assert.deepEqual(hidden.comments, [field('应用')]);
  assert.deepEqual(ignored.comments, [field('应用')]);
});

test('legacy callers may link to summary targets and the Bridge opts out', () => {
  const f = fixture();
  const prefix = [link('PROTECTED/summary/0')];
  const target = f.note('SUMMARY', [...prefix, field('应用')]);
  target.summary = true;
  f.src.comments = [field('证明'), link('SUMMARY')];
  f.stage('&id=SOURCE');
  assert.equal(f.run(), true);
  assertCounts(f.receipt(), 1, 0, 1);
  assert.deepEqual(target.comments, [...prefix, field('应用')]);

  f.template.runUndoGroupingWithoutGlobalDBRefresh(() => {
    const guarded = f.template.ensureProofLinkedNotesApplicationLinks(f.src, { skipSummaryTargets: true });
    assert.deepEqual({ ...guarded }, { checked: 1, added: 0, skipped: 1 });
    const legacy = f.template.ensureProofLinkedNotesApplicationLinks(f.src);
    assert.deepEqual({ ...legacy }, { checked: 1, added: 1, skipped: 0 });
  });
  assert.deepEqual(target.comments, [...prefix, field('应用'), link('SOURCE')]);
});

test('a failed append readback rolls back its new row and preserves other successful writes and counts', () => {
  const f = fixture();
  const before = [field('应用'), field('相关链接'), link('SOURCE')];
  const first = f.note('FIRST', [field('应用')]);
  const broken = f.note('BROKEN', structuredClone(before), 'BROKEN-BOOK');
  const last = f.note('LAST', [field('应用')], 'OTHER-BOOK');
  const append = broken.appendNoteLink;
  broken.appendNoteLink = () => broken.comments.push(link('WRONG'));
  f.src.comments = [field('证明'), md('FIRST', 'BROKEN', 'LAST')];
  f.stage('&id=SOURCE');
  assert.equal(f.run(), false);
  const receipt = f.receipt();
  assert.equal(receipt.state, 'error');
  assert.equal(receipt.errorCode, 'BRIDGE_PROOF_APPLICATION_LINKS_FAILED');
  assert.deepEqual([receipt.checked, receipt.added, receipt.skipped], [3, 2, 1]);
  assert.deepEqual(receipt.failures, [{ targetNoteId: 'BROKEN', errorCode: 'BRIDGE_PROOF_BACKLINK_APPEND_UNVERIFIED' }]);
  assert.equal(receipt.saved, true);
  assert.deepEqual(broken.comments, before);
  assert.deepEqual(first.comments, [field('应用'), link('SOURCE')]);
  assert.deepEqual(last.comments, [field('应用'), link('SOURCE')]);
  assert.deepEqual(f.events.filter(event => event.startsWith('refresh:')), ['refresh:BOOK', 'refresh:OTHER-BOOK']);
  assert.equal(f.state.saves, 1);
  f.stage('&id=SOURCE', receipt.rpcId);
  assert.equal(f.run(), false);
  assert.deepEqual(f.receipt(), receipt);
  assert.equal(f.state.saves, 1);
  broken.appendNoteLink = append;
  f.stage('&id=SOURCE');
  assert.equal(f.run(), true);
  assertCounts(f.receipt(), 3, 1, 2);
  assert.deepEqual(broken.comments, [field('应用'), link('SOURCE'), field('相关链接'), link('SOURCE')]);
});

test('an unverified rollback stops the batch before refresh or database save', () => {
  for (const failBy of ['wrong-order', 'ignored-removal']) {
    const f = fixture();
    const first = f.note('FIRST', [field('应用')]);
    const broken = f.note('BROKEN', [field('应用'), field('题干'), link('OTHER')]);
    const last = f.note('LAST', [field('应用')]);
    if (failBy === 'wrong-order') {
      broken.sortCommentsByNewIndices = () => {
        [broken.comments[0], broken.comments[1]] = [broken.comments[1], broken.comments[0]];
      };
    } else {
      broken.sortCommentsByNewIndices = () => {};
      broken.removeCommentsByIndexArr = () => {};
    }
    f.src.comments = [field('证明'), md('FIRST', 'BROKEN', 'LAST')];
    f.stage('&id=SOURCE');
    assert.equal(f.run(), false);
    const receipt = f.receipt();
    assert.equal(receipt.state, 'error');
    assert.equal(receipt.errorCode, 'BRIDGE_PROOF_BACKLINK_ROLLBACK_UNVERIFIED');
    assert.deepEqual([receipt.checked, receipt.added, receipt.skipped], [2, 1, 0]);
    assert.equal(receipt.saved, false);
    assert.deepEqual(receipt.failures, [{ targetNoteId: 'BROKEN', errorCode: receipt.errorCode }]);
    assert.deepEqual(first.comments, [field('应用'), link('SOURCE')]);
    assert.deepEqual(last.comments, [field('应用')]);
    assert.deepEqual(f.events, ['undo', 'append:FIRST', 'append:BROKEN']);
    assert.equal(f.state.saves, 0);
    f.stage('&id=SOURCE', receipt.rpcId);
    assert.equal(f.run(), false);
    assert.deepEqual(f.receipt(), receipt);
    assert.equal(f.state.saves, 0);
  }
});

test('native append failure becomes an error with no save or refresh', () => {
  const f = fixture();
  const target = f.note('TARGET', [field('应用')]);
  target.appendNoteLink = () => {};
  f.src.comments = [field('证明'), link('TARGET')];
  f.stage('&noteId=SOURCE');
  assert.equal(f.run(), false);
  const receipt = f.receipt();
  assert.equal(receipt.errorCode, 'BRIDGE_PROOF_APPLICATION_LINKS_FAILED');
  assert.deepEqual(receipt.failures, [{ targetNoteId: 'TARGET', errorCode: 'BRIDGE_PROOF_BACKLINK_APPEND_UNVERIFIED' }]);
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
  const receipt = f.receipt();
  assert.equal(receipt.errorCode, 'BRIDGE_PROOF_APPLICATION_LINKS_FAILED');
  assert.deepEqual(receipt.failures, [{ targetNoteId: 'TARGET', errorCode: 'BRIDGE_PROOF_BACKLINK_MOVE_UNVERIFIED' }]);
  assert.deepEqual(target.comments, before);
  assert.deepEqual(f.events, ['undo', 'append:TARGET']);
  assert.equal(f.state.saves, 0);
  target.sortCommentsByNewIndices = sort;
  f.stage('&noteId=SOURCE');
  assert.equal(f.run(), true, String(f.errors.at(-1)));
  assertCounts(f.receipt(), 1, 1, 0);
  assert.deepEqual(target.comments, [field('应用'), link('SOURCE'), field('题干'), link('SOURCE')]);
});

test('failures after the native append or move leave the original rows in order', () => {
  for (const phase of ['append', 'move']) {
    const f = fixture();
    const before = [field('应用'), field('相关链接'), link('OTHER')];
    const target = f.note('TARGET', structuredClone(before));
    const method = phase === 'append' ? 'appendNoteLink' : 'sortCommentsByNewIndices';
    const original = target[method];
    target[method] = (...args) => {
      original.apply(target, args);
      throw new Error('native call interrupted after writing');
    };
    f.src.comments = [field('反例'), link('TARGET')];
    f.stage('&id=SOURCE');
    assert.equal(f.run(), false);
    const receipt = f.receipt();
    assert.deepEqual([receipt.checked, receipt.added, receipt.skipped], [1, 0, 1]);
    assert.equal(receipt.failures[0].errorCode, `BRIDGE_PROOF_BACKLINK_${phase.toUpperCase()}_UNVERIFIED`);
    assert.deepEqual(target.comments, before);
    assert.equal(f.state.saves, 0);
  }
});

test('save and refresh errors keep the verified counts and distinguish persistence', () => {
  for (const failSave of [false, true, 'throw']) {
    const f = fixture();
    const a = f.note('FIRST', [field('应用')]);
    const b = f.note('SECOND', [field('应用')], 'UPSTREAM');
    f.state.failSave = failSave;
    f.state.failRefresh = failSave ? null : 'BOOK';
    f.src.comments = [field('证明'), md('FIRST', 'SECOND')];
    f.stage('&id=SOURCE');
    assert.equal(f.run(), false);
    const receipt = f.receipt();
    assert.equal(receipt.errorCode, failSave ? 'BRIDGE_DATABASE_SAVE_FAILED' : 'BRIDGE_PROOF_APPLICATION_LINKS_FINALIZATION_FAILED');
    assert.deepEqual([receipt.checked, receipt.added, receipt.skipped], [2, 2, 0]);
    assert.equal(receipt.saved, !failSave);
    assert.equal(f.state.saves, 1);
    assert.deepEqual(f.events.filter(event => event.startsWith('refresh:')), ['refresh:BOOK', 'refresh:UPSTREAM']);
    assert.deepEqual(a.comments, b.comments);
  }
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
