'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(resolveRuntimePath('knowledgebaseWebController.js'),'utf8');
const marker='knowledgebaseWebController.prototype.pinSearchCardToPinner = ',start=source.indexOf(marker),end=source.indexOf('knowledgebaseWebController.prototype.executeAction',start);assert(start>=0&&end>start,'confirmed Pin helper is present');
function fixture(api){
 function Controller(){};const context=vm.createContext({knowledgebaseWebController:Controller,MNUtil:{currentWindow:'W'},KnowledgeBaseUtils:{addErrorLog(){}},mnpinnerPublicApi:api});vm.runInContext(source.slice(start,end),context);
 const c=new Controller();Object.assign(c,{view:{hidden:false},webView:{},currentHTMLType:'search'});return{c,context};
}
(async()=>{
 const calls=[],api={cardPinResultProtocol:1,async call(action,params,context){calls.push({action,params,context});return{ok:true,code:'PIN_ADDED',pinAdded:true,noteId:params.id,nodeId:params.nodeId||'saved',position:'bottom'};}};
 const h=fixture(api);assert.equal((await h.c.pinSearchCardToPinner('CARD')).success,true);assert.equal(calls[0].action,'pinToCurrentNode');assert(!Object.hasOwn(calls[0].params,'position'),'Pinner owns the insertion setting');assert(calls[0].context.isCurrent());
 const legacy=await h.c.pinSearchCardToPinner('CARD',{nodeId:'focus'});assert.equal(legacy.success,true);assert.equal(calls.at(-1).params.nodeId,'focus');
 for(const value of [null,{call(){throw Error('must not call old API');}}])assert.equal((await fixture(value).c.pinSearchCardToPinner('CARD')).success,false);
 for(const result of [{ok:true,code:'OK'},{ok:false,code:'PIN_NOT_SAVED'},{ok:true,pinAdded:true,noteId:'OTHER',nodeId:'saved'}]){
  const t=fixture({cardPinResultProtocol:1,call:async()=>result});assert.equal((await t.c.pinSearchCardToPinner('CARD')).success,false);
 }
 const repeated=fixture({cardPinResultProtocol:1,call:async()=>({ok:true,alreadyExists:true,noteId:'CARD',nodeId:'saved'})});assert.equal((await repeated.c.pinSearchCardToPinner('CARD')).success,true);
 let resume,writes=0;const pending=fixture({cardPinResultProtocol:1,call:(_a,p,ctx)=>new Promise(resolve=>{resume=()=>{if(ctx.isCurrent())writes++;resolve({ok:true,pinAdded:true,noteId:p.id,nodeId:'saved'});};})});
 const op=pending.c.pinSearchCardToPinner('CARD');pending.c.webView={};resume();assert.equal((await op).success,false);assert.equal(writes,0,'a replaced page must not commit a pending Pin');
 // Run the real HTML action switch branches, retaining their existing receipt state.
 const from=source.indexOf('case "pinCard":'),to=source.indexOf('case "pinTextCommentToPinner":',from);const branches=source.slice(from,to);assert(!branches.includes('postNotification'));assert(!branches.includes('position=top'));
 for(const action of ['pinCard','pinToCurrentNode'])for(const success of [true,false]){
  const ctx=vm.createContext({controller:{pinSearchCardToPinner:async()=>({success,message:'not saved'})},MNUtil:{showHUD(){}},action});
  const result=await vm.runInContext('(async function(){let success=false,sidebarFailure="",sidebarReceipt={};const targetNoteId="CARD";switch(action){'+branches+'}return {success,sidebarFailure};}).call(controller)',ctx);
  assert.equal(result.success,success);if(!success)assert.equal(result.sidebarFailure,'not saved');
 }
 console.log('PASS HTML card Pin: confirmed receipt, shared ordering, legacy target, missing/old API, stale pages and real action success/failure branches');
})().catch(e=>{console.error(e);process.exitCode=1;});
