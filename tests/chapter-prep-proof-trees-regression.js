'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const root = process.env.MNKB_TEST_ROOT || path.resolve(__dirname, '..');
const Core = require(path.join(root, 'KnowledgeBasePlanCore'));
const copy = v => JSON.parse(JSON.stringify(v));
const runtimeSource = fs.readFileSync(path.join(root, 'KnowledgeBasePlanRuntime.js'), 'utf8');
const prepSource = fs.readFileSync(path.join(root, 'KnowledgeBaseChapterPrep.js'), 'utf8');
const atomsSource = fs.readFileSync(path.join(root, 'KnowledgeBaseResearchAtoms.js'), 'utf8');

function createHarness() {
  const window = {}, owner = { window }, files = new Map(), calls = [], nodes = new Map();
  let nextSeq = 1;
  const TYPES = {
    '归类': { colorIndex: 0, fields: ['所属', '相关思考', '包含'], prefixName: '归类' },
    '定义': { colorIndex: 2, fields: ['相关链接', '概念背景', '相关思考', '应用'], prefixName: '定义' },
    '命题': { colorIndex: 10, fields: ['相关链接', '证明', '所需知识', '相关思考', '应用'], prefixName: '命题' },
    '例子': { colorIndex: 4, fields: ['相关链接', '验证', '相关思考'], prefixName: '例子' },
    '反例': { colorIndex: 5, fields: ['相关链接', '构造与验证', '相关思考'], prefixName: '反例' },
    '思想方法': { colorIndex: 6, fields: ['相关链接', '核心思路', '应用'], prefixName: '思想方法' },
    '问题': { colorIndex: 1, fields: ['相关链接', '探索记录'], prefixName: '问题' }
  };

  function makeNode(id, title, colorIndex = 0, withTemplate = true) {
    const roleEntry = Object.values(TYPES).find(t => t.colorIndex === colorIndex);
    const n = {
      noteId: id,
      notebookId: 'SYNTH_STUDY_SET',
      noteTitle: title,
      colorIndex,
      excerptText: '',
      parentNote: null,
      childNotes: [],
      comments: (!id.startsWith('NEW_') && withTemplate && roleEntry)
        ? roleEntry.fields.map(text => ({ type: 'HtmlNote', text }))
        : [],
      appendTextComment(text) { this.comments.push({ type: 'TextNote', text }); },
      appendMarkdownComment(text) { this.comments.push({ type: 'markdownComment', text, markdown: true }); },
      removeCommentByIndex(idx) { this.comments.splice(idx, 1); },
      removeCommentsByIndexArr(indices) {
        for (const idx of [...indices].sort((a, b) => b - a)) this.comments.splice(idx, 1);
      }
    };
    Object.defineProperty(n, 'title', { get() { return this.noteTitle; }, set(v) { this.noteTitle = v; } });
    Object.defineProperty(n, 'note', { get() { return this; } });
    Object.defineProperty(n, 'noteURL', { get() { return 'marginnote4app://note/' + this.noteId; } });
    Object.defineProperty(n, 'descendantNodes', {
      get() {
        const descendant = [];
        const treeIndex = [];
        function walk(cur, prefixPath) {
          cur.childNotes.forEach((ch, idx) => {
            const p = prefixPath.concat(idx);
            descendant.push(ch);
            treeIndex.push(p);
            walk(ch, p);
          });
        }
        walk(this, []);
        return { descendant, treeIndex };
      }
    });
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
        calls.push(['detach', n.noteId, oldParentId]);
      }
    };
    nodes.set(id, n);
    return n;
  }

  const rootCls = makeNode('CLS_ROOT', '“紧 Hausdorff 空间 X 上的连续复值函数代数 C(X)”相关命题', 0);
  const basePropA = makeNode('BASE_COMPACT', '【命题 >> 紧 Hausdorff 空间 X 的基本性质】X 是紧空间', 10);
  const basePropB = makeNode('BASE_HAUSDORFF', '【命题 >> 紧 Hausdorff 空间 X 的基本性质】X 是 Hausdorff 空间', 10);
  const baseHomeo = makeNode('BASE_HOMEO', '【命题 >> 拓扑空间之间的映射的基本性质】紧空间到 Hausdorff 空间的连续双射是同胚映射', 10);
  rootCls.addChild(basePropA);
  rootCls.addChild(basePropB);
  rootCls.addChild(baseHomeo);

  const existingOutlineTarget = makeNode('PROP_OUTLINE', '【命题 >> 紧 Hausdorff 空间 X 上的连续复值函数代数 C(X) 的极大理想空间 Δ】τ: X→Δ 是同胚映射', 10);
  rootCls.addChild(existingOutlineTarget);

  const existingNonEmptyHandwriting = makeNode('PROP_WITH_HANDWRITING', '【命题 >> 紧 Hausdorff 空间 X 上的连续复值函数代数 C(X) 的极大理想空间 Δ】已有手写证明卡片', 10);
  existingNonEmptyHandwriting.comments.splice(2, 0, { type: 'drawingComment', drawing: 'STROKE_DATA' });
  rootCls.addChild(existingNonEmptyHandwriting);

  const legacyFragmentedProp = makeNode('PROP_LEGACY_FRAG', '【命题 >> 紧 Hausdorff 空间 X 上的连续复值函数代数 C(X) 的极大理想空间 Δ】旧式割裂证明卡片', 10);
  legacyFragmentedProp.comments.splice(
    2,
    0,
    { type: 'TextNote', text: 'X 是紧的' },
    { type: 'linkComment', text: 'marginnote4app://note/BASE_COMPACT' },
    { type: 'TextNote', text: 'X 是 Hausdorff 空间' },
    { type: 'linkComment', text: 'marginnote4app://note/BASE_HAUSDORFF' }
  );
  rootCls.addChild(legacyFragmentedProp);

  const legacyMediaProp = makeNode('PROP_LEGACY_MEDIA', '【命题 >> 紧 Hausdorff 空间 X 上的连续复值函数代数 C(X) 的极大理想空间 Δ】含手写旧证明卡片', 10);
  legacyMediaProp.comments.splice(
    2,
    0,
    { type: 'TextNote', text: '草稿' },
    { type: 'drawingComment', paint: 'HANDWRITING_BYTES' }
  );
  rootCls.addChild(legacyMediaProp);
  calls.length = 0;

  function detectType(note) {
    const t = String(note && (note.noteTitle || note.title) || '').trim();
    if (/^(?:【归类】\s*)?所需(?:命题|知识)$/.test(t) || /^[“「『]所需(?:命题|知识)[”」』]相关命题$/.test(t)) return '归类';
    if (/^“.*”相关(?:定义|命题|例子|反例|思想方法|问题)$/.test(t)) return '归类';
    const m = t.match(/^【(定义|命题|例子|反例|思想方法|问题)\s*>>\s*[^】]+】/);
    return m ? m[1] : '';
  }

  function findFieldObject(note, fieldName) {
    const comments = Array.isArray(note.comments) ? note.comments : [];
    let headerIdx = -1;
    let endIdx = comments.length;
    for (let i = 0; i < comments.length; i++) {
      if (comments[i] && comments[i].type === 'HtmlNote') {
        if (headerIdx === -1 && comments[i].text === fieldName) {
          headerIdx = i;
        } else if (headerIdx !== -1) {
          endIdx = i;
          break;
        }
      }
    }
    if (headerIdx === -1) return null;
    const excludingFieldBlockIndexArr = [];
    for (let j = headerIdx + 1; j < endIdx; j++) excludingFieldBlockIndexArr.push(j);
    return { index: headerIdx, text: fieldName, excludingFieldBlockIndexArr };
  }

  const appBacklinks = [];
  const indexedJobs = [];
  const ctx = vm.createContext({
    console, Map, Set, Promise, Object, Array, Number, String, Boolean, RegExp, Error, JSON, Date, Math, encodeURIComponent,
    KnowledgeBasePlanCore: Core,
    KnowledgeBasePlanDigest: { sha256: s => crypto.createHash('sha256').update(s).digest('hex') },
    KnowledgeBaseTemplate: {
      types: TYPES,
      knowledgeNoteTypes: ['定义', '命题', '例子', '反例', '思想方法', '问题'],
      setNewImportedCardWidth(n) { calls.push(['width', n.noteId, 1072]); },
      getEmptyCardTemplateSpec(role) {
        return { templateId: 'TPL_' + role, fields: TYPES[role].fields.map(name => ({ name, signature: '<div>' + name + '</div>' })) };
      },
      makeCard(n, review, everyTime, options) {
        assert.equal(review, false);
        assert.equal(everyTime, false);
        calls.push(['makeCard', n.noteId, options.noteType]);
        n.comments.push(...TYPES[options.noteType].fields.map(text => ({ type: 'HtmlNote', text })));
        this.linkParentNote(n, true, false, options.noteType);
        return n;
      },
      normalizeTitleSpaces: s => String(s || '').replace(/\s+/g, ' ').trim(),
      getNoteType: n => detectType(n),
      getNoteTypeByColor: () => '',
      isRequiredPropositionsClassification(n) {
        const t = String(n && (n.noteTitle || n.title) || '').trim();
        return /^(?:【归类】\s*)?所需(?:命题|知识)$/.test(t) || /^[“「『]所需(?:命题|知识)[”」』]相关命题$/.test(t);
      },
      isClassificationNote(n) {
        if (this.isRequiredPropositionsClassification(n)) return true;
        const t = String(n && (n.noteTitle || n.title) || '').trim();
        return /^“[^“]+”\s*相关.*$/.test(t);
      },
      isKnowledgeNote(n) {
        const t = String(n && (n.noteTitle || n.title) || '').trim();
        return /^【(定义|命题|例子|反例|思想方法|问题)\s*(?:>>|：).*】/.test(t);
      },
      resolveFieldName: (field, role) => (field === '证明' && role === '例子' ? '验证' : field),
      hasHtmlCommentSafe: n => n.comments.some(c => c.type === 'HtmlNote'),
      findFieldObjectByNormalizedName: findFieldObject,
      parseNoteTitle: n => ({ type: (String(n.noteTitle).match(/相关(定义|命题|例子|反例|思想方法|问题)$/) || [])[1] }),
      assertSynchronousMakeAvailable() {},
      checkExcerptShellLocation() {},
      getSafeCommentType: c => (c && c.type) || '',
      getSafeComments: n => Array.isArray(n && n.comments) ? n.comments : [],
      extractNoteIdFromLinkUrl: u => {
        const m = String(u || '').match(/marginnote\d*app:\/\/note\/([A-Za-z0-9_-]+)/);
        return m ? m[1] : '';
      },
      getStandaloneNoteLinkInfoFromComment(c) {
        if (!c || c.type !== 'linkComment') return null;
        const id = this.extractNoteIdFromLinkUrl(c.text);
        return id ? { noteId: id, native: true } : null;
      },
      moveCommentsArrToField(n, indices, fieldName) {
        const fObj = findFieldObject(n, fieldName);
        if (!fObj) return;
        const picked = indices.map(i => n.comments[i]);
        for (const idx of [...indices].sort((a, b) => b - a)) n.comments.splice(idx, 1);
        const fAfter = findFieldObject(n, fieldName);
        const insertAt = fAfter.index + 1 + fAfter.excludingFieldBlockIndexArr.length;
        n.comments.splice(insertAt, 0, ...picked);
      },
      ensureProofLinkedNotesApplicationLinks(n) {
        const fObj = findFieldObject(n, '证明');
        if (!fObj) return;
        for (const idx of fObj.excludingFieldBlockIndexArr) {
          const txt = String((n.comments[idx] && n.comments[idx].text) || '');
          const re = /marginnote\d*app:\/\/note\/([A-Za-z0-9_-]+)/g;
          let m;
          while ((m = re.exec(txt)) !== null) appBacklinks.push([m[1], n.noteId]);
        }
      },
      linkParentNote(n, _f, _a, role) { calls.push(['linkParentNote', n.noteId, role]); },
      upsertNoteNativeLinkInField(ownerNote, linkedNote, fieldName) {
        calls.push(['upsertLink', ownerNote.noteId, linkedNote.noteId, fieldName]);
        return { updated: true, added: true };
      }
    },
    KnowledgeBaseIndexer: {
      cleanHighlightMarkers: s => String(s || ''),
      decodeHtmlEntities: s => String(s || ''),
      buildIndexEntry(n) {
        const t = detectType(n);
        return t ? { id: n.noteId, type: t, title: n.noteTitle } : null;
      }
    },
    KnowledgeBasePlanRuntime: {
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
        const created = makeNode(id, title, 0, false);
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
      currentNotebookId: 'SYNTH_STUDY_SET',
      dbFolder: '/db',
      getNoteById: id => nodes.get(id),
      isfileExists: p => files.has(p),
      readText: p => JSON.stringify(files.get(p)),
      writeJSON: (p, v) => { files.set(p, copy(v)); return true; },
      log() {},
      copy() {},
      postNotification() {},
      undoGrouping(fn) { calls.push(['undoGroup']); fn(); },
      delay: async () => { await new Promise(r => setImmediate(r)); }
    },
    MNNote: {
      new: n => (typeof n === 'string' ? nodes.get(n) : n),
      getFocusNote: () => rootCls
    },
    Application: {
      sharedInstance: () => ({ refreshAfterDBChanged() {}, showHUD() {} })
    }
  });
  owner.refreshSearchCardIndex = async (id, opts) => {
    indexedJobs.push([id, opts.indexSource]);
    return { success: true };
  };
  const localRuntime = ctx.KnowledgeBasePlanRuntime;
  vm.runInContext(runtimeSource, ctx);
  ctx.KnowledgeBasePlanRuntime = Object.assign(localRuntime, {
    readJSON: ctx.KnowledgeBasePlanRuntime.readJSON,
    writeJSON: ctx.KnowledgeBasePlanRuntime.writeJSON
  });
  vm.runInContext(prepSource, ctx);
  vm.runInContext(atomsSource, ctx);
  return { ctx, owner, nodes, calls, appBacklinks, indexedJobs, makeNode };
}

(async () => {
  // 1. Subtree export includes structured proofComments[]
  {
    const h = createHarness();
    const exported = copy(h.ctx.KnowledgeBaseResearchAtoms.buildProjectCardsIndexData(h.owner, { anchorNoteId: 'CLS_ROOT' }));
    const fragCard = exported.cards.find(c => c.id === 'PROP_LEGACY_FRAG');
    assert.ok(fragCard && Array.isArray(fragCard.proofComments), 'subtree export must expose proofComments[]');
    assert.equal(fragCard.proofComments.length, 4);
    assert.deepEqual(fragCard.proofComments.map(c => c.kind), ['text', 'link', 'text', 'link']);
    assert.equal(fragCard.proofComments[1].linkNoteId, 'BASE_COMPACT');
    const mediaCard = exported.cards.find(c => c.id === 'PROP_LEGACY_MEDIA');
    assert.equal(mediaCard.proofComments[1].kind, 'drawing');
  }

  // 2. Schema validation catches forbidden proof patterns
  {
    const h = createHarness();
    const Prep = h.ctx.KnowledgeBaseChapterPrep;
    const basePlan = () => ({
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'synth-val-1',
      indexSources: ['main'],
      scopedCleanups: [],
      newClassifications: [],
      newLeafShells: []
    });

    assert.throws(() => Prep.validate({
      ...basePlan(),
      proofTrees: [{
        targetRef: 'PROP_OUTLINE',
        steps: [{ title: '<span id="level1">禁止手工 HTML</span>', paragraphs: ['正文'] }]
      }]
    }), /chapter-prep-proof-title-html-forbidden/);

    assert.throws(() => Prep.validate({
      ...basePlan(),
      proofTrees: [{
        targetRef: 'PROP_OUTLINE',
        steps: [{ title: '禁止列表前缀', paragraphs: ['- 不应带列表短横线'] }]
      }]
    }), /chapter-prep-proof-paragraph-list-prefix-forbidden/);

    assert.throws(() => Prep.validate({
      ...basePlan(),
      proofTrees: [{
        targetRef: 'PROP_OUTLINE',
        mode: 'full',
        requiredRefs: ['BASE_COMPACT'],
        steps: [{ title: '完整模式不挂所需知识归类卡', paragraphs: ['正文'] }]
      }]
    }), /chapter-prep-full-mode-forbids-required-refs/);

    assert.throws(() => Prep.validate({
      ...basePlan(),
      proofTrees: [{
        targetRef: 'PROP_OUTLINE',
        mode: 'outline',
        steps: [{ title: '大纲模式评论区须留空', paragraphs: ['不应有段落'] }]
      }]
    }), /chapter-prep-outline-mode-forbids-paragraphs/);

    // Grouping step and outline step still require non-empty title, while full-mode single-paragraph leaf step allows empty/omitted title
    assert.throws(() => Prep.validate({
      ...basePlan(),
      proofTrees: [{
        targetRef: 'PROP_OUTLINE',
        mode: 'full',
        steps: [{ title: '', children: [{ title: '', paragraphs: ['子推论'] }] }]
      }]
    }), /chapter-prep-empty-proof-step-title/);

    assert.throws(() => Prep.validate({
      ...basePlan(),
      proofTrees: [{
        targetRef: 'PROP_OUTLINE',
        mode: 'full',
        steps: [{ title: '', paragraphs: ['推论一。', '无标题叶卡禁止塞入多段推论。'] }]
      }]
    }), /chapter-prep-untitled-step-must-be-single-paragraph/);

    assert.doesNotThrow(() => Prep.validate({
      ...basePlan(),
      proofTrees: [{
        targetRef: 'PROP_OUTLINE',
        mode: 'full',
        steps: [
          {
            title: '证明 $\\tau$ 是同胚映射',
            children: [
              { title: '', paragraphs: ['由紧空间假设知 [$X$ 是紧空间](marginnote4app://note/BASE_COMPACT)。'] },
              { paragraphs: ['结合 Hausdorff 性，[因此](marginnote4app://note/BASE_HOMEO) $\\tau$ 是同胚映射。'] }
            ]
          }
        ]
      }]
    }));

    assert.doesNotThrow(() => Prep.validate({
      ...basePlan(),
      proofTrees: [{
        targetRef: 'PROP_OUTLINE',
        mode: 'full',
        steps: [
          {
            title: '',
            paragraphs: [
              '要证等式成立，先作差：\n\n$$\na - b = c.\n$$\n\n两边同乘逆元即得。'
            ]
          },
          {
            title: '',
            paragraphs: [
              '只需核验两项：\n\n- 公共开邻域非空。\n- 运算封闭且含单位元。'
            ]
          }
        ]
      }]
    }));

    // Verify unified single-file capacity limits (> 80 cleanups & > 150 proofTrees allowed up to 300)
    const unifiedScaleCleanups = Array.from({ length: 120 }, (_, i) => ({
      op: 'rename',
      noteId: 'SYNTH_CLEANUP_' + i,
      newTitle: '【命题 >> 紧 Hausdorff 空间 X 的基本性质】测试单包容量 ' + i
    }));
    assert.doesNotThrow(() => Prep.validate({
      ...basePlan(),
      scopedCleanups: unifiedScaleCleanups
    }));
  }

  // 3. End-to-end apply: full-mode pink proof tree + $slot inline link resolution + outline-mode one-way 所需知识 + non-empty guard + proofUpgrades media protection
  {
    const h = createHarness();
    const Prep = h.ctx.KnowledgeBaseChapterPrep;
    const plan = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'synth-proof-e2e-1',
      indexSources: ['main'],
      scopedCleanups: [],
      newClassifications: [],
      newLeafShells: [
        {
          slotId: '$slot:map_bij',
          role: '命题',
          parentId: 'CLS_ROOT',
          title: '【命题 >> 紧 Hausdorff 空间 X 上的连续复值函数代数 C(X) 的极大理想空间 Δ】τ: X→Δ 是连续双射'
        },
        {
          slotId: '$slot:main_thm',
          role: '命题',
          parentId: 'CLS_ROOT',
          title: '【命题 >> 紧 Hausdorff 空间 X 上的连续复值函数代数 C(X) 的极大理想空间 Δ】Δ 与 X 同胚'
        }
      ],
      proofTrees: [
        {
          targetRef: '$slot:main_thm',
          mode: 'full',
          steps: [
            {
              title: '验证定义域 $X$ 与陪域 $\\Delta$ 的紧性与 Hausdorff 分离性',
              children: [
                {
                  title: '说明 $X$ 是紧 Hausdorff 空间',
                  paragraphs: [
                    '由紧空间假设知 $X$ 是 [紧](marginnote4app://note/BASE_COMPACT)   [Hausdorff 空间](marginnote4app://note/BASE_HAUSDORFF)。'
                  ]
                },
                {
                  title: '结合连续双射推出 $\\tau: X \\to \\Delta$ 是同胚映射',
                  paragraphs: [
                    '由上一步知映射 [$\\tau: X \\to \\Delta$ 是连续双射](marginnote4app://note/$slot:map_bij)，[因此](marginnote4app://note/BASE_HOMEO) $\\tau$ 是同胚映射。'
                  ]
                }
              ]
            }
          ]
        },
        {
          targetRef: 'PROP_OUTLINE',
          mode: 'outline',
          requiredRefs: ['BASE_COMPACT', '$slot:map_bij'],
          steps: [
            {
              title: '验证 $\\tau: X \\to \\Delta$ 连续且为双射',
              children: [
                { title: '由紧空间到 Hausdorff 空间的连续双射判据得出同胚' }
              ]
            }
          ]
        },
        {
          targetRef: 'PROP_WITH_HANDWRITING',
          mode: 'full',
          steps: [
            { title: '已有手写证明的卡片必须被实时守卫跳过', paragraphs: ['不应挂载'] }
          ]
        }
      ],
      proofUpgrades: [
        {
          noteId: 'PROP_LEGACY_FRAG',
          expectedCommentCount: 4,
          paragraphs: [
            '$X$ 是 [紧](marginnote4app://note/BASE_COMPACT)   [Hausdorff 空间](marginnote4app://note/BASE_HAUSDORFF)，且 [$\\tau$ 连续双射](marginnote4app://note/$slot:map_bij)。'
          ]
        },
        {
          noteId: 'PROP_LEGACY_MEDIA',
          expectedCommentCount: 2,
          paragraphs: ['含手写媒体的旧证明绝不能被覆盖']
        }
      ]
    };

    const prepared = Prep.preview(h.owner, plan);
    assert.equal(prepared.stats.proofTreeCount, 3);
    assert.equal(prepared.stats.proofUpgradeCount, 2);

    const receipt = copy(await Prep.apply(h.owner, plan, prepared));
    assert.equal(receipt.status, 'complete');

    // Verify $slot:main_thm proof tree: all created proof step child cards have colorIndex === 3 (pink), LaTeX titles, resolved $slot URLs, no '- ' prefix, and are NOT indexed into main!
    const mainThmId = receipt.slotMap['$slot:main_thm'];
    const mapBijId = receipt.slotMap['$slot:map_bij'];
    const mainThmNode = h.nodes.get(mainThmId);
    assert.equal(mainThmNode.childNotes.length, 1, 'full mode must NOT create 所需知识 container');
    const groupStep = mainThmNode.childNotes[0];
    assert.equal(groupStep.colorIndex, 3, 'grouping proof step card must be pink (colorIndex = 3)');
    assert.equal(groupStep.comments.length, 0, 'grouping proof step card must keep comments empty');
    assert.equal(groupStep.childNotes.length, 2);
    const leafStep1 = groupStep.childNotes[0];
    const leafStep2 = groupStep.childNotes[1];
    assert.equal(leafStep1.colorIndex, 3, 'leaf proof step card must be pink (colorIndex = 3)');
    assert.equal(leafStep2.colorIndex, 3);
    assert.ok(!leafStep2.comments[0].text.startsWith('- '), 'leaf proof paragraph must not have leading list dash');
    assert.ok(leafStep2.comments[0].text.includes('marginnote4app://note/' + mapBijId), '$slot inline link must resolve to real created UUID');
    assert.ok(!leafStep2.comments[0].text.includes('$slot:'), 'no unresolved $slot may remain in proof comments');

    // Verify none of the pink proof step cards or temporary 所需知识 container were sent to search index
    const indexedIdSet = new Set(h.indexedJobs.map(j => j[0]));
    assert.ok(indexedIdSet.has(mainThmId), 'formal leaf shell must be indexed');
    for (const pid of receipt.createdProofNodeIds) {
      assert.ok(!indexedIdSet.has(pid), 'unmerged proof node ' + pid + ' must NOT enter search index');
    }

    // Verify outline mode on PROP_OUTLINE: has temporary one-way 所需知识 container (colorIndex=0) + pink empty-comment steps, and ZERO reverse links written to BASE_COMPACT or PROP_OUTLINE's 相关链接
    const outlineNode = h.nodes.get('PROP_OUTLINE');
    assert.equal(outlineNode.childNotes.length, 2);
    const reqContainer = outlineNode.childNotes[0];
    const outlineStep = outlineNode.childNotes[1];
    assert.equal(reqContainer.noteTitle, '“所需知识”相关命题');
    assert.equal(reqContainer.colorIndex, 0);
    assert.equal(reqContainer.comments.length, 2);
    assert.ok(reqContainer.comments[1].text.includes('marginnote4app://note/' + mapBijId));
    assert.equal(outlineStep.colorIndex, 3);
    assert.equal(outlineStep.comments.length, 0);
    assert.equal(outlineStep.childNotes[0].colorIndex, 3);
    assert.equal(outlineStep.childNotes[0].comments.length, 0);
    assert.ok(!h.calls.some(c => c[0] === 'upsertLink' && (c[1] === 'BASE_COMPACT' || c[1] === 'PROP_OUTLINE')), 'outline 所需知识 must be strictly one-way');

    // Verify compatibility with HtmlMarkdownUtils.getProofMergeCandidates protection rules:
    // reqContainer is classification -> protected; outlineStep & child are plain colorIndex=3 -> eligible!
    const T = h.ctx.KnowledgeBaseTemplate;
    assert.equal(T.isClassificationNote(reqContainer), true, '所需知识 container must be protected during proof merge');
    assert.equal(T.isClassificationNote(outlineStep), false);
    assert.equal(T.isKnowledgeNote(outlineStep), false, 'pink proof step must remain eligible for upward proof merge');

    // Verify non-empty handwriting guard skipped PROP_WITH_HANDWRITING
    assert.deepEqual(receipt.skippedProofTreeIds, ['PROP_WITH_HANDWRITING']);
    assert.equal(h.nodes.get('PROP_WITH_HANDWRITING').childNotes.length, 0);

    // Verify proofUpgrades: PROP_LEGACY_FRAG upgraded cleanly & synced 应用 backlinks, while PROP_LEGACY_MEDIA was protected & skipped!
    assert.deepEqual(receipt.upgradedProofIds, ['PROP_LEGACY_FRAG']);
    assert.deepEqual(receipt.skippedProofUpgradeIds, ['PROP_LEGACY_MEDIA']);
    const fragProofField = T.findFieldObjectByNormalizedName(h.nodes.get('PROP_LEGACY_FRAG'), '证明');
    assert.equal(fragProofField.excludingFieldBlockIndexArr.length, 1);
    const mergedComment = h.nodes.get('PROP_LEGACY_FRAG').comments[fragProofField.excludingFieldBlockIndexArr[0]];
    assert.equal(mergedComment.type, 'markdownComment');
    assert.ok(mergedComment.text.includes('[紧](marginnote4app://note/BASE_COMPACT)   [Hausdorff 空间](marginnote4app://note/BASE_HAUSDORFF)'));
    assert.ok(mergedComment.text.includes('marginnote4app://note/' + mapBijId));
    assert.ok(h.appBacklinks.some(b => b[0] === 'BASE_COMPACT' && b[1] === 'PROP_LEGACY_FRAG'));
    assert.equal(h.nodes.get('PROP_LEGACY_MEDIA').comments[3].paint, 'HANDWRITING_BYTES');
  }

  // 4. Existing plain/untitled child cards under target A do NOT block proofTrees, and optional: true cleanup tolerates missing consumed subnotes
  {
    const h = createHarness();
    const Prep = h.ctx.KnowledgeBaseChapterPrep;
    const existingQaChild = h.makeNode('EXISTING_QA_CHILD', '', 0, false);
    existingQaChild.comments.push({ type: 'markdownComment', text: '已有答疑或待合并摘录子卡' });
    h.nodes.get('PROP_OUTLINE').addChild(existingQaChild);

    const plan = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'synth-decoupled-children-1',
      indexSources: ['main'],
      scopedCleanups: [
        {
          op: 'move',
          noteId: 'CONSUMED_PLAIN_SUBNOTE_999',
          targetParentId: 'CLS_ROOT',
          optional: true,
          reason: '已手工删合消亡的无标题子卡应安全跳过'
        }
      ],
      newClassifications: [],
      newLeafShells: [],
      proofTrees: [
        {
          targetRef: 'PROP_OUTLINE',
          mode: 'full',
          steps: [
            {
              title: '证明映射 $\\tau$ 连续且为双射',
              paragraphs: ['由紧空间性质知 [$X$ 是紧空间](marginnote4app://note/BASE_COMPACT)。']
            }
          ]
        }
      ]
    };

    const prepared = Prep.preview(h.owner, plan);
    assert.deepEqual(prepared.missingOptionalIds, ['CONSUMED_PLAIN_SUBNOTE_999']);
    const receipt = copy(await Prep.apply(h.owner, plan, prepared));
    assert.equal(receipt.status, 'complete');
    assert.deepEqual(receipt.skippedProofTreeIds || [], [], 'existing plain child card must NOT cause proofTree skip');
    assert.deepEqual(receipt.skippedCleanupIds || [], ['CONSUMED_PLAIN_SUBNOTE_999']);
    const targetChildren = h.nodes.get('PROP_OUTLINE').childNotes;
    assert.equal(targetChildren.length, 2, 'both existing plain child and newly attached pink proof step remain intact');
    assert.equal(targetChildren[0].noteId, existingQaChild.noteId);
    assert.equal(targetChildren[1].colorIndex, 3);

    // 5. Re-importing a second plan (e.g. chapter-full after section-prep) skips duplicating already-attached matching pink proof subtrees, and chunkedUndo executes multi-batch cleanly
    const planChapterFollowup = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'synth-chapter-chunked-followup-1',
      meta: { mode: 'chapter-prep', chunkedUndo: true },
      indexSources: ['main'],
      scopedCleanups: [],
      newClassifications: [],
      newLeafShells: [
        {
          slotId: '$slot:ch_new_prop',
          role: '命题',
          parentId: 'CLS_ROOT',
          title: '【命题 >> 紧 Hausdorff 空间 X 上的连续复值函数代数 C(X)】整章分段事务测试命题'
        }
      ],
      proofTrees: [
        {
          targetRef: 'PROP_OUTLINE',
          mode: 'full',
          steps: [
            {
              title: '证明映射 $\\tau$ 连续且为双射',
              paragraphs: ['由紧空间性质知 [$X$ 是紧空间](marginnote4app://note/BASE_COMPACT)。']
            }
          ]
        },
        {
          targetRef: '$slot:ch_new_prop',
          mode: 'full',
          steps: [
            {
              title: '',
              paragraphs: ['第一步单推断无标题叶卡引用 [$X$ 紧](marginnote4app://note/BASE_COMPACT)。']
            }
          ]
        }
      ],
      pinPlan: {
        packageId: 'pkg_synth_chapter_followup',
        folderDisplayName: '第四章全章测试',
        groups: [{ id: 'grp_s1', name: '4.2 节 (pp.126-138)' }],
        items: [
          { itemId: 'pin_1', type: 'card', groupId: 'grp_s1', cardRef: 'PROP_OUTLINE' },
          { itemId: 'pin_2', type: 'card', groupId: 'grp_s1', cardRef: '$slot:ch_new_prop' }
        ]
      }
    };
    const prep2 = Prep.preview(h.owner, planChapterFollowup);
    const receipt2 = copy(await Prep.apply(h.owner, planChapterFollowup, prep2));
    assert.equal(receipt2.status, 'complete');
    assert.deepEqual(receipt2.skippedProofTreeIds, ['PROP_OUTLINE'], 'already-attached matching pink proof subtree must be idempotently skipped');
    assert.equal(h.nodes.get('PROP_OUTLINE').childNotes.length, 2, 'PROP_OUTLINE must not receive duplicate pink proof subcards');
    const newChPropId = receipt2.slotMap['$slot:ch_new_prop'];
    assert.equal(h.nodes.get(newChPropId).childNotes.length, 1);
    assert.equal(h.nodes.get(newChPropId).childNotes[0].colorIndex, 3);
    assert.equal(h.nodes.get(newChPropId).childNotes[0].noteTitle, '');
  }

  // Deep asymmetric proofTrees (> 6 layers) must pass validation and mount all nested levels;
  // stack-safety guard (> 24 layers) still rejects pathological nesting.
  {
    const h = createHarness();
    const Prep = h.ctx.KnowledgeBaseChapterPrep;
    function makeChain(depthCount) {
      let node = { title: `最深层目标 ${depthCount}`, paragraphs: ['引用 [$X$ 紧](marginnote4app://note/BASE_COMPACT)。'] };
      for (let d = depthCount - 1; d >= 1; d -= 1) {
        node = { title: `中层子目标 ${d}`, children: [node] };
      }
      return node;
    }
    const deepPlan = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'req-deep-proof-tree-8',
      indexSources: ['main'],
      scopedCleanups: [],
      newClassifications: [],
      newLeafShells: [
        {
          slotId: '$slot:deep_prop',
          parentId: 'CLS_ROOT',
          role: '命题',
          title: '【命题 >> 紧 Hausdorff 空间 X 的基本性质】深层非对称证明树测试命题'
        }
      ],
      proofTrees: [
        {
          targetRef: '$slot:deep_prop',
          mode: 'full',
          steps: [
            { title: '浅层直出目标', paragraphs: ['一步完成 [$X$ 紧](marginnote4app://note/BASE_COMPACT)。'] },
            makeChain(8)
          ]
        }
      ]
    };
    const deepPrep = Prep.preview(h.owner, deepPlan);
    const deepReceipt = copy(await Prep.apply(h.owner, deepPlan, deepPrep));
    assert.equal(deepReceipt.status, 'complete');
    const propNode = h.nodes.get(deepReceipt.slotMap['$slot:deep_prop']);
    assert.equal(propNode.childNotes.length, 2);
    let walk = propNode.childNotes[1];
    let measuredDepth = 1;
    while (walk.childNotes.length > 0) {
      walk = walk.childNotes[0];
      measuredDepth += 1;
    }
    assert.equal(measuredDepth, 8, 'depth-8 proof subtree should mount intact');

    const tooDeepPlan = copy(deepPlan);
    tooDeepPlan.requestId = 'req-deep-proof-tree-25';
    tooDeepPlan.proofTrees[0].steps = [makeChain(25)];
    assert.throws(() => Prep.validate(tooDeepPlan), /chapter-prep-proof-depth-exceeded/);
  }

  // allowAdditionalProof: true allows mounting an independent alternative proof subtree on a card
  // whose proof field is already non-empty, while still preserving idempotency against duplicate pink subtrees.
  {
    const h = createHarness();
    const Prep = h.ctx.KnowledgeBaseChapterPrep;
    const basePlan = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'req-additional-proof-1',
      indexSources: ['main'],
      scopedCleanups: [],
      newClassifications: [],
      newLeafShells: [],
      proofTrees: [
        {
          targetRef: 'PROP_WITH_HANDWRITING',
          mode: 'full',
          allowAdditionalProof: true,
          steps: [
            {
              title: '终衍接触链证法',
              children: [
                {
                  title: '核验紧性前提',
                  paragraphs: ['直接引用 [$X$ 紧](marginnote4app://note/BASE_COMPACT)。']
                }
              ]
            }
          ]
        }
      ]
    };

    const badFlagPlan = copy(basePlan);
    badFlagPlan.proofTrees[0].allowAdditionalProof = 'yes';
    assert.throws(() => Prep.validate(badFlagPlan), /chapter-prep-invalid-allow-additional-proof/);

    const prep1 = Prep.preview(h.owner, basePlan);
    const r1 = copy(await Prep.apply(h.owner, basePlan, prep1));
    assert.equal(r1.status, 'complete');
    assert.deepEqual(r1.skippedProofTreeIds || [], [], 'allowAdditionalProof must bypass non-empty proof field skip');
    const targetNode = h.nodes.get('PROP_WITH_HANDWRITING');
    assert.equal(targetNode.childNotes.length, 1);
    assert.equal(targetNode.childNotes[0].noteTitle, '终衍接触链证法');
    assert.equal(targetNode.childNotes[0].childNotes.length, 1);
    assert.equal(targetNode.childNotes[0].childNotes[0].noteTitle, '核验紧性前提');

    // Re-importing another package with the same pink proof subtree must idempotently skip
    const replayPlan = copy(basePlan);
    replayPlan.requestId = 'req-additional-proof-2';
    const prep2 = Prep.preview(h.owner, replayPlan);
    const r2 = copy(await Prep.apply(h.owner, replayPlan, prep2));
    assert.equal(r2.status, 'complete');
    assert.deepEqual(r2.skippedProofTreeIds, ['PROP_WITH_HANDWRITING'], 'duplicate pink subtree must still skip idempotently');
    assert.equal(targetNode.childNotes.length, 1, 'no duplicate method root created');
  }

  console.log('chapter-prep-proof-trees-regression ok');
})().catch(err => {
  console.error(err);
  process.exit(1);
});
