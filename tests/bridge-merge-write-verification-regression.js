'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {fixture, documentImage} = require('./bridge-merge-single-excerpt-regression');

const groupBegin = 'MbUndoManagerWillBeginUndoGroupNotification';
const groupEnd = 'MbUndoManagerDidEndUndoGroupNotification';

function delayedDocumentView() {
  const f = fixture(), origin = documentImage(f);
  f.oldParent.childNotes = f.oldParent.childNotes.filter(note => note !== f.source);
  f.source.parentNote = null;
  delete f.book.options.bookGroupNotes[origin.docMd5];
  f.host.comments = ['陈述','证明','反例','应用','相关链接','相关思考'].map((text,index) =>
    index === 0 ? {type:'TextNote',text} : {type:'HtmlNote',text,html:'<p>'+text+'</p>'});
  const readTopic = f.deps.getTopic, readView = f.deps.getMindMapNodes;
  f.deps.getTopic = () => {
    const topic = readTopic();
    if (!f.source.groupNoteId) return topic;
    // The reference leaves the model root inventory immediately. CoreData
    // can re-enumerate other roots without changing their mind-map positions.
    return {...topic,notes:topic.notes.filter(note => note !== f.source && note !== f.omitRoot && (!f.omitRoot || note.parentNote !== f.omitRoot)).reverse()};
  };
  const originalView = readView();
  f.projected = originalView;
  f.deps.getMindMapNodes = () => f.projected;
  const refresh = f.deps.refreshStudySet;
  f.deps.refreshStudySet = study => {
    refresh(study);
    if (!f.keepStaleView) f.projected = readView();
  };
  const getTemplate = f.deps.getTemplate;
  f.deps.getTemplate = () => {
    const template = getTemplate();
    return {moveCommentsArrToField(...args) {
      const result = template.moveCommentsArrToField(...args);
      f.host.comments = f.host.comments.map((row,index) => ({...row,index:index+1}));
      f.afterMove?.();
      return result;
    }};
  };
  f.previewDocument = () => f.preview(f.host.noteId,origin.noteId);
  return {f,origin,originalView};
}

test('the retired document reference may remain in the view until the verified refresh',()=>{
  const {f,origin,originalView} = delayedDocumentView();
  const preview = f.previewDocument(), initialChildren = [...f.host.childNotes];
  assert.equal(preview.receipt.canMerge,true);
  f.onMerge = () => { f.source.hidden = true; f.host.comments.at(-1).commentId = null; };
  f.afterMove = () => assert.equal(f.projected,originalView);
  const merged = f.execute(preview);
  assert.equal(merged.ok,true,JSON.stringify(merged.receipt));
  assert.equal(merged.receipt.sourceNoteId,origin.noteId);
  assert.equal(merged.receipt.sourceOwnerNoteId,f.host.noteId);
  assert.equal(merged.receipt.excerptIndex,1);
  assert.equal(merged.receipt.targetCommentCount,7);
  assert.deepEqual(f.host.childNotes,initialChildren);
  assert.equal(f.host.comments[0].noteid,f.source.noteId);
  assert.deepEqual(f.host.comments.slice(1).map(row=>row.text),['陈述','证明','反例','应用','相关链接','相关思考']);
  assert.deepEqual(f.event,['merge','move','save','refresh']);
});

for (const [label, change, stage, failedChecks, saves, refreshes] of [
  ['another root disappears',f=>{f.omitRoot=f.oldParent;},'after_move','source_siblings,partition_membership',0,0],
  ['roots change order before refresh',f=>{f.projected=f.projected.slice().reverse();},'after_move','mindmap_root_order',0,0],
  ['view stays stale after refresh',f=>{f.keepStaleView=true;},'after_refresh','mindmap_root_order',1,1],
]) test(label+' reports the first root mismatch and retains the intent',()=>{
  const {f,originalView} = delayedDocumentView();
  f.oldUndo = true;
  f.afterMove = () => change(f);
  const preview = f.previewDocument(), {receipt} = f.execute(preview);
  assert.equal(receipt.errorCode,'BRIDGE_MERGE_ROLLBACK_UNVERIFIED');
  assert.equal(receipt.changed,null);
  assert.equal(receipt.requiresUndo,true);
  const originalRoots = originalView.filter(node => !node.parentNode).length;
  assert.deepEqual(receipt.mergeDiagnostic,{stage,causeError:f.omitRoot ? 'BRIDGE_MERGE_RESULT_UNVERIFIED' : 'BRIDGE_MERGE_NATIVE_STATE_UNAVAILABLE',
    failedChecks,opened:true,closed:true,polluted:false,emptyUndoStacks:false,
    modelRootCount:originalRoots - (f.omitRoot ? 2 : 1),mindmapRootCount:originalRoots});
  assert.equal(f.stats.undo,0);
  assert.equal(f.stats.saves,saves);
  assert.equal(f.stats.refreshes,refreshes);
  const intent = [...f.files.values()].find(value=>value.phase === 'running' && value.rpcId === receipt.rpcId);
  assert(intent);
  f.omitRoot = null;
  f.projected = originalView.filter(node=>node.note !== f.source);
  assert.equal(f.execute(preview).receipt.errorCode,'BRIDGE_MERGE_RECONCILIATION_REQUIRED');
});

test('native row recreation cannot conceal a changed LinkNote field',()=>{
  const {f} = delayedDocumentView();
  f.oldUndo = true;
  f.afterMove = () => { f.host.comments[0].commentId = 'unexpected'; };
  const {receipt} = f.execute(f.previewDocument());
  assert.equal(receipt.errorCode,'BRIDGE_MERGE_ROLLBACK_UNVERIFIED');
  assert.equal(receipt.mergeDiagnostic.stage,'after_move');
  assert.equal(receipt.mergeDiagnostic.causeError,'BRIDGE_MERGE_RESULT_UNVERIFIED');
  assert.equal(receipt.mergeDiagnostic.failedChecks,'link_payload');
  assert.equal(f.stats.undo+f.stats.saves+f.stats.refreshes,0);
});

test('nested notifications preserve a matched outer group but disqualify automatic rollback',()=>{
  for (const failMove of [false,true]) {
    const {f} = delayedDocumentView();
    f.failMove = failMove;
    f.onMerge = () => {
      f.notify(groupBegin,'native nested operation','BOOK');
      f.notify(groupEnd,'native nested operation','BOOK');
    };
    const {receipt} = f.execute(f.previewDocument());
    if (!failMove) assert.equal(receipt.mergeStatus,'merged',JSON.stringify(receipt));
    else {
      assert.equal(receipt.errorCode,'BRIDGE_MERGE_ROLLBACK_UNVERIFIED');
      assert.equal(receipt.mergeDiagnostic.stage,'move_to_excerpt');
      assert.equal(receipt.mergeDiagnostic.closed,true);
      assert.equal(receipt.mergeDiagnostic.polluted,true);
      assert.equal(f.stats.undo+f.stats.saves+f.stats.refreshes,0);
    }
  }
});

test('a missing outer close keeps the original group check and allows no save',()=>{
  const {f} = delayedDocumentView();
  f.unknownUndo = true;
  const {receipt} = f.execute(f.previewDocument());
  assert.equal(receipt.errorCode,'BRIDGE_MERGE_ROLLBACK_UNVERIFIED');
  assert.equal(receipt.mergeDiagnostic.stage,'undo_group_close');
  assert.equal(receipt.mergeDiagnostic.failedChecks,'undo_group_closed');
  assert.equal(receipt.mergeDiagnostic.closed,false);
  assert.equal(f.stats.undo+f.stats.saves+f.stats.refreshes,0);
});

test('a closing error does not override an earlier callback error',()=>{
  for (const failMove of [false,true]) {
    const {f} = delayedDocumentView();
    f.oldUndo = true;
    f.failMove = failMove;
    f.afterGrouping = () => { throw new Error('native close exception'); };
    const {receipt} = f.execute(f.previewDocument());
    assert.equal(receipt.errorCode,'BRIDGE_MERGE_ROLLBACK_UNVERIFIED');
    assert.equal(receipt.mergeDiagnostic.stage,failMove ? 'move_to_excerpt' : 'undo_group_close');
    assert.equal(receipt.mergeDiagnostic.causeError,failMove ? 'BRIDGE_MERGE_RESULT_UNVERIFIED' : 'native close exception');
    assert.equal(f.stats.undo+f.stats.saves+f.stats.refreshes,0);
  }
});

test('the Bridge leaves the receipt pending while the native refresh is queued',async ()=>{
  const {f,originalView} = delayedDocumentView();
  f.keepStaleView = true;
  const preview = f.previewDocument();
  let publishProjection;
  f.deps.waitForMergeView = () => new Promise(resolve => {
    publishProjection = () => {
      f.projected = originalView.filter(node=>node.note !== f.source);
      resolve();
    };
  });
  f.waitForTerminal = () => new Promise(setImmediate);
  const pending = f.execute(preview);
  assert.equal(f.metadata.bridgeRpcStatus,'running');
  assert.equal(f.metadata.bridgeRpcResultId,undefined);
  assert.equal(f.stats.saves,1);
  assert.equal(f.stats.refreshes,1);
  publishProjection();
  const {receipt} = await pending;
  assert.equal(receipt.mergeStatus,'merged',JSON.stringify(receipt));
  assert.equal(f.metadata.bridgeRpcStatus,'completed');
  assert.equal(f.stats.refreshes,1);
});

for (const invalidAfterDelay of [false,true]) test('deferred verification never undoes a late failure '+invalidAfterDelay,async ()=>{
  const {f,originalView} = delayedDocumentView();
  f.keepStaleView = true;
  const preview = f.previewDocument();
  let waits = 0;
  f.deps.waitForMergeView = async () => {
    waits++;
    if (invalidAfterDelay) {
      f.projected = originalView.filter(node=>node.note !== f.source);
      f.host.comments[0].commentId = 'later user edit';
    }
  };
  f.waitForTerminal = () => new Promise(setImmediate);
  const {receipt} = await f.execute(preview);
  assert.equal(waits,invalidAfterDelay ? 1 : 4);
  assert.equal(receipt.errorCode,'BRIDGE_MERGE_ROLLBACK_UNVERIFIED');
  assert.equal(receipt.changed,null);
  assert.equal(receipt.requiresUndo,true);
  assert.equal(receipt.mergeDiagnostic.failedChecks,'mindmap_root_order');
  assert.equal(receipt.mergeDiagnostic.followupFailedChecks,invalidAfterDelay ? 'link_payload' : 'mindmap_root_order');
  assert.equal(f.stats.undo,0);
  assert.equal(f.stats.saves,1);
  assert.equal(f.stats.refreshes,1);
});

for (const [label,mutate,restoreOnRetry,check] of [
  ['temporary comment edit',f=>{f.host.comments[1].text='changed';},true,'original_comments'],
  ['persistent comment edit',f=>{f.host.comments[1].text='changed';},false,'original_comments'],
  ['temporary proof reorder',f=>{f.host.childNotes.reverse();},true,'host_subtree'],
]) test('stale projection cannot hide a '+label,async ()=>{
  const {f,originalView} = delayedDocumentView();
  f.keepStaleView = true;
  const preview = f.previewDocument();
  const {text} = f.host.comments[0];
  const children = f.host.childNotes.slice();
  let waits = 0;
  f.deps.waitForMergeView = async () => {
    waits++;
    if (waits === 1) mutate(f);
    if (waits === 2 && restoreOnRetry) {
      f.host.comments[1].text = text;
      f.host.childNotes = children;
      f.projected = originalView.filter(node=>node.note !== f.source);
    }
  };
  f.waitForTerminal = () => new Promise(setImmediate);
  const {receipt} = await f.execute(preview);
  assert.equal(receipt.errorCode,'BRIDGE_MERGE_ROLLBACK_UNVERIFIED');
  assert.equal(receipt.changed,null);
  assert.equal(receipt.requiresUndo,true);
  assert.equal(waits,1);
  assert.equal(receipt.mergeDiagnostic.followupCauseError,'BRIDGE_MERGE_RESULT_UNVERIFIED');
  assert.equal(receipt.mergeDiagnostic.followupFailedChecks,check);
  assert.equal(f.stats.undo,0);
  assert.equal(f.stats.saves,1);
  assert.equal(f.stats.refreshes,1);
  assert([...f.files.values()].some(value=>value.phase === 'running' && value.rpcId === receipt.rpcId));
});

test('the first post-refresh read rejects a stale view coupled with a changed comment',()=>{
  const {f} = delayedDocumentView();
  f.keepStaleView = true;
  f.oldUndo = true;
  const refresh = f.deps.refreshStudySet;
  f.deps.refreshStudySet = study => {
    refresh(study);
    f.host.comments[1].text = 'changed during refresh';
  };
  let waits = 0;
  f.deps.waitForMergeView = async () => { waits++; };
  const {receipt} = f.execute(f.previewDocument());
  assert.equal(waits,0);
  assert.equal(receipt.errorCode,'BRIDGE_MERGE_ROLLBACK_UNVERIFIED');
  assert.equal(receipt.mergeDiagnostic.causeError,'BRIDGE_MERGE_RESULT_UNVERIFIED');
  assert.equal(receipt.mergeDiagnostic.failedChecks,'original_comments');
  assert.equal(receipt.mergeDiagnostic.mindmapRootCount,null);
  assert.equal(f.stats.undo,0);
  assert.equal(f.stats.saves,1);
  assert.equal(f.stats.refreshes,1);
});

for (const [label,change,check] of [
  ['map changes while its parent is unchanged', (f,entry) => { f.host.childMindMap = entry.parentNote; },'submap_state_unavailable'],
  ['outer entry child order changes', (f,entry) => { entry.parentNote.childNotes.reverse(); },'ancestor_path'],
  ['source is still parented in another map', (f,entry,place) => {
    const other = f.note('WRONG-MAP');
    place(f,f.source,other,other);
  },'doc_reference_submap_state_unavailable'],
  ['active view switches', (f,entry) => { f.viewMap = entry.noteId; },'mindmap_root_order'],
]) test('before moving the excerpt, reject when ' + label, () => {
  const {submap,place} = require('./bridge-merge-single-excerpt-regression');
  const f = fixture(), entry = submap(f,true), original = documentImage(f);
  const peer = f.note('PEER',entry.parentNote);
  peer.childMindMap = entry.parentNote;
  f.oldUndo = true;
  const preview = f.preview('HOST',original.noteId);
  assert.equal(preview.receipt.canMerge,true);
  f.onMerge = () => change(f,entry,place);
  const {receipt} = f.execute(preview);
  assert.equal(receipt.errorCode,'BRIDGE_MERGE_ROLLBACK_UNVERIFIED');
  assert.equal(receipt.mergeDiagnostic.stage,'after_merge');
  assert.match([receipt.mergeDiagnostic.failedChecks,receipt.targetDiagnostic?.failedCheck,receipt.sourceDiagnostic].join(','),new RegExp(check));
  assert.equal(f.stats.merges,1);
  assert.equal(f.stats.moves + f.stats.saves + f.stats.undo,0);
});
