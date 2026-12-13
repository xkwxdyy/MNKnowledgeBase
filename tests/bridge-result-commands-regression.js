'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const bridge = require(resolveRuntimePath('KnowledgeBaseBridgeCardCommands.js'));
const extract = require(resolveRuntimePath('KnowledgeBaseBridgeExtractComments.js'));
global.KnowledgeBaseSummaryCard = require(resolveRuntimePath('KnowledgeBaseSummaryCard.js'));
const key = bridge.ADDON_OPTIONS_KEY;
const dict = obj => ({objectForKey:k=>obj[k],allKeys:()=>Object.keys(obj)});
const same = obj => JSON.stringify(obj);
function fixture() {
  const state = {}, journal = new Map(), notes = new Map();
  const writes = [], readsAfterPendingWrite = [];
  const parent = {noteId:'parent',notebookId:'book',childNotes:[],comments:[
    {type:'LinkNote',noteid:'link'}, {type:'PaintNote',image:'ink'}, {type:'TextNote',text:'one'}, {type:'TextNote',text:'two'}
  ]};
  const native = {noteId:'anchor',notebookId:'book',get options(){
    return dict({[key]:{...dict(state),objectForKey(k) {
      if (writes.at(-1)?.[0] === 'bridgeRpcPending') readsAfterPendingWrite.push(k);
      return state[k];
    }}});
  },
    setAddonValueForKey(value,k) {
      writes.push([k,value]);
      if (f.rejectKey === k || (typeof value === 'string' && Buffer.byteLength(value)>16384)) return false;
      if (f.ignoreKey === k) return true;
      if (value === null) delete state[k]; else state[k]=value;
      if (k === 'bridgeRpcResultId' && value && f.replaceOnResult) state.bridgeRpcId='next-request';
      return true;
    }};
  notes.set('parent',parent); notes.set('anchor',native);
  let save = 0, runs = 0, queries = 0, undo;
  const template = {
    getCommentExtractionSignature:same,
    extractionRowsSnapshot:same,
    runUndoGroupingWithoutGlobalDBRefresh(fn,options) {
      assert.deepEqual(options,{feature:'mnknowledgebase.broadcast.extractComments',finalRefreshAfterDBChanged:true});
      const before = structuredClone(parent.comments);
      const ids = [...notes.keys()], children = parent.childNotes.slice();
      undo = () => {
        parent.comments=before; parent.childNotes=children;
        for (const id of notes.keys()) if (!ids.includes(id)) notes.delete(id);
      };
      fn();
    },
    extractComments(p,indices,options) {
      runs++;
      assert.deepEqual(options,{rawIndices:true,cloneChildren:false,inheritLinks:false,createChildUndoGrouping:false});
      const child = {noteId:'child-'+runs,notebookId:'book',noteTitle:'',parentNote:p,comments:p.comments.filter((_,i)=>indices.includes(i))};
      p.childNotes.push(child); notes.set(child.noteId,child);
      if (f.fault === 'child') child.parentNote=null;
      return child;
    },
    removeVerifiedSourceCommentRows(p,before,indices) {
      p.comments=before.filter((_,i)=>!indices.includes(i));
      if (f.fault==='remove') throw Error('Injected removal failure');
    }
  };
  const deps = {
    context:()=>({studySetId:'book',database:'fixture'}),receiptPath:(_,id)=>id,readReceipt:id=>journal.get(id) || null,
    writeReceipt:(id,o)=>journal.set(id,structuredClone(o)),getNote:id=> notes.get(id),
    digest:value=>createHash('sha256').update(value).digest('hex'),
    wrapNote:n=>n,undoManager:()=>({undo:()=>undo(),canUndo:()=>true}),
    extractComments:(...args)=>extract.run(...args,template),
    queryReviewDue:()=> { queries++; if (f.fault==='query') throw Error('BRIDGE_REVIEW_DUE_SCHEMA_MISMATCH: ZTOPIC');
      if (f.fault==='long-error') throw Error('BRIDGE_TEST: '+'错'.repeat(9000));
      return {summary:{deckId:'deck'},items:[{sourceTitle:f.large ? '中文😀'.repeat(10000) : 'short'}],deadSources:[]}; },
    logError:()=>{},saveDatabase:()=>{save++;return true;}
  };
  let serial = 0;
  const f = {parent,native,state,journal,deps,writes,readsAfterPendingWrite,counts:()=>({runs,queries,save}),
    run:()=>bridge.runCardCommandForNote({},bridge.COMMAND_ID,'anchor',deps),
    offered:()=>bridge.queryCardCommandsForNote({},'anchor',deps),
    start(action,suffix='') {
      state.bridgeRpcId='rpc-'+ (++serial); state.bridgeRpcPending='1'; state.bridgeRpcStatus='pending';
      state.bridgeRpcMessage='mnknowledgebase?action='+action+suffix;
      assert.equal(f.offered().length,1); return f.run();
    },
    receipt() {
      assert.equal(state.bridgeRpcPending,undefined);
      assert.deepEqual(writes.at(-1),['bridgeRpcPending',null]);
      assert(readsAfterPendingWrite.includes('bridgeRpcPending'));
      assert.equal(state.bridgeRpcId,state.bridgeRpcResultId);
      const n=Number(state.bridgeRpcResultChunkCount);
      const value=n ? Array.from({length:n},(_,i)=>state['bridgeRpcResultChunk'+i]).join('') : state.bridgeRpcResult;
      const r=JSON.parse(value); assert.deepEqual(r,journal.get(state.bridgeRpcId)); return r;
    }};
  return f;
}
const p = '&id=parent', valid = p+'&expectedCount=4&indices=3';
for (const [suffix,code] of [[p+'&indices=1','BRIDGE_INVALID_PARAMS'],[p+'&indices=3&expectedCount=2','BRIDGE_COMMENT_COUNT_MISMATCH'],
  [p+'&expectedCount=4&indices=5','BRIDGE_COMMENT_INDEX_OUT_OF_RANGE'],[p+'&expectedCount=4&indices=2&removeOriginal=true','BRIDGE_PAINT_COMMENT_PROTECTED'],
  [p+'&expectedCount=4&indices=1&removeOriginal=true&allowPaint=1','BRIDGE_EXCERPT_COMMENT_PROTECTED'],
  [valid+'&colorIndex=16','BRIDGE_INVALID_PARAMS'],[valid+'&title='+'a'.repeat(241),'BRIDGE_INVALID_PARAMS']]) {
  const f=fixture(); assert.equal(f.start('extractComments',suffix),false); assert.equal(f.receipt().errorCode,code);
  assert.equal(f.counts().runs,0); assert.equal(f.parent.comments.length,4);
}
{
  const f=fixture(); assert(f.start('extractComments',valid+'&title=Chapter+1%2B2&colorIndex=0'));
  assert.equal(f.receipt().createdNoteTitle,'Chapter 1+2'); assert.equal(f.parent.childNotes[0].colorIndex,0);
  assert.equal(f.receipt().sourceCommentCountAfter,4); assert.equal(f.receipt().removedOriginal,false);
  assert.equal(f.receipt().resultNoteId,f.receipt().createdNoteId);
  assert.deepEqual(f.offered(),[]);
  f.run(); assert.equal(f.counts().runs,1);
}
{
  const f=fixture(); assert(f.start('extractComments',p+'&indices=2,4&expectedCount=4&allowPaint=true&removeOriginal=1'));
  assert.equal(f.receipt().extractedCount,2); assert.equal(f.receipt().sourceCommentCountAfter,2);
  assert.deepEqual(f.parent.comments.map(x=>x.type),['LinkNote','TextNote']);
}
{
  const f=fixture(); f.parent.summary=true;
  assert.equal(f.start('extractComments',valid),false); assert.equal(f.receipt().errorCode,'BRIDGE_SUMMARY_OPT_IN_REQUIRED');
  assert.equal(f.start('extractComments',p+'&expectedCount=4&indices=1&allowSummary=true'),false);
  assert.equal(f.receipt().errorCode,'BRIDGE_SUMMARY_LINK_PROTECTED');
  assert(f.start('extractComments',valid+'&allowSummary=true&removeOriginal=true')); assert.equal(f.parent.comments[0].noteid,'link');
}
for (const fault of ['child','remove']) {
  const f=fixture(); f.fault=fault; const before=same(f.parent.comments);
  assert.equal(f.start('extractComments',valid+'&removeOriginal=true'),false);
  assert.equal(f.receipt().state,'error'); assert.equal(same(f.parent.comments),before); assert.deepEqual(f.parent.childNotes,[]);
}
{
  const f=fixture(), suffix='&noteId=anchor&deckId=deck'; f.large=true;
  assert(f.start('queryReviewDue',suffix)); assert.equal(f.receipt().items[0].sourceTitle,'中文😀'.repeat(10000));
  assert(Number(f.state.bridgeRpcResultChunkCount)>1);
  for (const [k,v] of Object.entries(f.state)) if (/Chunk\d+$/.test(k)) assert(Buffer.byteLength(v)<=16384);
  f.fault='long-error'; assert.equal(f.start('queryReviewDue',suffix),false);
  assert.equal(f.receipt().error,'BRIDGE_TEST: '+'错'.repeat(9000));
  assert(Number(f.state.bridgeRpcResultChunkCount)>1);
  f.fault='query'; assert.equal(f.start('queryReviewDue',suffix),false);
  assert.equal(f.receipt().errorCode,'BRIDGE_REVIEW_DUE_SCHEMA_MISMATCH'); assert.equal(f.state.bridgeRpcResultChunkCount,'0');
  assert(!Object.keys(f.state).some(k=>/Chunk\d+$/.test(k)));
  for (const invalid of ['&limit=0','&limit=201','&horizonDays=-1','&horizonDays=366','&includeNew=yes']) {
    assert.equal(f.start('queryReviewDue',suffix+invalid),false); assert.equal(f.receipt().errorCode,'BRIDGE_INVALID_PARAMS');
  }
  assert.equal(f.start('queryReviewDue','&noteId=parent&deckId=deck'),false); assert.equal(f.receipt().errorCode,'BRIDGE_ANCHOR_MISMATCH');
  assert.equal(f.counts().save,0);
}
{
  const f=fixture(); f.rejectKey='bridgeRpcStatus';
  assert.equal(f.start('extractComments',valid),false); assert.equal(f.counts().runs,0);
  assert.equal(f.journal.get(f.state.bridgeRpcId).errorCode,'BRIDGE_RESULT_WRITE_FAILED');
}
{
  const f=fixture(); f.rejectKey='bridgeRpcResultId';
  assert.equal(f.start('extractComments',valid),false);
  assert.equal(f.journal.get(f.state.bridgeRpcId).state,'completed');
  assert.equal(f.state.bridgeRpcResultId,undefined);
  delete f.rejectKey; assert.equal(f.offered().length,1); assert(f.run()); assert.equal(f.receipt().state,'completed');
  assert.equal(f.counts().runs,1);
}
{
  const f=fixture(), message='mnknowledgebase?action=queryReviewDue&noteId=anchor&deckId=deck';
  const run=msg=>bridge.runPendingBroadcast({},'marginnote4app://addon/'+msg,f.deps);
  assert.equal(run(message),false);
  Object.assign(f.state,{bridgeRpcId:'rpc-url',bridgeRpcPending:'1',bridgeRpcMessage:message});
  assert.equal(run(message+'&limit=5'),false);
  assert.equal(run(message),true); assert.equal(f.receipt().rpcId,'rpc-url'); assert.equal(f.counts().save,0);
}
for (const [action,suffix,expected,kind] of [
  ['extractComments',valid+'&removeOriginal=true','completed','runs'],
  ['queryReviewDue','&noteId=anchor&deckId=deck','completed','queries'],
  ['extractComments',p+'&indices=2','error','runs'],
  ['queryReviewDue','&noteId=anchor&deckId=deck&limit=0','error','queries']
]) {
  for (const fault of ['rejectKey','ignoreKey']) {
    const f=fixture(); f[fault]='bridgeRpcPending'; f.large=true;
    assert.equal(f.start(action,suffix),false);
    assert.equal(f.state.bridgeRpcPending,'1');
    assert.equal(f.state.bridgeRpcResultId,f.state.bridgeRpcId);
    const original = structuredClone(f.journal.get(f.state.bridgeRpcId));
    assert.equal(original.state,expected);
    const counts = f.counts(), anchor = {...f.state};
    assert.equal(counts[kind],expected === 'completed' ? 1 : 0);
    delete f[fault]; f.writes.length=0; f.readsAfterPendingWrite.length=0;
    assert.equal(f.offered().length,1);
    assert.equal(f.run(),expected === 'completed');
    assert.deepEqual(f.receipt(),original);
    delete anchor.bridgeRpcPending;
    assert.deepEqual(f.state,anchor);
    assert.deepEqual(f.writes,[['bridgeRpcPending',null]]);
    assert.deepEqual(f.counts(),counts);
    assert.deepEqual(f.offered(),[]);
  }
}
{
  const f=fixture(); f.replaceOnResult=true;
  assert.equal(f.start('queryReviewDue','&noteId=anchor&deckId=deck'),false);
  assert.equal(f.state.bridgeRpcId,'next-request');
  assert.equal(f.state.bridgeRpcPending,'1');
}
{
  const parse = bridge.parseBridgeActionMessage;
  const mark = 'mnknowledgebase?action=markExcerptPending';
  const refresh = 'mnknowledgebase?action=refreshSearchCardIndex';
  const target = '&targetNoteId=parent';
  assert.equal(parse(mark+target+'&pending=false&reason=checked&resultMode=terminal').pending,false);
  assert.equal(parse(mark+target+'&pending=1&note=%E5%BE%85%E8%A1%A5').note,'待补');
  assert.equal(parse(mark+target+'&pending=true').initializeRegistry,false);
  for (const value of ['1','true','0','false']) {
    assert.equal(parse(mark+target+'&pending=true&initializeRegistry='+value).initializeRegistry,['1','true'].includes(value));
  }
  assert.equal(parse(refresh+target).noteId,'parent');
  const longTarget = 'a'.repeat(128);
  const longestMarkPrefix = 'marginnote4app://addon/'+mark+'&targetNoteId='+longTarget+
    '&pending=false&resultMode=terminal&reason=';
  const safeHan = Math.floor((2048-longestMarkPrefix.length)/9);
  assert.equal(safeHan,200);
  assert.equal(parse(longestMarkPrefix+encodeURIComponent('摘'.repeat(safeHan))).reason.length,safeHan);
  assert.equal(parse(longestMarkPrefix+encodeURIComponent('摘'.repeat(safeHan+1))),null);
  for (const malformed of [
    mark+target, mark+target+'&pending=yes', mark+target+'&pending=true&initializeRegistry=yes', mark+target+'&pending=true&note=a&reason=b',
    mark+'&noteId=parent&pending=true', mark+target+'&pending=true&allowSummary=true',
    refresh+target+'&action=makeCard', refresh+target+'&focus=true',
    refresh+target+'&resultMode=legacy', refresh+'&id=parent', refresh+target+'&initializeRegistry=true',
  ]) {
    assert.equal(parse(malformed),null);
    const f=fixture();
    Object.assign(f.state,{bridgeRpcId:'invalid-excerpt',bridgeRpcPending:'1',bridgeRpcMessage:malformed});
    assert.equal(f.run(),false);
    assert.equal(f.receipt().errorCode,'BRIDGE_INVALID_PARAMS');
    assert.deepEqual(f.counts(),{runs:0,queries:0,save:0});
  }
  const f=fixture();
  assert.equal(f.start('markExcerptPending','&targetNoteId=anchor&pending=true'),false);
  assert.equal(f.receipt().errorCode,'BRIDGE_ANCHOR_MISMATCH');
}
console.log('Bridge result RPC validation, protected rows, rollback, metadata, UTF-8 chunks, cleanup and replay passed.');
