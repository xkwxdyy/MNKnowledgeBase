'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {fixture} = require('./bridge-merge-single-excerpt-regression');

const zeroWrites = f => assert.deepEqual(f.stats,{groups:0,merges:0,moves:0,saves:0,detaches:0});

test('target comment, child order and proof metadata changes all stop before the write', () => {
  for (const [change,fields] of [
    [f => { f.host.comments.push({type:'TextNote',text:'late'}); },'comment_count'],
    [f => { f.host.childNotes.reverse(); },'subtree'],
    [f => { f.proofA.noteTitle = 'edited proof'; },'subtree'],
    [f => { f.proofB.hashtags = ['#late']; },'subtree'],
  ]) {
    const f = fixture(), preview = f.preview();
    change(f);
    const result = f.execute(preview);
    assert.equal(result.receipt.errorCode,'BRIDGE_MERGE_TARGET_CHANGED',JSON.stringify(result.receipt));
    assert.ok(result.receipt.targetDiagnostic.changedFields.includes(fields),fields);
    zeroWrites(f);
  }
});

test('a move-to-excerpt failure surfaces an unverified result without a silent success', () => {
  const f = fixture();
  f.deps.getTemplate = () => ({moveCommentsArrToField: () => false});
  const result = f.execute(f.preview());
  assert.equal(result.ok,false);
  assert.equal(result.receipt.errorCode,'BRIDGE_MERGE_RESULT_UNVERIFIED');
  assert.equal(result.receipt.changed,null);
  assert.equal(result.receipt.requiresUndo,true);
  assert.equal(f.stats.saves,0);
});

test('a failed database save is reported and requires a manual undo', () => {
  const f = fixture();
  f.deps.saveDatabase = () => false;
  const result = f.execute(f.preview());
  assert.equal(result.receipt.errorCode,'BRIDGE_DATABASE_SAVE_FAILED');
  assert.equal(result.receipt.changed,null);
  assert.equal(result.receipt.requiresUndo,true);
});

test('a proof reorder between native merge and readback is rejected as unverified', () => {
  const f = fixture(), preview = f.preview();
  const merge = f.host.merge;
  f.host.merge = item => {
    merge(item);
    f.host.childNotes.reverse();
  };
  const result = f.execute(preview);
  assert.equal(result.receipt.errorCode,'BRIDGE_MERGE_RESULT_UNVERIFIED');
  assert.equal(result.receipt.changed,null);
});

test('a preview from another request cannot authorize the merge', () => {
  const f = fixture(), preview = f.preview();
  const tampered = {...preview,receipt:{...preview.receipt,targetChildIdsHash:'0'.repeat(64)}};
  const result = f.execute(tampered);
  assert.equal(result.receipt.errorCode,'BRIDGE_MERGE_PREVIEW_MISMATCH');
  zeroWrites(f);
});

test('a single proof-tag edit reports only the matching changed field', () => {
  const f = fixture(), preview = f.preview();
  f.proofB.hashtags = ['#late'];
  const result = f.execute(preview);
  assert.equal(result.receipt.errorCode,'BRIDGE_MERGE_TARGET_CHANGED');
  assert.deepEqual(result.receipt.targetDiagnostic.changedFields,['subtree']);
  zeroWrites(f);
});
