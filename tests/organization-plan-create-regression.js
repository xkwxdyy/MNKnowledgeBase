'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), crypto = require('node:crypto');
const root = process.env.MNKB_TEST_ROOT || path.join(__dirname, '..'), hash = value => crypto.createHash('sha256').update(value).digest('hex'), copy = value => JSON.parse(JSON.stringify(value));
const STANDARDS = {
  归类: { colorIndex: 0, fields: ['所属', '相关思考', '包含'] }, 定义: { colorIndex: 2, fields: ['相关思考', '相关链接'] }, 命题: { colorIndex: 10, fields: ['证明', '相关思考', '关键词', '相关链接', '应用'] },
  例子: { colorIndex: 7, fields: ['证明', '相关思考', '关键词', '相关链接', '应用'] }, 反例: { colorIndex: 3, fields: ['反例', '相关思考', '关键词', '相关链接', '应用'] },
  思想方法: { colorIndex: 9, fields: ['原理', '相关思考', '关键词', '相关链接', '应用'] }, 问题: { colorIndex: 12, fields: ['问题详情', '研究脉络', '研究思路', '阶段结论', '相关思考', '相关链接'] }
};
let checks = 0;
function harness(options = {}) {
  const notes = new Map(), files = new Map(), nativeCalls = [], indexes = [], delays = [], inventoryReads = [], window = {}, owner = { window }; let group = false, committed = false, serial = 0, snapshots = 0;
  function make(noteId, title) {
    const n = { noteId, notebookId: 'STUDY', noteTitle: title, title, colorIndex: 12, docMd5: noteId.startsWith('NEW-') ? (options.dirtyCreation ? 'UNEXPECTED-DOCUMENT' : options.carrierDoc || null) : null,
      originNoteId: null, groupNoteId: null, startPage: noteId.startsWith('NEW-') && options.carrierDoc ? 0 : null, endPage: noteId.startsWith('NEW-') && options.carrierDoc ? 0 : null, parentNote: null, childNotes: [], comments: [] };
    n.note = n; n.realGroupNoteIdForTopicId = () => noteId;
    Object.defineProperty(n, 'title', { get() { return n.noteTitle; }, set(value) { n.noteTitle = value; } });
    n.addChild = child => { nativeCalls.push(['attach', child.noteId, noteId]); if (child.parentNote) child.parentNote.childNotes = child.parentNote.childNotes.filter(n => n !== child); n.childNotes.push(child); child.parentNote = n; };
    n.appendHtmlComment = () => { throw Error('JSON import must use configured templates, never appendHtmlComment'); };
    notes.set(noteId, n); return n;
  }
  function header(n, text) { n.comments.push({ type: 'HtmlNote', text, html: '<span>' + text + '</span>', noteid: n.noteId }); }
  function link(n, field, target, extra = {}) { n.comments.push({ type: 'TextNote', text: 'link ' + target, markdown: true, target, field, ...extra }); }
  const a = make('ROOT', '“existing”相关命题'), b = make('MANUAL', '“manual”相关命题'); a.colorIndex = b.colorIndex = 0;
  for (const field of STANDARDS.归类.fields) { header(a, field); header(b, field); }
  link(a, '所属', 'MANUAL'); link(b, '包含', 'ROOT', { auto: false, manual: true, parents: ['MANUAL'] });
  const T = { setNewImportedCardWidth(n) { assert(n.noteId.startsWith('NEW-')); nativeCalls.push(['width', n.noteId, 1072]); }, types: STANDARDS, isNSNullLike: value => value == null, getSafeComments: n => n.comments, getSafeCommentText: c => c.text || '', getSafeCommentType: c => c.type,
    getStandaloneNoteLinkInfoFromComment: c => c && c.target ? { noteId: c.target } : null, getRawCommentIndicesForManagerIndices: (n, indices) => indices,
    findFieldObjectByNormalizedName: (n, field) => ({ excludingFieldBlockIndexArr: n.comments.map((c, i) => c.field === field ? i : -1).filter(i => i >= 0) }),
    getNoteType(n) { const title = String(n.noteTitle || n.title || ''); if (/^“.*”相关/.test(title)) return '归类'; const match = title.match(/^【([^：>】]+)(?:[：>]|】)/); return match && STANDARDS[match[1].trim()] ? match[1].trim() : ''; },
    linkParentNote(n, force, accumulate, locked) {
      nativeCalls.push(['sync', n.noteId]); if (options.dropManualOnSync) notes.get('MANUAL').comments = notes.get('MANUAL').comments.filter(c => c.target !== 'ROOT');
      const type = locked || T.getNoteType(n); let parent = n.parentNote; if (!parent) return;
      if (type === '归类') { link(n, '所属', parent.noteId); link(parent, T.getNoteType(parent) === '归类' ? '包含' : '相关链接', n.noteId, { auto: true, manual: false, parents: [parent.noteId] }); }
      else { while (parent && T.getNoteType(parent) !== '归类') parent = parent.parentNote; if (parent) { link(n, '相关链接', parent.noteId); link(parent, '包含', n.noteId); } }
    }
  };
  T.normalizeFieldName = value => String(value).replace(/[:：]$/, '').trim();
  T.getLegacyCommentContentSignature = comment => JSON.stringify(Object.keys(comment).filter(key => key !== 'noteid').sort().map(key => [key,comment[key]]));
  const templateHeader = field => ({ type: 'HtmlNote', html: '<div class="configured-template">' + field + '</div>', text: field, ...(options.explicitEmptyMedia ? { medialst: [] } : {}) });
  T.getEmptyCardTemplateSpec = role => ({ templateId: 'TEMPLATE_' + role, fields: STANDARDS[role].fields.map(name => ({ name, signature: T.getLegacyCommentContentSignature(templateHeader(name)) })) });
  T.mergeTemplate = (n, role) => {
    if (options.failField) throw Error('field append failed');
    for (const field of STANDARDS[role].fields) { nativeCalls.push(['field',n.noteId,field]); n.comments.push({...templateHeader(field),noteid:n.noteId}); }
    if (options.corruptTemplate) options.corruptTemplate(n);
  };
  T.makeCard = (n, review, everyTime, opts) => { assert.equal(opts.undoGrouping,false);assert.equal(opts.requireSynchronous,true);assert.equal(opts.deferFinalIndexSync,true);T.mergeTemplate(n,opts.noteType);T.linkParentNote(n,true,false,opts.noteType);if(options.normalizeTitle)n.noteTitle=options.normalizeTitle(n.noteTitle);return n; };
  function visibleNotes() {
    let all = [...notes.values()].filter(n => {
      if (!n.noteId.startsWith('NEW-')) return true;
      if (options.delayedInventory && group) return false;
      if (options.visibleAfterDelay !== undefined && (group || delays.length < options.visibleAfterDelay)) return false;
      return !options.neverPublishNew;
    });
    if (options.hostPrepend && serial) all.sort((a, b) => {
      const aNew = a.noteId.startsWith('NEW-'), bNew = b.noteId.startsWith('NEW-');
      return aNew && bNew ? Number(b.noteId.slice(4)) - Number(a.noteId.slice(4)) : Number(bNew) - Number(aNew);
    });
    if (options.inventoryFilter) all = options.inventoryFilter(all, { group, committed, serial, delayCount: delays.length });
    return all;
  }
  function snapshot() {
    assert.equal(group, false, 'complete NativeReferences snapshot must happen outside the native create group'); snapshots++;
    const inventory = visibleNotes(), archive = {}, nodes = inventory.map(n => {
      const fields = n.comments.filter(c => c.type === 'HtmlNote').map(c => c.text), relations = {}, belonging = {};
      for (const field of ['所属', '相关链接', '包含']) relations[field] = [...new Set(n.comments.filter(c => c.field === field && c.target).map(c => c.target))].sort();
      for (const parentId of relations['所属']) { const parent = notes.get(parentId), c = parent && parent.comments.find(c => c.target === n.noteId && c.auto !== undefined); belonging[parentId] = c ? { auto: c.auto, manual: c.manual, parents: c.parents } : null; }
      const native = { title: n.noteTitle, colorIndex: n.colorIndex, docMd5: n.docMd5 || '', startPage: n.startPage, endPage: n.endPage, originNoteId: n.originNoteId, groupNoteId: n.groupNoteId, excerpt: null, comments: copy(n.comments), backingExcerpts: [] };
      archive[n.noteId] = { native, fields, relations, belonging, type: T.getNoteType(n), editable: !n.originNoteId, reference: { originLinked: !!n.originNoteId, facts: { ownIdentityKnown: true } }, mergedRecords: [] };
      return { id: n.noteId, parentId: n.parentNote ? n.parentNote.noteId : null, children: n.childNotes.map(c => c.noteId), title: n.noteTitle, contentDigest: hash(JSON.stringify({ ...native, title: undefined, comments: n.comments.filter(c => !c.target) })) };
    }).sort((a, b) => a.id.localeCompare(b.id));
    const value = { schema: 'mnkb.organization-snapshot.v2', studySetId: 'STUDY', complete: true, roots: inventory.filter(n => !n.parentNote).map(n => n.noteId).sort(), nodes, archive };
    return { ...value, revision: hash(c.Core.canonical(value)) };
  }
  const c = vm.createContext({ console, Map, Set, Promise, Date, KnowledgeBaseTemplate: T, MNNote: { new: n => n._wrapped || n }, Application: { sharedInstance: () => ({ refreshAfterDBChanged() {} }) },
    KnowledgeBaseMergeTransaction: { captureNativeExcerptSnapshot: n => n.excerptPic || n.excerptText ? JSON.stringify([n.excerptPic, n.excerptText]) : null },
    MNUtil: { currentWindow: window, currentNotebookId: 'STUDY', dbFolder: '/db', get currentNotebook() { const all = visibleNotes(); inventoryReads.push({ group, committed, ids: all.map(n => n.noteId) }); return { notes: options.rawNullParent ? all.map(n => ({ ...n, parentNote: n.parentNote || {}, _wrapped: n })) : all }; }, getNoteById: id => notes.get(id),
      string2data: value => ({ base64Encoding: () => Buffer.from(value).toString('base64') }), sha256FromBase64: value => hash(Buffer.from(value, 'base64')),
      undoGrouping(fn, id) { nativeCalls.push(['group', id]); group = true; try { fn(); } finally { group = false; committed = true; if (options.onCommit) options.onCommit({ notes, make, nativeCalls }); } },
      async delay(seconds) { assert.equal(group, false, 'inventory settling must happen after the synchronous native group'); delays.push(seconds); if (options.onDelay) options.onDelay({ notes, make, nativeCalls, delayCount: delays.length, context: c }); },
      isfileExists: p => files.has(p), readText: p => files.get(p),
      writeJSON(p, value) { if (options.failStorage) return false; files.set(p, JSON.stringify(value)); return true; } },
    Database: { sharedInstance: () => ({ createNoteWithTitleTopicid(title, studySetId) {
      nativeCalls.push(['create', title, studySetId]); assert.equal(group, true);
      if (options.returnExisting) return notes.get('ROOT'); const n = make('NEW-' + (++serial), title);
      if (options.onCreate) options.onCreate({ notes, make, note: n, serial });
      if (options.failCreateAfterNative || options.failOnCreateNumber === serial) return null; return n;
    } }) }
  });
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBasePlanCore.js', root), 'utf8'), c); c.Core = c.KnowledgeBasePlanCore;
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBasePlanRuntime.js', root), 'utf8'), c);
  Object.assign(c.KnowledgeBasePlanRuntime, { snapshot, paths: () => ({ directory: '/db/data/mnkb-organization', request: '/db/data/mnkb-organization/request.json', result: '/db/data/mnkb-organization/result.json' }), readJSON: p => files.has(p) ? JSON.parse(files.get(p)) : null });
  c.KnowledgeBaseIndexer = c.IntermediateKnowledgeIndexer = { buildIndexEntry(n, mode, options) { if (!n.noteTitle.trim()) { options.diagnostic.reason = 'empty-content'; return null; } return { id: n.noteId }; } };
  owner.refreshSearchCardIndex = async (id, config) => { indexes.push({ id, config }); if (options.switchDbOnIndex) c.MNUtil.dbFolder = '/other'; return { success: !options.failIndex || indexes.length > 1 }; };
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBasePlanCreate.js', root), 'utf8'), c); vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBasePlanEntry.js', root), 'utf8'), c);
  const api = c.KnowledgeBasePlanCreate;
  const profile = (syncRelations = true, indexSources = ['intermediate']) => ({ schema: 'mnkb.create-profile.v1', syncRelations, indexSources, types: { ...copy(STANDARDS), plain: { colorIndex: 12, fields: [] } } });
  const node = (alias, type, title, parent) => ({ alias, type, title, parent, contentState: 'empty' });
  const plan = (nodes = [node('CLASS', '归类', '“new”相关命题', { noteId: 'ROOT' }), node('DEF', '定义', '【定义】empty definition', { alias: 'CLASS' }), node('PROP', '命题', '【命题】empty proposition', { alias: 'CLASS' })], requestId = 'create-one', p = profile()) => ({ schema: 'mnkb.create-plan.v1', requestId, studySetId: 'STUDY', before: snapshot(), profile: p, nodes });
  return { api, entry: c.KnowledgeBasePlanEntry, plan, profile, node, owner, notes, files, nativeCalls, indexes, delays, inventoryReads, c, options, snapshot, get snapshots() { return snapshots; } };
}
(async () => {
  {
    const h=harness(), p=h.plan(), count=h.notes.size;let late;
    h.c.MNUtil.undoGrouping=fn=>{late=fn;};
    const r=await h.api.apply(h.owner,p);assert.equal(r.status,'failed');assert.match(r.error,/not-synchronous/);
    late();assert.equal(h.notes.size,count);assert.equal(h.api.receipt(h.owner,p.requestId).completed.length,0);
  }
  {
    const h = harness(), p = h.plan(); p.before.schema = 'mnkb.organization-snapshot.v1';
    p.before.roots.reverse(); const raw = { ...p.before }; delete raw.revision;
    p.before.revision = hash(h.c.Core.canonical(raw));
    assert.equal(h.c.Core.validateSnapshot(p.before).schema, 'mnkb.organization-snapshot.v1');
    assert.throws(() => h.api.prepare(p), /snapshot-v1-read-only/);
    assert.throws(() => h.api.preview(h.owner, p), /snapshot-v1-read-only/);
    await assert.rejects(h.api.apply(h.owner, p), /snapshot-v1-read-only/);
    assert.throws(() => h.entry.validateRequest({ schema: 'mnkb.organization-request.v1', requestId: 'legacy-create', action: 'createApply', plan: p, confirm: true }), /snapshot-v1-read-only/);
    assert.equal(h.nativeCalls.length, 0); assert.equal(h.files.size, 0); assert.equal(h.indexes.length, 0); checks++;
  }
  {
    const h = harness(), p = h.plan(); p.before.roots.reverse();
    assert.throws(() => h.api.prepare(p), /root/);
    assert.equal(h.nativeCalls.length, 0); assert.equal(h.files.size, 0); checks++;
  }
  {
    const Digest = require(resolveRuntimePath('KnowledgeBasePlanDigest.js', root));
    assert.equal(await Digest.ready(), true);
    assert.equal(Digest.backendName, 'hash-wasm@4.12.0');
    const legacy = harness(), fast = harness(), p = legacy.plan(), fastPlan = fast.plan();
    assert.deepEqual(copy(fastPlan), copy(p));
    const expectedPreview = legacy.api.preview(legacy.owner, p);
    const expectedReceipt = await legacy.api.apply(legacy.owner, p, { recoverySnapshotId: 'DIGEST-RECOVERY' });
    let digestCalls = 0;
    fast.c.KnowledgeBasePlanDigest = Object.freeze({ backendName: Digest.backendName, sha256(text) { digestCalls++; return Digest.sha256(text); } });
    fast.c.MNUtil.sha256FromBase64 = () => { throw Error('legacy-hash-must-not-run'); };
    fast.c.MNUtil.string2data = () => { throw Error('legacy-data-conversion-must-not-run'); };
    const preview = fast.api.preview(fast.owner, fastPlan);
    assert.deepEqual(copy(preview), copy(expectedPreview));
    assert.equal(preview.planHash, hash(fast.c.Core.canonical(fastPlan)));
    const receipt = await fast.api.apply(fast.owner, fastPlan, { recoverySnapshotId: 'DIGEST-RECOVERY' });
    assert.equal(receipt.status, 'complete', JSON.stringify(receipt));
    assert.equal(receipt.index.status, 'complete');
    assert.deepEqual(copy(receipt), copy(expectedReceipt), 'the same SHA backend preserves every UUID, revision, plan hash and recovery receipt field');
    assert.deepEqual(fast.nativeCalls, legacy.nativeCalls);
    assert.deepEqual([...fast.files], [...legacy.files], 'the durable before/after archives and creation journal remain byte-identical');
    assert.deepEqual(copy(fast.api.receipt(fast.owner, fastPlan.requestId)), copy(receipt));
    const writes = fast.nativeCalls.length, durable = [...fast.files];
    assert.deepEqual(copy(await fast.api.apply(fast.owner, fastPlan)), { ...copy(receipt), replayed: true });
    assert.equal(fast.nativeCalls.length, writes, 'a replay cannot create or relink a second set of UUIDs');
    assert.deepEqual([...fast.files], durable, 'read-only receipt/replay cannot rewrite the durable files');
    assert.ok(digestCalls > 0, 'the actual private Digest implementation is selected');
    for (const invalid of [{}, { sha256() { throw Error('private-digest-failure'); } }]) {
      const broken = harness(); let legacyCalls = 0;
      broken.c.KnowledgeBasePlanDigest = Object.freeze(invalid);
      broken.c.MNUtil.sha256FromBase64 = value => { legacyCalls++; return hash(Buffer.from(value, 'base64')); };
      assert.throws(() => broken.api.preview(broken.owner, broken.plan()), /sha256|private-digest-failure/);
      assert.equal(legacyCalls, 0, 'a present invalid or failing private Digest cannot fall back to another backend');
      assert.equal(broken.nativeCalls.length, 0);
    }
    checks++;
  }
  for (const malformed of ['\ud800', '\udc00', '\udc00\ud800', '\ud800x', 'x\udc00', '𝒜\ud800']) {
    const h = harness(), p = h.plan([h.node('BAD', 'plain', malformed, null)], 'invalid-new-title', h.profile(false, []));
    const baseline = copy(p.before), files = [...h.files];
    assert.throws(() => h.api.prepare(p), /native-text-malformed-utf16/);
    assert.throws(() => h.api.preview(h.owner, p), /native-text-malformed-utf16/);
    await assert.rejects(h.api.apply(h.owner, p), /native-text-malformed-utf16/);
    assert.deepEqual(copy(p.before), baseline);
    assert.deepEqual(h.nativeCalls, []); assert.deepEqual(h.indexes, []); assert.deepEqual([...h.files], files);
    checks++;
  }
  {
    const h = harness(), profile = h.profile(false, []), malformed = 'field \udd10';
    h.c.KnowledgeBaseTemplate.types = copy(STANDARDS);
    h.c.KnowledgeBaseTemplate.types.定义.fields = [malformed];
    profile.types.定义.fields = [malformed];
    const p = h.plan([h.node('D', '定义', '【定义】valid title', null)], 'invalid-matching-field', profile);
    assert.throws(() => h.api.prepare(p), /native-text-malformed-utf16/);
    assert.throws(() => h.api.preview(h.owner, p), /native-text-malformed-utf16/);
    await assert.rejects(h.api.apply(h.owner, p), /native-text-malformed-utf16/);
    assert.deepEqual(h.nativeCalls, []); assert.deepEqual(h.indexes, []); assert.equal(h.files.size, 0);
    checks++;
  }
  {
    const h = harness(), title = '𝒜 𝔐 😀 e\u0301 literal \\ud800';
    const p = h.plan([h.node('VALID', 'plain', title, null)], 'valid-unicode-new-title', h.profile(false, []));
    assert.equal(h.api.prepare(p).steps[0].title, title);
    assert.equal(h.api.preview(h.owner, p).totalCreates, 1);
    const r = await h.api.apply(h.owner, p);
    assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(r.index.status, 'complete');
    assert.equal(h.notes.get(r.aliases.VALID).noteTitle, title);
    checks++;
  }
  {
    const h = harness(), old = h.notes.get('MANUAL');
    old.noteTitle = 'archived \udd10 title'; old.comments.push({ type: 'TextNote', text: 'archived \ud800 comment' });
    const p = h.plan([h.node('VALID', 'plain', 'safe new title', null)], 'preserve-raw-archived-utf16', h.profile(false, []));
    const archived = copy(p.before.archive.MANUAL), canonical = h.c.Core.canonical(p.before);
    assert.equal(h.api.prepare(p).before.nodes.find(n => n.id === 'MANUAL').title, old.noteTitle);
    assert.deepEqual(copy(h.c.Core.validateSnapshot(p.before).archive.MANUAL), archived);
    assert.equal(h.api.preview(h.owner, p).totalCreates, 1);
    assert.equal(h.c.Core.canonical(p.before), canonical);
    assert.deepEqual(h.nativeCalls, []); assert.deepEqual(h.indexes, []); assert.equal(h.files.size, 0);
    checks++;
  }
  {
    const h = harness(), p = h.plan(), before = h.snapshot(), preview = h.api.preview(h.owner, p);
    assert.equal(preview.totalCreates, 3); assert.equal(preview.contentState, 'empty'); assert.equal(h.nativeCalls.length, 0); checks++;
    const r = await h.api.apply(h.owner, p, { recoverySnapshotId: 'RECOVERY' }); assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(r.index.status, 'complete'); checks++;
    assert.equal(Object.keys(r.aliases).length, 3); assert.equal(r.completed.length, 3); assert.equal(r.recoverySnapshotId, 'RECOVERY'); assert.equal(h.nativeCalls.filter(c => c[0] === 'group').length, 1); checks++;
    const after = h.snapshot(); assert.deepEqual(copy(after.archive.MANUAL.native), copy(before.archive.MANUAL.native)); assert.equal(after.archive[r.aliases.CLASS].belonging.ROOT.auto, true); checks++;
    assert.equal(h.notes.get(r.aliases.DEF).parentNote.noteId, r.aliases.CLASS); assert.ok(after.archive[r.aliases.CLASS].relations['包含'].includes(r.aliases.DEF)); assert.ok(h.indexes.every(job => job.config.allowCardMutation === false && job.config.expectedDbFolder === '/db' && job.config.expectedNotebookId === 'STUDY')); checks++;
    const creations = h.nativeCalls.filter(c => c[0] === 'create').length; assert.equal((await h.api.apply(h.owner, p)).replayed, true); assert.equal(h.nativeCalls.filter(c => c[0] === 'create').length, creations); checks++;
    await assert.rejects(h.api.apply(h.owner, { ...p, nodes: p.nodes.slice(0, 1) }), /request-id-conflict/); checks++;
  }
  {
    const h = harness(), nodes = h => [h.node('ROOT-NEW', '归类', '“isolated”相关命题', null), ...Object.keys(STANDARDS).filter(t => t !== '归类').map((type, i) => h.node('TYPE-' + i, type, '【' + type + '】empty subject', { alias: 'ROOT-NEW' }))];
    const r = await h.api.apply(h.owner, h.plan(nodes(h), 'seven-types')); assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(r.completed.length, 7); checks++;
  }
  {
    const h = harness(), p = h.plan([h.node('PLAIN', 'plain', '', { noteId: 'ROOT' })], 'plain-empty', h.profile(false));
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'complete'); assert.equal(r.relations, 'not-synchronized'); assert.equal(r.index.skipped[0].reason, 'empty-content'); assert.equal(h.indexes.length, 0); checks++;
  }
  {
    const h = harness(), parent = h.notes.get('ROOT'); parent.noteTitle = 'ordinary parent'; parent.colorIndex = 12; parent.comments = [];
    const p = h.plan([h.node('CHILD', 'plain', 'new plain child', { noteId: 'ROOT' })], 'plain-under-ordinary', h.profile(true, []));
    assert.equal(h.api.preview(h.owner, p).totalCreates, 1);
    assert.equal((await h.api.apply(h.owner, p)).status, 'complete'); assert.equal(h.nativeCalls.some(c => c[0] === 'sync'), false); checks++;
  }
  {
    const h = harness(), original = h.c.KnowledgeBaseTemplate.linkParentNote;
    h.c.KnowledgeBaseTemplate.linkParentNote = (...args) => { original(...args); h.notes.get('MANUAL').comments.push({ type: 'TextNote', text: 'link ' + args[0].noteId, target: args[0].noteId, field: '包含' }); };
    const r = await h.api.apply(h.owner, h.plan()); assert.equal(r.status, 'failed'); assert.match(r.error, /unrequested-relationship-change|existing-card-content-changed/); checks++;
  }
  {
    const h = harness(), original = h.c.KnowledgeBaseTemplate.linkParentNote;
    h.c.KnowledgeBaseTemplate.linkParentNote = (...args) => { original(...args); h.notes.get('ROOT').comments.push({ type: 'TextNote', text: 'link ' + args[0].noteId, target: args[0].noteId, field: '相关思考' }); };
    const r = await h.api.apply(h.owner, h.plan()); assert.equal(r.status, 'failed'); assert.match(r.error, /existing-card-content-changed|unrequested-relationship-change/); checks++;
  }
  {
    const h = harness(); h.c.KnowledgeBaseIndexer.buildIndexEntry = (n, mode, options) => { options.diagnostic.reason = 'empty-search'; return null; };
    const r = await h.api.apply(h.owner, h.plan([h.node('BARE', '命题', '【命题】', { noteId: 'ROOT' })], 'main-empty-search', h.profile(true, ['main'])));
    assert.equal(r.status, 'complete'); assert.equal(r.index.status, 'complete'); assert.equal(r.index.skipped[0].reason, 'empty-search'); checks++;
  }
  {
    const h = harness(), original = h.c.KnowledgeBaseTemplate.linkParentNote;
    h.c.KnowledgeBaseTemplate.linkParentNote = (...args) => { original(...args); if (args[3] === '命题') args[0].comments.push({ type: 'TextNote', text: 'link MANUAL', target: 'MANUAL', field: '应用' }); };
    const r = await h.api.apply(h.owner, h.plan()); assert.equal(r.status, 'failed'); assert.match(r.error, /new-card-unrequested-comment/); checks++;
  }
  {
    const h = harness(), p = h.plan([h.node('Q', '问题', '【问题】question', { noteId: 'ROOT' }), h.node('P', '命题', '【命题】child', { alias: 'Q' })], 'question-chain');
    assert.throws(() => h.api.preview(h.owner, p), /question-chain-context-unsupported/); assert.equal(h.nativeCalls.length, 0); checks++;
    const allowed = h.plan([h.node('Q', '问题', '【问题】question', { noteId: 'ROOT' }), h.node('QQ', '问题', '【问题】another question', { alias: 'Q' })], 'question-not-chain');
    assert.equal(h.api.preview(h.owner, allowed).totalCreates, 2); checks++;
  }
  {
    const h = harness(); h.c.KnowledgeBaseTemplate.isReadingClassificationNote = n => n.noteId === 'ROOT';
    assert.throws(() => h.api.preview(h.owner, h.plan([h.node('D', '定义', '【定义】reading child', { noteId: 'ROOT' })], 'reading-special')), /reading-classification-context-unsupported/); assert.equal(h.nativeCalls.length, 0); checks++;
  }
  {
    const h = harness(), p = h.plan(); const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'complete');
    const filename = '/db/data/mnkb-organization/creations/' + p.requestId + '.json', corrupt = JSON.parse(h.files.get(filename));
    corrupt.aliases.CLASS = 'ROOT'; corrupt.completed[0].id = 'ROOT'; h.files.set(filename, JSON.stringify(corrupt));
    assert.throws(() => h.api.receipt(h.owner, p.requestId), /alias-not-new/); checks++;
  }
  {
    const h = harness(), p = h.plan(); p.before.nodes.reverse();
    assert.throws(() => h.api.preview(h.owner, p), /noncanonical-before/); assert.equal(h.nativeCalls.length, 0); checks++;
  }
  {
    const doc = 'a'.repeat(32), h = harness({ carrierDoc: doc, hostPrepend: true }); h.notes.get('ROOT').docMd5 = doc;
    const profile = h.profile(true, []); profile.nativeCarrier = { docMd5: doc, startPage: 0, endPage: 0 };
    const p = h.plan([h.node('C', '归类', '“explicit carrier”相关定义', null), h.node('D', '定义', '【定义】carrier ordinary card', { alias: 'C' })], 'explicit-native-carrier', profile);
    assert.equal(h.api.preview(h.owner, p).nativeCarrier.docMd5, doc);
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(h.notes.get(r.aliases.C).docMd5, doc); checks++;
  }
  {
    const h = harness(), profile = h.profile(false, []); profile.nativeCarrier = { docMd5: 'f'.repeat(32), startPage: 0, endPage: 0 };
    assert.throws(() => h.api.preview(h.owner, h.plan([h.node('ONE', 'plain', 'unavailable carrier', null)], 'carrier-not-in-baseline', profile)), /carrier-not-in-study-baseline/);
    assert.equal(h.nativeCalls.length, 0); checks++;
  }
  for (const fault of ['wrong-page', 'excerpt', 'origin', 'foreign-group']) {
    const doc = 'c'.repeat(32), h = harness({ carrierDoc: doc }); h.notes.get('ROOT').docMd5 = doc;
    const profile = h.profile(false, []); profile.nativeCarrier = { docMd5: doc, startPage: 0, endPage: 0 };
    const shared = h.c.Database.sharedInstance;
    h.c.Database.sharedInstance = () => {
      const db = shared(), create = db.createNoteWithTitleTopicid;
      db.createNoteWithTitleTopicid = (...args) => {
        const n = create(...args);
        if (fault === 'wrong-page') n.startPage = 1;
        if (fault === 'excerpt') n.excerptText = 'unrequested source text';
        if (fault === 'origin') n.originNoteId = 'SOURCE';
        if (fault === 'foreign-group') n.groupNoteId = 'SOURCE';
        return n;
      };
      return db;
    };
    const p = h.plan([h.node('ONE', 'plain', 'source protection', null)], 'carrier-protection-' + fault, profile), r = await h.api.apply(h.owner, p);
    assert.equal(r.status, 'uncertain', fault); assert.match(r.error, /native-source-or-media-not-empty|native-carrier-page-mismatch/); assert.equal(h.indexes.length, 0);
    assert.equal(h.nativeCalls.filter(call => call[0] === 'field' || call[0] === 'attach').length, 0, 'an approved document carrier does not authorize source content or foreign identity'); checks++;
  }
  {
    const h = harness({ hostPrepend: true }); const p = h.plan([h.node('C', '归类', '“host root position”相关定义', null)], 'host-root-position', h.profile(false, []));
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'complete', JSON.stringify(r)); checks++;
  }
  {
    const h = harness({ rawNullParent: true, hostPrepend: true });
    const p = h.plan([h.node('C', '归类', '“wrapped native parent”相关定义', null), h.node('D', '定义', '【定义】wrapped child', { alias: 'C' })], 'wrapped-native-parent', h.profile(false, []));
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'complete', JSON.stringify(r)); checks++;
  }
  {
    const h = harness({ delayedInventory: true, hostPrepend: true });
    const p = h.plan([h.node('C', '归类', '“deferred inventory”相关定义', null), h.node('D', '定义', '【定义】pending native child', { alias: 'C' })], 'deferred-native-inventory', h.profile(true, []));
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(r.completed.length, 2); checks++;
  }
  {
    const doc = 'b'.repeat(32), h = harness({ visibleAfterDelay: 3, hostPrepend: true, rawNullParent: true, carrierDoc: doc });
    h.notes.get('ROOT').docMd5 = doc;
    h.options.onDelay = () => assert.equal(h.indexes.length, 0, 'no index work may start while the native inventory is incomplete');
    const profile = h.profile(true, ['main']); profile.nativeCarrier = { docMd5: doc, startPage: 0, endPage: 0 };
    const p = h.plan([h.node('C1', '归类', '“first pending root”相关定义', null), h.node('D', '定义', '【定义】pending child', { alias: 'C1' }),
      h.node('C2', '归类', '“second pending root”相关定义', null), h.node('P', 'plain', 'third pending root', null)], 'inventory-after-three-delays', profile), before = copy(p.before);
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(r.index.status, 'complete');
    assert.deepEqual(h.delays, [0.05, 0.05, 0.05]);
    assert.ok(h.inventoryReads.some(read => read.committed && !read.ids.some(id => id.startsWith('NEW-'))), 'returned UUIDs alone cannot substitute for a committed full inventory');
    assert.ok(h.inventoryReads.filter(read => read.group).every(read => !read.ids.some(id => id.startsWith('NEW-'))), 'the SDK inventory hides every newly returned UUID inside the group');
    const after = h.snapshot(); assert.deepEqual(after.roots, [r.aliases.P, r.aliases.C2, r.aliases.C1, ...before.roots].sort());
    for (const old of before.nodes) assert.deepEqual(copy(after.archive[old.id].native), before.archive[old.id].native, 'root relocation by the host cannot change an old card');
    assert.equal(h.notes.get(r.aliases.D).parentNote.noteId, r.aliases.C1); assert.equal(h.api.receipt(h.owner, p.requestId).status, 'complete'); checks++;
  }
  {
    const h = harness({ visibleAfterDelay: 40 }), p = h.plan([h.node('LAST', 'plain', 'visible at the last permitted poll', null)], 'inventory-last-poll', h.profile(false, []));
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(h.delays.length, 40); checks++;
  }
  {
    const h = harness({ neverPublishNew: true }), p = h.plan([h.node('MISSING', 'plain', 'never committed to inventory', null)], 'inventory-never-complete', h.profile(false, []));
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'failed'); assert.equal(r.requiresRecovery, true); assert.equal(h.delays.length, 40); assert.equal(h.indexes.length, 0);
    const creates = h.nativeCalls.filter(call => call[0] === 'create').length;
    assert.equal((await h.api.apply(h.owner, p)).replayed, true); assert.equal(h.nativeCalls.filter(call => call[0] === 'create').length, creates, 'an incomplete final inventory cannot trigger recreation'); checks++;
  }
  {
    const h = harness({ visibleAfterDelay: 2, onDelay: ({ context }) => { context.MNUtil.dbFolder = '/other'; } });
    const p = h.plan([h.node('ONE', 'plain', 'switch during settling', null)], 'inventory-switch-db', h.profile(false, []));
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'failed'); assert.match(r.error, /context-changed/); assert.equal(h.delays.length, 1); assert.equal(h.indexes.length, 0);
    assert.ok([...h.files.keys()].every(filename => filename.startsWith('/db/')), 'failure journaling must stay bound to the original database'); checks++;
  }
  {
    const h = harness({ inventoryFilter: (all, state) => state.committed ? all.slice().reverse() : all });
    const p = h.plan([h.node('C', 'plain', 'new root', null), h.node('D', 'plain', 'new child', { alias: 'C' })], 'committed-inventory-permutation', h.profile(false));
    const r = await h.api.apply(h.owner, p);
    assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(r.index.status, 'complete');
    assert.deepEqual(h.snapshot().roots, ['MANUAL', 'ROOT', r.aliases.C].sort());
    assert.deepEqual(h.snapshot().nodes.find(n => n.id === r.aliases.C).children, [r.aliases.D]); checks++;
  }
  {
    const h = harness({ onCommit: ({ notes }) => notes.get('ROOT').childNotes.reverse() });
    const p = h.plan([h.node('ONE', 'plain', 'first ordered child', { noteId: 'ROOT' }), h.node('TWO', 'plain', 'second ordered child', { noteId: 'ROOT' })], 'committed-child-order-change', h.profile(false));
    const r = await h.api.apply(h.owner, p);
    assert.equal(r.status, 'failed'); assert.match(r.error, /final-tree-mismatch/);
    assert.equal(h.indexes.length, 0); checks++;
  }
  for (const fault of ['missing-old', 'extra-card', 'wrong-parent', 'wrong-child-list']) {
    const h = harness({ onCommit: ({ notes, make }) => {
      if (fault === 'extra-card') make('UNREQUESTED', 'foreign card');
      if (fault === 'wrong-parent') notes.get('NEW-2').parentNote = notes.get('ROOT');
      if (fault === 'wrong-child-list') notes.get('NEW-1').childNotes = [];
    }, inventoryFilter: (all, state) => {
      if (!state.committed) return all;
      if (fault === 'missing-old') return all.filter(n => n.noteId !== 'MANUAL');
      return all;
    } });
    const p = h.plan([h.node('C', 'plain', 'new root', null), h.node('D', 'plain', 'new child', { alias: 'C' })], 'committed-tree-' + fault, h.profile(false, []));
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'failed', fault + ': ' + JSON.stringify(r)); assert.equal(r.requiresRecovery, true); assert.equal(h.indexes.length, 0);
    assert.match(r.error, /root-inventory-changed|final-tree-mismatch/, fault + ': final tree protection must remain exact'); checks++;
  }
  {
    const h = harness({ onCreate: ({ notes, serial }) => { if (serial === 1) notes.delete('MANUAL'); } });
    const p = h.plan([h.node('ONE', 'plain', 'first', null), h.node('TWO', 'plain', 'second', null)], 'group-inventory-loses-old-card', h.profile(false, []));
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'failed'); assert.match(r.error, /root-inventory-changed|final-tree-mismatch/);
    assert.equal(h.nativeCalls.filter(call => call[0] === 'create').length, 2, 'nonlocal SDK side effects are rejected by the mandatory final full-tree check'); assert.equal(r.requiresRecovery, true); assert.equal(h.indexes.length, 0); checks++;
  }
  {
    const h = harness({ visibleAfterDelay: 1, onDelay: ({ notes }) => notes.get('ROOT').comments.push({ type: 'TextNote', text: 'unrequested edit while waiting' }) });
    const p = h.plan([h.node('ONE', 'plain', 'new root', null)], 'settling-does-not-weaken-content-protection', h.profile(false, []));
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'failed'); assert.match(r.error, /existing-card-content-changed/); assert.equal(h.indexes.length, 0); checks++;
  }
  for (const mutateNativeComment of [false, true]) {
    class NativeRect {
      constructor(width, height) { this.width = width; this.height = height; }
      toJSON() { return { width: this.width, height: this.height }; }
    }
    const h = harness(), manual = h.notes.get('MANUAL');
    manual.comments[0].nativeBounds = new NativeRect(300, 40);
    manual.comments.push({ type: 'TextNote', text: 'existing manual commentary', nativeBounds: new NativeRect(500, 80) });
    if (mutateNativeComment) h.options.onCommit = () => { manual.comments[manual.comments.length - 1].nativeBounds.width = 999; };
    const p = h.plan([h.node('ONE', 'plain', 'new independent root', null)], 'native-comments-' + mutateNativeComment, h.profile(false, [])), before = copy(p.before.archive.MANUAL.native);
    const r = await h.api.apply(h.owner, p);
    if (mutateNativeComment) { assert.equal(r.status, 'failed'); assert.match(r.error, /existing-card-content-changed/); assert.equal(h.indexes.length, 0); }
    else {
      assert.equal(r.status, 'complete', JSON.stringify(r)); assert.deepEqual(copy(h.snapshot().archive.MANUAL.native), before, 'native serialization must preserve every existing manual comment and field');
      assert.deepEqual(copy(manual.comments[manual.comments.length - 1]), { type: 'TextNote', text: 'existing manual commentary', nativeBounds: { width: 500, height: 80 } });
    }
    checks++;
  }
  for (const mutateNativeComment of [false, true]) {
    class NativeBounds {
      constructor() { this.width = 600; this.height = 40; }
      toJSON() { return { width: this.width, height: this.height }; }
    }
    const h = harness(), parent = h.notes.get('ROOT'); parent.comments[0].nativeBounds = new NativeBounds();
    if (mutateNativeComment) h.options.onCommit = () => { parent.comments[0].nativeBounds.height = 99; };
    const p = h.plan([h.node('CLASS', '归类', '“parent native metadata”相关定义', { noteId: 'ROOT' })], 'native-comment-with-authorized-edge-' + mutateNativeComment, h.profile(true, []));
    const before = copy(p.before.archive.ROOT.native), r = await h.api.apply(h.owner, p);
    if (mutateNativeComment) { assert.equal(r.status, 'failed'); assert.match(r.error, /existing-card-content-changed/); }
    else {
      assert.equal(r.status, 'complete', JSON.stringify(r)); const actual = copy(h.snapshot().archive.ROOT.native);
      actual.comments = actual.comments.filter(comment => comment.target !== r.aliases.CLASS);
      assert.deepEqual(actual, before, 'the exact authorized reverse edge is the only removable difference, including native nested metadata');
    }
    checks++;
  }
  for (const explicitEmptyMedia of [false, true]) {
    const h = harness(), original = h.c.KnowledgeBaseTemplate.getSafeComments; let wrappedCalls = 0;
    h.c.KnowledgeBaseTemplate.getSafeComments = (n, wrapped) => { if (wrapped && n.noteId.startsWith('NEW-')) wrappedCalls++; return original(n, wrapped); };
    h.options.explicitEmptyMedia = explicitEmptyMedia;
    const p = h.plan([h.node('D', '定义', '【定义】headers only', null)], 'pure-headers-no-wrappers-' + explicitEmptyMedia, h.profile(false, []));
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'complete', JSON.stringify(r));
    assert.equal(wrappedCalls, 0, 'a pure standard-header create must not construct reverse-state comment wrappers'); checks++;
  }
  {
    const h = harness(), original = h.c.KnowledgeBaseTemplate.getSafeComments; let linkedWrappedCalls = 0;
    h.c.KnowledgeBaseTemplate.getSafeComments = (n, wrapped) => { if (wrapped && n.noteId.startsWith('NEW-') && n.comments.some(comment => comment.target)) linkedWrappedCalls++; return original(n, wrapped); };
    const r = await h.api.apply(h.owner, h.plan([h.node('C', '归类', '“authorized links”相关定义', { noteId: 'ROOT' })], 'links-retain-wrapper-validation', h.profile(true, [])));
    assert.equal(r.status, 'complete', JSON.stringify(r)); assert.ok(linkedWrappedCalls > 0, 'authorized relation comments must still take the wrapped link-validation path'); checks++;
  }
  for (const fault of ['html-body', 'media-array', 'media-object']) {
    const h = harness({ corruptTemplate: note => {
      const comment = note.comments[note.comments.length - 1];
      if (fault === 'html-body') comment.html += '<p>unrequested mathematical body</p>';
      if (fault === 'media-array') comment.medialst = [{ path: 'unexpected-image.png' }];
      if (fault === 'media-object') comment.medialst = { path: 'unexpected-image.png' };
    } });
    const p = h.plan([h.node('D', '定义', '【定义】corrupted header', null)], 'header-protection-' + fault, h.profile(false, []));
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'uncertain', fault); assert.match(r.error, /field-header-body-or-media-mismatch/); assert.equal(h.indexes.length, 0);
    const count = h.nativeCalls.filter(call => call[0] === 'create').length;
    assert.equal((await h.api.apply(h.owner, p)).replayed, true); assert.equal(h.nativeCalls.filter(call => call[0] === 'create').length, count); checks++;
  }
  for (const mutate of [
    p => delete p.profile.syncRelations, p => delete p.profile.indexSources, p => p.profile.types.定义.colorIndex = 9, p => p.profile.types.定义.fields.push('fake'),
    p => p.profile.types.unknown = { colorIndex: 1, fields: [] }, p => p.nodes[0].contentState = 'complete', p => p.nodes[0].math = 'invented',
    p => p.nodes[0].parent = { alias: 'PROP' }, p => p.nodes[1].alias = p.nodes[0].alias, p => p.nodes[1].title = 'role not explicit', p => p.nodes[0].parent = { noteId: 'UNKNOWN' }
  ]) { const h = harness(), p = h.plan(); mutate(p); assert.throws(() => h.api.prepare(p)); assert.equal(h.nativeCalls.length, 0); checks++; }
  {
    const h = harness(), p = h.plan(); h.notes.get('ROOT').noteTitle = 'changed'; await assert.rejects(h.api.apply(h.owner, p), /stale-plan/); assert.equal(h.nativeCalls.length, 0); checks++;
  }
  for (const option of [{ dirtyCreation: true }, { failField: true }, { failCreateAfterNative: true }, { returnExisting: true }]) {
    const h = harness(option), p = h.plan(), r = await h.api.apply(h.owner, p); assert.equal(r.status, 'uncertain'); assert.equal(r.unknownWrite, true); assert.equal(h.indexes.length, 0); checks++;
    const nativeCount = h.nativeCalls.length; const replay = await h.api.apply(h.owner, p); assert.equal(replay.replayed, true); assert.equal(h.nativeCalls.length, nativeCount); checks++;
    if (!option.failCreateAfterNative && !option.returnExisting) assert.ok(r.active.id && r.aliases.CLASS === r.active.id);
  }
  {
    const h = harness({ failStorage: true }), r = await h.api.apply(h.owner, h.plan()); assert.equal(r.status, 'failed'); assert.equal(h.nativeCalls.length, 0); assert.equal(r.persisted, false); checks++;
  }
  {
    const h = harness({ dropManualOnSync: true }), r = await h.api.apply(h.owner, h.plan()); assert.equal(r.status, 'failed'); assert.match(r.error, /existing-card-content-changed|unrequested-relationship-change/); assert.equal(h.indexes.length, 0); checks++;
  }
  {
    const h = harness({ failIndex: true }), p = h.plan(), r = await h.api.apply(h.owner, p); assert.equal(r.status, 'complete'); assert.equal(r.index.status, 'failed'); const n = h.notes.size;
    const retried = await h.api.retryIndex(h.owner, p.requestId); assert.equal(retried.index.status, 'complete'); assert.equal(h.notes.size, n); checks++;
  }
  {
    const h = harness(), p = h.plan(), r = copy(await h.api.apply(h.owner, p));
    assert.equal(r.status, 'complete');
    const legacySnapshot = path => {
      const value = JSON.parse(h.files.get(path)); value.schema = 'mnkb.organization-snapshot.v1'; value.roots.reverse();
      const raw = { ...value }; delete raw.revision; value.revision = hash(h.c.Core.canonical(raw)); return value;
    };
    const originalAfter = JSON.parse(h.files.get(r.afterPath)), before = legacySnapshot(r.backupPath), after = legacySnapshot(r.afterPath);
    const legacyPlan = { ...copy(p), before }; r.planHash = hash(h.c.Core.canonical(legacyPlan)); r.beforeRevision = before.revision; r.afterRevision = after.revision;
    const receiptPath = '/db/data/mnkb-organization/creations/' + p.requestId + '.json';
    h.files.set(r.backupPath, JSON.stringify(before)); h.files.set(r.afterPath, JSON.stringify(after)); h.files.set(receiptPath, JSON.stringify(r));
    const files = [...h.files], calls = copy(h.nativeCalls), indexes = copy(h.indexes);
    assert.equal(h.api.receipt(h.owner, p.requestId).status, 'complete', 'legacy archives remain readable with their original root order and revision');
    await assert.rejects(h.api.retryIndex(h.owner, p.requestId), /snapshot-v1-read-only/);
    assert.deepEqual([...h.files], files, 'a rejected legacy index retry must not rewrite historical receipts');
    assert.deepEqual(copy(h.nativeCalls), calls); assert.deepEqual(copy(h.indexes), indexes);
    h.files.set(r.afterPath, JSON.stringify(originalAfter)); r.afterRevision = originalAfter.revision; h.files.set(receiptPath, JSON.stringify(r));
    assert.throws(() => h.api.receipt(h.owner, p.requestId), /snapshot-version-mismatch/); checks++;
  }
  {
    const h = harness({ switchDbOnIndex: true }), r = await h.api.apply(h.owner, h.plan()); assert.equal(r.status, 'complete'); assert.equal(r.index.status, 'failed'); assert.match(r.index.error, /context-changed/); assert.ok([...h.files.keys()].every(p => p.startsWith('/db/'))); checks++;
  }
  {
    const h = harness(), p = h.plan(); h.entry.validateRequest({ schema: 'mnkb.organization-request.v1', requestId: 'transport', action: 'createApply', plan: p, confirm: true });
    assert.throws(() => h.entry.validateRequest({ schema: 'mnkb.organization-request.v1', requestId: 'transport', action: 'createApply', plan: p }), /confirmation-required/); checks++;
    const preview = h.api.preview(h.owner, p); assert.match(h.entry.describeCreation(preview), /数学正文为空/); checks++;
    h.files.set('/db/data/mnkb-organization/request.json', JSON.stringify({ schema: 'mnkb.organization-request.v1', requestId: 'entry-create-preview', action: 'createPreview', plan: p }));
    assert.equal(h.entry.run(h.owner, h.entry.commands(h.owner, 'ROOT').find(command => command.id.startsWith('mnkbRun')).id, 'ROOT'), true);
    for (let index = 0; index < 20; index++) await new Promise(resolve => setImmediate(resolve));
    const r = JSON.parse(h.files.get('/db/data/mnkb-organization/results/entry-create-preview.json')); assert.equal(r.state, 'complete', JSON.stringify(r)); assert.equal(r.result.totalCreates, 3); assert.equal(h.nativeCalls.length, 0); checks++;
  }
  {
    const h = harness(), nodes = [h.node('NEWROOT', '归类', '“fifty-nine”相关命题', { noteId: 'ROOT' })];
    for (let index = 1; index < 59; index++) nodes.push(h.node('CANDIDATE-' + index, index % 2 ? '定义' : '命题', '【' + (index % 2 ? '定义' : '命题') + '】empty candidate ' + index, { alias: 'NEWROOT' }));
    const p = h.plan(nodes, 'fifty-nine'), r = await h.api.apply(h.owner, p); assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(r.completed.length, 59); assert.equal(r.index.completed.length, 59); assert.equal(new Set(Object.values(r.aliases)).size, 59); checks++;
    const created = h.nativeCalls.filter(call => call[0] === 'create').length;
    vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBasePlanCreate.js', root), 'utf8'), h.c);
    assert.equal((await h.c.KnowledgeBasePlanCreate.apply(h.owner, p)).replayed, true); assert.equal(h.nativeCalls.filter(call => call[0] === 'create').length, created); checks++;
  }
  {
    const h = harness(), nodes = Array.from({ length: 200 }, (_, index) => h.node('PLAIN-' + index, 'plain', 'projection ' + index, { noteId: 'ROOT' }));
    const p = h.plan(nodes, 'two-hundred', h.profile(false)); const r = await h.api.apply(h.owner, p);
    assert.equal(r.status, 'complete', JSON.stringify(r)); assert.equal(r.index.completed.length, 200); assert.equal(h.nativeCalls.filter(call => call[0] === 'group').length, 1); checks++;
    assert.equal(h.inventoryReads.filter(read => read.group).length, 0, 'the synchronous group validates local edges without rescanning the full SDK inventory');
    assert.ok(h.inventoryReads.length <= 4, 'a 200-card batch must use only a constant number of complete inventory reads without cache settling'); checks++;
    const tooLarge = h.plan([...nodes, h.node('EXTRA', 'plain', 'extra', { noteId: 'ROOT' })], 'too-large', h.profile(false)); assert.throws(() => h.api.prepare(tooLarge), /node-limit/); checks++;
  }
  {
    const h = harness({ failOnCreateNumber: 21 }), nodes = Array.from({ length: 59 }, (_, index) => h.node('PART-' + index, 'plain', 'empty partial ' + index, { noteId: 'ROOT' }));
    const p = h.plan(nodes, 'partial-twenty-one', h.profile(false)), r = await h.api.apply(h.owner, p);
    assert.equal(r.status, 'uncertain'); assert.equal(r.completed.length, 20); assert.equal(Object.keys(r.aliases).length, 20); assert.equal(h.indexes.length, 0); checks++;
    const count = h.nativeCalls.length; assert.equal((await h.api.apply(h.owner, p)).replayed, true); assert.equal(h.nativeCalls.length, count); checks++;
  }
  {
    const h = harness(), p = h.plan([h.node('__proto__', '归类', '“safe alias”相关命题', { noteId: 'ROOT' }), h.node('child', '定义', '【定义】safe child', { alias: '__proto__' })], 'alias-own-properties');
    const r = await h.api.apply(h.owner, p); assert.equal(r.status, 'complete', JSON.stringify(r)); assert.ok(Object.prototype.hasOwnProperty.call(r.aliases, '__proto__')); assert.equal(h.notes.get(r.aliases.child).parentNote.noteId, r.aliases.__proto__); checks++;
    const bad = h.plan([h.node('INVALID', 'constructor', 'bad type', { noteId: 'ROOT' })], 'prototype-role'); assert.throws(() => h.api.prepare(bad), /node-spec/); checks++;
  }
  {
    const h = harness(), p = h.plan();
    h.files.set('/db/data/mnkb-organization/request.json', JSON.stringify({ schema: 'mnkb.organization-request.v1', requestId: 'entry-create-apply', action: 'createApply', plan: p, confirm: true }));
    assert.equal(h.entry.run(h.owner, h.entry.commands(h.owner, 'ROOT').find(command => command.id.startsWith('mnkbRun')).id, 'ROOT'), true); for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
    const applied = JSON.parse(h.files.get('/db/data/mnkb-organization/results/entry-create-apply.json')); assert.equal(applied.state, 'complete', JSON.stringify(applied)); assert.equal(applied.result.status, 'complete'); checks++;
    h.files.set('/db/data/mnkb-organization/request.json', JSON.stringify({ schema: 'mnkb.organization-request.v1', requestId: 'entry-create-status', action: 'createStatus', receiptId: p.requestId }));
    assert.equal(h.entry.run(h.owner, h.entry.commands(h.owner, 'ROOT').find(command => command.id.startsWith('mnkbRun')).id, 'ROOT'), true); for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
    const status = JSON.parse(h.files.get('/db/data/mnkb-organization/results/entry-create-status.json')); assert.equal(status.result.aliases.CLASS, applied.result.aliases.CLASS); checks++;
  }
  {
    const h=harness({normalizeTitle:title=>title.replace('original','normalized')}), p=h.plan([h.node('NORMALIZED','命题','【命题】original',{noteId:'ROOT'})], 'normalized-title');
    const r=await h.api.apply(h.owner,p);assert.equal(r.status,'complete',JSON.stringify(r));
    assert.equal(r.specs[0].title,'【命题】original');assert.equal(r.specs[0].madeTitle,'【命题】normalized');
    assert.equal(h.api.receipt(h.owner,p.requestId).status,'complete');
    assert.equal((await h.api.apply(h.owner,p)).replayed,true);checks++;
  }
  console.log(`organization create plan: ${checks} checks passed`);
})().catch(error => { console.error(error); process.exitCode = 1; });
