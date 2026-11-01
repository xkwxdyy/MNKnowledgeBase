'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../knowledgebaseWebController.js'), 'utf8');
const start = source.indexOf('knowledgebaseWebController.prototype.runCommentManagerJavaScript =');
const end = source.indexOf('knowledgebaseWebController.prototype.loadCommentManagerHTML =', start);
const timers = [];
const context = vm.createContext({knowledgebaseWebController: function () {},
  NSTimer: {scheduledTimerWithTimeInterval(seconds, repeat, callback) {
    const timer = {seconds, repeat, callback, invalidated:false, invalidate() {this.invalidated=true;}};
    timers.push(timer); return timer;
  }},
  MNUtil: {isNSNull: value => value == null, delay: async () => {}},
  KnowledgeBaseUtils: {log() {}},
});
vm.runInContext(source.slice(start, end), context);
const proto = context.knowledgebaseWebController.prototype;
function controller() {
  const c = Object.create(proto);
  Object.assign(c, {currentHTMLType:'comment-manager',webViewLoaded:true,
    webView:{window:{},loading:false},view:{hidden:false,layer:{opacity:0}},closeButton:{enabled:false},
    clearCommentRefreshCoordinator() {this.cleared=true;},
    setCommentManagerAutoRefreshEnabled(value) {this.autoRefresh=value;},hide() {this.hiddenNormally=true;this.view.hidden=true;},
  });
  return c;
}
(async()=>{
  let c=controller(), late;
  c.webView.evaluateJavaScript=(_script, callback)=>{late=callback;};
  const waiting=c.runCommentManagerJavaScript('1');
  assert.equal(timers.at(-1).seconds,3);timers.at(-1).callback();
  await assert.rejects(waiting,/响应超时/);late(true);assert(timers.at(-1).invalidated);
  c.webView.evaluateJavaScript=(_s,cb)=>cb(JSON.stringify({ok:true,value:{accepted:true}}));
  assert.equal((await c.runCommentManagerJavaScript('1')).accepted,true);assert(timers.at(-1).invalidated);
  c.webView.evaluateJavaScript=(script,cb)=>cb(vm.runInNewContext(script));
  assert.equal((await c.runCommentManagerJavaScript('({accepted:true})')).accepted,true);
  await assert.rejects(c.runCommentManagerJavaScript('missingFunction()'),/missingFunction/);
  c.webView.evaluateJavaScript=(_s,cb)=>cb(undefined);
  await assert.rejects(c.runCommentManagerJavaScript('1'),/有效回执/);
  c.webView.evaluateJavaScript=()=>{throw Error('process unavailable');};
  await assert.rejects(c.runCommentManagerJavaScript('1'),/process unavailable/);
  for (const reason of ['mutation-pending','draft-confirmation']) {
    c=controller();c.runCommentManagerJavaScript=async()=>({closed:false,reason});
    await c.closeCommentManagerFromNative();assert.equal(c.view.hidden,false,reason);
  }
  c=controller();c.runCommentManagerJavaScript=async()=>({closed:true,reason:'submitted'});
  await c.closeCommentManagerFromNative();assert.equal(c.hiddenNormally,true,'native close completes without another URL round trip');
  for (const response of [null,{}, {closed:false,reason:'bridge-unavailable'}]) {
    c=controller();c.runCommentManagerJavaScript=async()=>response;
    await c.closeCommentManagerFromNative();assert.equal(c.view.hidden,true);assert.equal(c.webViewLoaded,false);assert.equal(c.closeButton.enabled,true);
  }
  c=controller();c.webView.evaluateJavaScript=()=>{};
  const closing=c.closeCommentManagerFromNative();assert.equal(timers.at(-1).seconds,1.5);timers.at(-1).callback();await closing;
  assert.equal(c.view.hidden,true);assert.equal(c.autoRefresh,false);assert.equal(c.onAnimate,false);
  c=controller();let probes=0,reloads=0;
  c.runCommentManagerJavaScript=async()=>++probes>1;
  c.loadCommentManagerHTML=options=>{assert.equal(options.force,true);reloads++;c.webViewLoaded=true;};
  await c.ensureCommentManagerReady();assert.equal(reloads,1);assert.equal(probes,2);
  c=controller();c.webViewLoaded=false;c.webView.loading=true;
  c.loadCommentManagerHTML=()=>{throw Error('must not cancel an active initial load');};
  await assert.rejects(c.ensureCommentManagerReady(),/加载超时/);
  c=controller();c.webViewLoaded=false;c._commentPageLoadFailed=true;
  c.runCommentManagerJavaScript=async()=>true;
  c.loadCommentManagerHTML=()=>{throw Error('responsive hidden page must retain drafts');};
  await c.ensureCommentManagerReady();assert.equal(c.webViewLoaded,true);assert.equal(c._commentPageLoadFailed,false);
  // Snapshot transfer must acknowledge receipt; a missing callback value is not success.
  const a=source.indexOf('knowledgebaseWebController.prototype._loadCommentDataOnce =');
  const b=source.indexOf('\nknowledgebaseWebController.prototype.',a+20);
  assert.match(source.slice(a,b),/const rejected = !pushResult \|\| pushResult.accepted !== true/);
  // Execute the production refresh coordinator: absent and late receipts must
  // never populate the revision cache or block the next opening.
  const from=source.indexOf('knowledgebaseWebController.prototype.mergeCommentRefreshRequest =');
  const to=source.indexOf('knowledgebaseWebController.prototype.loadTemplateWorkbenchData =',from);
  context.global={MNKnowledgeBaseInstance:{prepareCommentDataForManager(note,opts){return {...opts,noteId:note.noteId,comments:[]};}}};
  context.MNNote={new:id=>({noteId:id})};
  context.MNUtil.showHUD=()=>{};context.KnowledgeBaseUtils.addErrorLog=()=>{};
  vm.runInContext(source.slice(from,to),context);
  function refreshController(){const x=controller();delete x.clearCommentRefreshCoordinator;
    x.getCommentDataRevision=()=> 'revision';x.getCommentDataSignature=()=> 'signature';x.coordinateHandwritingPreviewRefresh=()=>{};return x;}
  c=refreshController();let payload;
  c.runCommentManagerJavaScript=async()=>undefined;
  assert.equal((await c.loadCommentData('one',{force:true})).success,false);
  assert.equal(c._commentLastRevisionByNote.one,undefined);
  c.runCommentManagerJavaScript=async()=>({accepted:true,requestId:c._commentRefreshSequence,revision:'revision'});
  assert.equal((await c.loadCommentData('one',{force:true})).success,true);
  let resolveOld;c.runCommentManagerJavaScript=()=>new Promise(resolve=>{resolveOld=resolve;});
  const oldLoad=c.loadCommentData('one',{force:true});
  c.clearCommentRefreshCoordinator();
  c.runCommentManagerJavaScript=async()=>({accepted:true,requestId:c._commentRefreshSequence,revision:'revision'});
  assert.equal((await c.loadCommentData('two',{force:true})).success,true,'new session is not held by previous callback');
  resolveOld({accepted:true,requestId:3,revision:'obsolete'});
  assert.equal((await oldLoad).cancelled,true);
  assert.equal(c._commentLastRevisionByNote.one,'revision','late receipt cannot overwrite the cache');
  const main=fs.readFileSync(require.resolve('../main.js'),'utf8');
  const ma=main.indexOf('  MNKnowledgeBaseClass.prototype.openCommentManager =');
  const mb=main.indexOf('\n  const TITLE_REFACTOR_MAX_CARDS',ma);
  const selected={noteId:'selected-only'};let opened=null,selection=[selected];
  const panel={currentHTMLType:'comment-manager',clearCommentRefreshCoordinator(){},setAllButton(){},show:async()=>{},ensureCommentManagerReady:async()=>{},loadCommentData:async(id)=>{opened=id;return {success:true};}};
  const mc=vm.createContext({MNKnowledgeBaseClass:function(){},MNNote:{getFocusNote:()=>null,getFocusNotes:()=>selection},MNUtil:{showHUD(){},delay:async()=>{}},KnowledgeBaseUtils:{checkCommentWebViewController(){},commentWebViewController:panel,log(){}}});
  vm.runInContext(main.slice(ma,mb),mc);const addon=new mc.MNKnowledgeBaseClass();
  await addon.openCommentManager();assert.equal(opened,'selected-only');assert.equal(addon.currentManagedNote,selected);
  opened=null;selection=[selected,{noteId:'another'}];await addon.openCommentManager();assert.equal(opened,null,'ambiguous selections must never choose an arbitrary card');
  console.log('comment native recovery: bounded callbacks, close fallback, draft protection, stale-page reload passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
