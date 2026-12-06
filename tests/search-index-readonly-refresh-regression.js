'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
const utils = fs.readFileSync(path.join(root, 'utils.js'), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));
const sources = {
  main: '',
  intermediate: 'intermediate-kb-index',
  'history-card': 'history-card-kb-index',
  'literature-classification': 'literature-classification-kb-index',
};
function method(name) {
  const marker = `MNKnowledgeBaseClass.prototype.${name} = `;
  const start = main.indexOf(marker);
  const end = main.indexOf('\n  MNKnowledgeBaseClass.prototype.', start + marker.length);
  assert(start >= 0 && end > start, name);
  return main.slice(start, end);
}
function harness({ source = 'intermediate', templated = true, saveFailure = false, patchFailure = false, inferred = false } = {}) {
  const events = [], stored = new Map(), patches = [];
  const state = { title: '【命题 >> 测试】原有结论', parentNoteId: 'PARENT',
    comments: [{ type: 'textComment', text: '原有数学条件 μ(X)=1' }, { type: 'markdownComment', text: '[旧关系](marginnote4app://note/MISSING)' }],
    excerptText: '原文', excerptPic: { paint: 'MEDIA', selLst: [{ rect: 'RECT' }] }, docMd5: 'DOC', startPage: 1, endPage: 2 };
  const note = { noteId: 'CARD', templated,
    convertLinksToNewVersion() { events.push('renew-convert'); state.title = 'unexpected title'; },
    cleanupBrokenLinks() { events.push('renew-cleanup'); state.comments.pop(); state.parentNoteId = 'OTHER'; },
    fixMergeProblematicLinks() { events.push('renew-fix'); state.excerptPic = null; },
  };
  for (const key of Object.keys(state)) Object.defineProperty(note, key, { get: () => state[key] });
  Object.defineProperty(note, 'noteTitle', { get: () => state.title });
  Object.defineProperty(note, 'MNComments', { get: () => state.comments });
  const context = vm.createContext({ console, Map, Set, Array, Object, String, Number, Boolean, Date, Math, Promise,
    KnowledgeBaseConfig: { config: {}, getConfig: () => false, getSearchIndexMode: () => 'light' },
    KnowledgeBaseUtils: { webViewController: patchFailure ? { webViewLoaded: true, currentHTMLType: 'search', webView: {} } : null,
      log() {}, addErrorLog() {}, emitRuntimeLog() {} },
    MNUtil: { showHUD(message) { events.push(['hud', message]); } },
    MNLog: { error() {} }, MNNote: { new: id => id === note.noteId ? note : null },
  });
  const end = utils.indexOf('\nclass KnowledgeBaseNetwork');
  assert(end > 0);
  vm.runInContext(utils.slice(0, end) + '\nthis.T=KnowledgeBaseTemplate;this.Main=KnowledgeBaseIndexer;this.Intermediate=IntermediateKnowledgeIndexer;this.U=KnowledgeBaseUtils;', context);
  const { T, Main, Intermediate, U } = context;
  Object.assign(U, { webViewController: context.KnowledgeBaseUtils.webViewController,
    log() {}, addErrorLog() {}, emitRuntimeLog() {} });
  // Keep the production builders, upserts and renewLinks; native-only field readers are irrelevant here.
  Object.assign(T, {
    _beginMakeCardPerf: () => null, _recordMakeCardPerf() {}, _finishMakeCardPerf() {}, _makeCardPerfNow: () => 0,
    getKeywordsFromNote: () => '', ifTemplateMerged: n => n.templated,
    getFirstClassificationParentNote: () => null,
  });
  Object.assign(Main, { extractExcerptAreaText: () => '', extractSupplementalSearchText: () => '',
    extractProofLinks: () => [], buildSearchEvidence: () => [], analyzeExclusionGroups: () => [] });
  const initial = prefix => ({ metadata: { cardCount: 2, removedIds: [] }, cards: [
    { id: 'CARD', title: 'previous ' + prefix, usageScore: 7 },
    { id: 'UNRELATED', title: 'unrelated ' + prefix, parentId: 'OTHER-PARENT' },
  ] });
  for (const prefix of Object.values(sources)) stored.set(prefix, initial(prefix));
  Main.loadIncrementalIndex = () => clone(stored.get(''));
  Main.saveIncrementalIndex = data => { events.push(['save', '']); if (saveFailure) return false; stored.set('', clone(data)); return true; };
  Intermediate.loadIncrementalIndex = prefix => clone(stored.get(prefix));
  Intermediate.saveIncrementalIndex = (data, prefix) => { events.push(['save', prefix]); if (saveFailure) return false; stored.set(prefix, clone(data)); return true; };
  vm.runInContext('function MNKnowledgeBaseClass() {}\n' + [
    'normalizeSearchIndexSource', 'getSearchIndexSourceSpec', 'resolveSearchIndexSource', 'normalizeSearchUsageScore',
    'enqueueSearchDataOperation', 'refreshSearchCardIndex', '_refreshSearchCardIndex', 'removeSearchCardIndex', 'isWebViewPushResultSuccess',
  ].map(method).join('\n') + '\nthis.Owner=MNKnowledgeBaseClass;', context);
  const owner = new context.Owner();
  owner._webViewSearchDataCache = { fullIndexData: { cards: inferred ? [] : [{ id: 'CARD', usageScore: 7, indexSource: source }] } };
  owner.convertExcerptToNoExcerptIfNeeded = n => { events.push('conversion'); return n; };
  owner.recordPersistedSearchIndexPatch = patch => patches.push(clone(patch));
  owner.pushSearchIndexPatchToWebView = async () => false;
  owner._loadSearchDataToWebView = async () => { events.push('full-reload'); throw Error('unwanted full reload'); };
  owner.loadHistoryCardKnowledgeBaseCards = () => source === 'history-card' ? [{ id: 'CARD' }] : [];
  owner.loadLiteratureClassificationKnowledgeBaseCards = () => source === 'literature-classification' ? [{ id: 'CARD' }] : [];
  owner.loadIntermediateKnowledgeBaseCards = () => source === 'intermediate' ? [{ id: 'CARD' }] : [];
  owner.loadMainKnowledgeBaseCards = () => ({ cards: source === 'main' ? [{ id: 'CARD' }] : [] });
  const before = clone(state), storageBefore = clone([...stored]);
  const run = options => owner.refreshSearchCardIndex('CARD', { showErrorHUD: false, showSuccessHUD: false, ...options });
  return { run, before, state, events, stored, storageBefore, patches, note, Intermediate, Main, T };
}

(async () => {
  let checks = 0;
  for (const source of Object.keys(sources)) {
    for (const templated of [false, true]) {
      for (const mode of ['explicit', 'cached', 'inferred']) {
        const h = harness({ source, templated, inferred: mode === 'inferred' });
        const options = { allowCardMutation: false, ...(mode === 'explicit' ? { indexSource: source } : {}) };
        const result = await h.run(options);
        assert.equal(result.success, true, `${source}/${templated}/${mode}`);
        assert.deepEqual(h.state, h.before, `${source}: read-only refresh must not renew links, titles, relationships or media`);
        assert.equal(h.events.some(event => typeof event === 'string'), false, `${source}: no card writes or full reload`);
        assert.equal(result.indexSource, source);
        assert.equal(result.entry.parentId, h.before.parentNoteId);
        assert.equal(result.entry.title, h.before.title);
        assert.equal(h.patches[0].upserts[0].indexSource, source);
        for (const [prefix, initial] of h.storageBefore) {
          const actual = h.stored.get(prefix);
          if (prefix === sources[source]) {
            assert.equal(actual.cards.filter(n => n.id === 'CARD').length, 1);
            assert.deepEqual(actual.cards.find(n => n.id === 'UNRELATED'), initial.cards.find(n => n.id === 'UNRELATED'));
          } else assert.deepEqual(actual, initial, 'unrelated source indexes must remain unchanged');
        }
        checks++;
      }
    }
    const defaults = harness({ source });
    assert.equal((await defaults.run({ indexSource: source })).success, true);
    assert.deepEqual(defaults.state, defaults.before, 'omitted opt-in remains read-only');
    const failed = harness({ source, saveFailure: true });
    const failure = await failed.run({ indexSource: source, allowCardMutation: false });
    assert.equal(failure.success, false);
    assert.ok(failure.error);
    assert.equal(failed.patches.length, 0, 'failed persistence must not issue a success patch');
    assert.deepEqual([...failed.stored], failed.storageBefore);
    assert.deepEqual(failed.state, failed.before, 'persistence failure cannot mutate the source card');
    const patch = harness({ source, patchFailure: true });
    const patchResult = await patch.run({ indexSource: source, allowCardMutation: false });
    assert.equal(patchResult.success, false);
    assert.equal(patchResult.persisted, true);
    assert.deepEqual(patch.state, patch.before);
    assert.equal(patch.events.includes('full-reload'), false, 'read-only failure cannot trigger mutating fallback');
    const allowed = harness({ source });
    assert.equal((await allowed.run({ indexSource: source, allowCardMutation: true })).success, true);
    assert.equal(allowed.events.includes('conversion'), true, 'explicit mutation opt-in remains supported');
    assert.equal(allowed.events.includes('renew-cleanup'), source !== 'main', 'explicit opt-in keeps the existing indexer cleanup');
    checks += 4;
  }
  for (const source of Object.keys(sources)) {
    for (const saveFailure of [false, true]) {
      const h = harness({ source, saveFailure });
      h.state.title = '';
      h.state.comments = [];
      h.state.excerptText = '';
      const before = clone(h.state);
      h.T.getNoteType = () => '命题';
      const result = await h.run({ indexSource: source, allowCardMutation: false });
      assert.equal(result.success, !saveFailure, 'empty entry removal must report its persistence result');
      assert.equal(result.skipped, true);
      assert.ok(['empty-content', 'empty-search'].includes(result.reason));
      assert.deepEqual(h.state, before, 'removing an ineligible index must preserve note, comments and media');
      for (const [prefix, original] of h.storageBefore) {
        const actual = h.stored.get(prefix);
        if (prefix === sources[source] && !saveFailure) {
          assert.equal(actual.cards.some(row => row.id === 'CARD'), false, 'stale searchable title is removed');
          assert.deepEqual(actual.cards.find(row => row.id === 'UNRELATED'), original.cards.find(row => row.id === 'UNRELATED'));
        } else assert.deepEqual(actual, original, 'unrelated sources and failed saves remain unchanged');
      }
      checks++;
    }
  }
  const standalone = harness();
  assert.ok(standalone.Intermediate.buildIndexEntry(standalone.note, 'light'));
  assert.equal(standalone.events.includes('renew-cleanup'), true, 'direct indexer default behavior remains unchanged');
  console.log(`read-only search index refresh: ${checks + 1} source, mutation, persistence and failure scenarios passed`);
})().catch(error => { console.error(error); process.exitCode = 1; });
