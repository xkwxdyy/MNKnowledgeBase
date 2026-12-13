'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), crypto = require('node:crypto');
const root = path.join(__dirname, '..');
const hash = text => crypto.createHash('sha256').update(text).digest('hex');
const copy = value => JSON.parse(JSON.stringify(value));
let checks = 0;
function harness(options = {}) {
  const notes = new Map(), files = new Map(), window = {}, native = [], indexes = [], undo = [], exports = [];
  let inNativeGroup = false, temporaryCounter = 0, savedbCalls = 0, groupNativeReads = 0, groupInventoryReads = 0;
  for (const id of ['ROOT', 'A', 'B', 'C', 'LEFT', 'Q', 'RIGHT', 'K', 'D', 'E', 'UNTITLED']) {
    const n = { noteId: id, notebookId: 'STUDY', noteTitle: ['E', 'UNTITLED'].includes(id) ? '' : id, colorIndex: 12, parentNote: null, childNotes: [], comments: [],
      groupNoteId: null, originNoteId: null, docMd5: 'DOC', startPage: null, endPage: null };
    n._ownTitle = n.noteTitle; n._ownComments = n.comments;
    function resolvedAlias() {
      let current = n; const seen = new Set([n.noteId]);
      while (current.originNoteId && notes.has(current.originNoteId) && (notes.get(current.originNoteId).zzindex & 256) !== 0) {
        current = notes.get(current.originNoteId); if (seen.has(current.noteId)) return n; seen.add(current.noteId);
      }
      return current;
    }
    Object.defineProperty(n, 'noteTitle', { enumerable: true, configurable: true, get() { return resolvedAlias()._ownTitle; }, set(value) { n._ownTitle = value; } });
    Object.defineProperty(n, 'comments', { enumerable: true, configurable: true, get() { return resolvedAlias()._ownComments; }, set(value) { n._ownComments = value; } });
    n.note = n; n.realGroupNoteIdForTopicId = () => n.noteId;
    n.addChild = child => {
      native.push(['move', child.noteId, id]);
      if (options.failMove === native.length) throw Error('native-move-failed');
      if (child.parentNote) child.parentNote.childNotes = child.parentNote.childNotes.filter(c => c !== child);
      n.childNotes = n.childNotes.filter(c => c !== child); n.childNotes.push(child); child.parentNote = n;
      if (options.corruptMedia) child.excerptPic = { hash: 'changed' };
      if (options.corruptMergedRecord && notes.has('INTERNAL')) notes.get('INTERNAL').comments.push({ type: 'text', text: 'unexpected internal edit' });
    };
    n.insertChildBefore = (child, anchor) => {
      n.addChild(child); n.childNotes = n.childNotes.filter(c => c !== child); n.childNotes.splice(n.childNotes.indexOf(anchor), 0, child);
    };
    notes.set(id, n);
  }
  function attach(parent, children) { for (const id of children) { notes.get(id).parentNote = notes.get(parent); notes.get(parent).childNotes.push(notes.get(id)); } }
  attach('ROOT', ['A', 'B', 'C']); attach('A', ['LEFT', 'Q', 'RIGHT', 'E', 'UNTITLED']); attach('Q', ['K', 'D']);
  notes.get('E').excerptPic = { hash: 'pixels', selection: [{ x: 1, y: 2, width: 3, height: 4 }] };
  notes.get('UNTITLED').comments = [{ type: 'text', text: 'retained body' }];
  function field(n, name) { return n.comments.findIndex(c => c.type === 'field' && c.text === name); }
  function link(n, f, target, record) { n.comments.push({ type: 'link', field: f, target, text: 'marginnote4app://note/' + target, ...(record || {}) }); }
  const T = {
    isNSNullLike: v => v == null, getSafeComments: n => n.comments, isRequiredPropositionsClassification: () => false,
    getNoteType: n => n.kind || '', getNoteTypeByColor: color => color === 10 ? '命题' : color === 0 ? '归类' : '',
    findFieldObjectByNormalizedName(n, f) { const index = field(n, f); return index < 0 ? null : { excludingFieldBlockIndexArr: n.comments.map((c, i) => c.field === f ? i : -1).filter(i => i >= 0) }; },
    getStandaloneNoteLinkInfoFromComment: c => c && c.type === 'link' ? { noteId: c.target } : null,
    getRawCommentIndicesForManagerIndices: (n, indices) => indices,
    getSafeCommentType: c => ({ field: 'HtmlComment', text: 'textComment', link: 'linkComment' }[c.type] || ''),
    getSafeCommentText: c => c.text || '',
    extractNoteLinkUrlsFromField: (n, f) => n.comments.filter(c => c.field === f && c.target).map(c => 'marginnote4app://note/' + c.target),
    extractNoteIdFromLinkUrl: url => url.split('/').pop(),
    readClassificationBelongingRecord(parent, n) { const c = parent.comments.find(c => c.target === n.noteId && c.auto !== undefined); return c ? { version: 1, noteId: n.noteId, parentId: parent.noteId, auto: c.auto, manual: c.manual, parents: c.parents, fieldName: c.field } : null; },
    classificationParentCache: new Map(), noteTypeCache: new Map(),
    linkParentNote(n) {
      native.push(['sync', n.noteId]);
      if (options.skipSync) return;
      if (n.kind === '归类') {
        const old = n.comments.filter(c => c.field === '所属' && c.target).map(c => c.target), parentId = n.parentNote.noteId;
        const keep = old.filter(id => { const r = T.readClassificationBelongingRecord(notes.get(id), n); return !r || r.manual || !r.auto; });
        if (options.dropManual) keep.length = 0;
        const parents = [...new Set([parentId, ...keep])].sort();
        n.comments = n.comments.filter(c => !(c.field === '所属' && c.target));
        for (const parent of notes.values()) parent.comments = parent.comments.filter(c => c.target !== n.noteId);
        for (const id of parents) { link(n, '所属', id); link(notes.get(id), '包含', n.noteId, { auto: id === parentId, manual: keep.includes(id), parents }); }
      } else if (n.kind === '命题' || n.kind === '定义') {
        let p = n.parentNote; while (p && p.kind !== '归类') p = p.parentNote;
        if (!p) return;
        n.comments = n.comments.filter(c => c.field !== '相关链接' || !c.target);
        for (const parent of notes.values()) parent.comments = parent.comments.filter(c => c.target !== n.noteId);
        link(n, '相关链接', p.noteId); link(p, '包含', n.noteId);
      }
    }
  };
  if (options.typed) {
    for (const id of ['A', 'B', 'C', 'Q']) { const n = notes.get(id); n.kind = '归类'; n.colorIndex = 0; n.comments = ['所属', '包含'].map(text => ({ type: 'field', text })); }
    for (const id of ['K', 'D']) { const n = notes.get(id); n.kind = id === 'D' ? '定义' : '命题'; n.colorIndex = 10; n.comments = [{ type: 'field', text: '相关链接' }, { type: 'field', text: '证明' }, { type: 'text', text: 'proof retained' }]; }
    link(notes.get('Q'), '所属', 'A'); link(notes.get('Q'), '所属', 'C');
    link(notes.get('A'), '包含', 'Q', { auto: true, manual: false, parents: ['A', 'C'] });
    link(notes.get('C'), '包含', 'Q', { auto: false, manual: true, parents: ['A', 'C'] });
    for (const id of ['K', 'D']) { link(notes.get(id), '相关链接', 'Q'); link(notes.get('Q'), '包含', id); }
  }
  const owner = { window, loadMainKnowledgeBaseCards: () => ({ cards: [{ id: 'Q' }, { id: 'K' }, { id: 'D' }, { id: 'A' }, { id: 'B' }, { id: 'C' }] }),
    loadIntermediateKnowledgeBaseCards: () => [{ id: 'K' }], loadLiteratureClassificationKnowledgeBaseCards: () => [], loadHistoryCardKnowledgeBaseCards: () => [],
    async refreshSearchCardIndex(id, config) { indexes.push({ id, config }); if (options.switchDatabaseOnIndex) c.MNUtil.dbFolder = '/other-db'; if (options.failIndex && indexes.length === 1) return { success: false }; return { success: true }; } };
  if (!options.noMainIndex) files.set('/db/data/kb-search-index.json', JSON.stringify(owner.loadMainKnowledgeBaseCards()));
  if (options.incrementalOnly) files.set('/db/data/kb-incremental-index.json', JSON.stringify({ cards: [{ id: 'Q' }, { id: 'K' }], removedIds: ['K'] }));
  const c = vm.createContext({ console, Map, Set, Promise, Date,
    KnowledgeBaseTemplate: T, KnowledgeBaseMergeTransaction: { captureNativeExcerptSnapshot: n => ({ excerptPic: n.excerptPic || null }) }, MNNote: { new: n => n },
    Application: { sharedInstance: () => ({ refreshAfterDBChanged: () => {} }) },
    MNUtil: { currentWindow: window, currentNotebookId: 'STUDY', currentNotebook: { notes: [...notes.values()] }, dbFolder: '/db',
      getNoteById: id => { if (inNativeGroup) groupNativeReads++; return notes.get(id); }, tempFolder: '/native-temp', UUID: () => 'runtime-scope-' + (++temporaryCounter),
      undoGrouping(fn, id) { undo.push(id); inNativeGroup = true; try { fn(); } finally { inNativeGroup = false; } },
      string2data: text => ({ base64Encoding: () => Buffer.from(text).toString('base64') }), sha256FromBase64: data => hash(Buffer.from(data, 'base64')),
      isfileExists: p => files.has(p), readText: p => files.get(p), writeText: (p, value) => { files.set(p, value); return true; },
      writeJSON(p, value) { if (options.failStorage) return false; files.set(p, JSON.stringify(options.corruptStorage ? { corrupted: true } : value)); return true; } }
  });
  let inventory = c.MNUtil.currentNotebook.notes;
  Object.defineProperty(c.MNUtil.currentNotebook, 'notes', { get() { if (inNativeGroup) groupInventoryReads++; return inventory; }, set(value) { inventory = value; } });
  c.Database = { sharedInstance: () => ({
    savedb() { assert.equal(inNativeGroup, false, 'savedb must never run inside the active native undo group'); savedbCalls++; },
    exportNotebookStorePath(topicId, p) {
      assert.equal(inNativeGroup, false, 'reference export must never run inside the active native undo group');
      const rows = options.rawRows || [...notes.values()].map(n => ({ id: n.noteId, studySetId: n.notebookId, zzindex: n.zzindex || 0, originNoteId: n.originNoteId || null, groupNoteId: n.groupNoteId || null, zType: n.zType || 0 }));
      files.set(p, rows.map(copy)); exports.push({ topicId, path: p }); return true;
    }
  }) };
  c.SQLiteDatabase = { databaseWithPath(p) {
    assert.ok(p.startsWith('/native-temp/mnkb-native-reference-')); assert.ok(files.has(p));
    return { open: () => true, close: () => true, executeQueryWithArgumentsInArray(sql, args) {
      const schema = sql.includes('sqlite_master'), rows = schema ? [{ name: 'ZBOOKNOTE', sql: 'CREATE TABLE ZBOOKNOTE (ZNOTEID TEXT, ZTOPICID TEXT, ZZINDEX INTEGER, ZEVERNOTEID TEXT, ZGROUPNOTEID TEXT, ZTYPE INTEGER)' }] : files.get(p).filter(n => args.includes(n.id)).map(n => ({ ZNOTEID: n.id, ZTOPICID: n.studySetId, ZZINDEX: n.zzindex, ZEVERNOTEID: n.originNoteId, ZGROUPNOTEID: n.groupNoteId, ZTYPE: n.zType }));
      let index = -1; return { next() { return ++index < rows.length; }, close() {}, stringForColumn(key) { return rows[index][key] == null ? null : String(rows[index][key]); }, longLongIntForColumn: key => rows[index][key] };
    } };
  } };
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseNativeReferences.js', root), 'utf8'), c);
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBasePlanCore.js', root), 'utf8'), c);
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBasePlanDigest.js', root), 'utf8'), c);
  const runtimeText = fs.readFileSync(resolveRuntimePath('KnowledgeBasePlanRuntime.js', root), 'utf8');
  const load = () => { vm.runInContext(runtimeText, c); return c.KnowledgeBasePlanRuntime; };
  const api = load();
  const plan = (operations, requestId = 'request-1') => ({ schema: 'mnkb.organization-plan.v1', requestId, studySetId: 'STUDY', before: api.snapshot(owner), operations });
  return { api, plan, owner, notes, files, native, indexes, undo, c, load, T, options, exports, get savedbCalls() { return savedbCalls; }, get groupNativeReads() { return groupNativeReads; }, get groupInventoryReads() { return groupInventoryReads; } };
}
function detachedRecord(h, id, ownerId, options = {}) {
  const n = { noteId: id, notebookId: 'STUDY', noteTitle: options.title || '', colorIndex: 12, parentNote: null, childNotes: [],
    comments: [{ type: 'text', text: 'complete internal original comments' }], groupNoteId: ownerId, originNoteId: 'ORIGIN', docMd5: 'DOC', startPage: 2, endPage: 2,
    excerptPic: { hash: 'merged-pixels', selection: [{ x: 2, y: 3, width: 4, height: 5 }] } };
  n.note = n; n.realGroupNoteIdForTopicId = () => options.reference ? id : options.realOwner || ownerId || id;
  if (options.reference) { n.groupNoteId = null; n.originNoteId = ownerId; if (h.notes.has(ownerId)) h.notes.get(ownerId).zzindex = 256; }
  h.notes.set(id, n); h.c.MNUtil.currentNotebook.notes.push(n); return n;
}
function headerHarness() {
  const h = harness(), source = fs.readFileSync(resolveRuntimePath('utils.js', root), 'utf8');
  const method = name => { const start = source.indexOf('  static ' + name + '('); assert.ok(start >= 0); const end = source.indexOf('\n  }', start); assert.ok(end > start); return source.slice(start, end + 4); };
  const Legacy = vm.runInNewContext('class Legacy {' + ['parseNoteComments', 'findFieldObjectByNormalizedName', 'normalizeFieldName', 'getSafeCommentType', 'getSafeCommentText'].map(method).join('\n') + '}; Legacy;', { HtmlMarkdownUtils: { isHtmlMDComment: () => false } });
  let managerReads = 0, fieldReads = 0; const managerById = new Map();
  const sdk = { getCommentType: c => c.type === 'HtmlNote' ? 'HtmlComment' : c.type === 'TextNote' ? 'textComment' : undefined };
  h.T.normalizeFieldName = Legacy.normalizeFieldName;
  h.T.parseNoteComments = Legacy.parseNoteComments;
  h.T.findFieldObjectByNormalizedName = function (...args) { fieldReads++; return Legacy.findFieldObjectByNormalizedName.apply(this, args); };
  h.T.getSafeCommentType = Legacy.getSafeCommentType; h.T.getSafeCommentText = Legacy.getSafeCommentText;
  h.T.getSafeComments = (n, prefer = true) => prefer ? n.MNComments.slice() : n.comments.slice();
  for (const n of h.notes.values()) {
    n.comments = []; delete n.excerptPic;
    Object.defineProperty(n, 'MNComments', { get() { managerReads++; managerById.set(n.noteId, (managerById.get(n.noteId) || 0) + 1); return n.comments.map((c, index) => ({ type: sdk.getCommentType(c), text: c.text || c.q_htext || '', index })); } });
  }
  const header = text => ({ type: 'HtmlNote', text, html: '<span>' + text + '</span>', htmlSize: {}, medialst: [], tag: '' });
  h.notes.get('Q').kind = '归类'; h.notes.get('Q').colorIndex = 0; h.notes.get('Q').comments = [header(' 所属： '), header('包含；'), header('相关链接'), header('所属'), header(' ： ')];
  h.notes.get('K').kind = '命题'; h.notes.get('K').colorIndex = 10; h.notes.get('K').comments = [header('证明'), header('相关链接')];
  h.c.KnowledgeBaseMergeTransaction.captureNativeExcerptSnapshot = n => n.excerptPic ? JSON.stringify(n.excerptPic) : null;
  return { ...h, sdk, header, managerById, get managerReads() { return managerReads; }, get fieldReads() { return fieldReads; }, reset() { managerReads = fieldReads = 0; managerById.clear(); } };
}
function inferenceHarness() {
  const h = harness(), source = fs.readFileSync(resolveRuntimePath('utils.js', root), 'utf8');
  const methods = ['getNoteType', 'getFirstClassificationParentNote', 'parseNoteTitle', 'getNoteTypeByColor'];
  const parts = methods.map(name => { const start = source.indexOf('  static ' + name + '('), end = source.indexOf('\n  }', start); assert.ok(start >= 0 && end > start); return source.slice(start, end + 4); });
  const Real = vm.runInNewContext('class Real {' + parts.join('\n') + '}; Real;', { KnowledgeBaseIndexer: { cleanHighlightMarkers: text => String(text || '') } });
  for (const name of methods) h.T[name] = Real[name];
  h.T.types = Object.fromEntries(['定义', '命题', '例子', '反例', '归类', '思想方法', '问题'].map(type => [type, { prefixName: type }]));
  h.T.noteTypeCache = new WeakMap(); h.T.classificationParentCache = new WeakMap(); h.T.normalizeNoteIdForCompare = value => String(value || '').toUpperCase();
  for (const n of h.notes.values()) Object.defineProperty(n, 'title', { get() { return [...new Set(String(n.noteTitle || '').split(/\s*[;；]\s*/).filter(Boolean))].filter(t => !/\{\{.*\}\}/.test(t)).join('; '); } });
  for (const id of ['A', 'B']) { const n = h.notes.get(id); n.kind = '归类'; n.colorIndex = 0; n.noteTitle = '“' + id + '”相关定义'; n.comments = ['所属', '包含'].map(text => ({ type: 'field', text })); }
  h.notes.get('B').noteTitle = '“B”相关命题';
  const child = h.notes.get('K'); child.kind = '定义'; child.colorIndex = 2; child.noteTitle = 'unstructured child'; child.comments = [{ type: 'field', text: '相关链接' }, { type: 'field', text: '相关思考' }];
  const indexed = new Map([['FOREIGN', { title: 'unrelated index row', type: 'foreign' }]]), originalForeign = copy(indexed.get('FOREIGN'));
  h.owner.loadMainKnowledgeBaseCards = () => ({ cards: ['A', 'B', 'Q', 'K', 'D', 'FOREIGN'].map(id => ({ id })) });
  h.owner.refreshSearchCardIndex = async (id, config) => { h.indexes.push({ id, config }); const n = h.notes.get(id); indexed.set(id, { title: n.title, type: h.T.getNoteType(n), parentId: n.parentNote && n.parentNote.noteId }); return { success: true }; };
  return { ...h, child, indexed, originalForeign };
}
function canonicalizerFor(initial, limits) {
  const source = fs.readFileSync(resolveRuntimePath('KnowledgeBasePlanRuntime.js', root), 'utf8'), start = source.indexOf('  function snapshotCanonicalizer('), end = source.indexOf('  function localSnapshot(', start);
  assert.ok(start >= 0 && end > start);
  const Core = require(resolveRuntimePath('KnowledgeBasePlanCore.js', root));
  return vm.runInNewContext('const need=(v,m)=>{if(!v)throw Error(m)}; const core=()=>Core;\n' + source.slice(start, end) + '\nsnapshotCanonicalizer(initial)', { initial, Core: limits ? { canonical: Core.canonical, limits: { ...Core.limits, ...limits } } : Core });
}
(async () => {
  {
    const h=harness(), plan=h.plan([{op:'rename',noteId:'Q',title:'late'}]);
    const title=h.notes.get('Q').noteTitle;let late;
    h.c.MNUtil.undoGrouping=fn=>{late=fn;};
    const r=await h.api.apply(h.owner,plan);assert.equal(r.status,'failed');assert.match(r.error,/not-synchronous/);
    late();assert.equal(h.notes.get('Q').noteTitle,title);assert.equal(h.api.receipt(h.owner,plan.requestId).completed.length,0);
  }
  { const h = harness(), r = h.api.captureLocalCard(h.owner, 'Q'); assert.equal(r.id, 'Q'); assert.equal(h.savedbCalls, 0); assert.equal(h.exports.length, 0); checks++; }
  {
    const h = harness(), comment = { type: 'LinkNote', noteid: 'LEGACY-GONE', q_htext: 'retained historical excerpt' };
    h.notes.get('Q').comments.push(comment);
    const getNote = h.c.MNUtil.getNoteById, lookups = [];
    h.c.MNUtil.getNoteById = id => { lookups.push(id); return getNote(id); };
    const local = h.api.captureLocalCard(h.owner, 'Q');
    assert.equal(Object.hasOwn(local, 'native'), false);
    assert.deepEqual(lookups, ['Q']);
    assert.throws(() => h.api.snapshot(h.owner), /organization-merged-excerpt-backing-missing/); checks++;
  }
  {
    const h = harness();
    h.T.getSafeComments = () => { throw Error('local-position-read-must-not-read-comments'); };
    h.c.KnowledgeBaseMergeTransaction.captureNativeExcerptSnapshot = () => { throw Error('local-position-read-must-not-read-excerpts'); };
    for (const n of h.notes.values()) for (const field of ['excerptText', 'excerptPic']) Object.defineProperty(n, field, { get() { throw Error('unexpected-content-read'); } });
    vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseScopedPlan.js', root), 'utf8'), h.c);
    const api = h.c.KnowledgeBaseScopedPlan, plan = { schema: 'mnkb.scoped-plan.v1', requestId: 'structure-only-move', relationMode: 'preserve-fields', indexSources: [],
      operations: [{ op: 'move', noteId: 'Q', expectedTitle: 'Q', targetParentId: 'B', expectedTargetTitle: 'B' }] };
    const result = await api.apply(h.owner, plan, api.preview(h.owner, plan));
    assert.equal(result.status, 'complete'); assert.equal(h.notes.get('Q').parentNote.noteId, 'B');
    assert.equal(h.savedbCalls, 0); assert.equal(h.exports.length, 0); checks++;
  }
  for (const change of ['none', 'resolved', 'deleted', 'image-edited', 'edited']) {
    const h = harness(), missing = !['deleted', 'image-edited'].includes(change), id = 'LEGACY-BACKING';
    h.notes.get('Q').comments.push({ type: 'LinkNote', noteid: id, q_htext: 'retained excerpt' });
    h.notes.get('ROOT').comments.push({ type: 'LinkNote', noteid: 'ANCESTOR-GONE', q_hpic: { hash: 'old ancestor excerpt' } });
    if (!missing) h.notes.set(id, { noteId: id, groupNoteId: 'Q', excerptPic: { hash: 'existing image' } });
    vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseScopedPlan.js', root), 'utf8'), h.c);
    const api = h.c.KnowledgeBaseScopedPlan, plan = { schema: 'mnkb.scoped-plan.v1', requestId: 'legacy-link-move', relationMode: 'preserve-fields', indexSources: [],
      operations: [{ op: 'move', noteId: 'Q', expectedTitle: 'Q', targetParentId: 'B', expectedTargetTitle: 'B' }] };
    const before = copy(h.notes.get('Q').comments), ancestorBefore = copy(h.notes.get('ROOT').comments), preview = api.preview(h.owner, plan);
    if (change === 'resolved') h.notes.set(id, { noteId: id, groupNoteId: 'Q', excerptPic: { hash: 'reappeared image' } });
    if (change === 'deleted') h.notes.delete(id);
    if (change === 'image-edited') h.notes.get(id).excerptPic.hash = 'unexpected image edit';
    if (change === 'edited') h.notes.get('Q').comments[0].q_htext = 'unexpected edit';
    const currentComments = copy(h.notes.get('Q').comments), result = await api.apply(h.owner, plan, preview);
    assert.equal(result.status, 'complete'); assert.equal(h.notes.get('Q').parentNote.noteId, 'B');
    assert.deepEqual(copy(h.notes.get('Q').comments), currentComments); assert.deepEqual(copy(h.notes.get('ROOT').comments), ancestorBefore);
    if (change !== 'edited') assert.deepEqual(currentComments, before);
    assert.equal(h.savedbCalls, 0); assert.equal(h.exports.length, 0);
    checks++;
  }
  for (const title of ['bad\uD835', '\uDD10bad', 'bad\uD835x']) {
    for (const mode of ['preview', 'apply']) {
      const h = harness(), plan = h.plan([{ op: 'rename', noteId: 'Q', title }]);
      const baseline = { files: copy([...h.files]), saves: h.savedbCalls, exports: h.exports.length };
      if (mode === 'preview') assert.throws(() => h.api.preview(h.owner, plan), /new-title-invalid-unicode/);
      else await assert.rejects(h.api.apply(h.owner, plan), /new-title-invalid-unicode/);
      assert.deepEqual(copy([...h.files]), baseline.files); assert.equal(h.savedbCalls, baseline.saves); assert.equal(h.exports.length, baseline.exports);
      assert.deepEqual(h.native, []); assert.deepEqual(h.undo, []); assert.deepEqual(h.indexes, []); checks++;
    }
  }
  {
    const h = harness(); h.notes.get('UNTITLED').comments.push({ type: 'text', text: 'archived legacy \uD835' });
    const title = 'math 𝒜 and 𝔐 👩‍🔬 e\u0301', plan = h.plan([{ op: 'rename', noteId: 'Q', title }]);
    const before = copy(plan.before.archive.UNTITLED);
    const r = await h.api.apply(h.owner, plan);
    assert.equal(r.status, 'complete'); assert.equal(h.notes.get('Q').noteTitle, title); checks++;
    assert.deepEqual(copy(h.api.snapshot(h.owner).archive.UNTITLED), before, 'old archive text is not normalized or newly rejected'); checks++;
  }
  {
    const h = harness(), cacheRaw = { ...h.notes.get('A'), parentNote: h.notes.get('B'), childNotes: [] }, oldFiles = copy([...h.files]), oldSaves = h.savedbCalls;
    h.c.MNNote.noteCache = { A: { note: cacheRaw } };
    h.c.MNNote.new = () => { throw Error('diagnostic must not construct wrappers'); };
    h.c.KnowledgeBasePlanDigest = { sha256() { throw Error('diagnostic must not hash or open reference scopes'); } };
    h.c.Database.sharedInstance = () => ({ getNoteById(id) { return id === 'A' ? { ...h.notes.get(id), parentNote: h.notes.get('C') } : h.notes.get(id); }, savedb() { throw Error('must not save'); }, exportNotebookStorePath() { throw Error('must not export'); } });
    const r = copy(h.api.diagnoseStructure(h.owner, 'STUDY'));
    assert.equal(r.schema, 'mnkb.organization-structure-diagnostic.v1'); assert.equal(r.validated, false); assert.equal(r.inventoryIds.length, h.notes.size); checks++;
    assert.equal(r.views.notebook.find(n => n.id === 'A').parentId, 'ROOT'); assert.equal(r.views.mnUtil.find(n => n.id === 'A').parentId, 'ROOT'); checks++;
    assert.equal(r.views.database.find(n => n.id === 'A').parentId, 'C'); assert.equal(r.views.cache.find(n => n.id === 'A').parentId, 'B'); checks++;
    assert.ok(r.inconsistencies.some(n => n.view === 'database' && n.id === 'A' && n.kind === 'parent-missing-or-inconsistent')); assert.equal(r.views.cache.find(n => n.id === 'ROOT').found, false); checks++;
    assert.equal(h.c.MNNote.noteCache.A.note, cacheRaw); assert.deepEqual(h.native, []); assert.deepEqual(h.undo, []); assert.deepEqual(h.indexes, []); assert.deepEqual(copy([...h.files]), oldFiles); assert.equal(h.savedbCalls, oldSaves); checks++;
    assert.throws(() => h.api.diagnoseStructure(h.owner, 'OTHER'), /study-set-changed/); assert.throws(() => h.api.diagnoseStructure(h.owner), /diagnostic-study-set-required/); checks++;
  }
  {
    const h = harness(), oldFiles = copy([...h.files]); h.c.Database.sharedInstance = () => ({ getNoteById: id => h.notes.get(id) });
    h.c.MNUtil.getNoteById = id => { if (id === 'Q') throw Error('readonly lookup failed'); return h.notes.get(id); };
    const r = copy(h.api.diagnoseStructure(h.owner, 'STUDY'));
    assert.equal(r.validated, false); assert.ok(r.errors.some(e => e.id === 'Q' && e.view === 'mnUtil' && e.error === 'readonly lookup failed')); checks++;
    h.c.MNUtil.getNoteById = id => { h.c.MNUtil.dbFolder = '/changed'; return h.notes.get(id); };
    assert.throws(() => h.api.diagnoseStructure(h.owner, 'STUDY'), /database-changed/); assert.deepEqual(copy([...h.files]), oldFiles); checks++;
  }
  {
    const h = harness(); h.c.Database.sharedInstance = () => ({ getNoteById: id => h.notes.get(id) });
    h.notes.get('A').childNotes.push(h.notes.get('LEFT'));
    assert.ok(h.api.diagnoseStructure(h.owner, 'STUDY').inconsistencies.some(e => e.kind === 'duplicate-child')); checks++;
    h.c.MNUtil.currentNotebook.notes.push(h.notes.get('A'));
    assert.throws(() => h.api.diagnoseStructure(h.owner, 'STUDY'), /diagnostic-inventory-invalid/); checks++;
  }
  {
    const h = harness(), before = h.api.snapshot(h.owner), digest = h.c.KnowledgeBasePlanDigest;
    assert.equal(await digest.ready(), true); assert.equal(digest.backendName, 'hash-wasm@4.12.0'); checks++;
    h.c.MNUtil.sha256FromBase64 = h.c.MNUtil.string2data = () => { throw Error('ready WASM must not use legacy hashing'); };
    assert.deepEqual(copy(h.api.snapshot(h.owner)), copy(before), 'actual ready WASM keeps every content digest and complete snapshot revision'); checks++;
    const r = await h.api.apply(h.owner, h.plan([{ op: 'rename', noteId: 'Q', title: 'actual ready WASM 😀' }])), t = r.completed[0].timings;
    assert.equal(r.status, 'complete'); assert.equal(r.index.status, 'complete'); assert.equal(r.diagnostics.digestBackend, 'hash-wasm@4.12.0'); checks++;
    assert.equal(t.hashLastBackend, 'hash-wasm@4.12.0'); assert.equal(t.hashTimingCalls, t.hashCalls); assert.equal(t.hashUtf8TimingCalls, t.hashCalls); assert.ok(Number.isFinite(t.hashKernelMs) && Number.isFinite(t.hashUtf8Ms)); checks++;
  }
  {
    const h = harness(), real = h.c.KnowledgeBasePlanDigest; let last = null;
    h.c.KnowledgeBasePlanDigest = { backendName: 'diagnostic-test', sha256(value) { const result = real.sha256(value); last = Object.freeze({ completed: true, backendName: 'diagnostic-test', utf8Ms: 2, digestMs: 3, totalMs: 5, utf16Length: value.length, utf8Length: value.length + 1, digestIncludesUtf8: false }); return result; }, get lastTiming() { return last; } };
    const r = await h.api.apply(h.owner, h.plan([{ op: 'rename', noteId: 'Q', title: 'backend timing' }])), t = r.completed[0].timings;
    assert.equal(r.status, 'complete'); assert.equal(t.hashTimingCalls, t.hashCalls); assert.equal(t.hashUtf8Ms, 2 * t.hashCalls); assert.equal(t.hashKernelMs, 3 * t.hashCalls); assert.equal(t.hashBackendTotalMs, 5 * t.hashCalls); checks++;
    assert.equal(t.hashBackendUtf16Units, t.hashUtf16Units); assert.equal(t.hashBackendUtf8Bytes, t.hashUtf16Units + t.hashCalls); assert.equal(t.hashLastBackend, 'diagnostic-test'); checks++;
  }
  {
    const h = harness(), real = h.c.KnowledgeBasePlanDigest;
    h.c.KnowledgeBasePlanDigest = { sha256: value => real.sha256(value), get lastTiming() { throw Error('diagnostic getter failed'); } };
    const r = await h.api.apply(h.owner, h.plan([{ op: 'rename', noteId: 'Q', title: 'diagnostic failure preserves valid digest' }]));
    assert.equal(r.status, 'complete'); assert.equal(r.index.status, 'complete'); assert.equal(r.completed[0].timings.hashTimingReadErrors, r.completed[0].timings.hashCalls); checks++;
  }
  {
    const h = harness(), real = h.c.KnowledgeBasePlanDigest, p = h.plan([{ op: 'rename', noteId: 'Q', title: 'must fail before native write' }]), bad = h.c.KnowledgeBasePlanCore.canonical(h.c.KnowledgeBasePlanCore.prepare(p).steps[0].after);
    h.c.KnowledgeBasePlanDigest = { sha256(value) { if (value === bad) throw Error('original hash failure'); return real.sha256(value); }, get lastTiming() { throw Error('must not replace real hash failure'); } };
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'failed'); assert.match(r.error, /original hash failure/); assert.equal(h.native.length, 0); assert.equal(h.notes.get('Q').noteTitle, 'Q'); checks++;
  }
  {
    const h = harness(), real = h.c.KnowledgeBasePlanDigest;
    h.c.KnowledgeBasePlanDigest = { sha256: value => real.sha256(value), get lastTiming() { return { completed: true, utf8Ms: null, digestMs: NaN, totalMs: -1, utf16Length: Infinity, utf8Length: 'not numeric', digestIncludesUtf8: true }; } };
    const r = await h.api.apply(h.owner, h.plan([{ op: 'rename', noteId: 'Q', title: 'skip malformed diagnostics only' }])), t = r.completed[0].timings;
    assert.equal(r.status, 'complete'); assert.equal(t.hashUtf8Ms, undefined); assert.equal(t.hashKernelMs, undefined); assert.equal(t.hashBackendTotalMs, undefined); assert.equal(t.hashBackendUtf16Units, undefined); assert.equal(t.hashBackendUtf8Bytes, undefined); assert.equal(t.hashKernelIncludesUtf8Calls, t.hashCalls); checks++;
  }
  {
    const h = harness(), p = h.plan([{ op: 'rename', noteId: 'Q', title: 'measured title' }]); let clock = 0;
    h.c.Date = class extends Date { static now() { return clock; } };
    const originalRead = h.c.MNUtil.getNoteById, originalWrite = h.c.MNUtil.writeJSON, n = h.notes.get('Q'), descriptor = Object.getOwnPropertyDescriptor(n, 'noteTitle');
    h.c.MNUtil.getNoteById = (...args) => { clock += 11; return originalRead(...args); };
    h.c.MNUtil.writeJSON = (...args) => { const result = originalWrite(...args); clock += 5; return result; };
    Object.defineProperty(n, 'noteTitle', { ...descriptor, set(value) { clock += 37; descriptor.set(value); } });
    const result = await h.api.apply(h.owner, p), timing = result.completed[0].timings;
    assert.equal(result.status, 'complete'); assert.equal(result.index.status, 'complete'); assert.equal(timing.nativeWriteAndRelinkMs, 37); assert.equal(timing.journalMs, 15); checks++;
    assert.equal(timing.readSetCount, 1); assert.ok(timing.localBeforeReadMs > 0 && timing.sourceLookupMs > 0 && timing.localAfterReadAndSnapshotMs > 0); assert.equal(timing.runtimeReadNoteCalls, 3); checks++;
    assert.ok(timing.hashCalls > 0 && timing.hashUtf16Units > 0); assert.equal(timing.hashMs, 0); assert.ok(timing.elapsedMs >= timing.nativeWriteAndRelinkMs + timing.journalMs); checks++;
    const saved = h.api.receipt(h.owner, p.requestId); assert.deepEqual(copy(saved.completed[0].timings), copy(timing)); assert.equal(saved.diagnostics.digestBackend, 'crypto-js@4.2.0'); assert.equal(saved.diagnostics.hashDurationsOverlapPhaseDurations, true); checks++;
    const before = h.native.length, replay = await h.api.apply(h.owner, p); assert.equal(replay.replayed, true); assert.equal(h.native.length, before); assert.deepEqual(copy(replay.completed[0].timings), copy(timing)); checks++;
  }
  {
    const h = harness(), p = h.plan([{ op: 'rename', noteId: 'Q', title: 'measured failed setter' }]); let clock = 0;
    h.c.Date = class extends Date { static now() { return clock; } };
    const n = h.notes.get('Q'), descriptor = Object.getOwnPropertyDescriptor(n, 'noteTitle');
    Object.defineProperty(n, 'noteTitle', { ...descriptor, set() { clock += 41; throw Error('measured native failure'); } });
    const result = await h.api.apply(h.owner, p); assert.equal(result.status, 'uncertain'); assert.equal(result.active.timings.nativeWriteAndRelinkMs, 41); assert.equal(result.active.invoked, true); assert.equal(result.completed.length, 0); assert.equal(h.indexes.length, 0); checks++;
  }
  {
    const h = harness(), before = h.api.snapshot(h.owner);
    h.c.MNUtil.sha256FromBase64 = h.c.MNUtil.string2data = () => { throw Error('legacy cross-context hash must not run'); };
    h.c.CryptoJS = { SHA256: () => { throw Error('foreign global CryptoJS must not run'); } };
    assert.deepEqual(copy(h.api.snapshot(h.owner)), copy(before)); checks++;
    const titles = ['ASCII', '测度 μ 与 ℬ(X)', '𝒜 😀', '\ud800 lone surrogate', 'a\n\u0000b', 'e\u0301'];
    for (const title of titles) {
      h.notes.get('Q').noteTitle = title; const { revision, ...snapshot } = h.api.snapshot(h.owner);
      assert.equal(revision, hash(h.c.KnowledgeBasePlanCore.canonical(snapshot))); checks++;
    }
    const r = await h.api.apply(h.owner, h.plan([{ op: 'rename', noteId: 'Q', title: 'local digest path' }]));
    assert.equal(r.status, 'complete'); assert.equal(r.index.status, 'complete'); checks++;
  }
  {
    const h = harness(), digest = h.c.KnowledgeBasePlanDigest, inputs = [];
    h.c.KnowledgeBasePlanDigest = { sha256(value) { inputs.push(value); return digest.sha256(value); } };
    let snapshot = h.api.snapshot(h.owner);
    assert.equal(inputs.length, snapshot.nodes.length + 1, 'one finalized visible digest per card, plus complete snapshot'); checks++;
    detachedRecord(h, 'INTERNAL', 'Q'); inputs.length = 0; snapshot = h.api.snapshot(h.owner);
    assert.equal(inputs.length, snapshot.nodes.length + 1, 'merged internal record is hashed inside its owner, not as a discarded temporary digest'); checks++;
    const p = h.plan([{ op: 'rename', noteId: 'K', title: 'single plan hash' }]), planBytes = h.c.KnowledgeBasePlanCore.canonical(p); inputs.length = 0;
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'complete'); assert.equal(inputs.filter(value => value === planBytes).length, 1, 'apply reuses its private plan hash during preview guards'); checks++;
  }
  {
    const h = harness(), before = h.api.snapshot(h.owner); delete h.c.KnowledgeBasePlanDigest;
    assert.deepEqual(copy(h.api.snapshot(h.owner)), copy(before), 'an older embedding without the module retains the same legacy SHA'); checks++;
  }
  for (const invalid of ['invalid', 'throws']) {
    const h = harness(), p = h.plan([{ op: 'rename', noteId: 'Q', title: 'must not write' }]);
    if (invalid === 'invalid') h.c.KnowledgeBasePlanDigest = {}; else h.c.KnowledgeBasePlanDigest = { sha256() { throw Error('local-digest-failed'); } };
    h.c.MNUtil.sha256FromBase64 = () => { throw Error('must not fall back after a local digest failure'); };
    await assert.rejects(() => h.api.apply(h.owner, p), invalid === 'invalid' ? /digest-unavailable/ : /local-digest-failed/);
    assert.equal(h.native.length, 0); assert.equal(h.undo.length, 0); assert.equal(h.indexes.length, 0); assert.equal(h.notes.get('Q').noteTitle, 'Q'); checks++;
  }
  {
    const Core = require(resolveRuntimePath('KnowledgeBasePlanCore.js', root)), h = harness(), { revision, ...value } = h.api.snapshot(h.owner), canonical = canonicalizerFor(value);
    assert.equal(canonical(value), Core.canonical(value)); assert.equal(hash(canonical(value)), revision); checks++;
    assert.ok(Object.isFrozen(value.archive.Q) && Object.isFrozen(value.archive.Q.native.comments) && Object.isFrozen(value.nodes[0])); checks++;
    assert.throws(() => { value.archive.Q.native.title = 'mutate cached archive'; }, /read only/); assert.throws(() => value.nodes[0].children.push('OTHER'), /not extensible/); checks++;
    const renamed = { ...value, nodes: value.nodes.map(n => n.id === 'Q' ? { ...n, title: 'new title' } : n), archive: { ...value.archive, Q: { ...value.archive.Q, native: { ...value.archive.Q.native, title: 'new title' } } } };
    assert.equal(canonical(renamed), Core.canonical(renamed)); assert.equal(canonical(value), Core.canonical(value)); checks++;
    assert.throws(() => canonical({ ...value, extra: true }), /shape-changed/); assert.throws(() => canonical({ ...value, archive: { ...value.archive, EXTRA: {} } }), /inventory-changed/); checks++;
    assert.throws(() => canonical({ ...value, roots: ['ROOT', 'ROOT'] }), /roots-invalid/); checks++;
  }
  {
    const make = body => ({ schema: 'mnkb.organization-snapshot.v2', studySetId: 'STUDY', complete: true, roots: ['A'], nodes: [{ id: 'A', parentId: null, children: [], title: '', contentDigest: 'a'.repeat(64) }], archive: { A: { body } } });
    const exact = make(Array(4).fill(null)); assert.equal(canonicalizerFor(exact, { jsonValues: 20 })(exact), require(resolveRuntimePath('KnowledgeBasePlanCore.js', root)).canonical(exact)); checks++;
    const overflow = make(Array(5).fill(null)); assert.throws(() => canonicalizerFor(overflow, { jsonValues: 20 })(overflow), /json-limit/); checks++;
    const shared = [null, null], repeated = make(null); repeated.archive.A = { left: shared, right: shared };
    assert.throws(() => canonicalizerFor(repeated, { jsonValues: 20 })(repeated), /json-limit/, 'shared objects count at every occurrence'); checks++;
    function nested(depth) { let value = null; while (depth--) value = { nested: value }; return value; }
    const depth100 = make(null); depth100.archive.A = nested(98); assert.ok(canonicalizerFor(depth100)(depth100)); checks++;
    const depth101 = make(null); depth101.archive.A = nested(99); assert.throws(() => canonicalizerFor(depth101)(depth101), /json-limit/); checks++;
    for (const invalid of [undefined, Infinity, new Date(), Object.assign([], { extra: true })]) { const bad = make(null); bad.archive.A = { invalid }; assert.throws(() => canonicalizerFor(bad)(bad)); checks++; }
  }
  for (const corruption of ['duplicate-child', 'unknown-parent']) {
    const h = harness(), original = h.notes.get('C').addChild;
    h.notes.get('C').addChild = n => { original(n); if (corruption === 'duplicate-child') h.notes.get('C').childNotes.push(n); else n.parentNote = { noteId: 'UNKNOWN' }; };
    const r = await h.api.apply(h.owner, h.plan([{ op: 'move', noteId: 'E', targetParentId: 'C' }, { op: 'rename', noteId: 'Q', title: 'must not run' }]));
    assert.equal(r.status, 'uncertain'); assert.match(r.error, /ordered-tree-title-or-content-mismatch/); assert.equal(h.notes.get('Q').noteTitle, 'Q'); assert.equal(h.indexes.length, 0); checks++;
  }
  {
    const h = harness(), s = h.api.snapshot(h.owner);
    assert.equal(s.nodes.length, 11); assert.equal(s.nodes.find(n => n.id === 'E').title, ''); checks++;
    assert.equal(s.archive.E.native.excerpt.excerptPic.selection[0].width, 3); assert.equal(h.native.length, 0); checks++;
    h.c.MNUtil.currentNotebook.notes.reverse(); assert.equal(h.api.snapshot(h.owner).revision, s.revision); checks++;
    h.notes.get('E').groupNoteId = 'OTHER'; const merged = h.api.snapshot(h.owner); assert.equal(merged.nodes.length, 11); assert.equal(merged.archive.E.editable, false); assert.equal(merged.archive.E.protectionReason, 'merged-card'); checks++;
    h.notes.get('E').groupNoteId = null; h.notes.get('E').originNoteId = 'LEFT'; h.notes.get('LEFT').zzindex = 256; const reference = h.api.snapshot(h.owner); assert.equal(reference.nodes.length, 11); assert.equal(reference.archive.E.editable, false); assert.equal(reference.archive.E.protectionReason, 'origin-linked'); checks++;
  }
  {
    const h = harness(), p = h.plan([{ op: 'move', noteId: 'Q', targetParentId: 'B' }, { op: 'rename', noteId: 'Q', title: 'new title' }, { op: 'move', noteId: 'E', targetParentId: 'C' }]);
    assert.equal(h.api.preview(h.owner, p).changes.length, 3); assert.equal(h.native.length, 0); checks++;
    const r = await h.api.apply(h.owner, p, { recoverySnapshotId: 'BACKUP' }); assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(r.index.status, 'complete'); checks++;
    assert.equal(h.notes.get('Q').parentNote.noteId, 'B'); assert.equal(h.notes.get('Q').noteTitle, 'new title'); assert.equal(h.notes.get('E').excerptPic.hash, 'pixels'); checks++;
    assert.equal(h.undo.length, 1); assert.equal(r.completed.length, 3); assert.equal(r.recoverySnapshotId, 'BACKUP'); checks++;
    assert.equal(r.before, undefined); assert.equal(r.after, undefined); assert.ok(h.files.has(r.backupPath)); assert.ok(h.files.has(r.afterPath)); checks++;
    assert.ok(h.indexes.every(row => row.config.allowCardMutation === false && row.config.showSuccessHUD === false && row.config.expectedDbFolder === '/db' && row.config.expectedNotebookId === 'STUDY')); assert.ok(!h.indexes.some(row => row.id === 'E')); checks++;
    const count = h.native.length; assert.equal((await h.api.apply(h.owner, p)).replayed, true); assert.equal(h.native.length, count); checks++;
    const reloaded = h.load(); assert.equal((await reloaded.apply(h.owner, p)).replayed, true); assert.equal(h.native.length, count); checks++;
    await assert.rejects(reloaded.apply(h.owner, { ...p, operations: [{ op: 'rename', noteId: 'Q', title: 'conflict' }] }), /request-id-conflict/); checks++;
  }
  {
    const h = harness(), p = h.plan([{ op: 'move', noteId: 'RIGHT', targetParentId: 'A', beforeSiblingId: 'LEFT' }]);
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(h.notes.get('A').childNotes[0].noteId, 'RIGHT'); checks++;
    const p2 = h.plan([{ op: 'move', noteId: 'RIGHT', targetParentId: 'A', beforeSiblingId: null }], 'append');
    assert.equal((await h.api.apply(h.owner, p2)).status, 'complete'); assert.equal(h.notes.get('A').childNotes.at(-1).noteId, 'RIGHT'); checks++;
  }
  {
    const h = harness(), p = h.plan([{ op: 'move', noteId: 'Q', targetParentId: 'B' }]); h.notes.get('LEFT').comments.push({ type: 'text', text: 'changed after export' });
    await assert.rejects(h.api.apply(h.owner, p), /stale-plan/); assert.equal(h.native.length, 0); checks++;
    h.c.MNUtil.currentWindow = {}; assert.throws(() => h.api.snapshot(h.owner), /window-changed|native-reference-context-unavailable/); checks++;
  }
  {
    const h = harness({ failMove: 2 }), p = h.plan([{ op: 'move', noteId: 'Q', targetParentId: 'B' }, { op: 'move', noteId: 'E', targetParentId: 'C' }]);
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'uncertain'); assert.equal(r.completed.length, 1); assert.equal(r.recovery.length, 1); assert.equal(r.unknownWrite, true); checks++;
    assert.equal(h.indexes.length, 0); const count = h.native.length; assert.equal((await h.api.apply(h.owner, p)).replayed, true); assert.equal(h.native.length, count); checks++;
  }
  {
    const h = harness({ failStorage: true }), p = h.plan([{ op: 'move', noteId: 'Q', targetParentId: 'B' }]);
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'failed'); assert.equal(r.persisted, false); assert.equal(h.native.length, 0); checks++;
  }
  {
    const h = harness({ corruptMedia: true }), p = h.plan([{ op: 'move', noteId: 'E', targetParentId: 'C' }]);
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'uncertain'); assert.match(r.error, /content|mismatch/); assert.equal(h.indexes.length, 0); checks++;
  }
  {
    const h = harness({ failIndex: true }), p = h.plan([{ op: 'move', noteId: 'Q', targetParentId: 'B' }]);
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'complete'); assert.equal(r.index.status, 'failed'); checks++;
    const count = h.native.length; const done = await h.api.retryIndex(h.owner, p.requestId); assert.equal(done.index.status, 'complete'); assert.equal(h.native.length, count); checks++;
  }
  {
    const h = harness({ typed: true }), p = h.plan([{ op: 'move', noteId: 'Q', targetParentId: 'B' }]);
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'complete', JSON.stringify(r)); checks++;
    const s = h.api.snapshot(h.owner); assert.deepEqual(copy(s.archive.Q.relations['所属']), ['B', 'C']); assert.equal(s.archive.Q.belonging.C.manual, true); checks++;
    assert.ok(h.native.some(row => row[0] === 'sync' && row[1] === 'K')); assert.ok(h.native.some(row => row[0] === 'sync' && row[1] === 'D')); checks++;
    assert.ok(!s.archive.A.relations['包含'].includes('Q')); assert.ok(s.archive.B.relations['包含'].includes('Q')); checks++;
  }
  {
    const h = harness({ typed: true, skipSync: true }), p = h.plan([{ op: 'move', noteId: 'Q', targetParentId: 'B' }]);
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'uncertain'); assert.match(r.error, /belonging/); checks++;
  }
  {
    const h = harness({ typed: true }); h.notes.get('Q').comments.push({ type: 'text', text: '' }); const p = h.plan([{ op: 'move', noteId: 'Q', targetParentId: 'B' }]);
    assert.throws(() => h.api.preview(h.owner, p), /cleanup-requires-separate-review/); assert.equal(h.native.length, 0); checks++;
    const rename = h.plan([{ op: 'rename', noteId: 'Q', title: 'retained comments' }]); assert.equal((await h.api.apply(h.owner, rename)).status, 'complete'); checks++;
  }
  {
    const h = harness({ switchDatabaseOnIndex: true }), p = h.plan([{ op: 'move', noteId: 'Q', targetParentId: 'B' }]);
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'complete'); assert.equal(r.index.status, 'failed'); assert.match(r.index.error, /database-changed/); checks++;
    assert.ok([...h.files.keys()].every(path => path.startsWith('/db/') || (path.startsWith('/native-temp/') && h.files.get(path) === ''))); assert.equal(h.notes.get('Q').parentNote.noteId, 'B'); checks++;
    h.c.MNUtil.dbFolder = '/db'; assert.equal(h.api.receipt(h.owner, p.requestId).status, 'complete'); checks++;
  }
  {
    const h = harness(), p = h.plan([{ op: 'move', noteId: 'Q', targetParentId: 'B' }]);
    const r = await h.api.apply(h.owner, p), receiptPath = h.api.paths().receipts + '/' + p.requestId + '.json';
    h.files.set(receiptPath, JSON.stringify({ ...r, status: 'running' })); const count = h.native.length;
    const previous = await h.load().apply(h.owner, p); assert.equal(previous.interrupted, true); assert.equal(previous.requiresReview, true); assert.equal(h.native.length, count); checks++;
  }
  {
    const h = harness({ typed: true, dropManual: true }), p = h.plan([{ op: 'move', noteId: 'Q', targetParentId: 'B' }]);
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'uncertain'); assert.match(r.error, /manual-belonging-lost|unexpected-internal-link-removal/); assert.equal(h.indexes.length, 0); checks++;
  }
  {
    const h = harness({ typed: true }), external = { noteId: 'EXTERNAL', notebookId: 'OTHER', comments: [], kind: '归类' };
    h.notes.set('EXTERNAL', external); h.notes.get('Q').comments.push({ type: 'link', field: '所属', target: 'EXTERNAL', text: 'marginnote4app://note/EXTERNAL' });
    const p = h.plan([{ op: 'move', noteId: 'Q', targetParentId: 'B' }]); assert.throws(() => h.api.preview(h.owner, p), /external-classification/); assert.equal(h.native.length, 0); checks++;
  }
  {
    const h = harness({ typed: true });
    h.notes.get('K').comments.push({ type: 'link', field: '相关链接', target: 'C', text: 'marginnote4app://note/C' });
    h.notes.get('C').comments.push({ type: 'link', field: '包含', target: 'K', text: 'marginnote4app://note/K' });
    const p = h.plan([{ op: 'move', noteId: 'K', targetParentId: 'B' }]), r = await h.api.apply(h.owner, p);
    assert.equal(r.status, 'uncertain'); assert.match(r.error, /unexpected-internal-link-removal/); assert.equal(h.indexes.length, 0); checks++;
  }
  {
    const h = harness(), p = h.plan([{ op: 'move', noteId: 'Q', targetParentId: 'B' }]), r = await h.api.apply(h.owner, p);
    const receiptPath = h.api.paths().receipts + '/' + p.requestId + '.json'; h.files.set(receiptPath, JSON.stringify({ ...r, completed: [] }));
    await assert.rejects(h.load().apply(h.owner, p), /incomplete-success-receipt/); checks++;
  }
  {
    const h = harness({ noMainIndex: true }); h.owner.loadMainKnowledgeBaseCards = () => { throw Error('missing index loader must not be called'); };
    const p = h.plan([{ op: 'move', noteId: 'Q', targetParentId: 'B' }, { op: 'rename', noteId: 'E', title: 'new image title' }]);
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(r.index.status, 'complete'); assert.deepEqual(h.indexes.map(row => [row.id, row.config.indexSource]), [['K', 'intermediate']]); checks++;
    assert.equal(h.notes.get('E').excerptPic.hash, 'pixels'); assert.equal(h.notes.get('E').noteTitle, 'new image title'); checks++;
  }
  {
    const h = harness({ noMainIndex: true, incrementalOnly: true }); h.owner.loadMainKnowledgeBaseCards = () => { throw Error('missing base loader must not be called'); };
    const p = h.plan([{ op: 'move', noteId: 'Q', targetParentId: 'B' }]), r = await h.api.apply(h.owner, p);
    assert.equal(r.status, 'complete', JSON.stringify(r)); assert.deepEqual(h.indexes.map(row => [row.id, row.config.indexSource]), [['K', 'intermediate'], ['Q', 'main']]); checks++;
  }
  {
    const source = fs.readFileSync(resolveRuntimePath('main.js', root), 'utf8');
    const start = source.indexOf('MNKnowledgeBaseClass.prototype._refreshSearchCardIndex =');
    const end = source.indexOf('const rawId', start), guard = source.slice(start, end);
    assert.ok(start >= 0 && end > start); assert.match(guard, /expectedDbFolder/); assert.match(guard, /MNUtil\.dbFolder/);
    assert.match(guard, /expectedNotebookId/); assert.match(guard, /currentNotebookId/); assert.match(guard, /currentWindow/); assert.match(guard, /success:\s*false/); checks++;
  }
  {
    const h = harness({ corruptStorage: true }), p = h.plan([{ op: 'move', noteId: 'Q', targetParentId: 'B' }]);
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'failed'); assert.match(r.error, /file-readback-failed/); assert.equal(h.native.length, 0); checks++;
  }
  {
    const h = harness(); h.notes.get('E').originNoteId = 'LEFT'; h.notes.get('LEFT').zzindex = 256;
    const p = h.plan([{ op: 'rename', noteId: 'Q', title: 'ordinary change' }]), r = await h.api.apply(h.owner, p);
    assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(h.notes.get('E').noteTitle, 'LEFT'); assert.equal(h.api.snapshot(h.owner).archive.E.editable, false); checks++;
    const changed = h.plan([{ op: 'rename', noteId: 'E', title: 'blocked' }], 'protected-rename');
    await assert.rejects(h.api.apply(h.owner, changed), /protected-card-in-plan/); assert.equal(h.notes.get('E').noteTitle, 'LEFT'); checks++;
  }
  {
    const h = harness(); h.notes.get('E').originNoteId = 'LEFT'; h.notes.get('LEFT').zzindex = 256;
    for (const operations of [
      [{ op: 'move', noteId: 'Q', targetParentId: 'E' }]
    ]) { assert.throws(() => h.api.preview(h.owner, h.plan(operations)), /protected-card-in-plan/); checks++; }
    assert.equal(h.native.length, 0); checks++;
  }
  {
    const h = harness({ typed: true }); h.notes.get('C').originNoteId = 'LEFT'; h.notes.get('LEFT').zzindex = 256;
    const p = h.plan([{ op: 'move', noteId: 'Q', targetParentId: 'B' }]); assert.throws(() => h.api.preview(h.owner, p), /protected-card-in-plan:C/); assert.equal(h.native.length, 0); checks++;
  }
  {
    const h = harness(); h.notes.get('E').groupNoteId = 'OTHER'; const p = h.plan([{ op: 'rename', noteId: 'Q', title: 'allowed beside merged card' }]);
    assert.equal((await h.api.apply(h.owner, p)).status, 'complete'); assert.equal(h.api.snapshot(h.owner).archive.E.protectionReason, 'merged-card'); checks++;
    await assert.rejects(h.api.apply(h.owner, h.plan([{ op: 'rename', noteId: 'E', title: 'blocked merged card' }], 'merged-target')), /protected-card-in-plan/); checks++;
  }
  {
    const h = harness(); detachedRecord(h, 'OTHERROOT', null, { title: 'second visible root' });
    detachedRecord(h, 'INTERNAL', 'Q'); detachedRecord(h, 'CHAIN', 'INTERNAL'); const s = h.api.snapshot(h.owner);
    assert.equal(s.nodes.length, 12); assert.deepEqual(copy(s.roots), ['OTHERROOT', 'ROOT']); assert.equal(s.archive.INTERNAL, undefined); checks++;
    assert.deepEqual(copy(s.archive.Q.mergedRecords.map(n => n.id)), ['CHAIN', 'INTERNAL']); assert.equal(s.archive.Q.mergedRecords[1].native.comments[0].text, 'complete internal original comments'); checks++;
    assert.equal(s.archive.Q.mergedRecords[1].native.excerpt.excerptPic.selection[0].height, 5); assert.equal(s.archive.Q.mergedRecords[1].protectionReason, 'merged-card'); checks++;
    assert.throws(() => h.api.preview(h.owner, h.plan([{ op: 'rename', noteId: 'INTERNAL', title: 'not a visible card' }])), /missing|unknown/); assert.equal(h.native.length, 0); checks++;
    const p = h.plan([{ op: 'rename', noteId: 'Q', title: 'new owner title' }]), before = h.api.snapshot(h.owner);
    h.notes.get('INTERNAL').comments[0].text = 'edited complete internal text'; const changed = h.api.snapshot(h.owner);
    assert.notEqual(changed.revision, before.revision); assert.notEqual(changed.nodes.find(n => n.id === 'Q').contentDigest, before.nodes.find(n => n.id === 'Q').contentDigest); checks++;
    assert.throws(() => h.api.preview(h.owner, p), /stale-plan/); assert.equal(h.native.length, 0); checks++;
  }
  {
    const h = harness({ corruptMergedRecord: true }); detachedRecord(h, 'INTERNAL', 'Q');
    const p = h.plan([{ op: 'move', noteId: 'Q', targetParentId: 'B' }]), r = await h.api.apply(h.owner, p);
    assert.equal(r.status, 'uncertain'); assert.match(r.error, /content|mismatch/); assert.equal(h.indexes.length, 0); checks++;
  }
  {
    const h = harness(); detachedRecord(h, 'REFROOT', 'Q', { reference: true });
    const s = h.api.snapshot(h.owner); assert.equal(s.nodes.length, 12); assert.ok(s.roots.includes('REFROOT')); assert.equal(s.archive.REFROOT.protectionReason, 'origin-linked'); checks++;
  }
  for (const records of [
    [['INTERNAL', 'MISSING']],
    [['INTERNAL', 'CHAIN'], ['CHAIN', 'INTERNAL']],
    [['INTERNAL', 'Q', { realOwner: 'A' }]]
  ]) {
    const h = harness(); for (const [id, ownerId, options] of records) detachedRecord(h, id, ownerId, options);
    assert.throws(() => h.api.snapshot(h.owner), /merged-owner-unavailable|merged-owner-cycle|merged-owner-ambiguous/); assert.equal(h.native.length, 0); checks++;
  }
  {
    // These flag values replay the Mac observations with anonymous fixture identities.
    const h = harness({ noMainIndex: true });
    h.notes.get('LEFT').zzindex = 256; h.notes.get('RIGHT').originNoteId = 'LEFT';
    h.notes.get('E').zzindex = 515; h.notes.get('E').originNoteId = 'ORIGIN';
    h.notes.set('ORIGIN', { noteId: 'ORIGIN', notebookId: 'OTHER', originNoteId: null, groupNoteId: null, zzindex: -2147482877, zType: 0, _ownTitle: '', _ownComments: [] });
    const before = h.api.snapshot(h.owner);
    assert.equal(before.archive.RIGHT.reference.resolvedSourceNoteId, 'LEFT'); assert.equal(before.archive.E.reference.resolvedSourceNoteId, 'ORIGIN'); assert.equal(before.archive.E.editable, false); checks++;
    assert.equal(before.archive.E.reference.facts.originChain[0].zzindex, -2147482877); assert.equal(before.archive.E.reference.facts.originHasReferenceBit8, true); checks++;
    const bad = h.plan([{ op: 'rename', noteId: 'RIGHT', title: 'forbidden direct alias edit' }], 'bad-alias');
    await assert.rejects(h.api.apply(h.owner, bad), /protected-card-in-plan/); assert.equal(h.native.length, 0); checks++;
    const p = h.plan([{ op: 'rename', noteId: 'LEFT', title: 'renamed ordinary source' }, { op: 'move', noteId: 'E', targetParentId: 'C' },
      { op: 'move', noteId: 'RIGHT', targetParentId: 'B' }, { op: 'rename', noteId: 'UNTITLED', title: 'independent text' }], 'mixed-origin-physical');
    const preview = h.api.preview(h.owner, p);
    assert.deepEqual(copy(preview.changes[0].relatedTitleChanges), [{ noteId: 'RIGHT', sourceNoteId: 'LEFT', beforeTitle: 'LEFT', afterTitle: 'renamed ordinary source' }]); checks++;
    const exported = h.exports.length, result = await h.api.apply(h.owner, p);
    assert.equal(result.status, 'complete', JSON.stringify(result)); assert.equal(result.index.status, 'complete'); assert.equal(h.exports.length - exported, 4); checks++;
    assert.equal(h.notes.get('RIGHT').noteTitle, 'renamed ordinary source'); assert.equal(h.notes.get('RIGHT').parentNote.noteId, 'B'); assert.equal(h.notes.get('E').parentNote.noteId, 'C'); assert.equal(h.notes.get('E').excerptPic.hash, 'pixels'); checks++;
    assert.ok(!h.native.some(row => row[0] === 'sync' && ['RIGHT', 'E'].includes(row[1]))); assert.equal(h.undo.length, 1); checks++;
    const after = JSON.parse(h.files.get(result.afterPath)); assert.deepEqual(after.archive.E.native, copy(before.archive.E.native)); assert.equal(after.archive.RIGHT.native.title, 'renamed ordinary source'); checks++;
  }
  {
    const h = harness({ noMainIndex: true }); h.notes.get('E').zzindex = 515;
    const before = h.api.snapshot(h.owner); assert.equal(before.archive.E.editable, true); assert.equal(before.archive.E.reference.originLinked, false); checks++;
    const p = h.plan([{ op: 'rename', noteId: 'E', title: 'independent originNil image' }, { op: 'move', noteId: 'E', targetParentId: 'B' }]);
    const result = await h.api.apply(h.owner, p); assert.equal(result.status, 'complete', JSON.stringify(result)); assert.equal(h.notes.get('E').excerptPic.hash, 'pixels'); checks++;
  }
  {
    const h = harness({ typed: true }); h.notes.get('K').zzindex = 256; h.notes.get('RIGHT').originNoteId = 'K';
    const p = h.plan([{ op: 'move', noteId: 'K', targetParentId: 'B' }]); const beforeExports = h.exports.length, result = await h.api.apply(h.owner, p);
    assert.equal(result.status, 'complete', JSON.stringify(result)); assert.equal(result.index.status, 'complete'); checks++;
    const after = JSON.parse(h.files.get(result.afterPath)); assert.deepEqual(after.archive.RIGHT.relations, after.archive.K.relations); assert.equal(after.nodes.find(n => n.id === 'RIGHT').parentId, 'A'); checks++;
    assert.ok(!h.native.some(row => row[0] === 'sync' && row[1] === 'RIGHT')); assert.equal(h.exports.length - beforeExports, 4); checks++;
  }
  {
    const h = harness(); h.notes.get('E').originNoteId = 'MISSING';
    const s = h.api.snapshot(h.owner); assert.equal(s.archive.E.reference.facts.state, 'unknown'); assert.equal(s.archive.E.editable, false); assert.equal(s.archive.E.reference.resolvedSourceNoteId, null); checks++;
    await assert.rejects(h.api.apply(h.owner, h.plan([{ op: 'rename', noteId: 'E', title: 'unknown origin' }])), /protected-card-in-plan/); checks++;
    const result = await h.api.apply(h.owner, h.plan([{ op: 'move', noteId: 'E', targetParentId: 'B' }], 'unknown-origin-physical'));
    assert.equal(result.status, 'complete', JSON.stringify(result)); assert.equal(h.notes.get('E').excerptPic.hash, 'pixels'); checks++;
  }
  {
    const h = harness(); h.notes.get('E').originNoteId = 'LEFT'; h.notes.get('LEFT').zzindex = 0;
    const s = h.api.snapshot(h.owner); assert.equal(s.archive.E.reference.isReference, true); assert.equal(s.archive.E.reference.resolvedSourceNoteId, null); assert.equal(s.archive.E.editable, false); checks++;
  }
  {
    const h = harness({ rawRows: [] }), before = h.api.snapshot(h.owner);
    assert.equal(before.archive.E.reference.facts.ownIdentityKnown, false); assert.equal(before.archive.E.editable, false); checks++;
    await assert.rejects(h.api.apply(h.owner, h.plan([{ op: 'move', noteId: 'E', targetParentId: 'B' }])), /protected-card-in-plan/); assert.equal(h.native.length, 0); checks++;
  }
  {
    const h = harness(); h.notes.get('E').originNoteId = 'LEFT'; h.notes.get('LEFT').zzindex = 256;
    const before = h.api.snapshot(h.owner), p = h.plan([{ op: 'move', noteId: 'UNTITLED', targetParentId: 'A', beforeSiblingId: 'E' }]);
    const result = await h.api.apply(h.owner, p); assert.equal(result.status, 'complete', JSON.stringify(result)); assert.equal(result.index.status, 'complete'); checks++;
    assert.deepEqual(h.notes.get('A').childNotes.map(n => n.noteId), ['LEFT', 'Q', 'RIGHT', 'UNTITLED', 'E']);
    const after = JSON.parse(h.files.get(result.afterPath)); assert.deepEqual(after.archive.E.native, copy(before.archive.E.native)); assert.deepEqual(after.archive.E.relations, copy(before.archive.E.relations)); assert.deepEqual(after.archive.E.belonging, copy(before.archive.E.belonging)); checks++;
    const target = h.plan([{ op: 'move', noteId: 'UNTITLED', targetParentId: 'E' }], 'still-no-origin-target');
    await assert.rejects(h.api.apply(h.owner, target), /protected-card-in-plan:E/); checks++;
  }
  {
    const h = harness(); h.notes.get('E').groupNoteId = 'OTHER';
    assert.throws(() => h.api.preview(h.owner, h.plan([{ op: 'move', noteId: 'UNTITLED', targetParentId: 'A', beforeSiblingId: 'E' }])), /protected-card-in-plan:E/); assert.equal(h.native.length, 0); checks++;
  }
  {
    const h = harness(); h.options.rawRows = [...h.notes.values()].filter(n => n.noteId !== 'E').map(n => ({ id: n.noteId, studySetId: n.notebookId, zzindex: 0, originNoteId: n.originNoteId, groupNoteId: n.groupNoteId, zType: 0 }));
    assert.throws(() => h.api.preview(h.owner, h.plan([{ op: 'move', noteId: 'UNTITLED', targetParentId: 'A', beforeSiblingId: 'E' }])), /protected-card-in-plan:E/); assert.equal(h.native.length, 0); checks++;
  }
  {
    const h = harness();
    for (let index = 0; index < 240; index++) { const n = detachedRecord(h, 'UNRELATED-' + index, null); n.originNoteId = null; n.comments = []; }
    const p = h.plan([{ op: 'rename', noteId: 'Q', title: 'local rename' }, { op: 'rename', noteId: 'UNTITLED', title: 'local body title' }, { op: 'move', noteId: 'E', targetParentId: 'C' }]);
    const exports = h.exports.length, r = await h.api.apply(h.owner, p);
    assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(r.index.status, 'complete'); checks++;
    assert.equal(h.groupInventoryReads, 0, 'no full SDK notebook inventory scan inside the native undo group'); checks++;
    assert.ok(h.groupNativeReads < 160, 'local native reads must not scale with unrelated cards: ' + h.groupNativeReads); checks++;
    assert.equal(h.exports.length - exports, 4, 'preflight, final fresh authority and whole-index start/end scopes only'); checks++;
    assert.equal(h.savedbCalls, h.exports.length, 'all authority scopes are outside native undo grouping'); checks++;
  }
  {
    const h = harness(), original = h.notes.get('C').addChild;
    h.notes.get('C').addChild = n => { original(n); h.notes.get('LEFT').comments.push({ type: 'text', text: 'unrequested remote side effect' }); };
    const r = await h.api.apply(h.owner, h.plan([{ op: 'move', noteId: 'E', targetParentId: 'C' }]));
    assert.equal(r.status, 'failed'); assert.match(r.error, /final-complete-snapshot-mismatch/); checks++;
    assert.equal(r.completed.length, 1); assert.equal(r.requiresRecovery, true); assert.equal(r.index.status, 'not-started'); assert.equal(h.indexes.length, 0); checks++;
  }
  {
    const h = harness(), n = h.notes.get('Q'), descriptor = Object.getOwnPropertyDescriptor(n, 'noteTitle');
    Object.defineProperty(n, 'noteTitle', { ...descriptor, set(value) { descriptor.set(value); h.notes.get('ROOT').childNotes.reverse(); } });
    const r = await h.api.apply(h.owner, h.plan([{ op: 'rename', noteId: 'Q', title: 'rename with unexpected root-child order' }]));
    assert.equal(r.status, 'failed'); assert.match(r.error, /final-complete-snapshot-mismatch/); assert.equal(h.indexes.length, 0); checks++;
  }
  {
    const h = harness(), original = h.notes.get('C').addChild;
    h.notes.get('C').addChild = n => { original(n); h.notes.get('Q').zzindex = 256; };
    const before = h.exports.length, r = await h.api.apply(h.owner, h.plan([{ op: 'move', noteId: 'E', targetParentId: 'C' }]));
    assert.equal(r.status, 'failed'); assert.match(r.error, /final-complete-snapshot-mismatch/); checks++;
    assert.equal(h.exports.length - before, 3, 'plan capture plus fresh preflight and final flag authority'); assert.equal(h.indexes.length, 0); checks++;
  }
  {
    const h = harness(), original = h.owner.refreshSearchCardIndex;
    h.owner.refreshSearchCardIndex = async (...args) => { const result = await original(...args); h.notes.get('LEFT').comments.push({ type: 'text', text: 'out of target index mutation' }); return result; };
    const r = await h.api.apply(h.owner, h.plan([{ op: 'rename', noteId: 'Q', title: 'index boundary proof' }]));
    assert.equal(r.status, 'complete'); assert.equal(r.index.status, 'failed'); assert.match(r.index.error, /index-mutated-cards/); checks++;
    assert.ok(h.indexes.length > 0); checks++;
  }
  {
    const h = harness(), original = h.owner.refreshSearchCardIndex;
    h.owner.refreshSearchCardIndex = async (...args) => { const result = await original(...args); h.notes.get('Q').comments.push({ type: 'text', text: 'target body mutation' }); return result; };
    const r = await h.api.apply(h.owner, h.plan([{ op: 'rename', noteId: 'Q', title: 'index target proof' }]));
    assert.equal(r.status, 'complete'); assert.equal(r.index.status, 'failed'); assert.match(r.index.error, /index-target-mutated-cards/); assert.equal(r.index.completed.length, 0); checks++;
  }
  {
    const h = harness(); h.notes.get('E').originNoteId = 'ORIGIN';
    h.notes.set('ORIGIN', { noteId: 'ORIGIN', notebookId: 'OTHER', originNoteId: null, groupNoteId: null, zzindex: 256, zType: 0, _ownTitle: 'external source title', _ownComments: [{ type: 'text', text: 'external source body' }] });
    h.owner.loadMainKnowledgeBaseCards = () => ({ cards: [{ id: 'E' }] });
    h.files.set('/db/data/kb-search-index.json', JSON.stringify(h.owner.loadMainKnowledgeBaseCards()));
    h.owner.refreshSearchCardIndex = async (id, config) => { h.indexes.push({ id, config }); h.notes.get('ORIGIN')._ownComments.push({ type: 'text', text: 'unexpected source write' }); return { success: true }; };
    const r = await h.api.apply(h.owner, h.plan([{ op: 'move', noteId: 'E', targetParentId: 'C' }]));
    assert.equal(r.status, 'complete'); assert.equal(r.index.status, 'failed'); assert.match(r.index.error, /index-target-mutated-cards/); assert.equal(r.index.completed.length, 0); checks++;
  }
  {
    const h = harness(); detachedRecord(h, 'INTERNAL', 'Q'); const original = h.owner.refreshSearchCardIndex;
    h.owner.refreshSearchCardIndex = async (...args) => { const result = await original(...args); h.notes.get('INTERNAL').comments[0].text = 'index touched merged record'; return result; };
    const r = await h.api.apply(h.owner, h.plan([{ op: 'rename', noteId: 'Q', title: 'index merged owner' }]));
    assert.equal(r.status, 'complete'); assert.equal(r.index.status, 'failed'); assert.match(r.index.error, /index-target-mutated-cards/); assert.equal(r.index.completed.length, 0); checks++;
  }
  {
    const h = harness(), original = h.notes.get('C').addChild;
    h.notes.get('C').addChild = n => { original(n); detachedRecord(h, 'UNREQUESTED-INTERNAL', 'Q'); };
    const r = await h.api.apply(h.owner, h.plan([{ op: 'move', noteId: 'E', targetParentId: 'C' }]));
    assert.equal(r.status, 'failed'); assert.match(r.error, /final-complete-snapshot-mismatch/); assert.equal(h.indexes.length, 0); checks++;
    assert.equal(r.requiresRecovery, true); checks++;
  }
  {
    const h = harness(), backing = { noteId: 'BACKING', notebookId: 'STUDY', groupNoteId: 'Q', originNoteId: null, excerptPic: { hash: 'retained backing image' } };
    h.notes.set('BACKING', backing); h.notes.get('Q').comments.push({ type: 'LinkNote', noteid: 'BACKING', text: 'native backing excerpt' });
    const original = h.owner.refreshSearchCardIndex;
    h.owner.refreshSearchCardIndex = async (...args) => { const result = await original(...args); backing.excerptPic.hash = 'changed backing image'; return result; };
    const r = await h.api.apply(h.owner, h.plan([{ op: 'rename', noteId: 'Q', title: 'index backing excerpt owner' }]));
    assert.equal(r.status, 'complete'); assert.equal(r.index.status, 'failed'); assert.match(r.index.error, /index-target-mutated-cards/); assert.equal(r.index.completed.length, 0); checks++;
  }
  {
    const h = harness(); h.owner.loadMainKnowledgeBaseCards = () => ({ cards: [{ id: 'Q' }, { id: 'Q' }] });
    assert.deepEqual(copy(h.api.sourceMembership(h.owner).get('Q')), ['main'], 'duplicate stored index rows are one membership, not duplicate recovery tasks'); checks++;
  }
  {
    const h = harness();
    vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseExcerptWorkflow.js', root), 'utf8'), h.c);
    const rootNote = h.notes.get('ROOT'), ordinary = h.notes.get('UNTITLED');
    ordinary.noteTitle = 'MNKB 摘录登记 · v1';
    const beforeCount = h.api.snapshot(h.owner).nodes.length;
    const branch = {noteId:'REGISTRY', notebookId:'STUDY', noteTitle:'重命名后的工作流记录', parentNote:rootNote, childNotes:[],
      comments:[{type:'TextNote', text:'MNKB_EXCERPT_BINDING_V1:' +
        JSON.stringify({version:1, epoch:'EPOCH', branchNoteId:'REGISTRY', rootNoteId:'ROOT', studySetId:'STUDY'})}]};
    const child = {noteId:'REGISTRY-CHILD', notebookId:'STUDY', parentNote:branch, childNotes:[]};
    rootNote.childNotes.splice(1, 0, branch);
    branch.childNotes.push(child);
    h.notes.set(branch.noteId, branch); h.notes.set(child.noteId, child);
    h.c.MNUtil.currentNotebook.notes.push(branch, child);
    const before = h.api.snapshot(h.owner);
    assert.equal(before.nodes.length, beforeCount);
    assert.deepEqual(copy(before.nodes.find(n => n.id === 'ROOT').children), ['A','B','C']);
    assert.equal(before.archive.REGISTRY, undefined);
    assert.equal(before.archive['REGISTRY-CHILD'], undefined);
    assert.equal(before.archive.UNTITLED.native.title, ordinary.noteTitle);
    const plan = h.plan([{op:'move', noteId:'C', targetParentId:'ROOT', beforeSiblingId:'B'}]);
    const result = await h.api.apply(h.owner, plan);
    assert.equal(result.status, 'complete', JSON.stringify(result));
    assert.equal(branch.parentNote, rootNote);
    assert.deepEqual(branch.childNotes, [child]);
    assert.deepEqual(rootNote.childNotes.map(n => n.noteId), ['A', 'REGISTRY', 'C', 'B']);
    rootNote.childNotes.splice(rootNote.childNotes.indexOf(branch), 1);
    assert.throws(() => h.api.snapshot(h.owner), /organization-registry-native-topology-invalid/);
    checks += 10;
  }
  {
    const h = headerHarness(), legacy = h.api.snapshot(h.owner); assert.ok(h.managerReads > 0); checks++;
    h.reset(); h.c.MNComment = h.sdk; const fast = h.api.snapshot(h.owner);
    assert.deepEqual(copy(fast), copy(legacy), 'raw header-only fields, type, archive, digest and revision equal the real legacy parser'); checks++;
    assert.equal(h.managerReads, 0); assert.equal(h.fieldReads, 0); checks++;
    assert.deepEqual(copy(fast.archive.Q.fields), ['所属', '包含', '相关链接']); assert.equal(fast.archive.Q.type, '归类'); checks++;
  }
  for (const change of [
    h => h.notes.get('Q').comments.push({ type: 'TextNote', text: 'retained ordinary body' }),
    h => h.notes.get('Q').comments.push({ type: 'HtmlComment', text: 'unknown raw wrapper type' }),
    h => { h.notes.get('Q').comments[0].medialst = ['private-media']; },
    h => { h.notes.get('Q').comments[0].html = '<img src="private-media">'; },
    h => { h.notes.get('Q').comments[0].unknownMetadata = true; },
    h => { h.notes.get('Q').excerptPic = { hash: 'original image' }; }
  ]) {
    const h = headerHarness(); change(h); const legacy = h.api.snapshot(h.owner); h.reset(); h.c.MNComment = h.sdk;
    const current = h.api.snapshot(h.owner); assert.deepEqual(copy(current), copy(legacy)); assert.ok(h.managerReads > 0, 'complex/unknown/media data retains legacy parsing'); checks++;
  }
  {
    const h = headerHarness(), internal = detachedRecord(h, 'HEADER-MERGED', 'Q');
    internal.comments = [];
    Object.defineProperty(internal, 'MNComments', { get() { return []; } });
    const legacy = h.api.snapshot(h.owner); h.reset(); h.c.MNComment = h.sdk;
    const current = h.api.snapshot(h.owner); assert.deepEqual(copy(current), copy(legacy)); checks++;
    assert.ok(h.managerById.get('Q') > 0, 'a header-only owner of merged records must still receive legacy owner parsing'); checks++;
  }
  {
    const h = headerHarness(); h.notes.get('Q').realGroupNoteIdForTopicId = () => 'A';
    const legacy = h.api.snapshot(h.owner); h.reset(); h.c.MNComment = h.sdk;
    assert.deepEqual(copy(h.api.snapshot(h.owner)), copy(legacy)); assert.ok(h.managerById.get('Q') > 0, 'realGroup-only protected objects retain legacy comment parsing'); checks++;
  }
  {
    const h = inferenceHarness();
    assert.equal(h.T.getNoteType(h.child), '定义'); assert.equal(h.T.getNoteType(h.child, true, false), undefined, 'direct title inspection does not reuse inferred cache'); checks++;
    const before = h.api.snapshot(h.owner), childNative = copy(before.archive.K.native);
    const r = await h.api.apply(h.owner, h.plan([{ op: 'rename', noteId: 'A', title: '“A”相关命题' }]));
    assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(r.index.status, 'complete'); checks++;
    assert.equal(h.indexed.get('K').type, '命题'); assert.equal(h.indexed.get('D').type, '命题'); checks++;
    assert.ok(r.index.jobs.some(job => job.id === 'K' && job.source === 'main')); assert.ok(r.index.jobs.some(job => job.id === 'K' && job.source === 'intermediate')); checks++;
    const after = h.api.snapshot(h.owner); assert.deepEqual(copy(after.archive.K.native), childNative); assert.equal(after.archive.K.type, '定义', 'runtime archive type remains direct title/color, not inherited index type'); checks++;
    assert.equal(h.T.getNoteType(h.child), '命题'); assert.equal(h.T.getNoteType(h.child, true, false), undefined); assert.equal(h.native.length, 0, 'ancestor title edit does not invoke child native relinking'); checks++;
    assert.equal(h.load().snapshot(h.owner).revision, after.revision, 'cold module direct snapshot remains stable after index inference'); checks++;
    assert.deepEqual(h.indexed.get('FOREIGN'), h.originalForeign); assert.ok(!h.indexes.some(job => job.id === 'FOREIGN')); checks++;
  }
  {
    const h = inferenceHarness(); assert.equal(h.T.getNoteType(h.notes.get('D')), '定义'); const before = h.api.snapshot(h.owner);
    const r = await h.api.apply(h.owner, h.plan([{ op: 'move', noteId: 'Q', targetParentId: 'B' }]));
    assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(r.index.status, 'complete'); checks++;
    assert.equal(h.indexed.get('D').type, '命题'); assert.ok(r.index.jobs.some(job => job.id === 'D')); checks++;
    assert.deepEqual(copy(h.api.snapshot(h.owner).archive.D.native), copy(before.archive.D.native)); assert.ok(!h.native.some(row => row[1] === 'D'), 'plain descendant has no native write'); checks++;
  }
  {
    const h = inferenceHarness(); h.notes.get('D').noteTitle = '【命题】explicit independent child';
    h.T.getNoteType(h.child); h.T.getNoteType(h.notes.get('D'));
    const r = await h.api.apply(h.owner, h.plan([{ op: 'rename', noteId: 'A', title: '“A”相关命题' }]));
    assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(r.index.status, 'complete'); checks++;
    assert.ok(r.index.jobs.some(job => job.id === 'K'), 'unstructured child remains an index dependency'); checks++;
    assert.ok(!r.index.jobs.some(job => job.id === 'D'), 'explicit self-typed unchanged child needs no ancestor refresh'); checks++;
    assert.ok(r.index.jobs.some(job => job.id === 'A'), 'directly changed title remains indexed regardless of direct self type'); checks++;
    assert.equal(h.indexed.get('K').type, '命题'); checks++;
  }
  for (const separator of [';', '；']) {
    const h = inferenceHarness(); h.child.noteTitle = '【命题】{{source}}' + separator + ' plain child';
    assert.equal(h.child.title, 'plain child'); assert.equal(h.T.getNoteType(h.child), '定义'); checks++;
    const before = copy(h.api.snapshot(h.owner).archive.K.native);
    const r = await h.api.apply(h.owner, h.plan([{ op: 'rename', noteId: 'A', title: '“A”相关命题' }]));
    assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(r.index.status, 'complete'); checks++;
    assert.ok(r.index.jobs.some(job => job.id === 'K'), 'raw apparent prefix removed by the SDK must not hide an inherited-type dependency'); checks++;
    assert.equal(h.indexed.get('K').type, '命题'); assert.deepEqual(copy(h.api.snapshot(h.owner).archive.K.native), before); checks++;
  }
  for (const separator of [';', '；']) {
    const h = inferenceHarness(); h.child.noteTitle = '【命题 >> direct】' + separator + ' 正文';
    assert.equal(h.child.title, '【命题 >> direct】; 正文'); assert.equal(h.T.getNoteType(h.child), '命题'); checks++;
    const r = await h.api.apply(h.owner, h.plan([{ op: 'rename', noteId: 'A', title: '“A”相关命题' }]));
    assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(r.index.status, 'complete'); checks++;
    assert.ok(!r.index.jobs.some(job => job.id === 'K'), 'ordinary multi-title explicit type is independent of ancestor type'); checks++;
    assert.ok(r.index.jobs.some(job => job.id === 'D'), 'unstructured sibling still depends on ancestor'); checks++;
  }
  {
    const h = harness(), p = h.plan([{ op: 'rename', noteId: 'Q', title: 'legacy blocked' }]);
    p.before.schema = 'mnkb.organization-snapshot.v1';
    const raw = { ...p.before }; delete raw.revision; p.before.revision = hash(h.c.KnowledgeBasePlanCore.canonical(raw)); const savedFiles = JSON.stringify([...h.files]);
    assert.throws(() => h.api.preview(h.owner, p), /snapshot-v1-read-only/);
    await assert.rejects(() => h.api.apply(h.owner, p), /snapshot-v1-read-only/);
    assert.equal(h.native.length, 0); assert.equal(h.undo.length, 0); assert.equal(h.indexes.length, 0); assert.equal(JSON.stringify([...h.files]), savedFiles); checks++;
  }
  {
    const h = harness(), child = h.notes.get('E'), rootNote = { ...h.notes.get('ROOT'), noteId: 'EMPTYROOT', noteTitle: 'new root', parentNote: null, childNotes: [child], originNoteId: null, groupNoteId: null };
    rootNote.note = rootNote; rootNote.realGroupNoteIdForTopicId = () => rootNote.noteId;
    child.parentNote.childNotes = child.parentNote.childNotes.filter(n => n !== child); child.parentNote = rootNote;
    h.notes.set(rootNote.noteId, rootNote); h.c.MNUtil.currentNotebook.notes.push(rootNote);
    const before = h.api.snapshot(h.owner), add = h.notes.get('B').addChild;
    h.notes.get('B').addChild = n => { add(n); h.c.MNUtil.currentNotebook.notes.reverse(); };
    const r = await h.api.apply(h.owner, h.plan([{ op: 'move', noteId: 'E', targetParentId: 'B' }]));
    assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(r.index.status, 'complete');
    const after = h.api.snapshot(h.owner); assert.equal(after.schema, 'mnkb.organization-snapshot.v2'); assert.deepEqual(copy(after.roots), copy(before.roots)); assert.deepEqual(copy(after.nodes.find(n => n.id === 'EMPTYROOT').children), []); checks++;
    const p = h.plan([{ op: 'move', noteId: 'EMPTYROOT', targetParentId: 'B' }], 'root-move');
    const moved = await h.api.apply(h.owner, p); assert.equal(moved.status, 'complete', JSON.stringify(moved));
    assert.equal(moved.completed[0].beforeSiblingId, null); assert.equal(moved.completed[0].rootPlacement, 'native-version-recovery-required'); assert.equal(moved.recovery[0].rootPlacement, 'native-version-recovery-required'); checks++;
  }
  {
    const h = harness(), p = h.plan([{ op: 'rename', noteId: 'Q', title: 'new title' }]);
    const r = await h.api.apply(h.owner, p), originalAfter = JSON.parse(h.files.get(r.afterPath));
    for (const [file, key] of [[r.backupPath, 'beforeRevision'], [r.afterPath, 'afterRevision']]) {
      const value = JSON.parse(h.files.get(file)); value.schema = 'mnkb.organization-snapshot.v1'; delete value.revision; value.revision = hash(h.c.KnowledgeBasePlanCore.canonical(value)); h.files.set(file, JSON.stringify(value)); r[key] = value.revision;
    }
    h.files.set('/db/data/mnkb-organization/receipts/' + p.requestId + '.json', JSON.stringify(r));
    const preserved = JSON.stringify([...h.files]), writes = h.native.length, indexes = h.indexes.length;
    assert.equal(h.api.receipt(h.owner, p.requestId).afterRevision, r.afterRevision); checks++;
    await assert.rejects(() => h.api.retryIndex(h.owner, p.requestId), /snapshot-v1-read-only/);
    assert.equal(JSON.stringify([...h.files]), preserved); assert.equal(h.native.length, writes); assert.equal(h.indexes.length, indexes); checks++;
    h.files.set(r.afterPath, JSON.stringify(originalAfter)); r.afterRevision = originalAfter.revision; h.files.set('/db/data/mnkb-organization/receipts/' + p.requestId + '.json', JSON.stringify(r));
    assert.throws(() => h.api.receipt(h.owner, p.requestId), /snapshot-version-mismatch/); checks++;
  }
  {
    const h = harness(), files = h.files.size, reads = h.savedbCalls;
    assert.deepEqual(copy(h.api.identity(h.owner)), { schema: 'mnkb.organization-identity.v1', studySetId: 'STUDY', databaseFolder: '/db' });
    assert.equal(h.files.size, files); assert.equal(h.savedbCalls, reads); assert.equal(h.exports.length, 0); assert.equal(h.native.length, 0); assert.equal(h.indexes.length, 0); checks++;
    assert.throws(() => h.api.identity({ window: {} }), /window-changed/); checks++;
  }
  {
    const h = harness(), extra = detachedRecord(h, 'aRoot', null); extra.originNoteId = null;
    const s = h.api.snapshot(h.owner), raw = { ...s }; delete raw.revision;
    assert.deepEqual(copy(s.roots), ['ROOT', 'aRoot']); assert.deepEqual(copy(s.nodes.map(n => n.id)), [...h.notes.keys()].sort());
    assert.equal(s.revision, hash(h.c.KnowledgeBasePlanCore.canonical(raw)), 'snapshot hash uses the same ID ordering as Core validation'); checks++;
  }
  console.log(`organization plan runtime: ${checks} checks passed`);
})().catch(error => { console.error(error); process.exitCode = 1; });
