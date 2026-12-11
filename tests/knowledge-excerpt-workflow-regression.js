'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {test} = require('node:test');
const {resolveRuntimePath} = require('./support/runtime-paths');
const {fixture: mergeFixture} = require('./bridge-merge-single-excerpt-regression');
const bridge = require(resolveRuntimePath('KnowledgeBaseBridgeCardCommands.js'));
const workflow = require(resolveRuntimePath('KnowledgeBaseExcerptWorkflow.js'));
const actionMessage = require(resolveRuntimePath('KnowledgeBaseBridgeActionMessage.js'));

function fixture() {
  const f = mergeFixture();
  const root = f.note('ROOT');
  const other = f.note('OTHER');
  const owner = {window: {}};
  Object.assign(f, {root, other, owner, refreshCalls: 0, dirtyCalls: 0, confirms: 0});
  let ids = 0;
  f.deps.excerptIO = {
    rootId: () => f.noRoot ? '' : root.noteId,
    isProposition: raw => [f.host, other].includes(raw),
    uniqueId: () => 'event-' + ++ids,
    read: f.deps.readReceipt,
    write: f.deps.writeReceipt,
    dirty(book) { assert.equal(book, 'BOOK'); f.dirtyCalls++; },
    create(title, book) {
      assert.equal(book, 'BOOK');
      const branch = f.note('REGISTRY');
      branch.noteTitle = title;
      return branch;
    },
    attach(parent, child) { parent.childNotes.push(child); child.parentNote = parent; },
    append(branch, text) { branch.comments.push({type:'TextNote', text}); },
    physical: global.KnowledgeBaseMergeTransaction.bridgeExcerptSnapshot,
  };
  f.deps.confirmExcerptMerge = async () => { f.confirms++; return f.confirm !== false; };
  f.deps.refreshExcerptIndex = async (id, scope, check) => {
    check();
    assert.equal(scope.studySetId, 'BOOK');
    f.refreshCalls++;
    await f.refreshWait;
    check();
    return {success: !f.failIndex, id};
  };
  f.query = id => bridge.readExcerptWorkflow(owner, id ?? f.host.noteId, f.deps);
  f.list = () => bridge.readExcerptWorkflow(owner, undefined, f.deps);
  f.mark = (pending = true, suffix = '', id = 'HOST') =>
    f.run('mnknowledgebase?action=markExcerptPending&targetNoteId='+id+'&pending='+pending+suffix);
  f.local = () => bridge.attachToolbarExcerpt(owner, {
    targetNoteId:'HOST', sourceNoteId:'EXCERPT', studySetId:'BOOK', windowId:owner.window, ...f.payload,
  }, f.deps);
  f.beginRefresh = (id = 'HOST', requestId = 'refresh') => {
    Object.assign(f.metadata,{bridgeRpcMessage:'mnknowledgebase?action=refreshSearchCardIndex&targetNoteId='+id+'&resultMode=terminal',
      bridgeRpcId:requestId,bridgeRpcPending:'1'});
    return bridge.runCardCommandForNote(owner,bridge.COMMAND_ID,'CONTROL',f.deps);
  };
  f.flush = () => new Promise(resolve => setImmediate(resolve));
  return f;
}

test('explicit pending and cleared facts are append-only and bound to the native main root', () => {
  const f = fixture();
  assert.equal(f.query().registryStatus, 'registry_unavailable');
  f.noRoot = true;
  assert.equal(f.query().registryStatus, 'no_workspace_root');
  assert.equal(f.mark().receipt.errorCode, 'BRIDGE_EXCERPT_NO_WORKSPACE_ROOT');
  f.noRoot = false;
  const original = f.mark(true, '&note=%E5%BE%85%E8%A1%A5');
  assert.equal(original.receipt.excerptWorkflowState, 'pending_excerpt');
  assert.equal(original.receipt.studySetId, 'BOOK');
  assert.equal(original.receipt.targetNoteId, 'HOST');
  assert.equal(original.receipt.changed, true);
  assert.deepEqual(f.run(original.message, original.requested).receipt, original.receipt);
  assert.equal(f.mark(true, '&reason=%E5%BE%85%E8%A1%A5').receipt.changed, false);
  const branch = f.root.childNotes[0];
  assert.equal(branch.comments.length, 2);
  assert.equal(f.query('OTHER').registryStatus, 'absent_verified');
  assert.deepEqual(f.list().cards.map(card => card.targetNoteId), ['HOST']);
  assert.equal(f.mark(false, '&reason=checked').receipt.excerptWorkflowState, 'cleared');
  assert.equal(branch.comments.length, 3);
  const events = branch.comments.slice(1).map(row => JSON.parse(row.text.split('V1:')[1]));
  assert.equal(events[1].previousEventId, events[0].eventId);
  assert.notEqual(events[1].eventId, events[0].eventId);
  assert.equal(events[0].reason, '待补');
  assert.equal(events[1].reason, 'checked');
  assert.deepEqual(f.list().cards, []);
});

test('temporarily missing, truncated, and divergent registry reads preserve known pending intent', () => {
  const f = fixture();
  assert(f.mark().ok);
  const branch = f.root.childNotes.pop();
  assert.equal(f.query().registryStatus, 'registry_unavailable');
  assert.equal(f.query().lastKnownIntent, 'pending_excerpt');
  assert.equal(f.list().cards[0].targetNoteId, 'HOST');
  assert.equal(f.mark(false).ok, false);
  f.root.childNotes.push(branch);
  const event = branch.comments.pop();
  assert.equal(f.query().lastKnownIntent, 'pending_excerpt');
  assert.equal(f.query().registryStatus, 'registry_unavailable');
  branch.comments.push(event);
  const next = JSON.parse(event.text.split('V1:')[1]);
  branch.comments.push({type:'TextNote', text:'MNKB_EXCERPT_EVENT_V1:' + JSON.stringify({...next,eventId:'fork'})});
  assert.equal(f.query().registryStatus, 'conflict');
  branch.comments.pop();
  assert.equal(f.query().excerptWorkflowState, 'pending_excerpt');
});

test('failed native save preserves the last verified intent and retries without appending the same event', () => {
  const f = fixture();
  assert(f.mark().ok);
  const branch = f.root.childNotes[0];
  const save = f.deps.saveDatabase;
  f.deps.saveDatabase = () => false;
  assert.equal(f.mark(false, '&note=rechecked').receipt.errorCode, 'BRIDGE_EXCERPT_SAVE_UNVERIFIED');
  assert.equal(f.query().lastKnownIntent, 'pending_excerpt');
  assert.equal(f.query().registryStatus, 'registry_unavailable');
  assert.equal(f.mark(true, '&note=another').receipt.errorCode, 'BRIDGE_EXCERPT_RECONCILIATION_REQUIRED');
  f.deps.saveDatabase = save;
  assert.equal(f.mark(false, '&note=rechecked').receipt.excerptWorkflowState, 'cleared');
  assert.equal(branch.comments.length, 3);
});

test('real single-excerpt merge preserves proof children and advances local state, including index-only retry and Undo/Redo', async () => {
  const f = fixture();
  assert(f.mark().ok);
  const branch = f.root.childNotes[0], events = structuredClone(branch.comments);
  f.failIndex = true;
  const merge = f.execute(f.preview());
  assert.equal(merge.receipt.mergeStatus, 'merged');
  await f.flush();
  assert.equal(f.query().excerptWorkflowState, 'excerpt_attached_index_pending');
  assert.equal(f.refreshCalls, 1);
  assert.deepEqual(f.host.childNotes.map(note => note.noteId), ['PROOF-A', 'PROOF-B']);
  assert.deepEqual(f.proof.childNotes.map(note => note.noteId), ['DEEP']);
  assert.equal(f.host.comments[0].noteid, f.source.noteId);
  f.failIndex = false;
  assert.equal(f.beginRefresh(), true);
  await f.flush();
  assert.equal(JSON.parse(f.metadata.bridgeRpcResult).excerptWorkflowState, 'completed');
  assert.equal(f.query().excerptWorkflowState, 'completed');
  assert.equal(f.stats.merges, 1);
  assert.equal(f.stats.groups, 1);
  assert.equal(f.stats.undo, 0);
  assert.deepEqual(branch.comments, events);
  const mergedRows = f.host.comments.slice();
  const mergedSource = {...f.source};
  f.deps.undoManager().undo();
  assert.equal(f.query().excerptWorkflowState, 'pending_excerpt');
  Object.assign(f.source, mergedSource);
  f.host.comments = mergedRows;
  assert.equal(f.query().excerptWorkflowState, 'completed');
  assert.deepEqual(branch.comments, events);
});

test('only truly owned physical excerpts count, and pre-existing excerpts are excluded', () => {
  const f = fixture();
  f.host.comments.unshift({type:'LinkNote', noteid:'EXCERPT'});
  assert.equal(f.mark().ok, true);
  assert.equal(f.query().excerptWorkflowState, 'pending_excerpt');
  f.host.comments[0].q_htext = 'cached physical text';
  f.objects.delete('EXCERPT');
  assert.equal(f.query().excerptWorkflowState, 'awaiting_verification');
  const g = fixture();
  g.source.groupNoteId = 'HOST';
  g.source.parentNote = null;
  g.host.comments.unshift({type:'LinkNote', noteid:'EXCERPT'});
  assert(g.mark().ok);
  assert.equal(g.query().excerptWorkflowState, 'pending_excerpt');
});

test('protocol branch is pruned from unified search discovery and scan counts', async () => {
  const f = fixture();
  assert(f.mark().ok);
  const branch = f.root.childNotes[0];
  const stray = f.note('STRAY', branch);
  assert(workflow.excludes(branch));
  assert(workflow.excludes(stray));
  assert(!workflow.excludes(f.host));
  const source = fs.readFileSync(resolveRuntimePath('KnowledgeBaseUnifiedIndex.js'), 'utf8');
  const runtime = {KnowledgeBaseExcerptWorkflow:workflow};
  vm.createContext(runtime);
  vm.runInContext(source.replace('function cardText(note, deps) {','globalThis.collect = collect; function cardText(note, deps) {'), runtime);
  const ids = [];
  const entries = await runtime.collect([f.root], 'main', {
    progress: row => assert.equal(row.totalCount, 1), yield: async () => {},
    minimalDiagnostics: true, shouldIndexMain: () => true, mergedNotes: () => [],
    template:{getNoteType(note) { ids.push(note.noteId); return '命题'; }, isClassificationNote: () => false},
  });
  assert.deepEqual(ids, ['ROOT', 'ROOT']);
  assert.deepEqual(Array.from(entries, entry => entry.note.noteId), ['ROOT']);
});

test('refresh accepts once, replays the receipt, and missing target never calls the local indexer', async () => {
  const f = fixture();
  let release;
  f.refreshWait = new Promise(resolve => { release = resolve; });
  assert.equal(f.beginRefresh(), true);
  assert.equal(f.metadata.bridgeRpcStatus, 'running');
  assert.equal(f.beginRefresh(), false);
  release();
  await f.flush();
  assert.equal(f.metadata.bridgeRpcPending, undefined);
  const receipt = f.metadata.bridgeRpcResult;
  assert.equal(JSON.parse(receipt).state, 'completed');
  assert.equal(f.beginRefresh(), true);
  assert.equal(f.metadata.bridgeRpcResult, receipt);
  assert.equal(f.refreshCalls, 1);
  assert.equal(f.beginRefresh('MISSING','missing'), true);
  await f.flush();
  assert.equal(JSON.parse(f.metadata.bridgeRpcResult).errorCode, 'BRIDGE_EXCERPT_TARGET_UNAVAILABLE');
  assert.equal(f.refreshCalls, 1);
});

test('production background refresh performs only a verified index upsert and never opens, patches, or removes UI data', async () => {
  const source = fs.readFileSync(resolveRuntimePath('main.js'), 'utf8');
  const start = source.indexOf('  MNKnowledgeBaseClass.prototype._refreshSearchCardIndex =');
  const end = source.indexOf('  MNKnowledgeBaseClass.prototype.isWebViewPushResultSuccess', start);
  const f = fixture();
  const noUI = () => assert.fail('Unexpected UI or card mutation');
  const rawEntry = {id:'HOST', searchText:'entry'};
  const writes = [];
  const scope = {
    MNKnowledgeBaseClass: class {},
    Database: { sharedInstance: () => ({getNoteById: f.deps.getNote}) },
    MNNote: {new: note => Object.create(note)},
    MNUtil: {currentWindow:f.owner.window, currentNotebookId:'BOOK', dbFolder:'/fixture', showHUD:noUI},
    KnowledgeBaseConfig: {getSearchIndexMode: () => 'light'},
    KnowledgeBaseTemplate: {getNoteType: () => '命题'},
    KnowledgeBaseExcerptWorkflow: workflow,
    KnowledgeBaseUnifiedIndex: {readOnlyNote: note => note},
    KnowledgeBaseUtils: {webViewController:{webViewLoaded:true, currentHTMLType:'search', webView:{}}},
    KnowledgeBaseIndexer: {
      upsertIncrementalIndexEntry(note, mode, options) {
        assert.equal(note.note, f.host);
        assert.equal(mode, 'light');
        assert.equal(options.showErrorHUD, false);
        assert.equal(options.preserveOtherIds, true);
        writes.push(note.noteId);
        return {success:true, entry:rawEntry};
      },
      loadIncrementalIndex: () => ({cards: f.failIndex ? [] : [rawEntry]}),
    },
  };
  vm.runInNewContext(source.slice(start, end), scope);
  const owner = Object.assign(new scope.MNKnowledgeBaseClass(), {
    window:f.owner.window, resolveSearchIndexSource: () => 'main', getSearchIndexSourceSpec: () => ({source:'main'}),
    normalizeSearchUsageScore: () => 0, recordPersistedSearchIndexPatch: () => {},
    convertExcerptToNoExcerptIfNeeded:noUI, pushSearchIndexPatchToWebView:noUI, removeSearchCardIndex:noUI,
  });
  const options = {backgroundExcerptWorkflow:true, expectedNotebookId:'BOOK', expectedDbFolder:'/fixture',
    showErrorHUD:false, showSuccessHUD:false, assertControl: () => {}};
  assert.equal((await owner._refreshSearchCardIndex('HOST', options)).success, true);
  assert.equal((await owner._refreshSearchCardIndex('MISSING', options)).error, 'BRIDGE_EXCERPT_TARGET_UNAVAILABLE');
  assert.equal(writes.length, 1);
  f.failIndex = true;
  assert.equal((await owner._refreshSearchCardIndex('HOST', options)).error, 'BRIDGE_EXCERPT_INDEX_UNVERIFIED');
});

test('Toolbar preflights and confirms in the source window before using the existing merge journal', async () => {
  const f = fixture();
  assert(f.mark().ok);
  f.payload = {requestId:'toolbar-1'};
  const result = await f.local();
  assert.equal(result.workflow.excerptWorkflowState, 'completed');
  assert.equal(f.confirms, 1);
  assert.equal(f.stats.merges, 1);
  assert.equal(f.refreshCalls, 1);
  assert.deepEqual(f.host.childNotes.map(note => note.noteId), ['PROOF-A', 'PROOF-B']);
  assert.equal((await f.local()).mergeStatus, 'merged');
  assert.equal(f.stats.merges, 1);
  assert.equal(f.confirms, 1);
});

test('Toolbar denies an inactive window or set, no write permit, summary and non-bare sources, and cancelled confirmation', async () => {
  for (const [change, error] of [
    [f => { f.payload = {windowId:{}}; }, 'BRIDGE_CONTEXT_CHANGED'],
    [f => { f.payload = {studySetId:'WRONG'}; }, 'BRIDGE_CONTEXT_CHANGED'],
    [f => f.files.delete(f.permit), 'BRIDGE_MERGE_WRITE_DISABLED'],
    [f => { f.host.summary = true; }, 'BRIDGE_EXCERPT_TARGET_UNAVAILABLE'],
    [f => f.note('CHILD', f.source), 'BRIDGE_MERGE_SOURCE_HAS_CHILDREN'],
    [f => f.source.comments.push({type:'TextNote',text:'keep me'}), 'BRIDGE_MERGE_SOURCE_UNAVAILABLE'],
  ]) {
    const f = fixture();
    change(f);
    await assert.rejects(f.local(), {message:error});
    assert.equal(f.confirms, 0);
    assert.equal(f.stats.merges, 0);
  }
  const f = fixture(); f.confirm = false;
  assert.equal((await f.local()).state, 'skipped');
  assert.equal(f.stats.merges, 0);
  assert.equal(f.refreshCalls, 0);
  const stale = fixture();
  stale.deps.confirmExcerptMerge = async () => { stale.owner.window = {}; return true; };
  await assert.rejects(stale.local(), {message:'BRIDGE_CONTEXT_CHANGED'});
  assert.equal(stale.stats.merges, 0);
});

test('existing Toolbar owner notification carries the new action while reserved URL actions stay blocked', async () => {
  const f = fixture();
  const utils = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');
  const start = utils.indexOf('class HtmlMarkdownUtils {');
  const end = utils.indexOf('  static runToolbarProofWrite', start);
  const scope = {
    KnowledgeBaseExcerptWorkflow: workflow,
    KnowledgeBaseBridgeCardCommands: {attachToolbarExcerpt: (owner, option) => bridge.attachToolbarExcerpt(owner, option, f.deps)},
    MNUtil: {currentWindow:f.owner.window, currentNotebookId:'BOOK', dbFolder:'/fixture'},
  };
  vm.createContext(scope);
  vm.runInContext(utils.slice(start, end) + '} globalThis.HtmlMarkdownUtils = HtmlMarkdownUtils;', scope);
  const api = scope.HtmlMarkdownUtils;
  assert.equal(api.getToolbarKnowledgeCapabilities().attachSingleExcerptToTarget, true);
  assert.equal(api.getToolbarKnowledgeCapabilities().version, 1);
  assert.equal(api.toolbarKnowledgeRequest, undefined);
  scope.MNUtil.postNotification = (name, payload) => {
    assert.equal(name, 'AddonBroadcast');
    assert.equal(payload.message, 'mnknowledgebase?action=runToolbarKnowledgeOperation');
    api.runToolbarKnowledgeOperation(f.owner.window, f.owner);
  };
  const origin = {sourceWindow:f.owner.window, notebookId:'BOOK', db:'/fixture'};
  const payload = {targetNoteId:'HOST', sourceNoteId:'EXCERPT', studySetId:'BOOK', windowId:f.owner.window};
  assert.equal((await api.requestToolbarKnowledgeOperation('attachSingleExcerptToTarget', origin, f.host, payload)).state, 'completed');
  assert.throws(() => api.requestToolbarKnowledgeOperation('attachSingleExcerptToTarget', origin, f.host, {...payload,windowId:{}}),
    {message:'BRIDGE_CONTEXT_CHANGED'});
  for (const [action, suffix] of [
    ['markExcerptPending','&targetNoteId=HOST&pending=true'],
    ['refreshSearchCardIndex','&targetNoteId=HOST'],
    ['mergeSingleExcerpt','&noteId=HOST&sourceNoteId=EXCERPT&mode=preview'],
    ['ensureTemplateFields','&noteId=HOST&noteType=命题&%72esultMode=terminal'],
  ]) {
    const raw = 'marginnote4app://addon/mnknowledgebase%2fignored?action=other&%61ction='+action+suffix+'#ignored';
    assert.equal(actionMessage.terminalAction(raw), action);
    assert.equal(bridge.runPendingBroadcast(f.owner, raw, f.deps), false);
  }
});
