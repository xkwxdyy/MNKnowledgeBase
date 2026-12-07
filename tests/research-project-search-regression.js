'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=process.env.MNKB_TEST_ROOT || path.join(__dirname,'..'),api=require(resolveRuntimePath('KnowledgeBaseResearchCore.js', root));
const fixture=fs.readFileSync(path.join(__dirname,'research-core-regression.js'),'utf8');
const context=vm.createContext({api,Map,Promise,JSON});vm.runInContext(fixture.slice(fixture.indexOf('function harness('),fixture.indexOf('\nasync function tests()')),context);
const harness=context.harness;
async function setup(){
 const h=harness();h.deps.collectionMode=()=> 'research';h.relations=new Map();h.deps.relatedClassifications=n=>h.relations.get(n.noteId) || [];
 for(const id of ['a','b']){h.add(id);await h.command('registerProject',{anchorNoteId:id});h.add('definitions-'+id,'归类');h.add('propositions-'+id,'归类');h.relations.set(id,['definitions-'+id,'propositions-'+id]);}
 await h.command('startProject',{projectId:'a'});return h;
}
function extract(source,name){const start=source.indexOf('MNKnowledgeBaseClass.prototype.'+name+' = ');assert(start>=0);const part=source.slice(start).match(/= (async function[\s\S]*?\n  })\n/);assert(part);return part[1];}
(async()=>{
 const h=await setup(),opened=[];h.deps.openProjectSearch=async(instance,note,valid,ids)=>{assert(valid());opened.push({root:note.noteId,ids:Array.from(ids)});return true;};
 Object.defineProperty(h.notes.get('a'),'childNotes',{get(){throw Error('linked classifications must not trigger a subtree search');}});
 let result=await h.command('searchProject',{projectId:'a'});assert.equal(result.searchOpened,true);assert.deepEqual(opened[0],{root:'a',ids:['definitions-a','propositions-a']});
 await h.command('startProject',{projectId:'b'});await h.command('searchProject',{projectId:'b'});assert.deepEqual(opened[1],{root:'b',ids:['definitions-b','propositions-b']});
 await assert.rejects(h.command('searchProject',{projectId:'a'}),/project-not-active/);
 h.notes.get('definitions-b').noteTitle='已改名的归类';await h.command('searchProject',{projectId:'b'});assert.equal(opened.at(-1).ids[0],'definitions-b');
 await h.command('stopProject');await assert.rejects(h.command('searchProject',{projectId:'b'}),/project-not-active/);
 const stored=JSON.parse(JSON.stringify(h.saved()));stored.notebooks.study.projects[0].searchRootId='unrelated-old-manual-binding';
 const reboot=harness(stored);reboot.deps.collectionMode=()=> 'research';for(const id of ['a','b'])reboot.add(id);reboot.add('reboot-category','归类');reboot.deps.relatedClassifications=()=>['reboot-category'];reboot.deps.openProjectSearch=async(_,__,___,ids)=>Array.from(ids).join()==='reboot-category';
 assert.equal((await reboot.command('getState')).activeProject,null);await reboot.command('startProject',{projectId:'a'});assert.equal((await reboot.command('searchProject',{projectId:'a'})).searchOpened,true);assert.equal(stored.notebooks.study.projects[0].searchRootId,'unrelated-old-manual-binding','legacy bytes are preserved but do not override existing relations');
 const legacy=await setup();legacy.relations.clear();const branch=legacy.add('container','命题',legacy.notes.get('a'));const one=legacy.add('legacy-definitions','归类',branch),two=legacy.add('legacy-propositions','归类',branch);legacy.add('deeper-category','归类',one);legacy.add('cycle','命题',branch).childNotes.push(legacy.notes.get('a'));legacy.deps.openProjectSearch=async(_,__,___,ids)=>{assert.deepEqual(Array.from(ids),[one.noteId,two.noteId]);return true;};assert.equal((await legacy.command('searchProject',{projectId:'a'})).searchOpened,true);
 const parallel=await setup();parallel.relations.clear();const left=parallel.add('left','命题',parallel.notes.get('a')),right=parallel.add('right','命题',parallel.notes.get('a'));parallel.add('left-category','归类',left);parallel.add('right-category','归类',right);parallel.deps.openProjectSearch=async(_,__,___,ids)=>{assert.deepEqual(Array.from(ids),['left-category','right-category']);return true;};await parallel.command('searchProject',{projectId:'a'});
 const deep=await setup();deep.relations.clear();let branchTip=deep.notes.get('a');
 for(let i=0;i<80;i++)branchTip=deep.add('deep-'+i,'命题',branchTip);
 deep.add('deep-root','归类',branchTip);deep.deps.openProjectSearch=async(_,__,___,ids)=>{assert.deepEqual(Array.from(ids),['deep-root']);return true;};
 assert.equal((await deep.command('searchProject',{projectId:'a'})).searchOpened,true);
 legacy.notes.get('a').childNotes=[];await assert.rejects(legacy.command('searchProject',{projectId:'a'}),/project-search-scope-missing/);
 const missing=await setup();missing.relations.set('a',['gone']);missing.deps.openProjectSearch=()=>{throw Error('missing classifications must not open a global search');};await assert.rejects(missing.command('searchProject',{projectId:'a'}),/project-search-scope-missing/);
 const foreign=missing.add('foreign','归类');foreign.notebookId='elsewhere';missing.relations.set('a',['foreign']);await assert.rejects(missing.command('searchProject',{projectId:'a'}),/project-search-scope-missing/);
 for(const mutation of ['switch','relations','delete','notebook','window','scene']){
   const current=await setup();let finish,valid;current.deps.openProjectSearch=(_,__,guard)=>{valid=guard;return new Promise(resolve=>finish=resolve);};
   const pending=current.command('searchProject',{projectId:'a'});assert(valid());
   if(mutation==='switch')await current.command('startProject',{projectId:'b'});
   else if(mutation==='relations')current.relations.set('a',['definitions-b']);
   else if(mutation==='delete')await current.command('deleteProject',{projectId:'a'});
   else if(mutation==='notebook')current.windows.get(current.main.window).notebookId='other';
   else if(mutation==='window')current.deps.isCurrentWindow=()=>false;
   else current.deps.collectionMode=()=> 'intensive';
   assert.equal(valid(),false);finish(true);await assert.rejects(pending,/context-changed/);
 }
 // Test the exact production native helper and injected page activation, including retry failure.
 const source=fs.readFileSync(resolveRuntimePath('main.js', root),'utf8');let allowed=true,execute=0;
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
 const page=fs.readFileSync(resolveRuntimePath('scripts/search/app-core.js', root),'utf8');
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
 const controller=fs.readFileSync(resolveRuntimePath('knowledgebaseWebController.js', root),'utf8');const start=controller.indexOf("      case 'getDescendantCardIds':"),end=controller.indexOf('\n      case ',controller.indexOf("case 'getdescendantcardids':",start)+30);assert(start>=0 && end>start);
 const nativeNotes=new Map([['project',{noteId:'project',childNotes:[{noteId:'unrelated',childNotes:[]}]}],['definitions',{noteId:'definitions',childNotes:[{noteId:'definition',childNotes:[]}]}],['propositions',{noteId:'propositions',childNotes:[{noteId:'proposition',childNotes:[]}]}]]);let nativeResult;
 const queryContext={MNNote:{new:id=>nativeNotes.get(id)},normalizeNoteIdValue:id=>String(id || '').trim(),KnowledgeBaseUtils:{log(){},addErrorLog(){}},MNUtil:{showHUD(){}},window:{Bridge:{setDescendantCardIds:result=>{nativeResult=result;}}},Set};vm.createContext(queryContext);
 const query=vm.runInContext('(async function(config){let success=false;switch("getDescendantCardIds"){'+controller.slice(start,end)+'}return success;})',queryContext);
 const queryOwner={runJavaScript:async script=>vm.runInContext(script,queryContext)};
 assert.equal(await query.call(queryOwner,{params:{id:'project',requestId:'union',scopeRootIds:JSON.stringify(['definitions','propositions'])}}),true,JSON.stringify(nativeResult));assert.deepEqual(Array.from(nativeResult.descendantIds).sort(),['definition','definitions','proposition','propositions']);assert(!nativeResult.descendantIds.includes('unrelated'));
 const chain={noteId:'chain',childNotes:[]};nativeNotes.set('chain',chain);let tip=chain;
 for(let i=0;i<6000;i++){const child={noteId:'nested-'+i,childNotes:[]};tip.childNotes.push(child);tip=child;}
 tip.childNotes.push(chain);
 assert.equal(await query.call(queryOwner,{params:{id:'chain',requestId:'deep'}}),true);
 assert.equal(nativeResult.descendantIds.length,6000);assert.equal(nativeResult.descendantIds.at(-1),'nested-5999');assert(!nativeResult.descendantIds.includes('chain'));
 await query.call(queryOwner,{params:{id:'project',requestId:'invalid',scopeRootIds:'["gone"]'}});assert(nativeResult.error);assert.equal(nativeResult.descendantIds.length,0);
 await query.call(queryOwner,{params:{id:'project',requestId:'malformed',scopeRootIds:'not-json'}});assert(nativeResult.error);assert.equal(nativeResult.descendantIds.length,0);
 const historyContext={console,window:{state:{}},state:{searchHistory:{normal:[],ai:[]},localSearchRootId:'project',localSearchRootTitle:'课题',localSearchScopeRootIds:['definitions','propositions'],filteredCards:[]},dom:{searchInput:{value:'compact'},searchHistoryDropdown:null},localStorage:{getItem(){return null;},setItem(){}},Set,Map,Date};historyContext.window.state=historyContext.state;vm.createContext(historyContext);vm.runInContext(fs.readFileSync(resolveRuntimePath('scripts/search/app-search-history.js', root),'utf8'),historyContext);
 historyContext.trySaveNormalSearchHistory();const historyEntry=historyContext.state.searchHistory.normal[0];assert.deepEqual(Array.from(historyEntry.localSearchRoot.scopeRootIds),['definitions','propositions']);let restoredScope;
 historyContext.activateLocalSearch=(id,title,options)=>{restoredScope=options.scopeRootIds;};historyContext.deactivateLocalSearch=()=>{};historyContext.hideSearchHistoryDropdown=()=>{};historyContext.focusSearchInput=()=>{};historyContext.executeSearchHistoryItem('normal',historyEntry);assert.deepEqual(Array.from(restoredScope),['definitions','propositions']);
 historyContext.state.localSearchScopeRootIds=['different-category'];assert.equal(historyContext.isSameAsLastSavedNormalEntry('compact'),false);historyContext.trySaveNormalSearchHistory();assert.equal(historyContext.state.searchHistory.normal.length,2);
 const decoder=vm.createContext({console:{log(){}}});vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseResearchCore.js', root),'utf8').replace('return { create: create,','return { decodeRequest: decodeRequest, create: create,'),decoder);
 const decoded=decoder.KnowledgeBaseResearchCore.decodeRequest({version:1,requestId:'native',command:'searchProject',payload:{projectId:'a',expectedSearchRootId:'root-a'}});assert.equal(decoded.payload.expectedSearchRootId,'root-a');
 console.log('Project search: direct relation lookup, legacy layer discovery, multi-branch scope, old-binding independence, active scope and failure isolation passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
