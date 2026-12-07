'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('./support/integration-fs.js');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../../mntoolbar/mntoolbar/xdyy_custom_actions_registry.js'), 'utf8');
const utils = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');
function between(input, start, end) {
 const i=input.indexOf(start), j=input.indexOf(end,i);assert(i>=0&&j>i);return input.slice(i,j);
}
async function run(notes, available=true, service=null) {
 const queued=[], ordinary=[], hud=[], actions={};
 const ctx={Number, String, Boolean, KnowledgeBaseTemplate:{types:{'定义':{colorIndex:2}}},
  KnowledgeBaseNetwork:{queueDefinitionConcept:service?n=>service.queueDefinitionConcept(n):available?n=>{queued.push(n.noteId);return true;}:undefined,OCRToTitle:n=>{ordinary.push(n.noteId);return true;}},
  MNUtil:{showHUD:message=>hud.push(message)},global:{registerCustomAction:(name,fn)=>actions[name]=fn},
  _xdyy_getSafeFocusNotesFromContext:context=>context.focusNotes,
  _xdyy_canRunKnowledgeBaseOCR:()=>true,_xdyy_getNoteIdSafe:note=>note.noteId,
  _xdyy_directOCRManualOptions:()=>({}),_xdyy_enqueueTitleOCRRequest:async request=>{for(const entry of request.entries)await request.worker(entry.note);return true;}};
 vm.createContext(ctx);
 vm.runInContext(between(source,'  async function _xdyy_runTitleOCRForFocusNotes','\n  function _xdyy_isSameNoteSafe')+
  between(source,'  global.registerCustomAction("ocrMode1NoTranslationReplaceTitle"','\n  global.registerCustomAction("ocrMode1NoTranslationAddToFirstHeaderLink"'),ctx);
 await actions.ocrMode1NoTranslationReplaceTitle({focusNotes:notes});return {queued,ordinary,hud};
}
(async()=>{
 assert.deepEqual(await run([{noteId:'definition',colorIndex:2}]),{queued:['definition'],ordinary:[],hud:[]});
 assert.deepEqual(await run([{noteId:'ordinary',colorIndex:1},{noteId:'definition',colorIndex:2}]),{queued:['definition'],ordinary:['ordinary'],hud:[]});
 assert.deepEqual(await run([{noteId:'definition',colorIndex:2}],false),{queued:[],ordinary:[],hud:[]});
 const received=[];const ctx={KnowledgeBaseTemplate:{types:{'定义':{colorIndex:2}}},KnowledgeBaseDefinitionConcept:{getRuntime:()=>({enqueue:note=>{received.push(note.noteId);return true;}})}};
 vm.createContext(ctx);vm.runInContext('this.Service=class Service {'+between(utils,'  static isDefinitionConceptNote','  static async OCRToTitle')+'}',ctx);
 assert.equal(ctx.Service.queueDefinitionConcept({noteId:'D',colorIndex:2}),true);assert.equal(ctx.Service.queueDefinitionConcept({noteId:'P',colorIndex:1}),false);assert.deepEqual(received,['D']);
 const timers=[], presented=[], notes=[{noteId:'D1',colorIndex:2,title:'original',noteTitle:'original',comments:[]},{noteId:'D2',colorIndex:2,title:'original',noteTitle:'original',comments:[]}];
 let inUndo=false;
 const manager=require(resolveRuntimePath('KnowledgeBaseDefinitionConcept.js')).create({
  capture:()=>({text:'Definition: A compact operator maps bounded sets to relatively compact sets.'}),getNote:id=>notes.find(n=>n.noteId===id),
  delay:ms=>new Promise(resolve=>timers.push({ms,resolve})),request:async()=>'{"titles":[{"zh":"紧算子","en":"compact operator"}]}',save(){},
  apply:async fn=>{inUndo=true;fn();inUndo=false;},setTitle:(note,title)=>{note.title=note.noteTitle=title;},
  present:async(note,context,window,focus)=>{assert.equal(inUndo,false);assert(notes.every(n=>n.title==='紧算子; compact operator'));presented.push({id:note.noteId,focus});},
 });
 ctx.KnowledgeBaseDefinitionConcept.getRuntime=()=>manager;
 assert.deepEqual(await run(notes,true,ctx.Service),{queued:[],ordinary:[],hud:[]});
 assert.equal(presented.length,0,'queue acceptance must not refresh before recognition completes');
 timers.filter(t=>t.ms===0).forEach(t=>t.resolve());for(let i=0;i<100;i++)await Promise.resolve();
 assert.deepEqual(presented,[{id:'D2',focus:false}],'the actual Toolbar action must refresh the completed definition batch once');
 console.log('Actual Toolbar OCR action: definitions queued silently, completed definition batch refreshed once, mixed selection partitioned, ordinary OCR preserved, unavailable service never writes full text');
})().catch(error=>{console.error(error);process.exitCode=1;});
