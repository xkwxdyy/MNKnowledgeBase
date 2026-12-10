'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { resolveRuntimePath } = require('./support/runtime-paths');
const bridge = require(resolveRuntimePath('KnowledgeBaseBridgeCardCommands.js'));
const message = require(resolveRuntimePath('KnowledgeBaseBridgeActionMessage.js'));
global.KnowledgeBaseSummaryCard = require(resolveRuntimePath('KnowledgeBaseSummaryCard.js'));
global.KnowledgeBaseMergeTransaction = require(resolveRuntimePath('KnowledgeBaseMergeTransaction.js'));
const digest = value => createHash('sha256').update(value).digest('hex');
const header = (text, rich = 'a') => ({type:'HtmlNote',text,html:'<h1>'+text+'</h1>',rtf:{
  base64Encoding:()=>Buffer.from('{\\rtf1 '+rich+'}').toString('base64'),
}});
const make = 'mnknowledgebase?action=makeCard&noteId=NOTE&resultMode=terminal';
const ensure = 'mnknowledgebase?action=ensureTemplateFields&noteId=NOTE&noteType=命题&resultMode=terminal';

function fixture() {
  const values={}, files=new Map(), notes=new Map(), writes=[];
  const control={noteId:'CONTROL',notebookId:'BOOK',options:{[bridge.ADDON_OPTIONS_KEY]:values},
    setAddonValueForKey(value,k) {
      writes.push([k,value]);
      if (f.rejectKey === k && (k !== 'bridgeRpcResultId' || value !== null)) return false;
      if (value === null) delete values[k]; else values[k]=value;
      if (f.replaceKey===k) {
        values.bridgeRpcId='next';
        values.bridgeRpcMessage=make+'&focus=true';
      }
      return true;
    }};
  const note={noteId:'NOTE',notebookId:'BOOK',noteTitle:'原卡',comments:[],childNotes:[],colorIndex:2};
  const donor={noteId:'template',MNComments:[],comments:[header('陈述'),header('证明')]};
  notes.set(control.noteId,control);notes.set(note.noteId,note);
  let sequence=0, runs=0, saves=0;
  const f={note,donor,notes,values,files,writes,counts:()=>({runs,saves})};
  const template={
    types:{命题:{fields:['陈述','证明'],colorIndex:3},定义:{fields:['陈述','证明'],colorIndex:2},
      归类:{fields:['陈述','证明'],colorIndex:0}},
    normalizeFieldName:s=>s, isImportedPlaceholderHeader:row=>row.html?.includes('placeholder'),
    parseNoteComments:item=>({htmlCommentsObjArr:item.comments.map((row,index)=>({text:row.text,index}))}),
    getRawCommentIndicesForManagerIndices:(_item,indices)=>indices,
    requireMakeCardTemplate() { if (f.missingTemplate) throw Object.assign(Error('missing'),{code:'KB_TEMPLATE_MISSING'});return donor; },
    runUndoGroupingWithoutGlobalDBRefresh:fn=>fn(),assertSynchronousMakeAvailable(){},
    ensureLegacyCardTemplate(current) {
      for (const row of donor.comments) if (!current.comments.some(existing=>existing.text===row.text)) current.comments.push({...row});
      runs++;
    },
    makeCard(current, _review, _every, options) {
      runs++;
      if (f.defer) throw Object.assign(Error('wait'),{code:'KB_MAKE_CARD_NOT_READY'});
      if (f.skip) return null;
      options.bridgeEvidence?.prepare(current,f.noteType || '命题',f.preserve?'preserve':'ordered');
      if (f.migrate) {
        const replacement={...current,noteId:'NEW',comments:donor.comments.slice()};
        options.bridgeEvidence.migrate('NOTE','NEW');
        notes.delete('NOTE');
        notes.set('NEW',replacement);
        if (f.physical && !f.badOwner) f.physical.groupNoteId='NEW';
        if (f.physical) replacement.comments.unshift({type:'LinkNote',noteid:'EXCERPT'});
        if (f.laterError) throw new Error('BRIDGE_INDEX_UPDATE_FAILED');
        return replacement;
      }
      if (!f.preserve) current.comments=donor.comments.slice();
      if (f.badRtf) current.comments[1]=header('证明','different bytes');
      if (f.duplicate) current.comments.push(header('证明'));
      return current;
    },
    convertNoteToClassificationNote(current,_direct,linkParent,_prepare,options) {
      assert.equal(linkParent,false);
      options.bridgeEvidence.prepare(current,'归类','ordered');
      current.comments=donor.comments.slice(); runs++; return current;
    },
  };
  global.KnowledgeBaseTemplate=template;
  const deps={
    context:()=>({studySetId:'BOOK',database:'/fixture'}),digest,receiptPath:(_,id)=>id,
    getNote:id=>notes.get(id),wrapNote:n=>n,getTemplate:()=>template,
    getTopic:()=>({notes:[...notes.values()]}),readReceipt:id=>files.get(id)??null,
    writeReceipt:(id,value)=>{
      if (f.failClaim && value.state==='running' || f.failTerminal && value.state!=='running') return false;
      files.set(id,structuredClone(value)); return true;
    },
    saveDatabase:()=>{saves++;return !f.failSave;},logError:()=>{},
  };
  return Object.assign(f,{
    run(raw=make,rpcId='rpc-'+ ++sequence) {
      Object.assign(values,{bridgeRpcId:rpcId,bridgeRpcMessage:raw,bridgeRpcPending:'1'});
      const offered=bridge.queryCardCommandsForNote({},control.noteId,deps);
      const ok=bridge.runCardCommandForNote({},bridge.COMMAND_ID,control.noteId,deps);
      const received=values.bridgeRpcResultId===rpcId && !values.bridgeRpcPending ?
        JSON.parse(values.bridgeRpcResult) : null;
      return {ok,received,offered,rpcId};
    },
    addPhysical() {
      f.physical={noteId:'EXCERPT',notebookId:'BOOK',groupNoteId:'NOTE',docMd5:'book',startPage:1,endPage:1,
        startPos:'a',endPos:'b',excerptText:'quoted',childNotes:[],comments:[]};
      note.comments.push({type:'LinkNote',noteid:'EXCERPT'});notes.set('EXCERPT',f.physical);
    },
  });
}
test('opt-in make and ensure report durable verified fields while old calls retain their receipt shape',()=>{
  const f=fixture();
  let result=f.run();
  assert(result.ok);assert.equal(result.received.resultNoteId,'NOTE');
  assert.equal(result.received.requestDigest,digest(make));assert.equal(result.received.changed,true);
  assert.equal(result.received.fieldVerification.status,'verified');
  assert.equal(f.run(ensure+'&setColor=false').received.changed,false);
  result=f.run(make.replace('&resultMode=terminal',''));
  assert(result.ok);
  assert.equal(result.received,null);
  assert.equal(f.files.get(result.rpcId).requestMessage,undefined);
});
test('preserved fields retain their non-template order and report card-scoped change',()=>{
  const f=fixture(); f.preserve=true; f.noteType='定义'; f.note.comments=f.donor.comments.slice().reverse();
  const result=f.run();
  assert(result.ok);assert.equal(result.received.fieldVerification.noteType,'定义');assert.equal(result.received.changed,false);
  assert.deepEqual(f.note.comments.map(row=>row.text),['证明','陈述']);
});
test('classification without linking the parent checks actual classification fields',()=>{
  const f=fixture(); f.note.colorIndex=0;
  const result=f.run(make+'&linkParentNote=false');
  assert(result.ok);assert.equal(result.received.fieldVerification.noteType,'归类');
});
test('summary opt-in preserves protected absolute slots and scopes certification to existing fields',()=>{
  const f=fixture();
  f.note.summary=true;
  f.note.comments=[{type:'TextNote',text:'marginnote4app://note/A/summary/0'},header('陈述')];
  const before=KnowledgeBaseSummaryCard.snapshot(f.note);
  assert.equal(f.run(ensure).received.errorCode,'BRIDGE_SUMMARY_OPT_IN_REQUIRED');
  const result=f.run(ensure+'&allowSummary=1&repairExistingOnly=1&setColor=0');
  assert(result.ok);assert.equal(result.received.changed,false);
  assert.deepEqual(result.received.fieldVerification,{status:'verified',noteType:'命题',missingFields:['证明']});
  assert.equal(KnowledgeBaseSummaryCard.snapshot(f.note),before);
});
test('migrated logical card verifies its physical owner and can replay after the old ID disappears',()=>{
  const f=fixture();f.migrate=true;f.addPhysical();
  const result=f.run();
  assert(result.ok);assert.equal(result.received.resultNoteId,'NEW');assert.equal(result.received.sourceNoteId,'NOTE');
  assert.equal(f.notes.has('NOTE'),false);
  const replay=f.run(make,result.rpcId);
  assert.equal(replay.offered.length,1);assert.deepEqual(replay.received,result.received);
  assert.deepEqual(f.counts(),{runs:1,saves:1});
  assert.equal(f.run(make+'&focus=1',result.rpcId).offered.length,0);
  const bad=fixture();bad.migrate=true;bad.badOwner=true;bad.addPhysical();
  assert.equal(bad.run().received.resultNoteId,null);
});
test('migration evidence distinguishes a later error from an unexecuted mutation',()=>{
  const f=fixture();f.migrate=true;f.laterError=true;
  const receipt=f.run().received;
  assert.equal(receipt.errorCode,'BRIDGE_INDEX_UPDATE_FAILED');
  assert.equal(receipt.resultNoteId,null);
  assert.equal(receipt.observedResultNoteId,'NEW');assert.equal(receipt.changed,null);
});
for (const [fault,status,error] of [
  ['badRtf','error','BRIDGE_TEMPLATE_FIELDS_UNVERIFIED'],
  ['duplicate','error','BRIDGE_TEMPLATE_FIELDS_UNVERIFIED'],
  ['missingTemplate','error','KB_TEMPLATE_MISSING'],
  ['failSave','error','BRIDGE_DATABASE_SAVE_FAILED'],
  ['skip','skipped',null],
  ['defer','deferred','KB_MAKE_CARD_NOT_READY'],
]) test(fault+' has a stable, replayable terminal receipt',()=>{
  const f=fixture();f[fault]=true;
  const result=f.run();
  assert.equal(result.ok,false);assert.equal(result.received.state,status);assert.equal(result.received.errorCode,error);
  if (fault==='badRtf') assert.equal(result.received.resultNoteId,'NOTE');
  assert.deepEqual(f.run(make,result.rpcId).received,result.received);
  assert.equal(f.counts().runs,1);
});
test('a failed claim or terminal write keeps pending and reports transmission failure',()=>{
  for (const fault of ['failClaim','failTerminal']) {
    const f=fixture();f[fault]=true;
    assert.equal(f.run().received,null);
    assert.equal(f.values.bridgeRpcPending,'1');
    assert.equal(f.values.bridgeRpcError,'BRIDGE_RECEIPT_UNVERIFIED');
    assert.equal(f.counts().runs,fault==='failClaim'?0:1);
  }
});
test('half-publication resumes the original terminal receipt, including incomplete acknowledgement',()=>{
  for (const key of ['bridgeRpcResultId','bridgeRpcPending']) {
    const f=fixture();f.rejectKey=key;
    const result=f.run();
    assert.equal(result.received,null);
    delete f.rejectKey;
    assert(f.run(make,result.rpcId).ok);
    assert.deepEqual(f.counts(),{runs:1,saves:1});
  }
  const f=fixture();f.replaceKey='bridgeRpcResult';
  assert.equal(f.run().received,null);
  assert.equal(f.values.bridgeRpcId,'next');assert.equal(f.values.bridgeRpcPending,'1');
  assert.equal(f.values.bridgeRpcResultId,undefined);
});
test('reserved terminal-mode syntax cannot fall through to direct broadcast',()=>{
  for (const suffix of ['&resultMode','&resultMode=','&resultMode=bad','&%72esultMode=terminal','&resultMode=terminal&resultMode=']) {
    const raw='marginnote4app://addon/mnknowledgebase?action=makeCard'+suffix;
    assert.equal(message.terminalAction(raw),'makeCard');
  }
  assert.equal(message.terminalAction('mnknowledgebase?%61ction=mergeSingleExcerpt'),'mergeSingleExcerpt');
  assert.equal(message.terminalAction('mnknowledgebase?action=makeCard'),null);
  assert.equal(message.parse(make+'&setColor=0'),null);
});
