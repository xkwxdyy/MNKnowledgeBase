'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const core = fs.readFileSync(path.join(root, 'scripts/search/app-core.js'), 'utf8');
const data = fs.readFileSync(path.join(root, 'scripts/search/app-runtime-data.js'), 'utf8');
function harness(failDispatch = false) {
  const state = { cards: [{ id: 'ROOT', title: 'Root', type: '归类' },
    { id: 'OLD', parentId: 'ROOT' }, { id: 'OTHER', parentId: 'OUTSIDE' }],
    selectedCardId: null, localSearchRootId: 'ROOT', localSearchRootTitle: 'Root',
    localSearchRequestId: 'old-request', localSearchLoading: false, localSearchDescendantIds: new Set(['OLD']) };
  const requests = [], errors = [];
  const context = vm.createContext({ console, state, Set, Map, Date, Math,
    filteredResultRenderSignatures: [],
    getPerfNow: () => 0, bumpSearchExecutionRevision() {}, emitPerfDebugLog() {}, logPerfMetric() {},
    rebuildCardLookup() {}, applyPatchMetadata() {}, refreshClassificationOptions() {},
    scheduleSearch() {}, renderLocalSearchBanner() {}, saveLocalSearchRoot() {},
    buildSearchUsageParams: () => ({}), showToast: text => errors.push(text),
    window: { Bridge: { requestDescendantCardIds(id, params) { requests.push({ id, ...params }); return !failDispatch; } } },
  });
  vm.runInContext(data, context);
  vm.runInContext(core.slice(core.indexOf('function failLocalSearch('), core.indexOf('function renderLocalSearchBanner(')), context);
  return { state, requests, errors, patch: value => context.applyCardsPatch(value), response: value => context.handleSetDescendantCardIds(value) };
}
{
  const h = harness();
  h.patch({ upserts: [{ id: 'OLD', parentId: 'OUTSIDE' }, { id: 'NEW', parentId: 'ROOT' }] });
  assert.equal(h.requests.length, 1);
  assert.equal(h.state.localSearchLoading, true);
  assert.equal(h.state.localSearchDescendantIds.size, 0, 'the old membership must stop filtering immediately');
  assert.equal(h.response({ rootId: 'ROOT', requestId: 'old-request', descendantIds: ['OLD'] }), false);
  assert.equal(h.response({ rootId: 'ROOT', requestId: h.requests[0].requestId, descendantIds: ['NEW'] }), true);
  assert.deepEqual(Array.from(h.state.localSearchDescendantIds), ['NEW']);
  h.patch({ upserts: [{ id: 'NEW', parentId: 'ROOT', title: 'Updated content' }] });
  assert.equal(h.requests.length, 1, 'ordinary content patches must not rescan the tree');
  h.patch({ removedIds: ['NEW'] });
  assert.equal(h.requests.length, 2, 'removing a known descendant invalidates the scope');
}
{
  const h = harness(); h.patch({ removedIds: ['ROOT'] });
  assert.equal(h.state.localSearchRootId, 'ROOT');
  assert.equal(h.state.localSearchDescendantIds.size, 0);
  assert.match(h.state.localSearchError, /局部搜索根/);
  assert.equal(h.response({ rootId: 'ROOT', requestId: 'old-request', descendantIds: ['OLD'] }), false);
}
{
  const h = harness(); h.patch({ removedIds: ['OTHER'] });
  assert.equal(h.requests.length, 0, 'unrelated removals do not need a native tree query');
  assert.deepEqual(Array.from(h.state.localSearchDescendantIds), ['OLD']);
}
{
  const h = harness(true); h.patch({ upserts: [{ id: 'NEW', parentId: 'ROOT' }] });
  assert.equal(h.state.localSearchRootId, 'ROOT', 'failed dispatch must keep the scope active with empty membership');
  assert.equal(h.state.localSearchDescendantIds.size, 0);
}
console.log('local scope patches: changed hierarchy, stale responses, removed roots and quiet content updates passed');
