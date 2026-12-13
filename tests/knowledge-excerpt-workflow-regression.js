'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {resolveRuntimePath} = require('./support/runtime-paths');
const {fixture: mergeFixture, documentImage, place} = require('./bridge-merge-single-excerpt-regression');
const bridge = require(resolveRuntimePath('KnowledgeBaseBridgeCardCommands.js'));
const workflow = require(resolveRuntimePath('KnowledgeBaseExcerptWorkflow.js'));

function fixture() {
  const f = mergeFixture();
  const root = f.note('ROOT');
  const storage = new Map();
  const index = new Map();
  let ids = 0;
  f.root = root;
  f.owner = {window:{}};
  f.refreshCalls = 0;
  f.confirms = 0;
  f.dirtyCalls = 0;
  f.initializeRegistry = true;
  f.deps.excerptIO = {
    rootId: () => f.noRoot ? '' : root.noteId,
    isProposition: raw => raw === f.host,
    uniqueId: () => 'event-' + ++ids,
    read: file => storage.has(file) ? structuredClone(storage.get(file)) : null,
    write: (file, value) => { storage.set(file, structuredClone(value)); return true; },
    dirty(book) { assert.equal(book,'BOOK'); f.dirtyCalls++; return 1; },
    create(title, book) {
      assert.equal(book,'BOOK');
      const branch = f.note('REGISTRY-' + ++ids);
      branch.noteTitle = title;
      return branch;
    },
    attach(parent, child) { parent.childNotes.push(child); child.parentNote = parent; },
    append(branch, text) { branch.comments.push({type:'TextNote',text}); },
  };
  f.deps.confirmExcerptMerge = async () => { f.confirms++; return f.confirm !== false; };
  f.deps.readExcerptIndexEvidence = id => index.get(id);
  f.deps.refreshExcerptIndex = async id => {
    f.refreshCalls++;
    if (f.failIndex) return {success:false, error:'index failed', id};
    const evidence = {generation:null, digest:f.deps.digest(id)};
    index.set(id, evidence);
    return {success:true, id, indexEvidence:evidence};
  };
  f.env = rpcId => ({anchorId:'CONTROL',context:f.deps.context(),deps:f.deps,rpcId,
    assertControl() {}, assertContext() {}});
  f.mark = (pending = true, extra = '') => workflow.run({
    action:'markExcerptPending', noteId:'HOST', pending,
    initializeRegistry:f.initializeRegistry, ...(pending ? {reason:'no pdf'} : {}),
  }, f.env('mark-' + ++ids));
  f.query = id => bridge.readExcerptWorkflow(f.owner,id ?? f.host.noteId,f.deps);
  f.list = () => bridge.readExcerptWorkflow(f.owner,undefined,f.deps);
  f.refresh = id => workflow.run({action:'refreshSearchCardIndex',noteId:id ?? 'HOST'}, f.env('refresh-' + ++ids));
  f.attach = payload => bridge.attachToolbarExcerpt(f.owner,{
    targetNoteId:f.host.noteId, sourceNoteId:f.source.noteId, studySetId:'BOOK',
    windowId:f.owner.window, ...payload,
  }, f.deps);
  return f;
}

function submap(f) {
  const entry = f.note('SUBMAP');
  place(f,f.host,entry,entry);
  return entry;
}

test('markExcerptPending bootstraps the registry once and records a pending fact', () => {
  const f = fixture();
  const marked = f.mark();
  assert.equal(marked.changed,true);
  assert.equal(marked.excerptWorkflowState,'pending_excerpt');
  assert.equal(f.root.childNotes.length,1);
  assert.equal(f.query().excerptWorkflowState,'pending_excerpt');
  assert.deepEqual(f.list().cards.map(card => card.targetNoteId),['HOST']);
  const again = f.mark();
  assert.equal(again.changed,false);
  assert.equal(f.root.childNotes.length,1);
});

test('a fresh registry requires explicit first-time initialization', () => {
  const f = fixture();
  f.initializeRegistry = false;
  assert.throws(() => f.mark(),error => {
    assert.equal(error.message,'BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE');
    return true;
  });
  assert.equal(f.root.childNotes.length,0);
});

test('refreshSearchCardIndex verifies the incremental index evidence', async () => {
  const f = fixture();
  f.mark();
  const refreshed = await f.refresh();
  assert.equal(refreshed.changed,true);
  assert.equal(refreshed.resultNoteId,'HOST');
  assert.equal(f.refreshCalls,1);
  assert.equal(refreshed.excerptWorkflowState,'pending_excerpt');
});

test('an ordinary proposition inside a submap passes mark, query and silent refresh', async () => {
  const f = fixture();
  submap(f);
  assert.equal(f.mark().changed,true);
  assert.equal(f.query().excerptWorkflowState,'pending_excerpt');
  assert.equal((await f.refresh()).changed,true);
  assert.equal(f.refreshCalls,1);
});

test('a child-mindmap entrance card fails before any registry or index write', async () => {
  const f = fixture(), entry = submap(f);
  assert.throws(() => workflow.run({
    action:'markExcerptPending', noteId:entry.noteId, pending:true, initializeRegistry:true,
  }, f.env('mark-entry')),error => {
    assert.equal(error.message,'BRIDGE_EXCERPT_TARGET_UNAVAILABLE');
    assert.equal(error.receipt.targetDiagnostic.failedCheck,'submap_root');
    return true;
  });
  assert.equal(f.root.childNotes.length,0);
  assert.equal(f.refreshCalls,0);
});

test('the toolbar path previews, confirms, merges and completes the pending index', async () => {
  const f = fixture(), marked = f.mark();
  assert.equal(marked.excerptWorkflowState,'pending_excerpt');
  const result = await f.attach({requestId:'toolbar-1'});
  assert.equal(result.state,'completed',JSON.stringify(result));
  assert.equal(result.mergeStatus,'merged');
  assert.equal(result.changed,true);
  assert.equal(result.excerptIndex,1);
  assert.equal(result.workflow.excerptWorkflowState,'completed');
  assert.equal(f.confirms,1);
  assert.equal(f.refreshCalls,1);
  assert.equal(f.host.comments[0].noteid,'EXCERPT');
  assert.equal(f.source.parentNote,null);
});

test('a repeated toolbar merge reports alreadyMerged and still refreshes quietly', async () => {
  const f = fixture();
  f.mark();
  assert.equal((await f.attach({requestId:'toolbar-1'})).mergeStatus,'merged');
  const again = await f.attach({requestId:'toolbar-2'});
  assert.equal(again.mergeStatus,'alreadyMerged');
  assert.equal(again.changed,false);
  assert.equal(again.state,'completed');
  assert.equal(f.stats.merges,1);
  assert.equal(f.refreshCalls,2);
});

test('the toolbar path denies another window and a cancelled confirmation', async () => {
  const first = fixture();
  await assert.rejects(first.attach({windowId:{}}),/BRIDGE_CONTEXT_CHANGED/);
  assert.equal(first.stats.merges,0);
  const second = fixture();
  second.confirm = false;
  const skipped = await second.attach({requestId:'toolbar-cancel'});
  assert.equal(skipped.state,'skipped');
  assert.equal(skipped.changed,false);
  assert.equal(second.stats.merges,0);
});

test('a retired document mapping card still previews as alreadyMerged and completes the pending workflow', async () => {
  const f = fixture(), origin = documentImage(f);
  const getTopic = f.deps.getTopic;
  // A successful native merge retires the study-set mapping card from
  // topic.notes; its object survives only behind the target's first link.
  f.deps.getTopic = () => {
    const topic = getTopic();
    return {...topic, notes:topic.notes.filter(note => note !== f.source || !note.groupNoteId)};
  };
  assert.equal(f.mark().excerptWorkflowState,'pending_excerpt');
  const first = await f.attach({requestId:'toolbar-doc-1', sourceNoteId:origin.noteId});
  assert.equal(first.state,'completed',JSON.stringify(first));
  assert.equal(first.mergeStatus,'merged');
  assert.equal(first.workflow.excerptWorkflowState,'completed');
  assert.equal(f.source.groupNoteId,'HOST');
  const again = await f.attach({requestId:'toolbar-doc-2', sourceNoteId:origin.noteId});
  assert.equal(again.mergeStatus,'alreadyMerged');
  assert.equal(again.changed,false);
  assert.equal(again.state,'completed');
  assert.equal(again.workflow.excerptWorkflowState,'completed');
  assert.equal(f.stats.merges,1);
});

test('afterMerge reports an index failure without replacing the merge receipt', async () => {
  const f = fixture();
  f.mark();
  const logged = [];
  f.deps.logError = error => logged.push(error);
  const merged = await f.attach({requestId:'toolbar-1'});
  f.failIndex = true;
  const receipt = {rpcId:'toolbar-1',mergeStatus:'merged',targetNoteId:'HOST',sourceNoteId:'EXCERPT'};
  const result = await workflow.afterMerge(receipt,f.env('after'));
  assert.equal(result.errorCode,'BRIDGE_EXCERPT_INDEX_UNVERIFIED');
  assert.equal(logged.length,1);
  assert.equal(merged.state,'completed');
});
