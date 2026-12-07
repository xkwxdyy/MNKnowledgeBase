'use strict'
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const root=process.env.MNKB_TEST_ROOT || path.join(__dirname,'..'),api=require(resolveRuntimePath('KnowledgeBaseResearchCore.js', root))
const source=fs.readFileSync(path.join(__dirname,'research-core-regression.js'),'utf8')
const ctx=vm.createContext({api,Map,Promise,JSON});vm.runInContext(source.slice(source.indexOf('function harness('),source.indexOf('\nasync function tests()')),ctx)
;(async()=>{
 const h=ctx.harness();const target=h.add('target','命题');let request=0
 const send=(command,payload={})=>h.service.dispatch(h.main,{version:1,requestId:String(++request),command,notebookId:'study',payload})
 async function choose(mode){const pending=await send('setReceiver',{noteId:target.noteId});assert.equal(pending.requiresOCRMode,true);return send('setReceiver',{noteId:target.noteId,receiverChoiceId:pending.receiverChoiceId,ocrMode:mode})}
 const selected=await choose(0);assert.equal(selected.receiver.ocrMode,0);assert.equal(h.saved().receiver.ocrMode,0)
 const original=h.add('raw','定义');original.noteTitle='原始标题';original.tag='定义';original.comments=[{text:'原始内容'}]
 const before=h.calls.length;const result=await h.service.processExcerpt(h.main,original);const calls=h.calls.slice(before)
 assert.equal(result.route,'receiver');assert.equal(result.targetNoteId,'target');assert.equal(result.madeCard,false)
 assert.deepEqual(Array.from(calls,c=>c[0]),['move','convert','refresh'])
 assert.equal(original.noteTitle,'原始标题');assert.equal(original.tag,'定义');assert.deepEqual(original.comments,[{text:'原始内容'}]);assert.equal(original.parentNote.noteId,target.noteId)
 const converted=h.notes.get(result.noteId);assert.equal(converted.noteTitle,'原始标题');assert.deepEqual(converted.comments,original.comments)
 await send('stopReceiver');assert.equal((await send('getState')).receiver.active,false)
 const restored=await choose(0);assert.equal(restored.receiver.active,true);assert.equal(restored.receiver.ocrMode,0)
 for(const mode of [1,2]){await choose(mode);const start=h.calls.length;await h.service.processExcerpt(h.main,h.add('ocr-'+mode));assert(h.calls.slice(start).some(c=>c[0]==='ocr'))}
 const pending=await send('setReceiver',{noteId:target.noteId});await assert.rejects(send('setReceiver',{noteId:target.noteId,receiverChoiceId:pending.receiverChoiceId,ocrMode:3}),/invalid-ocr-mode/)
 const decoder=vm.createContext({console:{log(){}}});vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseResearchCore.js', root),'utf8').replace('return { create: create,', 'return { decodeRequest: decodeRequest, create: create,'),decoder)
 const decoded=decoder.KnowledgeBaseResearchCore.decodeRequest({version:1,requestId:'native',command:'setReceiver',notebookId:'study',payload:{ocrMode:{integerValue(){return 0}}}});assert.equal(decoded.payload.ocrMode,0)
 console.log('No-OCR receiver: mode zero persists/decodes, only move/convert/refresh, original title/comments/tags retained, resume and OCR mode switches passed')
})().catch(e=>{console.error(e);process.exitCode=1})
