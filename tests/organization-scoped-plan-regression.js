'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const Core=require(resolveRuntimePath('KnowledgeBasePlanCore.js')),copy=v=>JSON.parse(JSON.stringify(v));
const source=fs.readFileSync(resolveRuntimePath('KnowledgeBaseScopedPlan.js'),'utf8'); let checks=0;
function fixture(options={}) {
 const window={},owner={window},files=new Map(),calls=[],nodes=new Map();
 for(const id of ['ROOT','A','B','C']) nodes.set(id,{noteId:id,notebookId:'STUDY',noteTitle:id,parentNote:null,childNotes:[],comments:[{type:'TextNote',text:'body-'+id}],excerptPic:id==='C'?'image-C':null});
 function attach(p,id){const n=nodes.get(id);if(n.parentNote)n.parentNote.childNotes=n.parentNote.childNotes.filter(v=>v!==n);n.parentNote=nodes.get(p);n.parentNote.childNotes.push(n);}
 attach('ROOT','A');attach('ROOT','B');attach('A','C');
 for(const n of nodes.values())n.addChild=child=>{calls.push(['move',child.noteId,n.noteId]);if(!options.failMove)attach(n.noteId,child.noteId);};
 function capture(owner,id){const n=nodes.get(id);if(!n||n.notebookId!==c.MNUtil.currentNotebookId)throw Error('wrong-study');return {id,parentId:n.parentNote?n.parentNote.noteId:null,children:n.childNotes.map(v=>v.noteId),title:n.noteTitle,editable:!n.originNoteId};}
 const c=vm.createContext({console,Map,Set,Promise,KnowledgeBasePlanCore:Core,KnowledgeBasePlanDigest:{sha256:s=>crypto.createHash('sha256').update(s).digest('hex')},
  KnowledgeBasePlanRuntime:{captureLocalCard:capture,paths:()=>({directory:'/db/org'}),readJSON:p=>copy(files.get(p)||null),writeJSON(p,v){if(options.failStorage)throw Error('write-failed');files.set(p,copy(v));},sourceMembership:()=>new Map([['C',['intermediate']]]),snapshot(){throw Error('full-inventory-forbidden');}},
  MNUtil:{currentWindow:window,currentNotebookId:'STUDY',dbFolder:'/db',getNoteById:id=>nodes.get(id),undoGrouping(fn){calls.push(['group']);fn();},delay:async()=>{await new Promise(r=>setImmediate(r));}},MNNote:{new:n=>n},Application:{sharedInstance:()=>({refreshAfterDBChanged(){if(options.refreshFailure)throw Error('refresh-failed');}})}});
 owner.refreshSearchCardIndex=async(id,opts)=>{calls.push(['index',id,opts]);if(options.indexFailure)return {success:false};return {success:true};};
 const localRuntime=c.KnowledgeBasePlanRuntime;
 vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBasePlanRuntime.js'),'utf8'),c);
 Object.assign(c.KnowledgeBasePlanRuntime,localRuntime);
 vm.runInContext(source,c);const api=c.KnowledgeBaseScopedPlan;
 const plan={schema:'mnkb.scoped-plan.v1',requestId:'scope-1',relationMode:'preserve-fields',indexSources:['intermediate'],operations:[{op:'move',noteId:'C',expectedTitle:'C',targetParentId:'B',expectedTargetTitle:'B'},{op:'rename',noteId:'C',expectedTitle:'C',title:'Measure space'}]};
 return {c,api,owner,nodes,files,calls,plan,capture};
}
(async()=>{
 {
  const h=fixture(),p=h.api.preview(h.owner,h.plan);assert.equal(p.cardCount,4);assert.match(h.api.describe(p),/原父级：A/);assert.equal(h.calls.length,0);
  const result=await h.api.apply(h.owner,h.plan,p);assert.equal(result.status,'complete');assert.equal(result.index.status,'complete');assert.equal(h.nodes.get('C').parentNote.noteId,'B');assert.equal(h.nodes.get('C').noteTitle,'Measure space');assert.equal(h.nodes.get('C').excerptPic,'image-C');assert.equal(h.nodes.get('C').comments[0].text,'body-C');assert.equal(h.nodes.get('A').childNotes.length,0);assert.equal(h.nodes.get('B').childNotes[0].noteId,'C');assert.equal(h.calls.filter(r=>r[0]==='group').length,1);
  const count=h.calls.length;assert.equal((await h.api.apply(h.owner,h.plan,p)).replayed,true);assert.equal(h.calls.length,count);assert.equal(h.api.preview(h.owner,h.plan).replayed,true);assert.equal(h.owner._searchMutationInFlight,false);assert.ok([...h.files.keys()].some(k=>k.endsWith('.before.json')));checks++;
 }
 for(const change of [h=>h.nodes.get('C').noteTitle='changed',h=>h.nodes.get('B').noteTitle='changed',h=>h.nodes.get('A').childNotes=[],h=>h.api.invalidate(h.owner),h=>h.c.MNUtil.dbFolder='/other',h=>h.c.MNUtil.currentNotebookId='OTHER',h=>h.c.MNUtil.currentWindow={}]){
  const h=fixture(),p=h.api.preview(h.owner,h.plan);change(h);await assert.rejects(()=>h.api.apply(h.owner,h.plan,p),/changed|unavailable/);assert.equal(h.calls.length,0);checks++;
 }
 for(const change of [h=>h.nodes.get('C').comments.push({text:'changed'}),h=>h.nodes.get('C').excerptPic='changed',h=>h.nodes.get('B').comments.push({type:'LinkNote',noteid:'GONE'})]){
  const h=fixture(),p=h.api.preview(h.owner,h.plan);change(h);const result=await h.api.apply(h.owner,h.plan,p);assert.equal(result.status,'complete');assert.equal(h.nodes.get('C').parentNote.noteId,'B');checks++;
 }
 {
  const h=fixture({refreshFailure:true}),p=h.api.preview(h.owner,h.plan);
  const r=await h.api.apply(h.owner,h.plan,p);
  assert.equal(r.status,'complete');assert.equal(r.requiresUndo,false);assert.match(r.refreshError,/refresh-failed/);
  assert.equal(r.index.status,'complete');assert.equal(h.nodes.get('C').noteTitle,'Measure space');
  const count=h.calls.length;const replay=await h.api.apply(h.owner,h.plan,p);
  assert.equal(replay.replayed,true);assert.equal(replay.refreshError,r.refreshError);assert.equal(h.calls.length,count);checks++;
 }
 for(const options of [{indexFailure:true}]){
  const h=fixture(options),p=h.api.preview(h.owner,h.plan),r=await h.api.apply(h.owner,h.plan,p);assert.equal(r.status,'complete');assert.equal(r.index.status,'failed');const count=h.calls.length;await h.api.apply(h.owner,h.plan,p);assert.equal(h.calls.length,count);assert.equal(h.owner._searchMutationInFlight,false);checks++;
 }
 {
  const h=fixture(),p=h.api.preview(h.owner,h.plan);let late;
  h.c.MNUtil.undoGrouping=fn=>{late=fn;};
  await assert.rejects(()=>h.api.apply(h.owner,h.plan,p),/not-synchronous/);
  late();assert.equal(h.nodes.get('C').noteTitle,'C');assert.equal(h.nodes.get('C').parentNote.noteId,'A');
  assert.equal(h.files.get('/db/org/scoped/scope-1.json').nativeAttempted,false);checks++;
 }
 {
  const h=fixture(),p=h.api.preview(h.owner,h.plan);
  h.c.MNUtil.undoGrouping=fn=>{fn();fn();};
  const r=await h.api.apply(h.owner,h.plan,p);assert.equal(r.status,'complete');assert.equal(r.completed.length,2);
  assert.equal(h.calls.filter(row=>row[0]==='move').length,1);checks++;
 }
 {
  const h=fixture({failMove:true}),p=h.api.preview(h.owner,h.plan);await assert.rejects(()=>h.api.apply(h.owner,h.plan,p),/result-mismatch/);assert.equal(h.files.get('/db/org/scoped/scope-1.json').requiresUndo,true);await assert.rejects(()=>h.api.apply(h.owner,h.plan,p),/requires-inspection/);assert.equal(h.owner._searchMutationInFlight,false);checks++;
 }
 {
  const h=fixture({failStorage:true}),p=h.api.preview(h.owner,h.plan);await assert.rejects(()=>h.api.apply(h.owner,h.plan,p),/write-failed/);assert.equal(h.calls.length,0);assert.equal(h.owner._searchMutationInFlight,false);checks++;
 }
 for(const mutate of [p=>p.operations.push(...p.operations),p=>p.operations[0].targetParentId='C',p=>p.operations[0].expectedTitle='wrong',p=>p.operations[0].expectedTargetTitle='wrong',p=>p.operations[1].title='bad\ud835',p=>p.relationMode='auto-sync',p=>p.indexSources=['unknown']]){
  const h=fixture();mutate(h.plan);assert.throws(()=>h.api.preview(h.owner,h.plan));assert.equal(h.calls.length,0);checks++;
 }
 {
  const h=fixture();h.plan.operations=[{op:'move',noteId:'A',expectedTitle:'A',targetParentId:'B',expectedTargetTitle:'B'},{op:'move',noteId:'B',expectedTitle:'B',targetParentId:'A',expectedTargetTitle:'A'}];assert.throws(()=>h.api.preview(h.owner,h.plan),/cycle/);checks++;
 }
 {
  const h=fixture();h.nodes.get('C').originNoteId='SOURCE';assert.throws(()=>h.api.preview(h.owner,h.plan),/protected/);checks++;
 }
 assert.ok(!/currentNotebook\b|NativeReferences|savedb\(|exportNotebook/.test(source.replace(/^\/\*[^]*?\*\//,'')));
 console.log('Scoped plans: '+checks+' checks passed (structure-only reads, preview, staleness, cycle, failure, replay, undo and index isolation).');
})().catch(e=>{console.error(e);process.exitCode=1;});
