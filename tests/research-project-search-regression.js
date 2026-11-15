'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=process.env.MNKB_TEST_ROOT || path.join(__dirname,'..'),api=require(path.join(root,'KnowledgeBaseResearchCore'));
const fixture=fs.readFileSync(path.join(root,'tests/research-core-regression.js'),'utf8');
const context=vm.createContext({api,Map,Promise,JSON});vm.runInContext(fixture.slice(fixture.indexOf('function harness('),fixture.indexOf('\nasync function tests()')),context);
const harness=context.harness;
async function setup(){const h=harness();h.deps.collectionMode=()=> 'research';for(const id of ['a','b']){h.add(id);await h.command('registerProject',{anchorNoteId:id});}h.add('root-a','归类');h.add('root-b','归类');await h.command('startProject',{projectId:'a'});return h;}
async function bind(h,projectId='a',noteId='root-a',expectedSearchRootId=''){return h.command('setProjectSearchRoot',{projectId,noteId,expectedSearchRootId});}
function extract(source,name){const start=source.indexOf('MNKnowledgeBaseClass.prototype.'+name+' = ');assert(start>=0);const part=source.slice(start).match(/= (async function[\s\S]*?\n  })\n/);assert(part);return part[1];}
(async()=>{
 const h=await setup(),opened=[];h.deps.openProjectSearch=async(instance,note,valid)=>{assert(valid());opened.push(note.noteId);return true;};
 await assert.rejects(h.command('searchProject',{projectId:'a'}),/project-search-root-required/);assert.deepEqual(opened,[]);
 await assert.rejects(bind(h,'a','a'),/project-search-root-invalid/);
 const foreign=h.add('foreign','归类');foreign.notebookId='elsewhere';await assert.rejects(bind(h,'a','foreign'),/different-notebook/);
 await bind(h);await bind(h,'b','root-b');let state=await h.command('getState');assert.equal(state.activeProject.searchRootId,'root-a');assert.equal(state.activeProject.searchRoot.available,true);
 // The stored identity survives a rename/restart; titles are resolved from the current card.
 h.notes.get('root-a').noteTitle='已改名的归类';state=await h.command('getState');assert.equal(state.activeProject.searchRoot.title,'已改名的归类');
 await h.command('registerProject',{anchorNoteId:'a',title:'课题改名',expectedTitle:'a'});assert.equal(h.saved().notebooks.study.projects[0].searchRootId,'root-a');
 await h.command('searchProject',{projectId:'a',expectedSearchRootId:'root-a'});assert.deepEqual(opened,['root-a']);
 await h.command('startProject',{projectId:'b'});await h.command('searchProject',{projectId:'b',expectedSearchRootId:'root-b'});assert.deepEqual(opened,['root-a','root-b']);
 await assert.rejects(h.command('searchProject',{projectId:'a'}),/project-not-active/);await assert.rejects(h.command('searchProject',{projectId:'b',expectedSearchRootId:'root-a'}),/project-search-changed/);
 const before=h.saved().notebooks.study.projects[0].searchRootId;await assert.rejects(bind(h,'a','root-b','outdated'),/project-search-changed/);assert.equal(h.saved().notebooks.study.projects[0].searchRootId,before);
 const reboot=harness(JSON.parse(JSON.stringify(h.saved())));reboot.deps.collectionMode=()=> 'research';for(const id of ['a','b'])reboot.add(id);for(const id of ['root-a','root-b'])reboot.add(id,'归类');state=await reboot.command('getState');assert.equal(state.activeProject,null);assert.equal(state.lastProject.searchRootId,'root-b');assert.equal(state.projects.find(p=>p.id==='a').searchRootId,'root-a');
 await h.command('stopProject');await assert.rejects(h.command('searchProject',{projectId:'b'}),/project-not-active/);
 await h.command('startProject',{projectId:'a'});h.notes.delete('root-a');state=await h.command('getState');assert.equal(state.activeProject.searchRoot.available,false);await assert.rejects(h.command('searchProject',{projectId:'a'}),/project-search-root-unavailable/);assert.equal(opened.length,2);
 h.add('root-a','归类');h.deps.openProjectSearch=async()=>false;await assert.rejects(h.command('searchProject',{projectId:'a'}),/project-search-open-failed/);
 for(const mutation of ['switch','rebind','delete','notebook','window','scene']){
   const current=await setup();await bind(current);let finish,valid;current.deps.openProjectSearch=(_,__,guard)=>{valid=guard;return new Promise(resolve=>finish=resolve);};
   const pending=current.command('searchProject',{projectId:'a'});assert(valid());
   // Exercise distinct lifecycle invalidations without invoking the opener again.
   if(mutation==='switch')await current.command('startProject',{projectId:'b'});
   else if(mutation==='rebind')await bind(current,'a','root-b','root-a');
   else if(mutation==='delete')await current.command('deleteProject',{projectId:'a'});
   else if(mutation==='notebook')current.windows.get(current.main.window).notebookId='other';
   else if(mutation==='window')current.deps.isCurrentWindow=()=>false;
   else current.deps.collectionMode=()=> 'intensive';
   assert.equal(valid(),false);finish(true);await assert.rejects(pending,/context-changed/);
 }
 // Test the exact production native helper and injected page activation, including retry failure.
 const source=fs.readFileSync(path.join(root,'main.js'),'utf8');let allowed=true,execute=0;
 const nativeContext={MNUtil:{delay:async()=>{}},KnowledgeBaseUtils:{addErrorLog(){}},window:{},activateLocalSearch:(id,title)=>{assert.equal(id,'root-a');assert.equal(title,'归类 A');return true;}};
 const open=vm.runInNewContext('('+extract(source,'openSearchWebViewWithLocalRoot')+')',nativeContext);
 const bridge=vm.runInNewContext('('+extract(source,'runSearchWebViewBridge')+')');
 const owner={ensureSearchWebViewReady:async()=>({runJavaScript(script){execute++;return vm.runInNewContext(script,nativeContext);}}),runSearchWebViewBridge(script,options){return bridge.call(this,script,options);}};
 assert.equal(await open.call(owner,'root-a','归类 A',{isCurrent:()=>allowed}),true);assert.equal(execute,1);
 nativeContext.activateLocalSearch=()=>false;assert.equal(await open.call(owner,'root-a','归类 A'),false,'repeated activation rejection must not report success');assert.equal(execute,3);
 owner.ensureSearchWebViewReady=async()=>null;assert.equal(await open.call(owner,'root-a','归类 A'),false,'missing search controller must not report success');
 owner.ensureSearchWebViewReady=async()=>{allowed=false;return {runJavaScript(){throw Error('stale context must not inject');}};};assert.equal(await open.call(owner,'root-a','归类 A',{isCurrent:()=>allowed}),false);
 // Guarded searches never queue an unvalidated root for a later page lifecycle.
 allowed=true;delete nativeContext.activateLocalSearch;
 nativeContext.MNUtil.delay=async()=>{allowed=false;};
 owner.ensureSearchWebViewReady=async()=>({runJavaScript:script=>vm.runInNewContext(script,nativeContext)});
 assert.equal(await open.call(owner,'root-a','归类 A',{isCurrent:()=>allowed}),false);assert.equal(nativeContext.window.__MNKB_pendingLocalSearch,null);
 const page=fs.readFileSync(path.join(root,'scripts/search/app-core.js'),'utf8');
 const pageContext={console,state:{},window:{Bridge:{requestDescendantCardIds:()=>true}},bumpSearchExecutionRevision(){},buildSearchUsageParams(){return {};},renderLocalSearchBanner(){},saveLocalSearchRoot(){},scheduleSearch(){}};
 vm.createContext(pageContext);vm.runInContext(page.slice(page.indexOf('function failLocalSearch('),page.indexOf('function renderLocalSearchBanner(')),pageContext);
 assert.equal(pageContext.activateLocalSearch('root-a','归类 A'),true);
 const requestId=pageContext.state.localSearchRequestId;
 assert.equal(pageContext.handleSetDescendantCardIds({rootId:'root-a',requestId,error:'read failed'}),false);
 assert.equal(pageContext.state.localSearchRootId,'root-a');assert.equal(pageContext.state.localSearchDescendantIds.size,0);assert.match(pageContext.state.localSearchError,/read failed/);
 assert.equal(pageContext.activateLocalSearch('root-a','归类 A'),true);assert.equal(pageContext.state.localSearchError,'');
 assert.equal(pageContext.handleSetDescendantCardIds({rootId:'root-a',requestId:pageContext.state.localSearchRequestId,descendantIds:['child-a']}),true);assert.deepEqual(Array.from(pageContext.state.localSearchDescendantIds),['child-a']);
 pageContext.window.Bridge.requestDescendantCardIds=()=>false;assert.equal(pageContext.activateLocalSearch('root-a','归类 A'),false);assert.equal(pageContext.state.localSearchRootId,'root-a');assert.equal(pageContext.state.localSearchDescendantIds.size,0);
 pageContext.window.Bridge=null;assert.equal(pageContext.activateLocalSearch('root-a','归类 A'),false);assert.equal(pageContext.state.localSearchRootId,'root-a');
 const decoder=vm.createContext({console:{log(){}}});vm.runInContext(fs.readFileSync(path.join(root,'KnowledgeBaseResearchCore.js'),'utf8').replace('return { create: create,','return { decodeRequest: decodeRequest, create: create,'),decoder);
 const decoded=decoder.KnowledgeBaseResearchCore.decodeRequest({version:1,requestId:'native',command:'searchProject',payload:{projectId:'a',expectedSearchRootId:'root-a'}});assert.equal(decoded.payload.expectedSearchRootId,'root-a');
 console.log('Project search: binding persistence, live titles, active scope, stale roots/context, cross-notebook validation and exact native/page activation success contracts passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
