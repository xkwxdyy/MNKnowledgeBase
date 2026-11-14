'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), crypto = require('node:crypto');
const root = process.env.MNKB_TEST_ROOT || path.resolve(__dirname, '..');
const Core = require(path.join(root, 'KnowledgeBasePlanCore')), copy = v => JSON.parse(JSON.stringify(v));
const runtimeSource = fs.readFileSync(path.join(root, 'KnowledgeBasePlanRuntime.js'), 'utf8');
const source = fs.readFileSync(path.join(root, 'KnowledgeBaseChapterPrep.js'), 'utf8');
const entrySource = fs.readFileSync(path.join(root, 'KnowledgeBasePlanEntry.js'), 'utf8');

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
      comments: [],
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
        assert.equal(review, false); assert.equal(options.undoGrouping, false); assert.equal(options.requireSynchronous, true); assert.equal(options.deferFinalIndexSync, true);
        calls.push(['makeCard', n.noteId, options.noteType]);
        n.comments.push(...TYPES[options.noteType].fields.map(text => ({ type: 'HtmlNote', text, html: '<div class="configured-template">' + text + '</div>' })));
        this.linkParentNote(n, true, false, options.noteType);
        return n;
      },
      normalizeTitleSpaces: s => String(s || '').replace(/\s+/g, ' ').trim(),
      getNoteType: n => detectType(n),
      getSafeComments: n => Array.isArray(n && n.comments) ? n.comments : [],
      linkParentNote(n, _force, _acc, role) { calls.push(['linkParentNote', n.noteId, role]); },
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
        createNoteWithTitleTopicid(title, topicId) {
          const id = 'NEW_UUID_' + (nextSeq++);
          const created = makeNode(id, title, 12);
          created.notebookId = topicId;
          calls.push(['create', id, title]);
          return created;
        }
      })
    },
    MNUtil: {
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
    alertCall[1][5](null, 1); // Tap '执行'
    for (let i = 0; i < 15; i++) await new Promise(r => setImmediate(r));
    assert.equal(h.broadcasts.length, 1);
    assert.ok(h.logs.some(entry => entry.source === 'MN KnowledgeBase:planEntry' && entry.message.includes('importSelectedPlan.applyDone')));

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

  // 8. Static invariant: no full-notebook snapshot or forbidden calls
  assert.ok(!/currentNotebook\b|NativeReferences|savedb\(|exportNotebook/.test(source.replace(/^\/\*[^]*?\*\//, '')));
  console.log('Chapter prep plans: ' + checks + ' scenarios passed (PDF-excerpt parent support, Native Undo reconciliation, file-picker lifecycle, MNLog diagnostics, Pin backfill & AddonBroadcast).');
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
