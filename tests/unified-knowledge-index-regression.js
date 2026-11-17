'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = process.env.MNKB_TEST_ROOT || path.join(__dirname, '..');
const unified = require(path.join(root, 'KnowledgeBaseUnifiedIndex'));
const source = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
function method(name) {
  const start = source.indexOf('  MNKnowledgeBaseClass.prototype.' + name + ' = ');
  assert(start >= 0, name);
  const end = source.indexOf('\n  MNKnowledgeBaseClass.prototype.', start + 1);
  return source.slice(start, end < 0 ? undefined : end).trim();
}
function harness() {
  const files = new Map(), notes = new Map(), hud = [], events = [];
  const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const utils = fs.readFileSync(path.join(root, 'utils.js'), 'utf8');
  const context = vm.createContext({ console, Map, Set, Promise,
    KnowledgeBaseConfig: { config: {}, getConfig: () => false, getSearchIndexMode: () => 'light' },
    MNUtil: { showHUD: text => hud.push(text) }, MNLog: { error() {} },
    KnowledgeBaseUnifiedIndex: unified,
  });
  vm.runInContext(utils.slice(0, utils.indexOf('\nclass KnowledgeBaseNetwork')) + '\nthis.T=KnowledgeBaseTemplate;this.Main=KnowledgeBaseIndexer;this.Secondary=IntermediateKnowledgeIndexer;this.U=KnowledgeBaseUtils;', context);
  const { T, Main, Secondary, U } = context;
  Object.assign(U, { log() {}, addErrorLog() {}, emitRuntimeLog() {} });
  Object.assign(T, {
    isRequiredPropositionsClassification: n => !!n.workflow,
    getNoteType: n => n.kind || '', parseNoteTitle: n => ({ content: n.title, prefixContent: n.title }),
    getKeywordsFromNote: () => '', getExclusionGroups: () => [], ifTemplateMerged: n => !!n.templated,
    getReadingClassificationType: n => n.reading || '', isReadingClassificationNote: n => !!n.reading,
    isClassificationNote: n => n.kind === '归类', _hasClassificationTemplate: n => !!n.complete,
    getKnowledgePointCompletionState: n => ({ complete: !!n.complete && n.kind !== '归类' }),
    getSafeCommentType: c => c && c.type || '', getSafeCommentText: c => c && c.text || '',
  });
  Object.assign(Main, { extractSupplementalSearchText: () => '', extractProofLinks: () => [],
    getPersistedUsageScoreMap: () => new Map([['D', 9]]) });
  Secondary.getPersistedUsageScoreMap = () => new Map([['P', 7]]);
  const deps = {
    template: T, main: Main, secondary: Secondary, folder: '/data', assertCurrent() {},
    read: file => copy(files.get(file)), write: (file, data) => { files.set(file, copy(data)); return true; },
    yield: async () => { events.push('yield'); }, shouldIndexMain: n => !n.reject,
    isLiterature: n => !!n.literature, isProject: n => !!n.project,
    relatedClassifications: n => (n.links || []).map(key => notes.get(key)), mergedNotes: n => n.merged || [],
  };
  function note(id, title = id, options = {}) {
    const n = { noteId: id, title, noteTitle: title, childNotes: [], MNComments: [], comments: [], notebookId: 'BOOK', ...options };
    notes.set(id, n); return n;
  }
  function child(parent, n) { parent.childNotes.push(n); n.parentNoteId = parent.noteId; return n; }
  function cards(prefix) {
    const manifest = files.get('/data/' + prefix + '-manifest.json');
    return (manifest?.parts || []).flatMap(part => files.get('/data/' + part.filename).data);
  }
  return { files, notes, hud, events, deps, note, child, cards, context, copy };
}
async function run() {
  const h = harness(), { note, child, deps, files, cards } = h;
  const formal = note('MAIN'); child(formal, note('D', '正式定义', { kind: '定义', complete: true }));
  const library = note('LIBRARY'), paper = child(library, note('PAPER', '论文标题', { literature: true,
    MNComments: [{ type: 'HtmlComment', text: '<span id="abstract">独有摘要检索词</span>' }] }));
  const reading = child(paper, note('READING', '相关定义', { reading: '定义', kind: '归类' }));
  const excerpt = child(reading, note('E', '', { text: '仅在正文中的阅读检索词' }));
  const regular = child(reading, note('C', '完整归类', { kind: '归类', complete: true }));
  child(regular, note('SKIP', '普通归类下未制卡内容'));
  const project = note('P', '科研课题', { project: true, text: '仅在课题正文中的检索词', links: ['LINKED'] });
  const linked = note('LINKED', '相关命题', { kind: '归类', reading: '命题' });
  child(linked, note('ATOM', '', { MNComments: [{ type: 'markdownComment', text: '关联归类的原子内容' }] }));
  const workflow = child(project, note('WORKFLOW', '所需命题', { workflow: true }));
  child(workflow, note('NEEDED', '所需命题内部的知识', { kind: '命题' }));
  child(project, note('D', '重叠定义', { kind: '定义', complete: true }));
  linked.childNotes.push(project); // A relation/physical cycle must terminate.
  const before = JSON.stringify([...h.notes.values()], (key, value) => key === 'childNotes' || key === 'merged' ? undefined : value);
  for (const [source, roots] of [['main', [formal]], ['intermediate', [project]], ['literature-classification', [library]]]) {
    const manifest = await unified.build(roots, source, 'light', deps);
    assert(manifest.metadata.totalCards > 0);
  }
  const literatureCards = cards('literature-classification-kb-index');
  assert(literatureCards.find(c => c.id === 'PAPER').searchText.includes('独有摘要检索词'));
  assert.equal(literatureCards.find(c => c.id === 'PAPER').type, '文献');
  assert(literatureCards.find(c => c.id === excerpt.noteId).searchText.includes('阅读检索词'));
  assert.equal(literatureCards.find(c => c.id === 'E').type, '定义');
  assert.equal(literatureCards.find(c => c.id === 'E').intermediate, true);
  const readingCard = literatureCards.find(c => c.id === 'E');
  const reread = unified.buildEntry({ note: excerpt, options: readingCard.indexingContext }, 'literature-classification', 'light', deps, 0);
  assert.equal(reread.type, '定义'); assert.equal(reread.intermediate, true);
  assert(!literatureCards.some(c => ['READING', 'SKIP'].includes(c.id)));
  const researchCards = cards('intermediate-kb-index');
  assert(researchCards.find(c => c.id === 'P').searchText.includes('课题正文'));
  assert.equal(researchCards.find(c => c.id === 'P').type, '课题');
  assert.equal(researchCards.find(c => c.id === 'P').usageScore, 7);
  assert(researchCards.find(c => c.id === 'ATOM').searchText.includes('原子内容'));
  assert(researchCards.some(c => c.id === 'NEEDED'));
  assert(!researchCards.some(c => c.id === 'WORKFLOW'));
  assert.equal(new Set(researchCards.map(c => c.id)).size, researchCards.length);
  assert.equal(JSON.stringify([...h.notes.values()], (key, value) => key === 'childNotes' || key === 'merged' ? undefined : value), before);
  assert.equal(h.hud.length, 0, 'normal builds must remain silent');
  assert(h.events.length > 0, 'scanning and entry building must yield');
  const math = note('MATH', '', { MNComments: [{ type: 'textComment', text: '⟨Tx,y⟩ <Tx,y> a < b > c' }] });
  assert(unified.cardText(math, deps).includes('<Tx,y> a < b > c'), 'plain mathematical text must not be treated as HTML');
  Object.assign(h.context.MNUtil, { dbFolder: '', readJSON: deps.read, writeJSON: deps.write });
  Object.assign(h.context.T, { _beginMakeCardPerf: () => null, _finishMakeCardPerf() {}, _makeCardPerfNow: () => 0, _recordMakeCardPerf() {} });
  for (const body of [
    note('BODY', '', { text: '仅有正文仍可刷新' }),
    note('HTML', '', { MNComments: [{ type: 'HtmlComment', text: '<span id="abstract">仅有摘要仍可刷新</span>' }] }),
  ]) {
    const result = h.context.Secondary.upsertIncrementalIndexEntry(body, { indexPrefix: 'intermediate-kb-index', showErrorHUD: false, buildOptions: { includeAllText: true, skipRenewLinks: true } });
    assert.equal(result.success, true, JSON.stringify(result));
    assert(result.entry.searchText.includes('仍可刷新'));
  }
  const previous = h.copy([...files]);
  await unified.build([project, project], 'intermediate', 'light', deps);
  assert.equal(cards('intermediate-kb-index').length, researchCards.length);
  for (const [filename, content] of previous.filter(([file]) => file.includes('-part-'))) assert.deepEqual(files.get(filename), content, 'new generations cannot overwrite old shards');

  // Publication failures and concurrent incremental edits preserve the readable previous generation.
  const manifestPath = '/data/intermediate-kb-index-manifest.json', incrementalPath = '/data/intermediate-kb-incremental-index.json';
  const stable = h.copy(files.get(manifestPath));
  const originalWrite = deps.write;
  deps.write = (file, data) => file.includes('-part-') ? false : originalWrite(file, data);
  await assert.rejects(unified.build([project], 'intermediate', 'light', deps), /保存校验失败/);
  assert.deepEqual(files.get(manifestPath), stable);
  deps.write = (file, data) => file === incrementalPath ? false : originalWrite(file, data);
  await assert.rejects(unified.build([project], 'intermediate', 'light', deps), /保存校验失败/);
  assert.deepEqual(files.get(manifestPath), stable);
  deps.write = originalWrite;
  const originalYield = deps.yield;
  deps.yield = async () => { files.set(incrementalPath, { cards: [{ id: 'NEW', title: '新建卡片' }] }); };
  await assert.rejects(unified.build([project], 'intermediate', 'light', deps), /索引更新/);
  assert.deepEqual(files.get(manifestPath), stable);
  assert.equal(files.get(incrementalPath).cards[0].id, 'NEW');
  deps.yield = originalYield;
  Object.defineProperty(project, 'childNotes', { configurable: true, get() { throw Error('unreadable children'); } });
  await assert.rejects(unified.build([project], 'intermediate', 'light', deps), /unreadable/);
  assert.deepEqual(files.get(manifestPath), stable);
  assert.throws(() => unified.roots(['ABSENT'], id => h.notes.get(id)), /无法读取/);
  assert.equal(unified.roots(['P', 'p'], () => project).length, 1);
  let database = 'A';
  const guarded = { ...deps, assertCurrent() { if (database !== 'A') throw Error('database switched'); }, yield: async () => { database = 'B'; } };
  await assert.rejects(unified.build([formal], 'main', 'light', guarded), /database switched/);

  // Exercise the production native-selector delegate and the source merge/export contract.
  vm.runInContext('function MNKnowledgeBaseClass() {}\n' + ['updateUnifiedKnowledgeIndexInternal', 'mergeCardsById', 'buildActualSearchIndexExportData'].map(method).join('\n') + '\nthis.Owner=MNKnowledgeBaseClass;', h.context);
  const owner = new h.context.Owner();
  Object.assign(h.context, {
    KnowledgeBaseUnifiedIndex: unified,
    ROOT_NOTE_IDS: { defaultKnowledgeBase: 'MAIN', supplementaryKnowledgeBase: '', researchProjects: 'P' },
    resolveAvailableNote: id => h.notes.get(id), KnowledgeBaseResearchCore: { getRuntime: () => ({ indexProjectIds: () => [] }) },
  });
  h.context.MNUtil.userSelect = async () => 1;
  h.context.KnowledgeBaseConfig.recordLastIndexMode = () => {};
  owner.getUnifiedIndexDependencies = () => deps;
  owner.getResearchProcessRootIds = () => [];
  owner.getLiteratureClassificationRootIds = () => ['LIBRARY'];
  Object.defineProperty(project, 'childNotes', { value: [workflow], configurable: true });
  const result = await owner.updateUnifiedKnowledgeIndexInternal();
  assert.equal(result.success, true);
  assert.deepEqual(Array.from(result.results, r => r.source), ['main', 'intermediate', 'literature-classification']);
  const afterSuccess = h.copy([...files]);
  h.context.MNUtil.userSelect = async () => 0;
  assert.equal((await owner.updateUnifiedKnowledgeIndexInternal()).cancelled, true);
  assert.deepEqual([...files], afterSuccess);
  const tag = (prefix, source) => cards(prefix).map(c => ({ ...c, indexSource: source }));
  Object.assign(owner, {
    loadMainKnowledgeBaseCards: () => ({ cards: tag('kb-search-index-light', 'main'), actualMode: 'light' }),
    loadIntermediateKnowledgeBaseCards: () => tag('intermediate-kb-index', 'intermediate'),
    loadLiteratureClassificationKnowledgeBaseCards: () => tag('literature-classification-kb-index', 'literature-classification'),
    loadHistoryCardKnowledgeBaseCards: () => [], getWebViewKnownRemovedSearchIds: () => [],
    filterKnownRemovedSearchCards: cards => ({ cards, removedIds: [] }), normalizeSearchIndexSource: s => s,
    buildWebViewSearchDataCacheKey: () => 'fixture', getActualSearchIndexSourceRevisions: () => ({}),
  });
  const exported = owner.buildActualSearchIndexExportData();
  for (const term of ['独有摘要检索词', '仅在课题正文中的检索词', '原子内容']) assert(exported.searchData.some(c => c.searchText.includes(term)), term);
  assert.equal(new Set(exported.searchData.map(c => c.id)).size, exported.searchData.length);
  h.context.MNUtil.userSelect = async () => 1;
  owner.getLiteratureClassificationRootIds = () => ['MISSING'];
  const failed = await owner.updateUnifiedKnowledgeIndexInternal();
  assert.equal(failed.success, false);
  assert(failed.results.find(r => r.source === 'literature-classification').error);
  assert(h.hud.at(-1).includes('文献知识库'));
  const persistedLiterature = h.copy(files.get('/data/literature-classification-kb-index-manifest.json'));
  owner.getLiteratureClassificationRootIds = () => [];
  const unconfigured = await owner.updateUnifiedKnowledgeIndexInternal({ sources: ['literature-classification'] });
  assert.equal(unconfigured.success, false);
  assert.deepEqual(files.get('/data/literature-classification-kb-index-manifest.json'), persistedLiterature);
  const primary = h.context.ROOT_NOTE_IDS.defaultKnowledgeBase;
  const mainBefore = h.copy(files.get('/data/kb-search-index-light-manifest.json'));
  h.context.ROOT_NOTE_IDS.defaultKnowledgeBase = '';
  h.context.ROOT_NOTE_IDS.supplementaryKnowledgeBase = primary;
  assert.equal((await owner.updateUnifiedKnowledgeIndexInternal({ sources: ['main'] })).success, false);
  assert.deepEqual(files.get('/data/kb-search-index-light-manifest.json'), mainBefore, 'a missing main root cannot publish a supplementary-only replacement');
  let release;
  const pending = unified.run([{ source: 'main', build: () => new Promise(resolve => { release = resolve; }) }]);
  await assert.rejects(unified.run([]), /正在运行/); release(null); await pending;
  console.log('unified knowledge index: content, reading states, relations, read-only rebuilds, failure retention, cancellation, deduplication and export passed');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
