'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), crypto = require('node:crypto');
const Core = require(resolveRuntimePath('KnowledgeBasePlanCore.js'));
const copy = v => JSON.parse(JSON.stringify(v));
const atomsSource = fs.readFileSync(resolveRuntimePath('KnowledgeBaseResearchAtoms.js'), 'utf8');
const entrySource = fs.readFileSync(resolveRuntimePath('KnowledgeBasePlanEntry.js'), 'utf8');

function createHarness(options = {}) {
  const window = {}, owner = { window }, files = new Map(), calls = [], nodes = new Map(), dialogs = [], huds = [];
  let nextSeq = 1;
  let clipboardText = options.clipboardText || '';
  let selectedIds = Array.isArray(options.selectedIds) ? [...options.selectedIds] : [];
  let activeProject = options.activeProject || null;
  let registeredProjects = Array.isArray(options.projects) ? [...options.projects] : (activeProject ? [activeProject] : []);
  const dialogChoices = Array.isArray(options.dialogChoices) ? [...options.dialogChoices] : [];

  const TYPES = {
    '归类': { colorIndex: 12, templateNoteId: 'TPL_CLS', fields: ['所属', '相关思考', '包含'] },
    '定义': { colorIndex: 2, templateNoteId: 'TPL_DEF', fields: ['相关链接', '概念背景', '相关思考', '应用'] },
    '命题': { colorIndex: 3, templateNoteId: 'TPL_PROP', fields: ['相关链接', '证明', '所需知识', '相关思考', '应用'] },
    '例子': { colorIndex: 4, templateNoteId: 'TPL_EX', fields: ['相关链接', '验证', '相关思考'] },
    '反例': { colorIndex: 0, templateNoteId: 'TPL_CEX', fields: ['相关链接', '构造与验证', '相关思考'] },
    '思想方法': { colorIndex: 6, templateNoteId: 'TPL_METH', fields: ['相关链接', '核心思路', '应用'] },
    '问题': { colorIndex: 1, templateNoteId: 'TPL_Q', fields: ['相关链接', '探索记录'] }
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
      appendHtmlComment() { throw Error('JSON import must use configured templates, never appendHtmlComment'); }
    };
    Object.defineProperty(n, 'title', { get() { return this.noteTitle; }, set(v) { this.noteTitle = v; } });
    Object.defineProperty(n, 'note', { get() { return this; } });
    n.addChild = child => {
      const target = nodes.get(child.noteId || child);
      if (target.parentNote) target.parentNote.childNotes = target.parentNote.childNotes.filter(v => v !== target);
      target.parentNote = n;
      n.childNotes.push(target);
      calls.push(['attach', n.noteId, target.noteId]);
    };
    nodes.set(id, n);
    return n;
  }

  const projectRoot = makeNode('PROJ_ROOT', '素数阶有限 Blaschke 积课题', 6);
  projectRoot.comments.push({ type: 'HtmlNote', text: '相关链接' });
  const targetProp = makeNode('LEMMA_4_6', '【命题 >> 素数 p, 乘法子群 H ≤ ℤₚˣ】保持乘法子群差集的仿射刚性', 3);
  const directCls = makeNode('REQ_CLS', '“所需知识”相关命题', 12);
  directCls.comments.push(...TYPES['归类'].fields.map(text => ({ type: 'HtmlNote', text })));
  targetProp.addChild(directCls);
  const unmadeCls = makeNode('UNMADE_CLS', '“所需知识”相关命题', 12);
  const unmadeProp = makeNode('UNMADE_PROP', '【命题 >> 素数 p】待证目标引理', 3);
  const exactPrefixCls = makeNode('EXACT_A_CLS', '“素数 p 的有限域 ℤₚ 上的形式多项式 P∈ℤₚ[X] 的基本性质”相关命题', 12);
  exactPrefixCls.comments.push(...TYPES['归类'].fields.map(text => ({ type: 'HtmlNote', text })));
  calls.length = 0;

  function normalizeSpaces(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }

  function detectType(note) {
    const t = String(note && (note.noteTitle || note.title) || '');
    if (/^(?:“[^”]+”：)?“[^”]+”\s*相关\s*(?:定义|命题|例子|反例|思想方法|问题)$/.test(t)) return '归类';
    const m = t.match(/^【(定义|命题|例子|反例|思想方法|问题)\s*(?:>>|：)\s*[^】]+】/);
    return m ? m[1] : '';
  }

  function parseTitle(note, lockedType) {
    const t = String(note && (note.noteTitle || note.title) || '');
    const nt = lockedType || detectType(note);
    if (nt === '归类') {
      const m = t.match(/^(?:“[^”]+”：)?“([^”]+)”\s*相关\s*(.*)$/);
      return m ? { content: m[1].trim(), type: m[2].trim() } : { content: t.trim() };
    }
    const m = t.match(/^【([^】]+?)\s*(?:>>|：)\s*([^】]+)】(.*)$/);
    if (m) return { type: m[1].trim(), prefixContent: m[2].trim(), content: m[3].trim() };
    return { content: t.trim() };
  }

  function findFirstClassificationParent(note) {
    let cur = note && note.parentNote;
    while (cur) {
      if (detectType(cur) === '归类') return cur;
      cur = cur.parentNote;
    }
    return null;
  }

  // Simulates real utils.js KnowledgeBaseTemplate.changeTitle + syncClassificationBelongingLinks
  function simulateRealMakeCard(n, noteType) {
    const type = noteType || detectType(n);
    for (const f of TYPES[type].fields) {
      if (!n.comments.some(c => c.text === f)) n.comments.push({ type: 'HtmlNote', text: f });
    }
    if (type === '归类') {
      if (n.parentNote) {
        const pType = detectType(n.parentNote);
        const reqField = pType === '归类' ? '包含' : '相关链接';
        if (!n.parentNote.comments.some(c => c.text === reqField)) {
          throw new Error(`归属卡片缺少“${reqField}”字段，请补齐模板后再制卡`);
        }
      }
      return n;
    }
    const clsParent = findFirstClassificationParent(n);
    if (clsParent) {
      const clsParts = parseTitle(clsParent, '归类');
      const newPrefix = clsParts.content;
      const parts = parseTitle(n, type);
      const comparePrefix = v => normalizeSpaces(v)
        .replace(/([A-Za-z]) +(?=[(\[{])/g, '$1')
        .replace(/([)\]}]) +(?=[A-Za-z])/g, '$1');
      let shouldUpdate = true;
      if (parts.prefixContent && comparePrefix(parts.prefixContent).includes(comparePrefix(newPrefix))) {
        shouldUpdate = false;
      }
      const chosenPrefix = shouldUpdate ? newPrefix : parts.prefixContent;
      const prefixHeader = '【' + type + ' >> ' + chosenPrefix + '】';
      if (type === '定义') {
        n.noteTitle = normalizeSpaces(prefixHeader + '; ' + parts.content);
      } else {
        n.noteTitle = normalizeSpaces(prefixHeader + parts.content);
      }
    }
    return n;
  }

  const indexRefreshes = [];
  owner.getSelectedNotes = () => selectedIds.map(id => nodes.get(id)).filter(Boolean);
  owner.refreshSearchCardIndex = async (noteId, opts) => {
    indexRefreshes.push({ noteId, opts: copy(opts) });
    return { success: true };
  };

  const ctx = vm.createContext({
    console, Map, Set, Promise, Object, Array, Number, String, Boolean, RegExp, Error, JSON, Date, Math, encodeURIComponent,
    KnowledgeBasePlanCore: Core,
    KnowledgeBasePlanDigest: { sha256: s => crypto.createHash('sha256').update(s).digest('hex') },
    KnowledgeBaseTemplate: {
      types: TYPES,
      normalizeTitleSpaces: normalizeSpaces,
      isClassificationNote: n => detectType(n) === '归类',
      isRequiredPropositionsClassification: n => /^(?:【归类】\s*)?所需(?:知识|命题)$/.test(String(n && (n.noteTitle || n.title) || ''))
        || /^“所需(?:知识|命题)”\s*相关\s*(?:定义|命题|例子|反例|思想方法|问题)$/.test(String(n && (n.noteTitle || n.title) || '')),
      parseNoteTitle: parseTitle,
      getNoteType: n => detectType(n),
      getSafeComments: n => Array.isArray(n && n.comments) ? n.comments : [],
      findFieldObjectByNormalizedName(n, name) {
        const idx = (n && n.comments || []).findIndex(c => c.text === name);
        return idx >= 0 ? { index: idx, name } : null;
      },
      getEmptyCardTemplateSpec(role) {
        return { templateId: TYPES[role].templateNoteId, fields: TYPES[role].fields.slice() };
      },
      getQuickReadingMakeCardPolicy: () => ({ mode: 'rough', noteType: '命题' }),
      makeCard(n, review, _everyTime, opts = {}) {
        if (opts.deferFinalIndexSync === true) {
          assert.equal(review, false);
          assert.equal(opts.undoGrouping, false);
          assert.equal(opts.requireSynchronous, true);
        }
        const policy = this.getQuickReadingMakeCardPolicy(n);
        assert.notEqual(policy.mode, 'rough', 'import makeCard must bypass quick-reading rough policy');
        calls.push(['makeCard', n.noteId, opts.noteType || detectType(n)]);
        return simulateRealMakeCard(n, opts.noteType || detectType(n));
      },
      createClassificationNoteAsChildNote(parent, title, type, linkParent) {
        const id = 'NEW_CLS_' + (nextSeq++);
        const cls = makeNode(id, '“' + title + '”相关' + type, 12);
        cls.comments.push(...TYPES['归类'].fields.map(text => ({ type: 'HtmlNote', text })));
        parent.addChild(cls);
        calls.push(['createCls', id, cls.noteTitle, !!linkParent]);
        return cls;
      },
      linkParentNote(n) { calls.push(['linkParent', n.noteId]); },
      upsertNoteNativeLinkInField(a, b, field) { calls.push(['upsertLink', a.noteId, b.noteId, field]); },
      setNewImportedCardWidth(n) { calls.push(['width', n.noteId, 1072]); }
    },
    KnowledgeBaseIndexer: {
      cleanHighlightMarkers: s => String(s || ''),
      decodeHtmlEntities: s => String(s || ''),
      addToIncrementalIndex(n) { calls.push(['incrementalMainClsIndex', n.noteId]); }
    },
    IntermediateKnowledgeIndexer: {
      buildIndexEntry(n) {
        if (/^“所需(?:知识|命题)”\s*相关/.test(n.noteTitle)) return null;
        return { id: n.noteId, title: n.noteTitle };
      }
    },
    KnowledgeBaseResearchCore: {
      getRuntime: () => ({
        state: () => ({
          notebookId: 'STUDY',
          projects: registeredProjects,
          activeProject: activeProject
        })
      })
    },
    KnowledgeBasePlanRuntime: {
      paths: () => ({ directory: '/db/org', snapshot: '/db/org/s.json', request: '/db/org/req.json', result: '/db/org/res.json' }),
      captureLocalCard(_o, id) {
        const n = nodes.get(id);
        if (!n) throw Error('missing');
        return { id, parentId: n.parentNote ? n.parentNote.noteId : null, children: n.childNotes.map(c => c.noteId), title: n.noteTitle, editable: true };
      },
      readJSON(p) { return files.has(p) ? JSON.parse(files.get(p)) : null; },
      writeJSON(p, v) { files.set(p, JSON.stringify(v)); return true; }
    },
    KnowledgeBaseScopedPlan: { invalidate() {} },
    KnowledgeBaseChapterPrep: { invalidate() {} },
    Database: {
      sharedInstance: () => ({
        createNoteWithTitleTopicid(title, topicId) {
          const id = 'NEW_CARD_' + (nextSeq++);
          const created = makeNode(id, title, 12);
          created.notebookId = topicId;
          calls.push(['create', id, title]);
          return created;
        }
      })
    },
    MNNote: { new: raw => (typeof raw === 'string' ? nodes.get(raw) : raw) || null },
    MNUtil: {
      currentWindow: window,
      currentNotebookId: 'STUDY',
      dbFolder: '/db',
      tempFolder: '/tmp/mnkb-export',
      get clipboardText() { return clipboardText; },
      copy(text) { clipboardText = String(text); calls.push(['copy', clipboardText.length]); },
      postNotification(name, info) { calls.push(['broadcast', name, info && info.message]); },
      getNoteById: id => nodes.get(id) || null,
      isfileExists: p => files.has(p),
      readText: p => files.get(p),
      writeJSON(p, v) { files.set(p, JSON.stringify(v)); return true; },
      saveFile(p, uti) { calls.push(['saveFile', p, uti]); },
      importFile: async () => options.pickedFilePath || null,
      delay: async () => {},
      log() {},
      undoGrouping(fn) { calls.push(['undoGroup']); fn(); }
    },
    Application: {
      sharedInstance: () => ({
        refreshAfterDBChanged(studyId) { calls.push(['refreshDB', studyId]); },
        showHUD(msg) { huds.push(String(msg)); }
      })
    },
    UIAlertView: {
      showWithTitleMessageStyleCancelButtonTitleOtherButtonTitlesTapBlock(title, message, _style, _cancel, buttons, cb) {
        dialogs.push({ title, message, buttons });
        const choice = dialogChoices.length > 0 ? dialogChoices.shift() : 1;
        if (choice !== null) cb(null, choice);
      }
    },
    module: { exports: {} }
  });

  require('./support/runtime-paths.js').loadImportProgress(ctx);
  vm.runInContext(atomsSource, ctx);
  const Atoms = ctx.KnowledgeBaseResearchAtoms;
  ctx.KnowledgeBaseResearchAtoms = Atoms;
  ctx.module = { exports: {} };
  vm.runInContext(entrySource, ctx);
  const Entry = ctx.module.exports;

  return {
    Atoms,
    Entry,
    Template: ctx.KnowledgeBaseTemplate,
    ctx,
    makeNode,
    owner,
    nodes,
    files,
    calls,
    dialogs,
    huds,
    indexRefreshes,
    setClipboard(v) { clipboardText = v; },
    setSelected(ids) { selectedIds = ids; },
    setActiveProject(p) { activeProject = p; },
    pushChoices(...c) { dialogChoices.push(...c); }
  };
}

const flush = async () => {
  for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r));
};

(async () => {
  // 1. Pure-Unicode DNA v2.1 validation & rejection of $ / curly quotes in prefix
  {
    const h = createHarness();
    assert.throws(() => h.Atoms.validate({
      schema: 'mnkb.research-atoms.v1',
      requestId: 'bad-latex',
      items: [{ role: '命题', prefix: '素数 $p$', body: '结论成立' }]
    }), /latex-dollar-forbidden/);

    assert.throws(() => h.Atoms.validate({
      schema: 'mnkb.research-atoms.v1',
      requestId: 'bad-quotes',
      items: [{ role: '命题', prefix: '含“引号”前缀', body: '结论成立' }]
    }), /curly-quote-in-prefix/);

    const validated = h.Atoms.validate({
      schema: 'mnkb.research-atoms.v1',
      requestId: 'ok-unicode',
      items: [
        { role: '定义', prefix: '素数 p, 子群 H ≤ ℤₚˣ', body: '子群平均差算子 L_H' },
        { role: '命题', prefix: '素数 p, m ≥ 1, 多项式 P ∈ ℤₚ[X]', body: 'evₓ(Pᵐ) = (evₓ(P))ᵐ' }
      ]
    });
    assert.equal(validated.items[0].renderedTitle, '【定义 >> 素数 p, 子群 H ≤ ℤₚˣ】; 子群平均差算子 L_H');
    assert.equal(validated.items[1].renderedTitle, '【命题 >> 素数 p, m ≥ 1, 多项式 P ∈ ℤₚ[X]】evₓ(Pᵐ) = (evₓ(P))ᵐ');
    assert.deepEqual(Array.from(validated.indexSources), ['intermediate']);
  }

  // PDF origin in a different notebook is editable; same-notebook references and their descendants are excluded.
  {
    const h = createHarness({ selectedIds: ['EXACT_A_CLS'] });
    const cls = h.nodes.get('EXACT_A_CLS');
    const prefix = '素数 p 的有限域 ℤₚ 上的形式多项式 P∈ℤₚ[X] 的基本性质';
    const item = { slotId: '$slot:a', role: '命题', prefix, body: '测试结论' };
    const pkg = { schema: 'mnkb.research-atoms.v1', requestId: 'pdf-identity', items: [item] };
    const title = h.Atoms.validate(pkg).items[0].renderedTitle;
    h.makeNode('PDF_TOPIC_NOTE', '').notebookId = 'PDF';
    const pdf = h.makeNode('PDF_EXCERPT', title, 3);
    pdf.originNoteId = 'PDF_TOPIC_NOTE';
    const proof = h.makeNode('PDF_PROOF', '证明步骤', 3);
    pdf.addChild(proof);
    const ref = h.makeNode('REF_CLONE', title, 3);
    ref.originNoteId = 'PDF_EXCERPT';
    ref.addChild(h.makeNode('REF_DESCENDANT', '副本子卡', 3));
    cls.addChild(ref);
    cls.addChild(pdf);
    pdf.comments.push({ type: 'HtmlNote', text: '证明' }, { type: 'TextNote', text: '应用' }, { type: 'TextNote', text: '推导' });
    const definition = h.makeNode('DEFINITION', '【定义 >> 素数 p】; 群', 1);
    definition.comments.push({ type: 'TextNote', text: '证明' }, { type: 'TextNote', text: '定义' }, { type: 'HtmlNote', text: '相关链接' });
    cls.addChild(definition);
    const cards = JSON.parse(JSON.stringify(h.Atoms.buildProjectCardsIndexData(h.owner, { anchorNoteId: cls.noteId }))).cards;
    assert.deepEqual(cards.find(c => c.id === pdf.noteId).proofComments.map(c => c.text), ['应用','推导']);
    assert.deepEqual(cards.find(c => c.id === definition.noteId).definitionComments.map(c => c.text), ['证明','定义']);
    assert.ok(cards.some(c => c.id === proof.noteId));
    assert.ok(!cards.some(c => c.id === ref.noteId || c.id === 'REF_DESCENDANT'));
    const preview = h.Atoms.preview(h.owner, pkg);
    assert.equal(preview.itemActions[0].existingCardId, pdf.noteId);
    const receipt = await h.Atoms.apply(h.owner,pkg,preview);
    const beforeFiles = Array.from(h.files);
    const changed = { ...pkg, items: [{ ...item, body: '不同的结论' }] };
    await assert.rejects(h.Atoms.apply(h.owner,changed,h.Atoms.preview(h.owner,changed)), /receipt-conflict/);
    assert.deepEqual(Array.from(h.files),beforeFiles);
    assert.equal(receipt.slotMap[item.slotId],pdf.noteId);
  }
  {
    const h = createHarness({ selectedIds: ['EXACT_A_CLS'] });
    const prefix = '素数 p 的有限域 ℤₚ 上的形式多项式 P∈ℤₚ[X] 的基本性质';
    const items = ['甲','乙'].map((body,i) => ({ slotId:'$slot:s'+i, role:'命题',prefix,body }));
    const pkg = { schema:'mnkb.research-atoms.v1',requestId:'partial-atoms',items };
    const makeCard = h.Template.makeCard;
    let calls = 0;
    h.Template.makeCard = function(...args) { if (++calls === 2) throw Error('synthetic template failure'); return makeCard.apply(this,args); };
    await assert.rejects(h.Atoms.apply(h.owner,pkg,h.Atoms.preview(h.owner,pkg)), /synthetic template failure/);
    const [,serialized] = Array.from(h.files).find(([path]) => path.includes('partial-atoms') && !path.endsWith('.before.json'));
    const failed = JSON.parse(serialized);
    assert.equal(failed.status,'failed');
    assert.equal(failed.createdIds.length,2);
    assert.deepEqual(failed.createdIds,items.map(item => failed.slotMap[item.slotId]));
    assert.ok(failed.createdIds.every(id => h.nodes.has(id)));
    await assert.rejects(h.Atoms.apply(h.owner,pkg,h.Atoms.preview(h.owner,pkg)), /prior-result-requires-inspection/);
  }

  // 2. Import under “所需知识”相关命题 creates per-prefix “{A}”相关命题 classifications so makeCard preserves prefixes & supports rename+remake
  {
    const h = createHarness({ selectedIds: ['REQ_CLS'] });
    const prefixA = '素数 p 的有限域 ℤₚ 上的形式多项式 P∈ℤₚ[X] 的基本性质';
    const prefixB = '素数 p 的有限域乘法群 ℤₚˣ 的子群 H≤ℤₚˣ (d:=|H|) 的基本性质';
    const pkg = {
      schema: 'mnkb.research-atoms.v1',
      requestId: 'req-prefix-cls',
      items: [
        { slotId: '$slot:p1', role: '命题', prefix: prefixA, body: '若 P≠0, 则满足 evₓ(P)=0 的互异点 x∈ℤₚ 至多有 deg P 个' },
        { slotId: '$slot:p2', role: '命题', prefix: prefixA, body: '若 P≠0, 则 ∀m∈ℕ₊ 有 deg(Pᵐ)=m deg P' },
        { slotId: '$slot:p3', role: '命题', prefix: prefixB, body: '在 ℤₚ 中有 Σ_{u∈H} uᵈ=d≠0' }
      ]
    };
    const prev = h.Atoms.preview(h.owner, pkg);
    assert.equal(prev.counts.prefixGroups, 2);
    assert.equal(prev.counts.createClassifications, 2);
    assert.equal(prev.counts.createCards, 3);

    const receipt = await h.Atoms.apply(h.owner, pkg, prev);
    assert.equal(receipt.status, 'complete');
    assert.equal(receipt.createdClassificationIds.length, 2);
    assert.equal(receipt.createdIds.length, 3);

    const reqCls = h.nodes.get('REQ_CLS');
    assert.equal(reqCls.childNotes.length, 2);
    assert.equal(reqCls.childNotes[0].noteTitle, '“' + prefixA + '”相关命题');
    assert.equal(reqCls.childNotes[1].noteTitle, '“' + prefixB + '”相关命题');
    assert.equal(reqCls.childNotes[0].childNotes.length, 2);
    assert.equal(reqCls.childNotes[1].childNotes.length, 1);

    // Crucial real-device check: leaf prefixes were NOT overwritten with “所需知识” during makeCard!
    assert.equal(reqCls.childNotes[0].childNotes[0].noteTitle, '【命题 >> ' + prefixA + '】若 P≠0, 则满足 evₓ(P)=0 的互异点 x∈ℤₚ 至多有 deg P 个');
    assert.equal(reqCls.childNotes[0].childNotes[1].noteTitle, '【命题 >> ' + prefixA + '】若 P≠0, 则 ∀m∈ℕ₊ 有 deg(Pᵐ)=m deg P');
    assert.equal(reqCls.childNotes[1].childNotes[0].noteTitle, '【命题 >> ' + prefixB + '】在 ℤₚ 中有 Σ_{u∈H} uᵈ=d≠0');

    // No pollution of main formal classification index when indexSources is ['intermediate']
    assert.equal(h.calls.filter(c => c[0] === 'incrementalMainClsIndex').length, 0);
    assert.equal(h.indexRefreshes.length, 5); // 2 created prefix classifications + 3 created leaf cards
    assert.ok(h.indexRefreshes.every(r => r.opts.indexSource === 'intermediate'));

    // Re-importing the exact same package reuses BOTH the 2 prefix classifications AND the 3 leaf cards idempotently
    const savedFiles = Array.from(h.files);
    const prev2 = h.Atoms.preview(h.owner, pkg);
    assert.equal(prev2.counts.createClassifications, 0);
    assert.equal(prev2.counts.reusePrefixClassifications, 2);
    assert.equal(prev2.counts.createCards, 0);
    assert.equal(prev2.counts.reuseCards, 3);
    const receipt2 = await h.Atoms.apply(h.owner, pkg, prev2);
    assert.equal(receipt2.createdClassificationIds.length, 0);
    assert.equal(receipt2.createdIds.length, 0);
    assert.equal(receipt2.reusedSlots.length, 3);
    assert.deepEqual(Array.from(h.files), savedFiles);

    // User workflow check: renaming classification A -> A_new and re-running makeCard updates child proposition prefixes!
    const updatedPrefix = '一般有限域 𝔽_q 上的形式多项式 P∈𝔽_q[X] 的基本性质';
    reqCls.childNotes[0].noteTitle = '“' + updatedPrefix + '”相关命题';
    const maker = Object.create(h.Template);
    maker.getQuickReadingMakeCardPolicy = () => ({ mode: 'normal', noteType: '命题' });
    maker.makeCard(reqCls.childNotes[0].childNotes[0], false, false, { noteType: '命题' });
    assert.equal(
      reqCls.childNotes[0].childNotes[0].noteTitle,
      '【命题 >> ' + updatedPrefix + '】若 P≠0, 则满足 evₓ(P)=0 的互异点 x∈ℤₚ 至多有 deg P 个'
    );
  }

  // 3. Direct import onto an already-matching “{A}”相关命题 classification attaches leaves directly with zero double-nesting
  {
    const h = createHarness({ selectedIds: ['EXACT_A_CLS'] });
    const exactPrefix = '素数 p 的有限域 ℤₚ 上的形式多项式 P∈ℤₚ[X] 的基本性质';
    const pkg = {
      schema: 'mnkb.research-atoms.v1',
      requestId: 'req-exact-cls',
      items: [
        { role: '命题', prefix: exactPrefix, body: '若 P≠0, 则 ∀m∈ℕ₊ 有 deg(Pᵐ)=m deg P' }
      ]
    };
    const prev = h.Atoms.preview(h.owner, pkg);
    assert.equal(prev.counts.createClassifications, 0);
    assert.equal(prev.counts.createCards, 1);
    const receipt = await h.Atoms.apply(h.owner, pkg, prev);
    assert.equal(receipt.createdClassificationIds.length, 0);
    assert.equal(h.nodes.get('EXACT_A_CLS').childNotes.length, 1);
    assert.equal(h.nodes.get('EXACT_A_CLS').childNotes[0].noteTitle, '【命题 >> ' + exactPrefix + '】若 P≠0, 则 ∀m∈ℕ₊ 有 deg(Pᵐ)=m deg P');
  }

  // 4. Import onto an unmade Proposition card -> “所需知识”相关命题 -> “{A}”相关命题 -> leaf, without touching unmade parent comments
  {
    const h = createHarness({ selectedIds: ['UNMADE_PROP'] });
    const pkg = {
      schema: 'mnkb.research-atoms.v1',
      requestId: 'req-unmade-prop',
      items: [
        { role: '命题', prefix: '素数 p 与整数 1≤k≤N≤p-1 对应的二项式系数 binom(N, k) 的基本性质', body: '在 ℤₚ 中 binom(N, k)≠0' }
      ]
    };
    const prev = h.Atoms.preview(h.owner, pkg);
    assert.equal(prev.counts.createRoleContainers, 1);
    assert.equal(prev.counts.createPrefixClassifications, 1);
    assert.equal(prev.counts.createClassifications, 2);
    const receipt = await h.Atoms.apply(h.owner, pkg, prev);
    assert.equal(receipt.createdClassificationIds.length, 2);
    assert.equal(receipt.createdIds.length, 1);

    const outerCls = h.nodes.get(receipt.createdClassificationIds[0]);
    const innerCls = h.nodes.get(receipt.createdClassificationIds[1]);
    const leaf = h.nodes.get(receipt.createdIds[0]);
    assert.equal(outerCls.noteTitle, '“所需知识”相关命题');
    assert.equal(innerCls.noteTitle, '“素数 p 与整数 1≤k≤N≤p-1 对应的二项式系数 binom(N, k) 的基本性质”相关命题');
    assert.equal(innerCls.parentNote, outerCls);
    assert.equal(leaf.parentNote, innerCls);
    assert.equal(leaf.noteTitle, '【命题 >> 素数 p 与整数 1≤k≤N≤p-1 对应的二项式系数 binom(N, k) 的基本性质】在 ℤₚ 中 binom(N, k)≠0');
    assert.equal(h.nodes.get('UNMADE_PROP').comments.length, 0, 'unmade proposition card must not receive a lone header comment');
  }

  // 5. Import onto an unmade Classification card repairs its 包含 header before attaching child prefix classifications
  {
    const h = createHarness({ selectedIds: ['UNMADE_CLS'] });
    const pkg = {
      schema: 'mnkb.research-atoms.v1',
      requestId: 'req-unmade-cls',
      items: [
        { role: '命题', prefix: '整数 d≥2, 整数 1≤n≤d-1 与上取整指数 m:=⌈d/n⌉∈ℕ₊ 的基本性质', body: 'd≤nm≤d+n-1≤2d-2' }
      ]
    };
    const prev = h.Atoms.preview(h.owner, pkg);
    const receipt = await h.Atoms.apply(h.owner, pkg, prev);
    assert.equal(receipt.status, 'complete');
    assert.ok(h.nodes.get('UNMADE_CLS').comments.some(c => c.text === '包含'));
  }

  // 6. Active Project Root import (no selected card) + Paused Project direct import + Automatic Upward Role Fallback + Project Index Export
  {
    const pkg = {
      schema: 'mnkb.research-atoms.v1',
      requestId: 'req-project-mixed',
      items: [
        { role: '定义', prefix: '素数 p, 子群 H ≤ ℤₚˣ', body: '子群平均差算子 L_H' },
        { role: '命题', prefix: '素数 p, 真子群 H < ℤₚˣ (d:=|H|)', body: '2d≤p-1' }
      ]
    };
    // 6A: No card selected + activeProject -> routes directly to PROJ_ROOT without extra target-choice popup
    const h = createHarness({
      selectedIds: [],
      activeProject: { id: 'proj-1', anchorNoteId: 'PROJ_ROOT', title: 'Blaschke 课题显示名' },
      clipboardText: '```json\n' + JSON.stringify(pkg, null, 2) + '\n```',
      dialogChoices: [1] // Single confirmation dialog ('执行')
    });

    await h.Entry.importClipboardPlan(h.owner);
    await flush();

    assert.equal(h.dialogs.length, 1);
    assert.equal(h.dialogs[0].title, '导入课题原子卡片');
    const projChildren = h.nodes.get('PROJ_ROOT').childNotes;
    assert.equal(projChildren.length, 2);
    assert.deepEqual(Array.from(projChildren, c => c.noteTitle), [
      '“素数阶有限 Blaschke 积课题”相关定义',
      '“素数阶有限 Blaschke 积课题”相关命题'
    ]);
    assert.equal(projChildren[0].childNotes[0].noteTitle, '“素数 p, 子群 H ≤ ℤₚˣ”相关定义');
    assert.equal(projChildren[0].childNotes[0].childNotes[0].noteTitle, '【定义 >> 素数 p, 子群 H ≤ ℤₚˣ】; 子群平均差算子 L_H');
    assert.equal(projChildren[1].childNotes[0].noteTitle, '“素数 p, 真子群 H < ℤₚˣ (d:=|H|)”相关命题');
    assert.equal(projChildren[1].childNotes[0].childNotes[0].noteTitle, '【命题 >> 素数 p, 真子群 H < ℤₚˣ (d:=|H|)】2d≤p-1');
    assert.match(h.huds.at(-1), /已导入原子卡片：新建 2 张（新建归类 4 张）/);

    // 6B: Selected typed classification card (“…相关命题” under PROJ_ROOT) wins over activeProject AND automatically routes mismatched roles (反例) upward to PROJ_ROOT's official “…”相关反例!
    const subPropCls = projChildren[1].childNotes[0];
    h.setSelected([subPropCls.noteId]);
    const mixedOnSubCls = {
      schema: 'mnkb.research-atoms.v1',
      requestId: 'req-mixed-upward-fallback',
      items: [
        { role: '命题', prefix: '素数 p, 真子群 H < ℤₚˣ (d:=|H|)', body: '在 ℤₚ 中有 Σ_{u∈H} uᵈ=d≠0' },
        { role: '反例', prefix: '合数模 m 的剩余类环 ℤₘ', body: '存在非零零因子使得次数可加性失效' }
      ]
    };
    h.setClipboard(JSON.stringify(mixedOnSubCls, null, 2));
    h.pushChoices(1);
    await h.Entry.importClipboardPlan(h.owner);
    await flush();

    assert.equal(subPropCls.childNotes.length, 2, 'matching 命题 attaches directly to selected “…相关命题”');
    assert.equal(projChildren.length, 3, 'mismatched 反例 walks up to PROJ_ROOT and creates official “…相关反例”');
    assert.equal(projChildren[2].noteTitle, '“素数阶有限 Blaschke 积课题”相关反例');
    assert.equal(projChildren[2].childNotes[0].childNotes[0].noteTitle, '【反例 >> 合数模 m 的剩余类环 ℤₘ】存在非零零因子使得次数可加性失效');

    // 6C: Paused project (activeProject === null) still imports cleanly via projectAnchor mode & exports full project cards index JSON via saveFile share sheet!
    h.setActiveProject(null);
    h.setSelected([]);
    const pausedPkg = {
      schema: 'mnkb.research-atoms.v1',
      requestId: 'req-paused-project-anchor',
      items: [
        { role: '定义', prefix: '素数 p, 子群 H ≤ ℤₚˣ', body: '平移算子 Tₕ' }
      ]
    };
    h.setClipboard(JSON.stringify(pausedPkg, null, 2));
    h.pushChoices(1, 1); // 1 = 从剪贴板导入, 1 = 执行
    await h.Entry.importResearchAtoms(h.owner, { targetNoteId: 'PROJ_ROOT', targetMode: 'projectAnchor' });
    await flush();
    assert.equal(projChildren[0].childNotes[0].childNotes.length, 2, 'reuses official “…相关定义” and prefix classification when project is paused');

    const expRes = await h.Entry.exportResearchProjectIndex(h.owner, { projectId: 'proj-1', anchorNoteId: 'PROJ_ROOT' });
    assert.equal(expRes.success, true);
    assert.equal(expRes.leafCards, 5); // 2 定义 + 2 命题 + 1 反例
    const saveCall = h.calls.find(c => c[0] === 'saveFile');
    assert.ok(saveCall && saveCall[2] === 'public.json', 'must invoke MNUtil.saveFile share sheet with public.json');
    const exportedJson = JSON.parse(h.files.get(expRes.filepath));
    assert.equal(exportedJson.metadata.exportSchema, 'mnkb.project-cards-index.v1');
    assert.equal(exportedJson.metadata.project.projectId, 'proj-1');
    assert.equal(exportedJson.metadata.project.officialClassifications['定义'].title, '“素数阶有限 Blaschke 积课题”相关定义');
    assert.equal(exportedJson.metadata.project.officialClassifications['命题'].title, '“素数阶有限 Blaschke 积课题”相关命题');
    assert.equal(exportedJson.metadata.project.officialClassifications['反例'].title, '“素数阶有限 Blaschke 积课题”相关反例');
    assert.equal(exportedJson.searchData.length, 11); // 3 official cls + 3 prefix cls + 5 leaves
  }

  // 7. Hierarchical mother-object parentPrefix -> two child classifications (nonzero properties + zero-criterion) & idempotent replay
  {
    const h = createHarness({ selectedIds: ['REQ_CLS'] });
    const motherPrefix = '模素数 p 的剩余类域 ℤₚ 上的形式多项式 P∈ℤₚ[X]';
    const childNonzero = '模素数 p 的剩余类域 ℤₚ 上的非零形式多项式 0≠P∈ℤₚ[X] 的基本性质';
    const childZeroCrit = '模素数 p 的剩余类域 ℤₚ 上的形式多项式 P∈ℤₚ[X] 是零多项式的判定：充分条件';
    const pkg = {
      schema: 'mnkb.research-atoms.v1',
      requestId: 'req-mother-hierarchy',
      items: [
        {
          slotId: '$slot:a1',
          role: '命题',
          parentPrefix: motherPrefix,
          prefix: childNonzero,
          body: '满足 evₓ(P)=0 的互异点 x∈ℤₚ 至多有 deg P 个, i.e. 非零多项式至多有 deg 个零点'
        },
        {
          slotId: '$slot:a2',
          role: '命题',
          parentPrefix: motherPrefix,
          prefix: childNonzero,
          body: '∀m∈ℕ₊ 有 deg(Pᵐ)=m deg P'
        },
        {
          slotId: '$slot:a3',
          role: '命题',
          parentPrefix: motherPrefix,
          prefix: childZeroCrit,
          body: '若 (P=0 或 deg P≤p-1) 且 ∀x∈ℤₚ 有 evₓ(P)=0, 则 P=0'
        }
      ]
    };

    const prev = h.Atoms.preview(h.owner, pkg);
    assert.equal(prev.counts.prefixGroups, 2);
    assert.equal(prev.counts.createClassifications, 3); // 1 mother + 2 child classifications
    assert.equal(prev.counts.createCards, 3);
    assert.match(h.Atoms.describe(prev), /↳/);

    const receipt = await h.Atoms.apply(h.owner, pkg, prev);
    assert.equal(receipt.status, 'complete');
    assert.equal(receipt.createdClassificationIds.length, 3);
    assert.equal(receipt.createdIds.length, 3);

    const reqCls = h.nodes.get('REQ_CLS');
    assert.equal(reqCls.childNotes.length, 1);
    const motherCard = reqCls.childNotes[0];
    assert.equal(motherCard.noteTitle, '“' + motherPrefix + '”相关命题');
    assert.equal(motherCard.childNotes.length, 2);
    assert.equal(motherCard.childNotes[0].noteTitle, '“' + childNonzero + '”相关命题');
    assert.equal(motherCard.childNotes[1].noteTitle, '“' + childZeroCrit + '”相关命题');
    assert.equal(motherCard.childNotes[0].childNotes.length, 2);
    assert.equal(motherCard.childNotes[1].childNotes.length, 1);
    assert.equal(
      motherCard.childNotes[0].childNotes[0].noteTitle,
      '【命题 >> ' + childNonzero + '】满足 evₓ(P)=0 的互异点 x∈ℤₚ 至多有 deg P 个, i.e. 非零多项式至多有 deg 个零点'
    );
    assert.equal(
      motherCard.childNotes[1].childNotes[0].noteTitle,
      '【命题 >> ' + childZeroCrit + '】若 (P=0 或 deg P≤p-1) 且 ∀x∈ℤₚ 有 evₓ(P)=0, 则 P=0'
    );

    // Re-importing under REQ_CLS reuses all 3 classifications and all 3 leaf cards
    const prevReplay = h.Atoms.preview(h.owner, pkg);
    assert.equal(prevReplay.counts.createClassifications, 0);
    assert.equal(prevReplay.counts.reusePrefixClassifications, 3);
    assert.equal(prevReplay.counts.createCards, 0);
    assert.equal(prevReplay.counts.reuseCards, 3);

    // Selecting the mother classification card directly skips recreating motherCard and reuses child classifications directly
    h.setSelected([motherCard.noteId]);
    const prevDirectMother = h.Atoms.preview(h.owner, pkg);
    assert.equal(prevDirectMother.counts.createClassifications, 0);
    assert.equal(prevDirectMother.counts.reusePrefixClassifications, 2);
    assert.equal(prevDirectMother.counts.reuseCards, 3);

    // Rejects inconsistent or cyclic parentPrefix chains
    assert.throws(() => h.Atoms.validate({
      schema: 'mnkb.research-atoms.v1',
      requestId: 'bad-cycle',
      items: [{ role: '命题', parentPrefix: childNonzero, prefix: childNonzero, body: 'x=x' }]
    }), /cyclic-prefix-chain/);

    assert.throws(() => h.Atoms.validate({
      schema: 'mnkb.research-atoms.v1',
      requestId: 'bad-inconsistent-parent',
      items: [
        { role: '命题', parentPrefix: motherPrefix, prefix: childNonzero, body: '∀m∈ℕ₊ 有 deg(Pᵐ)=m deg P' },
        { role: '命题', prefix: childNonzero, body: 'deg P ≥ 0' }
      ]
    }), /inconsistent-parent-prefix/);
  }

  // 8. Multi-anchor main-KB import via per-item targetNoteId onto modern & legacy 定义 cards (zero extra wrapper, one undo group)
  {
    const h = createHarness({
      selectedIds: ['REQ_CLS'],
      activeProject: { id: 'proj-1', anchorNoteId: 'PROJ_ROOT', title: '当前活跃课题' }
    });
    // Add a modern 定义 card (with 相关链接) and a legacy colon 【定义：环】 card (without 相关链接)
    const defField = h.nodes.get('PROJ_ROOT').constructor;
    void defField;
    const fieldDef = {
      noteId: 'DEF_FIELD',
      notebookId: 'STUDY',
      noteTitle: '【定义 >> 有单位元的交换环】; 域; 域九条',
      colorIndex: 2,
      parentNote: null,
      childNotes: [],
      comments: [{ type: 'HtmlNote', text: '相关链接' }, { type: 'HtmlNote', text: '应用' }]
    };
    Object.defineProperty(fieldDef, 'title', { get() { return this.noteTitle; }, set(v) { this.noteTitle = v; } });
    Object.defineProperty(fieldDef, 'note', { get() { return this; } });
    fieldDef.addChild = c => { const t = h.nodes.get(c.noteId || c); t.parentNote = fieldDef; fieldDef.childNotes.push(t); };
    h.nodes.set('DEF_FIELD', fieldDef);

    const polyRingDef = {
      noteId: 'DEF_POLY_LEGACY',
      notebookId: 'STUDY',
      noteTitle: '【定义：环】; 超越元; 不定元; 未定元; indeterminate; 多项式; 一元多项式环',
      colorIndex: 2,
      parentNote: null,
      childNotes: [],
      comments: [] // legacy unmade 定义 card without 相关链接
    };
    Object.defineProperty(polyRingDef, 'title', { get() { return this.noteTitle; }, set(v) { this.noteTitle = v; } });
    Object.defineProperty(polyRingDef, 'note', { get() { return this; } });
    polyRingDef.addChild = c => { const t = h.nodes.get(c.noteId || c); t.parentNote = polyRingDef; polyRingDef.childNotes.push(t); };
    h.nodes.set('DEF_POLY_LEGACY', polyRingDef);

    const mainPkg = {
      schema: 'mnkb.research-atoms.v1',
      requestId: 'main-kb-multi-target',
      indexSources: ['main'],
      items: [
        {
          slotId: '$slot:field_div',
          targetNoteId: 'DEF_FIELD',
          role: '命题',
          prefix: '域 K 上的非零形式多项式 0≠g∈K[X] 的基本性质',
          body: 'lc(g)∈Kˣ'
        },
        {
          slotId: '$slot:poly_def',
          targetNoteId: 'DEF_POLY_LEGACY',
          role: '定义',
          prefix: '非零有单位元的交换环 R (1≠0) 上的非零形式多项式 0≠f∈R[X]',
          body: '首一多项式; lc(f)=1; monic polynomial'
        },
        {
          slotId: '$slot:poly_cex',
          targetNoteId: 'DEF_POLY_LEGACY',
          role: '反例',
          prefix: '非零有单位元的交换环 R (1≠0) 上的非零形式多项式 0≠g∈R[X] 的带余除法',
          body: '若没有“首项系数可逆 lc(g)∈Rˣ”条件, 则带余除法不一定成立'
        }
      ]
    };

    h.setClipboard(JSON.stringify(mainPkg, null, 2));
    h.pushChoices(1); // Only 1 confirmation alert ('执行') — skips '选中卡片 vs 当前课题' chooser because all items have targetNoteId!
    await h.Entry.importClipboardPlan(h.owner);
    await flush();

    // Directly mounted under DEF_FIELD and DEF_POLY_LEGACY with ZERO extra “域”相关命题 wrapper!
    assert.equal(fieldDef.childNotes.length, 1);
    assert.equal(fieldDef.childNotes[0].noteTitle, '“域 K 上的非零形式多项式 0≠g∈K[X] 的基本性质”相关命题');
    assert.equal(fieldDef.childNotes[0].childNotes[0].noteTitle, '【命题 >> 域 K 上的非零形式多项式 0≠g∈K[X] 的基本性质】lc(g)∈Kˣ');

    assert.equal(polyRingDef.childNotes.length, 2);
    assert.equal(polyRingDef.childNotes[0].noteTitle, '“非零有单位元的交换环 R (1≠0) 上的非零形式多项式 0≠f∈R[X]”相关定义');
    assert.equal(polyRingDef.childNotes[0].childNotes[0].noteTitle, '【定义 >> 非零有单位元的交换环 R (1≠0) 上的非零形式多项式 0≠f∈R[X]】; 首一多项式; lc(f)=1; monic polynomial');
    assert.equal(polyRingDef.childNotes[1].noteTitle, '“非零有单位元的交换环 R (1≠0) 上的非零形式多项式 0≠g∈R[X] 的带余除法”相关反例');
    assert.equal(polyRingDef.comments.length, 0, 'legacy unmade 定义 card must not receive lone 相关链接 comment');
  }

  // 10. Existing PDF-excerpted main proposition card + optional pinPlan combining main prerequisites and new $slot atoms
  {
    const h = createHarness();
    const pdfDocNote = h.makeNode('PDF_HIGHLIGHT_SW', '', 3);
    pdfDocNote.notebookId = 'PDF_BOOK_NOTEBOOK';
    const existingSwProp = h.makeNode('SW_MAIN_PROP', '【命题 >> 有限维复 Hilbert 空间 H】有限维 Schur-Weyl 定理', 3);
    existingSwProp.originNoteId = 'PDF_HIGHLIGHT_SW'; // PDF-excerpted card in main KB (must NOT be rejected as reference clone)
    const mainPrereq = h.makeNode('VN_DOUBLE_COMM', '【命题 >> 自伴子代数 𝒜】; von Neumann 二次换位子定理; Double Commutant Theorem', 3);

    const swPkg = {
      schema: 'mnkb.research-atoms.v1',
      requestId: 'sw-proof-workbench-001',
      targetNoteId: 'SW_MAIN_PROP',
      indexSources: ['intermediate'],
      items: [
        {
          slotId: '$slot:sw_atom_1',
          role: '命题',
          prefix: '复 Hilbert 空间 H 的 m 重张量积 H⊗ᵐ 上的加性集体算子和 dΓₘ(B) 的基本性质',
          body: 'exp(dΓₘ(B))=(exp(B))⊗ᵐ'
        }
      ],
      pinPlan: {
        packageId: 'pkg-sw-workbench',
        folderDisplayName: '【证明工作台】有限维 Schur–Weyl 定理',
        groups: [
          { id: 'g_main', name: '主库已有前置知识', order: 0 },
          { id: 'g_new', name: '本次新建所需知识', order: 1 }
        ],
        items: [
          { itemId: 'p_prereq', type: 'card', cardRef: 'VN_DOUBLE_COMM', groupId: 'g_main' },
          { itemId: 'p_atom1', type: 'card', cardRef: '$slot:sw_atom_1', groupId: 'g_new' }
        ]
      }
    };

    const preview = h.Atoms.preview(h.owner, swPkg);
    assert.equal(preview.counts.pinCount, 2);
    assert.match(h.Atoms.describe(preview), /MNPinner/);
    const send = h.ctx.MNUtil.postNotification;
    h.ctx.MNUtil.postNotification = undefined;
    const first = await h.Atoms.apply(h.owner, swPkg, preview);
    assert.equal(first.pinnerDelivery.status, 'not-sent');
    assert.match(h.huds.at(-1), /Pin 未发出/);

    vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseChapterPrep.js'), 'utf8'), h.ctx);
    let token;
    const reply = result => h.ctx.KnowledgeBaseChapterPrep.handlePinnerReply(h.owner, { userInfo: {
      action: 'importPinJSON', requestId: token, result: { ...result, requestId: token, packageId: swPkg.pinPlan.packageId }
    } });
    const creates = h.calls.filter(c => c[0] === 'create').length;
    h.ctx.MNUtil.postNotification = (name, info) => {
      send(name, info);
      token = new URLSearchParams(info.message.split('?')[1]).get('requestId');
      reply({ ok: true, status: 'received' }); // Pinner may respond in the native call.
    };
    const replay = () => h.Atoms.apply(h.owner, swPkg, h.Atoms.preview(h.owner, swPkg));
    const receipt = await replay();
    assert.equal(receipt.pinnerDelivery.status, 'received');
    assert.equal(receipt.pinnerDelivery.requestId, token);
    assert.equal((await replay()).pinnerDelivery.status, 'received');
    assert.equal(reply({ ok: true, status: 'completed', targetNodeId: 'target', imported: 1 }), false);
    assert.equal(reply({ ok: true, status: 'completed', targetNodeId: 'target', imported: 1, verifiedExisting: 1 }), true);
    assert.equal((await replay()).pinnerDelivery.status, 'complete');
    assert.equal(h.calls.filter(c => c[0] === 'create').length, creates);
    assert.equal(h.calls.filter(c => c[0] === 'broadcast').length, 1);
    assert.equal(receipt.status, 'complete');
    assert.equal(existingSwProp.childNotes.length, 1);
    assert.equal(existingSwProp.childNotes[0].noteTitle, '“所需知识”相关命题');
    const pinJson = JSON.parse(h.ctx.MNUtil.clipboardText);
    assert.equal(pinJson.mnpinnerPayloadType, 'pinExport');
    assert.equal(pinJson.pins.length, 2);
    assert.equal(pinJson.pins[0].noteId, mainPrereq.noteId);
    assert.equal(pinJson.pins[0].title, '【命题】von Neumann 二次换位子定理');
    assert.equal(pinJson.pins[1].noteId, receipt.slotMap['$slot:sw_atom_1']);
    assert.ok(h.calls.some(c => c[0] === 'broadcast' && c[1] === 'AddonBroadcast' && String(c[2]).includes('packageId=pkg-sw-workbench')));

    const uncertain = { ...swPkg, requestId: 'uncertain-pin-send' };
    let attempts = 0;
    h.ctx.MNUtil.postNotification = (name, info) => {
      attempts++;
      token = new URLSearchParams(info.message.split('?')[1]).get('requestId');
      throw Error('native transport threw after dispatch');
    };
    const runUncertain = () => h.Atoms.apply(h.owner, uncertain, h.Atoms.preview(h.owner, uncertain));
    assert.equal((await runUncertain()).pinnerDelivery.status, 'unconfirmed');
    assert.match(h.huds.at(-1), /尚无导入回执/);
    assert.equal((await runUncertain()).pinnerDelivery.status, 'unconfirmed');
    assert.equal(attempts, 1);
    assert.equal(reply({ ok: true, status: 'completed', targetNodeId: 'target', imported: 2 }), true);
    assert.equal((await runUncertain()).pinnerDelivery.status, 'complete');
  }

  // Import sessions use only static methods and never share notification ids.
  {
    const { ctx } = createHarness();
    const starts = [], stages = [], removed = [], delays = [];
    ctx.MNUtil.delay = seconds => {
      delays.push(seconds);
      return new Promise(resolve => setImmediate(resolve));
    };
    const api = ctx.MNNotification = {
      progress(title, desc, percent, options) {
        starts.push(options);
        return { success: true, id: 'card-' + starts.length };
      },
      setProgress(id, value, opts) { stages.push([id, value, opts.forceUpdate]); },
      removeNotification(id) { removed.push(id); }
    };
    const session = source => ctx.KnowledgeBaseUtils.createImportProgress('导入', source);
    async function run() {
      const task = session('test');
      await task.stage('start', 1);
      await task.stage('next', 50);
      await task.close();
    }
    ctx.KnowledgeBaseConfig = { getConfig: key => key !== 'notificationCenterEnabled' };
    await run();
    ctx.KnowledgeBaseConfig = undefined;
    ctx.subscriptionUtils = { addonConnected: 0 };
    await run();
    ctx.subscriptionUtils = undefined;
    ctx.notificationUtils = { config: {}, notifyController: { webviewResponse: true, isWebViewDidFinishLoad: 0 } };
    await run();
    ctx.notificationUtils = undefined;
    ctx.MNNotification = { progress: api.progress };
    await run();
    assert.deepEqual([starts, delays], [[], []]);

    ctx.MNNotification = api;
    const a = session('chapterPrep'), b = session('researchAtoms');
    await Promise.all([a.stage('start', 1), b.stage('start', 5)]);
    assert.deepEqual(starts.map(o => o.source), ['chapterPrep', 'researchAtoms']);
    starts[0].onManualClose();
    starts[0].onManualClose();
    await a.stage('next', 25);
    await b.stage('next', 55);
    await b.stage('end', 92);
    await Promise.all([b.close(), b.close(), a.close()]);
    assert.equal(starts.length, 2);
    assert.deepEqual(stages, [['card-2', 55, true], ['card-2', 92, true]]);
    assert.deepEqual(removed, ['card-2', 'card-1']);
    assert.equal(delays.filter(s => s === 0.02).length, 4);

    let resolveLate, attempts = 0;
    api.progress = () => { attempts++; return { success: false }; };
    await run();
    api.progress = () => { attempts++; return new Promise(resolve => { resolveLate = resolve; }); };
    delays.length = 0;
    await run();
    assert.deepEqual(delays, [2]);
    assert.equal(attempts, 2);
    resolveLate({ success: true, id: 'late' });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(removed, ['card-2', 'card-1', 'late']);
  }

  // 11. MNNotification progress reporter emits stage updates outside undoGrouping and closes on both success and failure
  {
    const h = createHarness();
    const events = [];
    let insideUndo = false;
    h.ctx.MNUtil.delay = async () => { await new Promise(r => setImmediate(r)); };
    const origUndo = h.ctx.MNUtil.undoGrouping;
    h.ctx.MNUtil.undoGrouping = fn => {
      insideUndo = true;
      try { return origUndo(fn); } finally { insideUndo = false; }
    };
    h.ctx.MNNotification = {
      async progress(title, desc, percent) {
        assert.equal(insideUndo, false, 'MNNotification.progress must stay outside undoGrouping');
        events.push({ kind: 'progress', title, desc, percent });
        return { success: true, id: 'notif-atoms-1' };
      },
      async setProgress(id, percent, opts) {
        assert.equal(insideUndo, false, 'MNNotification.setProgress must stay outside undoGrouping');
        events.push({ kind: 'setProgress', id, percent, title: opts && opts.title, desc: opts && opts.desc });
        return { success: true };
      },
      async removeNotification(id) {
        events.push({ kind: 'remove', id });
        return { success: true };
      }
    };

    const progressPkg = {
      schema: 'mnkb.research-atoms.v1',
      requestId: 'atoms-progress-ok-001',
      targetNoteId: 'LEMMA_4_6',
      indexSources: ['intermediate'],
      items: [
        {
          slotId: '$slot:p_atom_1',
          role: '命题',
          prefix: '素数 p 的有限域 ℤₚ 上的形式多项式 P∈ℤₚ[X] 的基本性质',
          body: '若 deg P≤p-1 且 ∀x∈ℤₚ 有 P(x)=0, 则 P=0'
        }
      ],
      pinPlan: {
        packageId: 'pkg-progress-check',
        folderDisplayName: '【进度测试】原子工作台',
        groups: [{ id: 'g1', name: '新建原子', order: 0 }],
        items: [{ itemId: 'p1', type: 'card', cardRef: '$slot:p_atom_1', groupId: 'g1' }]
      }
    };

    const preview = h.Atoms.preview(h.owner, progressPkg);
    const receipt = await h.Atoms.apply(h.owner, progressPkg, preview);
    assert.equal(receipt.status, 'complete');
    assert.equal(events[0].kind, 'progress');
    assert.equal(events[0].title, '导入原子卡片');
    assert.match(events[0].desc, /阶段 1\/4/);
    assert.ok(events.some(e => e.kind === 'setProgress' && /阶段 2\/4/.test(e.desc)));
    assert.ok(events.some(e => e.kind === 'setProgress' && /阶段 3\/4/.test(e.desc)));
    assert.ok(events.some(e => e.kind === 'setProgress' && /阶段 4\/4/.test(e.desc)));
    const removes = events.filter(e => e.kind === 'remove');
    assert.equal(removes.length, 1, 'progress notification must be closed exactly once');
    assert.equal(removes[0].id, 'notif-atoms-1');

    // Failure path also closes the progress notification cleanly
    events.length = 0;
    const failPkg = {
      schema: 'mnkb.research-atoms.v1',
      requestId: 'atoms-progress-fail-001',
      targetNoteId: 'LEMMA_4_6',
      indexSources: ['intermediate'],
      items: [
        {
          slotId: '$slot:p_atom_fail',
          role: '命题',
          prefix: '素数 p 的有限域 ℤₚ 上的形式多项式 P∈ℤₚ[X] 的基本性质',
          body: '任意非零多项式至少有一个非零系数'
        }
      ]
    };
    const failPreview = h.Atoms.preview(h.owner, failPkg);
    h.ctx.MNUtil.undoGrouping = () => { throw new Error('simulated-native-failure'); };
    await assert.rejects(() => h.Atoms.apply(h.owner, failPkg, failPreview), /simulated-native-failure/);
    assert.equal(events.filter(e => e.kind === 'remove').length, 1, 'progress notification must close on failure');
  }

  console.log('Research atoms import regression checks passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
