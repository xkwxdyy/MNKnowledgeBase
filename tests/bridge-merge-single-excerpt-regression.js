'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');
const { resolveRuntimePath } = require('./support/runtime-paths');
const bridge = require(resolveRuntimePath('KnowledgeBaseBridgeCardCommands.js'));
global.KnowledgeBaseSummaryCard = require(resolveRuntimePath('KnowledgeBaseSummaryCard.js'));
global.KnowledgeBaseMergeTransaction = require(resolveRuntimePath('KnowledgeBaseMergeTransaction.js'));
require(resolveRuntimePath('KnowledgeBaseOrganizationRuntime.js'));
const targetAPI = require(resolveRuntimePath('KnowledgeBaseExcerptTarget.js'));
const moduleSource = fs.readFileSync(resolveRuntimePath('KnowledgeBaseBridgeMergeSingleExcerpt.js'), 'utf8');
const fingerprint = 'a'.repeat(64);
const undoBegin = 'MbUndoManagerWillBeginUndoGroupNotification';
const undoEnd = 'MbUndoManagerDidEndUndoGroupNotification';
const digest = value => createHash('sha256').update(value).digest('hex');

function fixture() {
  const metadata = {}, files = new Map(), objects = new Map(), event = [];
  const control = {noteId:'CONTROL',notebookId:'BOOK',childNotes:[],options:{[bridge.ADDON_OPTIONS_KEY]:metadata},
    setAddonValueForKey(value,k) { if (value === null) delete metadata[k]; else metadata[k] = value; return true; }};
  objects.set(control.noteId,control);
  function note(noteId, parentNote = null) {
    const record = { noteId,notebookId:'BOOK',parentNote,modifiedDate:new Date(978307200100),comments:[],childNotes:[],tags:[],fillIndex:2,noteTitle:noteId,
      realGroupNoteIdForTopicId() { return this.groupNoteId || this.noteId; },
      commentState() { return {ok:true,noteid:noteId,revision:'opaque/+ @:' + digest(JSON.stringify(this.comments)).slice(0,8),
        comments:this.comments.map((row,index) => ({index:index+1,commentId:row.commentId}))}; }};
    objects.set(noteId,record);
    if (parentNote) parentNote.childNotes.push(record);
    return record;
  }
  const oldParent = note('OLD-PARENT');
  const host = note('HOST'), source = note('EXCERPT',oldParent);
  const siblings = [note('BROTHER1',oldParent),note('BROTHER2',oldParent)];
  const proof = note('PROOF-A',host); note('DEEP',proof); note('PROOF-B',host);
  Object.assign(source,{docMd5:'book-version',startPage:7,endPage:7,startPos:'start',endPos:'end',excerptText:'Physical text'});
  host.comments = [{type:'HtmlNote',text:'陈述',html:'<p>陈述</p>',commentId:'statement'},
    {type:'TextNote',text:'old',commentId:'content'}];
  const stats = {groups:0,merges:0,moves:0,saves:0,undo:0,refreshes:0};
  const app = {appVersion:'5.1.0',build:'51007',osType:2};
  const permit = '/fixture/data/mnkb-organization/bridge-rpc/merge-single-excerpt-allow.json';
  files.set(permit,{entries:[{studySetId:'BOOK',scope:'isolated',appVersion:'5.1.0',appBuild:'51007',
    platform:'macOS',candidateFingerprint:fingerprint}]});
  const recordsBefore = () => [...objects.values()].filter(n=>n!==control).map(n =>
    [n,{...n,comments:structuredClone(n.comments),childNotes:n.childNotes.slice()}]);
  let before, hasUndo = false, serial = 0;
  const book = {topicId:'BOOK',flags:2,options:{bookGroupNotes:{}}};
  const notebooks = new Map([[book.topicId,book]]);
  const f = {host,source,oldParent,siblings,objects,files,event,stats,app,proof,control,metadata,note,book,notebooks};
  const observers = new Map();
  const center = {
    addObserverSelectorName(observer,selector,name) {
      assert.equal(selector,'onUndoGroupNotification:');
      if (f.observerFailure === name) throw new Error('observer registration failed');
      observers.set(name,observer);
    },
    removeObserver(observer) {
      for (const [name,current] of observers) if (current === observer) observers.delete(name);
    },
  };
  const nativeJSB = {defineClass(signature, methods) {
    assert.equal(signature,'MNKBSingleExcerptUndoObserver : NSObject');
    return {new:()=>Object.create(methods)};
  }};
  let scope;
  function loadMerge(value) {
    scope = vm.createContext({
      KnowledgeBaseSummaryCard,KnowledgeBaseMergeTransaction,KnowledgeBaseOrganizationRuntime,KnowledgeBaseExcerptTarget:targetAPI,
      JSB:nativeJSB,NSNotificationCenter:{defaultCenter:()=>f.missingObserver ? null : center},
    });
    vm.runInContext(moduleSource.replace(/const candidateStamp = [^\n]+;/,
      `const candidateStamp = ${JSON.stringify({fingerprint:value})};`), scope);
    global.KnowledgeBaseBridgeMergeSingleExcerpt = scope.KnowledgeBaseBridgeMergeSingleExcerpt;
  }
  loadMerge(fingerprint);
  const objcMap = values => ({objectForKey:name=>values[name]});
  function notify(name, label, study, sender = manager) {
    const observer = observers.get(name);
    if (!observer) return;
    const prior = scope.self;
    scope.self = observer;
    try { observer.onUndoGroupNotification({name,object:sender,
      userInfo:objcMap({actionName:label,info:objcMap({topicid:study}),runLoop:1})}); }
    finally { scope.self = prior; }
  }
  const flag = value => f.numericUndo ? Number(value) : value;
  let redo = false;
  const manager = {
    canUndo:()=>flag(hasUndo || !!f.oldUndo),
    canRedo:()=>flag(redo || (!hasUndo && !!f.oldRedo)),
    undoGrouping(label, study, fn) {
      stats.groups++; before = recordsBefore();
      f.beforeGroup?.();
      if (!f.missingOpen) notify(undoBegin,label,study);
      if (f.inGroup) f.inGroup(label,study);
      if (f.late) { f.lateCallback = fn; return; }
      fn(); if (f.twice) fn();
      if (!f.unknownUndo) notify(undoEnd,f.foreignClose ? 'other edit' : label,
        f.wrongStudyClose ? 'OTHER' : study,f.wrongSenderClose ? {} : manager);
      f.afterGrouping?.();
    },
    undo() {
      stats.undo++;
      if (!hasUndo) { f.oldUndo = false; f.undidPriorEdit = true; return; }
      hasUndo = false;
      redo = true;
      for (const [item,old] of before) {
        for (const k of Object.keys(item)) if (!(k in old)) delete item[k];
        Object.assign(item,old);
      }
      f.afterUndo?.();
    },
  };
  host.merge = item => {
    assert.equal(item,source);
    stats.merges++; event.push('merge');
    if (f.noMerge) return;
    hasUndo = !f.unknownUndo && !f.noUndoEntry;
    item.groupNoteId = host.noteId;
    const row = {type:'LinkNote',noteid:item.noteId,commentId:'physical'};
    host.comments.push(row);
    if (f.badChild) proof.childNotes = [];
    if (f.badPosition) source.endPos = 'changed';
    if (f.badEmptyPrimary) host.excerptText = 'unexpected';
    f.onMerge?.();
  };
  const deps = {
    context:()=>({studySetId:'BOOK',database:'/fixture'}),getNote:id=>objects.get(id),wrapNote:x=>x,digest,
    receiptPath:(_,id)=>id,readReceipt:path=>files.get(path) ?? null,
    writeReceipt:(path,value)=>files.set(path,structuredClone(value)),
    getApplication:()=>app,undoDepth:()=>f.nested ? 1 : 0,getMedia:id=>id==='image-id' ? {length:8} : null,
    getTopic:()=>({...book,notes:[...objects.values()]}),
    getNotebook:id=>notebooks.get(id),
    allNotebooks:()=>[...notebooks.values()],
    getReadOnlyStore() {
      const file = '/fixture/MarginNotes.sqlite';
      return {
        root: () => '/fixture', canonical: path => path,
        fm:{fileExistsAtPath:path => [file,file+'-wal',file+'-shm'].includes(path),
          isReadableFileAtPath:() => true,attributesOfItemAtPath:path => ({NSFileType:'NSFileTypeRegular',
            NSFileSystemNumber:1,NSFileSystemFileNumber:[file,file+'-wal',file+'-shm'].indexOf(path)+1})},
        database() {
          f.storeOpens = (f.storeOpens || 0) + 1;
          return {
            openWithFlags:() => !f.failOpen,
            executeStatements:() => true, lastErrorCode:() => 0, close:() => true,
            executeQueryWithArgumentsInArray(sql,args) {
              const raw = objects.get(args[0]);
              if (sql.startsWith('SELECT ZNOTEID')) f.onPointRead?.(args[0]);
              const rows = {
                'PRAGMA database_list': [{name:'main',file}],
                'PRAGMA query_only': [{query_only:'1'}],
                'PRAGMA data_version': [{data_version:'1'}],
                'PRAGMA journal_mode': [{journal_mode:'wal'}],
              }[sql] || (sql.startsWith('EXPLAIN') ? [{detail:'SEARCH ZBOOKNOTE USING INDEX Z_BookNote_noteid (ZNOTEID=?)'}]
                : raw && raw.notebookId === args[1] ? [{ZNOTEID:raw.noteId,ZTOPICID:raw.notebookId,
                  ztype:'integer',ZZINDEX:String(raw.isSubMapRoot ? 0x08000000 : 0),
                  ZCHILDMAPNOTEID:raw.childMindMap?.noteId || null,ZNOTE_DATE:f.persistedDates?.get(raw.noteId) ?? '0.1'}] : []);
              let at = -1;
              return {next:() => ++at < rows.length,stringForColumn:key => rows[at][key],close() {}};
            },
          };
        },
      };
    },
    getMindMapNodes() {
      const map = f.viewMap || '';
      const inView = [...objects.values()].filter(n => n.notebookId === 'BOOK' && !n.hidden && !n.groupNoteId &&
        !n.flashcard && targetAPI.mapIdOf(n) === map);
      let roots = inView.filter(n => !n.parentNote || n.parentNote.noteId === map)
        .sort((a,b) => (a.rootOrder || 0) - (b.rootOrder || 0));
      if (map) roots = objects.get(map).childNotes.filter(n => roots.includes(n));
      const walk = (note,parentNode) => {
        const node = {note,parentNode};
        return [node,...(note.childNotes || []).filter(child => inView.includes(child)).flatMap(child => walk(child,node))];
      };
      return roots.flatMap(note => walk(note,undefined));
    },
    getActiveProjection() {
      return {nodes:deps.getMindMapNodes(),selection:f.selection || [],focus:f.focus,visibleFocus:f.visibleFocus};
    },
    getTemplate:()=>({moveCommentsArrToField(note,[index],field,bottom) {
      assert.equal(note,host); assert.equal(field,'摘录'); assert.equal(bottom,false);
      stats.moves++; event.push('move');
      if (f.failMove) return false;
      note.comments.unshift(note.comments.splice(index,1)[0]); return true;
    }}),
    detachSource(item,_target,parent) {
      assert.equal(item.parentNote,parent);
      parent.childNotes = parent.childNotes.filter(n=>n!==item);
      item.parentNote = null; return true;
    },
    undoManager:()=>manager,
    saveDatabase() {
      stats.saves++;event.push('save');
      if (stats.saves === 1) f.afterFirstSave?.();
      return !(f.failSaveOnce && stats.saves === 1);
    },
    refreshStudySet() { stats.refreshes++;event.push('refresh'); },
    waitForMergeView:undefined,
    logError:()=>{},
  };
  return Object.assign(f,{
    deps, permit, manager, notify, loadMerge,
    run(message, requested = 'rpc-' + ++serial) {
      Object.assign(metadata,{bridgeRpcId:requested,bridgeRpcMessage:message,bridgeRpcPending:'1'});
      const result = bridge.runCardCommandForNote({},bridge.COMMAND_ID,control.noteId,deps);
      const receipt = () => {
        assert.equal(observers.size,0);
        assert.equal(metadata.bridgeRpcResultId,requested);
        assert.equal(metadata.bridgeRpcPending,undefined);
        return {ok:result,receipt:JSON.parse(metadata.bridgeRpcResult),message,requested};
      };
      return f.waitForTerminal ? f.waitForTerminal().then(receipt) : receipt();
    },
    preview(target = 'HOST',physical = 'EXCERPT') {
      return f.run(`mnknowledgebase?action=mergeSingleExcerpt&noteId=${target}&sourceNoteId=${physical}&mode=preview`);
    },
    execute(preview) {
      const r = preview.receipt;
      return f.run(preview.message.replace('mode=preview','mode=merge')+
        `&previewRpcId=${r.rpcId}&expectedTargetRevision=${encodeURIComponent(r.targetRevision)}`+
        `&expectedTargetCommentCount=${r.targetCommentCount}&expectedChildIdsHash=${r.targetChildIdsHash}`+
        `&expectedTargetSubtreeHash=${r.targetSubtreeHash}`);
    },
  });
}
function place(f, raw, parent, map) {
  if (raw.parentNote) raw.parentNote.childNotes = raw.parentNote.childNotes.filter(note => note !== raw);
  raw.parentNote = parent;
  raw.childMindMap = map;
  if (parent) parent.childNotes.push(raw);
  const assignChildren = node => {
    for (const child of node.childNotes) {
      child.childMindMap = map;
      assignChildren(child);
    }
  };
  assignChildren(raw);
}
function submap(f, nested = false) {
  const outer = f.note('OUTER');
  const entry = nested ? f.note('INNER') : outer;
  if (nested) place(f,entry,outer,outer);
  place(f,f.host,entry,entry);
  return entry;
}
if (require.main !== module) {
  module.exports = {fixture,documentImage,place,submap};
  return;
}
const zeroBusinessWrites = f => assert.deepEqual(f.stats,{groups:0,merges:0,moves:0,saves:0,undo:0,refreshes:0});
for (const [label,flags] of [
  ['signed-char BOOL on empty stacks',{numericUndo:true}],
  ['control staging adds an undo before commit',{numericUndo:true}],
  ['previous user undo',{oldUndo:true}],
  ['previous user undo and redo',{numericUndo:true,oldUndo:true,oldRedo:true}],
  ['verified output with no independent stack entry',{oldUndo:true,noUndoEntry:true}],
]) test(label+' permits an isolated merge',()=>{
  const f = Object.assign(fixture(),flags), before = f.preview();
  assert.equal(before.receipt.canMerge,true);
  assert.equal(before.receipt.writeErrorCode,null);
  assert.equal(before.receipt.undoDiagnostic,undefined);
  zeroBusinessWrites(f);
  if (label === 'control staging adds an undo before commit') f.oldUndo = true;
  assert.equal(f.execute(before).receipt.mergeStatus,'merged');
  assert.equal(f.stats.undo,0);
  assert.equal(f.host.comments[0].noteid,'EXCERPT');
});
test('an undo rejection serializes scalar host diagnostics without probing a write',()=>{
  const f = Object.assign(fixture(),{numericUndo:true,nested:true,oldUndo:true});
  const receipt = f.preview().receipt;
  assert.equal(receipt.canMerge,false);
  assert.equal(receipt.writeErrorCode,'BRIDGE_MERGE_UNDO_UNAVAILABLE');
  assert.deepEqual(receipt.undoDiagnostic,{
    undoDepth:1,hasManager:true,hasUndoGrouping:true,hasUndo:true,hasUndoGroupObserver:true,
    hasCanUndo:true,canUndoType:'number',canUndoValue:1,hasCanRedo:true,canRedoType:'number',canRedoValue:0,
  });
  assert.deepEqual(f.files.get(receipt.rpcId).undoDiagnostic,receipt.undoDiagnostic);
  f.nested = false;
  const recursive = {secret:'private host object'};
  recursive.circular = recursive;
  f.manager.canUndo = () => recursive;
  f.manager.canRedo = () => { throw new Error('private native error'); };
  const rejected = f.preview().receipt;
  assert.equal(rejected.canMerge,false);
  assert.deepEqual(rejected.undoDiagnostic,{...receipt.undoDiagnostic,undoDepth:0,
    canUndoType:'object',canUndoValue:null,canRedoType:'throws',canRedoValue:null});
  f.missingObserver = true;
  f.deps.undoManager = () => { throw new Error('unavailable'); };
  const missing = f.preview().receipt.undoDiagnostic;
  assert.equal(missing.hasManager,false);
  assert.equal(missing.hasUndo,false);
  assert.equal(missing.hasUndoGroupObserver,false);
  assert.equal(missing.hasCanUndo,false);
  assert.equal(missing.canUndoValue,null);
  zeroBusinessWrites(f);
});
test('ordinary proposition at the top of a submap can preview a physical excerpt', () => {
  const f = fixture();
  const entry = f.note('SUBMAP');
  entry.childNotes = [f.host];
  f.host.parentNote = entry;
  f.host.childMindMap = entry;
  f.host.isSubMapRoot = false;
  for (const child of [f.proof, ...f.proof.childNotes, f.host.childNotes[1]]) child.childMindMap = entry;
  const preview = f.preview();
  assert.equal(preview.receipt.canMerge, true, preview.receipt.errorCode);
  zeroBusinessWrites(f);
});
for (const [label,kind,active] of [
  ['A nested host and document mapping in the same submap','same','host'],
  ['A host below an ordinary parent within its own submap','same','host-parent'],
  ['B2 document mapping in the background host submap','same','main'],
  ['B2 document mapping in the active main map','main','main'],
  ['B2 document mapping in the main map with another submap active','main','other'],
  ['B2 document mapping and host share a native parent','shared','host'],
]) test(label, () => {
  const f = fixture(), entry = submap(f,true), origin = documentImage(f);
  if (kind === 'same' || kind === 'shared') {
    const parent = kind === 'shared' ? entry : f.note('SOURCE-BRANCH',entry);
    if (kind === 'same') parent.childMindMap = entry;
    place(f,f.source,parent,entry);
  }
  if (active === 'host-parent') {
    const parent = f.note('HOST-PARENT',entry);
    parent.childMindMap = entry;
    place(f,f.host,parent,entry);
  }
  if (active.startsWith('host')) f.viewMap = entry.noteId;
  if (active === 'other') {
    const peer = f.note('PEER'), only = f.note('ONLY',peer);
    only.childMindMap = peer;
    f.viewMap = peer.noteId;
    f.focus = peer;
    f.visibleFocus = only;
    f.selection = [{note:only}];
  }
  const projection = () => f.deps.getMindMapNodes().map(node => node.note.noteId);
  const before = projection(), originalProofs = f.host.childNotes.slice();
  const preview = f.preview('HOST',origin.noteId);
  assert.equal(preview.receipt.canMerge,true,JSON.stringify(preview.receipt));
  assert.equal(preview.receipt.evidenceVersion,2);
  const result = f.execute(preview);
  assert.equal(result.receipt.mergeStatus,'merged',JSON.stringify(result.receipt));
  assert.equal(result.receipt.sourceNoteId,origin.noteId);
  assert.equal(f.host.comments[0].noteid,f.source.noteId);
  assert.equal(f.source.originNoteId,origin.noteId);
  assert.deepEqual(f.host.childNotes,originalProofs);
  assert.deepEqual(f.proof.childNotes.map(note => note.noteId),['DEEP']);
  assert.deepEqual(projection(),before.filter(id => id !== f.source.noteId));
});

for (const [label, configure, failedCheck] of [
  ['empty view',f => { f.deps.getMindMapNodes = () => []; },'view_map_unavailable'],
  ['mixed views',(f,entry) => { const read = f.deps.getMindMapNodes; const main = read();
    f.viewMap = entry.noteId; f.deps.getMindMapNodes = () => [...main,...read()]; },'view_map_membership'],
  ['entry injected into its own projection',(f,entry) => { f.viewMap = entry.noteId; const read = f.deps.getMindMapNodes;
    f.deps.getMindMapNodes = () => [{note:entry},...read()]; },'view_map_membership'],
  ['selected source',f => { f.selection = [{note:f.source}]; },'source_selected'],
  ['source in another submap',f => { const peer = f.note('PEER'); place(f,f.source,peer,peer); },'source_map_unsupported'],
  ['retiring the last visible node',f => { const peer = f.note('PEER'); place(f,f.source,peer,peer);
    f.viewMap = peer.noteId; },'view_would_be_empty'],
  ['submap member without native parent',f => { f.host.parentNote = null; },'partition_membership'],
  ['a stale projection omits a live model root',f => { const view = f.deps.getMindMapNodes();
    f.deps.getMindMapNodes = () => view.filter(node => node.note !== f.control); },'model_view_root_membership'],
]) test('merge rejects ' + label, () => {
  const f = fixture(), entry = submap(f);
  configure(f,entry);
  const {receipt} = f.preview();
  assert.equal(receipt.errorCode,'BRIDGE_MERGE_NATIVE_STATE_UNAVAILABLE');
  assert.match(receipt.mergeDiagnostic.failedChecks,new RegExp(failedCheck));
  zeroBusinessWrites(f);
});

test('a main-map host cannot merge from the background of a submap', () => {
  const f = fixture(), entry = f.note('ACTIVE'), child = f.note('VISIBLE',entry);
  child.childMindMap = entry;
  f.viewMap = entry.noteId;
  const {receipt} = f.preview();
  assert.equal(receipt.mergeDiagnostic.failedChecks,'background_main_host');
  zeroBusinessWrites(f);
});

test('a single-node submap projection requires its one native root and entry edge', () => {
  const f = fixture(), entry = submap(f,true);
  f.viewMap = entry.noteId;
  f.deps.getMindMapNodes = () => [{note:f.host}];
  assert.equal(f.preview().receipt.canMerge,true);
  const root = f.note('SECOND-ROOT',entry);
  root.childMindMap = entry;
  const {receipt} = f.preview();
  assert.equal(receipt.mergeDiagnostic.failedChecks,'model_view_root_membership');
  zeroBusinessWrites(f);
});

function activeSubmapWithSelectedHost() {
  const f = fixture(), entry = submap(f), origin = documentImage(f);
  place(f,f.source,entry,entry);
  const peer = f.note('PEER');
  place(f,peer,entry,entry);
  f.viewMap = entry.noteId;
  f.selection = [{note:f.host}];
  f.focus = f.visibleFocus = f.host;
  const read = f.deps.getMindMapNodes;
  f.deps.getMindMapNodes = () => {
    const nodes = read();
    return [...nodes.filter(node => node.note !== f.host),nodes.find(node => node.note === f.host)];
  };
  return {f,entry,origin,peer};
}

test('A accepts selected host Z-order and retires only the visible mapping', () => {
  const {f,entry,origin,peer} = activeSubmapWithSelectedHost();
  const roots = () => f.deps.getMindMapNodes().filter(node => !node.parentNode).map(node => node.note.noteId);
  assert.deepEqual(roots(),[f.source.noteId,peer.noteId,f.host.noteId]);
  assert.deepEqual(entry.childNotes,[f.host,f.source,peer]);
  const preview = f.preview(f.host.noteId,origin.noteId);
  assert.equal(preview.receipt.canMerge,true,JSON.stringify(preview.receipt));
  assert.equal(f.execute(preview).receipt.mergeStatus,'merged');
  assert.deepEqual(entry.childNotes,[f.host,peer]);
  assert.deepEqual(roots(),[peer.noteId,f.host.noteId]);
});

for (const [label,alter,check] of [
  ['missing root',({peer},view) => view.filter(node => node.note !== peer),'model_view_root_membership'],
  ['extra root from the main map',({f},view) => [...view,{note:f.control}],'view_map_membership'],
]) test('A rejects a submap projection with ' + label, () => {
  const fixture = activeSubmapWithSelectedHost(), {f,origin} = fixture;
  const read = f.deps.getMindMapNodes;
  f.deps.getMindMapNodes = () => alter(fixture,read());
  const {receipt} = f.preview(f.host.noteId,origin.noteId);
  assert.equal(receipt.errorCode,'BRIDGE_MERGE_NATIVE_STATE_UNAVAILABLE');
  assert.equal(receipt.mergeDiagnostic.failedChecks,check);
  zeroBusinessWrites(f);
});

for (const [label,reorder,check] of [
  ['entry children',({entry}) => entry.childNotes.reverse(),/partition_membership|ancestor_path/],
  ['proof children',({f}) => f.host.childNotes.reverse(),/host_subtree/],
]) test('A rejects reordered ' + label + ' after writing', () => {
  const fixture = activeSubmapWithSelectedHost(), {f,entry,origin} = fixture;
  const siblings = entry.childNotes.slice(), proofs = f.host.childNotes.slice();
  const preview = f.preview(f.host.noteId,origin.noteId);
  assert.equal(preview.receipt.canMerge,true,JSON.stringify(preview.receipt));
  f.afterFirstSave = () => reorder(fixture);
  const {receipt} = f.execute(preview);
  assert.equal(receipt.changed,false);
  assert.match(receipt.mergeDiagnostic.failedChecks,check);
  assert.equal(f.stats.undo,1);
  assert.deepEqual(entry.childNotes,siblings);
  assert.deepEqual(f.host.childNotes,proofs);
});

function mainViewWithSubmapHost(reorderControl = true) {
  const f = fixture(), entry = submap(f), origin = documentImage(f);
  f.proof.childNotes = [];
  f.objects.delete('DEEP');
  place(f,f.source,null);
  f.selection = [{note:f.control}];
  f.focus = f.visibleFocus = f.control;
  const write = f.control.setAddonValueForKey;
  f.control.setAddonValueForKey = function (value,key) {
    if (key === 'bridgeRpcResult' && value && JSON.parse(value).mode === 'preview') {
      if (reorderControl) this.rootOrder = 1;
      this.modifiedDate = new Date(978307200101);
    }
    return write.call(this,value,key);
  };
  return {f,entry,origin};
}

for (const reorder of [false,true]) test('B-2 accepts a control card date change' + (reorder ? ' with Z-order change' : ''), () => {
  const {f,entry,origin} = mainViewWithSubmapHost(reorder);
  const roots = () => f.deps.getMindMapNodes().filter(node => !node.parentNode).map(node => node.note.noteId);
  const before = roots();
  const preview = f.preview(f.host.noteId,origin.noteId);
  assert.equal(preview.receipt.canMerge,true,JSON.stringify(preview.receipt));
  const afterPreview = roots();
  assert.equal(afterPreview.join() !== before.join(),reorder);
  assert.equal(f.control.modifiedDate.getTime(),978307200101);
  const repeated = f.preview(f.host.noteId,origin.noteId);
  const {receipt} = f.execute(preview);
  assert.equal(receipt.mergeStatus,'merged',JSON.stringify(receipt));
  assert.deepEqual(repeated.receipt.previewEvidence,preview.receipt.previewEvidence);
  assert.deepEqual(roots(),afterPreview.filter(noteId => noteId !== f.source.noteId));
  assert.deepEqual(entry.childNotes,[f.host]);
  assert.deepEqual(f.host.childNotes.map(note => note.noteId),['PROOF-A','PROOF-B']);
  assert.equal(f.host.comments[0].noteid,f.source.noteId);
});

for (const [label,change,fields] of [
  ['host comments',({f}) => f.host.comments.push({type:'TextNote',text:'new'}),
    ['target_revision','comment_count','host_comments']],
  ['proof order',({f}) => f.host.childNotes.reverse(),['subtree','host_subtree','ancestor_path']],
  ['proof content',({f}) => { f.proof.noteTitle = 'edited proof'; },['host_subtree']],
  ['source mapping',({f}) => { f.source.noteTitle = 'edited mapping'; },['source_mapping']],
  ['source parent',({f}) => place(f,f.source,f.oldParent),
    ['ancestor_path','partition_membership','active_view','source_placement']],
  ['main-map members',({f}) => f.note('NEW-MAIN-ROOT'),
    ['ancestor_path','partition_membership','active_view','source_placement']],
  ['non-control Z-order',({f}) => { f.oldParent.rootOrder = 2; },['active_view']],
]) test('B-2 reports changed ' + label + ' before opening an undo group', () => {
  const fixture = mainViewWithSubmapHost(), {f,origin} = fixture;
  const preview = f.preview(f.host.noteId,origin.noteId);
  assert.equal(preview.receipt.canMerge,true,JSON.stringify(preview.receipt));
  change(fixture);
  const {receipt} = f.execute(preview);
  assert.equal(receipt.errorCode,'BRIDGE_MERGE_TARGET_CHANGED');
  assert.deepEqual(receipt.mergeDiagnostic.changedFields,fields);
  zeroBusinessWrites(f);
});

test('B-2 guards the original projection order once the write transaction starts', () => {
  const {f,origin} = mainViewWithSubmapHost();
  const preview = f.preview(f.host.noteId,origin.noteId);
  f.beforeGroup = () => { f.control.rootOrder = -1; };
  const {receipt} = f.execute(preview);
  assert.equal(receipt.errorCode,'BRIDGE_MERGE_TARGET_CHANGED');
  assert.equal(receipt.mergeDiagnostic.stage,'before_merge');
  assert.deepEqual(receipt.mergeDiagnostic.changedFields,['active_view']);
  assert.deepEqual(f.stats,{groups:1,merges:0,moves:0,saves:0,undo:0,refreshes:0});
});

test('B-2 rejects a proof hashtag change before opening an undo group', () => {
  const {f,origin} = mainViewWithSubmapHost();
  f.proof.hashtags = ['proof-tag'];
  const preview = f.preview(f.host.noteId,origin.noteId);
  assert.equal(preview.receipt.canMerge,true,JSON.stringify(preview.receipt));
  f.proof.hashtags = [];
  const {receipt} = f.execute(preview);
  assert.equal(receipt.errorCode,'BRIDGE_MERGE_TARGET_CHANGED');
  assert.ok(receipt.mergeDiagnostic.changedFields.includes('host_subtree'));
  zeroBusinessWrites(f);
});

test('B-2 rolls back a proof hashtag lost before the post-save readback', () => {
  const f = fixture(), entry = submap(f), origin = documentImage(f);
  place(f,f.source,null);
  f.selection = [{note:f.control}];
  f.focus = f.visibleFocus = f.control;
  f.proof.hashtags = ['proof-tag'];
  const preview = f.preview(f.host.noteId,origin.noteId);
  assert.equal(preview.receipt.canMerge,true,JSON.stringify(preview.receipt));
  f.afterFirstSave = () => { f.proof.hashtags = []; };
  const {receipt} = f.execute(preview);
  assert.notEqual(receipt.mergeStatus,'merged');
  assert.equal(receipt.errorCode,'BRIDGE_MERGE_RESULT_UNVERIFIED');
  assert.equal(receipt.changed,false);
  assert.equal(receipt.requiresUndo,false);
  assert.equal(receipt.mergeDiagnostic.stage,'after_save');
  assert.equal(receipt.mergeDiagnostic.failedChecks,'host_subtree');
  assert.equal(f.stats.saves,2);
  assert.equal(f.stats.undo,1);
  assert.deepEqual(f.proof.hashtags,['proof-tag']);
  assert.deepEqual(entry.childNotes,[f.host]);
  assert.deepEqual(f.host.childNotes.map(note => note.noteId),['PROOF-A','PROOF-B']);
});

test('native entry evidence precedes SQL and the persisted bit distinguishes empty entrances', () => {
  const f = fixture(), entry = submap(f,true);
  for (const root of [f.objects.get('OUTER'),entry]) {
    const {receipt} = f.preview(root.noteId);
    assert.deepEqual(receipt.targetDiagnostic,{phase:'merge_preflight',failedCheck:'submap_root'});
  }
  assert.equal(f.storeOpens,undefined);
  const empty = f.note('EMPTY');
  empty.isSubMapRoot = true;
  assert.equal(f.preview(empty.noteId).receipt.targetDiagnostic.failedCheck,'submap_root');
  assert.equal(f.preview().receipt.canMerge,true);
  f.failOpen = true;
  assert.deepEqual(f.preview().receipt.targetDiagnostic,
    {phase:'merge_preflight',failedCheck:'submap_state_unavailable',reason:'open_failed'});
  zeroBusinessWrites(f);
});

test('source, original and document mapping independently reject entrance bits', () => {
  for (const which of ['source','original','mapping']) {
    const f = fixture(), origin = which === 'source' ? f.source : documentImage(f);
    (which === 'mapping' ? f.source : origin).isSubMapRoot = true;
    const {receipt} = f.preview('HOST',origin.noteId);
    assert.equal(receipt.errorCode,'BRIDGE_MERGE_SOURCE_UNAVAILABLE');
    assert.equal(receipt.sourceDiagnostic,(which === 'mapping' ? 'doc_reference' : 'source') + '_submap_root');
    zeroBusinessWrites(f);
  }
});

test('native physical and mapped source entrances keep their diagnosis without opening SQLite', () => {
  for (const mapped of [false,true]) {
    const f = fixture(), origin = mapped ? documentImage(f) : f.source;
    place(f,f.note('FOLDED'),f.source,f.source);
    f.failOpen = true;
    const {receipt} = f.preview('HOST',origin.noteId);
    assert.equal(f.storeOpens ?? 0,0);
    assert.equal(receipt.errorCode,'BRIDGE_MERGE_SOURCE_UNAVAILABLE');
    assert.equal(receipt.sourceDiagnostic,mapped ? 'doc_reference_submap_root' : 'source_submap_root');
    zeroBusinessWrites(f);
  }
});

for (const witness of ['children','inventory','contradictory inventory','unreadable inventory'])
  test('a post-SQL reread rechecks ' + witness + ' before accepting a persisted zero bit', () => {
    const f = fixture(), child = f.note('FOLDED');
    const getNote = f.deps.getNote, getTopic = f.deps.getTopic;
    let sawSql = false, folded = false;
    f.onPointRead = id => { if (id === f.host.noteId) sawSql = true; };
    f.deps.getNote = id => {
      if (id === f.host.noteId && sawSql && !folded) {
        place(f,child,f.host,f.host);
        folded = true;
      }
      if (folded && id === f.host.noteId && witness !== 'children') {
        return {...f.host,childNotes:f.host.childNotes.filter(note => note !== child)};
      }
      if (folded && id === child.noteId && witness === 'contradictory inventory') return {...child,childMindMap:null};
      return getNote(id);
    };
    f.deps.getTopic = () => folded && witness === 'unreadable inventory' ? {topicId:f.book.topicId} : getTopic();
    const {receipt} = f.preview();
    assert.equal(folded,true);
    assert.equal(f.storeOpens,1);
    assert.equal(receipt.errorCode,'BRIDGE_MERGE_TARGET_UNAVAILABLE');
    assert.equal(receipt.targetDiagnostic.failedCheck,
      ['children','inventory'].includes(witness) ? 'submap_root' : 'submap_state_unavailable');
    zeroBusinessWrites(f);
  });

for (const saveOutcome of ['persisted','save failed','dates still stale'])
  test('owned rollback checks restored native structure, saves, then verifies SQLite: ' + saveOutcome, () => {
    const f = fixture(), save = f.deps.saveDatabase;
    const snapshotDates = () => new Map([...f.objects].map(([id,raw]) =>
      [id,String((raw.modifiedDate?.getTime() - 978307200000) / 1000)]));
    f.persistedDates = snapshotDates();
    const originalDates = f.persistedDates;
    let persistedReads = 0;
    f.onPointRead = () => { if (f.stats.saves === 2) persistedReads++; };
    f.onMerge = () => {
      f.host.modifiedDate = new Date(978307200200);
      f.source.modifiedDate = new Date(978307200200);
    };
    f.afterFirstSave = () => {
      f.persistedDates = snapshotDates();
      f.focus = {noteId:'DRIFT',notebookId:'BOOK'};
    };
    f.afterUndo = () => { f.focus = undefined; };
    f.deps.saveDatabase = () => {
      const ok = save();
      if (f.stats.saves === 1) return ok;
      assert.equal(f.persistedDates.get('HOST'),'0.2');
      assert.equal(f.host.modifiedDate.getTime(),978307200100);
      assert.equal(f.source.parentNote,f.oldParent);
      assert.deepEqual(f.host.comments.map(row => row.commentId),['statement','content']);
      if (saveOutcome === 'persisted') f.persistedDates = snapshotDates();
      return saveOutcome !== 'save failed';
    };
    const preview = f.preview();
    assert.equal(preview.receipt.canMerge,true);
    const {receipt} = f.execute(preview);
    assert.equal(f.stats.undo,1);
    assert.equal(f.stats.saves,2);
    assert.equal(receipt.mergeDiagnostic.stage,'after_save');
    if (saveOutcome === 'persisted') {
      assert.deepEqual(f.persistedDates,originalDates);
      assert.equal(persistedReads,2);
      assert.equal(receipt.errorCode,'BRIDGE_MERGE_NATIVE_STATE_UNAVAILABLE');
      assert.equal(receipt.changed,false);
      assert.equal(receipt.requiresUndo,false);
      assert.equal(receipt.mergeEvidence[1],preview.receipt.previewEvidence[1]);
      assert.deepEqual(f.preview().receipt.previewEvidence,preview.receipt.previewEvidence);
    } else {
      assert.equal(f.persistedDates.get('HOST'),'0.2');
      assert.equal(persistedReads,saveOutcome === 'save failed' ? 0 : 2);
      assert.equal(receipt.errorCode,'BRIDGE_MERGE_ROLLBACK_UNVERIFIED');
      assert.equal(receipt.changed,null);
      assert.equal(receipt.requiresUndo,true);
    }
  });

for (const [label,parent,success] of [
  ['native null',null,true],
  ['NSNull',{toString:() => '<null>'},true],
  ['opaque same-study-set parent',{notebookId:'BOOK'},false],
  ['foreign parent',{noteId:'FOREIGN',notebookId:'OTHER'},false],
]) test('directly rechecks the parent of a retired source outside topic.notes: ' + label, () => {
  const f = fixture(), getTopic = f.deps.getTopic;
  f.deps.getTopic = () => {
    const topic = getTopic();
    if (f.source.groupNoteId) topic.notes = topic.notes.filter(note => note !== f.source);
    return topic;
  };
  f.afterFirstSave = () => { f.source.parentNote = parent; };
  const {receipt} = f.execute(f.preview());
  assert.equal(receipt.changed,success);
  if (success) {
    assert.equal(receipt.mergeStatus,'merged');
    assert.equal(f.stats.undo,0);
  } else {
    assert.equal(receipt.errorCode,'BRIDGE_MERGE_NATIVE_STATE_UNAVAILABLE');
    assert.equal(receipt.mergeDiagnostic.stage,'after_save');
    assert.equal(receipt.mergeDiagnostic.failedChecks,'source_placement');
    assert.equal(f.stats.undo,1);
    assert.equal(f.source.parentNote,f.oldParent);
  }
});

test('v2 refuses a legacy preview, legacy pending intent and a newly unreadable candidate', () => {
  for (const [mutate,code] of [
    [(f,p) => { delete f.files.get(p.requested).evidenceVersion; },'PREVIEW_MISMATCH'],
    [(f,p) => { delete f.files.get(p.requested).previewChecks; },'PREVIEW_MISMATCH'],
    [(f,p) => { f.files.get(p.requested).canMerge = false; },'PREVIEW_MISMATCH'],
    [f => f.files.set('/fixture/data/mnkb-organization/bridge-rpc/merge-single-excerpt-intent.json',
      {phase:'running',rpcId:'previous'}),'RECONCILIATION_REQUIRED'],
    [f => { f.failOpen = true; },'TARGET_UNAVAILABLE'],
  ]) {
    const f = fixture(), preview = f.preview();
    mutate(f,preview);
    assert.equal(f.execute(preview).receipt.errorCode,'BRIDGE_MERGE_'+code);
    zeroBusinessWrites(f);
  }
});

test('previews native revision and merges only the specified excerpt before the header',()=>{
  const f=fixture(), preview=f.preview('host','excerpt');
  assert(preview.ok); assert.match(preview.receipt.targetRevision,/opaque\/\+/); zeroBusinessWrites(f);
  const merged=f.execute(preview); assert(merged.ok);
  assert.deepEqual(f.event,['merge','move','save','refresh']);
  assert.equal(f.host.comments[0].noteid,'EXCERPT');
  assert.equal(merged.receipt.sourceOwnerNoteId,'HOST');
  assert.deepEqual(f.host.childNotes.map(n=>n.noteId),['PROOF-A','PROOF-B']);
  assert.deepEqual(f.proof.childNotes.map(n=>n.noteId),['DEEP']);
  assert.deepEqual(f.oldParent.childNotes,f.siblings);
  assert.deepEqual(f.run(merged.message,merged.requested).receipt,merged.receipt);
  assert.equal(f.execute(preview).receipt.mergeStatus,'alreadyMerged');
  f.host.comments.push(f.host.comments.shift());
  assert.equal(f.execute(preview).receipt.errorCode,'BRIDGE_MERGE_RECONCILIATION_REQUIRED');
  assert.equal(f.stats.merges,1);
});
for (const [label,change,code] of [
  ['same version different build',f=>f.app.build='51008','WRITE_DISABLED'],
  ['missing build',f=>delete f.app.build,'WRITE_DISABLED'],
  ['same protocol replacement package',f=>f.loadMerge('b'.repeat(64)),'WRITE_DISABLED'],
  ['different platform',f=>f.app.osType=0,'WRITE_DISABLED'],
  ['nested undo',f=>f.nested=true,'UNDO_UNAVAILABLE'],
  ['same count edit',f=>f.host.comments[1].text='new','TARGET_CHANGED'],
  ['same children different order',f=>f.host.childNotes.reverse(),'TARGET_CHANGED'],
  ['changed source position',f=>f.source.endPos='new','SOURCE_CHANGED'],
]) test(label+' rejects without any business write',()=>{
  const f=fixture(), preview=f.preview();
  change(f);
  assert.equal(f.execute(preview).receipt.errorCode,'BRIDGE_MERGE_'+code);
  zeroBusinessWrites(f);
});
test('ordinary lookup can see a summary but all new merge paths preserve its absolute links',()=>{
  const f=fixture(), preview=f.preview();
  f.host.summary=true;
  f.host.comments.unshift({type:'TextNote',text:'marginnote4app://note/OLD/summary/0'},{type:'LinkNote',noteid:'EXCERPT'});
  const prior=structuredClone(f.host.comments);
  assert.equal(f.preview().receipt.errorCode,'BRIDGE_MERGE_TARGET_UNAVAILABLE');
  assert.equal(f.execute(preview).receipt.errorCode,'BRIDGE_MERGE_TARGET_UNAVAILABLE');
  f.source.groupNoteId='HOST';
  assert.equal(f.execute(preview).receipt.errorCode,'BRIDGE_MERGE_TARGET_UNAVAILABLE');
  assert.deepEqual(f.host.comments,prior); zeroBusinessWrites(f);
  const inGroup=fixture(), pending=inGroup.preview();
  inGroup.inGroup=()=>{inGroup.host.summary=true;};
  assert.equal(inGroup.execute(pending).receipt.errorCode,'BRIDGE_MERGE_TARGET_UNAVAILABLE');
  assert.equal(inGroup.stats.groups,1);
  assert.equal(inGroup.stats.merges+inGroup.stats.moves+inGroup.stats.saves,0);
});
test('source prerequisites protect the host proof subtree and require real physical identity',()=>{
  for (const [change,code] of [
    [f=>{f.source.parentNote=f.host;f.host.childNotes.push(f.source);},'SOURCE_PROTECTED'],
    [f=>{f.source.parentNote=f.proof;f.proof.childNotes.push(f.source);},'SOURCE_PROTECTED'],
    [f=>f.source.childNotes.push(f.proof),'SOURCE_HAS_CHILDREN'],
    [f=>delete f.source.docMd5,'SOURCE_NOT_PHYSICAL'],
    [f=>f.source.groupNoteId='THIRD-PARTY','SOURCE_UNAVAILABLE'],
    [f=>f.source.excerptPic={paint:'missing',selLst:[]},'SOURCE_NOT_PHYSICAL'],
  ]) {
    const f=fixture(); change(f);
    assert.equal(f.preview().receipt.errorCode,'BRIDGE_MERGE_'+code);
    zeroBusinessWrites(f);
  }
});
test('a true top-level image can merge into an empty host and preserves root order',()=>{
  const f=fixture();
  f.oldParent.childNotes.shift();f.source.parentNote=null;
  f.source.excerptText='';
  f.source.excerptPic={paint:'image-id',selLst:[{rect:{x:1,y:2,width:3,height:4},imgRect:{x:2,y:3,width:4,height:5}}]};
  f.host.comments=[];
  assert(f.execute(f.preview()).ok); assert.equal(f.host.comments[0].noteid,'EXCERPT');
});

function documentImage(f) {
  const rect = '{{-4.5, 2.25}, {30.5, 40}}';
  f.source.docMd5 = '403e411332c46c526ee862eadda131e4b3d67ad967231758f7f8035f0da3a73e';
  f.source.excerptPic = {paint:'image-id',selLst:[{rect, pageNo:7, rotation:270}]};
  f.source.excerptText = '';
  const origin = f.note('DOCUMENT-EXCERPT');
  Object.assign(origin, {notebookId:'DOCUMENT-BOOK', hidden:true, docMd5:f.source.docMd5,
    startPage:7, endPage:7, excerptPic:f.source.excerptPic,
    realGroupNoteIdForTopicId(topic) {
      assert.equal(topic,'BOOK');
      return f.source.groupNoteId || f.source.noteId;
    }});
  f.source.originNoteId = origin.noteId;
  f.notebooks.set(origin.notebookId, {topicId:origin.notebookId,flags:1,mainDocMd5:origin.docMd5,notes:[origin]});
  f.book.options.bookGroupNotes[origin.docMd5] = {notebookId:origin.notebookId};
  f.book.documents = [{docMd5:origin.docMd5}];
  f.deps.getMedia = hash => hash === 'image-id' ? {
    size:8,
    length() { return this.size; },
  } : null;
  return origin;
}

test('JSB document image with NSData.length() and NSValue rect merges its verified study-set reference',t=>{
  const f = fixture(), origin = documentImage(f);
  const rect = origin.excerptPic.selLst[0].rect;
  const nativeRect = new (class NSValue {})();
  origin.excerptPic.selLst[0].rect = nativeRect;
  const [selection] = origin.excerptPic.selLst;
  origin.excerptPic.selLst = new (class NSArray {
    count() { return 1; }
    objectAtIndex(index) { assert.equal(index, 0); return selection; }
  })();
  global.Database = {transArrayToJSCompatible([value]) {
    assert.equal(value,nativeRect);
    return [rect];
  }};
  t.after(() => delete global.Database);
  f.host.hashtags = {count:()=>1, objectAtIndex:()=> 'definition'};
  Object.defineProperty(f.host, 'tags', {enumerable:false, get() { assert.fail('tags is an MNNote wrapper getter'); }});
  const evidence = JSON.parse(KnowledgeBaseMergeTransaction.bridgeExcerptSnapshot(origin)[0]);
  assert.deepEqual(evidence[0].selLst, [{imgRect:'',pageNo:'7',rect:['-4.5','2.25','30.5','40'],rotation:'270'}]);
  assert.equal(f.preview('HOST', f.source.noteId).receipt.errorCode, 'BRIDGE_MERGE_SOURCE_UNAVAILABLE');
  const preview = f.preview('HOST', origin.noteId);
  assert(preview.ok, JSON.stringify(preview.receipt));
  assert.equal(preview.receipt.sourceNoteId, origin.noteId);
  zeroBusinessWrites(f);
  const merged = f.execute(preview);
  assert(merged.ok, JSON.stringify(merged.receipt));
  assert.equal(merged.receipt.sourceNoteId, origin.noteId);
  assert.equal(merged.receipt.sourceOwnerNoteId, f.host.noteId);
  assert.equal(f.host.comments[0].noteid, f.source.noteId);
  assert.deepEqual(f.host.childNotes.map(note=>note.noteId), ['PROOF-A','PROOF-B']);
  assert.equal(f.execute(preview).receipt.mergeStatus, 'alreadyMerged');
  assert.equal(f.stats.merges, 1);
});

test('document-image preview fails closed for broken geometry, unreadable NSData or an unsafe mapped card',()=>{
  for (const [mutate,code] of [
    [(f,origin)=>origin.excerptPic.selLst[0].rect='{{0, 0}, {0, 4}}','SOURCE_NOT_PHYSICAL'],
    [(f,origin)=>origin.excerptPic.selLst[0].imgRect='invalid','SOURCE_NOT_PHYSICAL'],
    [(f,origin)=>origin.excerptPic.selLst[0].pageNo=10001,'SOURCE_NOT_PHYSICAL'],
    [f=>f.deps.getMedia=()=>null,'SOURCE_NOT_PHYSICAL'],
    [f=>f.deps.getMedia=()=>({length:()=>0}),'SOURCE_NOT_PHYSICAL'],
    [f=>f.deps.getMedia=()=>({length() { throw new Error('unreadable'); }}),'SOURCE_NOT_PHYSICAL'],
    [f=>delete f.source.originNoteId,'SOURCE_UNAVAILABLE'],
    [f=>f.source.groupNoteId='OTHER-HOST','SOURCE_UNAVAILABLE'],
    [f=>f.source.childNotes.push(f.proof),'SOURCE_HAS_CHILDREN'],
    [f=>f.source.comments.push({type:'TextNote',text:'keep'}),'SOURCE_UNAVAILABLE'],
    [(f,origin)=>origin.comments.push({type:'TextNote',text:'keep'}),'SOURCE_UNAVAILABLE'],
  ]) {
    const f = fixture(), origin = documentImage(f);
    mutate(f,origin);
    const {receipt} = f.preview('HOST',origin.noteId);
    assert.equal(receipt.errorCode,'BRIDGE_MERGE_'+code);
    assert.equal(receipt.mode,'preview');
    zeroBusinessWrites(f);
  }
});

test('only the active study set document group can authorize a physical source outside the study set',()=>{
  for (const mutate of [
    (f,origin)=>f.notebooks.get(origin.notebookId).flags=2,
    (f,origin)=>f.notebooks.get(origin.notebookId).mainDocMd5='another-document',
    (f,origin)=>f.notebooks.get(origin.notebookId).topicId='different-notebook',
    f=>f.book.documents=[],
    (f,origin)=>f.book.options.bookGroupNotes[origin.docMd5].notebookId='different-notebook',
    f=>f.book.flags=1,
  ]) {
    const f = fixture(), origin = documentImage(f);
    const preview = f.preview('HOST',origin.noteId);
    assert(preview.ok);
    mutate(f,origin);
    assert.equal(f.preview('HOST',origin.noteId).receipt.errorCode,'BRIDGE_MERGE_SOURCE_UNAVAILABLE');
    assert.equal(f.execute(preview).receipt.errorCode,'BRIDGE_MERGE_SOURCE_UNAVAILABLE');
    zeroBusinessWrites(f);
  }
});

test('native dictionary document options resolve the authorized document group',()=>{
  const f = fixture(), origin = documentImage(f);
  const dict = fields => ({objectForKey: key => fields[key]});
  f.book.options = dict({bookGroupNotes:dict({[origin.docMd5]:dict({notebookId:origin.notebookId})})});
  const preview = f.preview('HOST',origin.noteId);
  assert(preview.ok,JSON.stringify(preview.receipt));
  assert(f.execute(preview).ok);
});

test('ungrouped fallback verifies native notebook membership and rejects duplicate document notebooks',()=>{
  const f = fixture(), origin = documentImage(f);
  f.book.options.bookGroupNotes[origin.docMd5] = {};
  const preview = f.preview('HOST',origin.noteId);
  assert(preview.ok,JSON.stringify(preview.receipt));

  const notebook = f.notebooks.get(origin.notebookId);
  notebook.notes = [];
  assert.equal(f.preview('HOST',origin.noteId).receipt.sourceDiagnostic,'doc_origin_not_in_notebook');
  // Reproduce an alternative notebook with the same PDF and an otherwise valid reverse reference.
  origin.notebookId = 'SECOND-DOCUMENT-BOOK';
  f.notebooks.set(origin.notebookId,{topicId:origin.notebookId,flags:1,mainDocMd5:origin.docMd5,notes:[origin]});
  for (const run of [()=>f.preview('HOST',origin.noteId),()=>f.execute(preview)]) {
    const {receipt} = run();
    assert.equal(receipt.errorCode,'BRIDGE_MERGE_SOURCE_UNAVAILABLE');
    assert.equal(receipt.sourceDiagnostic,'doc_notebook_ambiguous');
  }
  f.book.options.bookGroupNotes[origin.docMd5] = {notebookId:notebook.topicId};
  assert.equal(f.preview('HOST',origin.noteId).receipt.sourceDiagnostic,'doc_group_mismatch');
  zeroBusinessWrites(f);

  f.book.options.bookGroupNotes[origin.docMd5] = {notebookId:origin.notebookId};
  assert(f.execute(f.preview('HOST',origin.noteId)).ok);
});

for (const [diagnostic, picture] of [
  ['host_existing_excerpt_image_media_unreadable',{paint:'missing',selLst:[{rect:'{{0,0},{4,4}}'}]}],
  ['host_existing_excerpt_image_selection_invalid',{paint:'image-id',selLst:[{rect:'{{0,0},{0,4}}'}]}],
]) test(diagnostic+' identifies the host backing note in an otherwise valid merge',()=>{
  const f = fixture(), origin = documentImage(f);
  const prior = f.note('EXISTING-EXCERPT');
  Object.assign(prior,{groupNoteId:f.host.noteId,docMd5:'earlier-doc',excerptPic:picture});
  f.host.comments.unshift({type:'LinkNote',noteid:prior.noteId,q_hpic:picture});
  const {receipt} = f.preview('HOST',origin.noteId);
  assert.equal(receipt.errorCode,'BRIDGE_MERGE_HOST_EXISTING_EXCERPT_INVALID');
  assert.equal(receipt.sourceDiagnostic,diagnostic);
  assert.equal(receipt.hostExcerptNoteId,prior.noteId);
  assert.equal(receipt.sourceNoteId,origin.noteId);
  zeroBusinessWrites(f);
});

function hostDocumentExcerpt(f) {
  const reference = f.note('EXISTING-REFERENCE');
  const origin = f.note('EXISTING-DOCUMENT-EXCERPT');
  Object.assign(origin,{notebookId:'EARLIER-DOCUMENT',hidden:true,docMd5:'earlier-doc',startPage:4,endPage:4,
    excerptPic:{paint:'earlier-image',selLst:[{rect:'{{0,0},{4,4}}',pageNo:4}]}});
  Object.assign(reference,{originNoteId:origin.noteId,groupNoteId:f.host.noteId});
  f.host.comments.unshift({type:'LinkNote',noteid:reference.noteId,q_hpic:structuredClone(origin.excerptPic)});
  const getMedia = f.deps.getMedia;
  f.deps.getMedia = hash => hash === 'earlier-image' ? {length:8} : getMedia(hash);
  return origin;
}

for (const [diagnostic, corrupt] of [
  ['host_existing_excerpt_image_media_unreadable', origin => origin.excerptPic.paint='missing'],
  ['host_existing_excerpt_image_selection_invalid', origin => origin.excerptPic.selLst[0].rect='{{0,0},{0,4}}'],
]) test(diagnostic+' on a document original rejects a new preview and a previously approved merge',()=>{
  const f = fixture(), source = documentImage(f), origin = hostDocumentExcerpt(f);
  const preview = f.preview('HOST',source.noteId);
  assert(preview.ok,JSON.stringify(preview.receipt));
  corrupt(origin);
  for (const run of [()=>f.preview('HOST',source.noteId),()=>f.execute(preview)]) {
    const {receipt} = run();
    assert.equal(receipt.errorCode,'BRIDGE_MERGE_HOST_EXISTING_EXCERPT_INVALID');
    assert.equal(receipt.sourceDiagnostic,diagnostic);
    assert.equal(receipt.hostExcerptNoteId,origin.noteId);
    assert.equal(receipt.sourceNoteId,source.noteId);
    assert.equal(receipt.changed,false);
  }
  zeroBusinessWrites(f);
});

test('a valid change to an existing document original invalidates the previous host proof',()=>{
  const f = fixture(), source = documentImage(f), origin = hostDocumentExcerpt(f);
  const preview = f.preview('HOST',source.noteId);
  assert(preview.ok,JSON.stringify(preview.receipt));
  origin.excerptPic.selLst[0].rect = '{{1,0},{4,4}}';
  const next = f.preview('HOST',source.noteId);
  assert(next.ok,JSON.stringify(next.receipt));
  assert.equal(next.receipt.targetRevision,preview.receipt.targetRevision);
  assert.notEqual(next.receipt.previewEvidence[0],preview.receipt.previewEvidence[0]);
  assert.equal(f.execute(preview).receipt.errorCode,'BRIDGE_MERGE_TARGET_CHANGED');
  zeroBusinessWrites(f);
  assert(f.execute(next).ok);
});

test('native prototype document group properties retain the exact notebook binding',()=>{
  const f = fixture(), origin = documentImage(f);
  const inherited = fields => Object.create(fields);
  const group = {notebookId:origin.notebookId};
  f.book.options = inherited({bookGroupNotes:inherited({[origin.docMd5]:inherited(group)})});
  f.book.docList = origin.docMd5;
  assert(f.preview('HOST',origin.noteId).ok);
  group.notebookId = 'OTHER-BOOK';
  const {receipt} = f.preview('HOST',origin.noteId);
  assert.equal(receipt.errorCode,'BRIDGE_MERGE_SOURCE_UNAVAILABLE');
  assert.equal(receipt.sourceDiagnostic,'doc_group_mismatch');
  zeroBusinessWrites(f);
});

for (const [label, configure, scoped] of [
  ['native documents', (book, origin) => {
    book.documents = {count:()=>1, objectAtIndex:()=>({docMd5:origin.docMd5})};
  }, () => null],
  ['pipe-separated docList', (book, origin) => {
    delete book.documents;
    book.docList = 'another-document|' + origin.docMd5 + '|';
  }, () => ''],
  ['self-scoped original', (book, origin) => {
    book.documents = [{docMd5:origin.docMd5}];
  }, origin => origin.noteId],
]) test(label+' resolves a unique reference without a document group and verifies it after retirement',()=>{
  const f = fixture(), origin = documentImage(f);
  delete f.book.options.bookGroupNotes;
  configure(f.book,origin);
  origin.realGroupNoteIdForTopicId = () => scoped(origin);
  f.source.realGroupNoteIdForTopicId = () => origin.noteId;
  const getTopic = f.deps.getTopic;
  f.deps.getTopic = () => {
    const topic = getTopic();
    return {...topic,notes:topic.notes.filter(note=>note!==f.source || !note.groupNoteId)};
  };
  const preview = f.preview('HOST',origin.noteId);
  assert(preview.ok,JSON.stringify(preview.receipt));
  zeroBusinessWrites(f);
  const result = f.execute(preview);
  assert(result.ok,JSON.stringify(result.receipt));
  assert.equal(result.receipt.sourceNoteId,origin.noteId);
  assert.equal(result.receipt.sourceOwnerNoteId,f.host.noteId);
  assert.equal(f.host.comments[0].noteid,f.source.noteId);
  assert.equal(f.execute(preview).receipt.mergeStatus,'alreadyMerged');
  assert.equal(f.stats.merges,1);
});

test('source diagnostics preserve error codes and reject ambiguous or unsafe document origin evidence',()=>{
  for (const [diagnostic, mutate, errorCode = 'SOURCE_UNAVAILABLE'] of [
    ['doc_topic_flags',f=>f.book.flags=1],
    ['doc_topic_identity',f=>f.book.topicId='OTHER-STUDY-SET'],
    ['doc_notebook_flags',(f,origin)=>f.notebooks.get(origin.notebookId).flags=2],
    ['doc_notebook_flags',(f,origin)=>f.notebooks.get(origin.notebookId).flags=3],
    ['doc_notebook_identity',(f,origin)=>f.notebooks.get(origin.notebookId).topicId='OTHER-NOTEBOOK'],
    ['doc_md5_mismatch',(f,origin)=>f.notebooks.get(origin.notebookId).mainDocMd5='other-document'],
    ['doc_not_mounted',(f,origin)=>f.book.docList=origin.docMd5+'-different'],
    ['doc_group_mismatch',(f,origin)=>f.book.options.bookGroupNotes[origin.docMd5]={notebookId:'OTHER-NOTEBOOK'}],
    ['doc_scoped_missing',(_f,origin)=>origin.realGroupNoteIdForTopicId=()=> 'MISSING'],
    ['doc_reference_missing',f=>delete f.source.originNoteId],
    ['doc_reference_ambiguous',(f,origin)=>f.note('SECOND-REFERENCE').originNoteId=origin.noteId],
    ['doc_origin_has_parent',(f,origin)=>origin.parentNote=f.oldParent],
    ['doc_origin_has_comments',(_f,origin)=>origin.comments.push({type:'TextNote',text:'keep'})],
    ['source_hidden',f=>f.source.hidden=true],
    ['source_owner_mismatch',f=>f.source.groupNoteId='OTHER-HOST'],
    ['image_hash_missing',(_f,origin)=>origin.excerptPic.paint='', 'SOURCE_NOT_PHYSICAL'],
    ['image_selection_invalid',(_f,origin)=>origin.excerptPic.selLst[0].rect='{{0,0},{0,4}}', 'SOURCE_NOT_PHYSICAL'],
    ['image_media_unreadable',f=>f.deps.getMedia=()=>null, 'SOURCE_NOT_PHYSICAL'],
  ]) {
    const f = fixture(), origin = documentImage(f);
    delete f.book.options.bookGroupNotes;
    f.book.documents = diagnostic === 'doc_not_mounted' ? [] : [{docMd5:origin.docMd5}];
    if (diagnostic === 'doc_group_mismatch') f.book.options.bookGroupNotes = {};
    origin.realGroupNoteIdForTopicId = () => null;
    mutate(f,origin);
    const {receipt} = f.preview('HOST',origin.noteId);
    // host() independently rejects a switched topic before source resolution.
    if (diagnostic === 'doc_topic_identity') {
      assert.equal(receipt.errorCode,'BRIDGE_MERGE_NATIVE_STATE_UNAVAILABLE');
    } else {
      assert.equal(receipt.errorCode,'BRIDGE_MERGE_'+errorCode,diagnostic);
      assert.equal(receipt.sourceDiagnostic,diagnostic);
    }
    zeroBusinessWrites(f);
  }
});

test('a previously owned reference can echo its physical ID without concealing another owner',()=>{
  const f = fixture();
  const backing = f.note('PREVIOUS-REFERENCE');
  const origin = f.note('PREVIOUS-ORIGIN');
  Object.assign(backing,{originNoteId:origin.noteId,groupNoteId:f.host.noteId,docMd5:'earlier-doc',
    excerptText:'Earlier excerpt', realGroupNoteIdForTopicId:()=>origin.noteId});
  const row = {type:'LinkNote',noteid:backing.noteId,q_htext:'Earlier excerpt'};
  f.host.comments.unshift(row);
  const preview = f.preview();
  assert(preview.ok,JSON.stringify(preview.receipt));
  backing.realGroupNoteIdForTopicId = () => 'OTHER-HOST';
  assert.equal(f.execute(preview).ok,false);
  zeroBusinessWrites(f);
  backing.realGroupNoteIdForTopicId = () => origin.noteId;
  assert(f.execute(preview).ok);
  assert.deepEqual(f.host.comments[1],row);
});

for (const [label, corrupt] of [
  ['unreadable mapped ID',(f,origin)=>origin.realGroupNoteIdForTopicId=()=> 'MISSING'],
  ['LinkNote points to physical card',(f,origin)=>f.host.comments.at(-1).noteid=origin.noteId],
]) test(label+' after native merge triggers isolated undo even when readback throws',()=>{
  const f = fixture(), origin = documentImage(f);
  const preview = f.preview('HOST',origin.noteId);
  const originalComments = structuredClone(f.host.comments);
  const originalChildren = f.host.childNotes.slice();
  const originalSiblings = f.oldParent.childNotes.slice();
  f.onMerge = ()=>corrupt(f,origin);
  const {receipt} = f.execute(preview);
  assert.equal(receipt.state,'error');
  assert.equal(receipt.changed,false);
  assert.equal(receipt.requiresUndo,false);
  assert.equal(f.stats.merges,1);
  assert.equal(f.stats.undo,1);
  assert.equal(f.stats.moves,0);
  assert.equal(f.stats.saves,1);
  assert.equal(f.stats.refreshes,0);
  assert.equal(receipt.sourceDiagnostic,label === 'unreadable mapped ID' ? 'doc_scoped_missing' : 'doc_reference_identity');
  assert.deepEqual(f.host.comments,originalComments);
  assert.deepEqual(f.host.childNotes,originalChildren);
  assert.deepEqual(f.oldParent.childNotes,originalSiblings);
  assert.equal(f.source.groupNoteId,undefined);
  assert.equal(origin.realGroupNoteIdForTopicId('BOOK'),f.source.noteId);
  assert(f.preview('HOST',origin.noteId).ok);
});

test('merge modes are correlated in source, preclaim validation and commit error receipts',()=>{
  const f = fixture();
  const missing = f.preview('HOST', 'MISSING');
  assert.equal(missing.receipt.errorCode,'BRIDGE_MERGE_SOURCE_UNAVAILABLE');
  assert.equal(missing.receipt.mode,'preview');
  const old = {...missing.receipt};
  delete old.mode;
  f.files.set(missing.requested, old);
  assert.deepEqual(f.run(missing.message,missing.requested).receipt,missing.receipt);
  assert.equal(f.files.get(missing.requested).mode,undefined);

  const invalid = f.run('mnknowledgebase?action=mergeSingleExcerpt&noteId=HOST&sourceNoteId=HOST&mode=preview').receipt;
  assert.equal(invalid.errorCode,'BRIDGE_INVALID_PARAMS');
  assert.equal(invalid.mode,'preview');
  assert.equal(invalid.targetNoteId,'HOST');
  assert.equal(invalid.sourceNoteId,'HOST');
  const duplicate = f.run('mnknowledgebase?action=mergeSingleExcerpt&noteId=HOST&mode=merge&mode=preview').receipt;
  assert.equal(duplicate.errorCode,'BRIDGE_INVALID_PARAMS');
  assert.equal(duplicate.mode,undefined);

  const preview = f.preview();
  f.nested = true;
  const commit = f.execute(preview).receipt;
  assert.equal(commit.errorCode,'BRIDGE_MERGE_UNDO_UNAVAILABLE');
  assert.equal(commit.mode,'merge');
  zeroBusinessWrites(f);
});
test('a failed write on empty numeric undo and redo stacks restores the original state once',()=>{
  const f = Object.assign(fixture(),{numericUndo:true,failMove:true});
  const prior = structuredClone(f.host.comments);
  const {receipt} = f.execute(f.preview());
  assert.equal(receipt.errorCode,'BRIDGE_MERGE_RESULT_UNVERIFIED');
  assert.equal(receipt.changed,false);
  assert.equal(receipt.requiresUndo,false);
  assert.equal(f.stats.undo,1);
  assert.equal(f.stats.saves,1);
  assert.equal(f.stats.refreshes,0);
  assert.deepEqual(f.host.comments,prior);
  assert.equal(f.manager.canUndo(),0);
  assert.equal(f.manager.canRedo(),1);
  assert.equal(f.undidPriorEdit,undefined);
});
test('a native no-op leaves the prior undo entry untouched',()=>{
  const f = Object.assign(fixture(),{numericUndo:true,oldUndo:true,noMerge:true});
  const {receipt} = f.execute(f.preview());
  assert.equal(receipt.changed,false);
  assert.equal(receipt.requiresUndo,false);
  assert.equal(f.stats.undo+f.stats.saves+f.stats.refreshes,0);
  assert.equal(f.manager.canUndo(),1);
});
for (const change of ['unknownUndo','foreignClose','wrongStudyClose','wrongSenderClose','newerGroup',
  'foreignBeforeGroup','foreignBeforeCallback','foreignWithinCallback','nestedMatchingGroup',
  'previousUndoOnly','previousRedoOnly','previousUndoAfterSave']) {
  test(change+' leaves an uncertain write pending with no automatic undo or extra save',()=>{
    const f = Object.assign(fixture(),{failMove:true,[change]:true});
    const unrelated = f.note('USER-EDIT');
    const postGroup = (label, study) => {
      f.notify(undoBegin,label,study);
      unrelated.noteTitle = 'User edit must survive';
      f.notify(undoEnd,label,study);
    };
    if (change === 'newerGroup') f.afterGrouping = () => postGroup('user edit','BOOK');
    if (change === 'foreignBeforeGroup') f.beforeGroup = () => postGroup('user edit','BOOK');
    if (change === 'foreignBeforeCallback') f.inGroup = () => postGroup('user edit','BOOK');
    if (change === 'foreignWithinCallback') f.inGroup = label => {
      f.onMerge = () => postGroup(label,'OTHER');
    };
    if (change === 'nestedMatchingGroup') f.inGroup = (label,study) => {
      f.onMerge = () => postGroup(label,study);
    };
    const preview = f.preview();
    if (change === 'previousUndoOnly') Object.assign(f,{oldUndo:true,noUndoEntry:true});
    if (change === 'previousRedoOnly') f.oldRedo = true;
    if (change === 'previousUndoAfterSave') Object.assign(f,{oldUndo:true,failMove:false,failSaveOnce:true});
    const {receipt} = f.execute(preview);
    assert.equal(receipt.errorCode,'BRIDGE_MERGE_ROLLBACK_UNVERIFIED');
    assert.equal(receipt.changed,null);
    assert.equal(receipt.requiresUndo,true);
    assert.equal(f.stats.merges,1);
    assert.equal(f.stats.undo+f.stats.refreshes,0);
    assert.equal(f.stats.saves,change === 'previousUndoAfterSave' ? 1 : 0);
    assert.equal(f.undidPriorEdit,undefined);
    if (/Group|Callback/.test(change)) assert.equal(unrelated.noteTitle,'User edit must survive');
    assert.equal(f.execute(preview).receipt.errorCode,'BRIDGE_MERGE_RECONCILIATION_REQUIRED');
  });
}
test('a missing open event or an observer registration failure leaves business state untouched',()=>{
  for (const flags of [{missingOpen:true},{observerFailure:undoEnd}]) {
    const f = Object.assign(fixture(),{oldUndo:true,...flags});
    const {receipt} = f.execute(f.preview());
    assert.equal(receipt.errorCode,'BRIDGE_MERGE_UNDO_UNAVAILABLE');
    assert.equal(receipt.changed,false);
    assert.equal(f.stats.merges+f.stats.undo+f.stats.saves,0);
    assert.equal(f.undidPriorEdit,undefined);
  }
});
for (const field of ['badChild','badPosition','badEmptyPrimary','failMove','failSaveOnce','twice'])
  test(field+' restores native objects and leaves no success receipt',()=>{
    const f=fixture(), preview=f.preview(), prior=f.host.comments.slice();
    f[field]=true;
    const receipt=f.execute(preview).receipt;
    assert.equal(receipt.state,'error'); assert.equal(receipt.changed,false); assert.equal(receipt.requiresUndo,false);
    assert.equal(f.stats.undo,1); assert.equal(f.stats.refreshes,0);
    assert.deepEqual(f.host.comments,prior); assert.equal(f.source.parentNote,f.oldParent);
    assert.equal(f.proof.childNotes[0].noteId,'DEEP');
  });
test('late grouping does not write and unverifiable undo blocks a new request',()=>{
  const late=fixture(), preview=late.preview(); late.late=true;
  assert.equal(late.execute(preview).receipt.errorCode,'BRIDGE_MERGE_UNDO_NOT_ENTERED');
  late.lateCallback(); assert.equal(late.stats.merges,0);
  const f=fixture(), pending=f.preview(); f.failMove=true; f.unknownUndo=true;
  const failure=f.execute(pending).receipt;
  assert.equal(failure.errorCode,'BRIDGE_MERGE_ROLLBACK_UNVERIFIED');
  assert.equal(failure.requiresUndo,true); assert.equal(failure.changed,null);
  assert.equal(f.execute(pending).receipt.errorCode,'BRIDGE_MERGE_RECONCILIATION_REQUIRED');
  assert.equal(f.stats.undo+f.stats.saves+f.stats.refreshes,0);
});
function changeExistingExcerptOwner(f) {
  const old=f.note('PREVIOUS-EXCERPT');
  Object.assign(old,{groupNoteId:'HOST',docMd5:'book-version',excerptText:'Old text',startPage:8,endPage:8,startPos:'a',endPos:'b'});
  f.host.comments.unshift({type:'LinkNote',noteid:old.noteId,q_htext:'Old text',commentId:'original'});
  return ()=>{old.groupNoteId='THIRD';};
}
const protectionCases = [
  ['old parent location',f=>{
    const a=f.note('CONTAINER-A'),b=f.note('CONTAINER-B');
    f.oldParent.parentNote=a;a.childNotes.push(f.oldParent);
    return ()=>{a.childNotes=[];f.oldParent.parentNote=b;b.childNotes.push(f.oldParent);};
  }],
  ['native outline position of a top-level old parent',f=>()=>{f.oldParent.rootOrder=1;}],
  ['ownership of an existing physical excerpt',changeExistingExcerptOwner],
  ['study set of a proof grandchild',f=>{
    const grandchild=f.proof.childNotes[0];
    return ()=>{grandchild.notebookId='OTHER-BOOK';};
  }],
];
for (const [label,arrange] of protectionCases) for (const phase of ['inGroup','onMerge','afterFirstSave']) {
  test(`${label} is protected at ${phase}`,()=>{
    const f=fixture(), mutate=arrange(f), preview=f.preview();
    assert(preview.ok);
    f[phase]=mutate;
    const receipt=f.execute(preview).receipt;
    assert.equal(receipt.state,'error');
    assert.equal(f.stats.refreshes,0);
    if(phase==='inGroup') {
      assert.equal(f.stats.merges,0);
      assert.equal(f.stats.saves,0);
    } else {
      assert.equal(receipt.changed,false);
      assert.equal(receipt.requiresUndo,false);
      assert.equal(f.stats.undo,1);
      assert.equal(f.stats.saves,phase==='onMerge'?1:2);
    }
  });
}
test('rollback cannot close the intent if the old excerpt owner still differs after undo',()=>{
  const f=fixture(), mutate=changeExistingExcerptOwner(f), preview=f.preview();
  f.numericUndo=true;
  f.onMerge=mutate; f.afterUndo=mutate;
  const {receipt}=f.execute(preview);
  assert.equal(receipt.errorCode,'BRIDGE_MERGE_ROLLBACK_UNVERIFIED');
  assert.equal(receipt.requiresUndo,true);
  assert.equal(f.stats.undo,1);
  assert.equal(f.stats.saves,0);
  assert.equal(f.stats.refreshes,0);
  assert.equal(f.manager.canUndo(),0);
});

// A distant partition whose cards carry every historical residual shape. The
// hidden bases keep the whole partition out of the active view and the main
// root set, so only an affected closure can ever observe these violations.
function remoteResiduals(f) {
  const base = f.note('REMOTE-BASE');
  base.hidden = true;
  const entry = f.note('REMOTE-ENTRY', base);
  entry.childMindMap = base;
  const hiddenBase = f.note('HIDDEN-BASE');
  hiddenBase.hidden = true;
  const hiddenEntry = f.note('HIDDEN-ENTRY', hiddenBase);
  hiddenEntry.childMindMap = hiddenBase;
  hiddenEntry.hidden = true;
  const flashBase = f.note('FLASH-BASE');
  flashBase.hidden = true;
  const flashEntry = f.note('FLASH-ENTRY', flashBase);
  flashEntry.childMindMap = flashBase;
  flashEntry.flashcard = true;
  const groupBase = f.note('GROUP-BASE');
  groupBase.hidden = true;
  const groupEntry = f.note('GROUP-ENTRY', groupBase);
  groupEntry.childMindMap = groupBase;
  groupEntry.groupNoteId = 'GROUP-OWNER';
  const orphan = f.note('RES-ORPHAN');
  orphan.childMindMap = entry;
  const missing = f.note('RES-PARENT-MISSING', entry);
  missing.childMindMap = entry;
  missing.parentNote = {noteId:'GHOST-REMOTE',notebookId:'BOOK'};
  const mismatch = f.note('RES-PARENT-MISMATCH', entry);
  mismatch.childMindMap = entry;
  mismatch.parentNote = base;
  const badId = f.note('bad id!', entry);
  badId.childMindMap = entry;
  const dupUpper = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
  const dupLower = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const first = f.note(dupUpper, entry);
  first.childMindMap = entry;
  const second = f.note(dupLower, entry);
  second.childMindMap = entry;
  const hiddenMember = f.note('RES-HIDDEN-MEMBER', hiddenEntry);
  hiddenMember.childMindMap = hiddenEntry;
  const flashMember = f.note('RES-FLASH-MEMBER', flashEntry);
  flashMember.childMindMap = flashEntry;
  const groupMember = f.note('RES-GROUP-MEMBER', groupEntry);
  groupMember.childMindMap = groupEntry;
  return {base,entry,hiddenEntry,flashEntry,groupEntry};
}

function closureScenario(kind) {
  if (kind === 'B-2') return mainViewWithSubmapHost();
  const f = fixture(), entry = submap(f, true), origin = documentImage(f);
  const branch = f.note('SOURCE-BRANCH', entry);
  branch.childMindMap = entry;
  place(f, f.source, branch, entry);
  f.viewMap = entry.noteId;
  return {f, entry, origin};
}

test('distant historical residuals never disturb closure preview or merge evidence', () => {
  for (const kind of ['A','B-2']) {
    const baseline = closureScenario(kind);
    const basePreview = baseline.f.preview(baseline.f.host.noteId, baseline.origin.noteId);
    assert.equal(basePreview.receipt.canMerge, true, JSON.stringify(basePreview.receipt));
    const baseMerged = baseline.f.execute(basePreview);
    assert.equal(baseMerged.receipt.mergeStatus, 'merged', JSON.stringify(baseMerged.receipt));

    const residual = closureScenario(kind), partition = remoteResiduals(residual.f);
    assert.equal(partition.entry.childNotes.length > 0, true);
    const preview = residual.f.preview(residual.f.host.noteId, residual.origin.noteId);
    assert.equal(preview.receipt.canMerge, true, JSON.stringify(preview.receipt));
    assert.deepEqual(preview.receipt.previewEvidence, basePreview.receipt.previewEvidence,
      kind + ' preview evidence changed because of a distant residual card');
    assert.deepEqual(preview.receipt.previewChecks, basePreview.receipt.previewChecks,
      kind + ' preview checks changed because of a distant residual card');
    zeroBusinessWrites(residual.f);
    const merged = residual.f.execute(preview);
    assert.equal(merged.receipt.mergeStatus, 'merged', JSON.stringify(merged.receipt));
    assert.deepEqual(merged.receipt.mergeEvidence, baseMerged.receipt.mergeEvidence,
      kind + ' write evidence changed because of a distant residual card');
    assert.equal(residual.f.host.comments[0].noteid, residual.f.source.noteId);
  }
});

for (const [label, arrange, expected] of [
  ['host orphan submap member', () => {
    const f = fixture(), entry = submap(f);
    f.host.parentNote = null;
    return {f, reason:'orphan_submap_member', noteId:'HOST'};
  }],
  ['hidden host partition entry', () => {
    const f = fixture(), entry = submap(f);
    entry.hidden = true;
    return {f, reason:'entry_unprojectable', noteId:entry.noteId};
  }],
  ['missing source mapping parent', () => {
    const f = fixture(), readTopic = f.deps.getTopic;
    f.deps.getTopic = () => {
      const topic = readTopic();
      return {...topic, notes:topic.notes.filter(note => note !== f.oldParent)};
    };
    return {f, reason:'parent_missing', noteId:f.source.noteId};
  }],
  ['cross-map parent on a visible view node', () => {
    const f = fixture(), entry = submap(f), origin = documentImage(f);
    f.selection = [{note:f.control}];
    f.focus = f.visibleFocus = f.control;
    const other = f.note('OTHER-ENTRY');
    const otherChild = f.note('OTHER-CHILD', other);
    otherChild.childMindMap = other;
    const bad = f.note('VIEW-BAD');
    bad.parentNote = otherChild;
    const read = f.deps.getMindMapNodes;
    f.deps.getMindMapNodes = () => [...read(), {note:bad}];
    return {f, origin, reason:'parent_map_mismatch', noteId:bad.noteId};
  }],
  ['entry childNotes disagree with the derived root set', () => {
    const f = fixture(), entry = submap(f);
    entry.childNotes = entry.childNotes.filter(note => note !== f.host);
    return {f, reason:'root_set_mismatch', noteId:entry.noteId};
  }],
]) test('closure rejects ' + label + ' with a precise violation', () => {
  const arranged = arrange(), {f} = arranged;
  const source = arranged.origin ? arranged.origin.noteId : f.source.noteId;
  const {receipt} = f.preview(f.host.noteId, source);
  assert.equal(receipt.errorCode, 'BRIDGE_MERGE_NATIVE_STATE_UNAVAILABLE');
  assert.equal(receipt.mergeDiagnostic.failedChecks, 'partition_membership');
  const violations = receipt.mergeDiagnostic.partitionViolations;
  assert.ok(Array.isArray(violations) && violations.length, JSON.stringify(receipt.mergeDiagnostic));
  assert.ok(violations.length <= 3);
  assert.ok(violations.some(item => item.reason === arranged.reason &&
    item.noteId.toUpperCase() === arranged.noteId.toUpperCase()),
    JSON.stringify(violations));
  for (const item of violations) assert.deepEqual(Object.keys(item).sort(), ['mapId','noteId','parentId','reason']);
  zeroBusinessWrites(f);
});

test('model resolves a UUID parent that differs only in case and rejects a real duplicate', () => {
  const SS = 'BOOK';
  const upper = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE', lower = upper.toLowerCase();
  const entry = {noteId:upper,notebookId:SS,childMindMap:null,parentNote:null,childNotes:[]};
  const member = {noteId:'MEMBER01',notebookId:SS,childMindMap:entry,
    parentNote:{noteId:lower,notebookId:SS},childNotes:[]};
  entry.childNotes = [member];
  const inventory = targetAPI.model({topicId:SS,notes:[entry,member]},SS);
  assert.equal(inventory.violations.filter(item => item.reason === 'parent_missing').length,0);
  assert.equal(inventory.violations.filter(item => item.reason === 'parent_map_mismatch').length,0);
  assert.doesNotThrow(() => targetAPI.assertClosure(inventory,{host:'MEMBER01',hostMap:upper}));
  const clone = {...entry,noteId:lower,childNotes:[]};
  const conflict = targetAPI.model({topicId:SS,notes:[entry,clone,member]},SS);
  assert.throws(() => targetAPI.assertClosure(conflict,{host:'MEMBER01',hostMap:upper}),
    error => error.message === 'partition_membership' &&
      error.violations.some(item => item.reason === 'duplicate_id' && item.noteId === lower));
});
