'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = process.env.MNKB_TEST_ROOT || path.join(__dirname, '..');
const unified = require(resolveRuntimePath('KnowledgeBaseUnifiedIndex.js', root));
const source = fs.readFileSync(resolveRuntimePath('main.js', root), 'utf8');
function method(name) {
  const start = source.indexOf('  MNKnowledgeBaseClass.prototype.' + name + ' = ');
  assert(start >= 0, name);
  const end = source.indexOf('\n  MNKnowledgeBaseClass.prototype.', start + 1);
  return source.slice(start, end < 0 ? undefined : end).trim();
}
function harness() {
  const files = new Map(), notes = new Map(), hud = [], events = [];
  const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const utils = fs.readFileSync(resolveRuntimePath('utils.js', root), 'utf8');
  const context = vm.createContext({ console, Map, Set, Promise,
    KnowledgeBaseConfig: { config: {}, getConfig: () => false, getSearchIndexMode: () => 'light' },
    MNUtil: { showHUD: text => hud.push(text) }, MNLog: { error() {} },
    KnowledgeBaseUnifiedIndex: unified,
  });
  vm.runInContext(utils.slice(0, utils.indexOf('\nclass KnowledgeBaseNetwork')) + '\nthis.T=KnowledgeBaseTemplate;this.Main=KnowledgeBaseIndexer;this.Secondary=IntermediateKnowledgeIndexer;this.U=KnowledgeBaseUtils;', context);
  const { T, Main, Secondary, U } = context;
  const readingClassifier = T.isReadingClassificationNote;
  const typeReaders = { getNoteType: T.getNoteType, getFirstClassificationParentNote: T.getFirstClassificationParentNote,
    parseNoteTitle: T.parseNoteTitle, isRequiredPropositionsClassification: T.isRequiredPropositionsClassification };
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
    const n = { noteId: id, title, noteTitle: title, childNotes: [], MNComments: [], comments: options.MNComments || [], notebookId: 'BOOK', ...options };
    notes.set(id, n); return n;
  }
  function child(parent, n) { parent.childNotes.push(n); n.parentNoteId = parent.noteId; return n; }
  function cards(prefix) {
    const manifest = files.get('/data/' + prefix + '-manifest.json');
    return (manifest?.parts || []).flatMap(part => files.get('/data/' + part.filename).data);
  }
  return { files, notes, hud, events, deps, note, child, cards, context, copy, readingClassifier, typeReaders };
}
async function run() {
  typeInferenceRegression();
  await progressRegression();
  await feedbackIntegrationRegression();
  await hardeningRegression();
  await checkpointFrequencyRegression();
  await readOnlyCommentsRegression();
  await nativeStorageRegression();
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
  Object.assign(h.context.MNUtil, { dbFolder: '', isfileExists: file => h.files.has(file),
    readText: file => JSON.stringify(h.files.get(file)), readJSON: deps.read, writeJSON: deps.write });
  Object.assign(h.context.T, { _beginMakeCardPerf: () => null, _finishMakeCardPerf() {}, _makeCardPerfNow: () => 0, _recordMakeCardPerf() {} });
  for (const body of [
    note('BODY', '', { text: '仅有正文仍可刷新' }),
    note('HTML', '', { MNComments: [{ type: 'HtmlComment', text: '<span id="abstract">仅有摘要仍可刷新</span>' }] }),
  ]) {
    const result = h.context.Secondary.upsertIncrementalIndexEntry(body, { indexPrefix: 'intermediate-kb-index', showErrorHUD: false, buildOptions: { includeAllText: true, skipRenewLinks: true } });
    assert.equal(result.success, true, JSON.stringify(result));
    assert(result.entry.searchText.includes('仍可刷新'));
  }
  const merged = note('MERGED-MD', '', { comments: [{ type: 'LinkNote', markdown: true, q_htext: '合并摘录独有正文' }] });
  assert.ok(unified.cardText(merged, deps).includes('合并摘录独有正文'));
  const skipped = note('SKIP-CHILDREN', '', { project: true });
  Object.defineProperty(skipped, 'childNotes', { get() { throw Error('skipChildIds must skip the native getter'); } });
  await unified.collect([skipped], 'intermediate', { ...deps, skipChildIds: new Set([skipped.noteId]) });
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
  owner.createUnifiedIndexFeedback = () => ({ start: async () => {}, update: async () => {}, finish: async () => {} });
  const result = await owner.updateUnifiedKnowledgeIndexInternal({ sources: ['main', 'intermediate', 'literature-classification'] });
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
  const failed = await owner.updateUnifiedKnowledgeIndexInternal({ sources: ['main', 'intermediate', 'literature-classification'] });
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
  await assert.rejects(unified.run([{ source: 'main', build: async () => null }]), /正在运行/);
  assert.equal((await unified.run([{ source: 'literature-classification', build: async () => 'independent' }]))[0].manifest, 'independent');
  release(null); await pending;
  console.log('unified knowledge index: content, reading states, relations, read-only rebuilds, failure retention, cancellation, deduplication and export passed');
}
async function feedbackIntegrationRegression() {
  const h = harness(), widgets = new Map(), changes = [], logs = [];
  let now = 1000, shown = 0, enabled = true, removal = { isRemoved: true, reason: 'old removal' };
  h.context.Date = class extends Date { static now() { return now; } };
  h.context.KnowledgeBaseConfig.getConfig = key => key === 'notificationCenterEnabled' ? enabled : false;
  h.context.KnowledgeBaseConfig.recordLastIndexMode = () => {};
  h.context.MNUtil.userSelect = async () => 1;
  h.context.MNNotification = {
    async progress(title, desc, progress, option) { widgets.set(option.id, { ...option, title, desc, progress, type: 'progress' }); changes.push({ ...widgets.get(option.id) }); return { success: true, id: option.id }; },
    async updateNotification(id, option) { if (widgets.has(id)) { Object.assign(widgets.get(id), option); changes.push({ ...widgets.get(id) }); } },
    async showNotification() { shown++; },
    getNotificationStatus(id) { return id ? removal : { notifications: [...widgets.keys()].map(id => ({ id })) }; },
  };
  h.context.U.emitRuntimeLog = (_level, payload) => logs.push(payload);
  vm.runInContext('function MNKnowledgeBaseClass() {}\n' + ['createUnifiedIndexFeedback', 'updateUnifiedKnowledgeIndexInternal'].map(method).join('\n') + '\nthis.Owner=MNKnowledgeBaseClass;', h.context);
  Object.assign(h.context, { ROOT_NOTE_IDS: { defaultKnowledgeBase: 'ROOT', supplementaryKnowledgeBase: '', researchProjects: 'PROJECT' },
    resolveAvailableNote: id => h.notes.get(id), KnowledgeBaseResearchCore: { getRuntime() { throw Error('ordinary indexing must not read the research registry'); } } });
  const root = h.note('ROOT', '正式定义', { kind: '定义' });
  for (let i = 0; i < 65; i++) h.child(root, h.note('D' + i, '定义 ' + i, { kind: '定义' }));
  h.deps.yield = async () => { now += 600; };
  const owner = new h.context.Owner();
  owner.getUnifiedIndexDependencies = sources => { assert.deepEqual(Array.from(sources), ['main']); return { ...h.deps }; };
  owner.getResearchProcessRootIds = owner.getLiteratureClassificationRootIds = () => { throw Error('ordinary indexing must not read other roots'); };
  assert.equal((await owner.updateUnifiedKnowledgeIndexInternal()).success, true);
  assert.equal(shown, 1);
  assert.equal(widgets.get('mnkb-progress-index-main').type, 'success');
  for (const title of ['读取已有索引', '扫描卡片', '构建索引', '保存与校验']) assert(changes.some(widget => widget.title.includes(title)), title);
  assert(changes.filter(widget => widget.title.includes('构建索引')).length >= 3);
  assert(logs.some(log => log.message === '索引进度' && log.detail.phase === 'building'));
  assert.equal(h.hud.length, 0, 'normal progress uses the notification widget');
  let releaseResearch;
  const research = unified.run([{ source: 'intermediate', build: () => new Promise(resolve => { releaseResearch = resolve; }) }]);
  assert.equal((await owner.updateUnifiedKnowledgeIndexInternal()).success, true, 'a research task cannot block an ordinary rebuild');
  releaseResearch(null); await research;
  const previous = h.copy([...h.files]);
  enabled = false;
  assert.equal((await owner.updateUnifiedKnowledgeIndexInternal()).success, false);
  assert.deepEqual([...h.files], previous, 'unavailable visible feedback must not start a silent rebuild');
  assert(h.hud.at(-1).includes('通知中心'));
  enabled = true;
  const write = h.deps.write;
  h.deps.write = (file, payload) => file.includes('-part-') ? false : write(file, payload);
  assert.equal((await owner.updateUnifiedKnowledgeIndexInternal()).success, false);
  assert.equal(widgets.get('mnkb-progress-index-main').type, 'error');
  assert(widgets.get('mnkb-progress-index-main').desc.includes('保存校验失败'));
  h.deps.write = write;
  const mainManifest = h.copy(h.files.get('/data/kb-search-index-light-manifest.json'));
  const mainWidget = h.copy(widgets.get('mnkb-progress-index-main'));
  const selected = h.note('SELECTED', '选中诊断卡', { kind: '命题' });
  Object.defineProperty(selected, 'comments', { get() { throw Error('title-only diagnosis must not read comments'); } });
  owner.getSelectedNotes = () => [selected];
  h.context.KnowledgeBaseConfig.getSearchIndexMode = () => 'full';
  owner.getUnifiedIndexDependencies = () => ({ ...h.deps, useSelectedRoots: true, minimalDiagnostics: true,
    buildOptions: { titleOnly: true, skipTemplateCheck: true, skipTemplatedBuild: true } });
  const result = await owner.updateUnifiedKnowledgeIndexInternal({ sources: ['intermediate'] });
  assert.equal(result.success, true);
  assert.equal(result.results[0].manifest.metadata.mode, 'light', 'research indexing does not inherit the main full-mode setting');
  assert.deepEqual(Array.from(result.results[0].manifest.metadata.rootIds), ['SELECTED']);
  assert.deepEqual(h.files.get('/data/kb-search-index-light-manifest.json'), mainManifest);
  assert.deepEqual(h.copy(widgets.get('mnkb-progress-index-main')), mainWidget);
  assert.equal(widgets.get('mnkb-progress-index-intermediate').type, 'success');
  const feedback = owner.createUnifiedIndexFeedback(['main']);
  await feedback.start();
  widgets.clear(); now += 600;
  await feedback.update('main', { phase: 'building', processedCount: 1, totalCount: 3 });
  assert.equal(widgets.get('mnkb-progress-index-main').type, 'progress', 'a lost widget is recreated after a void update receipt');
  await feedback.finish([{ source: 'main', manifest: { metadata: { totalCards: 3 } } }]);
  assert.equal(widgets.get('mnkb-progress-index-main').type, 'success');
  const dismissible = owner.createUnifiedIndexFeedback(['main']);
  await dismissible.start();
  widgets.get('mnkb-progress-index-main').onManualClose(); widgets.clear(); now += 600;
  await dismissible.update('main', { phase: 'building', processedCount: 1, totalCount: 3 });
  await dismissible.finish([{ source: 'main', manifest: { metadata: { totalCards: 3 } } }]);
  assert.equal(widgets.size, 0, 'manual dismissal is respected for the current task');
  const cleared = owner.createUnifiedIndexFeedback(['main']);
  await cleared.start(); widgets.clear(); now += 10;
  removal = { isRemoved: true, reason: 'clearAllNotifications', time: new Date(now).toISOString() };
  await cleared.update('main', { phase: 'building', processedCount: 1, totalCount: 3 });
  assert.equal(widgets.size, 0, 'clearing the notification center is respected');
  const restarted = owner.createUnifiedIndexFeedback(['main']);
  await restarted.start(); now += 600;
  await restarted.update('main', { phase: 'building', processedCount: 1, totalCount: 3 });
  assert(widgets.has('mnkb-progress-index-main'), 'a previous task removal record cannot hide a new task');
}
async function progressRegression() {
  const h = harness(), updates = [], lifecycle = [];
  const root = h.note('ROOT', '正式定义', { kind: '定义' });
  for (let i = 0; i < 65; i++) h.child(root, h.note('D' + i, '定义 ' + i, { kind: '定义' }));
  h.deps.progress = async state => { updates.push(h.copy(state)); };
  await unified.run([{ source: 'main', build: () => unified.build([root], 'main', 'light', h.deps) }], {
    start: async () => { lifecycle.push('start'); },
    finish: async results => { assert(results[0].manifest); lifecycle.push('finish'); },
  });
  assert.deepEqual(lifecycle, ['start', 'finish'], 'feedback must span the accepted task while its lock is held');
  for (const phase of ['preparing', 'scanning', 'building', 'saving']) assert(updates.some(state => state.phase === phase), phase);
  assert(updates.filter(state => state.phase === 'building').length >= 3, 'large builds need intermediate updates');
  let release;
  const active = unified.run([{ source: 'main', build: async () => ({}) }], {
    finish: () => new Promise(resolve => { release = resolve; }),
  });
  await Promise.resolve(); await Promise.resolve();
  await assert.rejects(unified.run([{ source: 'main', build: async () => ({}) }]), /正在运行/, 'a previous completion cannot overwrite a newer task notification');
  release(); await active;
  let releaseFailure;
  const failed = unified.run([{ source: 'main', build: async () => ({}) }], {
    start: async () => { throw Error('simulated notification initialization failure'); },
    error: () => new Promise(resolve => { releaseFailure = resolve; }),
  });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(typeof releaseFailure, 'function');
  await assert.rejects(unified.run([{ source: 'main', build: async () => ({}) }]), /正在运行/, 'startup failure feedback also holds the source lock');
  const rejected = assert.rejects(failed, /initialization failure/);
  releaseFailure(); await rejected;
}
function typeInferenceRegression() {
  const h = harness(), T = h.context.T;
  Object.assign(T, h.typeReaders);
  T.noteTypeCache = new WeakMap(); T.classificationParentCache = new WeakMap();
  let reads = 0, parent = null;
  const key = i => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
  for (let i = 0; i < 12; i++) {
    const ancestor = parent;
    parent = { noteId: key(i), title: '普通课题 ' + i };
    Object.defineProperty(parent, 'parentNote', { get() { assert(++reads <= 100, 'parent traversal exceeded linear read budget'); return ancestor; } });
  }
  assert.equal(T.getNoteType(parent), undefined);
  assert(reads <= 30, 'ordinary parent chains must be traversed once');
  const classification = { noteId: key(20), title: '“研究”相关命题', parentNote: null };
  const middle = { noteId: key(21), title: '普通层级', parentNote: classification };
  const leaf = { noteId: key(22), title: '未制卡标题', parentNote: middle };
  assert.equal(T.getNoteType(leaf), '命题');
  assert.equal(T.getFirstClassificationParentNote(leaf), classification);
  const cycle = { noteId: key(30), title: '循环课题' };
  let cycleReads = 0;
  Object.defineProperty(cycle, 'parentNote', { get() {
    assert(++cycleReads < 20, 'cycle was not detected by stable note identity');
    return { noteId: cycle.noteId, title: cycle.title, get parentNote() { return cycle; } };
  } });
  assert.throws(() => T.getNoteType(cycle), /循环/);
}
async function hardeningRegression() {
  const h = harness(), project = h.note('PROJECT', '课题', { project: true });
  let reads = 0;
  const leaf = h.note('LEAF', '摘录');
  Object.defineProperty(leaf, 'comments', { get() { reads++; return [{ type: 'TextNote', text: '正文' }]; } });
  project.childNotes = [leaf, leaf, leaf];
  h.deps.mergedNotes = note => h.context.Secondary.getMergedChildMapInfo(note).noteIds;
  const entries = await unified.collect([project, project], 'intermediate', h.deps);
  assert.equal(reads, 1, 'duplicate traversal must not reread comments');
  assert(unified.cardText(entries.find(item => item.note.noteId === 'LEAF').note, h.deps).includes('正文'));
  assert.equal(reads, 1, 'content extraction must reuse the projected comment list');
  const manifestPath = '/data/intermediate-kb-index-manifest.json';
  const incrementalPath = '/data/intermediate-kb-incremental-index.json';
  await unified.build([project], 'intermediate', 'light', h.deps);
  const stable = h.copy(h.files.get(manifestPath)), write = h.deps.write;
  h.deps.write = (file, payload) => {
    if (file.includes('-part-')) payload.data[0].title = 'writer-mutated';
    return write(file, payload);
  };
  await assert.rejects(unified.build([project], 'intermediate', 'light', h.deps), /保存校验失败/, 'capture expected data before invoking the writer');
  assert.deepEqual(h.files.get(manifestPath), stable);
  for (const failure of ['false', 'throw']) {
    h.files.set(manifestPath, h.copy(stable));
    const incremental = { metadata: {}, cards: [{ id: 'PENDING', title: '待合并' }] };
    h.files.set(incrementalPath, h.copy(incremental));
    const restored = [];
    let rollingBack = false;
    h.deps.write = (file, payload) => {
      if (file === incrementalPath && payload.cards.length === 0) {
        rollingBack = true; write(file, payload); return false;
      }
      if (rollingBack) {
        restored.push(file);
        if (file === manifestPath) {
          if (failure === 'throw') throw Error('simulated restoration failure');
          return false;
        }
      }
      return write(file, payload);
    };
    await assert.rejects(unified.build([project], 'intermediate', 'light', h.deps), /旧索引恢复校验失败/);
    assert.deepEqual(restored, [manifestPath, incrementalPath], 'attempt both restores even when the first one fails');
    assert.deepEqual(h.files.get(incrementalPath), incremental);
  }
}
async function checkpointFrequencyRegression() {
  const h = harness(), writes = [];
  let debug = { checkpointInterval: 0, checkpointStages: false };
  vm.runInContext('function MNKnowledgeBaseClass() {}\n' + method('getUnifiedIndexDependencies') + '\nthis.Owner=MNKnowledgeBaseClass;', h.context);
  Object.assign(h.context, { ROOT_NOTE_IDS: { researchProjects: '' }, KnowledgeBaseResearchCore: { getRuntime: () => ({ indexProjectIds: () => [] }) } });
  h.context.T.normalizeNoteIdForCompare = value => String(value || '').toUpperCase();
  h.context.KnowledgeBaseConfig.getIntermediateIndexDebugConfig = () => debug;
  Object.assign(h.context.MNUtil, { dbFolder: '/db', writeJSON: (file, data) => { writes.push(h.copy(data)); return true; } });
  const owner = new h.context.Owner();
  let deps = owner.getUnifiedIndexDependencies();
  deps.checkpoint('intermediate', 'CURRENT', 'beforeBuildEntry', { processedCount: 3 });
  assert.equal(writes.length, 0, 'normal indexing must honor disabled per-card diagnostics');
  deps.checkpoint('intermediate', 'ROOT', 'failed', { errorMessage: 'failure' });
  assert.equal(writes.length, 1, 'terminal failures always persist');
  assert.equal(writes[0].noteId, 'CURRENT', 'failure diagnostics retain the latest card');
  assert.equal(writes[0].detail.failedStage, 'beforeBuildEntry');
  debug = { checkpointInterval: 10, checkpointStages: false }; writes.length = 0;
  deps = owner.getUnifiedIndexDependencies();
  for (let i = 0; i < 30; i++) deps.checkpoint('intermediate', 'N' + i, 'beforeBuildEntry', { processedCount: i });
  deps.checkpoint('intermediate', 'ROOT', 'completed', { validCount: 30 });
  assert.equal(writes.length, 4, 'configured sampling plus completion');
  debug = { checkpointInterval: 0, checkpointStages: true }; writes.length = 0;
  deps = owner.getUnifiedIndexDependencies();
  for (let i = 0; i < 5; i++) deps.checkpoint('intermediate', 'N' + i, 'beforeBuildEntry', { processedCount: i });
  assert.equal(writes.length, 5, 'explicit stage diagnostics remain available');
  deps.checkpoint('main', 'ROOT', 'completed', {});
  assert.equal(writes.length, 5);
  debug = { checkpointInterval: 0, checkpointStages: false }; writes.length = 0;
  const project = h.note('PROJECT', '课题', { project: true });
  const broken = h.child(project, h.note('BROKEN', '评论不可读'));
  Object.defineProperties(broken, {
    comments: { get() { throw Error('native comments unavailable'); } },
    MNComments: { get() { throw Error('native wrappers unavailable'); } },
  });
  const guarded = { ...h.deps, checkpoint: owner.getUnifiedIndexDependencies().checkpoint };
  await assert.rejects(unified.build([project], 'intermediate', 'light', guarded), /Comment data unavailable/);
  assert.equal(writes.at(-1).noteId, 'BROKEN');
  assert.equal(writes.at(-1).detail.failedStage, 'collect.beforeComments');
  debug = { titleOnly: true, skipTemplateCheck: true, skipTemplatedBuild: true, skipMergedChildMap: true, useSelectedRoots: true };
  const minimal = owner.getUnifiedIndexDependencies(['intermediate']);
  assert.equal(minimal.minimalDiagnostics, true);
  assert.equal(minimal.useSelectedRoots, true);
  assert.equal(minimal.buildOptions.titleOnly, true);
  h.context.KnowledgeBaseResearchCore.getRuntime = () => { throw Error('research registry unavailable'); };
  assert.doesNotThrow(() => owner.getUnifiedIndexDependencies(['main']));
  assert.doesNotThrow(() => owner.getUnifiedIndexDependencies(['literature-classification']));
}
async function readOnlyCommentsRegression() {
  const h = harness(), target = '12345678-1234-1234-1234-123456789ABC';
  let wrapperReads = 0;
  h.context.MNComment = { new() { wrapperReads++; throw new TypeError("undefined is not an object (evaluating 'MNUtil.extractMarginNoteLinks(newComment.detail.text)[0].replace')"); } };
  const comments = [
    { type: 'TextNote', text: 'marginnote5app://note/' + target + '/summary/0' },
    { type: 'TextNote', text: 'marginnote4app://note/legacy/summary/0' },
    { type: 'TextNote', text: 'marginnote3app://note/' + target + '/summary/0' },
    { type: 'TextNote', text: '正文检索词' },
    { type: 'TextNote', text: '[数学链接](marginnote4app://note/' + target + ')', markdown: true },
    { type: 'HtmlNote', text: '<span id="abstract">摘要检索词</span>' },
    { type: 'LinkNote', q_htext: '合并摘录检索词' },
    { type: 'LinkNote', noteid: target, draft: true },
    { type: 'mergedChildMapComment', detail: JSON.stringify({ noteId: '87654321-4321-4321-4321-CBA987654321' }) },
    { type: 'PaintNote', paint: 'OPAQUE-MEDIA' },
  ];
  const before = JSON.stringify(comments);
  function nativeNote(id, options) {
    const n = h.note(id, id, { comments, ...options });
    Object.defineProperty(n, 'MNComments', { get() { wrapperReads++; return comments.map(c => h.context.MNComment.new(c)); } });
    return n;
  }
  const project = nativeNote('PROJECT', { project: true });
  const text = unified.cardText(project, h.deps);
  for (const term of ['正文检索词', '数学链接', '摘要检索词', '合并摘录检索词']) assert(text.includes(term), term);
  assert(!text.includes('/summary/0'), 'summary references are not searchable card content');
  for (const [source, n] of [['main', nativeNote('FORMAL', { kind: '定义' })], ['intermediate', project], ['literature-classification', nativeNote('PAPER', { literature: true })]]) {
    const entries = await unified.collect([n], source, h.deps);
    const view = entries[0].note;
    assert.equal(h.context.T.getSafeComments(view, true).length, comments.length, 'field readers must use the same read-only projection');
    assert.equal(h.context.Secondary.getMergedChildMapInfo(view).noteIds[0], target);
    assert.equal(h.context.Secondary.getMergedChildMapInfo(view).noteIds[1], '87654321-4321-4321-4321-CBA987654321');
    const manifest = await unified.build([n], source, 'light', h.deps);
    assert.equal(manifest.metadata.totalCards, 1);
  }
  assert.equal(wrapperReads, 0, 'indexing must not construct link-aware native comment wrappers');
  assert.equal(JSON.stringify(comments), before, 'comment text, links and media remain unchanged');
  assert.equal(h.hud.length, 0);
  const owner = nativeNote(target, { comments: comments.concat({ type: 'HtmlNote', text: '文献元数据' }) });
  h.context.MNNote = { new: () => owner };
  h.context.T.extractNoteLinkUrlsFromField = () => ['marginnote4app://note/' + target];
  const classification = h.note('READING', '相关定义', { kind: '归类', reading: '定义' });
  assert.equal(h.readingClassifier.call(h.context.T, classification), true, 'reading classification metadata must also avoid native owner comment wrappers');
  assert.equal(wrapperReads, 0);
}
async function nativeStorageRegression() {
  const h = harness();
  vm.runInContext('function MNKnowledgeBaseClass() {}\n' + method('getUnifiedIndexDependencies') + '\nthis.Owner=MNKnowledgeBaseClass;', h.context);
  Object.assign(h.context, {
    ROOT_NOTE_IDS: { researchProjects: '' },
    KnowledgeBaseResearchCore: { getRuntime: () => ({ indexProjectIds: () => [] }) },
  });
  h.context.T.normalizeNoteIdForCompare = value => String(value || '').toUpperCase();
  h.context.KnowledgeBaseConfig.getIntermediateIndexDebugConfig = () => ({});
  let nativeReads = 0;
  // NSJSONSerialization returns native dictionaries, whose key order differs
  // from JSON.parse. Model that boundary instead of echoing JS objects back.
  function nativeDictionary(value) {
    if (Array.isArray(value)) return value.map(nativeDictionary);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).reverse().map(key => [key, nativeDictionary(value[key])]));
  }
  Object.assign(h.context.MNUtil, {
    dbFolder: '', isfileExists: file => h.files.has(file),
    readText: file => h.files.get(file),
    readJSON(file) { nativeReads++; const text = h.files.get(file); return text === undefined ? undefined : nativeDictionary(JSON.parse(text)); },
    writeJSON(file, data) { h.files.set(file, JSON.stringify(data, null, 2)); return true; },
    delay: async () => {},
  });
  const owner = new h.context.Owner();
  const deps = { ...h.deps, ...owner.getUnifiedIndexDependencies(), prepareMain() {}, checkpoint() {},
    shouldIndexMain: h.deps.shouldIndexMain,
    isProject: h.deps.isProject, isLiterature: h.deps.isLiterature, mergedNotes: h.deps.mergedNotes,
  };
  const formal = h.note('FORMAL', '正式知识', { kind: '定义', complete: true });
  const project = h.note('PROJECT', '课题正文', { project: true });
  const paper = h.note('PAPER', '文献摘要', { literature: true });
  for (const mode of ['light', 'full']) {
    for (const [source, note] of [['main', formal], ['intermediate', project], ['literature-classification', paper]]) {
      const manifest = await unified.build([note], source, mode, deps);
      assert.equal(manifest.metadata.totalCards, 1, source + '/' + mode);
      const shard = deps.read('/data/' + manifest.parts[0].filename);
      assert.equal(shard.data[0].id, note.noteId);
      assert.equal(shard.data[0].parentId, null);
    }
  }
  assert.equal(nativeReads, 0, 'verified storage must parse JSON text without native dictionary conversion');
  assert.equal(deps.read('/data/absent.json'), undefined);
  h.files.set('/data/corrupt.json', '{broken');
  assert.throws(() => deps.read('/data/corrupt.json'), /JSON|property|position/i);
  const stablePath = '/data/intermediate-kb-index-manifest.json';
  const stable = h.files.get(stablePath), originalWrite = deps.write;
  deps.write = (file, data) => {
    if (file.includes('-part-')) {
      const changed = JSON.parse(JSON.stringify(data)); changed.data[0].title = 'corrupted';
      return originalWrite(file, changed);
    }
    return originalWrite(file, data);
  };
  await assert.rejects(unified.build([project], 'intermediate', 'light', deps), /保存校验失败/);
  assert.equal(h.files.get(stablePath), stable, 'corrupt writes must retain the previous manifest');
}

async function pinkStepMainIndexExclusionAndSummaryRegression() {
  const files = new Map(), notes = new Map();
  const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const utils = fs.readFileSync(resolveRuntimePath('utils.js', root), 'utf8');
  const context = vm.createContext({
    console, Map, Set, Promise,
    KnowledgeBaseConfig: { config: {}, getConfig: () => false, getSearchIndexMode: () => 'light' },
    MNUtil: { showHUD() {}, log() {} },
    MNLog: { error() {} },
    KnowledgeBaseUnifiedIndex: unified,
  });
  vm.runInContext(
    utils.slice(0, utils.indexOf('\nclass KnowledgeBaseNetwork'))
      + '\nthis.T=KnowledgeBaseTemplate;this.Main=KnowledgeBaseIndexer;this.Secondary=IntermediateKnowledgeIndexer;this.U=KnowledgeBaseUtils;',
    context
  );
  vm.runInContext('function MNKnowledgeBaseClass() {}\n' + method('shouldIndexMainKnowledgeBaseNote') + '\nthis.Owner=MNKnowledgeBaseClass;', context);
  context.ROOT_NOTE_IDS = { defaultKnowledgeBase: 'MAIN_ROOT', supplementaryKnowledgeBase: 'SUPP_ROOT' };
  const { T, Main, U } = context;
  Object.assign(U, { log() {}, addErrorLog() {}, emitRuntimeLog() {} });
  T.normalizeNoteIdForCompare = v => String(v || '').trim().toUpperCase();
  T.getExclusionGroups = () => [];
  Main.extractSupplementalSearchText = () => '';
  Main.extractProofLinks = () => [];
  Main.extractProofComments = () => [];
  Main.extractDefinitionComments = () => [];
  Main.getPersistedUsageScoreMap = () => new Map();
  const owner = new context.Owner();

  function mk(id, title, colorIndex, opts = {}) {
    const n = {
      noteId: id,
      title,
      noteTitle: title,
      colorIndex,
      excerptText: opts.excerptText || '',
      childNotes: [],
      comments: opts.comments || [],
      notebookId: 'BOOK',
      parentNote: null,
      parentNoteId: null,
    };
    notes.set(id, n);
    return n;
  }
  function attach(p, c) {
    p.childNotes.push(c);
    c.parentNote = p;
    c.parentNoteId = p.noteId;
    return c;
  }

  const mainRoot = mk('MAIN_ROOT', '“总览”相关归类', 0);
  const cls = attach(mainRoot, mk('CLS_PROP', '“全纯函数演算”相关命题', 0));
  const propWithPink = attach(cls, mk('PROP_WITH_PINK', '【命题 >> 全纯函数演算】复合法则成立', 10, {
    comments: [{ type: 'HtmlNote', text: '证明' }, { type: 'HtmlNote', text: '应用' }]
  }));
  const propClean = attach(cls, mk('PROP_CLEAN', '【命题 >> 全纯函数演算】线性性成立', 10, {
    comments: [{ type: 'HtmlNote', text: '证明' }, { type: 'HtmlNote', text: '应用' }]
  }));

  // 1) Titled & untitled pure pink proof steps under PROP_WITH_PINK -> MUST be excluded from main index
  const pinkTitled = attach(propWithPink, mk('PINK_TITLED', '第一步：验证积分交换次序', 3, {
    comments: [{ type: 'TextNote', text: '应用 Fubini 定理。' }]
  }));
  attach(pinkTitled, mk('PINK_SUB_LEAF', '', 3, {
    comments: [{ type: 'TextNote', text: '子步骤纯正文。' }]
  }));
  attach(propWithPink, mk('PINK_UNTITLED', '', 3, {
    comments: [{ type: 'TextNote', text: '无标题叶卡正文。' }]
  }));

  // 2) Formal pink counterexample & excerpt pink card -> MUST remain indexed in main index
  attach(propWithPink, mk('FORMAL_PINK_CE', '【反例 >> 全纯函数演算】不成立的反例', 3, {
    comments: [{ type: 'HtmlNote', text: '反例' }, { type: 'TextNote', text: '具体反例。' }]
  }));
  attach(propWithPink, mk('EXCERPT_PINK', '带摘录的旧卡', 3, {
    excerptText: '原书摘录内容'
  }));

  const deps = {
    template: T,
    main: Main,
    secondary: context.Secondary,
    folder: '/data',
    assertCurrent() {},
    read: file => copy(files.get(file)),
    write: (file, data) => { files.set(file, copy(data)); return true; },
    yield: async () => {},
    shouldIndexMain: (n, ctx) => owner.shouldIndexMainKnowledgeBaseNote(n, ctx),
    isLiterature: () => false,
    isProject: () => false,
    relatedClassifications: () => [],
    mergedNotes: () => [],
  };

  const imageExcerpt = attach(propWithPink, mk('IMAGE_EXCERPT', '保留扫描摘录', 3));
  imageExcerpt.note = { excerptPic: { paint: 'fixture-image' } };
  Object.defineProperty(imageExcerpt, 'excerptPic', { get() { throw Error('cannot read wrapped image data'); } });
  attach(propWithPink, mk('MERGED_EXCERPT', '保留合并摘录', 3, {
    comments: [{ type: 'LinkNote', q_htext: '合并后的摘录文字' }]
  }));
  const manifest = await unified.build([mainRoot], 'main', 'light', deps);
  const indexedCards = manifest.parts.flatMap(part => files.get('/data/' + part.filename).data);
  const indexedIds = new Set(indexedCards.map(c => c.id));

  assert.equal(indexedIds.has('PINK_TITLED'), false, 'titled pure pink proof step must not enter main index');
  assert.equal(indexedIds.has('PINK_SUB_LEAF'), false, 'nested pure pink proof step must not enter main index');
  assert.equal(indexedIds.has('PINK_UNTITLED'), false, 'untitled pure pink proof step must not enter main index');
  assert.equal(indexedIds.has('FORMAL_PINK_CE'), true, 'formal pink counterexample card must remain indexed');
  assert.equal(indexedIds.has('EXCERPT_PINK'), true, 'pink card with excerptText must remain indexed');

  assert(indexedIds.has('IMAGE_EXCERPT'), 'native image-only excerpts remain searchable');
  assert(indexedIds.has('MERGED_EXCERPT'), 'native merged excerpts remain searchable through the read-only index view');
  const propWithPinkEntry = indexedCards.find(c => c.id === 'PROP_WITH_PINK');
  const propCleanEntry = indexedCards.find(c => c.id === 'PROP_CLEAN');
  assert.equal(propWithPinkEntry.pendingPinkCount, 3, '母命题应统计所有层级的未合并纯粉步骤子卡总数');
  assert.equal(propWithPinkEntry.pendingPinkRootCount, 2, '母命题应统计直接纯粉根卡数');
  assert.equal('pendingPinkCount' in propCleanEntry, false, '无未合并粉卡的命题不应输出 pendingPinkCount');
  assert.equal(Main.buildIndexEntry(pinkTitled, 'light'), null, 'buildIndexEntry 直接调用也应过滤纯粉步骤子卡');
}

run().then(() => pinkStepMainIndexExclusionAndSummaryRegression()).catch(error => { console.error(error); process.exitCode = 1; });
