const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');
const prefix = source.slice(0, source.indexOf('\nclass KnowledgeBaseIndexer'));
(async () => {
  let finalizations=0, depth=0;
  const context=vm.createContext({console,Set,Map,WeakMap,
    MNUtil:{delay:async()=>{},copyJSON(){},showHUD(){},undoGrouping(fn){depth++;try{fn();}catch(_){}finally{depth--;}}},
    KnowledgeBaseMergeTransaction:{finalizeSourceRemoval(result){assert.equal(depth,0);finalizations++;result.pendingVerification=false;result.success=true;}}
  });
  vm.runInContext(prefix+'\nthis.T=KnowledgeBaseTemplate;',context);
  const T=context.T;
  T.renewKnowledgeNotesInTransaction=()=>{throw Error('native callback failure');};
  assert.throws(()=>T.renewKnowledgeNotes({}, {}, {throwOnError:true}),/native callback failure/);
  T.renewKnowledgeNotesInTransaction=()=>({success:false,committed:true,pendingVerification:true});
  const result=T.renewKnowledgeNotes({}, {}, {throwOnError:true});
  assert.equal(result.pendingVerification,true);
  await result.verification;
  assert.equal(result.success,true);assert.equal(finalizations,1);
  let callbacks = 0, hooks = 0, delayed;
  T.renewKnowledgeNotesInTransaction=()=>{ callbacks++; return {success:true}; };
  T.renewKnowledgeNotes({}, {}, {throwOnError:true,afterMergeInTransaction(){assert.equal(depth,1);hooks++;}});
  assert.equal(hooks,1,'related-link updates must run inside the merge undo group');
  assert.throws(()=>T.renewKnowledgeNotes({}, {}, {throwOnError:true,afterMergeInTransaction(){throw Error('related link failed');}}),
    error=>error.searchMutationUncertain===true && /related link failed/.test(error.message));
  context.MNUtil.undoGrouping=fn=>{ depth++; fn(); fn(); depth--; };
  callbacks=0;
  T.renewKnowledgeNotes({}, {}, {throwOnError:true}); assert.equal(callbacks,1,'duplicate native callbacks must not repeat a merge');
  context.MNUtil.undoGrouping=fn=>{ delayed=fn; };
  callbacks=0;
  assert.throws(()=>T.renewKnowledgeNotes({}, {}, {throwOnError:true}),/未完成/);
  delayed(); assert.equal(callbacks,0,'late native callbacks must not mutate after failure');
  console.log('native merge result: swallowed callback failure captured; retirement verified after undo group commits');
})().catch(error=>{console.error(error);process.exitCode=1;});
