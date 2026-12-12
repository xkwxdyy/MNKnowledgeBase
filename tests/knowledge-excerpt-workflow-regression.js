'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {test} = require('node:test');
const {resolveRuntimePath} = require('./support/runtime-paths');
const {fixture: mergeFixture, documentImage} = require('./bridge-merge-single-excerpt-regression');
const bridge = require(resolveRuntimePath('KnowledgeBaseBridgeCardCommands.js'));
const workflow = require(resolveRuntimePath('KnowledgeBaseExcerptWorkflow.js'));
const actionMessage = require(resolveRuntimePath('KnowledgeBaseBridgeActionMessage.js'));
const core = require(resolveRuntimePath('KnowledgeBasePlanCore.js'));
const script = name => fs.readFileSync(resolveRuntimePath(name), 'utf8');
const registryJournal = '/fixture/data/mnkb-organization/excerpt-workflow.json';

function productionStorage() {
  const context = vm.createContext({KnowledgeBasePlanCore:core});
  const files = new Map();
  context.MNUtil = {
    dbFolder:'/fixture', tempFolder:'/temp',
    isfileExists: file => files.has(file),
    readText: file => files.get(file),
    readJSON: file => files.has(file) ? JSON.parse(files.get(file)) : null,
    writeJSON(file, data) { files.set(file, JSON.stringify(data)); return true; },
    writeText(file, data) { files.set(file, data); return true; },
    moveFileToTempFolder: file => files.delete(file),
  };
  vm.runInContext(script('KnowledgeBasePlanRuntime.js'), context);
  return {files, native:context.MNUtil, plan:context.KnowledgeBasePlanRuntime};
}


function fixture() {
  const f = mergeFixture();
  const storage = productionStorage();
  const root = f.note('ROOT');
  const other = f.note('OTHER');
  const owner = {window: {}};
  Object.assign(f, {root, other, owner, storage, registryCreates:0, refreshCalls:0, dirtyCalls:0, confirms:0});
  let ids = 0;
  f.deps.excerptIO = {
    rootId: () => f.noRoot ? '' : root.noteId,
    isProposition: raw => [f.host, other].includes(raw),
    uniqueId: () => 'event-' + ++ids,
    read: storage.plan.readJSON,
    write: storage.plan.writeJSON,
    dirty(book) { assert.equal(book, 'BOOK'); f.dirtyCalls++; },
    create(title, book) {
      assert.equal(book, 'BOOK');
      const branch = f.note(f.registryCreates++ === 0 ? 'REGISTRY' : 'REGISTRY-' + f.registryCreates);
      branch.noteTitle = title;
      return branch;
    },
    attach(parent, child) { parent.childNotes.push(child); child.parentNote = parent; },
    append(branch, text) { branch.comments.push({type:'TextNote', text}); },
  };
  f.deps.confirmExcerptMerge = async () => { f.confirms++; return f.confirm !== false; };
  const index = new Map();
  f.deps.readExcerptIndexEvidence = id => index.get(id);
  f.deps.refreshExcerptIndex = async (id, scope, check, revalidate) => {
    check();
    assert.equal(scope.studySetId, 'BOOK');
    f.refreshCalls++;
    await f.refreshWait;
    revalidate();
    if (f.failIndex) return {success:false, id};
    const indexEvidence = {generation:null, digest:f.deps.digest(id)};
    index.set(id, indexEvidence);
    return {success:true, id, indexEvidence};
  };
  f.query = id => bridge.readExcerptWorkflow(owner, id ?? f.host.noteId, f.deps);
  f.list = () => bridge.readExcerptWorkflow(owner, undefined, f.deps);
  f.mark = (pending = true, suffix = '', id = 'HOST') =>
    f.run('mnknowledgebase?action=markExcerptPending&targetNoteId='+id+'&pending='+pending+suffix);
  f.initialize = (suffix = '', id = 'HOST') => f.mark(true, '&initializeRegistry=true'+suffix, id);
  f.handoff = (mode, suffix = '', requestId) =>
    f.run('mnknowledgebase?action=handoffExcerptRegistry&targetNoteId=ROOT&mode='+mode+suffix, requestId);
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
  assert.equal(f.mark().receipt.registryStatus, 'registry_unavailable');
  assert.equal(f.registryCreates, 0);
  const original = f.initialize('&note=%E5%BE%85%E8%A1%A5');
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

test('a previously saved empty local bootstrap can continue with the production-sorted binding', () => {
  const f = fixture();
  assert(f.initialize().ok);
  const branch = f.root.childNotes[0];
  branch.comments.splice(1);
  const binding = JSON.parse(branch.comments[0].text.split('V1:')[1]);
  f.storage.plan.writeJSON(registryJournal, {version:1, binding, confirmed:true, seen:{}, indexed:{}});
  const stored = f.storage.plan.readJSON(registryJournal);
  assert.notEqual(JSON.stringify(stored.binding), JSON.stringify(binding));
  assert.equal(f.mark().receipt.excerptWorkflowState, 'pending_excerpt');
  assert.equal(branch.comments.length, 2);
  assert.equal(f.storage.plan.readJSON(registryJournal).initializedEpoch, binding.epoch);
});

test('an attached registry note arriving before its binding blocks a second bootstrap', () => {
  const f = fixture();
  assert(f.initialize().ok);
  const branch = f.root.childNotes[0], original = branch.comments.splice(0);
  f.storage.files.delete(registryJournal);
  assert.equal(f.query().registryStatus, 'registry_unavailable');
  const result = f.mark();
  assert.equal(result.receipt.registryStatus, 'registry_unavailable');
  assert.equal(result.receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE');
  assert.equal(f.registryCreates, 1);
  assert.deepEqual(f.root.childNotes, [branch]);
  assert.equal(branch.comments.length, 0);
  branch.comments.push(...original);
  assert.equal(f.query().lastKnownIntent, 'pending_excerpt');
});

test('ordinary mark cannot bootstrap beside a registry renamed as a proposition whose comments are delayed', () => {
  const f = fixture();
  assert(f.initialize().ok);
  const branch = f.root.childNotes[0], original = branch.comments.splice(0);
  branch.noteTitle = '【命题】目录记录';
  f.storage.files.delete(registryJournal);
  assert.equal(f.query().registryStatus, 'registry_unavailable');
  assert.equal(f.mark().receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE');
  assert.equal(f.mark().receipt.registryStatus, 'registry_unavailable');
  assert.equal(f.registryCreates, 1);
  assert.deepEqual(f.root.childNotes, [branch]);
  branch.comments.push(...original);
  assert.equal(f.query().lastKnownIntent, 'pending_excerpt');
});

test('a blank ordinary leaf can coexist with explicit first initialization', () => {
  const f = fixture();
  const ordinary = f.note('ORDINARY', f.root);
  ordinary.noteTitle = '';
  assert.equal(f.mark(true, '&initializeRegistry=0').receipt.registryStatus, 'registry_unavailable');
  assert.equal(f.registryCreates, 0);
  assert.equal(f.mark(true, '&initializeRegistry=1').receipt.excerptWorkflowState, 'pending_excerpt');
  assert.equal(f.registryCreates, 1);
  assert.deepEqual(f.root.childNotes.map(note => note.noteId), ['ORDINARY', 'REGISTRY']);
});

test('first native save failure can resume the persisted bootstrap after restart with a new request', () => {
  const f = fixture();
  const save = f.deps.saveDatabase;
  f.deps.saveDatabase = () => false;
  const first = f.initialize();
  assert.equal(first.receipt.errorCode, 'BRIDGE_EXCERPT_SAVE_UNVERIFIED');
  const branch = f.root.childNotes[0];
  assert.equal(branch.comments.length, 1);
  const persisted = f.storage.plan.readJSON(registryJournal);
  assert.equal(persisted.pendingInitialization.binding.branchNoteId, branch.noteId);
  assert.equal(persisted.pendingInitialization.phase, 'save_failed');
  assert.equal(f.query().registryStatus, 'registry_unavailable');

  // Use a freshly loaded runtime with the same native note identity and persisted journal.
  const context = vm.createContext({KnowledgeBasePlanCore:core});
  for (const name of ['KnowledgeBaseMergeTransaction.js','KnowledgeBaseReadOnlyStore.js','KnowledgeBaseExcerptTarget.js',
    'KnowledgeBaseExcerptWorkflow.js']) vm.runInContext(script(name), context);
  f.deps.saveDatabase = save;
  const restarted = context.KnowledgeBaseExcerptWorkflow;
  const scope = {database:'/fixture', studySetId:'BOOK'};
  const result = restarted.run({action:'markExcerptPending', noteId:'HOST', pending:true}, {
    deps:f.deps, context:scope, rpcId:'after-restart', anchorId:'CONTROL', assertControl(){},
    getTarget(id, book, deps) {
      const note = deps.getNote(id);
      return note && (book === null || note.notebookId === book) ? note : null;
    },
  });
  assert.equal(result.excerptWorkflowState, 'pending_excerpt');
  assert.equal(f.registryCreates, 1);
  assert.deepEqual(f.root.childNotes, [branch]);
  assert.equal(branch.comments.length, 2);
  assert.equal(JSON.parse(branch.comments[1].text.split('V1:')[1]).operationId, 'after-restart');
  assert.equal(f.storage.plan.readJSON(registryJournal).pendingInitialization, null);
});

test('a vanished unsaved branch can be replaced only after native absence is confirmed', () => {
  const f = fixture();
  const save = f.deps.saveDatabase, getNote = f.deps.getNote;
  f.deps.saveDatabase = () => false;
  const first = f.initialize();
  assert.equal(first.receipt.errorCode, 'BRIDGE_EXCERPT_SAVE_UNVERIFIED');
  const old = f.root.childNotes[0];
  const pending = f.storage.plan.readJSON(registryJournal).pendingInitialization;
  assert.equal(pending.binding.branchNoteId, old.noteId);
  assert.equal(pending.phase, 'save_failed');

  f.deps.saveDatabase = save;
  f.deps.getNote = id => id === old.noteId ? null : getNote(id);
  assert.equal(f.initialize().receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'a missing lookup alone does not prove absence');
  assert.equal(f.registryCreates, 1);
  assert.deepEqual(f.storage.plan.readJSON(registryJournal).pendingInitialization, pending);

  // Simulate restart without any native trace of the failed save.
  f.root.childNotes.length = 0;
  old.parentNote = null;
  assert.equal(f.initialize().receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'an inventory entry still blocks replacement without its parent edge');
  assert.equal(f.registryCreates, 1);
  assert.deepEqual(f.storage.plan.readJSON(registryJournal).pendingInitialization, pending);
  f.objects.delete(old.noteId);
  const childrenDescriptor = Object.getOwnPropertyDescriptor(f.root, 'childNotes');
  Object.defineProperty(f.root, 'childNotes', {configurable:true, get:() => undefined});
  assert.equal(f.initialize().receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'an unreadable root keeps the old intent');
  assert.equal(f.registryCreates, 1);
  assert.deepEqual(f.storage.plan.readJSON(registryJournal).pendingInitialization, pending);
  Object.defineProperty(f.root, 'childNotes', childrenDescriptor);

  assert.equal(f.mark().receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE');
  assert.deepEqual(f.storage.plan.readJSON(registryJournal).pendingInitialization, pending);
  const retried = f.initialize();
  assert.notEqual(retried.requested, first.requested);
  assert.equal(retried.receipt.excerptWorkflowState, 'pending_excerpt');
  assert.deepEqual(f.root.childNotes.map(note => note.noteId), ['REGISTRY-2']);
  assert.equal(f.root.childNotes[0].comments.length, 2);
  assert.equal(f.storage.plan.readJSON(registryJournal).pendingInitialization, null);
});

for (const interruptedPhase of ['creating', 'save_succeeded_unfinalized']) {
  test('a successful native save cannot be replaced during ' + interruptedPhase, () => {
    const f = fixture();
    const write = f.storage.native.writeJSON, save = f.deps.saveDatabase;
    let successfulSaves = 0;
    f.deps.saveDatabase = () => { successfulSaves++; return true; };
    f.storage.native.writeJSON = (path, data) => {
      const interrupted = interruptedPhase === 'creating'
        ? data.pendingInitialization?.phase === 'save_succeeded_unfinalized'
        : data.pendingInitialization === null;
      return interrupted ? false : write(path, data);
    };
    assert.equal(f.initialize().receipt.error, 'organization-file-write-failed');
    assert.equal(successfulSaves, 1);
    const branch = f.root.childNotes.pop(), id = branch.noteId;
    f.objects.delete(id);
    f.storage.native.writeJSON = write;
    const intent = f.storage.plan.readJSON(registryJournal).pendingInitialization;
    assert.equal(intent.phase, interruptedPhase);
    assert.equal(intent.binding.branchNoteId, id);
    assert.equal(f.initialize().receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE');
    assert.deepEqual(f.storage.plan.readJSON(registryJournal).pendingInitialization, intent);
    assert.equal(f.registryCreates, 1);

    f.root.childNotes.push(branch);
    f.objects.set(id, branch);
    if (interruptedPhase === 'creating') {
      f.deps.saveDatabase = () => false;
      assert.equal(f.mark().receipt.errorCode, 'BRIDGE_EXCERPT_SAVE_UNVERIFIED');
      assert.deepEqual(f.storage.plan.readJSON(registryJournal).pendingInitialization, intent);
    }
    f.deps.saveDatabase = save;
    assert.equal(f.mark().receipt.excerptWorkflowState, 'pending_excerpt');
    assert.equal(f.storage.plan.readJSON(registryJournal).pendingInitialization, null);
    assert.deepEqual(f.root.childNotes, [branch]);
    assert.equal(f.registryCreates, 1);
    assert.equal(branch.comments.length, 2);
  });
}

test('a failed local bootstrap intent write can recover the attached empty branch of this replica', () => {
  const f = fixture();
  const write = f.storage.native.writeJSON;
  f.storage.native.writeJSON = (path, data) => data.pendingInitialization ? false : write(path, data);
  const first = f.initialize();
  assert.equal(first.receipt.state, 'error');
  assert.equal(first.receipt.error, 'organization-file-write-failed');
  const branch = f.root.childNotes[0];
  const creator = JSON.parse(branch.comments[0].text.split('V1:')[1]).initializerReplicaId;
  const local = f.storage.plan.readJSON(registryJournal);
  assert.equal(local.replicaId, creator);
  assert.equal(local.pendingInitialization, undefined);
  assert.equal(branch.comments.length, 1);

  f.storage.native.writeJSON = write;
  const creatorJournal = f.storage.files.get(registryJournal);
  f.storage.files.delete(registryJournal);
  assert.ok(f.handoff('identify').ok);
  assert.equal(f.mark().receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'another replica cannot take over the empty bootstrap');
  f.storage.files.set(registryJournal, creatorJournal);
  assert.equal(f.query().registryStatus, 'registry_unavailable');
  const retried = f.mark();
  assert.notEqual(retried.requested, first.requested);
  assert.equal(retried.receipt.excerptWorkflowState, 'pending_excerpt');
  assert.equal(f.registryCreates, 1);
  assert.deepEqual(f.root.childNotes, [branch]);
  assert.equal(branch.comments.length, 2);
});

test('a second device with only the binding cannot declare absence or write a competing first event', () => {
  const f = fixture();
  assert(f.initialize().ok);
  const branch = f.root.childNotes[0], event = branch.comments.pop();
  f.storage.files.delete(registryJournal);
  assert.equal(f.query().registryStatus, 'registry_unavailable');
  assert.equal(f.mark().receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE');
  assert.equal(f.mark(true, '', 'OTHER').receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE');
  assert.equal(f.query('OTHER').registryStatus, 'registry_unavailable');
  assert.equal(branch.comments.length, 1);
  branch.comments.push(event);
  assert.equal(f.query().lastKnownIntent, 'pending_excerpt');
  assert.equal(f.query().excerptWorkflowState, 'awaiting_verification');
  assert.equal(f.mark(false).receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE');
  assert.equal(f.query('OTHER').registryStatus, 'registry_unavailable');
  branch.comments.pop();
  assert.equal(f.query().lastKnownIntent, 'pending_excerpt');
  assert.equal(f.list().cards[0].targetNoteId, 'HOST');
});

test('temporarily missing, truncated, and divergent registry reads preserve known pending intent', () => {
  const f = fixture();
  assert(f.initialize().ok);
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
  assert(f.initialize().ok);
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
  assert(f.initialize().ok);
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
  assert.equal(f.initialize().ok, true);
  assert.equal(f.query().excerptWorkflowState, 'pending_excerpt');
  f.host.comments[0].q_htext = 'cached physical text';
  f.objects.delete('EXCERPT');
  assert.equal(f.query().excerptWorkflowState, 'awaiting_verification');
  const g = fixture();
  g.source.groupNoteId = 'HOST';
  g.source.parentNote = null;
  g.host.comments.unshift({type:'LinkNote', noteid:'EXCERPT'});
  assert(g.initialize().ok);
  assert.equal(g.query().excerptWorkflowState, 'pending_excerpt');
});

test('protocol branch is pruned from unified search discovery and scan counts', async () => {
  const f = fixture();
  assert(f.initialize().ok);
  const branch = f.root.childNotes[0];
  const stray = f.note('STRAY', branch);
  const sameTitle = f.note('ORDINARY', f.root);
  sameTitle.noteTitle = branch.noteTitle;
  branch.noteTitle = '改名后的协议分支';
  const runtime = vm.createContext({});
  vm.runInContext(script('KnowledgeBaseExcerptWorkflow.js'), runtime);
  const cold = runtime.KnowledgeBaseExcerptWorkflow;
  assert(cold.excludes(branch));
  assert(cold.excludes(stray));
  assert(!cold.excludes(sameTitle));
  assert(!cold.excludes(f.host));
  vm.runInContext(script('KnowledgeBaseUnifiedIndex.js'), runtime);
  const ids = [];
  const entries = await runtime.KnowledgeBaseUnifiedIndex.collect([f.root, branch], 'main', {
    progress: row => assert.ok(row.totalCount <= 2), yield: async () => {},
    minimalDiagnostics: true, shouldIndexMain: () => true, mergedNotes: () => [],
    template:{getNoteType(note) { ids.push(note.noteId); return '命题'; }, isClassificationNote: () => false},
  });
  assert.deepEqual(ids, ['ROOT', 'ROOT', 'ORDINARY', 'ORDINARY']);
  assert.deepEqual(Array.from(entries, entry => entry.note.noteId), ['ROOT', 'ORDINARY']);
  runtime.MNUtil = f.storage.native;
  runtime.KnowledgeBasePlanRuntime = f.storage.plan;
  branch.comments = [];
  assert(cold.exclusionPredicate()(branch), 'cold local binding still identifies a branch with a delayed native marker');
  assert(!cold.exclusionPredicate()(sameTitle));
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

function productionIndex(f, fixtureIO = {}) {
  const messages = [], reads = [];
  const native = {...f.storage.native, currentWindow:f.owner.window, currentNotebookId:'BOOK',
    showHUD: message => messages.push(message), delay: async () => {}, ...fixtureIO};
  const noUI = () => assert.fail('Unexpected UI or card mutation');
  const scope = vm.createContext({
    MNKnowledgeBaseClass: class {},
    Database: {sharedInstance: () => ({getNoteById: f.deps.getNote})},
    MNNote: {new: note => typeof note === 'string' ? f.deps.getNote(note) : Object.create(note)},
    MNUtil:native, MNLog:{error() {}}, KnowledgeBasePlanRuntime:f.storage.plan,
    KnowledgeBaseConfig: {config:{}, getConfig: () => false, getSearchIndexMode: () => 'light'},
  });
  for (const name of ['KnowledgeBasePlanCore.js', 'KnowledgeBasePlanDigest.js',
    'KnowledgeBaseReadOnlyStore.js', 'KnowledgeBaseExcerptTarget.js', 'KnowledgeBaseExcerptWorkflow.js', 'KnowledgeBaseUnifiedIndex.js']) vm.runInContext(script(name), scope);
  const utils = script('utils.js');
  vm.runInContext(utils.slice(0, utils.indexOf('\nclass KnowledgeBaseNetwork')) +
    '\nObject.assign(this, {Main:KnowledgeBaseIndexer, Secondary:IntermediateKnowledgeIndexer, T:KnowledgeBaseTemplate, U:KnowledgeBaseUtils})', scope);
  Object.assign(scope.U, {webViewController:{webViewLoaded:true,currentHTMLType:'search',webView:{}},
    emitRuntimeLog: (...value) => reads.push(value), log() {}, addErrorLog() {}, notifySlowIndexNote() {},
    beginCircularReferenceNotificationSession() {}, endCircularReferenceNotificationSession() {}});
  scope.T.getNoteType = () => '命题';
  scope.T.isClassificationNote = () => false;
  scope.T.isKnowledgeNote = () => true;
  scope.Main.buildIndexEntry = note => ({id:note.noteId, parentId:null, searchText:note.noteTitle, type:'命题',
    searchEvidence:[{field:'title',text:note.noteTitle}]});
  scope.Secondary.buildIndexEntry = scope.Main.buildIndexEntry;
  scope.Main.showProgressHUD = () => {};
  const main = script('main.js');
  for (const name of ['selectMainManifestForWebView', 'readExcerptIndexEvidence', '_refreshSearchCardIndex',
    'buildHistoryCardIndex', 'collectSupplementarySubtreeIndexNotes']) {
    const start = main.indexOf('  MNKnowledgeBaseClass.prototype.' + name + ' =');
    const end = main.indexOf('\n  }\n', start);
    assert(start >= 0 && end > start, name);
    vm.runInContext(main.slice(start, end + 4), scope);
  }
  const owner = Object.assign(new scope.MNKnowledgeBaseClass(),{
    window:f.owner.window, resolveSearchIndexSource: () => 'main', getSearchIndexSourceSpec: () => ({source:'main'}),
    normalizeSearchUsageScore: () => 0, recordPersistedSearchIndexPatch: () => {},
    convertExcerptToNoExcerptIfNeeded:noUI, pushSearchIndexPatchToWebView:noUI, removeSearchCardIndex:noUI,
    getHistoryCardRootIds: () => [f.root.noteId],
  });
  f.deps.readExcerptIndexEvidence = owner.readExcerptIndexEvidence.bind(owner);
  f.deps.refreshExcerptIndex = (id, context, check, revalidateExcerptTarget) => {
    f.refreshCalls++;
    return owner._refreshSearchCardIndex(id, {backgroundExcerptWorkflow:true, expectedNotebookId:context.studySetId,
      expectedDbFolder:context.database, showErrorHUD:false, showSuccessHUD:false, assertControl:check,revalidateExcerptTarget});
  };
  const unified = scope.KnowledgeBaseUnifiedIndex;
  const build = (roots, source = 'main') => unified.build(roots, source, 'light', {
    main:scope.Main, secondary:scope.Secondary, template:scope.T, folder:'/fixture/data', read:native.readJSON, write:native.writeJSON,
    minimalDiagnostics:true, buildOptions:{titleOnly:true}, mergedNotes: () => [], isProject:() => false,
    shouldIndexMain: () => true, yield: native.delay,
  });
  return {owner, native, main:scope.Main, secondary:scope.Secondary, messages, reads, build};
}

test('production Bridge merge of an absent_verified target publishes a silent local index row', async () => {
  const f = fixture(), index = productionIndex(f);
  assert(f.initialize('', 'OTHER').ok);
  assert.equal(f.query().registryStatus, 'absent_verified');
  assert.equal(f.execute(f.preview()).receipt.mergeStatus, 'merged');
  await f.flush();
  assert.equal(f.refreshCalls, 1);
  assert.equal(index.main.loadIncrementalIndex().cards[0].id, 'HOST');
  assert(f.deps.readExcerptIndexEvidence('HOST'));
  assert.equal(f.query().registryStatus, 'absent_verified');
  assert.deepEqual(index.messages, []);
  const before = index.main.loadIncrementalIndex();
  assert(f.beginRefresh('MISSING'));
  await f.flush();
  assert.equal(JSON.parse(f.metadata.bridgeRpcResult).errorCode, 'BRIDGE_EXCERPT_TARGET_UNAVAILABLE');
  assert.deepEqual(index.main.loadIncrementalIndex(), before);
  assert.deepEqual(index.messages, []);
});

test('Bridge refresh verifies persisted JSON when native JSON reads would return NSDictionary and NSNull', async () => {
  const f = fixture();
  class NSDictionary {
    constructor(fields) { Object.assign(this, fields); }
    objectForKey(key) { return this[key]; }
  }
  class NSNull {
    toString() { return '[object NSNull]'; }
  }
  function nativeJSON(value) {
    if (value === null) return new NSNull();
    if (Array.isArray(value)) return value.map(nativeJSON);
    if (typeof value !== 'object') return value;
    return new NSDictionary(Object.fromEntries(Object.entries(value).map(([key, child]) => [key, nativeJSON(child)])));
  }
  let nativeReads = 0;
  f.deps.readReceipt = f.storage.plan.readJSON;
  f.deps.writeReceipt = f.storage.plan.writeJSON;
  const {main, messages} = productionIndex(f, {
    readJSON(path) {
      nativeReads++;
      return nativeJSON(f.storage.native.readJSON(path));
    },
  });
  const seed = {id:'EXISTING',type:'命题',parentId:null,searchText:'retained'};
  assert.throws(() => core.canonical(nativeJSON(seed)), /plain-json-object-required/);
  assert(main.saveIncrementalIndex({metadata:{},cards:[seed]}));
  assert(f.beginRefresh());
  await f.flush();
  const receipt = JSON.parse(f.metadata.bridgeRpcResult);
  assert.equal(receipt.state, 'completed');
  assert.equal(receipt.resultNoteId, 'HOST');
  assert.equal(f.storage.plan.readJSON('refresh').state,'completed');
  assert.equal(main.loadIncrementalIndex().cards[1].parentId, null);
  assert.equal(main.loadIncrementalIndex().cards[0].id, 'EXISTING');
  assert.equal(nativeReads, 0);
  assert.deepEqual(messages, []);
});

test('pending state completes after merging a reference whose PDF content is stored on its document origin', async () => {
  const f = fixture(), index = productionIndex(f);
  const origin = documentImage(f);
  delete f.source.excerptPic;
  assert(f.initialize().ok);
  const preview = f.preview('HOST', origin.noteId);
  assert(preview.ok,JSON.stringify(preview.receipt));
  assert(f.execute(preview).ok);
  await f.flush();
  assert.equal(f.query().excerptWorkflowState,'completed');
  assert(f.beginRefresh('HOST','origin-only-image-index'));
  await f.flush();
  assert.equal(JSON.parse(f.metadata.bridgeRpcResult).excerptWorkflowState,'completed');
  assert.equal(f.query().excerptWorkflowState,'completed');
  assert.equal(index.main.loadIncrementalIndex().cards[0].id,'HOST');
});

test('merged reference with unresolved native mapping keeps the pending workflow verifiable', async () => {
  const f = fixture(), index = productionIndex(f);
  const origin = documentImage(f);
  delete f.book.options.bookGroupNotes;
  f.book.documents = [{docMd5:origin.docMd5}];
  origin.realGroupNoteIdForTopicId = () => origin.noteId;
  f.source.realGroupNoteIdForTopicId = () => origin.noteId;
  assert(f.initialize().ok);
  const preview = f.preview('HOST', origin.noteId);
  assert(preview.ok,JSON.stringify(preview.receipt));
  assert(f.execute(preview).ok);
  await f.flush();
  assert.equal(f.query().excerptWorkflowState,'completed');
  assert.equal(index.main.loadIncrementalIndex().cards[0].id,'HOST');

  origin.realGroupNoteIdForTopicId = () => 'OTHER-REFERENCE';
  assert.equal(f.query().excerptWorkflowState,'awaiting_verification');
});

for (const [diagnostic, invalidate] of [
  ['doc_not_mounted',f=>f.book.documents=[]],
  ['doc_reference_ambiguous',(f,origin)=>f.note('SECOND-REFERENCE').originNoteId=origin.noteId],
  ['doc_notebook_ambiguous',(f,origin)=>{
    f.book.options.bookGroupNotes[origin.docMd5] = {};
    f.notebooks.set('OTHER-DOCUMENT', {topicId:'OTHER-DOCUMENT',flags:1,mainDocMd5:origin.docMd5,notes:[]});
  }],
]) test(diagnostic+' invalidates the workflow certificate through the production index refresh', async () => {
  const f = fixture(), index = productionIndex(f);
  const origin = documentImage(f);
  assert(f.initialize().ok);
  assert(f.execute(f.preview('HOST',origin.noteId)).ok);
  await f.flush();
  assert.equal(f.query().excerptWorkflowState,'completed');

  invalidate(f,origin);
  assert.equal(f.preview('HOST',origin.noteId).receipt.sourceDiagnostic,diagnostic);
  assert.equal(f.query().excerptWorkflowState,'awaiting_verification');
  assert(f.beginRefresh('HOST','invalid-document-binding'));
  await f.flush();
  const receipt = JSON.parse(f.metadata.bridgeRpcResult);
  assert.equal(receipt.state,'completed');
  assert.equal(receipt.excerptWorkflowState,'awaiting_verification');
  assert.equal(f.query().excerptWorkflowState,'awaiting_verification');
  assert.equal(index.main.loadIncrementalIndex().cards[0].id,'HOST');
});

for (const [label, corrupt] of [
  ['zero-width selection',picture=>picture.selLst[0].rect='{{0,0},{0,4}}'],
  ['unavailable media',picture=>picture.paint='missing-reference-media'],
  ['different valid selection',picture=>picture.selLst[0].rect='{{0,0},{2,4}}'],
]) test('reference with '+label+' cannot complete with a healthy document origin', async () => {
  const f = fixture(), index = productionIndex(f);
  const origin = documentImage(f);
  f.source.excerptPic = structuredClone(origin.excerptPic);
  const originalPicture = structuredClone(origin.excerptPic);
  assert(f.initialize().ok);
  assert(f.execute(f.preview('HOST',origin.noteId)).ok);
  await f.flush();
  assert.equal(f.query().excerptWorkflowState,'completed');

  corrupt(f.source.excerptPic);
  assert.deepEqual(origin.excerptPic, originalPicture);
  assert.equal(f.preview('HOST',origin.noteId).receipt.errorCode,'BRIDGE_MERGE_SOURCE_NOT_PHYSICAL');
  assert.equal(f.query().excerptWorkflowState,'awaiting_verification');
  assert(f.beginRefresh('HOST','invalid-reference-image-index'));
  await f.flush();
  const receipt = JSON.parse(f.metadata.bridgeRpcResult);
  assert.equal(receipt.state,'completed', 'the local index write can succeed');
  assert.equal(receipt.excerptWorkflowState,'awaiting_verification');
  assert.equal(f.query().excerptWorkflowState,'awaiting_verification');
  assert.equal(index.main.loadIncrementalIndex().cards[0].id,'HOST');
});

for (const [label, corrupt] of [
  ['zero-width selection',(_f,origin)=>origin.excerptPic.selLst[0].rect='{{0,0},{0,4}}'],
  ['unavailable image media',f=>f.deps.getMedia=()=>null],
  ['empty image media',f=>f.deps.getMedia=()=>({length:()=>0})],
]) test(label+' invalidates attached excerpt evidence even when the production index refresh succeeds', async () => {
  const f = fixture(), index = productionIndex(f);
  const origin = documentImage(f);
  delete f.source.excerptPic;
  assert(f.initialize().ok);
  assert(f.execute(f.preview('HOST',origin.noteId)).ok);
  await f.flush();
  assert.equal(f.query().excerptWorkflowState,'completed');

  corrupt(f, origin);
  assert.equal(f.preview('HOST',origin.noteId).receipt.errorCode,'BRIDGE_MERGE_SOURCE_NOT_PHYSICAL');
  assert.equal(f.query().excerptWorkflowState,'awaiting_verification');
  assert(f.beginRefresh('HOST','invalid-native-image-index'));
  await f.flush();
  const receipt = JSON.parse(f.metadata.bridgeRpcResult);
  assert.equal(receipt.state,'completed', 'the local index write can succeed');
  assert.equal(receipt.excerptWorkflowState,'awaiting_verification');
  assert.equal(f.query().excerptWorkflowState,'awaiting_verification');
  assert.equal(index.main.loadIncrementalIndex().cards[0].id,'HOST');
});

test('a second complete replica accepts a verified handoff, refreshes the real index, and can write', async () => {
  const f = fixture(), index = productionIndex(f);
  assert(f.initialize().ok);
  assert(f.execute(f.preview()).ok);
  await f.flush();
  assert.equal(f.query().excerptWorkflowState, 'completed');
  const branch = f.root.childNotes[0], pendingEvent = branch.comments[1];
  const files = f.storage.files;
  const sourceJournal = files.get(registryJournal);
  files.delete(registryJournal);
  assert.equal(index.main.removeFromIncrementalIndex('HOST').success, true);
  const identify = f.handoff('identify');
  assert.equal(identify.receipt.state, 'completed');
  const receiver = identify.receipt.replicaId;
  const recipientJournal = files.get(registryJournal);
  assert.equal(f.query().excerptWorkflowState, 'awaiting_verification');

  files.set(registryJournal, sourceJournal);
  const save = f.deps.saveDatabase;
  f.deps.saveDatabase = () => false;
  assert.equal(f.handoff('release', '&targetReplicaId='+receiver).receipt.errorCode, 'BRIDGE_EXCERPT_SAVE_UNVERIFIED');
  const releasedId = f.storage.plan.readJSON(registryJournal).pendingHandoff.id;
  assert.equal(f.mark(false).receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE');
  f.deps.saveDatabase = save;
  const release = f.handoff('release', '&targetReplicaId='+receiver);
  assert.equal(release.receipt.transferId, releasedId);
  assert.equal(branch.comments.length, 3, 'retry must reuse the original native handoff record');
  assert.equal(f.handoff('release', '&targetReplicaId='+receiver).receipt.transferId, releasedId);
  assert.equal(f.mark(false).receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE');
  const releasedJournal = files.get(registryJournal);

  files.set(registryJournal, recipientJournal);
  branch.comments.splice(1, 1);
  assert.equal(f.handoff('accept', '&transferId='+releasedId).receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE');
  assert.equal(f.mark().receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE');
  branch.comments.splice(1, 0, pendingEvent);
  assert(f.handoff('accept', '&transferId='+releasedId).ok);
  assert.equal(f.query().excerptWorkflowState, 'excerpt_attached_index_pending');
  assert(f.beginRefresh());
  await f.flush();
  assert.equal(JSON.parse(f.metadata.bridgeRpcResult).excerptWorkflowState, 'completed');
  assert.equal(f.query().excerptWorkflowState, 'completed');
  assert.equal(f.list().cards.length, 0);
  assert.equal(index.main.loadIncrementalIndex().cards[0].id, 'HOST');
  assert.equal(f.mark(false).receipt.excerptWorkflowState, 'cleared');
  assert.equal(branch.comments.length, 4);
  assert.ok(f.handoff('accept', '&transferId='+releasedId).ok);
  const acceptedJournal = files.get(registryJournal);

  // Neither a released journal nor a pre-release backup can reclaim write authority.
  for (const previous of [releasedJournal, sourceJournal]) {
    files.set(registryJournal, previous);
    assert.equal(f.mark().receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE');
  }
  files.set(registryJournal, acceptedJournal);
  assert.equal(f.query().excerptWorkflowState, 'cleared');
});

test('the releasing replica can project the recipient merge and later events while remaining read-only', async () => {
  const f = fixture(), index = productionIndex(f);
  assert(f.initialize().ok);
  const files = f.storage.files;
  const initialWriter = files.get(registryJournal);
  files.delete(registryJournal);
  const recipient = f.handoff('identify').receipt.replicaId;
  const awaitingRecipient = files.get(registryJournal);

  files.set(registryJournal, initialWriter);
  const transferId = f.handoff('release', '&targetReplicaId='+recipient).receipt.transferId;
  assert.ok(transferId);
  assert.equal(f.query().excerptWorkflowState, 'pending_excerpt');
  assert.equal(f.mark(false).receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE');
  let released = files.get(registryJournal);

  files.set(registryJournal, awaitingRecipient);
  assert.ok(f.handoff('accept', '&transferId='+transferId).ok);
  assert(f.execute(f.preview()).ok);
  await f.flush();
  assert.equal(f.query().excerptWorkflowState, 'completed');
  const mergedRecipient = files.get(registryJournal);
  assert.equal(index.main.removeFromIncrementalIndex('HOST').success, true);

  files.set(registryJournal, released);
  assert.equal(f.query().excerptWorkflowState, 'excerpt_attached_index_pending');
  assert(f.beginRefresh('HOST','releasing-replica-refresh'));
  await f.flush();
  assert.equal(JSON.parse(f.metadata.bridgeRpcResult).excerptWorkflowState, 'completed');
  assert.equal(f.query().excerptWorkflowState, 'completed');
  assert.deepEqual(f.list().cards, []);
  assert.equal(f.mark(false).receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE');
  released = files.get(registryJournal);

  files.set(registryJournal, mergedRecipient);
  assert.equal(f.mark(false).receipt.excerptWorkflowState, 'cleared');
  assert.equal(f.mark(true, '', 'OTHER').receipt.excerptWorkflowState, 'pending_excerpt');

  files.set(registryJournal, released);
  assert.equal(f.query().excerptWorkflowState, 'cleared');
  assert.equal(f.query('OTHER').excerptWorkflowState, 'pending_excerpt');
  assert.equal(f.list().registryStatus, 'verified');
  assert.deepEqual(f.list().cards.map(card => card.targetNoteId), ['OTHER']);
  assert.equal(f.mark().receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE');
  assert.equal(f.mark(false, '', 'OTHER').receipt.errorCode, 'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE');
  assert.equal(f.stats.merges, 1);
});

test('production index removal and generation replacement both invalidate a saved completed state', async () => {
  const f = fixture(), index = productionIndex(f);
  assert(f.initialize().ok);
  assert(f.execute(f.preview()).ok);
  await f.flush();
  assert.equal(f.query().excerptWorkflowState, 'completed');
  assert.equal(f.list().cards.length, 0);
  assert.equal(index.main.removeFromIncrementalIndex('HOST').success, true);
  assert.equal(f.query().excerptWorkflowState, 'excerpt_attached_index_pending');
  assert.equal(f.list().cards[0].targetNoteId, 'HOST');
  assert(f.beginRefresh());
  await f.flush();
  assert.equal(JSON.parse(f.metadata.bridgeRpcResult).excerptWorkflowState, 'completed');
  assert.notEqual(f.deps.readExcerptIndexEvidence('HOST'), null);
  const manifest = await index.build([f.root]);
  assert.equal(manifest.metadata.totalCards, 1, 'only the selected root is in the new base');
  assert.equal(index.main.loadIncrementalIndex().metadata.baseGeneration, manifest.metadata.generation);
  assert.equal(f.deps.readExcerptIndexEvidence('HOST'), null);
  assert.equal(f.query().excerptWorkflowState, 'excerpt_attached_index_pending');
  assert.equal(f.list().cards[0].targetNoteId, 'HOST');
});

test('production history traversal prunes a renamed registry before counting or reading its descendants', async () => {
  const f = fixture();
  assert(f.initialize().ok);
  const branch = f.root.childNotes[0], ordinary = f.note('ORDINARY', f.root);
  ordinary.noteTitle = branch.noteTitle;
  branch.noteTitle = '已改名';
  Object.defineProperty(branch, 'childNotes', {get: () => assert.fail('registry subtree must not be scanned')});
  const index = productionIndex(f);
  const manifest = await index.owner.buildHistoryCardIndex([f.root, branch]);
  assert.equal(manifest?.metadata.totalCards, 2);
  assert(index.reads.some(row => String(row[1]).includes('安全遍历固定队列: 2 个')));
});

test('registry-only process rebuild leaves the published manifest, parts and incremental file untouched', async () => {
  const f = fixture(), index = productionIndex(f);
  assert(f.initialize().ok);
  const branch = f.root.childNotes[0];
  const published = await index.build([f.other], 'intermediate');
  assert.equal(published.metadata.totalCards, 1);
  const pendingEntry = {...f.host, title:f.host.noteTitle};
  assert.equal(index.secondary.upsertIncrementalIndexEntry(pendingEntry, {showErrorHUD:false}).success, true);
  const original = [...f.storage.files.entries()];
  await assert.rejects(index.build([branch], 'intermediate'), /没有可用根卡片/);
  assert.deepEqual([...f.storage.files.entries()], original);
});

test('selected supplementary traversal never expands registry descendants', async () => {
  const f = fixture(), index = productionIndex(f);
  assert(f.initialize().ok);
  const branch = f.root.childNotes[0];
  const ordinary = f.note('ORDINARY', f.root);
  ordinary.noteTitle = branch.noteTitle;
  branch.noteTitle = '迁移后的登记分支';
  let recursiveReads = 0, hiddenChildReads = 0;
  Object.defineProperty(f.root, 'descendantNodes', {get() { recursiveReads++; return null; }});
  Object.defineProperty(branch, 'childNotes', {get() { hiddenChildReads++; return []; }});
  const result = await index.owner.collectSupplementarySubtreeIndexNotes(f.root);
  assert.equal(recursiveReads, 0);
  assert.equal(hiddenChildReads, 0);
  assert.equal(result.visitedCount, 2);
  assert.deepEqual(Array.from(result.notes, note => note.noteId), ['ROOT','ORDINARY']);
});

test('Toolbar preflights and confirms in the source window before using the existing merge journal', async () => {
  const f = fixture();
  assert(f.initialize().ok);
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
    ['handoffExcerptRegistry','&targetNoteId=ROOT&mode=identify'],
    ['mergeSingleExcerpt','&noteId=HOST&sourceNoteId=EXCERPT&mode=preview'],
    ['ensureTemplateFields','&noteId=HOST&noteType=命题&%72esultMode=terminal'],
  ]) {
    const raw = 'marginnote4app://addon/mnknowledgebase%2fignored?action=other&%61ction='+action+suffix+'#ignored';
    assert.equal(actionMessage.terminalAction(raw), action);
    assert.equal(bridge.runPendingBroadcast(f.owner, raw, f.deps), false);
  }
});

test('ordinary nested submap targets pass mark, query and silent index refresh', async () => {
  const f = fixture();
  const {submap} = require('./bridge-merge-single-excerpt-regression');
  submap(f,true);
  const index = productionIndex(f);
  assert.equal(f.initialize().receipt.excerptWorkflowState,'pending_excerpt');
  assert.equal(f.query().registryStatus,'found');
  assert.ok(f.beginRefresh());
  await f.flush();
  assert.equal(JSON.parse(f.metadata.bridgeRpcResult).state,'completed');
  assert.ok(index.owner.readExcerptIndexEvidence(f.host.noteId));
});

test('true entrances, unknown flags and wrapper identities fail before registry or index writes', async () => {
  for (const [configure,reason,code = 'BRIDGE_EXCERPT_TARGET_UNAVAILABLE'] of [
    [f => { f.host.isSubMapRoot = true; },'submap_root'],
    [f => { f.failOpen = true; },'submap_state_unavailable'],
    [f => { f.deps.wrapNote = () => f.other; },'wrapper_identity_mismatch','BRIDGE_EXCERPT_NATIVE_STATE_UNAVAILABLE'],
    [f => { f.deps.excerptIO.isProposition = () => false; },'not_proposition'],
    [f => { f.host.originNoteId = f.source.noteId; },'reference'],
  ]) {
    const f = fixture();
    configure(f);
    const result = f.initialize();
    assert.equal(result.receipt.errorCode,code);
    assert.equal(result.receipt.targetDiagnostic.failedCheck,reason);
    assert.equal(result.receipt.targetDiagnostic.phase,'excerpt_preflight');
    assert.equal(f.registryCreates + f.dirtyCalls + f.stats.saves + f.refreshCalls,0);
    assert.equal(f.storage.plan.readJSON(registryJournal),null);
  }
});

test('folded-in registry descendants are excluded by the native marker and the entry chain', () => {
  const f = fixture(), {place} = require('./bridge-merge-single-excerpt-regression');
  assert.ok(f.initialize().ok);
  const registry = f.root.childNotes[0], nested = f.note('FOLDED',registry);
  nested.childMindMap = registry;
  place(f,f.other,nested,nested);
  const result = f.mark(true,'','OTHER');
  assert.deepEqual(result.receipt.targetDiagnostic,{phase:'excerpt_preflight',failedCheck:'registry_branch'});
  assert.equal(registry.comments.length,2);
});

test('registry UUID case fallback uses the resolved native identity for mark and handoff', () => {
  const f = fixture(), rootId = 'B0000000-1234-4567-ABCD-987654321234';
  f.objects.delete(f.root.noteId);
  f.root.noteId = rootId;
  f.objects.set(rootId,f.root);
  f.deps.excerptIO.rootId = () => rootId.toLowerCase();
  const identify = () => f.run('mnknowledgebase?action=handoffExcerptRegistry&targetNoteId='+rootId+'&mode=identify');
  assert.equal(identify().receipt.resultNoteId,rootId);
  assert.ok(f.initialize().ok);
  assert.equal(f.storage.plan.readJSON(registryJournal).binding.rootNoteId,rootId);
  assert.equal(identify().receipt.resultNoteId,rootId);
  f.objects.set(rootId.toLowerCase(),f.other);
  assert.equal(identify().receipt.errorCode,'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE');
});

test('the production index queue and post-upsert readback report distinct evidence stages', async () => {
  for (const readback of [false,true]) {
    const f = fixture(), index = productionIndex(f);
    const refresh = f.deps.refreshExcerptIndex;
    f.deps.refreshExcerptIndex = async (...args) => {
      if (!readback) f.failOpen = true;
      const result = await refresh(...args);
      if (readback) f.failOpen = true;
      return result;
    };
    assert.ok(f.initialize().ok);
    const before = f.storage.plan.readJSON(registryJournal);
    assert.ok(f.beginRefresh());
    await f.flush();
    const receipt = JSON.parse(f.metadata.bridgeRpcResult);
    assert.equal(receipt.errorCode,'BRIDGE_EXCERPT_TARGET_UNAVAILABLE');
    assert.equal(receipt.changed,readback);
    assert.deepEqual(receipt.targetDiagnostic,{phase:readback ? 'excerpt_readback' : 'index_revalidate',
      failedCheck:'submap_state_unavailable',reason:'open_failed'});
    assert.equal(Boolean(index.owner.readExcerptIndexEvidence(f.host.noteId)),readback);
    assert.deepEqual(f.storage.plan.readJSON(registryJournal),before);
  }
});

test('lost evidence after registry save preserves the exact pending native event for recovery', () => {
  const f = fixture();
  assert.ok(f.initialize().ok);
  const save = f.deps.saveDatabase;
  f.deps.saveDatabase = () => { const result = save(); f.failOpen = true; return result; };
  const {receipt} = f.mark(true,'&reason=next');
  assert.equal(receipt.errorCode,'BRIDGE_EXCERPT_TARGET_UNAVAILABLE');
  assert.equal(receipt.changed,true);
  assert.equal(receipt.targetDiagnostic.phase,'excerpt_readback');
  assert.equal(f.storage.plan.readJSON(registryJournal).pendingWrite.reason,'next');
  assert.equal(f.root.childNotes[0].comments.length,3);
  f.deps.saveDatabase = save;
  f.failOpen = false;
  assert.ok(f.mark(true,'&reason=next').ok);
  assert.equal(f.root.childNotes[0].comments.length,3);
});

test('a queued background refresh cannot publish to a replacement window', async () => {
  const f = fixture(), index = productionIndex(f);
  const refresh = f.deps.refreshExcerptIndex;
  f.deps.refreshExcerptIndex = (...args) => {
    index.native.currentWindow = {};
    return refresh(...args);
  };
  assert.ok(f.initialize().ok);
  assert.ok(f.beginRefresh());
  await f.flush();
  const receipt = JSON.parse(f.metadata.bridgeRpcResult);
  assert.equal(receipt.errorCode,'BRIDGE_CONTEXT_CHANGED');
  assert.deepEqual(receipt.targetDiagnostic,{phase:'index_revalidate',failedCheck:'study_set_mismatch'});
  assert.equal(receipt.changed,false);
  assert.equal(index.owner.readExcerptIndexEvidence(f.host.noteId),null);
});

test('post-merge index failure logs the RPC and phase without replacing the merge receipt', async () => {
  const f = fixture(), index = productionIndex(f), logged = [];
  const refresh = f.deps.refreshExcerptIndex;
  f.deps.refreshExcerptIndex = (...args) => {
    index.native.currentWindow = {};
    return refresh(...args);
  };
  f.deps.logError = error => { if (error.detail) logged.push(error.detail); };
  const merged = f.execute(f.preview());
  await f.flush();
  assert.equal(merged.receipt.mergeStatus,'merged');
  assert.deepEqual(f.files.get(merged.requested),merged.receipt);
  assert.deepEqual(logged,[{rpcId:merged.requested,errorCode:'BRIDGE_CONTEXT_CHANGED',phase:'index_revalidate'}]);
});
