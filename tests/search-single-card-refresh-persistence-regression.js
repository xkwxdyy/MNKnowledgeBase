const { resolveRuntimePath } = require('./support/runtime-paths.js');
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const source = fs.readFileSync(resolveRuntimePath('main.js'), 'utf8');

function extractPrototypeMethod(name) {
  const marker = `MNKnowledgeBaseClass.prototype.${name} = `;
  const start = source.indexOf(marker);
  assert.notStrictEqual(start, -1, `Cannot locate ${name}`);
  const next = source.indexOf('\n  MNKnowledgeBaseClass.prototype.', start + marker.length);
  assert.notStrictEqual(next, -1, `Cannot locate end of ${name}`);
  return source.slice(start, next);
}

const logs = [];
const context = {
  console,
  Array,
  Date,
  Map,
  Number,
  Object,
  Promise,
  Set,
  String,
  KnowledgeBaseUtils: {
    log(message, scope, detail) {
      logs.push({ message, scope, detail });
    },
  },
};
context.global = context;
context.globalThis = context;
vm.createContext(context);
vm.runInContext(
  [
    'function MNKnowledgeBaseClass() {}',
    extractPrototypeMethod('mergeCardsById'),
    extractPrototypeMethod('getSearchDataMutationRevision'),
    extractPrototypeMethod('recordPersistedSearchIndexPatch'),
    extractPrototypeMethod('enqueueSearchDataOperation'),
    extractPrototypeMethod('_refreshSearchCardIndex'),
    extractPrototypeMethod('_loadSearchDataToWebView'),
    extractPrototypeMethod('pruneUnavailableSearchCards'),
    'this.MNKnowledgeBaseClass = MNKnowledgeBaseClass;',
  ].join('\n'),
  context,
);

const instance = new context.MNKnowledgeBaseClass();
const persistentWrites = [];
instance.buildWebViewSearchDataCacheKey = () => 'cache-key-after-single-refresh';
instance.writePersistentWebViewSearchDataCache = (key, data) => {
  persistentWrites.push({ key, data });
  return true;
};
instance._webViewSearchDataCache = {
  key: 'cache-key-before-single-refresh',
  fullIndexData: {
    cards: [
      { id: 'CARD-1', title: '旧标题' },
      { id: 'CARD-2', title: '保留标题' },
    ],
    metadata: { totalCards: 2, mode: 'light' },
  },
};

const patchResult = instance.recordPersistedSearchIndexPatch({
  upserts: [{ id: 'CARD-1', title: '新标题' }],
  removedIds: ['CARD-2'],
  metadata: { updateTime: 123, mode: 'light' },
});

assert.strictEqual(patchResult.revision, 1, 'single-card refresh must advance the mutation revision');
assert.strictEqual(patchResult.cacheUpdated, true, 'single-card refresh must update the in-memory full cache');
assert.strictEqual(instance._webViewSearchDataCache.key, 'cache-key-after-single-refresh');
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(instance._webViewSearchDataCache.fullIndexData.cards)),
  [{ id: 'CARD-1', title: '新标题', usageScore: 0 }],
  'the refreshed card must replace the stale cached card and removed cards must stay removed',
);
assert.strictEqual(persistentWrites.length, 1, 'single-card refresh must persist the patched full cache');
assert.strictEqual(persistentWrites[0].data.cards[0].title, '新标题');

async function assertQueueSerializesOperations() {
  const events = [];
  let releaseFirst;
  const firstGate = new Promise((resolve) => {
    releaseFirst = resolve;
  });

  const first = instance.enqueueSearchDataOperation('first', async () => {
    events.push('first:start');
    await firstGate;
    events.push('first:end');
  });
  const second = instance.enqueueSearchDataOperation('second', async () => {
    events.push('second');
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(events, ['first:start'], 'a later full load must wait for the active single-card refresh/load operation');
  releaseFirst();
  await Promise.all([first, second]);
  assert.deepStrictEqual(events, ['first:start', 'first:end', 'second']);
}

async function assertDeletedCardRefresh() {
  const hud = [], calls = [];
  context.MNUtil = {showHUD: message => hud.push(message)};
  context.MNNote = {new(id, showError) { assert.equal(showError, false);return null; }};
  instance.resolveSearchIndexSource = (_id, source) => source;
  instance.getSearchIndexSourceSpec = source => ({source,indexPrefix:'process'});
  instance.removeSearchCardIndex = async (id, options) => {calls.push({id,options});return {success:true,removedIds:[id],source:'patch'};};
  const removed = await instance._refreshSearchCardIndex('deleted', {indexSource:'process',refreshRequestId:'request'});
  assert.equal(removed.success,true);assert.equal(removed.error,'');assert.deepEqual(Array.from(removed.removedIds),['deleted']);assert.deepEqual(hud,[]);
  assert.equal(calls[0].options.indexSource,'process');assert.equal(calls[0].options.refreshRequestId,'request');
  instance.removeSearchCardIndex = async () => ({success:false,error:'write failed'});
  const failed = await instance._refreshSearchCardIndex('deleted');
  assert.equal(failed.success,false);assert.equal(failed.error,'write failed');assert.equal(failed.removedIds.length,0);assert.deepEqual(hud,['write failed']);
  const controller=fs.readFileSync(resolveRuntimePath('knowledgebaseWebController.js'),'utf8');
  assert.match(controller,/targetNoteId && actionLower !== "refreshsearchcardindex"/);
  const allowed=controller.slice(controller.indexOf('const allowActionsWithoutNote = new Set(['),controller.indexOf('if (!targetNote && !allowActionsWithoutNote'));
  assert.match(allowed,/"refreshSearchCardIndex"/);assert.match(allowed,/"refreshsearchcardindex"/);
}
async function assertFullRefreshBypassesCaches() {
  const fresh = new context.MNKnowledgeBaseClass();
  const events = [];
  const removed = [];
  context.resolveAvailableNote = id => id === 'live' ? {noteId:id} : null;
  context.KnowledgeBaseIndexer = {removeFromIncrementalIndex: id => {removed.push(id);return {success:true};}};
  const pruned = fresh.pruneUnavailableSearchCards([{id:'deleted'},{id:'live'}], {validateAvailability:true});
  assert.deepEqual(Array.from(pruned.cards, card => card.id), ['live']);
  assert.deepEqual(Array.from(pruned.removedIds), ['deleted']);assert.deepEqual(removed,['deleted']);
  context.KnowledgeBaseUtils.emitRuntimeLog = () => {};
  context.KnowledgeBaseUtils.addErrorLog = () => {};
  fresh.buildWebViewSearchDataCacheKey = () => 'same';
  fresh._webViewSearchDataCache = {key:'same',fullIndexData:{cards:[{id:'deleted'}]}};
  fresh.readPersistentWebViewSearchDataCache = () => {events.push('persistent');return {cards:[{id:'deleted'}]};};
  fresh.pushSearchIndexToWebView = async () => {events.push('push');return true;};
  fresh.isWebViewPushResultSuccess = value => value === true;
  fresh.loadMainKnowledgeBaseCards = () => {events.push('load');throw Error('index read failed');};
  const normal = await fresh._loadSearchDataToWebView({showSuccessHUD:false});
  assert.equal(normal.source,'cache');assert.deepEqual(events,['push']);events.length=0;
  const refresh = await fresh._loadSearchDataToWebView({pruneUnavailableCards:true,showErrorHUD:false});
  assert.equal(refresh.success,false);assert.equal(refresh.error,'index read failed');assert.deepEqual(events,['load']);
}
Promise.all([assertQueueSerializesOperations(), assertDeletedCardRefresh()])
  .then(async () => {
    assert.equal(logs.length, 0);
    await assertFullRefreshBypassesCaches();
  })
  .then(() => {
    console.log('search single-card refresh persistence regression ok');
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
