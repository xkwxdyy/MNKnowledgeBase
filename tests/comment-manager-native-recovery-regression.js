'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(resolveRuntimePath('knowledgebaseWebController.js'), 'utf8');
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
  const main=fs.readFileSync(resolveRuntimePath('main.js'),'utf8');
  const ma=main.indexOf('  MNKnowledgeBaseClass.prototype.openCommentManager =');
  const mb=main.indexOf('\n  const TITLE_REFACTOR_MAX_CARDS',ma);
  const selected={noteId:'selected-only'};let opened=null,selection=[selected];
  const panel={currentHTMLType:'comment-manager',clearCommentRefreshCoordinator(){},setAllButton(){},show:async()=>{},ensureCommentManagerReady:async()=>{},loadCommentData:async(id)=>{opened=id;return {success:true};}};
  const mc=vm.createContext({MNKnowledgeBaseClass:function(){},MNNote:{getFocusNote:()=>null,getFocusNotes:()=>selection},MNUtil:{showHUD(){},delay:async()=>{}},KnowledgeBaseUtils:{checkCommentWebViewController(){},commentWebViewController:panel,log(){}}});
  vm.runInContext(main.slice(ma,mb),mc);const addon=new mc.MNKnowledgeBaseClass();
  await addon.openCommentManager();assert.equal(opened,'selected-only');assert.equal(addon.currentManagedNote,selected);
  opened=null;selection=[selected,{noteId:'another'}];await addon.openCommentManager();assert.equal(opened,null,'ambiguous selections must never choose an arbitrary card');

  const fromId = 'AAAAAAAA-0000-0000-0000-000000000000';
  const toId = 'BBBBBBBB-0000-0000-0000-000000000000';
  const oneWayId = 'CCCCCCCC-0000-0000-0000-000000000000';
  const url = id => `marginnote4app://note/${id}`;
  const text = value => ({type:'TextNote', text:value});
  const excerpt = id => ({type:'LinkNote', q_htext:url(id), note:id});
  const sourceNote = context.MNNote.new(fromId);
  const targetNote = context.MNNote.new(toId);
  const oneWay = context.MNNote.new(oneWayId);
  const notes = new Map([[fromId, sourceNote], [toId, targetNote], [oneWayId, oneWay]]);
  const other = text('普通评论');
  const selfLink = text(url(fromId));
  const backlink = text(url(fromId.toLowerCase()));
  const embedded = text(`[参考](${url(fromId)})`);
  const summary = text(`${url(fromId)}/summary/0`);
  const retained = [excerpt(fromId), embedded, summary];
  sourceNote.comments = [excerpt(toId), text(url(toId)), text(url(oneWayId)), text(url(fromId)), other, selfLink];
  targetNote.comments = [...retained, backlink];
  oneWay.comments = [...retained];
  for (const note of notes.values()) {
    note.refresh = () => {};
    note.removeCommentsByIndexArr = indices => { for (const index of indices) note.comments.splice(index, 1); };
  }
  const helperContext = vm.createContext({});
  vm.runInContext(fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8'), helperContext);
  context.KnowledgeBaseUtils.getStandaloneCommentLinkTarget = vm.runInContext('KnowledgeBaseUtils.getStandaloneCommentLinkTarget', helperContext);
  context.MNNote.new = id => notes.get(id);
  context.KnowledgeBaseTemplate = {parseNoteComments: () => ({htmlCommentsObjArr: []})};
  context.MNKnowledgeBaseClass = function () {};
  const prep = main.indexOf('  MNKnowledgeBaseClass.prototype.prepareCommentDataForManager =');
  vm.runInContext(main.slice(prep, main.indexOf('\n  /**', prep + 1)), context);
  const snapshot = new context.MNKnowledgeBaseClass().prepareCommentDataForManager(sourceNote, {revision:'delete-r1'});
  assert.deepEqual(Array.from(snapshot.comments, row => row.canRemoveBacklink === true), [false, true, false, false, false, false]);

  const normalizer = source.indexOf('function normalizeIndexArray(');
  const deletion = source.indexOf('knowledgebaseWebController.prototype.deleteComments =');
  vm.runInContext(source.slice(normalizer, source.indexOf('function isDocumentSelectionActive(', normalizer)) +
    source.slice(deletion, source.indexOf('/**\n * 提取评论创建子卡片', deletion)), context);
  let undoGroups = 0;
  context.MNUtil.undoGrouping = apply => { undoGroups++; apply(); };
  c.loadCommentData = async id => assert.equal(id, fromId);
  assert.equal(await c.deleteComments(fromId, [0]), true);
  assert.deepEqual(targetNote.comments, [...retained, backlink]);
  assert.equal(await c.deleteBidirectionalLinks(fromId, [0, 1, 2, 3, 0]), true);
  assert.equal(sourceNote.comments.length, 1);
  assert.equal(sourceNote.comments[0], selfLink, 'self-links only remove the selected row');
  assert.deepEqual(targetNote.comments, retained, 'only exact independent backlinks are removed');
  assert.deepEqual(oneWay.comments, retained);
  assert.equal(undoGroups, 2);
  sourceNote.comments.push(text(url(toId)));
  targetNote.comments.push(backlink);
  targetNote.removeCommentsByIndexArr = () => { throw Error('模拟回链删除失败'); };
  assert.equal(await c.deleteBidirectionalLinks(fromId, [1]), false, 'a failed backlink removal does not report success');
  console.log('comment native recovery: bounded callbacks, close fallback, draft protection, stale-page reload, and scoped deletion passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
