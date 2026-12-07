'use strict'
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const root=process.env.MNKB_TEST_ROOT || path.join(__dirname,'..'), Core=require(resolveRuntimePath('KnowledgeBaseResearchCore.js', root))
const source=fs.readFileSync(resolveRuntimePath('utils.js', root),'utf8')
const existing=fs.readFileSync(path.join(__dirname,'research-ocr-recovery-regression.js'),'utf8')
const shared=vm.createContext({vm,fs,path,root,source,Core,JSON,Promise,resolveRuntimePath})
vm.runInContext(existing.slice(existing.indexOf('function fixture()'),existing.indexOf('\n;(async () =>')),shared)
;(async()=>{
 const h=shared.fixture(),calls=[]
 const N=h.context.Network
 for(const [response,reason] of [
  [{statusCode:401,error:'private key'},'authentication'],[{statusCode:429,error:{code:'insufficient_quota'}},'quota'],
  [{statusCode:429,error:'private body'},'rate-limit'],[{error:{code:'model_not_found'}},'model-unavailable'],
  [{statusCode:403,error:'private body'},'access-denied'],[{statusCode:400,error:'private body'},'invalid-request'],
  [{statusCode:503,error:'private body'},'provider-unavailable'],[{},'invalid-response'],[{error:'unknown private body'},'provider-error']
 ]) assert.equal(N.classifyOCRFailure(response),reason)
 h.context.MNConnection.sendRequestDev=async()=>({ok:false,status:401,json:async()=>({error:{message:'private-key private-url private-title'}})})
 h.context.MNConnection.sendRequest=async()=>{throw Error('legacy transport must not discard HTTP status')}
 const result=await N.ChatGPTVision('image','fixture','prompt',false,{attemptDiagnosticTarget:{}})
 assert.equal(result,undefined)
 const failure=h.logs.find(e=>e.message==='ocr.provider-failed')
 assert.equal(failure.detail.reason,'authentication');assert.equal(failure.detail.statusCode,401)
 assert(!JSON.stringify(h.logs).includes('private-'))
 assert.equal(h.logs.find(e=>e.message==='network.finished').detail.success,false)
 const first=h.add('first'),second=h.add('second')
 // Exercise the production core with an explicit failed OCR followed by success.
 let fail=true, types=0
 const deps={load:()=>null,notebookId:()=> 'study',isCurrentWindow:()=>true,sceneActive:()=>true,
 getNote:id=>h.notes.get(id),noteNotebookId:n=>n.notebookId,title:n=>n.title,excerptType:()=> ++types === 1 ? '命题' : '',groupId:()=>'',
 ocr:async()=>{if(fail){fail=false;return false}return true},
 convert:n=>{calls.push(['convert',n.noteId]);return n},syncIndex:n=>calls.push(['index',n.noteId]),refresh:n=>calls.push(['refresh',n.noteId]),log:()=>{}}
 const core=Core.create(deps)
 const failed=await core.processExcerpt(h.instance,first)
 assert.equal(failed.ok,false);assert.equal(failed.reason,'ocr-failed');assert.equal(failed.noteId,'first')
 assert.equal(first.title,'original');assert.equal(calls.length,0,'failed OCR must not convert/index/focus an empty title')
 const retried=await core.processExcerpt(h.instance,first)
 assert.equal(retried.noteType,'命题'); assert.equal(types,1,'retry preserves consumed type tag')
 assert.equal((await core.processExcerpt(h.instance,first)).duplicate,true)
 calls.length=0
 await core.processExcerpt(h.instance,second)
 assert.deepEqual(calls.map(c=>c[0]),['convert','index','refresh'],'failed OCR must not poison subsequent excerpts')
 console.log('OCR failure contract: preserved excerpt, no false success, queue recovery, HTTP classification and redacted existing log passed')
})().catch(e=>{console.error(e);process.exitCode=1})
