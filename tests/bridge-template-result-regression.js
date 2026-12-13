'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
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
        const replacement={...current,noteId:'NEW',comments:[
          ...current.comments.filter(row=>row.type==='LinkNote'),...donor.comments,
        ]};
        options.bridgeEvidence.migrate('NOTE','NEW');
        const siblings=[...notes];
        notes.clear();
        for (const [id,card] of siblings) {
          if (id==='NOTE') notes.set('NEW',replacement);
          else notes.set(id,card);
        }
        if (f.physical && !f.badOwner) f.physical.groupNoteId='NEW';
        if (f.postResolvedOwner) f.physical.realGroupNoteIdForTopicId=()=>f.postResolvedOwner;
        if (f.laterError) throw new Error('BRIDGE_INDEX_UPDATE_FAILED');
        return replacement;
      }
      if (!f.preserve) current.comments=donor.comments.slice();
      if (f.badRtf) current.comments[1]=header('证明','different bytes');
      if (f.duplicate) current.comments.push(header('证明'));
      return current;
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
    saveDatabase:()=>{saves++;f.onSave?.();return !f.failSave;},logError:()=>{},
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
    template,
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
test('production preservation branches reject replacing a legal old RTF with current template bytes',()=>{
  const utils=fs.readFileSync(resolveRuntimePath('utils.js'),'utf8');
  const start=utils.indexOf('  static getExistingDefinitionPropositionParent(');
  const end=utils.indexOf('  static templateMergedCardMake(',start);
  assert(start >= 0 && end > start);
  const policyStart=utils.indexOf('  static getMakeCardReviewPolicy(');
  const policyEnd=utils.indexOf('\n  /** Recursive review',policyStart);
  const enqueueStart=utils.indexOf('  static enqueueMakeCardReview(note,',policyEnd);
  const enqueueEnd=utils.indexOf('\n  static getConfiguredReference',enqueueStart);
  assert(policyStart>=0 && policyEnd>policyStart && enqueueStart>policyEnd && enqueueEnd>enqueueStart);
  const production=vm.runInNewContext('class Card {\n'+utils.slice(policyStart,policyEnd)+utils.slice(enqueueStart,enqueueEnd)+utils.slice(start,end)+'\n}; Card', {MNUtil:{_undoGroupingDepth:1}});
  for (const branch of ['legacy','definition']) for (const corrupt of [false,true]) {
    const f=fixture();
    const prior=header('陈述','older legal style');
    f.note.comments=[header('证明','other legal style'),prior];
    f.note.title='【定义】原卡';
    f.note.kind='定义';
    const parent={noteId:'PARENT',notebookId:'BOOK',kind:'命题',title:'【命题】父卡',comments:[],childNotes:[f.note]};
    if (branch==='definition') {
      f.note.parentNote=parent;
      f.notes.set(parent.noteId,parent);
    }
    function replaceOldHeader(note) {
      if (corrupt) note.comments[note.comments.indexOf(prior)]=f.donor.comments[0];
    }
    Object.assign(f.template,{
      makeCard:production.makeCard,
      getMakeCardReviewPolicy:production.getMakeCardReviewPolicy,
      enqueueMakeCardReview:production.enqueueMakeCardReview,
      getExistingDefinitionPropositionParent:production.getExistingDefinitionPropositionParent,
      updateExistingDefinitionUnderProposition:production.updateExistingDefinitionUnderProposition,
      withImportedTemplateRepair:()=>({handled:false}),shouldAutoAddToReview:()=>false,
      checkExcerptShellLocation(){},assertMakeCardTemplateAvailable(){},
      _beginMakeCardPerf:()=>({}),_finishMakeCardPerf(){},_recordMakeCardPerf(){},_makeCardPerfNow:()=>0,
      getQuickReadingMakeCardPolicy:()=>({mode:'full'}),getNoteType:note=>note.kind,
      isIntermediateKnowledge:()=>false,isOldTemplateCard:()=>branch==='legacy',hasCompleteMakeCardFields:()=>false,
      refreshNotes(){},sanitizeNoteCommentsForMake(){},renewNote:note=>note,templateMergedCardMake(){},
      mergeTemplateAndAutoMoveNoteContent:replaceOldHeader,
      queueIntermediateKnowledgeCompletion(){},syncFinalMakeCardIndex(){},completeIntermediateKnowledge(){},
      shouldSuppressQuickReadingDefinitionIndexHUD:()=>false,
      findFieldObjectByNormalizedName:()=>true,createDefinitionChildTitle:()=>f.note.title,
      splitTitleLinkWords:text=>[text],
      noteTypeCache:new Map(),classificationParentCache:new Map(),
      upsertNoteNativeLinkInField(note){ replaceOldHeader(note); return {}; },upsertNoteInlineLinkInField:()=>({}),
    });
    const {received,ok}=f.run();
    assert.equal(ok,!corrupt,`${branch} ${corrupt}: ${JSON.stringify(received)}`);
    assert.equal(received.fieldVerification.status,corrupt?'failed':'verified');
    assert.equal(received.fieldVerification.noteType,'定义');
  }
});
test('physical links with pre-write conflicts or unknown ownership never enter the make executor',()=>{
  for (const [direct,resolved] of [['OTHER','OTHER'],['NOTE','OTHER'],['','']]) {
    const f=fixture();f.migrate=true;f.addPhysical();
    f.physical.groupNoteId=direct;
    f.physical.realGroupNoteIdForTopicId=()=>resolved;
    const {received}=f.run();
    assert.equal(received.errorCode,'BRIDGE_RESULT_UNVERIFIED');
    assert.equal(received.physicalNoteId,'EXCERPT');
    assert.equal(received.expectedOwnerNoteId,'NOTE');
    assert.equal(received.physicalVerificationPhase,'before');
    assert.deepEqual(f.counts(),{runs:0,saves:0});
  }
});
test('a conflicting resolved owner after migration is reported even when the direct owner is correct',()=>{
  for (const afterSave of [false,true]) {
    const f=fixture();f.migrate=true;f.addPhysical();
    if (afterSave) f.onSave=()=>{f.physical.realGroupNoteIdForTopicId=()=> 'THIRD';};
    else f.postResolvedOwner='THIRD';
    const {received}=f.run();
    assert.equal(received.errorCode,'BRIDGE_RESULT_UNVERIFIED');
    assert.equal(received.physicalNoteId,'EXCERPT');
    assert.equal(received.expectedOwnerNoteId,'NEW');
    assert.equal(received.physicalVerificationPhase,'after');
    assert.equal(received.resultNoteId,null);
    assert.equal(f.counts().saves,Number(afterSave));
  }
});
test('ordinary native association is not required to become an owned excerpt on migration',()=>{
  const f=fixture();f.migrate=true;
  f.notes.set('REFERENCE',{noteId:'REFERENCE',notebookId:'BOOK',comments:[],childNotes:[]});
  f.note.comments.push({type:'LinkNote',noteid:'REFERENCE'});
  assert.equal(f.run().received.resultNoteId,'NEW');
  assert.equal(f.notes.get('NEW').comments[0].noteid,'REFERENCE');
});
test('preserved fields retain their non-template order and report card-scoped change',()=>{
  const f=fixture(); f.preserve=true; f.noteType='定义'; f.note.comments=f.donor.comments.slice().reverse();
  const result=f.run();
  assert(result.ok);assert.equal(result.received.fieldVerification.noteType,'定义');assert.equal(result.received.changed,false);
  assert.deepEqual(f.note.comments.map(row=>row.text),['证明','陈述']);
});
test('the production classification branch verifies its own template and preserves existing headers',()=>{
  const utils=fs.readFileSync(resolveRuntimePath('utils.js'),'utf8');
  const start=utils.indexOf('  static convertNoteToClassificationNote(');
  const end=utils.indexOf('\n  /**',start);
  assert(start >= 0 && end > start);
  const policyStart=utils.indexOf('  static getMakeCardReviewPolicy(');
  const policyEnd=utils.indexOf('\n  /** Recursive review',policyStart);
  const enqueueStart=utils.indexOf('  static enqueueMakeCardReview(note,',policyEnd);
  const enqueueEnd=utils.indexOf('\n  static getConfiguredReference',enqueueStart);
  assert(policyStart>=0 && policyEnd>policyStart && enqueueStart>policyEnd && enqueueEnd>enqueueStart);
  const production=vm.runInNewContext('class Card {\n'+utils.slice(policyStart,policyEnd)+utils.slice(enqueueStart,enqueueEnd)+utils.slice(start,end)+'\n}; Card', {MNUtil:{_undoGroupingDepth:1}});
  for (const hasFields of [false,true]) for (const corrupt of [false,true]) {
    const f=fixture();f.note.colorIndex=0;
    if (hasFields) f.note.comments=[header('证明','previous style'),header('陈述','previous style')];
    Object.assign(f.template,{
      convertNoteToClassificationNote:production.convertNoteToClassificationNote,
      _resolveClassificationConversionTarget:note=>note,_hasClassificationTemplate:()=>hasFields,
      isClassificationNote:()=>hasFields,
      _maintainClassificationNote(note, linkParent) {
        assert.equal(linkParent,false);
        if (corrupt) note.comments[0]=f.donor.comments[1];
        return note;
      },
      _prepareClassificationConversion:note=>({note}),
      _finishClassificationConversion({note}, _title, linkParent) {
        assert.equal(linkParent,false);
        note.comments=f.donor.comments.slice();
        if (corrupt) note.comments[0]=header('陈述','incorrect new field');
        return note;
      },
    });
    const {ok,received}=f.run(make+'&linkParentNote=false');
    assert.equal(ok,!corrupt,`${hasFields} ${corrupt}: ${JSON.stringify(received)}`);
    assert.equal(received.fieldVerification.noteType,'归类');
    assert.equal(received.fieldVerification.status,corrupt?'failed':'verified');
  }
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
