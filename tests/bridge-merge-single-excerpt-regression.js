'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { test } = require('node:test');
const { resolveRuntimePath } = require('./support/runtime-paths');
const bridge = require(resolveRuntimePath('KnowledgeBaseBridgeCardCommands.js'));
const moduleSource = fs.readFileSync(resolveRuntimePath('KnowledgeBaseBridgeMergeSingleExcerpt.js'), 'utf8');
const digest = value => createHash('sha256').update(value).digest('hex');

assert.match(moduleSource, /^  const candidateStamp = null;$/m);

function fixture() {
  const objects = new Map(), files = new Map();
  const metadata = {};
  const control = {noteId:'CONTROL',notebookId:'BOOK',parentNote:null,childNotes:[],comments:[],
    options:{[bridge.ADDON_OPTIONS_KEY]:metadata},
    setAddonValueForKey(value,key) { if (value === null) delete metadata[key]; else metadata[key] = value; return true; }};
  objects.set(control.noteId,control);
  function note(noteId, parentNote = null) {
    const record = {
      noteId, notebookId:'BOOK', parentNote, childNotes:[], comments:[], hashtags:[], hidden:false,
      flashcard:false, summary:false, groupNoteId:'', originNoteId:'', noteTitle:noteId,
      colorIndex:0, fillIndex:0,
      realGroupNoteIdForTopicId() { return this.groupNoteId || this.noteId; },
      commentState() {
        return {ok:true,noteid:noteId,revision:'rev-'+digest(JSON.stringify(this.comments)).slice(0,16),
          comments:this.comments.map((_,index) => ({index:index+1}))};
      },
    };
    objects.set(noteId,record);
    if (parentNote) parentNote.childNotes.push(record);
    return record;
  }
  const oldParent = note('OLD-PARENT');
  const host = note('HOST'), source = note('EXCERPT',oldParent), brother = note('BROTHER',oldParent);
  const proofA = note('PROOF-A',host), deep = note('DEEP',proofA), proofB = note('PROOF-B',host);
  Object.assign(host,{noteTitle:'HOST-TITLE',colorIndex:3,fillIndex:1,hashtags:['#host']});
  Object.assign(proofA,{noteTitle:'PROOF-A-TITLE',hashtags:['#proof']});
  host.comments = [{type:'HtmlNote',text:'陈述',commentId:'statement'},
    {type:'TextNote',text:'content',commentId:'content'}];
  Object.assign(source,{docMd5:'book-version',startPage:7,endPage:7,startPos:'start',endPos:'end',
    excerptText:'Physical text',noteTitle:'SOURCE-TITLE'});
  const stats = {groups:0,merges:0,moves:0,saves:0,detaches:0};
  const deps = {
    context: () => ({studySetId:'BOOK',database:'/fixture'}),
    getNote: id => objects.get(id) || null,
    wrapNote: value => value,
    digest,
    receiptPath: (_, rpcId) => rpcId,
    readReceipt: file => files.get(file) || null,
    writeReceipt: (file, value) => { files.set(file, structuredClone(value)); return true; },
    excerptSnapshot(note) {
      if (note.excerptText) return ['text:' + note.excerptText];
      if (note.excerptPic) return ['image'];
      return present(note.startPos) && present(note.endPos) ? ['text'] : [null];
    },
    getTemplate: () => ({moveCommentsArrToField(note,[index],field,bottom) {
      assert.equal(note,host); assert.equal(field,'摘录'); assert.equal(bottom,false);
      stats.moves++; note.comments.unshift(note.comments.splice(index,1)[0]); return true;
    }}),
    detachSource(item,_target,parent) {
      assert.equal(item.parentNote,parent);
      parent.childNotes = parent.childNotes.filter(note => note !== item);
      item.parentNote = null; stats.detaches++; return true;
    },
    runUndoGrouping(fn) { stats.groups++; return fn(); },
    saveDatabase() { stats.saves++; return true; },
    getTopic: () => ({topicId:'BOOK',notes:[...objects.values()]
      .filter(note => note.notebookId === 'BOOK' && !f.retired.has(note.noteId))}),
    logError() {},
  };
  host.merge = item => {
    stats.merges++;
    item.groupNoteId = host.noteId;
    host.comments.push({type:'LinkNote',noteid:item.noteId,commentId:'physical'});
    host.noteTitle = host.noteTitle + item.noteTitle;
  };
  const f = {control,metadata,objects,files,stats,host,source,oldParent,brother,proofA,deep,proofB,deps,note,
    retired:new Set()};
  f.retire = noteId => f.retired.add(noteId);
  let serial = 0;
  f.run = (message, requested = 'rpc-' + ++serial) => {
    Object.assign(metadata,{bridgeRpcId:requested,bridgeRpcMessage:message,bridgeRpcPending:'1'});
    const result = bridge.runCardCommandForNote({},bridge.COMMAND_ID,control.noteId,deps);
    if (!metadata.bridgeRpcResult) throw new Error('missing bridge receipt');
    return {ok:result,receipt:JSON.parse(metadata.bridgeRpcResult),message,requested};
  };
  f.preview = (target = 'HOST', physical = 'EXCERPT') => f.run(
    `mnknowledgebase?action=mergeSingleExcerpt&noteId=${target}&sourceNoteId=${physical}&mode=preview`);
  f.execute = preview => {
    const receipt = preview.receipt;
    return f.run(preview.message.replace('mode=preview','mode=merge') +
      `&previewRpcId=${receipt.rpcId}&expectedTargetRevision=${encodeURIComponent(receipt.targetRevision)}` +
      `&expectedTargetCommentCount=${receipt.targetCommentCount}&expectedChildIdsHash=${receipt.targetChildIdsHash}` +
      `&expectedTargetSubtreeHash=${receipt.targetSubtreeHash}`);
  };
  return f;
}

function present(value) { return value != null && value !== ''; }

function place(f, raw, parent, map) {
  if (raw.parentNote) raw.parentNote.childNotes = raw.parentNote.childNotes.filter(note => note !== raw);
  raw.parentNote = parent;
  raw.childMindMap = map;
  if (parent) parent.childNotes.push(raw);
}

function submap(f) {
  const entry = f.note('SUBMAP');
  place(f,f.host,entry,entry);
  return entry;
}

function documentImage(f) {
  const origin = f.note('DOCUMENT-EXCERPT');
  Object.assign(origin,{notebookId:'DOCUMENT-BOOK',hidden:true,docMd5:f.source.docMd5,
    startPage:7,endPage:7,excerptPic:{paint:'image-id'},excerptText:''});
  f.source.originNoteId = origin.noteId;
  f.source.excerptText = '';
  f.source.excerptPic = {paint:'image-id'};
  return origin;
}

if (require.main !== module) {
  module.exports = {fixture,documentImage,place,submap};
  return;
}

test('preview reports the complete CLI signature without writing', () => {
  const f = fixture(), preview = f.preview();
  assert.equal(preview.ok,true);
  const receipt = preview.receipt;
  assert.equal(receipt.mode,'preview');
  assert.equal(receipt.mergeStatus,'previewed');
  assert.equal(receipt.canMerge,true);
  assert.equal(receipt.changed,false);
  assert.equal(receipt.targetNoteId,'HOST');
  assert.equal(receipt.resultNoteId,'HOST');
  assert.equal(receipt.sourceNoteId,'EXCERPT');
  assert.equal(receipt.targetCommentCount,2);
  assert.match(receipt.targetRevision,/^rev-/);
  assert.match(receipt.targetChildIdsHash,/^[a-f0-9]{64}$/);
  assert.match(receipt.targetSubtreeHash,/^[a-f0-9]{64}$/);
  assert.deepEqual(f.stats,{groups:0,merges:0,moves:0,saves:0,detaches:0});
});

test('merge keeps card identity, proofs, tags and original comments, and moves the excerpt to slot 0', () => {
  const f = fixture(), preview = f.preview();
  f.host.focusInMindMap = () => { throw new Error('UI switch is forbidden'); };
  const merged = f.execute(preview);
  assert.equal(merged.ok,true);
  const receipt = merged.receipt;
  assert.equal(receipt.mergeStatus,'merged');
  assert.equal(receipt.changed,true);
  assert.equal(receipt.resultNoteId,'HOST');
  assert.equal(receipt.sourceOwnerNoteId,'HOST');
  assert.equal(receipt.excerptIndex,1);
  assert.equal(receipt.targetChildIdsHash,preview.receipt.targetChildIdsHash);
  assert.equal(receipt.targetSubtreeHash,preview.receipt.targetSubtreeHash);
  assert.equal(f.host.comments[0].noteid,'EXCERPT');
  assert.deepEqual(f.host.comments.slice(1).map(row => row.text),['陈述','content']);
  assert.deepEqual(f.host.childNotes.map(note => note.noteId),['PROOF-A','PROOF-B']);
  assert.deepEqual(f.proofA.childNotes.map(note => note.noteId),['DEEP']);
  assert.deepEqual(f.proofA.hashtags,['#proof']);
  assert.equal(f.host.noteTitle,'HOST-TITLE');
  assert.equal(f.host.colorIndex,3);
  assert.equal(f.source.parentNote,null);
  assert.equal(f.stats.groups,1);
  assert.equal(f.stats.merges,1);
  assert.equal(f.stats.saves,1);
  assert.equal(f.stats.detaches,1);
});

test('a repeated merge is reported as alreadyMerged without a second native write', () => {
  const f = fixture(), first = f.execute(f.preview());
  assert.equal(first.receipt.mergeStatus,'merged');
  const commentCount = f.host.comments.length;
  const again = f.execute(f.preview());
  assert.equal(again.receipt.mergeStatus,'alreadyMerged');
  assert.equal(again.receipt.changed,false);
  assert.equal(again.receipt.canMerge,false);
  assert.equal(again.receipt.excerptIndex,1);
  assert.equal(again.receipt.sourceOwnerNoteId,'HOST');
  assert.equal(f.stats.merges,1);
  assert.equal(f.host.comments.length,commentCount);
});

test('editing target comments after preview returns BRIDGE_MERGE_TARGET_CHANGED', () => {
  const f = fixture(), preview = f.preview();
  f.host.comments.push({type:'TextNote',text:'concurrent edit'});
  const result = f.execute(preview);
  assert.equal(result.ok,false);
  assert.equal(result.receipt.errorCode,'BRIDGE_MERGE_TARGET_CHANGED');
  assert.equal(result.receipt.changed,false);
  assert.deepEqual(f.stats,{groups:0,merges:0,moves:0,saves:0,detaches:0});
});

test('editing proof tags after preview returns BRIDGE_MERGE_TARGET_CHANGED', () => {
  const f = fixture(), preview = f.preview();
  f.proofB.hashtags = ['#late'];
  const result = f.execute(preview);
  assert.equal(result.receipt.errorCode,'BRIDGE_MERGE_TARGET_CHANGED');
  assert.equal(f.stats.merges,0);
});

test('an ordinary proposition inside a non-empty submap merges normally', () => {
  const f = fixture(), entry = submap(f);
  assert.equal(entry.childNotes.includes(f.host),true);
  assert.equal(f.host.childMindMap,entry);
  const preview = f.preview();
  assert.equal(preview.receipt.canMerge,true);
  assert.equal(f.execute(preview).receipt.mergeStatus,'merged');
});

test('a non-empty child-mindmap entrance card is rejected as the target', () => {
  const f = fixture(), entry = submap(f);
  const result = f.preview(entry.noteId);
  assert.equal(result.ok,false);
  assert.equal(result.receipt.errorCode,'BRIDGE_MERGE_TARGET_UNAVAILABLE');
  assert.equal(result.receipt.targetDiagnostic.failedCheck,'submap_root');
});

test('summary, foreign-set, grouped and scoped targets are rejected', () => {
  for (const [change,check] of [
    [f => { f.host.summary = true; },'summary'],
    [f => { f.host.notebookId = 'OTHER'; },'study_set_mismatch'],
    [f => { f.host.groupNoteId = 'OTHER'; },'grouped'],
    [f => { f.host.realGroupNoteIdForTopicId = () => 'OTHER'; },'scoped_owner'],
  ]) {
    const f = fixture();
    change(f);
    const result = f.preview();
    assert.equal(result.receipt.errorCode,'BRIDGE_MERGE_TARGET_UNAVAILABLE');
    assert.equal(result.receipt.targetDiagnostic.failedCheck,check);
  }
});

test('a reference card cannot serve as the physical source', () => {
  const f = fixture();
  f.source.originNoteId = 'DOCUMENT-ORIGIN';
  const result = f.preview();
  assert.equal(result.receipt.errorCode,'BRIDGE_MERGE_SOURCE_UNAVAILABLE');
  assert.equal(result.receipt.sourceDiagnostic,'source_is_reference');
});

test('a source with children or inside the target subtree is rejected', () => {
  const withChild = fixture();
  withChild.note('SOURCE-CHILD',withChild.source);
  assert.equal(withChild.preview().receipt.errorCode,'BRIDGE_MERGE_SOURCE_HAS_CHILDREN');
  const nested = fixture();
  place(nested,nested.source,nested.host,null);
  const result = nested.preview();
  assert.equal(result.receipt.errorCode,'BRIDGE_MERGE_SOURCE_PROTECTED');
});

test('a document original excerpt resolves its unique study-set reference card', () => {
  const f = fixture(), origin = documentImage(f);
  const preview = f.preview('HOST',origin.noteId);
  assert.equal(preview.receipt.canMerge,true,JSON.stringify(preview.receipt));
  assert.equal(preview.receipt.sourceNoteId,origin.noteId);
  const merged = f.execute(preview);
  assert.equal(merged.receipt.mergeStatus,'merged');
  assert.equal(merged.receipt.sourceNoteId,origin.noteId);
  assert.equal(f.host.comments[0].noteid,'EXCERPT');
  assert.equal(f.source.groupNoteId,'HOST');
});

test('a source without physical excerpt evidence is rejected', () => {
  const f = fixture();
  Object.assign(f.source,{excerptText:'',excerptPic:null,startPos:'',endPos:''});
  const result = f.preview();
  assert.equal(result.receipt.errorCode,'BRIDGE_MERGE_SOURCE_NOT_PHYSICAL');
  assert.equal(result.receipt.sourceDiagnostic,'source_excerpt_missing');
});

test('a source carrying comments is rejected at preflight with zero writes', () => {
  const f = fixture();
  f.source.comments.push({type:'TextNote',text:'keep'});
  const preview = f.preview();
  assert.equal(preview.ok,false);
  assert.equal(preview.receipt.errorCode,'BRIDGE_MERGE_SOURCE_UNAVAILABLE');
  assert.equal(preview.receipt.sourceDiagnostic,'source_has_comments');
  assert.equal(preview.receipt.changed,false);
  assert.deepEqual(f.stats,{groups:0,merges:0,moves:0,saves:0,detaches:0});
});

test('a plain first-slot link is not alreadyMerged and a foreign-owned source is rejected', () => {
  const linked = fixture();
  linked.host.comments.unshift({type:'LinkNote',noteid:'EXCERPT',commentId:'plain-link'});
  const preview = linked.preview();
  assert.equal(preview.ok,false);
  assert.notEqual(preview.receipt.mergeStatus,'alreadyMerged');
  assert.equal(preview.receipt.errorCode,'BRIDGE_MERGE_RECONCILIATION_REQUIRED');
  assert.equal(preview.receipt.changed,null);
  assert.equal(preview.receipt.sourceOwnerNoteId,null);
  assert.deepEqual(linked.stats,{groups:0,merges:0,moves:0,saves:0,detaches:0});
  const foreign = fixture();
  foreign.source.groupNoteId = 'OTHER-HOST';
  const rejected = foreign.preview();
  assert.equal(rejected.receipt.errorCode,'BRIDGE_MERGE_SOURCE_UNAVAILABLE');
  assert.equal(rejected.receipt.sourceDiagnostic,'source_owner_mismatch');
  assert.deepEqual(foreign.stats,{groups:0,merges:0,moves:0,saves:0,detaches:0});
});

test('a mapping card echoing its physical origin stays a legal self mapping through preview, merge and retirement', () => {
  const forms = [
    ['null', () => null],
    ['empty string', () => ''],
    ['origin id', origin => origin.noteId],
  ];
  for (const [label, echo] of forms) {
    const f = fixture(), origin = documentImage(f);
    f.source.realGroupNoteIdForTopicId = () => echo(origin);
    const preview = f.preview('HOST',origin.noteId);
    assert.equal(preview.ok,true,label + ': ' + JSON.stringify(preview.receipt));
    assert.equal(preview.receipt.mergeStatus,'previewed',label);
    assert.equal(preview.receipt.canMerge,true,label);
    assert.equal(preview.receipt.sourceNoteId,origin.noteId,label);
    assert.deepEqual(f.stats,{groups:0,merges:0,moves:0,saves:0,detaches:0},label);
    const merged = f.execute(preview);
    assert.equal(merged.ok,true,label + ': ' + JSON.stringify(merged.receipt));
    assert.equal(merged.receipt.mergeStatus,'merged',label);
    assert.equal(f.host.comments[0].noteid,f.source.noteId,label);
    // Native merge can retire the mapping card from topic.notes while the
    // target keeps the only LinkNote; the ownership echo must still pass.
    f.retire(f.source.noteId);
    const again = f.preview('HOST',origin.noteId);
    assert.equal(again.ok,true,label + ': ' + JSON.stringify(again.receipt));
    assert.equal(again.receipt.mergeStatus,'alreadyMerged',label);
    assert.equal(again.receipt.changed,false,label);
    assert.equal(again.receipt.canMerge,false,label);
    assert.equal(again.receipt.excerptIndex,1,label);
    assert.equal(again.receipt.sourceOwnerNoteId,'HOST',label);
    assert.equal(f.stats.merges,1,label);
  }
});

test('a mapping card still rejects a truly foreign owner echo and a foreign explicit group', () => {
  const cases = [
    ['scoped echo', f => { f.source.realGroupNoteIdForTopicId = () => 'OTHER-HOST'; }],
    ['explicit group', f => { f.source.realGroupNoteIdForTopicId = () => f.source.originNoteId; f.source.groupNoteId = 'OTHER-HOST'; }],
  ];
  for (const [label, change] of cases) {
    const f = fixture(), origin = documentImage(f);
    change(f);
    const result = f.preview('HOST',origin.noteId);
    assert.equal(result.ok,false,label);
    assert.equal(result.receipt.errorCode,'BRIDGE_MERGE_SOURCE_UNAVAILABLE',label);
    assert.equal(result.receipt.sourceDiagnostic,'source_owner_mismatch',label);
    assert.deepEqual(f.stats,{groups:0,merges:0,moves:0,saves:0,detaches:0},label);
  }
});
