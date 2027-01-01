'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), crypto = require('node:crypto');
const root = process.env.MNKB_TEST_ROOT || path.resolve(__dirname, '..');
const Core = require(resolveRuntimePath('KnowledgeBasePlanCore.js', root)), copy = v => JSON.parse(JSON.stringify(v));
const runtimeSource = fs.readFileSync(resolveRuntimePath('KnowledgeBasePlanRuntime.js', root), 'utf8');
const source = fs.readFileSync(resolveRuntimePath('KnowledgeBaseChapterPrep.js', root), 'utf8');
const entrySource = fs.readFileSync(resolveRuntimePath('KnowledgeBasePlanEntry.js', root), 'utf8');

function createHarness(options = {}) {
  const window = {}, owner = { window }, files = new Map(), calls = [], nodes = new Map();
  let nextSeq = 1;
  const TYPES = {
    '归类': { colorIndex: 12, fields: ['所属', '相关思考', '包含'] },
    '定义': { colorIndex: 2, fields: ['相关链接', '概念背景', '相关思考', '应用'] },
    '命题': { colorIndex: 3, fields: ['相关链接', '证明', '所需知识', '相关思考', '应用'] },
    '例子': { colorIndex: 4, fields: ['相关链接', '验证', '相关思考'] },
    '反例': { colorIndex: 0, fields: ['相关链接', '构造与验证', '相关思考'] },
    '思想方法': { colorIndex: 6, fields: ['相关链接', '核心思路', '应用'] },
    '问题': { colorIndex: 1, fields: ['相关链接', '探索记录'] }
  };
  function makeNode(id, title, colorIndex = 12) {
    const n = {
      noteId: id,
      notebookId: 'STUDY',
      noteTitle: title,
      colorIndex,
      parentNote: null,
      childNotes: [],
      comments: id.startsWith('NEW_') ? [] : (Object.values(TYPES).find(type => type.colorIndex === colorIndex) || TYPES['归类']).fields.map(text => ({ type: 'HtmlNote', text })),
      appendHtmlComment() { throw Error('JSON import must use configured templates, never appendHtmlComment'); },
      appendTextComment(text) { this.comments.push({ type: 'TextNote', text }); }
    };
    Object.defineProperty(n, 'title', { get() { return this.noteTitle; } });
    Object.defineProperty(n, 'note', { get() { return this; } });
    n.addChild = child => {
      const target = nodes.get(child.noteId);
      if (target.parentNote) target.parentNote.childNotes = target.parentNote.childNotes.filter(v => v !== target);
      target.parentNote = n;
      n.childNotes.push(target);
      calls.push(['attach', n.noteId, target.noteId]);
    };
    n.removeFromParent = () => {
      if (n.parentNote) {
        const oldParentId = n.parentNote.noteId;
        n.parentNote.childNotes = n.parentNote.childNotes.filter(v => v !== n);
        n.parentNote = null;
        calls.push(['detachFromParent', n.noteId, oldParentId]);
      }
    };
    nodes.set(id, n);
    return n;
  }
  const rootCls = makeNode('ROOT_CLS', '“复单位 Banach 代数”相关定义', 12);
  const oldSpecCls = makeNode('OLD_SPEC_CLS', '“复单位 Banach 代数的元素的谱”相关定义', 12);
  rootCls.addChild(oldSpecCls);
  const existingPrebuilt = makeNode('PREBUILT_DEF', '【定义 >> 复单位 Banach 代数 𝒜】; 单位元; unit element; identity', 2);
  rootCls.addChild(existingPrebuilt);
  const misplacedLegacy = makeNode('LEGACY_CARD', 'Gelfand-Mazur 旧笔记', 3);
  rootCls.addChild(misplacedLegacy);
  calls.length = 0;

  function detectType(note) {
    const t = String(note && (note.noteTitle || note.title) || '');
    if (/^“.*”相关(?:定义|命题|例子|反例|思想方法|问题)$/.test(t)) return '归类';
    const m = t.match(/^【(定义|命题|例子|反例|思想方法|问题)\s*>>\s*[^】]+】/);
    return m ? m[1] : '';
  }

  function capture(_owner, id) {
    const n = nodes.get(id);
    if (!n || n.notebookId !== ctx.MNUtil.currentNotebookId) throw Error('wrong-study');
    return {
      id,
      parentId: n.parentNote ? n.parentNote.noteId : null,
      children: n.childNotes.map(v => v.noteId),
      title: n.noteTitle,
      editable: !n.originNoteId
    };
  }

  let clipboard = '';
  const broadcasts = [];
  const logs = [];
  const ctx = vm.createContext({
    console, Map, Set, Promise, Object, Array, Number, String, Boolean, RegExp, Error, JSON, encodeURIComponent,
    KnowledgeBasePlanCore: Core,
    KnowledgeBasePlanDigest: { sha256: s => crypto.createHash('sha256').update(s).digest('hex') },
    KnowledgeBaseTemplate: {
      types: TYPES,
      setNewImportedCardWidth(n) { assert(n.noteId.startsWith('NEW_')); calls.push(['width', n.noteId, 1072]); },
      getEmptyCardTemplateSpec(role) { return { templateId: 'TEMPLATE_' + role, fields: TYPES[role].fields.map(name => ({ name, signature: '<div class="configured-template">' + name + '</div>' })) }; },
      makeCard(n, review, everyTime, options) {
        assert.equal(this.getQuickReadingMakeCardPolicy().mode, 'normal');
        assert.equal(everyTime, false, 'Chapter prep must disable repeated review independently of the scene');
        assert.equal(review, false); assert.equal(options.undoGrouping, false); assert.equal(options.requireSynchronous, true); assert.equal(options.deferFinalIndexSync, true);
        calls.push(['makeCard', n.noteId, options.noteType]);
        n.comments.push(...TYPES[options.noteType].fields.map(text => ({ type: 'HtmlNote', text, html: '<div class="configured-template">' + text + '</div>' })));
        this.linkParentNote(n, true, false, options.noteType);
        return n;
      },
      normalizeTitleSpaces: s => String(s || '').replace(/\s+/g, ' ').trim(),
      getNoteType: n => detectType(n),
      hasHtmlCommentSafe: n => n.comments.some(c => c.type === 'HtmlNote'),
      findFieldObjectByNormalizedName: (n, field) => n.comments.find(c => c.type === 'HtmlNote' && c.text === field),
      parseNoteTitle: n => ({ type: (String(n.noteTitle).match(/相关(定义|命题|例子|反例|思想方法|问题)$/) || [])[1] }),
      assertSynchronousMakeAvailable() {},
      checkExcerptShellLocation() {},
      getDefaultFieldForType: role => TYPES[role].fields[0],
      autoGetNewContentToMoveIndexArr: n => n.comments.map((c, i) => c.type === 'TextNote' ? i : -1).filter(i => i >= 0),
      getSafeCommentType: c => c.type,
      mergeTemplate(n, role) {
        calls.push(['mergeInPlace', n.noteId, role]);
        n.comments.push(...TYPES[role].fields.map(text => ({ type: 'HtmlNote', text })));
      },
      changeNoteColor(n, role) { n.colorIndex = TYPES[role].colorIndex; },
      moveCommentsArrToField(n, indices, field) { calls.push(['moveContent', n.noteId, Array.from(indices), field]); },
      getSafeComments: n => Array.isArray(n && n.comments) ? n.comments : [],
      linkParentNote(n, _force, _acc, role, opts) {
        if (role === '归类' && n && n.parentNote && this.getNoteType(n.parentNote) !== '归类' && !this.findFieldObjectByNormalizedName(n.parentNote, '相关链接')) {
          if (!(opts && opts.deferLegacyParentReverseLink)) {
            throw Error('归属卡片缺少“相关链接”字段，请补齐模板后再制卡');
          }
        }
        calls.push(['linkParentNote', n.noteId, role, !!(opts && opts.deferLegacyParentReverseLink)]);
      },
      upsertNoteNativeLinkInField(ownerNote, linkedNote, fieldName) { calls.push(['upsertLink', ownerNote.noteId, linkedNote.noteId, fieldName]); return { updated: true, added: true }; }
    },
    KnowledgeBaseIndexer: {
      cleanHighlightMarkers: s => String(s || '').replace(/__HL_\d+_\d+__/g, ''),
      decodeHtmlEntities: s => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'),
      buildIndexEntry(n, _mode, opts) {
        const t = detectType(n);
        if (!t) {
          if (opts && opts.diagnostic) opts.diagnostic.reason = 'missing-type';
          return null;
        }
        return { id: n.noteId, type: t, title: n.noteTitle };
      }
    },
    IntermediateKnowledgeIndexer: {
      buildIndexEntry(n, _mode, opts) {
        const hasTitle = !!String(n && n.noteTitle || '').trim();
        const hasComments = Array.isArray(n && n.comments) && n.comments.length > 0;
        if (!hasTitle && !hasComments) {
          if (opts && opts.diagnostic) opts.diagnostic.reason = 'empty-content';
          return null;
        }
        return { id: n.noteId, title: n.noteTitle || '' };
      }
    },
    KnowledgeBasePlanRuntime: {
      captureLocalCard: capture,
      paths: () => ({ directory: '/db/org', snapshot: '/db/org/s.json', request: '/db/org/req.json', result: '/db/org/res.json' }),
      snapshot() { throw Error('full-inventory-forbidden'); }
    },
    Database: {
      sharedInstance: () => ({
        getNotebookById: topicId => ({ topicId, mainDocMd5: 'test-main-document' })
      })
    },
    Note: {
      createWithTitleNotebookDocument(title, notebook, doc) {
        assert.equal(doc.docMd5, notebook.mainDocMd5);
        const id = 'NEW_UUID_' + (nextSeq++);
        const created = makeNode(id, title, 12);
        created.notebookId = notebook.topicId;
        created.startPage = null;
        created.endPage = null;
        calls.push(['create', id, title]);
        return created;
      }
    },
    MNUtil: {
      getDocById: docMd5 => ({ docMd5 }),
      currentWindow: window,
      currentNotebookId: 'STUDY',
      dbFolder: '/db',
      getNoteById: id => nodes.get(id),
      isfileExists: p => files.has(p),
      readText: p => JSON.stringify(files.get(p)),
      writeJSON: (p, v) => {
        if (options.failStorage || options.failStoragePath === p) return false;
        files.set(p, options.corruptStorage || options.corruptStoragePath === p ? { corrupted: true } : copy(v));
        return true;
      },
      log(payload) { logs.push(copy(payload)); },
      copy(text) { clipboard = String(text); calls.push(['copy', clipboard.length]); },
      postNotification(name, info) { broadcasts.push([name, info]); calls.push(['broadcast', name, info.message]); },
      undoGrouping(fn) { calls.push(['undoGroup']); fn(); },
      delay: async () => { await new Promise(r => setImmediate(r)); }
    },
    MNNote: {
      new: n => (typeof n === 'string' ? nodes.get(n) : n),
      detachMergedSourceFromParent(src, tgt) {
        const s = typeof src === 'string' ? nodes.get(src) : src;
        const t = typeof tgt === 'string' ? nodes.get(tgt) : tgt;
        if (!s || !t || s.noteId === t.noteId || String(s.groupNoteId || '') !== String(t.noteId || '') || !s.parentNote) return false;
        s.removeFromParent();
        return true;
      }
    },
    Application: {
      sharedInstance: () => ({
        refreshAfterDBChanged() { calls.push(['refreshDB']); },
        showHUD(msg) { calls.push(['hud', msg]); }
      })
    },
    UIAlertView: { showWithTitleMessageStyleCancelButtonTitleOtherButtonTitlesTapBlock: (...args) => calls.push(['alert', args]) }
  });
  owner.refreshSearchCardIndex = async (id, opts) => {
    calls.push(['index', id, opts.indexSource]);
    return options.indexFailure ? { success: false } : { success: true };
  };
  // Use production storage with strict JSON readback; only native access and
  // fixture paths remain mocked.
  const localRuntime = ctx.KnowledgeBasePlanRuntime;
  require('./support/runtime-paths.js').loadImportProgress(ctx);
  vm.runInContext(runtimeSource, ctx);
  ctx.KnowledgeBasePlanRuntime = Object.assign(localRuntime, {
    readJSON: ctx.KnowledgeBasePlanRuntime.readJSON,
    writeJSON: ctx.KnowledgeBasePlanRuntime.writeJSON
  });
  vm.runInContext(source, ctx);
  ctx.KnowledgeBaseScopedPlan = { invalidate() {} };
  vm.runInContext(entrySource, ctx);

  const plan = {
    schema: 'mnkb.chapter-prep.v1',
    requestId: 'prep-4-1',
    meta: { section: '4.1 Banach 代数' },
    indexSources: ['main'],
    scopedCleanups: [
      {
        op: 'rename',
        noteId: 'OLD_SPEC_CLS',
        expectedTitle: '“复单位 Banach 代数的元素的谱”相关定义',
        expectedParentId: 'ROOT_CLS',
        newTitle: '“复单位 Banach 代数 𝒜 的元素 x∈𝒜 的谱 σ(x)”相关定义'
      },
      {
        op: 'move',
        noteId: 'LEGACY_CARD',
        expectedTitle: 'Gelfand-Mazur 旧笔记',
        expectedParentId: 'ROOT_CLS',
        targetParentId: '$slot:cls_props'
      }
    ],
    newClassifications: [
      {
        slotId: '$slot:cls_props',
        parentId: 'ROOT_CLS',
        expectedParentTitle: '“复单位 Banach 代数”相关定义',
        title: '“复单位 Banach 代数 𝒜 的基本性质”相关命题',
        classificationSubtype: '命题'
      }
    ],
    newLeafShells: [
      {
        slotId: '$slot:def_reuse',
        role: '定义',
        parentId: 'ROOT_CLS',
        title: '【定义 >> 复单位 Banach 代数 𝒜】; 单位元; unit element; identity'
      },
      {
        slotId: '$slot:def_spectrum',
        role: '定义',
        parentId: 'OLD_SPEC_CLS',
        title: '【定义 >> 复单位 Banach 代数 𝒜 的元素 x∈𝒜】; 谱; σ(x); spectrum; spectral set'
      },
      {
        slotId: '$slot:prop_gm',
        role: '命题',
        parentId: '$slot:cls_props',
        title: '【命题 >> 复单位 Banach 代数 𝒜 的基本性质】若 𝒜 中每个非零元都可逆, 则 𝒜 与 ℂ 等距同构; Gelfand-Mazur 定理',
        links: [{ field: '所需知识', targetId: '$slot:def_spectrum' }]
      }
    ],
    pinPlan: {
      packageId: 'pkg-4-1',
      folderDisplayName: '4.1 Banach 代数',
      groups: [
        { id: 'grp-defs', name: '基本定义', order: 0 },
        { id: 'grp-props', name: '核心定理', order: 1 }
      ],
      items: [
        { itemId: 'p1', type: 'card', cardRef: '$slot:def_reuse', groupId: 'grp-defs' },
        { itemId: 'p2', type: 'card', cardRef: '$slot:def_spectrum', pinTitle: '02、 【定义】元素 x∈𝒜 的谱 σ(x)', groupId: 'grp-defs' },
        { itemId: 'p3', type: 'card', cardRef: '$slot:prop_gm', groupId: 'grp-props' }
      ]
    }
  };

  return {
    ctx,
    api: ctx.KnowledgeBaseChapterPrep,
    entry: ctx.KnowledgeBasePlanEntry,
    owner,
    nodes,
    makeNode,
    files,
    calls,
    logs,
    plan,
    getClipboard: () => clipboard,
    broadcasts
  };
}

(async () => {
  let checks = 0;

  for (const deliveryMode of ['immediate', 'push-first-section']) {
    for (const change of ['database', 'notebook', 'reopen']) {
      const h = createHarness(), prepared = h.api.preview(h.owner, h.plan);
      await h.api.apply(h.owner, h.plan, prepared, { deliveryMode: 'archive-only' });
      const replay = h.api.preview(h.owner, h.plan);
      const path = '/db/org/chapter-prep/prep-4-1.json', receipt = copy(h.files.get(path));
      h.ctx.MNUtil.delay = async seconds => {
        if (seconds !== 0.12) return;
        if (change === 'database') h.ctx.MNUtil.dbFolder = '/other';
        if (change === 'notebook') h.ctx.MNUtil.currentNotebookId = 'OTHER';
        if (change === 'reopen') h.api.invalidate(h.owner);
      };
      await assert.rejects(h.api.apply(h.owner, h.plan, replay, { deliveryMode }), /chapter-prep-(context|scene)-changed/);
      assert.equal(h.broadcasts.length, 0);
      assert.equal(h.calls.some(call => call[0] === 'copy'), false);
      assert.deepEqual(h.files.get(path), receipt);
      checks++;
    }
  }
  for (const deliveryMode of ['immediate', 'push-first-section']) {
    const h = createHarness(), path = '/db/org/chapter-prep/prep-4-1.json';
    const send = () => h.api.apply(h.owner, h.plan, h.api.preview(h.owner, h.plan), { deliveryMode });
    const latest = () => new URL('https://local/' + h.broadcasts.at(-1)[1].message).searchParams;
    const reply = (params, values = {}) => h.api.handlePinnerReply(h.owner, { userInfo: {
      action: 'importPinJSON', requestId: params.get('requestId'), result: { ok: true, status: 'completed',
        packageId: params.get('packageId'), imported: 3, targetNodeId: 'DEST', ...values }
    } });
    await send();
    const first = latest();
    await send();
    const second = latest();
    assert.equal(reply(first), false, 'A late receipt from a superseded send must leave the new request pending');
    for (const invalid of [{ imported: 1 }, { imported: -1, verifiedExisting: 4 }, { imported: 2.5, verifiedExisting: 0.5 }, { targetNodeId: '' }]) {
      assert.equal(reply(second, invalid), false, 'Partial counts and missing destinations cannot confirm an import');
    }
    assert.equal(h.files.get(path).pinnerDelivery.status, 'unconfirmed');
    h.files.get(path).index.completed.push('index-updated-after-send');
    if (deliveryMode === 'push-first-section') {
      const write = h.ctx.MNUtil.writeJSON;
      h.ctx.MNUtil.writeJSON = (p, record) => p === path ? false : write(p, record);
      assert.equal(reply(second), false, 'A journal write error keeps the receipt retryable');
      assert.equal(h.api.loadBookReadingLibrary().books[0].sections[0].delivery.status, 'complete');
      h.ctx.MNUtil.writeJSON = write;
      h.owner._mnkbPinnerDeliveries.clear(); // Simulate reopening the addon between the two writes.
    }
    assert.equal(reply(second), true);
    assert.equal(h.files.get(path).pinnerDelivery.status, 'complete');
    assert.ok(h.files.get(path).index.completed.includes('index-updated-after-send'));
    assert.equal(reply(second), false);
    const post = h.ctx.MNUtil.postNotification;
    h.ctx.MNUtil.postNotification = (name, info) => {
      post(name, info);
      assert.equal(reply(latest(), { imported: 0, verifiedExisting: 3 }), true);
    };
    await send();
    assert.equal(h.files.get(path).pinnerDelivery.status, 'complete', 'A synchronous callback survives the final send write');
    assert.equal(h.files.get(path).pinnerDelivery.verifiedExisting, 3);
    checks++;
  }

  // An unreadable archive must never turn an incoming PDF locator into a replacement library.
  for (const failure of ['schema', 'bucket', 'record', 'read']) {
    const h = createHarness();
    const path = '/db/org/card-source-locators.json';
    h.plan.newLeafShells[0].sourceLocator = {itemRef: 'A', pdfPage: 3};
    const prepared = h.api.preview(h.owner, h.plan);
    const archive = {schema: 'mnkb.card-source-locators.v1', byCardId: {OLD: [{pdfPage: 11}]}};
    if (failure === 'schema') archive.schema = 'future-version';
    if (failure === 'bucket') archive.byCardId.OTHER = {};
    if (failure === 'record') archive.byCardId.OTHER = [null];
    h.files.set(path, copy(archive));
    const read = h.ctx.MNUtil.readText;
    if (failure === 'read') h.ctx.MNUtil.readText = file => file === path ? '{' : read(file);
    assert.throws(() => h.api.preview(h.owner, h.plan), /出处归档/);
    await assert.rejects(h.api.apply(h.owner, h.plan, prepared), /出处归档/);
    assert.deepEqual(h.files.get(path), archive);
    assert.deepEqual(Array.from(h.files.keys()), [path], 'stop before saving receipts or dispatching imports');
    assert(!h.calls.some(call => ['create', 'undoGroup', 'broadcast'].includes(call[0])));
    checks++;
  }

  // Semicolons inside mathematical notation are not title alias separators.
  {
    const unavailable = createHarness();
    unavailable.ctx.MNUtil.getDocById = () => null;
    assert.throws(() => unavailable.api.preview(unavailable.owner, unavailable.plan), /chapter-prep-native-create-unavailable/);
    assert.ok(!unavailable.calls.some(call => call[0] === 'create'));
    const h = createHarness();
    const prefix = '复赋范空间 L²(Ω; ℂ) 上的函数 f 的基本性质';
    h.makeNode('FORMULA_CLS', '“' + prefix + '”相关命题');
    const headline = '【命题 >> ' + prefix + '】';
    h.plan.scopedCleanups = [];
    h.plan.newClassifications = [];
    h.plan.newLeafShells = [
      { slotId: '$slot:formula_a', role: '命题', parentId: 'FORMULA_CLS', title: headline + 'f(0; 0)=0; 甲' },
      { slotId: '$slot:formula_b', role: '命题', parentId: 'FORMULA_CLS', title: headline + 'f(0; 1)=1; 乙' },
      { slotId: '$slot:formula_a_alias', role: '命题', parentId: 'FORMULA_CLS', title: headline + 'f(0; 0)=0; 甲的同义词' }
    ];
    h.plan.pinPlan.items = h.plan.newLeafShells.map((leaf, i) => ({
      itemId: 'formula_' + i, type: 'card', cardRef: leaf.slotId
    }));
    const result = await h.api.apply(h.owner, h.plan, h.api.preview(h.owner, h.plan));
    assert.equal(result.status, 'complete');
    assert.notEqual(result.slotMap['$slot:formula_a'], result.slotMap['$slot:formula_b']);
    assert.equal(result.slotMap['$slot:formula_a'], result.slotMap['$slot:formula_a_alias']);
    assert.equal(h.nodes.get(result.slotMap['$slot:formula_a']).noteTitle, headline + 'f(0; 0)=0; 甲; 甲的同义词');
    checks++;
  }

  // Declared shared slots must resolve before the native undo group starts.
  {
    const h = createHarness();
    h.plan.meta = { mode: 'book-prep', reuseSlotsFrom: { '$slot:def_reuse': 'earlier-book' } };
    const reference = h.plan.newLeafShells.find(spec => spec.slotId === '$slot:def_reuse');
    reference.title += '; 此处新增同义词';
    const existing = h.nodes.get('PREBUILT_DEF');
    const previousTitle = existing.noteTitle;
    existing.removeFromParent();
    assert.throws(() => h.api.preview(h.owner, h.plan), /chapter-prep-shared-card-missing/);
    h.nodes.get('ROOT_CLS').addChild(existing);
    const prepared = h.api.preview(h.owner, h.plan);
    const result = await h.api.apply(h.owner, h.plan, prepared);
    assert.equal(result.slotMap['$slot:def_reuse'], existing.noteId);
    assert.equal(existing.noteTitle, previousTitle);
    checks++;
  }

  // Existing shell parents must be cardified before their new classification
  // writes its reverse relation. A definition under a proposition stays in place.
  for (const placement of ['matching', 'proposition', 'wrong-subtype', 'unknown', 'root']) {
    const h = createHarness();
    const outer = h.makeNode('OUTER', placement === 'matching' ? '“旧定义”相关定义'
      : placement === 'wrong-subtype' ? '“命题”相关命题'
      : placement === 'unknown' ? '普通笔记' : '【命题 >> 原有命题】正文', 3);
    const old = h.makeNode('OLD_DEF', '【定义 >> 原有上下文】; 待补齐的定义', 2);
    if (placement !== 'root') outer.addChild(old);
    const original = { type: 'TextNote', text: '原正文及链接 marginnote4app://note/EXISTING' };
    old.comments = [original]; old.inReview = placement === 'proposition';
    const initialReview = old.inReview;
    h.plan.scopedCleanups = [];
    h.plan.newClassifications[0].parentId = old.noteId;
    delete h.plan.newClassifications[0].expectedParentTitle;
    h.plan.newLeafShells = [];
    h.plan.pinPlan.items = [{ itemId: 'p1', type: 'card', cardRef: '$slot:cls_props' }];
    const template = h.ctx.KnowledgeBaseTemplate;
    const make = template.makeCard;
    template.makeCard = function(n, ...args) {
      if (n === old) assert.equal(placement, 'matching', 'Unmatched parents must use in-place cardification');
      if (args[2].noteType === '归类') {
        assert(template.findFieldObjectByNormalizedName(n.parentNote, '相关链接'), 'Prepare the old parent before creating the classification');
      }
      return make.call(this, n, ...args);
    };
    h.calls.length = 0;
    const preview = h.api.preview(h.owner, h.plan);
    assert.equal(h.calls.length, 0, 'Preview remains read-only');
    assert(preview.templateSpecs['定义'], 'Include the old parent template in preflight even when only classification slots are created');
    const receipt = await h.api.apply(h.owner, h.plan, preview);
    assert.equal(receipt.status, 'complete');
    assert.equal(old.parentNote, placement === 'root' ? null : outer);
    assert.equal(old.comments.includes(original), true);
    assert.equal(old.inReview, initialReview, 'Keep existing review enrollment');
    assert.equal(h.calls.filter(c => c[0] === 'makeCard' && c[1] === old.noteId).length, placement === 'matching' ? 1 : 0);
    assert.equal(h.calls.filter(c => c[0] === 'mergeInPlace' && c[1] === old.noteId).length, placement === 'matching' ? 0 : 1);
    assert(h.calls.some(c => c[0] === 'index' && c[1] === old.noteId), 'Refresh repaired parent in the final import index stage');
    const nativeCalls = h.calls.filter(c => ['makeCard', 'mergeInPlace', 'create'].includes(c[0])).length;
    await h.api.apply(h.owner, h.plan, preview);
    assert.equal(h.calls.filter(c => ['makeCard', 'mergeInPlace', 'create'].includes(c[0])).length, nativeCalls, 'Completed replay must not cardify again');
    checks++;
  }

  for (const evidence of ['verified', 'unrelated', 'missing-source', 'wrong-parent']) {
    const h = createHarness(), T = h.ctx.KnowledgeBaseTemplate;
    const parent = h.makeNode('OUTER', '“原概念”相关定义', 12);
    const excerpt = h.makeNode('EXCERPT', '【定义 >> 原概念】; 原摘录', 2);
    excerpt.comments = [{ type: 'TextNote', text: '摘录正文' }];
    parent.addChild(excerpt);
    h.plan.scopedCleanups = [];
    const spec = h.plan.newClassifications[0];
    spec.parentId = excerpt.noteId;
    delete spec.expectedParentTitle;
    h.plan.newLeafShells = [];
    h.plan.pinPlan.items = [{ itemId: 'old-ref', type: 'card', cardRef: excerpt.noteId, sourceLocator: { itemRef: '定义', pdfPage: 12 } }];
    h.makeNode('RELATED_PROP', '【命题 >> 相关结论】原命题', 3);
    h.plan.proofTrees = [{ targetRef: 'RELATED_PROP', steps: [{ title: '使用原定义', paragraphs: ['参见[定义](marginnote4app://note/EXCERPT)。'] }] }];
    h.owner.removeSearchCardIndex = async (id, opts) => { h.calls.push(['retire', id, opts.indexSource]); return { success: true }; };
    const make = T.makeCard;
    T.hasConvertedExcerptSource = (host, id) => evidence !== 'missing-source' && host.noteId === 'HOST' && id === excerpt.noteId;
    T.makeCard = function(note, ...args) {
      if (note !== excerpt) return make.call(this, note, ...args);
      const host = h.makeNode('HOST', excerpt.noteTitle, 2);
      if (evidence !== 'wrong-parent') parent.addChild(host);
      if (evidence !== 'unrelated') excerpt.groupNoteId = host.noteId;
      return make.call(this, host, ...args);
    };
    const preview = h.api.preview(h.owner, h.plan);
    if (evidence === 'verified') {
      const receipt = await h.api.apply(h.owner, h.plan, preview);
      assert.equal(receipt.idMap.EXCERPT, 'HOST');
      assert.equal(h.nodes.get(receipt.slotMap[spec.slotId]).parentNote.noteId, 'HOST');
      assert.equal(receipt.pinExportPayload.pins[0].noteId, 'HOST');
      assert.equal(h.api.getCardSourceOccurrences('HOST')[0].pdfPage, 12);
      assert.equal(h.api.getCardSourceOccurrences('EXCERPT').length, 0);
      const step = h.nodes.get(receipt.createdProofNodeIds[0]);
      assert(step.comments.some(c => c.text.includes('marginnote4app://note/HOST')));
      assert.equal(receipt.index.status, 'complete');
      assert(h.calls.findIndex(c => c[0] === 'retire' && c[1] === 'EXCERPT') > h.calls.findIndex(c => c[0] === 'index' && c[1] === 'HOST'));
      assert(receipt.index.jobs.some(job => job.id === 'HOST'));
      const replay = await h.api.apply(h.owner, h.plan, preview);
      assert(replay.replayed);
    } else {
      await assert.rejects(() => h.api.apply(h.owner, h.plan, preview), /parent-conversion-unverified/);
      assert(!h.calls.some(call => call[0] === 'create'));
    }
    checks++;
  }

  for (const fault of ['missing-parent-template', 'changed-parent-template']) {
    const h = createHarness(), old = h.makeNode('OLD_DEF', '旧定义原文', 2);
    old.comments = [];
    h.plan.scopedCleanups = [{ op: 'rename', noteId: old.noteId, newTitle: '【定义 >> 预定上下文】; 旧定义' }];
    h.plan.newClassifications[0].parentId = old.noteId;
    delete h.plan.newClassifications[0].expectedParentTitle;
    h.plan.newLeafShells = [];
    h.plan.pinPlan.items = [{ itemId: 'p1', type: 'card', cardRef: '$slot:cls_props' }];
    const template = h.ctx.KnowledgeBaseTemplate, getSpec = template.getEmptyCardTemplateSpec;
    const failSpec = function(role) {
      if (role === '定义') {
        if (fault === 'missing-parent-template') throw Error('missing-definition-template');
        return { ...getSpec(role), templateId: 'DIFFERENT_TEMPLATE' };
      }
      return getSpec(role);
    };
    h.calls.length = 0;
    if (fault === 'missing-parent-template') {
      template.getEmptyCardTemplateSpec = failSpec;
      assert.throws(() => h.api.preview(h.owner, h.plan), /missing-definition-template/);
    } else {
      const preview = h.api.preview(h.owner, h.plan);
      assert(preview.templateSpecs['定义'], 'Use the planned rename to determine the parent template');
      template.getEmptyCardTemplateSpec = failSpec;
      await assert.rejects(h.api.apply(h.owner, h.plan, preview), /template-changed-after-preview:定义/);
    }
    assert.equal(old.noteTitle, '旧定义原文');
    assert(!h.calls.some(c => ['undoGroup', 'create', 'makeCard', 'mergeInPlace'].includes(c[0])), 'Reject missing/changed parent templates before any native changes');
    checks++;
  }

  // 1. Preview + Apply + Idempotent Reuse + Legacy Move + Pin Backfill + Broadcast
  {
    const h = createHarness();
    const p = h.api.preview(h.owner, h.plan);
    assert.equal(p.stats.newClassificationCount, 1);
    assert.equal(p.stats.newLeafShellCount, 3);
    assert.equal(p.stats.cleanupCount, 2);
    assert.equal(h.calls.length, 0, 'Preview must be pure read-only');

    const receipt = await h.api.apply(h.owner, h.plan, p);
    assert.equal(receipt.status, 'complete');
    assert.equal(receipt.index.status, 'complete');
    const savedBefore = h.files.get('/db/org/chapter-prep/prep-4-1.before.json');
    assert.equal(Core.same(savedBefore, { plan: h.plan, prepared: p }), true, 'Recovery backup must preserve the exact preview');
    assert.deepEqual(receipt.reusedSlots, ['$slot:def_reuse'], 'Same-title child under parent should be idempotently reused');
    assert.equal(receipt.slotMap['$slot:def_reuse'], 'PREBUILT_DEF');
    assert.equal(receipt.createdIds.length, 3, '1 classification + 2 genuinely new leaf shells created');
    assert.deepEqual(h.calls.filter(c => c[0] === 'width').map(c => c[1]).sort(), receipt.createdIds.slice().sort(), 'only new cards get the import width; reused cards retain manual widths');

    const clsPropsId = receipt.slotMap['$slot:cls_props'];
    assert.equal(h.nodes.get('OLD_SPEC_CLS').noteTitle, '“复单位 Banach 代数 𝒜 的元素 x∈𝒜 的谱 σ(x)”相关定义');
    assert.equal(h.nodes.get('LEGACY_CARD').parentNote.noteId, clsPropsId, 'Misplaced legacy card moved under newly created $slot classification');

    const parsedClipboard = JSON.parse(h.getClipboard());
    assert.equal(parsedClipboard.mnpinnerPayloadType, 'pinExport');
    assert.equal(parsedClipboard.version, '1.0');
    assert.equal(parsedClipboard.pins.length, 3);
    assert.equal(parsedClipboard.pins[0].noteId, 'PREBUILT_DEF');
    // Concise Pin display title rules:
    // - p1 auto-derived for 定义 strips '; unit element; identity'
    assert.equal(parsedClipboard.pins[0].title, '【定义】单位元');
    // - p2 strips accidental leading sequence '02、 '
    assert.equal(parsedClipboard.pins[1].title, '【定义】元素 x∈𝒜 的谱 σ(x)');
    assert.equal(parsedClipboard.pins[1].noteId, receipt.slotMap['$slot:def_spectrum']);
    // - p3 strips trailing '; Gelfand-Mazur 定理' alias tail in auto-derived summary
    assert.equal(parsedClipboard.pins[2].noteId, receipt.slotMap['$slot:prop_gm']);
    assert.ok(!parsedClipboard.pins.some(pin => String(pin.noteId || '').startsWith('$slot:')));
    assert.equal(h.broadcasts.length, 1);
    assert.match(h.broadcasts[0][1].message, /^mnpinner\?action=importPinJSON&source=clipboard&packageId=pkg-4-1&placement=current&requestId=chapter-pin-[^&]+&replyNotificationName=MNKBChapterPinnerReply$/);

    // Replay must not create more cards, but re-delivers Pin JSON to clipboard/Pinner
    const createCountBefore = h.calls.filter(c => c[0] === 'create').length;
    const replay = await h.api.apply(h.owner, h.plan, p);
    assert.equal(replay.replayed, true);
    assert.equal(h.calls.filter(c => c[0] === 'create').length, createCountBefore);
    assert.equal(h.broadcasts.length, 2);
    assert.equal(h.calls.filter(c => c[0] === 'width').length, 3, 'request replay never reapplies widths');
    checks++;
  }

  // 2. ID-only matching (live titles / prior parents may differ or expectedTitle may be omitted)
  {
    const h = createHarness();
    // Exact reproduction of logexport_1794625764022.json: live classification card already has '𝒜' in title
    h.nodes.get('OLD_SPEC_CLS').noteTitle = '“复单位 Banach 代数 𝒜 的元素”相关定义';
    h.nodes.get('ROOT_CLS').noteTitle = '“复单位 Banach 代数 𝒜”相关定义';
    const tempFolder = h.makeNode('TEMP_FOLDER', '临时收容分支', 12);
    h.nodes.get('ROOT_CLS').addChild(tempFolder);
    tempFolder.addChild(h.nodes.get('LEGACY_CARD'));
    // Also omit expectedTitle completely on the second cleanup item
    delete h.plan.scopedCleanups[1].expectedTitle;
    h.calls.length = 0;

    const p = h.api.preview(h.owner, h.plan);
    assert.equal(p.stats.metadataDriftCount >= 3, true, 'Title/parent annotation differences should be recorded as non-blocking drift');
    assert.ok(h.logs.some(entry => entry.level === 'INFO' && String(entry.message || '').includes('preview.metadataDrift')));
    const receipt = await h.api.apply(h.owner, h.plan, p);
    assert.equal(receipt.status, 'complete');
    assert.equal(h.nodes.get('OLD_SPEC_CLS').noteTitle, '“复单位 Banach 代数 𝒜 的元素 x∈𝒜 的谱 σ(x)”相关定义');
    assert.equal(h.nodes.get('LEGACY_CARD').parentNote.noteId, receipt.slotMap['$slot:cls_props']);
    checks++;
  }

  // 2b. True ID/boundary/safety guards: missing ID, missing group host, group cycle, wrong study set, same-study-set-ref rename guard, and structured MNLog ERROR diagnostics
  for (const [mutate, expectedErrPattern] of [
    [h => { h.plan.scopedCleanups[0].noteId = 'MISSING_UUID_999'; }, /chapter-prep-card-not-found:MISSING_UUID_999/],
    [h => { h.nodes.get('OLD_SPEC_CLS').notebookId = 'OTHER_STUDY_SET'; }, /chapter-prep-card-outside-study-set:OLD_SPEC_CLS/],
    [h => { h.nodes.get('LEGACY_CARD').groupNoteId = 'MISSING_MERGED_HOST'; }, /chapter-prep-group-host-not-found:LEGACY_CARD/],
    [h => { h.nodes.get('LEGACY_CARD').groupNoteId = 'OLD_SPEC_CLS'; h.nodes.get('OLD_SPEC_CLS').groupNoteId = 'LEGACY_CARD'; }, /chapter-prep-group-cycle:OLD_SPEC_CLS/],
    [h => { h.nodes.get('OLD_SPEC_CLS').originNoteId = 'ROOT_CLS'; }, /chapter-prep-reference-card-rename-blocked:OLD_SPEC_CLS/],
    [h => { h.plan.newLeafShells[0].parentId = '$slot:undeclared'; }, /chapter-prep-parent-slot-missing/],
    [h => { h.plan.pinPlan.items[0].cardRef = '$slot:missing'; }, /chapter-prep-pin-slot-missing/]
  ]) {
    const h = createHarness();
    mutate(h);
    assert.throws(() => h.api.preview(h.owner, h.plan), expectedErrPattern);
    assert.equal(h.calls.length, 0);
    assert.ok(h.logs.some(entry => entry.level === 'ERROR' && String(entry.source || '').includes('chapterPrep')), 'Every failure must emit an ERROR entry to MNLog');
    assert.equal(h.getClipboard(), '', 'Error logging must never overwrite the system clipboard');
    checks++;
  }

  // 3. PlanEntry menu dispatch + human-readable error HUD + MNLog context
  {
    const h = createHarness();
    h.files.set('/prep.json', h.plan);
    h.ctx.MNUtil.importFile = async () => '/prep.json';
    await h.entry.importPlan(h.owner);
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
    const alertCall = h.calls.find(c => c[0] === 'alert');
    assert(alertCall, 'Menu import should open confirmation alert for mnkb.chapter-prep.v1');
    assert.equal(alertCall[1][0], '章节预备建壳与 Pin 回填');
    assert.deepEqual(Array.from(alertCall[1][4]), ['仅归档书目库（推荐）', '归档并打开书目顺读库']);
    alertCall[1][5](null, 1); // Tap default '仅归档书目库（推荐）'
    for (let i = 0; i < 15; i++) await new Promise(r => setImmediate(r));
    assert.equal(h.broadcasts.length, 0, 'Default archive-only confirmation must not overwrite clipboard or push to MNPinner');
    const libAfterArchive = h.api.loadBookReadingLibrary();
    assert.equal(libAfterArchive.books.length, 1);
    assert.equal(libAfterArchive.books[0].sections.length, 1);
    assert.ok(h.logs.some(entry => entry.source === 'MN KnowledgeBase:planEntry' && entry.message.includes('importSelectedPlan.applyDone')));

    // Optional button 2 ('归档并打开书目顺读库') pushes first section immediately
    const hPushOpt = createHarness();
    hPushOpt.files.set('/prep-push.json', hPushOpt.plan);
    hPushOpt.ctx.MNUtil.importFile = async () => '/prep-push.json';
    await hPushOpt.entry.importPlan(hPushOpt.owner);
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
    const pushAlertCall = hPushOpt.calls.find(c => c[0] === 'alert');
    pushAlertCall[1][5](null, 2); // Tap '归档并打开书目顺读库'
    for (let i = 0; i < 15; i++) await new Promise(r => setImmediate(r));
    assert.equal(hPushOpt.broadcasts.length, 0, 'Opening the library must wait for an explicit chapter and destination');

    const errHarness = createHarness();
    errHarness.plan.scopedCleanups[0].noteId = 'MISSING_UUID_404';
    errHarness.files.set('/bad-prep.json', errHarness.plan);
    errHarness.ctx.MNUtil.importFile = async () => '/bad-prep.json';
    await errHarness.entry.importPlan(errHarness.owner);
    for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r));
    const huds = errHarness.calls.filter(c => c[0] === 'hud').map(c => c[1]);
    assert.ok(huds.some(msg => msg.includes('未找到卡片') && msg.includes('MNLog')), 'PlanEntry HUD should guide user to MNLog on missing ID');
    const errLog = errHarness.logs.find(entry => entry.level === 'ERROR' && entry.detail && entry.detail.noteId === 'MISSING_UUID_404');
    assert(errLog, 'MNLog ERROR detail should expose missing noteId and roleContext');
    checks++;
  }

  // 4. Interleaved 定义 ($slot) -> 归类 ($slot) -> 命题 ($slot) DAG + cycle rejection
  {
    const h = createHarness();
    h.plan.newLeafShells.push({
      slotId: '$slot:def_div',
      role: '定义',
      parentId: 'ROOT_CLS',
      title: '【定义 >> 复单位 Banach 代数】; 可除的复单位 Banach 代数 𝒜'
    });
    h.plan.newClassifications.push({
      slotId: '$slot:cls_div_props',
      parentId: '$slot:def_div',
      title: '“可除的复单位 Banach 代数 𝒜 的基本性质”相关命题',
      classificationSubtype: '命题'
    });
    h.plan.newLeafShells.push({
      slotId: '$slot:prop_div_child',
      role: '命题',
      parentId: '$slot:cls_div_props',
      title: '【命题 >> 可除的复单位 Banach 代数 𝒜 的基本性质】𝒜≅ℂ'
    });
    const p = h.api.preview(h.owner, h.plan);
    const receipt = await h.api.apply(h.owner, h.plan, p);
    assert.equal(receipt.status, 'complete');
    const defId = receipt.slotMap['$slot:def_div'];
    const clsId = receipt.slotMap['$slot:cls_div_props'];
    const propId = receipt.slotMap['$slot:prop_div_child'];
    assert.equal(h.nodes.get(clsId).parentNote.noteId, defId, 'Classification $slot created after its parent Definition $slot');
    assert.equal(h.nodes.get(propId).parentNote.noteId, clsId, 'Proposition $slot attached under Classification $slot');
    assert.ok(h.calls.some(c => c[0] === 'upsertLink' && c[3] === '所需知识'), 'Native link inserted via upsertNoteNativeLinkInField');

    const cyc = createHarness();
    cyc.plan.newClassifications[0].parentId = '$slot:prop_gm';
    assert.throws(() => cyc.api.validate(cyc.plan), /chapter-prep-slot-cycle/);
    checks++;
  }

  // 5. Real iPad reproduction: PDF-excerpted mindmap parent (originNoteId in PDF document topic),
  //    semicolon/highlight title normalization, untitled historical OCR card index skip, and pre-native failure retry
  {
    const h = createHarness();
    const pdfHighlight = h.makeNode('PDF_DOC_HL_1', '', 2);
    pdfHighlight.notebookId = 'PDF_DOCUMENT_TOPIC_ID';
    const linfDef = h.makeNode('A5E2B45C', '【定义：测度空间上的复值 Lᵖ 空间】；L∞ 空间;__HL_0_2__L∞(X,μ)', 2);
    linfDef.originNoteId = 'PDF_DOC_HL_1';
    h.nodes.get('ROOT_CLS').addChild(linfDef);

    const untitledLegacy = h.makeNode('4618CF16', '', 3);
    untitledLegacy.originNoteId = 'PDF_DOC_HL_1';
    h.nodes.get('ROOT_CLS').addChild(untitledLegacy);
    h.calls.length = 0;

    h.plan.indexSources = ['main', 'history-card'];
    h.plan.newClassifications.push({
      slotId: '$slot:cls_linf_func_defs',
      parentId: 'A5E2B45C',
      expectedParentTitle: '【定义：测度空间上的复值 Lᵖ 空间】; L∞ 空间; L∞(X,μ)',
      title: '“测度空间 (X, 𝔐, μ) 上的复值函数 ϕ∈L∞(X, μ)”相关定义',
      classificationSubtype: '定义'
    });
    h.plan.scopedCleanups.push({
      op: 'move',
      noteId: '4618CF16',
      expectedParentId: 'ROOT_CLS',
      expectedTitle: '',
      targetParentId: '$slot:cls_props'
    });

    // Simulate a prior pre-native failure receipt (nativeAttempted: false) — should allow retry cleanly
    h.files.set('/db/org/chapter-prep/prep-4-1.json', {
      schema: 'mnkb.chapter-prep-receipt.v1',
      requestId: 'prep-4-1',
      planHash: 'old',
      context: { studySetId: 'STUDY', databaseFolder: '/db' },
      status: 'failed',
      nativeAttempted: false,
      requiresUndo: false,
      error: 'prior-transient-error'
    });

    const p = h.api.preview(h.owner, h.plan);
    assert.equal(p.stats.documentExcerptCount >= 2, true, 'PDF-excerpted mindmap cards must be recognized and allowed');
    const receipt = await h.api.apply(h.owner, h.plan, p);
    assert.equal(receipt.status, 'complete');
    assert.equal(receipt.index.status, 'complete');
    assert.ok(receipt.index.skipped.some(s => s.id === '4618CF16'), 'Untitled image-only legacy card must skip index build cleanly without failing apply');
    const parsedClip = JSON.parse(h.getClipboard());
    assert.equal(parsedClip.mnpinnerPayloadType, 'pinExport', 'Clipboard must still hold valid MNPinner pinExport JSON after MNLog emissions');
    checks++;
  }

  // 6. Native Undo (⌘Z) / deleted shell reconciliation after 'complete' + verified Undo after 'failed' + preserveActiveFilePicker
  {
    const h = createHarness();
    const p1 = h.api.preview(h.owner, h.plan);
    const r1 = await h.api.apply(h.owner, h.plan, p1);
    assert.equal(r1.status, 'complete');
    assert.equal(r1.createdIds.length, 3);

    // Simulate MarginNote Native Undo (⌘Z): remove createdIds from DB and revert cleanup mutations
    for (const id of r1.createdIds) {
      const node = h.nodes.get(id);
      if (node && node.parentNote && Array.isArray(node.parentNote.childNotes)) {
        node.parentNote.childNotes = node.parentNote.childNotes.filter(c => c.noteId !== id);
      }
      h.nodes.delete(id);
    }
    h.nodes.get('OLD_SPEC_CLS').noteTitle = '“复单位 Banach 代数的元素的谱”相关定义';
    h.nodes.get('ROOT_CLS').addChild(h.nodes.get('LEGACY_CARD'));

    const pAfterUndo = h.api.preview(h.owner, h.plan);
    assert.ok(!pAfterUndo.replayed, 'Undone receipt must not replay dead noteIds');
    assert.ok(h.files.has('/db/org/chapter-prep/prep-4-1.reverted.json'), 'Reverted receipt should be archived');
    const r2 = await h.api.apply(h.owner, h.plan, pAfterUndo);
    assert.equal(r2.status, 'complete');
    assert.ok(!r2.replayed);
    assert.equal(r2.createdIds.length, 3, 'Missing shells must be cleanly recreated after Undo');
    for (const newId of Object.values(r2.slotMap)) {
      assert.ok(h.nodes.has(newId), 'Every exported slot ID must exist in live DB');
    }
    checks++;
  }

  {
    const h = createHarness();
    const p1 = h.api.preview(h.owner, h.plan);
    // Simulate a failed mid-flight receipt + .before.json
    h.files.set('/db/org/chapter-prep/prep-4-1.before.json', { plan: h.plan, prepared: p1 });
    h.files.set('/db/org/chapter-prep/prep-4-1.json', {
      schema: 'mnkb.chapter-prep-receipt.v1',
      requestId: 'prep-4-1',
      planHash: p1.planHash,
      context: p1.context,
      status: 'failed',
      nativeAttempted: true,
      requiresUndo: true,
      createdIds: ['HALF_CREATED'],
      error: 'simulated-crash'
    });
    const orphan = h.makeNode('HALF_CREATED', '半成品');
    h.nodes.get('ROOT_CLS').addChild(orphan);
    assert.throws(() => h.api.preview(h.owner, h.plan), /chapter-prep-prior-result-requires-inspection/);

    // Now simulate user completing Native Undo back to exact .before.json state
    h.nodes.get('ROOT_CLS').childNotes = h.nodes.get('ROOT_CLS').childNotes.filter(c => c.noteId !== 'HALF_CREATED');
    h.nodes.delete('HALF_CREATED');
    const pRecovered = h.api.preview(h.owner, h.plan);
    assert.equal(pRecovered.schema, 'mnkb.chapter-prep-preview.v1');
    assert.ok(h.files.has('/db/org/chapter-prep/prep-4-1.undone.json'));

    // Also verify iPadOS sceneWillResignActive preserveActiveFilePicker behavior
    h.files.set('/prep.json', h.plan);
    let resolvePicker;
    let dialogArgs = null;
    h.ctx.MNUtil.importFile = () => new Promise(r => { resolvePicker = r; });
    h.ctx.UIAlertView.showWithTitleMessageStyleCancelButtonTitleOtherButtonTitlesTapBlock = (...args) => { dialogArgs = args; };
    await h.entry.importPlan(h.owner);
    h.entry.cancelPending(h.owner, { preserveActiveFilePicker: true }); // iPadOS UIDocumentPicker focus shift
    resolvePicker('/prep.json');
    await new Promise(r => setTimeout(r, 20));
    assert.ok(dialogArgs, 'Active file picker must survive sceneWillResignActive with preserveActiveFilePicker');
    // Once preview alert is shown, sceneWillResignActive MUST invalidate the preview alert!
    h.entry.cancelPending(h.owner, { preserveActiveFilePicker: true });
    let hudMsg = '';
    h.ctx.Application.sharedInstance = () => ({ showHUD: m => { hudMsg = m; } });
    dialogArgs[5](null, 1);
    assert.match(hudMsg, /预览已失效/);
    checks++;
  }

  // 7. Note ID vs Card / Group ID canonical resolution:
  //    (a) Exact reproduction of logexport_1794627189144.json (4618CF16 merged into E131D6C8 + 24123526 merged into 727C22CB with stale ghost parents)
  //    (b) Document-level excerpt Note ID (realGroupNoteIdForTopicId) & 1-to-1 converted Note ID across parentId, cleanups, links, and Pin backfill
  //    (c) Sub-note move targeting its own host card (no false self-parent error)
  {
    const h = createHarness();
    // (a) Merged sub-note 4618CF16 -> E131D6C8 (where E131D6C8 is explicitly pinned in the plan)
    const oldLpParent = h.makeNode('B455FBED', '“𝓁ᵖ(ℤ)”相关定义', 12);
    const specPropsCls = h.makeNode('5EBC06E5', '“复单位 Banach 代数 𝒜 中元素 x 的谱集 σ(x) 的基本性质”相关命题', 12);
    h.nodes.get('ROOT_CLS').addChild(oldLpParent);
    h.nodes.get('ROOT_CLS').addChild(specPropsCls);
    const formalCard = h.makeNode('E131D6C8', '【命题 >> 复单位 Banach 代数 𝒜 中元素 x∈𝒜 的谱 σ(x) 的基本性质】谱集非空：σ(x)≠∅', 3);
    specPropsCls.addChild(formalCard);
    const mergedGhost1 = h.makeNode('4618CF16', '', 3);
    oldLpParent.addChild(mergedGhost1);
    mergedGhost1.groupNoteId = 'E131D6C8';
    mergedGhost1.realGroupNoteIdForTopicId = topicId => (topicId === 'STUDY' ? 'E131D6C8' : '');

    // Diverged ghost sub-note 24123526 -> 727C22CB (727C22CB NOT in pinPlan, already placed under SUB_7B09 != 8EE31317)
    const hardyDef = h.makeNode('8EE31317', '【定义 >> H²(𝕋)】; Hardy 移位 T_z', 2);
    const hardySubCls = h.makeNode('SUB_7B09', '“Hardy 移位 T_z 的谱结构”相关命题', 12);
    const hardyTargetCls = h.makeNode('7B09CB5E', '“Hardy 移位 T_z 的基本性质”相关命题', 12);
    h.nodes.get('ROOT_CLS').addChild(hardyDef);
    h.nodes.get('ROOT_CLS').addChild(hardySubCls);
    h.nodes.get('ROOT_CLS').addChild(hardyTargetCls);
    const hardyFormal = h.makeNode('727C22CB', '【命题 >> Hardy 移位 T_z 的谱结构】σ(T_z)=𝔻̄', 3);
    hardySubCls.addChild(hardyFormal);
    const mergedGhost2 = h.makeNode('24123526', '', 3);
    hardyDef.addChild(mergedGhost2);
    mergedGhost2.groupNoteId = '727C22CB';
    mergedGhost2.realGroupNoteIdForTopicId = topicId => (topicId === 'STUDY' ? '727C22CB' : '');

    // (b) 1-to-1 Document excerpt Note ID -> MindMap Host Card Group ID
    const docExcerpt = h.makeNode('DOC_EXCERPT_NOTE_1', 'PDF 原文摘录', 2);
    docExcerpt.notebookId = 'PDF_DOC_TOPIC_99';
    docExcerpt.realGroupNoteIdForTopicId = topicId => (topicId === 'STUDY' ? 'MINDMAP_GROUP_CARD_1' : '');
    const mindmapGroupCard = h.makeNode('MINDMAP_GROUP_CARD_1', '【定义：旧前缀】; 预解映射', 2);
    mindmapGroupCard.originNoteId = 'DOC_EXCERPT_NOTE_1';
    h.nodes.get('ROOT_CLS').addChild(mindmapGroupCard);

    // 1-to-1 post-index toNoExcerptVersion Note ID -> Host Card Group ID (properly detached)
    const convertedBacking = h.makeNode('CONVERTED_NOTE_2', '', 3);
    convertedBacking.groupNoteId = 'CONVERTED_GROUP_2';
    convertedBacking.realGroupNoteIdForTopicId = topicId => (topicId === 'STUDY' ? 'CONVERTED_GROUP_2' : '');
    const convertedGroupCard = h.makeNode('CONVERTED_GROUP_2', '【命题：旧前缀】待迁移的转换卡片', 3);
    h.nodes.get('ROOT_CLS').addChild(convertedGroupCard);

    // (c) Sub-note merged directly into targetParentId
    const selfMergedSub = h.makeNode('SUB_INTO_TARGET', '', 3);
    selfMergedSub.groupNoteId = '5EBC06E5';
    selfMergedSub.realGroupNoteIdForTopicId = () => '5EBC06E5';

    h.calls.length = 0;
    h.plan.scopedCleanups.push(
      { op: 'move', noteId: '4618CF16', expectedParentId: 'B455FBED', expectedTitle: '', targetParentId: '5EBC06E5' },
      { op: 'move', noteId: '24123526', expectedParentId: '8EE31317', expectedTitle: '', targetParentId: '7B09CB5E' },
      { op: 'rename', noteId: 'DOC_EXCERPT_NOTE_1', newTitle: '【定义 >> 复单位 Banach 代数 𝒜 的元素 x∈𝒜】; 预解映射 R(λ, x)=(λ1-x)⁻¹' },
      { op: 'move_and_rename', noteId: 'CONVERTED_NOTE_2', targetParentId: '$slot:cls_props', newTitle: '【命题 >> 复单位 Banach 代数 𝒜 的基本性质】转换卡已按 Group ID 迁移并重命名' },
      { op: 'move', noteId: 'SUB_INTO_TARGET', targetParentId: '5EBC06E5' }
    );
    h.plan.newClassifications.push({
      slotId: '$slot:cls_under_doc_note',
      parentId: 'DOC_EXCERPT_NOTE_1',
      title: '“预解映射 R(λ, x) 的基本性质”相关命题',
      classificationSubtype: '命题'
    });
    h.plan.newLeafShells.push({
      slotId: '$slot:prop_under_doc_cls',
      role: '命题',
      parentId: '$slot:cls_under_doc_note',
      title: '【命题 >> 预解映射 R(λ, x) 的基本性质】第一预解恒等式',
      links: [
        { field: '所需知识', targetId: 'DOC_EXCERPT_NOTE_1' },
        { field: '相关链接', targetId: 'CONVERTED_NOTE_2' }
      ]
    });
    h.plan.pinPlan.items.push(
      { itemId: 'p_formal', type: 'card', cardRef: 'E131D6C8', groupId: 'grp-props' },
      { itemId: 'p_doc', type: 'card', cardRef: 'DOC_EXCERPT_NOTE_1', groupId: 'grp-defs' },
      { itemId: 'p_conv', type: 'card', cardRef: 'CONVERTED_NOTE_2', groupId: 'grp-props' }
    );

    const p = h.api.preview(h.owner, h.plan);
    assert.equal(p.stats.groupResolvedCount >= 5, true, 'All Note IDs must canonically resolve to Group IDs');
    assert.ok(h.logs.some(entry => entry.level === 'INFO' && String(entry.message || '').includes('preview.groupResolved')));

    const r = await h.api.apply(h.owner, h.plan, p);
    assert.equal(r.status, 'complete');

    // Verify (a): formal cards untouched, stale ghost parents detached!
    assert.equal(formalCard.parentNote.noteId, '5EBC06E5');
    assert.equal(formalCard.noteTitle, '【命题 >> 复单位 Banach 代数 𝒜 中元素 x∈𝒜 的谱 σ(x) 的基本性质】谱集非空：σ(x)≠∅');
    assert.equal(mergedGhost1.parentNote, null, '4618CF16 stale ghost parent must be detached');
    assert.equal(hardyFormal.parentNote.noteId, 'SUB_7B09', 'Diverged formal host card 727C22CB must not be yanked out of SUB_7B09');
    assert.equal(mergedGhost2.parentNote, null, '24123526 stale ghost parent must be detached');

    // Verify (b): 1-to-1 Note IDs resolved to Group IDs for rename, move, child attachment, native links, and MNPinner export!
    assert.equal(mindmapGroupCard.noteTitle, '【定义 >> 复单位 Banach 代数 𝒜 的元素 x∈𝒜】; 预解映射 R(λ, x)=(λ1-x)⁻¹');
    const docClsId = r.slotMap['$slot:cls_under_doc_note'];
    assert.equal(h.nodes.get(docClsId).parentNote.noteId, 'MINDMAP_GROUP_CARD_1', 'Child classification attached to canonical Group Card');
    assert.equal(convertedGroupCard.parentNote.noteId, r.slotMap['$slot:cls_props'], 'Converted group card moved via backing Note ID');
    assert.equal(convertedGroupCard.noteTitle, '【命题 >> 复单位 Banach 代数 𝒜 的基本性质】转换卡已按 Group ID 迁移并重命名');

    const newPropId = r.slotMap['$slot:prop_under_doc_cls'];
    assert.ok(h.calls.some(c => c[0] === 'upsertLink' && c[1] === newPropId && c[2] === 'MINDMAP_GROUP_CARD_1' && c[3] === '所需知识'));
    assert.ok(h.calls.some(c => c[0] === 'upsertLink' && c[1] === newPropId && c[2] === 'CONVERTED_GROUP_2' && c[3] === '相关链接'));

    const pinPayload = JSON.parse(h.getClipboard());
    const docPin = pinPayload.pins.find(pin => pin.itemId === 'p_doc');
    const convPin = pinPayload.pins.find(pin => pin.itemId === 'p_conv');
    assert.equal(docPin.noteId, 'MINDMAP_GROUP_CARD_1', 'MNPinner export must use canonical Group ID, never document Note ID');
    assert.equal(docPin.title, '【定义】预解映射 R(λ, x)=(λ1-x)⁻¹');
    assert.equal(convPin.noteId, 'CONVERTED_GROUP_2', 'MNPinner export must use canonical Group ID, never backing Note ID');
    checks++;
  }

  // Production persistence, including the optional cleanup fields from the reported failure.
  for (const mode of ['rename', 'move', 'move_and_rename', 'none']) {
    const h = createHarness();
    h.plan.scopedCleanups = mode === 'none' ? [] : [{
      op: mode, noteId: 'LEGACY_CARD',
      ...(mode !== 'move' ? { newTitle: '【命题 >> Banach 代数】整理后命题' } : {}),
      ...(mode !== 'rename' ? { targetParentId: '$slot:cls_props' } : {})
    }];
    const prepared = h.api.preview(h.owner, h.plan);
    assert.equal(Core.same(prepared, copy(prepared)), true, 'Preview must survive JSON storage without dropping fields');
    for (const cleanup of prepared.effectiveCleanups) {
      assert.equal(Object.hasOwn(cleanup, 'newTitle'), cleanup.applyRename);
      assert.equal(Object.hasOwn(cleanup, 'targetParentRef'), cleanup.applyMove);
    }
    const result = await h.api.apply(h.owner, h.plan, prepared);
    assert.equal(result.status, 'complete');
    assert.equal(Core.same(h.files.get('/db/org/chapter-prep/prep-4-1.before.json'), { plan: h.plan, prepared }), true);
    if (mode !== 'none' && mode !== 'move') assert.equal(h.nodes.get('LEGACY_CARD').noteTitle, h.plan.scopedCleanups[0].newTitle);
    if (mode !== 'none' && mode !== 'rename') assert.equal(h.nodes.get('LEGACY_CARD').parentNote.noteId, result.slotMap['$slot:cls_props']);
    checks++;
  }

  // A failed backup or running-receipt write must stop before any native work.
  // Once storage recovers, the same unmodified plan can be re-imported successfully.
  for (const suffix of ['.before.json', '.json']) for (const fault of ['failStoragePath', 'corruptStoragePath']) {
    const options = { [fault]: '/db/org/chapter-prep/prep-4-1' + suffix };
    const h = createHarness(options), prepared = h.api.preview(h.owner, h.plan);
    const beforeNodes = Core.canonical([...h.nodes.values()].map(n => ({
      id: n.noteId, title: n.noteTitle, parentId: n.parentNote && n.parentNote.noteId,
      children: n.childNotes.map(c => c.noteId), comments: n.comments
    })));
    await assert.rejects(h.api.apply(h.owner, h.plan, prepared), error => {
      assert.match(error.message, fault === 'failStoragePath' ? /organization-file-write-failed/ : /organization-file-readback-failed/);
      assert.equal(error.detail.nativeAttempted, false);
      assert.equal(error.detail.requiresUndo, false);
      return true;
    });
    assert.equal(h.calls.length, 0, 'No undo group, card/index mutation, clipboard or broadcast on persistence failure');
    assert.equal(h.owner._searchMutationInFlight, false, 'Failure must release the mutation lock');
    assert.equal(Core.canonical([...h.nodes.values()].map(n => ({
      id: n.noteId, title: n.noteTitle, parentId: n.parentNote && n.parentNote.noteId,
      children: n.childNotes.map(c => c.noteId), comments: n.comments
    }))), beforeNodes);
    // A persistently broken receipt writer cannot store a valid failure receipt.
    // Preserve the corrupt record and require inspection rather than erase it to retry.
    options[fault] = '';
    if (fault === 'corruptStoragePath' && suffix === '.json') {
      assert.throws(() => h.api.preview(h.owner, h.plan), /chapter-prep-receipt-conflict/);
      assert.deepEqual(h.files.get('/db/org/chapter-prep/prep-4-1.json'), { corrupted: true });
    } else {
      const retry = await h.api.apply(h.owner, h.plan, h.api.preview(h.owner, h.plan));
      assert.equal(retry.status, 'complete');
    }
    checks++;
  }

  // Shared storage must reject invalid data BEFORE overwriting an existing file.
  for (const invalid of [{ rows: [{ optional: undefined }] }, { value: NaN }, { values: [undefined] }]) {
    const h = createHarness(), runtime = h.ctx.KnowledgeBasePlanRuntime;
    const destination = '/db/org/preserved.json', original = { preserved: true };
    h.files.set(destination, original);
    assert.throws(() => runtime.writeJSON(destination, invalid), /invalid-json/);
    assert.strictEqual(h.files.get(destination), original, 'Invalid JSON must never reach the file writer');
    assert.equal(h.calls.length, 0);
    checks++;
  }
  {
    const h = createHarness(), runtime = h.ctx.KnowledgeBasePlanRuntime;
    const value = { rows: [{ title: '原值' }] };
    h.ctx.MNUtil.writeJSON = (p, passed) => {
      passed.rows[0].title = '写入器篡改值'; h.files.set(p, copy(passed)); return true;
    };
    assert.throws(() => runtime.writeJSON('/db/org/changed.json', value), /organization-file-readback-failed/);
    assert.equal(value.rows[0].title, '原值', 'The caller value must remain intact');
    checks++;
  }

  // Stage notifications stay outside the single native undo group.
  {
    const h = createHarness(), events = [];
    h.ctx.MNNotification = {
      async progress(title, desc, value) { events.push(['start', desc, value]); return { success: true, id: 'progress-1' }; },
      async setProgress(id, value, opts) { events.push(['stage', opts.desc, value]); },
      async removeNotification(id) { events.push(['close', id]); }
    };
    const native = h.ctx.MNUtil.undoGrouping;
    h.ctx.MNUtil.undoGrouping = fn => {
      events.push(['native']);
      const count = events.length;
      native(fn);
      assert.equal(events.length, count, 'No async UI calls inside the undo group');
    };
    const result = await h.api.apply(h.owner, h.plan, h.api.preview(h.owner, h.plan));
    assert.equal(result.status, 'complete');
    assert.equal(h.calls.filter(c => c[0] === 'undoGroup').length, 1);
    assert.deepEqual(events.map(e => e[0]), ['start', 'stage', 'native', 'stage', 'stage', 'close']);
    assert(events[1][1].includes('创建和整理卡片'));
    assert.equal(result.pinnerDelivery.status, 'unconfirmed');
    const token = decodeURIComponent(h.broadcasts[0][1].message.match(/requestId=([^&]+)/)[1]);
    assert.equal(h.api.handlePinnerReply(h.owner, { userInfo: { action: 'importPinJSON', requestId: 'old', result: {} } }), false);
    const reply = { userInfo: { action: 'importPinJSON', requestId: token, resultJSON: JSON.stringify({ requestId: token, packageId: h.plan.pinPlan.packageId, status: 'completed', ok: true, imported: 3, targetNodeId: 'DEST' }) } };
    assert.equal(h.api.handlePinnerReply(h.owner, reply), true);
    assert.equal(h.files.get('/db/org/chapter-prep/prep-4-1.json').pinnerDelivery.status, 'complete');
    assert.equal(h.api.handlePinnerReply(h.owner, reply), false, 'Duplicate reply ignored');
    await h.api.apply(h.owner, h.plan, h.api.preview(h.owner, h.plan));
    assert.match(h.broadcasts.at(-1)[1].message, /&targetNodeId=DEST$/, 'Completed request retains its acknowledged Pinner folder on replay');
    assert.equal(h.plan.pinPlan.targetNodeId, undefined, 'Receipt target must not mutate the original plan or its digest');
    checks++;
  }
  {
    const h = createHarness();
    await h.api.apply(h.owner, h.plan, h.api.preview(h.owner, h.plan));
    const token = decodeURIComponent(h.broadcasts[0][1].message.match(/requestId=([^&]+)/)[1]);
    assert.equal(h.api.handlePinnerReply(h.owner, { userInfo: { action: 'importPinJSON', requestId: token, result: { ok: false, code: 'INACTIVE_WINDOW' } } }), false);
    const reply = { userInfo: { action: 'importPinJSON', requestId: token, resultJSON: JSON.stringify({ ok: false, code: 'INTERNAL_ERROR', error: 'backup-failed' }) } };
    assert.equal(h.api.handlePinnerReply(h.owner, reply), true, 'Error envelope can omit inner requestId');
    assert.equal(h.files.get('/db/org/chapter-prep/prep-4-1.json').pinnerDelivery.status, 'failed');
    checks++;
  }
  for (const mode of ['notificationFailure', 'clipboardFailure', 'sceneChange']) {
    const h = createHarness(), events = [];
    h.ctx.MNNotification = {
      async progress() { if (mode === 'notificationFailure') throw Error('not-ready'); return { success: true, id: mode }; },
      async setProgress(id, value) { if (mode === 'sceneChange' && value === 25) h.api.invalidate(h.owner); },
      async removeNotification() { events.push('closed'); }
    };
    if (mode === 'clipboardFailure') h.ctx.MNUtil.copy = () => { throw Error('copy-failed'); };
    const p = h.api.preview(h.owner, h.plan);
    if (mode === 'sceneChange') {
      await assert.rejects(h.api.apply(h.owner, h.plan, p), /chapter-prep-scene-changed/);
      assert.equal(h.calls.filter(c => c[0] === 'undoGroup').length, 0);
      assert.deepEqual(events, ['closed']);
    } else {
      const r = await h.api.apply(h.owner, h.plan, p); assert.equal(r.status, 'complete');
      if (mode === 'clipboardFailure') {
        assert.equal(r.pinnerDelivery.status, 'not-sent'); assert.equal(h.broadcasts.length, 0, 'Never import stale clipboard content');
        assert(h.files.has('/db/org/chapter-prep/prep-4-1.pinner.json'));
      }
    }
    assert.equal(h.owner._searchMutationInFlight, false);
    checks++;
  }

  // 8. Pinless post-proof graduation plan: move subtree from “所需知识” into main, sync 所属/包含, promote intermediate -> main index, and remove empty “所需知识” container
  {
    const h = createHarness();
    const removedIndices = [];
    h.owner.removeSearchCardIndex = async (id, opts) => {
      removedIndices.push([id, opts.indexSource]);
      return { success: true };
    };
    h.ctx.KnowledgeBasePlanRuntime.sourceMembership = () => new Map([
      ['ATOM_SUB_CLS', ['intermediate']],
      ['ATOM_LEAF_1', ['intermediate']]
    ]);
    let cleanedContainCalls = 0;
    h.ctx.KnowledgeBaseTemplate.cleanupClassificationContainLink = (cls, child) => {
      cleanedContainCalls++;
      h.calls.push(['cleanupContain', cls.noteId, child.noteId]);
    };

    const hostProp = h.makeNode('HOST_SW_PROP', '【命题 >> 有限维复 Hilbert 空间 H】有限维 Schur-Weyl 定理', 3);
    const reqContainer = h.makeNode('REQ_TEMP_CLS', '“所需知识”相关命题', 12);
    const atomSubCls = h.makeNode('ATOM_SUB_CLS', '“复 Hilbert 空间 H 的 m 重张量积 H⊗ᵐ 上的加性集体算子和 dΓₘ(B) 的基本性质”相关命题', 12);
    const atomLeaf = h.makeNode('ATOM_LEAF_1', '【命题 >> 复 Hilbert 空间 H 的 m 重张量积 H⊗ᵐ 上的加性集体算子和 dΓₘ(B) 的基本性质】exp(dΓₘ(B))=(exp(B))⊗ᵐ', 3);
    h.nodes.get('ROOT_CLS').addChild(hostProp);
    hostProp.addChild(reqContainer);
    hostProp.appendTextComment('marginnote4app://note/REQ_TEMP_CLS');
    const retainedComment = '证明说明仍需保留 marginnote4app://note/REQ_TEMP_CLS 及其结论';
    hostProp.appendTextComment(retainedComment);
    hostProp.appendTextComment('marginnote4app://note/REQ_TEMP_CLS_OTHER');
    hostProp.removeCommentByIndex = idx => { hostProp.comments.splice(idx, 1); };
    reqContainer.addChild(atomSubCls);
    atomSubCls.addChild(atomLeaf);
    h.calls.length = 0;

    const gradPlan = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'sw-graduate-001',
      meta: { title: '有限维 Schur–Weyl 所需知识归位主库' },
      indexSources: ['main'],
      newClassifications: [
        {
          slotId: '$slot:main_tensor_mother',
          parentId: 'ROOT_CLS',
          title: '“复 Hilbert 空间 H 的 m 重张量积 H⊗ᵐ”相关命题',
          classificationSubtype: '命题'
        }
      ],
      newLeafShells: [],
      scopedCleanups: [
        {
          op: 'move',
          noteId: 'ATOM_SUB_CLS',
          expectedParentId: 'REQ_TEMP_CLS',
          targetParentId: '$slot:main_tensor_mother'
        },
        {
          op: 'remove_empty_container',
          noteId: 'REQ_TEMP_CLS',
          expectedParentId: 'HOST_SW_PROP'
        }
      ]
    };

    const p = h.api.preview(h.owner, gradPlan);
    assert.equal(p.stats.hasPinPlan, false);
    assert.match(h.api.describe(p), /局部卡片整理与归位/);
    const receipt = await h.api.apply(h.owner, gradPlan, p);
    assert.equal(receipt.status, 'complete');
    assert.equal(h.broadcasts.length, 0, 'Pinless graduation plan must not broadcast to MNPinner');
    assert.equal(h.getClipboard(), '', 'Pinless graduation plan must not overwrite clipboard');
    assert.equal(atomSubCls.parentNote.noteId, receipt.slotMap['$slot:main_tensor_mother']);
    assert.equal(reqContainer.parentNote, null, 'Emptied “所需知识” container detached cleanly');
    assert.equal(hostProp.childNotes.length, 0);
    assert.ok(!hostProp.comments.some(c => c.text === 'marginnote4app://note/REQ_TEMP_CLS'), 'Standalone stale container link removed');
    assert.ok(hostProp.comments.some(c => c.text === retainedComment), 'Mixed user commentary containing the container URL must survive');
    assert.ok(hostProp.comments.some(c => c.text === 'marginnote4app://note/REQ_TEMP_CLS_OTHER'), 'A note ID with the same prefix must survive');
    assert.ok(!h.calls.some(c => c[0] === 'hud'), 'Successful pinless organization must remain silent');
    assert.ok(cleanedContainCalls >= 1, 'Old parent classification contain link cleaned up');
    assert.ok(h.calls.some(c => c[0] === 'linkParentNote' && c[1] === 'ATOM_SUB_CLS'), 'Moved subtree relinked to new main parent');
    assert.ok(h.calls.some(c => c[0] === 'index' && c[1] === 'ATOM_LEAF_1' && c[2] === 'main'), 'Descendant leaf inside moved subtree promoted to main index');
    assert.ok(removedIndices.some(r => r[0] === 'ATOM_LEAF_1' && r[1] === 'intermediate'), 'Graduated leaf retired from intermediate index');

    // Guard: refuse remove_empty_container if a child was NOT moved out
    const hNotEmpty = createHarness();
    const p2 = hNotEmpty.makeNode('P2', '【命题 >> X】主命题', 3);
    const req2 = hNotEmpty.makeNode('REQ2', '“所需知识”相关命题', 12);
    const remChild = hNotEmpty.makeNode('STILL_HERE', '【命题 >> X】未迁出子卡', 3);
    hNotEmpty.nodes.get('ROOT_CLS').addChild(p2);
    p2.addChild(req2);
    req2.addChild(remChild);
    assert.throws(() => hNotEmpty.api.preview(hNotEmpty.owner, {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'bad-remove-nonempty',
      indexSources: ['main'],
      newClassifications: [],
      newLeafShells: [],
      scopedCleanups: [{ op: 'remove_empty_container', noteId: 'REQ2' }]
    }), /chapter-prep-container-not-empty/);
    checks++;

    // 8b. Cross-role in-place conversion (思想方法 -> 命题), duplicateMerges (B -> A), and nested bottom-up 相关思想方法 container cleanup
    const hTm = createHarness();
    const removedTmIndices = [];
    hTm.owner.removeSearchCardIndex = async (id, opts) => {
      removedTmIndices.push([id, opts.indexSource]);
      return { success: true };
    };
    const tmOuterCls = hTm.makeNode('TM_OUTER_CLS', '“证明对象相等”相关思想方法', 12);
    const tmInnerCls = hTm.makeNode('TM_INNER_CLS', '“证明对象相等｜复数情形”相关思想方法', 12);
    const tmKeepCls = hTm.makeNode('TM_KEEP_CLS', '“含人工思考的分支”相关思想方法', 12);
    tmKeepCls.appendTextComment('人工保留思考，不应自动删除');
    const tmConvertLeaf = hTm.makeNode('TM_CONV_1', '【思想方法 >> 证明复数等于零】证明模长等于零', 6);
    tmConvertLeaf.appendTextComment('原思想方法中的推导正文');
    const tmDupSource = hTm.makeNode('TM_DUP_SRC', '【思想方法 >> 拓扑闭包判定】存在收敛网', 6);
    const propBaseTarget = hTm.makeNode('PROP_BASE_A', '【命题 >> 拓扑空间接触点的判定：充分条件】网的极限', 3);
    const callerProp = hTm.makeNode('CALLER_PROP_1', '【命题 >> 闭集性质】测试引用', 3);
    callerProp.appendTextComment('由 [网判据](marginnote4app://note/TM_DUP_SRC) 即得');
    const existingPropCls = hTm.makeNode('PROP_JUDGE_CLS', '“复数 z=0 的判定：充分条件”相关命题', 12);
    hTm.nodes.get('ROOT_CLS').addChild(tmOuterCls);
    hTm.nodes.get('ROOT_CLS').addChild(tmKeepCls);
    hTm.nodes.get('ROOT_CLS').addChild(existingPropCls);
    hTm.nodes.get('ROOT_CLS').addChild(propBaseTarget);
    hTm.nodes.get('ROOT_CLS').addChild(callerProp);
    tmOuterCls.addChild(tmInnerCls);
    tmInnerCls.addChild(tmConvertLeaf);
    tmInnerCls.addChild(tmDupSource);

    hTm.ctx.KnowledgeBaseTemplate.cleanupClassificationContainLink = () => {};
    hTm.ctx.KnowledgeBaseTemplate.renewKnowledgeNotesInTransaction = (targetNote, sourceNote, opts) => {
      assert.equal(opts.undoGrouping, false);
      assert.equal(opts.deferIndexSync, true);
      for (const cid of opts.extraIncomingIds || []) {
        const cn = hTm.nodes.get(cid);
        if (cn) {
          cn.comments.forEach(cm => {
            if (cm.text) cm.text = cm.text.replace('marginnote4app://note/' + sourceNote.noteId, 'marginnote4app://note/' + targetNote.noteId);
          });
        }
      }
      targetNote.comments.push({ type: 'TextNote', text: 'merged-from-' + sourceNote.noteId });
      sourceNote.groupNoteId = targetNote.noteId;
      sourceNote.removeFromParent();
      return {
        success: true,
        sourceNoteId: sourceNote.noteId,
        targetNoteId: targetNote.noteId,
        changedIncomingIds: opts.extraIncomingIds || []
      };
    };

    const tmPlan = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'tm-to-prop-batch-test',
      meta: { mode: 'graduate-cleanup', title: '思想方法转命题与归并测试' },
      indexSources: ['main'],
      newClassifications: [],
      newLeafShells: [],
      duplicateMerges: [
        {
          sourceId: 'TM_DUP_SRC',
          targetId: 'PROP_BASE_A',
          incomingCallerIds: ['CALLER_PROP_1'],
          reason: '跨类型重复知识点归并'
        }
      ],
      scopedCleanups: [
        {
          op: 'move_and_rename',
          noteId: 'TM_CONV_1',
          targetParentId: 'PROP_JUDGE_CLS',
          newTitle: '【命题 >> 复数 z=0 的判定：充分条件】模长等于零：|z|=0'
        },
        {
          op: 'rename',
          noteId: 'PROP_BASE_A',
          newTitle: '【命题 >> 拓扑空间接触点的判定：充分条件】网极限判据：存在收敛网'
        },
        // Intentionally place outer container BEFORE inner container in JSON to verify topological bottom-up removal!
        {
          op: 'remove_empty_container',
          noteId: 'TM_OUTER_CLS',
          optional: true
        },
        {
          op: 'remove_empty_container',
          noteId: 'TM_INNER_CLS',
          optional: true
        },
        {
          op: 'remove_empty_container',
          noteId: 'TM_KEEP_CLS',
          optional: true
        }
      ]
    };

    const tmPrev = hTm.api.preview(hTm.owner, tmPlan);
    assert.equal(tmPrev.stats.duplicateMergeCount, 1);
    assert.equal(tmPrev.stats.roleConversionCount, 1);
    assert.match(hTm.api.describe(tmPrev), /重复知识点归并/);
    const tmRec = await hTm.api.apply(hTm.owner, tmPlan, tmPrev);
    assert.equal(tmRec.status, 'complete');
    assert.equal(tmConvertLeaf.colorIndex, 3, 'Converted 思想方法 card switched to 命题 colorIndex');
    assert.ok(tmConvertLeaf.comments.some(c => c.type === 'HtmlNote' && c.text === '证明'), 'First field header swapped from 核心思路/原理 to 证明');
    assert.equal(tmConvertLeaf.parentNote.noteId, 'PROP_JUDGE_CLS');
    assert.equal(propBaseTarget.noteTitle, '【命题 >> 拓扑空间接触点的判定：充分条件】网极限判据：存在收敛网');
    assert.ok(callerProp.comments.some(c => c.text && c.text.includes('marginnote4app://note/PROP_BASE_A')), 'Caller proof link rewritten to base card A');
    assert.equal(tmInnerCls.parentNote, null, 'Inner emptied 相关思想方法 container removed first');
    assert.equal(tmOuterCls.parentNote, null, 'Outer emptied 相关思想方法 container removed bottom-up after inner');
    assert.equal(tmKeepCls.parentNote.noteId, 'ROOT_CLS', 'Optional container with user thought safely skipped and preserved');
    assert.ok(tmRec.skippedCleanupIds.includes('TM_KEEP_CLS'));
    assert.ok(removedTmIndices.some(r => r[0] === 'TM_DUP_SRC' && r[1] === 'main'), 'Merged source B retired from search index');
    const replayPrev = hTm.api.preview(hTm.owner, tmPlan);
    assert.equal(replayPrev.replayed, true, 'Completed duplicateMerge + cleanup receipt replays idempotently');

    // Also test optional duplicateMerge continuation repair when source B was already consumed in a prior interrupted run
    const callerPartial1 = hTm.makeNode('CALLER_PARTIAL_1', '【命题：子代数闭包】还是子代数', 3);
    callerPartial1.comments = [
      { type: 'HtmlNote', text: '证明' },
      { type: 'TextNote', markdown: true, text: '🚩 是线性子空间' },
      { type: 'TextNote', text: 'marginnote4app://note/STEP_ANCHOR_10' },
      { type: 'TextNote', markdown: true, text: '🚩 另一段' },
      { type: 'TextNote', text: 'marginnote4app://note/STEP_ANCHOR_1' },
      { type: 'TextNote', text: '这里只写名称 PROP_BASE_A，没有链接' },
      { type: 'TextNote', markdown: true, text: '🚩 乘法封闭' },
      { type: 'TextNote', text: 'marginnote3app://note/ALREADY_GONE_SRC' },
      { type: 'TextNote', text: 'marginnote3app://note/ALREADY_GONE_SRC' }
    ];
    existingPropCls.addChild(callerPartial1);
    const callerPartial2 = hTm.makeNode('CALLER_PARTIAL_2', '【命题：自伴子代数闭包】还是自伴的', 3);
    callerPartial2.comments = [
      { type: 'HtmlNote', text: '证明' },
      { type: 'TextNote', text: 'marginnote4app://note/OTHER_DEP_1' }
    ];
    existingPropCls.addChild(callerPartial2);
    hTm.ctx.KnowledgeBaseTemplate.replaceMarginNoteLinksByNoteId = (txt, srcId, tgtUrl) =>
      String(txt).replace(new RegExp('marginnote[34]app://note/' + srcId, 'gi'), tgtUrl);
    const contPlan = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'tm-continuation-repair-test-r2',
      indexSources: ['main'],
      scopedCleanups: [],
      newClassifications: [],
      newLeafShells: [],
      duplicateMerges: [
        {
          sourceId: 'ALREADY_GONE_SRC',
          targetId: 'PROP_BASE_A',
          optional: true,
          incomingCallerIds: ['CALLER_PARTIAL_2'],
          restoreCallerLinksAfter: [
            { callerId: 'CALLER_PARTIAL_1', afterNoteId: 'STEP_ANCHOR_1' }
          ],
          reason: '修复中断合并残留的旧协议入向引用与被原生移除的步骤链接'
        }
      ]
    };
    for (const [callerId, afterNoteId, error] of [
      ['CALLER_PARTIAL_1', 'STEP_ANCHOR', /restore-caller-anchor-not-found/],
      ['ABSENT_CALLER', 'STEP_ANCHOR_1', /not-found/]
    ]) {
      const bad = JSON.parse(JSON.stringify(contPlan));
      bad.duplicateMerges[0].restoreCallerLinksAfter = [{ callerId, afterNoteId }];
      assert.throws(() => hTm.api.preview(hTm.owner, bad), error);
    }
    const contPrev = hTm.api.preview(hTm.owner, contPlan);
    const contRec = await hTm.api.apply(hTm.owner, contPlan, contPrev);
    assert.equal(contRec.status, 'complete');
    assert.equal(
      callerPartial1.comments.filter(c => c.text === 'marginnote4app://note/PROP_BASE_A').length,
      3,
      'Both dangling MN3 links rewritten and step-1 link restored after STEP_ANCHOR_1'
    );
    const anchorPos = callerPartial1.comments.findIndex(c => c.text === 'marginnote4app://note/STEP_ANCHOR_1');
    assert.equal(callerPartial1.comments[anchorPos + 1].text, 'marginnote4app://note/PROP_BASE_A');
    const savedRows = JSON.stringify(callerPartial1.comments);
    assert.equal(hTm.api.preview(hTm.owner, contPlan).replayed, true);
    const retry = {...contPlan, requestId:'tm-continuation-repair-r3'};
    delete retry.duplicateMerges[0].incomingCallerIds;
    assert.equal((await hTm.api.apply(hTm.owner, retry, hTm.api.preview(hTm.owner, retry))).status, 'complete');
    assert.equal(JSON.stringify(callerPartial1.comments), savedRows);
    assert.ok(
      callerPartial2.comments.some(c => c.text && c.text.includes('PROP_BASE_A')),
      'Caller that lost its sole native link regains link to PROP_BASE_A'
    );
    checks++;
  }

  // 8b. Legacy history-card definition parent + deferred parent-link on legacy/untemplated moves
  {
    const hLeg = createHarness();
    const oldHistRoot = hLeg.makeNode('HIST_DEF_CLS', '“区域上的解析函数族”相关定义', 12);
    const legacyDef = hLeg.makeNode('LEGACY_DEF_A0', '【定义：复平面区域上的解析函数族】; 正规族', 2);
    legacyDef.comments = [
      { type: 'HtmlNote', text: '证明' },
      { type: 'HtmlNote', text: '所属' },
      { type: 'HtmlNote', text: '归纳总结' }
    ];
    oldHistRoot.addChild(legacyDef);
    const legacyProp = hLeg.makeNode('LEGACY_PROP_A1', '【命题：区域上解析函数族是强正规族的判定：充分条件】; Montel 定理', 3);
    legacyProp.comments = [
      { type: 'HtmlNote', text: '证明' },
      { type: 'HtmlNote', text: '所属' },
      { type: 'HtmlNote', text: 'remark' }
    ];
    oldHistRoot.addChild(legacyProp);
    const bareScratchProp = hLeg.makeNode('BARE_HIST_PROP', '𝓁¹ 收敛 ⇒ 依坐标收敛', 13);
    bareScratchProp.comments = [];
    oldHistRoot.addChild(bareScratchProp);

    const containSynced = [];
    const cleanedOldLinks = [];
    hLeg.ctx.KnowledgeBaseTemplate.isOldTemplateCard = n =>
      Array.isArray(n && n.comments) && n.comments.some(c => c.type === 'HtmlNote' && (c.text === '归纳总结' || c.text === 'remark'));
    hLeg.ctx.KnowledgeBaseTemplate.getNoteTypeByColor = ci => (ci === 13 ? '思路' : '');
    hLeg.ctx.KnowledgeBaseTemplate.cleanupOldParentLinks = (src, tgt) => cleanedOldLinks.push([src.noteId, tgt.noteId]);
    hLeg.ctx.KnowledgeBaseTemplate.syncClassificationContainInlineLinksForNote = (src, tgt) => containSynced.push([src.noteId, tgt.noteId]);
    hLeg.calls.length = 0;

    const legPlan = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'legacy-history-routing-guard-test',
      indexSources: ['main'],
      newClassifications: [
        {
          slotId: '$slot:main_def_cls',
          parentId: 'ROOT_CLS',
          classificationSubtype: '定义',
          title: '“复平面区域 Ω 上的解析函数族”相关定义'
        },
        {
          slotId: '$slot:main_prop_cls',
          parentId: 'LEGACY_DEF_A0',
          classificationSubtype: '命题',
          title: '“复平面区域 Ω 上的解析函数族 ℱ 是正规族的判定：充分条件”相关命题'
        }
      ],
      newLeafShells: [],
      scopedCleanups: [
        {
          op: 'move_and_rename',
          noteId: 'LEGACY_DEF_A0',
          targetParentId: '$slot:main_def_cls',
          newTitle: '【定义 >> 复平面区域 Ω 上的解析函数族】; 正规族; normal family'
        },
        {
          op: 'move_and_rename',
          noteId: 'LEGACY_PROP_A1',
          targetParentId: '$slot:main_prop_cls',
          newTitle: '【命题 >> 复平面区域 Ω 上的解析函数族 ℱ 是正规族的判定：充分条件】ℱ 在 Ω 上内闭一致有界; Montel 定理'
        },
        {
          op: 'move_and_rename',
          noteId: 'BARE_HIST_PROP',
          targetParentId: '$slot:main_prop_cls',
          newTitle: '【命题 >> 复平面区域 Ω 上的解析函数族 ℱ 是正规族的判定：充分条件】依坐标收敛判据'
        }
      ]
    };

    const legPrev = hLeg.api.preview(hLeg.owner, legPlan);
    const legRec = await hLeg.api.apply(hLeg.owner, legPlan, legPrev);
    assert.equal(legRec.status, 'complete');
    assert.ok(!hLeg.calls.some(c => c[0] === 'makeCard' && c[1] === 'LEGACY_DEF_A0'), 'Legacy A0 definition parent is not prematurely remade during slot creation');
    assert.ok(!hLeg.calls.some(c => c[0] === 'linkParentNote' && (c[1] === 'LEGACY_PROP_A1' || c[1] === 'BARE_HIST_PROP')), 'Legacy/untemplated leaf moves defer child parent-link until on-device remake');
    assert.equal(bareScratchProp.colorIndex, 3, 'Untemplated bare note with scratch colorIndex converts cleanly to 命题 colorIndex');
    assert.equal(containSynced.length, 3, 'Target classification 包含 inline links still sync for moved legacy/untemplated cards');
    assert.equal(cleanedOldLinks.length, 3, 'Stale old parent links cleaned on moved legacy/untemplated cards');
    checks++;
  }

  // 8c. Opt-in applyTemplate on untemplated direct-graduation cards + legacy colon/two-quoted remove_empty_container with mnkb-belonging links
  {
    const hOpt = createHarness();
    const untemplatedDraft = hOpt.makeNode('UNTEMPLATED_DRAFT', '偏序集最小元判据草稿', 6);
    untemplatedDraft.comments = [{ type: 'TextNote', text: '草稿推导步骤' }];
    const legacyTwoQuotedCls = hOpt.makeNode('LEGACY_TWO_QUOTED_CLS', '“两个 Hilbert 空间的外直和”：“两个 Hilbert 空间的子空间的外直和”相关命题', 12);
    legacyTwoQuotedCls.comments = [
      { type: 'HtmlNote', text: '所属' },
      { type: 'TextNote', markdown: true, text: '- [【定义 >> 两个 Hilbert 空间的和】; 直和](marginnote4app://note/ROOT_CLS) <!--mnkb-belonging:{"version":1,"noteId":"LEGACY_TWO_QUOTED_CLS","parentId":"ROOT_CLS","auto":true,"manual":false,"parents":["ROOT_CLS"]}-->' },
      { type: 'HtmlNote', text: '包含' },
      { type: 'TextNote', markdown: true, text: '- [草稿](marginnote4app://note/UNTEMPLATED_DRAFT) <!--mnkb-belonging:{"version":1,"noteId":"UNTEMPLATED_DRAFT","parentId":"LEGACY_TWO_QUOTED_CLS","auto":true,"manual":false,"parents":["LEGACY_TWO_QUOTED_CLS"]}-->' }
    ];
    const legacyDeprecatedCls = hOpt.makeNode('LEGACY_DEPRECATED_CLS', '“伸缩平移”相关性质定理', 12);
    const legacyBareXiangguanCls = hOpt.makeNode('LEGACY_BARE_XG_CLS', '“内化”：“内化：复数基础”相关', 12);
    const legacyDateCls = hOpt.makeNode('LEGACY_DATE_CLS', '“2025.10.18”相关命题', 12);
    const legacySingleColonCls = hOpt.makeNode('LEGACY_SINGLE_COLON_CLS', '“课后：待归类”相关命题', 12);
    const legacyCuduCls = hOpt.makeNode('LEGACY_CUDU_CLS', '“粗读”相关命题', 12);
    const historyArchiveRoot = hOpt.makeNode('HISTORY_ARCHIVE_ROOT', '历史卡片存档', 12);
    const historySubjCls = hOpt.makeNode('HISTORY_SUBJ_CLS', '“不等式”相关命题', 12);
    historyArchiveRoot.addChild(historySubjCls);
    hOpt.owner.getHistoryCardRootIds = () => ['HISTORY_ARCHIVE_ROOT'];
    const officialJudgeCls = hOpt.makeNode('OFFICIAL_V2_JUDGE_CLS', '“线性泛函 f: X→𝕂 有界的判定：充分条件”相关命题', 12);
    const officialBasicCls = hOpt.makeNode('OFFICIAL_V2_BASIC_CLS', '“赋范线性空间 X 的基本性质”相关命题', 12);
    hOpt.nodes.get('ROOT_CLS').addChild(legacyTwoQuotedCls);
    hOpt.nodes.get('ROOT_CLS').addChild(legacyDeprecatedCls);
    hOpt.nodes.get('ROOT_CLS').addChild(legacyBareXiangguanCls);
    hOpt.nodes.get('ROOT_CLS').addChild(legacyDateCls);
    hOpt.nodes.get('ROOT_CLS').addChild(legacySingleColonCls);
    hOpt.nodes.get('ROOT_CLS').addChild(legacyCuduCls);
    hOpt.nodes.get('ROOT_CLS').addChild(officialJudgeCls);
    hOpt.nodes.get('ROOT_CLS').addChild(officialBasicCls);
    legacyTwoQuotedCls.addChild(untemplatedDraft);

    let mergedTemplateRole = '';
    hOpt.ctx.KnowledgeBaseTemplate.hasHtmlCommentSafe = n =>
      Array.isArray(n && n.comments) && n.comments.some(c => c.type === 'HtmlNote');
    hOpt.ctx.KnowledgeBaseTemplate.mergeTemplate = (n, role) => {
      mergedTemplateRole = role;
      n.comments.unshift({ type: 'HtmlNote', text: role === '命题' ? '证明' : '原理' });
    };
    hOpt.ctx.KnowledgeBaseTemplate.changeNoteColor = (n, role) => {
      if (role === '命题') n.colorIndex = 3;
    };
    hOpt.ctx.KnowledgeBaseTemplate.autoGetNewContentToMoveIndexArr = () => [];
    hOpt.ctx.KnowledgeBaseTemplate.getDefaultFieldForType = role => (role === '命题' ? '证明' : '原理');
    hOpt.ctx.KnowledgeBaseTemplate.cleanupClassificationContainLink = () => {};
    hOpt.calls.length = 0;

    assert.throws(() => hOpt.api.preview(hOpt.owner, {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'reject-official-v2-judge-cls-remove',
      indexSources: ['main'],
      newClassifications: [],
      newLeafShells: [],
      scopedCleanups: [{ op: 'remove_empty_container', noteId: 'OFFICIAL_V2_JUDGE_CLS' }]
    }), /chapter-prep-remove-non-workflow-container/);

    assert.throws(() => hOpt.api.preview(hOpt.owner, {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'reject-official-v2-basic-cls-remove',
      indexSources: ['main'],
      newClassifications: [],
      newLeafShells: [],
      scopedCleanups: [{ op: 'remove_empty_container', noteId: 'OFFICIAL_V2_BASIC_CLS' }]
    }), /chapter-prep-remove-non-workflow-container/);

    assert.throws(() => hOpt.api.preview(hOpt.owner, {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'reject-history-archive-root-remove',
      indexSources: ['main'],
      newClassifications: [],
      newLeafShells: [],
      scopedCleanups: [{ op: 'remove_empty_container', noteId: 'HISTORY_ARCHIVE_ROOT' }]
    }), /chapter-prep-remove-non-workflow-container/);

    const optPlan = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'opt-apply-template-and-legacy-cls-remove',
      indexSources: ['main'],
      newClassifications: [
        {
          slotId: '$slot:min_elem_suff',
          parentId: 'ROOT_CLS',
          classificationSubtype: '命题',
          title: '“偏序集 (P, ≤) 的子集 S⊆P 中元素 m∈P 是最小元的判定：充分条件”相关命题'
        }
      ],
      newLeafShells: [],
      scopedCleanups: [
        {
          op: 'move_and_rename',
          noteId: 'UNTEMPLATED_DRAFT',
          targetParentId: '$slot:min_elem_suff',
          newTitle: '【命题 >> 偏序集 (P, ≤) 的子集 S⊆P 中元素 m∈P 是最小元的判定：充分条件】① m∈S, 且 ② ∀s∈S, m≤s',
          applyTemplate: true
        },
        {
          op: 'remove_empty_container',
          noteId: 'LEGACY_TWO_QUOTED_CLS',
          optional: true
        },
        {
          op: 'remove_empty_container',
          noteId: 'LEGACY_DEPRECATED_CLS',
          optional: true
        },
        {
          op: 'remove_empty_container',
          noteId: 'LEGACY_BARE_XG_CLS',
          optional: true
        },
        {
          op: 'remove_empty_container',
          noteId: 'LEGACY_DATE_CLS',
          optional: true
        },
        {
          op: 'remove_empty_container',
          noteId: 'LEGACY_SINGLE_COLON_CLS',
          optional: true
        },
        {
          op: 'remove_empty_container',
          noteId: 'LEGACY_CUDU_CLS',
          optional: true
        },
        {
          op: 'remove_empty_container',
          noteId: 'HISTORY_SUBJ_CLS',
          optional: true
        }
      ]
    };

    const optPrev = hOpt.api.preview(hOpt.owner, optPlan);
    const optRec = await hOpt.api.apply(hOpt.owner, optPlan, optPrev);
    assert.equal(optRec.status, 'complete');
    assert.equal(mergedTemplateRole, '命题', 'applyTemplate: true merges target role template on untemplated draft');
    assert.ok(untemplatedDraft.comments.some(c => c.type === 'HtmlNote' && c.text === '证明'), 'Untemplated draft gains 证明 HTML field');
    assert.ok(hOpt.calls.some(c => c[0] === 'linkParentNote' && c[1] === 'UNTEMPLATED_DRAFT'), 'Templated draft immediately links to new parent classification');
    assert.equal(legacyTwoQuotedCls.parentNote, null, 'Emptied legacy two-quoted classification with mnkb-belonging links removed');
    assert.equal(legacyDeprecatedCls.parentNote, null, 'Emptied legacy 相关性质定理 classification removed');
    assert.equal(legacyBareXiangguanCls.parentNote, null, 'Emptied legacy bare 相关 classification removed');
    assert.equal(legacyDateCls.parentNote, null, 'Emptied date-stamped lecture container removed');
    assert.equal(legacySingleColonCls.parentNote, null, 'Emptied single-quoted colon legacy container removed');
    assert.equal(legacyCuduCls.parentNote, null, 'Emptied 粗读 workflow container removed');
    assert.equal(historySubjCls.parentNote, null, 'Emptied classification inside history-card archive root removed');
    assert.equal(officialJudgeCls.parentNote.noteId, 'ROOT_CLS', 'Official v2 judgment classification remains untouched');
    assert.equal(officialBasicCls.parentNote.noteId, 'ROOT_CLS', 'Official v2 basic-properties classification remains untouched');
    checks++;

    // 8b. Large batch (>130 moved cards) still traverses per-card descendants for history-card / intermediate retirement
    const hBatch = createHarness();
    const retiredPairs = [];
    hBatch.owner.removeSearchCardIndex = async (id, opts) => {
      retiredPairs.push(`${opts && opts.indexSource}:${id}`);
      return { success: true };
    };
    const histBatchParent = hBatch.makeNode('HIST_BATCH_SRC', '“批量旧归类”相关命题', 12);
    const mainBatchTarget = hBatch.makeNode('MAIN_BATCH_TGT', '“赋范线性空间 X 的基本性质”相关命题', 12);
    hBatch.nodes.get('ROOT_CLS').addChild(mainBatchTarget);
    const batchCleanups = [];
    const historyCardsList = [];
    for (let i = 1; i <= 135; i++) {
      const id = `BATCH_MOVE_${String(i).padStart(3, '0')}`;
      const n = hBatch.makeNode(id, `【命题：旧】条目 ${i}`, 3);
      histBatchParent.addChild(n);
      historyCardsList.push({ id });
      if (i === 135) {
        const child = hBatch.makeNode('BATCH_MOVE_135_DESC', '【命题：旧】第 135 张卡的子命题', 3);
        n.addChild(child);
        historyCardsList.push({ id: 'BATCH_MOVE_135_DESC' });
      }
      batchCleanups.push({ op: 'move', noteId: id, targetParentId: 'MAIN_BATCH_TGT' });
    }
    const batchMembership = new Map(historyCardsList.map(x => [x.id, ['history-card']]));
    hBatch.ctx.KnowledgeBasePlanRuntime.sourceMembership = () => batchMembership;
    const batchPlan = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'batch-135-descendant-retire-check',
      indexSources: ['main'],
      newClassifications: [],
      newLeafShells: [],
      scopedCleanups: batchCleanups
    };
    const batchPrev = hBatch.api.preview(hBatch.owner, batchPlan);
    const batchRec = await hBatch.api.apply(hBatch.owner, batchPlan, batchPrev);
    assert.equal(batchRec.status, 'complete');
    assert.ok(retiredPairs.includes('history-card:BATCH_MOVE_135_DESC'), '135th moved card descendant is still retired from history-card index');
    checks++;

    // 8c. Multi-level folder tree + nested groups in pinPlan export importPlacement='new' and placement=new broadcast
    const hMulti = createHarness();
    const multiPlan = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'multi-folder-pin-plan-check',
      indexSources: ['main'],
      scopedCleanups: [],
      newClassifications: [
        {
          slotId: '$slot:cls_mf_defs',
          parentId: 'ROOT_CLS',
          classificationSubtype: '定义',
          title: '“复单位 Banach 代数 𝒜 的子代数”相关定义'
        }
      ],
      newLeafShells: [
        {
          slotId: '$slot:def_mf_comm',
          role: '定义',
          parentId: '$slot:cls_mf_defs',
          title: '【定义 >> 复单位 Banach 代数 𝒜 的子代数】; 交换子集 S′; commutant'
        }
      ],
      pinPlan: {
        packageId: 'pkg-multi-folder',
        folderNodeId: 'fld_ch_root',
        folderDisplayName: 'Ch.2 预备知识总览 (pp.7-51)',
        folders: [
          { id: 'fld_sec1', name: '§2.1 基础概念与定理 (pp.7-16)', order: 1 },
          { id: 'fld_sec1a', name: '§2.1A 内函数与薄序列 (pp.7-10)', parentFolderId: 'fld_sec1', order: 1 }
        ],
        groups: [
          { id: 'grp_root_nav', name: '全章导览 (pp.7-51)', folderId: 'fld_ch_root', order: 1 },
          { id: 'grp_s1a_top', name: '内函数与交换子集 (pp.7-8)', folderId: 'fld_sec1a', order: 1 },
          { id: 'grp_s1a_sub', name: 'p.7 基本定义', parentGroupId: 'grp_s1a_top', order: 1 }
        ],
        items: [
          { itemId: 'pin_root_note', type: 'text', groupId: 'grp_root_nav', pinTitle: '阅读路线图', text: '先读 §2.1A 再读后续小节。' },
          { itemId: 'pin_existing', type: 'card', groupId: 'grp_s1a_top', cardRef: 'PREBUILT_DEF', pinTitle: '【定义】[p.7] 单位元' },
          { itemId: 'pin_new_slot', type: 'card', groupId: 'grp_s1a_sub', cardRef: '$slot:def_mf_comm', pinTitle: '【定义】[p.7 · 新壳] 交换子集 S′' }
        ]
      }
    };
    assert.throws(
      () => hMulti.api.validate({ ...copy(multiPlan), pinPlan: { ...copy(multiPlan.pinPlan), placement: 'current' } }),
      /chapter-prep-multi-folder-requires-new-placement/
    );
    assert.throws(
      () => hMulti.api.validate({
        ...copy(multiPlan),
        pinPlan: {
          ...copy(multiPlan.pinPlan),
          groups: [
            ...copy(multiPlan.pinPlan.groups),
            { id: 'grp_bad_cross', name: '跨目录子组', parentGroupId: 'grp_s1a_top', folderId: 'fld_sec1' }
          ]
        }
      }),
      /chapter-prep-cross-folder-parent-group/
    );
    const multiPrev = hMulti.api.preview(hMulti.owner, multiPlan);
    const multiRec = await hMulti.api.apply(hMulti.owner, multiPlan, multiPrev);
    assert.equal(multiRec.status, 'complete');
    assert.equal(multiRec.pinExportPayload.importPlacement, 'new');
    assert.deepEqual(multiRec.pinExportPayload.rootNodeIds, ['fld_ch_root']);
    assert.deepEqual(multiRec.pinExportPayload.nodeTree.fld_ch_root.childIds, ['fld_sec1']);
    assert.deepEqual(multiRec.pinExportPayload.nodeTree.fld_sec1.childIds, ['fld_sec1a']);
    assert.equal(multiRec.pinExportPayload.nodeTree.fld_sec1.isLeaf, false);
    assert.equal(multiRec.pinExportPayload.nodeTree.fld_sec1a.isLeaf, true);
    assert.equal(multiRec.pinExportPayload.nodeTree.fld_sec1a.panelGroups.length, 2);
    assert.equal(multiRec.pinExportPayload.pins[0].sourceNodeId, 'fld_ch_root');
    assert.equal(multiRec.pinExportPayload.pins[1].sourceNodeId, 'fld_sec1a');
    assert.equal(multiRec.pinExportPayload.pins[2].sourceNodeId, 'fld_sec1a');
    assert.match(hMulti.broadcasts[0][1].message, /^mnpinner\?action=importPinJSON&source=clipboard&packageId=pkg-multi-folder&placement=new&requestId=chapter-pin-[^&]+&replyNotificationName=MNKBChapterPinnerReply$/);
    // Multi-folder package slices cleanly into book-reading-library sections and supports repeatable on-demand section push
    const multiLib = hMulti.api.loadBookReadingLibrary();
    assert.equal(multiLib.books.length, 1);
    assert.equal(multiLib.books[0].sections.length, 2, 'Overview + §2.1 subtree sliced into 2 independent pushable sections');
    hMulti.broadcasts.length = 0;
    const pushedSec = hMulti.api.pushArchivedSectionToPinner(hMulti.owner, multiLib.books[0].bookKey, 'fld_sec1');
    assert.equal(pushedSec.ok, true);
    assert.equal(pushedSec.pinCount, 2);
    assert.equal(hMulti.broadcasts.length, 1);
    assert.match(hMulti.broadcasts[0][1].message, /packageId=pkg-multi-folder__fld_sec1&placement=new/);
    const sectionState = () => hMulti.api.loadBookReadingLibrary().books[0].sections.find(sec => sec.sectionId === 'fld_sec1');
    const info = new URL('https://local/' + hMulti.broadcasts[0][1].message).searchParams;
    assert.equal(info.get('reportReceipt'), '1');
    const token = info.get('requestId'), packageId = info.get('packageId');
    const report = (status, extra = {}) => hMulti.api.handlePinnerReply(hMulti.owner, { userInfo: {
      action: 'importPinJSON', requestId: token, result: { ok: true, packageId, status, ...extra }
    } });
    assert.equal(sectionState().delivery.status, 'unconfirmed', 'Broadcast alone does not confirm receipt or import');
    assert.equal(report('received', { packageId: 'wrong' }), false);
    assert.equal(report('received'), true);
    assert.equal(sectionState().delivery.status, 'received');
    assert.equal(report('completed', { imported: 1, verifiedExisting: 1, targetLabel: '分组 / 阅读', targetGroupId: 'G' }), true);
    assert.equal(sectionState().delivery.targetLabel, '分组 / 阅读');
    assert.equal(sectionState().delivery.verifiedExisting, 1);
    assert.equal(sectionState().delivery.status, 'complete');
    assert.equal(report('received'), false, 'Late receipt must not downgrade a completed import');
    assert.equal(hMulti.api.pushArchivedSectionToPinner(hMulti.owner, multiLib.books[0].bookKey, 'fld_sec1').ok, true);
    assert.equal(report('completed'), false, 'Superseded request cannot update the current section');
    hMulti.ctx.MNUtil.postNotification = (_, info) => {
      const requestId = new URL('https://local/' + info.message).searchParams.get('requestId');
      hMulti.api.handlePinnerReply(hMulti.owner, { userInfo: { action: 'importPinJSON', requestId,
        result: { status: 'received', ok: true, packageId } } });
    };
    hMulti.api.pushArchivedSectionToPinner(hMulti.owner, multiLib.books[0].bookKey, 'fld_sec1');
    assert.equal(sectionState().delivery.status, 'received', 'Synchronous receipt survives send completion');
    const previousSent = sectionState().lastPushedAt;
    hMulti.ctx.MNUtil.copy = () => { throw Error('clipboard unavailable'); };
    assert.equal(hMulti.api.pushArchivedSectionToPinner(hMulti.owner, multiLib.books[0].bookKey, 'fld_sec1').ok, false);
    assert.equal(sectionState().delivery.status, 'not-sent');
    assert.equal(sectionState().lastPushedAt, previousSent);
    checks++;
  }

  // Ordinary MN Pinner owns folder selection and confirmation. Only a matched completion updates the archive.
  {
    const h = createHarness();
    await h.api.apply(h.owner, h.plan, h.api.preview(h.owner, h.plan), { deliveryMode: 'archive-only' });
    const book = h.api.loadBookReadingLibrary().books[0], section = book.sections[0];
    const view = fs.readFileSync(resolveRuntimePath('knowledgebaseWebController.js', root), 'utf8');
    const begin = view.indexOf('knowledgebaseWebController.prototype.updateBookReadingPanel =');
    const end = view.indexOf('knowledgebaseWebController.prototype.executeAction =', begin);
    h.ctx.knowledgebaseWebController = function () {};
    vm.runInContext(view.slice(begin, end), h.ctx);
    const panel = new h.ctx.knowledgebaseWebController();
    panel.currentHTMLType = 'book-reading-library';
    panel.view = { hidden: false };
    panel.bookReadingContext = { owner: h.owner, studySetId: h.ctx.MNUtil.currentNotebookId, folder: h.ctx.MNUtil.dbFolder, id: 'first', sequence: 0 };
    let model;
    panel.runJavaScript = script => { model = JSON.parse(script.slice(script.indexOf('window.renderBookLibrary(') + 25, -1)); };
    h.ctx.KnowledgeBaseUtils.addErrorLog = () => {};
    const args = { book: book.bookKey, section: section.sectionId };
    const select = () => panel.updateBookReadingPanel('bookreadingpreview', { ...args, session: panel.bookReadingContext.id,
      revision: String(h.api.loadBookReadingLibrary().updatedAt), request: 'picker' });
    const delivery = () => h.api.loadBookReadingLibrary().books[0].sections[0].delivery;
    await select();
    assert.match(model.error, /无法连接 MN Pinner/);
    const requests = [];
    let finishImport;
    h.ctx.mnpinnerPublicApi = {
      call(action, params, context) {
        assert.equal(action, 'importPinJSON');
        assert.equal(params.confirm, true);
        assert.equal(params.payload.packageId, section.pinExportPayload.packageId);
        assert.equal(params.targetNodeId, undefined, 'The existing MN Pinner picker owns the destination');
        assert.equal(context.isCurrent(), true);
        requests.push(params);
        return new Promise(resolve => { finishImport = resolve; });
      }
    };
    function complete(values = {}) {
      const { requestId, packageId } = requests.at(-1);
      return { ok: true, status: 'completed', requestId, packageId, targetNodeId: 'folder-picked-in-pinner',
        imported: section.pinCount, verifiedExisting: 0, ...values };
    }
    let selection = select();
    await panel.updateBookReadingPanel();
    assert.equal(model.busy, true);
    await select();
    assert.equal(requests.length, 1, 'A pending picker must not dispatch another import');
    finishImport({ ok: false, status: 'cancelled', requestId: requests[0].requestId });
    await selection;
    assert.equal(model.error, '');
    assert.equal(model.busy, false);
    assert.equal(delivery(), undefined);

    selection = select();
    finishImport(complete());
    await selection;
    const saved = delivery();
    assert.equal(saved.status, 'complete');
    assert.equal(saved.targetNodeId, 'folder-picked-in-pinner');
    assert.equal(model.books[0].sections[0].status, 'complete');
    await panel.updateBookReadingPanel('bookreadingpreview', { ...args, session: 'first', revision: 'obsolete' });
    assert.match(model.error, /顺读库已更新/);
    assert.equal(requests.length, 2);
    assert.equal(h.broadcasts.length, 0);

    for (const forged of [{ requestId: 'old-request' }, { packageId: 'another-package' }, { imported: 0 }]) {
      selection = select();
      finishImport(complete(forged));
      await selection;
      assert.match(model.error, /回执/);
      assert.deepEqual(delivery(), saved, 'Unmatched replies must preserve the last verified delivery');
    }
    selection = select();
    finishImport({ ok: false, status: 'cancelled', requestId: requests.at(-1).requestId });
    await selection;
    assert.equal(model.error, '');
    assert.deepEqual(delivery(), saved, 'Cancellation preserves a previous successful import');

    selection = select();
    const oldSession = panel.bookReadingContext;
    panel.bookReadingContext = { ...oldSession, id: 'reopened', sequence: 0 };
    await panel.updateBookReadingPanel();
    assert.equal(model.busy, true);
    const reopened = model;
    await panel.updateBookReadingPanel('bookreadingremove', { ...args, session: oldSession.id, revision: reopened.revision });
    assert.equal(model, reopened, 'An old page cannot mutate or repaint the replacement');
    finishImport({ ok: false, status: 'cancelled', requestId: requests.at(-1).requestId });
    await selection;
    assert.equal(model.session, 'reopened');
    assert.equal(model.busy, false, 'A reopened panel unlocks when the old picker settles');
    assert.equal(model.request, '', 'A background refresh cannot acknowledge an edit');
    assert.deepEqual(delivery(), saved);

    const renamedLibrary = h.api.bookReadingOperation(h.owner, { studySetId: panel.bookReadingContext.studySetId,
      databaseFolder: panel.bookReadingContext.folder }, 'rename', { ...args, title: '已改名的章节', revision: model.revision });
    assert.equal(renamedLibrary.books[0].sections[0].displayTitle, '已改名的章节');
    selection = select();
    assert.equal(requests.at(-1).fileName, '已改名的章节', 'The picker shows the same section title as the library');
    panel.bookReadingContext = { ...panel.bookReadingContext, id: 'again', sequence: 0 };
    finishImport({ ok: false, error: '目标文件夹不可用' });
    await selection;
    assert.match(model.error, /已改名的章节.*目标文件夹不可用/);
    assert.equal(model.busy, false);
    assert.equal(model.request, '');
    assert.deepEqual(delivery(), saved);
    selection = select();
    const originalStudy = h.ctx.MNUtil.currentNotebookId;
    h.ctx.MNUtil.currentNotebookId = 'different-study';
    panel.bookReadingContext = { ...panel.bookReadingContext, id: 'different-scope', studySetId: 'different-study', sequence: 0 };
    finishImport({ ok: false, error: '来自上一个学习集的错误' });
    await selection;
    assert.equal(model.error, '', 'An unrelated study set only gets its own snapshot');
    assert.equal(model.busy, false);
    h.ctx.MNUtil.currentNotebookId = originalStudy;
    panel.bookReadingContext = { ...panel.bookReadingContext, id: 'back', studySetId: originalStudy, sequence: 0 };

    selection = select();
    h.ctx.MNUtil.dbFolder = '/other-db';
    finishImport(complete());
    await selection;
    assert.match(model.error, /数据库或窗口已切换/);
    h.ctx.MNUtil.dbFolder = '/db';
    assert.deepEqual(delivery(), saved);

    const archivePath = h.ctx.KnowledgeBasePlanRuntime.paths().directory + '/book-reading-library.json';
    const archive = h.files.get(archivePath);
    const originalBook = archive.books[0];
    const sendCount = requests.length;
    const legacyArchive = copy(archive);
    const legacySection = legacyArchive.books[0].sections[0];
    delete legacySection.pinCount;
    h.files.set(archivePath, legacyArchive);
    await panel.updateBookReadingPanel();
    assert.equal(model.books[0].sections[0].pinCount, section.pinCount, 'Display the actual number of archived pins');
    selection = select();
    finishImport(complete({ imported: 0, verifiedExisting: section.pinCount }));
    await selection;
    assert.equal(model.error, '', 'A verified repeat import also works for sections without a cached count');
    for (const bad of [{ ...section.pinExportPayload, pins: [] }, { pins: section.pinExportPayload.pins }]) {
      legacySection.pinExportPayload = bad;
      h.files.set(archivePath, legacyArchive);
      await select();
      assert.equal(requests.length, sendCount + 1, 'Reject incomplete archives before opening an external picker');
      assert.match(model.error, /清单/);
      assert.equal(model.books[0].sections[0].pinCount, null);
    }
    h.files.set(archivePath, archive);
    for (const duplicate of [[originalBook, originalBook], [{ ...originalBook, sections: [...originalBook.sections, originalBook.sections[0]] }]]) {
      const damaged = { ...archive, books: duplicate };
      h.files.set(archivePath, damaged);
      await panel.updateBookReadingPanel('bookreadingremove', { ...args, session: panel.bookReadingContext.id, revision: String(archive.updatedAt) });
      assert.equal(model.archiveUnavailable, true);
      assert.match(model.error, /重复/);
      assert.equal(h.files.get(archivePath), damaged, 'Ambiguous IDs must never write to the first matching item');
    }
    h.files.set(archivePath, { ...archive, books: [originalBook, { ...originalBook, bookKey: 'another-book' }] });
    assert.equal(h.api.loadBookReadingLibrary().books.length, 2, 'Section IDs are scoped to each book');
    const invalidArchive = { schema: archive.schema, books: [{ bookKey: book.bookKey, sections: null }] };
    h.files.set(archivePath, invalidArchive);
    await panel.updateBookReadingPanel('bookreadingrefresh');
    assert.match(model.error, /顺读归档/);
    assert.equal(model.archiveUnavailable, true);
    const nextPlan = { ...h.plan, requestId: 'prep-next-with-unreadable-archive' };
    const nextPreview = h.api.preview(h.owner, nextPlan);
    const callsBefore = h.calls.length;
    await assert.rejects(h.api.apply(h.owner, nextPlan, nextPreview, { deliveryMode: 'archive-only' }), /顺读归档/);
    assert.equal(h.calls.length, callsBefore, 'Unusable archive must stop a new import before native changes');
    await assert.rejects(h.api.apply(h.owner, h.plan, null, { deliveryMode: 'archive-only' }), /顺读归档/);
    assert.equal(h.files.get(archivePath), invalidArchive, 'Neither import nor replay may overwrite an unusable archive');

    const readJSON = h.ctx.KnowledgeBasePlanRuntime.readJSON;
    h.ctx.KnowledgeBasePlanRuntime.readJSON = file => file === archivePath ? JSON.parse('{') : readJSON(file);
    await panel.updateBookReadingPanel('bookreadingrefresh');
    assert.match(model.error, /无法读取顺读归档/);
    assert.equal(model.archiveUnavailable, true);
    h.ctx.KnowledgeBasePlanRuntime.readJSON = readJSON;
    h.files.set(archivePath, archive);
    await panel.updateBookReadingPanel('bookreadingrefresh');
    assert.equal(model.error, '');
    assert.equal(model.archiveUnavailable, false);
    assert.equal(model.books[0].sections[0].status, 'complete');
    checks++;
  }

  // A legacy section is updated by its book and printed chapter number, even if
  // a new export changes the package and folder IDs. Library operations never dispatch to Pinner.
  {
    const h = createHarness();
    h.plan.meta = { bookId: 'fixture-book', bookTitle: '合成书目', section: '§4.1 Banach 代数' };
    const first = await h.api.apply(h.owner, h.plan, h.api.preview(h.owner, h.plan), { deliveryMode: 'archive-only' });
    const scope = first.context;
    const archivePath = '/db/org/book-reading-library.json';
    const library = () => h.api.loadBookReadingLibrary();
    const current = () => library().books[0].sections[0];
    const bookKey = library().books[0].bookKey, sectionId = current().sectionId;
    const receiptPaths = [...h.files.keys()].filter(file => file.startsWith('/db/org/chapter-prep/'));
    const originalReceipts = receiptPaths.map(file => copy(h.files.get(file)));
    const originalLocators = copy(h.files.get('/db/org/card-source-locators.json') || {});
    const oldArchive = h.files.get(archivePath);
    delete oldArchive.books[0].sourceBookId;
    delete oldArchive.books[0].sections[0].archiveKey;
    const delivery = { requestId: 'previous-pin-confirmation', packageId: current().pinExportPayload.packageId,
      status: 'complete', sentAt: 51, targetNodeId: 'user-folder', imported: current().pinCount };
    h.api.saveBookReadingDelivery(bookKey, sectionId, current().pinExportPayload, null, delivery);

    const manage = (action, extra = {}) => h.api.bookReadingOperation(h.owner, scope, action,
      {book: bookKey, revision: String(library().updatedAt), ...extra});
    const staleRevision = String(library().updatedAt);
    manage('rename', {title: '我的书目'});
    manage('rename', {section: sectionId, title: '自定章名'});
    assert.throws(() => manage('remove', {section: sectionId, revision: staleRevision}), /顺读库已更新/);
    assert.throws(() => manage('rename', {title: '  '}), /名称须为/);
    assert.equal(library().books[0].displayTitle, '我的书目');
    assert.equal(current().displayTitle, '自定章名');
    assert.match(current().title, /Banach/);

    const reimport = copy(h.plan);
    reimport.requestId = 'fresh-export-same-chapter';
    reimport.pinPlan.packageId = 'fresh-pin-package';
    const snapshotCalls = h.calls.length;
    const samePreview = h.api.previewBookReadingImport(h.owner, reimport);
    assert.match(h.api.describe(samePreview), /自定章名.*内容相同/);
    const beforeSkip = copy(current());
    await h.api.apply(h.owner, reimport, samePreview);
    assert.deepEqual(copy(current()), { ...beforeSkip, archiveKey: 'section:4.1' });
    assert.equal(library().books[0].sections.length, 1);

    manage('remove', {section: sectionId});
    const removedAt = current().removedAt;
    const changed = copy(reimport);
    changed.requestId = 'fresh-revision-same-chapter';
    changed.pinPlan.packageId = 'another-pin-package';
    changed.meta.section = '４．１ Banach 代数新稿';
    changed.pinPlan.items.push({itemId: 'another-reading-hint', type: 'text', text: '核对补充材料'});
    const changedPreview = h.api.previewBookReadingImport(h.owner, changed);
    assert.match(h.api.describe(changedPreview), /自定章名.*加入 1 条.*保持移出/);
    await h.api.apply(h.owner, changed, changedPreview);
    assert.equal(library().books[0].sections.length, 1);
    assert.equal(current().sectionId, sectionId);
    assert.equal(current().displayTitle, '自定章名');
    assert.equal(current().pinCount, beforeSkip.pinCount + 1);
    assert.deepEqual(copy(current().previousDelivery), delivery);
    assert.equal(current().removedAt, removedAt);
    assert.throws(() => h.api.pushArchivedSectionToPinner(h.owner, bookKey, sectionId), /请先恢复/);

    const replay = h.api.previewBookReadingImport(h.owner, reimport);
    assert.equal(replay.replayed, true);
    await h.api.apply(h.owner, reimport, replay);
    assert.equal(current().pinCount, beforeSkip.pinCount + 1);
    assert.equal(current().removedAt, removedAt);
    manage('remove');
    assert(library().books[0].removedAt);
    assert.throws(() => manage('restore', {section: sectionId}), /先恢复所属书目/);
    manage('restore');
    assert.equal(library().books[0].removedAt, undefined);
    assert.equal(current().removedAt, removedAt);
    manage('restore', {section: sectionId});
    assert.equal(current().removedAt, undefined);
    assert.equal(h.calls.length, snapshotCalls, 'Library changes do not touch the native cards or dispatch to Pinner');
    assert.deepEqual(receiptPaths.map(file => copy(h.files.get(file))), originalReceipts);
    assert.deepEqual(copy(h.files.get('/db/org/card-source-locators.json') || {}), originalLocators);

    const menuPlan = copy(changed);
    menuPlan.requestId = 'managed-archive-via-import-menu';
    menuPlan.pinPlan.packageId = 'managed-menu-package';
    h.files.set('/managed-archive.json', menuPlan);
    h.ctx.MNUtil.importFile = async () => '/managed-archive.json';
    const menuStart = h.calls.length;
    await h.entry.importPlan(h.owner);
    for (let i = 0; i < 3; i++) await new Promise(r => setImmediate(r));
    const menu = h.calls.slice(menuStart).find(call => call[0] === 'alert')[1];
    assert.equal(menu[0], '更新书目顺读库');
    assert.deepEqual(Array.from(menu[4]), ['更新顺读库', '更新并打开顺读库']);
    menu[5](null, 1);
    for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r));
    assert.equal(h.calls.slice(menuStart).filter(call => call[0] !== 'alert').length, 0);
    assert.equal(library().books[0].sections.length, 1);

    const offered = copy(changed);
    offered.requestId = 'confirm-stale-library';
    offered.pinPlan.packageId = 'confirm-stale-package';
    const stale = h.api.previewBookReadingImport(h.owner, offered);
    manage('rename', {title: '修改书名'});
    await assert.rejects(h.api.apply(h.owner, offered, stale), /预览后已变化/);

    const two = h.files.get(archivePath);
    two.books[0].sections.push({ ...copy(current()), sectionId: 'old-duplicate', displayTitle: '历史同节',
      pinExportPayload: { ...copy(current().pinExportPayload), packageId: 'duplicate-package' } });
    const ambiguous = h.api.previewBookReadingImport(h.owner, offered);
    assert.equal(ambiguous.conflicts[0].items.length, 2);
    const choice = { [ambiguous.conflicts[0].key]: sectionId };
    const chosen = h.api.previewBookReadingImport(h.owner, offered, choice);
    assert(chosen.archiveOnly);
    await h.api.apply(h.owner, offered, chosen);
    assert.equal(library().books[0].sections.length, 2, 'Existing duplicates are preserved until explicitly removed');
    checks++;
  }

  // A numbered export can be matched manually to a legacy, unnumbered entry.
  // Its earlier identity remains recognized when old imports are replayed.
  {
    const h = createHarness();
    h.plan.meta = { bookId: 'legacy-edition', bookTitle: '旧书目', section: '导论旧名' };
    const initial = await h.api.apply(h.owner, h.plan, h.api.preview(h.owner, h.plan), { deliveryMode: 'archive-only' });
    const get = () => h.api.loadBookReadingLibrary();
    const entryId = get().books[0].sections[0].sectionId;
    const next = copy(h.plan);
    next.requestId = 'numbered-chapter';
    next.pinPlan.packageId = 'numbered-archive';
    next.pinPlan.folderDisplayName = '§1.1 导论';
    next.meta.section = '§1.1 导论';
    const offered = h.api.previewBookReadingImport(h.owner, next);
    assert.deepEqual(Array.from(offered.conflicts[0].items, item => item.id), [entryId, '']);
    await h.api.apply(h.owner, next,
      h.api.previewBookReadingImport(h.owner, next, { [offered.conflicts[0].key]: entryId }));
    h.api.bookReadingOperation(h.owner, initial.context, 'remove',
      { book: 'legacy-edition', section: entryId, revision: String(get().updatedAt) });
    const old = h.api.previewBookReadingImport(h.owner, h.plan);
    assert.equal(old.replayed, true);
    await h.api.apply(h.owner, h.plan, old);
    assert.equal(get().books[0].sections.length, 1);
    assert.equal(get().books[0].sections[0].title, '§1.1 导论');
    assert(get().books[0].sections[0].removedAt);
    checks++;
  }

  // 8d. Cross-book concept-stem idempotent reuse (merging bilingual aliases) + external card-source-locators persistence
  {
    const hCross = createHarness();
    const bookAPlan = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'book-a-sample-s42',
      meta: {
        mode: 'chapter-prep',
        bookId: 'fixture_volume_b',
        bookTitle: '示例教材乙',
        docMd5: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        section: '§4.2',
        pinnerDelivery: 'archive-only'
      },
      indexSources: ['main'],
      scopedCleanups: [],
      newClassifications: [
        {
          slotId: '$slot:cls_frostman',
          parentId: 'ROOT_CLS',
          classificationSubtype: '命题',
          title: '“单位圆盘 𝔻 上内函数 I 的 Frostman 移动性质”相关命题'
        }
      ],
      newLeafShells: [
        {
          slotId: '$slot:def_spec_cn',
          role: '定义',
          parentId: 'OLD_SPEC_CLS',
          title: '【定义 >> 复单位 Banach 代数的元素的谱】; 谱集; σ(x)',
          sourceLocator: { itemRef: '定义 4.1.2', printedPage: 8, pdfPage: 11, pageFraction: 0, hasProof: false }
        },
        {
          slotId: '$slot:prop_frostman',
          role: '命题',
          parentId: '$slot:cls_frostman',
          title: '【命题 >> 单位圆盘 𝔻 上内函数 I 的 Frostman 移动性质】除零容量集外 I_a 均为 Blaschke 积; Frostman 定理',
          sourceLocator: { itemRef: '定理 6.3.1', printedPage: 18, pdfPage: 21, hasProof: false }
        }
      ],
      pinPlan: {
        packageId: 'pkg-book-a',
        folderDisplayName: '§4.2 交换 Banach 代数',
        groups: [{ id: 'g1', name: '核心条目', order: 0 }],
        items: [
          { itemId: 'i1', type: 'card', cardRef: '$slot:def_spec_cn', groupId: 'g1' },
          { itemId: 'i2', type: 'card', cardRef: '$slot:prop_frostman', groupId: 'g1' }
        ]
      }
    };
    const locator = bookAPlan.newLeafShells[0].sourceLocator;
    for (const invalid of [-0.01, 1.001, '0.5', true, null, NaN]) {
      locator.pageFraction = invalid;
      assert.throws(() => hCross.api.validate(bookAPlan), /invalid-locator-pageFraction|invalid-json-number/);
    }
    locator.pageFraction = 0;
    const prevA = hCross.api.preview(hCross.owner, bookAPlan);
    const recA = await hCross.api.apply(hCross.owner, bookAPlan, prevA);
    assert.equal(recA.pinnerDelivery.status, 'archived');
    assert.equal(hCross.broadcasts.length, 0);
    const createdDefId = recA.slotMap['$slot:def_spec_cn'];
    const createdPropId = recA.slotMap['$slot:prop_frostman'];
    assert.ok(createdDefId && createdPropId);

    // Book B imports WITHOUT re-exporting full index: creates same concepts with English aliases + adds sourceOccurrences on existing card
    const bookBPlan = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'book-b-sample-ch2',
      meta: {
        mode: 'chapter-prep',
        bookId: 'fixture_volume_c',
        bookTitle: '示例教材丙',
        docMd5: 'cccccccccccccccccccccccccccccccc',
        section: 'Ch.II §6',
        pinnerDelivery: 'archive-only'
      },
      indexSources: ['main'],
      scopedCleanups: [],
      newClassifications: [
        {
          slotId: '$slot:cls_frostman_b',
          parentId: 'ROOT_CLS',
          classificationSubtype: '命题',
          title: '“单位圆盘 𝔻 上内函数 I 的 Frostman 移动性质”相关命题'
        }
      ],
      newLeafShells: [
        {
          slotId: '$slot:def_spec_en',
          role: '定义',
          parentId: 'OLD_SPEC_CLS',
          title: '【定义 >> 复单位 Banach 代数的元素的谱】; 谱集; σ(x); spectrum; spectral set',
          sourceLocator: { itemRef: 'Ch.I §2', printedPage: 10, pdfPage: 13, hasProof: false }
        },
        {
          slotId: '$slot:prop_frostman_b',
          role: '命题',
          parentId: '$slot:cls_frostman_b',
          title: '【命题 >> 单位圆盘 𝔻 上内函数 I 的 Frostman 移动性质】除零容量集外 I_a 均为 Blaschke 积; Frostman 定理; Frostman Theorem'
        }
      ],
      sourceOccurrences: [
        {
          targetRef: '$slot:prop_frostman_b',
          itemRef: 'Theorem 6.4',
          printedPage: 27,
          pdfPage: 30,
          hasProof: true
        },
        {
          targetRef: 'PREBUILT_DEF',
          itemRef: 'Ch.I §1',
          printedPage: 4,
          pdfPage: 7,
          hasProof: false
        }
      ],
      pinPlan: {
        packageId: 'pkg-book-b',
        folderDisplayName: 'Ch.II §6 Frostman Theorem',
        groups: [{ id: 'gb1', name: 'Theorem 6.4', order: 0 }],
        items: [{ itemId: 'ib1', type: 'card', cardRef: '$slot:prop_frostman_b', groupId: 'gb1' }]
      }
    };
    const prevB = hCross.api.preview(hCross.owner, bookBPlan);
    const recB = await hCross.api.apply(hCross.owner, bookBPlan, prevB);
    assert.equal(recB.createdIds.length, 0, 'Book B must reuse all concepts created by Book A without duplicating cards');
    assert.equal(recB.slotMap['$slot:def_spec_en'], createdDefId);
    assert.equal(recB.slotMap['$slot:prop_frostman_b'], createdPropId);
    assert.ok(hCross.nodes.get(createdDefId).noteTitle.includes('spectrum'), 'Reused definition card automatically merges new English alias');
    assert.ok(hCross.nodes.get(createdPropId).noteTitle.includes('Frostman Theorem'), 'Reused proposition card automatically merges new theorem alias');

    const frostmanOccs = hCross.api.getCardSourceOccurrences(createdPropId);
    assert.equal(frostmanOccs.length, 2, 'Both Book A and Book B occurrences are recorded in external locator index');
    assert.equal(frostmanOccs[0].bookId, 'fixture_volume_b');
    assert.equal(frostmanOccs[1].bookId, 'fixture_volume_c');
    assert.equal(frostmanOccs[1].pdfPage, 30);
    assert.equal(frostmanOccs[1].hasProof, true);

    const prebuiltOccs = hCross.api.getCardSourceOccurrences('PREBUILT_DEF');
    assert.equal(prebuiltOccs.length, 1);
    assert.equal(prebuiltOccs[0].pdfPage, 7);
    const newDoc = 'a'.repeat(64);
    async function saveLocator(requestId, documentId, extra) {
      const plan = { schema: bookAPlan.schema, requestId, meta: { ...bookAPlan.meta, docMd5: documentId },
        indexSources: ['main'], scopedCleanups: [], newClassifications: [], newLeafShells: [],
        sourceOccurrences: [{ targetRef: createdDefId, itemRef: locator.itemRef, pdfPage: 11, printedPage: 8, ...extra }] };
      await hCross.api.apply(hCross.owner, plan, hCross.api.preview(hCross.owner, plan));
      return hCross.api.getCardSourceOccurrences(createdDefId).filter(o => o.bookId === bookAPlan.meta.bookId);
    }
    assert.equal(hCross.api.getCardSourceOccurrences(createdDefId)[0].pageFraction, 0);
    let stored = await saveLocator('new-book-id', newDoc, { pageFraction: 1 });
    assert.equal(stored.length, 1);
    assert.equal(stored[0].docMd5, newDoc);
    assert.equal(stored[0].pageFraction, 1);
    stored = await saveLocator('same-location', newDoc, {});
    assert.equal(stored[0].pageFraction, 1);
    stored = await saveLocator('older-location', bookAPlan.meta.docMd5, { pageFraction: 0.2 });
    assert.equal(stored[0].docMd5, newDoc);
    assert.equal(stored[0].pageFraction, 1);
    stored = await saveLocator('other-edition', 'b'.repeat(64), { pageFraction: 0.2 });
    assert.equal(stored.length, 2);
    const path = '/db/org/card-source-locators.json';
    const beforeReplay = copy(hCross.files.get(path));
    const replay = await hCross.api.apply(hCross.owner, bookAPlan, hCross.api.preview(hCross.owner, bookAPlan));
    assert.equal(replay.replayed, true);
    assert.deepEqual(hCross.files.get(path), beforeReplay, 'replaying an older plan must preserve revised document ids and registration dates');
    checks++;
  }

  // 8e. Incremental section upgrade via importPlan: nested 1-root folder_4_3 with 3 children must not fail duplicate-section check,
  // and pending scopedCleanups / new $slot: shells / proofTrees must run full native import before updating the matched section.
  {
    const hInc = createHarness();
    const initialR5 = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'sample-s43-r5-initial',
      meta: {
        mode: 'book-prep',
        bookId: 'fixture_volume_b',
        bookTitle: '示例教材乙',
        docMd5: 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
        section: '4.3 全纯函数演算',
        pinnerDelivery: 'archive-only',
      },
      indexSources: ['main'],
      scopedCleanups: [],
      newClassifications: [],
      newLeafShells: [],
      pinPlan: {
        packageId: 'pkg-s43-r5',
        folderDisplayName: '《示例教材乙》第四章',
        folders: [
          { id: 'folder_4_3', name: '4.3 全纯函数演算 (pp.139-148)', order: 1 },
          { id: 'folder_4_3_text', name: '正文 (pp.139-146)', parentFolderId: 'folder_4_3', order: 1 },
          { id: 'folder_4_3_ex', name: '习题 (pp.146-148)', parentFolderId: 'folder_4_3', order: 2 },
        ],
        groups: [
          { id: 'g_text', name: '正文', folderId: 'folder_4_3_text', order: 1 },
          { id: 'g_ex', name: '习题', folderId: 'folder_4_3_ex', order: 2 },
        ],
        items: [
          { itemId: 'r5_1', type: 'card', cardRef: 'PREBUILT_DEF', groupId: 'g_text' },
          { itemId: 'r5_2', type: 'card', cardRef: 'LEGACY_CARD', groupId: 'g_ex' },
        ],
      },
    };
    const r5Prev = hInc.api.preview(hInc.owner, initialR5);
    await hInc.api.apply(hInc.owner, initialR5, r5Prev, { deliveryMode: 'archive-only' });
    assert.equal(hInc.api.loadBookReadingLibrary().books[0].sections.length, 1);

    const upgradePlan = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'sample-s43-v2-upgrade',
      meta: {
        mode: 'chapter-prep',
        bookId: 'fixture_volume_b',
        bookTitle: '示例教材乙',
        docMd5: 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
        section: '§4.3 Riesz 函数演算正文与课后习题全集',
        pinnerDelivery: 'archive-only',
      },
      indexSources: ['main'],
      scopedCleanups: [
        {
          op: 'rename',
          noteId: 'LEGACY_CARD',
          newTitle: '【命题 >> 复单位 Banach 代数 𝒜】Riesz 函数演算良定义',
          reason: 'incremental cleanup rename test',
        },
      ],
      newClassifications: [],
      newLeafShells: [
        {
          slotId: '$slot:s43_new_slit_arc',
          role: '命题',
          parentId: 'ROOT_CLS',
          title: '【命题 >> 复单位 Banach 代数】存在裂平面简单无界弧',
          reason: 'incremental new leaf test',
        },
      ],
      proofTrees: [
        {
          targetRef: 'LEGACY_CARD',
          mode: 'full',
          replaceExistingPinkSteps: true,
          steps: [
            { title: '', paragraphs: ['> 目标 证明良定义。\n>\n> 思路 取公共围道。'] },
          ],
        },
      ],
      pinPlan: {
        packageId: 'pkg-s43-v2',
        folderDisplayName: '《示例教材乙》§4.3 模型卡重构版',
        folders: [
          { id: 'folder_4_3', name: '4.3 全纯函数演算 (pp.139-148 · 3 卡)', order: 1 },
          { id: 'folder_s43_text', name: 'Riesz 函数演算正文顺读（pp.139-146 · 2 卡）', parentFolderId: 'folder_4_3', order: 1 },
          { id: 'folder_s43_exercises', name: '课后习题顺读（pp.146-148 · 1 卡）', parentFolderId: 'folder_4_3', order: 2 },
          { id: 'folder_s43_manual_cleanup', name: '端上手工清理清单（pp.139-148 · 0 卡）', parentFolderId: 'folder_4_3', order: 3 },
        ],
        groups: [
          { id: 'gs_text', name: '正文', folderId: 'folder_s43_text', order: 1 },
          { id: 'gs_ex', name: '习题', folderId: 'folder_s43_exercises', order: 1 },
          { id: 'gs_clean', name: '清理', folderId: 'folder_s43_manual_cleanup', order: 1 },
        ],
        items: [
          { itemId: 'v2_1', type: 'card', cardRef: 'PREBUILT_DEF', groupId: 'gs_text' },
          { itemId: 'v2_2', type: 'card', cardRef: '$slot:s43_new_slit_arc', groupId: 'gs_text' },
          { itemId: 'v2_3', type: 'card', cardRef: 'LEGACY_CARD', groupId: 'gs_ex' },
        ],
      },
    };
    hInc.files.set('/upgrade-s43.json', upgradePlan);
    hInc.ctx.MNUtil.importFile = async () => '/upgrade-s43.json';
    const startCalls = hInc.calls.length;
    await hInc.entry.importPlan(hInc.owner);
    for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r));
    const upgAlert = hInc.calls.slice(startCalls).find(c => c[0] === 'alert')[1];
    assert.equal(upgAlert[0], '章节预备建壳与 Pin 回填', 'Incremental upgrade with pending native mutations must not short-circuit to archiveOnly');
    upgAlert[5](null, 1);
    for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r));
    assert.ok(hInc.nodes.get('LEGACY_CARD').noteTitle.includes('Riesz 函数演算良定义'), 'scopedCleanups must run');
    assert.equal(hInc.nodes.get('LEGACY_CARD').childNotes.length, 1, 'proofTree must attach on matched section upgrade');
    const libAfterUpgrade = hInc.api.loadBookReadingLibrary();
    assert.equal(libAfterUpgrade.books[0].sections.length, 1, 'BookReadingLibrary updates section:4.3 in place');
    assert.equal(libAfterUpgrade.books[0].sections[0].pinCount, 3);

    // Pure Pin-only change after native mutations settled must still use archiveOnly fast path.
    const pinOnlyReexport = copy(upgradePlan);
    pinOnlyReexport.requestId = 'sample-s43-v2-pin-only';
    pinOnlyReexport.pinPlan.packageId = 'pkg-s43-v2-pin-only';
    pinOnlyReexport.newLeafShells = [];
    pinOnlyReexport.pinPlan.items[1] = {
      itemId: 'v2_2',
      type: 'card',
      cardRef: hInc.nodes.get('ROOT_CLS').childNotes.find(n => n.noteTitle.includes('裂平面')).noteId,
      groupId: 'gs_text',
    };
    pinOnlyReexport.pinPlan.items.push({ itemId: 'v2_hint', type: 'text', text: '纯 Pin 微调', groupId: 'gs_ex' });
    const pinOnlyPreview = hInc.api.previewBookReadingImport(hInc.owner, pinOnlyReexport);
    assert.equal(pinOnlyPreview && pinOnlyPreview.archiveOnly, true, 'Settled native state + pin tweak should keep archiveOnly fast path');
    checks++;
  }

  // 9. Static invariant: no full-notebook snapshot or forbidden calls
  assert.ok(!/currentNotebook\b|NativeReferences|savedb\(|exportNotebook/.test(source.replace(/^\/\*[^]*?\*\//, '')));
  console.log('Chapter prep plans: ' + checks + ' scenarios passed (PDF-excerpt parent support, Native Undo reconciliation, file-picker lifecycle, MNLog diagnostics, Pin backfill & AddonBroadcast).');
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
