'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const root = process.env.MNKB_TEST_ROOT || path.resolve(__dirname, '..');
const Core = require(resolveRuntimePath('KnowledgeBasePlanCore.js', root));
const copy = v => JSON.parse(JSON.stringify(v));
const runtimeSource = fs.readFileSync(resolveRuntimePath('KnowledgeBasePlanRuntime.js', root), 'utf8');
const prepSource = fs.readFileSync(resolveRuntimePath('KnowledgeBaseChapterPrep.js', root), 'utf8');
const atomsSource = fs.readFileSync(resolveRuntimePath('KnowledgeBaseResearchAtoms.js', root), 'utf8');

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
      appendMarkdownComment(text, at = this.comments.length) { this.comments.splice(at, 0, { type: 'markdownComment', text, markdown: true }); },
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
        deleteBookNote(id) { nodes.get(id).removeFromParent(); nodes.delete(id); },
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
  require('./support/runtime-paths.js').loadImportProgress(ctx);
  vm.runInContext(runtimeSource, ctx);
  ctx.KnowledgeBasePlanRuntime = Object.assign(localRuntime, {
    readJSON: ctx.KnowledgeBasePlanRuntime.readJSON,
    writeJSON: ctx.KnowledgeBasePlanRuntime.writeJSON
  });
  vm.runInContext(prepSource, ctx);
  vm.runInContext(atomsSource, ctx);
  return { ctx, owner, nodes, calls, files, appBacklinks, indexedJobs, makeNode };
}

(async () => {
  // A linked title can carry an entire proof leaf. Slots resolve before writing or comparing a live title.
  {
    for (const mode of ['full', 'outline']) {
      const h = createHarness(), prep = h.ctx.KnowledgeBaseChapterPrep, target = h.nodes.get('PROP_OUTLINE');
      const slot = '$slot:cited';
      const plan = {schema:'mnkb.chapter-prep.v1',requestId:'linked-title-'+mode,indexSources:['main'],
        scopedCleanups:[],newClassifications:[],newLeafShells:[{slotId:slot,role:'命题',parentId:'CLS_ROOT',
          title:'【命题 >> 紧空间】紧集的连续像是紧集'}],proofTrees:[{targetRef:target.noteId,mode,
          steps:[{title:'[因此](marginnote4app://note/'+slot+') 得 [紧性](marginnote4app://note/BASE_COMPACT)'}]}]};
      const step=plan.proofTrees[0].steps[0], valid=step.title;
      for (const [bad, expected] of [
        ['[自引](marginnote4app://note/PROP_OUTLINE)', /self-proof-link/],
        ['[命题](marginnote4app://note/$slot:unknown)', /proof-link-slot-missing/],
        ['[未闭合(marginnote4app://note/BASE_COMPACT)', /invalid-proof-title-link/],
        ['[锚文](marginnote4app://note/bad/target)', /invalid-proof-title-link/],
        ['[](marginnote4app://note/BASE_COMPACT)', /invalid-proof-title-link/],
        ['marginnote4app://note/BASE_COMPACT', /invalid-proof-title-link/]]) {
        step.title=bad;
        assert.throws(()=>prep.validate(plan),expected);
      }
      step.title='[故](marginnote4app://note/UNKNOWN_TITLE_REFERENCE)';
      assert.throws(()=>prep.preview(h.owner,plan), /not-found|unavailable|missing/);
      assert(!h.calls.some(c=>c[0]==='create'));
      step.title=valid;
      prep.validate(plan);
      const preview=prep.preview(h.owner,plan), result=await prep.apply(h.owner,plan,preview);
      const live=h.nodes.get(result.createdProofNodeIds[0]);
      assert.equal(live.noteTitle,valid.replace(slot,result.slotMap[slot]));
      assert.equal(live.comments.length,0);
      assert.equal(prep.preview(h.owner,plan).replayed,true);
      const repeat = {...plan, requestId: plan.requestId + '-again'};
      const repeated = await prep.apply(h.owner, repeat, prep.preview(h.owner, repeat));
      assert.deepEqual(Array.from(repeated.createdProofNodeIds || []), []);
      assert(target.childNotes.some(child => child.noteId === live.noteId));
      live.noteTitle=live.noteTitle.replace('因此','人工核改');
      assert.throws(()=>prep.preview(h.owner,plan),/proof-outcome-changed/);
      if (mode === 'full') {
        live.noteTitle = valid.replace(slot,result.slotMap[slot]);
        const digest = crypto.createHash('sha256').update(live.noteTitle + '\n---\n').digest('hex');
        const revisedTitle = valid.replace('因此', '从而');
        const revised = {...plan, requestId:'linked-title-revised', proofTrees:[{...plan.proofTrees[0],
          replaceExistingPinkSteps:true, pinkSyncMode:'in-place', legacyStepFingerprints:[digest],
          steps:[{title:revisedTitle}]}]};
        const updated = await prep.apply(h.owner, revised, prep.preview(h.owner,revised));
        assert.deepEqual(Array.from(updated.updatedProofNodeIds), [live.noteId]);
        assert.equal(live.noteTitle,revisedTitle.replace(slot,result.slotMap[slot]));
        assert.equal(prep.preview(h.owner,revised).replayed,true);
      }
    }
  }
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

  {
    const h = createHarness(), Prep = h.ctx.KnowledgeBaseChapterPrep;
    const target = h.nodes.get('PROP_OUTLINE');
    const plan = { schema:'mnkb.chapter-prep.v1', requestId:'receipt-integrity',indexSources:['main'],scopedCleanups:[],
      newClassifications:[],newLeafShells:[], proofTrees:[{targetRef:target.noteId,steps:[
        {title:'甲',paragraphs:['甲的正文']},{title:'乙',paragraphs:['乙的正文']}]}] };
    const receipt = await Prep.apply(h.owner,plan,Prep.preview(h.owner,plan));
    assert.equal(Prep.preview(h.owner,plan).replayed,true);
    const [first,second] = receipt.createdProofNodeIds.map(id => h.nodes.get(id));
    target.addChild(first);
    assert.throws(()=>Prep.preview(h.owner,plan),/proof-outcome-changed/);
    target.addChild(second);
    second.comments[0].text='手改正文';
    assert.throws(()=>Prep.preview(h.owner,plan),/proof-outcome-changed/);
    second.comments[0].text='乙的正文';
    h.ctx.Database.sharedInstance().deleteBookNote(second.noteId);
    assert.throws(()=>Prep.preview(h.owner,plan),/proof-outcome-changed/);
    assert.deepEqual(target.childNotes.map(n=>n.noteId),[first.noteId]);
  }
  for (const mode of ['throw','silent']) {
    const h = createHarness(), Prep = h.ctx.KnowledgeBaseChapterPrep;
    const target = h.nodes.get('PROP_OUTLINE'), left=h.makeNode('FIRST','旧甲',3,false), right=h.makeNode('SECOND','旧乙',3,false);
    target.addChild(left);target.addChild(right);
    const db = h.ctx.Database.sharedInstance();
    h.ctx.Database.sharedInstance=()=>({...db,deleteBookNote(id){
      if(id===left.noteId) return db.deleteBookNote(id);
      if(mode==='throw') throw Error('fixture-delete-error');
    }});
    const plan={schema:'mnkb.chapter-prep.v1',requestId:'delete-error',indexSources:['main'],scopedCleanups:[],
      newClassifications:[],newLeafShells:[],proofTrees:[{targetRef:target.noteId,replaceExistingPinkSteps:true,
        pinkSyncMode:'replace',steps:[{title:'新步骤',paragraphs:['新证明']}]}]};
    await assert.rejects(Prep.apply(h.owner,plan,Prep.preview(h.owner,plan)),/fixture-delete-error|delete-unconfirmed/);
    const failed=Array.from(h.files.values()).find(record=>record.status==='failed');
    assert.equal(failed.requiresUndo,true);
    assert.deepEqual(failed.replacedPinkProofNodeIds,[left.noteId]);
    assert.equal(right.parentNote,target);
    assert.deepEqual(target.childNotes,[right]);
  }

  for (const kind of ['title','native','wrapped-native','overview','native-overview','merged']) {
    const h=createHarness(), Prep=h.ctx.KnowledgeBaseChapterPrep, target=h.nodes.get('PROP_OUTLINE');
    const plan={schema:'mnkb.chapter-prep.v1',requestId:'guard-'+kind,indexSources:['main'],scopedCleanups:[],
      newClassifications:[],newLeafShells:[],proofTrees:[{targetRef:target.noteId,replaceExistingPinkSteps:true,
        pinkSyncMode:'in-place',steps:[{title:'更新步骤',paragraphs:['新段落']}]}]};
    const old='由 [紧性](marginnote4app://note/BASE_COMPACT) 推出。';
    const manual=old.replace('BASE_COMPACT','BASE_HAUSDORFF');
    if (kind==='merged') {
      plan.proofTrees[0].allowAdditionalProof=true;
      delete plan.proofTrees[0].pinkSyncMode;delete plan.proofTrees[0].replaceExistingPinkSteps;
      const applied=await Prep.apply(h.owner,plan,Prep.preview(h.owner,plan));
      applied.createdProofNodeIds.forEach(id=>h.ctx.Database.sharedInstance().deleteBookNote(id));
      target.comments.splice(target.comments.findIndex(c=>c.text==='证明')+1,0,{type:'TextNote',text:'新段落'});
      assert.throws(()=>Prep.preview(h.owner,plan),/proof-outcome-changed/,'merged text cannot authorize another proof copy');
    } else if (kind==='overview' || kind==='native-overview') {
      let cm={type:'markdownComment',text:manual,markdown:true};
      plan.proofTrees[0].allowAdditionalProof=true;
      plan.proofTrees[0].parentOverviewParagraph=old;
      plan.proofTrees[0].steps.push({title:'另一项',paragraphs:['结论']});
      if (kind==='native-overview') {
        cm={type:'linkComment',detail:{type:'LinkNote',text:'旧摘要显示文字',noteid:'BASE_HAUSDORFF'}};
        plan.proofTrees[0].legacyParentOverviewFingerprint=Prep.computePinkStepFingerprint('',['旧摘要显示文字']);
      }
      target.comments.splice(target.comments.findIndex(c=>c.text==='证明')+1,0,cm);
      const receipt=await Prep.apply(h.owner,plan,Prep.preview(h.owner,plan));
      assert.ok((receipt.parentOverviewSkippedIds||[]).includes(target.noteId));
      assert.ok(target.comments.includes(cm),'untouched manual overview');
    } else {
      const step=h.makeNode('HUMAN_PINK',kind==='title'?manual:'旧步骤',3,false);
      if (kind==='native') step.comments.push({type:'LinkNote',noteid:'BASE_HAUSDORFF',text:'原生引卡'});
      if (kind==='wrapped-native') step.comments.push({type:'textComment',detail:{type:'LinkNote',noteid:'BASE_HAUSDORFF',text:'原生引卡'}});
      target.addChild(step);
      const receipt=await Prep.apply(h.owner,plan,Prep.preview(h.owner,plan));
      assert.equal((receipt.updatedProofNodeIds||[]).length,0,kind);
      assert.equal(step.noteTitle,kind==='title'?manual:'旧步骤',kind);
    }
  }

  for (const mode of ['auto','in-place']) {
    const h = createHarness(), prep = h.ctx.KnowledgeBaseChapterPrep, target = h.nodes.get('PROP_OUTLINE');
    const manual = h.makeNode('HAND_AUTHORED', '我的批注', 3, false);
    manual.appendTextComment('独立记录'); target.addChild(manual);
    const plan = {schema:'mnkb.chapter-prep.v1',requestId:'manual-'+mode,indexSources:['main'],
      scopedCleanups:[],newClassifications:[],newLeafShells:[],proofTrees:[{targetRef:target.noteId,
        replaceExistingPinkSteps:true,pinkSyncMode:mode,steps:[{title:'新证明步骤',paragraphs:['新正文']}]}]};
    const result = await prep.apply(h.owner,plan,prep.preview(h.owner,plan));
    assert.deepEqual(Array.from(result.updatedProofNodeIds || []),[]);
    assert.deepEqual(Array.from(result.replacedPinkProofNodeIds || []),[]);
    assert.ok(result.protectedPinkProofNodeIds.includes(manual.noteId));
    assert.equal(manual.noteTitle,'我的批注');
    assert.deepEqual(manual.comments,[{type:'TextNote',text:'独立记录'}]);
    assert.equal(manual.parentNote,target);
    assert.equal(target.childNotes.length,mode==='auto'?2:1);
  }

  {
    const h = createHarness(), prep = h.ctx.KnowledgeBaseChapterPrep, target = h.nodes.get('PROP_OUTLINE');
    const plan = {schema:'mnkb.chapter-prep.v1',requestId:'outline-1',indexSources:['main'],
      scopedCleanups:[],newClassifications:[],newLeafShells:[],proofTrees:[{targetRef:target.noteId,
        mode:'outline',replaceExistingPinkSteps:true,pinkSyncMode:'replace',requiredRefs:['BASE_COMPACT','BASE_COMPACT'],
        steps:[{title:'证明梗概'}]}]};
    const apply = async id => {plan.requestId = id; return prep.apply(h.owner,plan,prep.preview(h.owner,plan));};
    await apply('outline-1');
    const [container, step] = target.childNotes;
    assert.ok(container.comments[0].text.endsWith('marginnote4app://note/BASE_COMPACT)'));
    assert.equal(container.comments.length,1);
    const replay = await apply('outline-2');
    assert.deepEqual(Array.from(replay.createdProofNodeIds || []),[]);
    assert.deepEqual(target.childNotes.map(n=>n.noteId),[container.noteId,step.noteId]);
    plan.proofTrees[0].steps[0].title = '修订梗概';
    await apply('outline-3');
    assert.deepEqual(target.childNotes.map(n=>n.noteTitle),[container.noteTitle,'修订梗概']);
    assert.equal(target.childNotes[0].noteId,container.noteId);
    h.ctx.Database.sharedInstance().deleteBookNote(container.noteId);
    const currentStep = target.childNotes[0];
    const repaired = await apply('outline-4');
    assert.equal(repaired.createdProofNodeIds.length,1);
    assert.ok(target.childNotes.includes(currentStep));
    assert.equal(target.childNotes.length,2);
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

  // A proof upgrade can replace ordinary text fragments but must preserve audio
  // and comments under a similarly named field when the proof field is absent.
  for (const variant of ['audio', 'other-field', 'merge-record', 'attachment']) {
    const h = createHarness(), Prep = h.ctx.KnowledgeBaseChapterPrep;
    const card = h.nodes.get('PROP_LEGACY_MEDIA');
    card.comments[3] = { type:'audioComment', audio:'recording' };
    if (variant === 'merge-record') card.comments[3] = {type:'markdownComment', text:'<!--mnkb-proof-tree:fixture-->'};
    if (variant === 'attachment') card.comments[3] = {type:'mergedChildMapComment', draft:'linked-map'};
    if (variant === 'other-field') {
      card.comments.find(c => c.type === 'HtmlNote' && c.text === '证明').text = '证明思路';
      card.comments[3] = { type:'TextNote', text:'手写思路的转录' };
    }
    const before = copy(card.comments);
    const plan = {schema:'mnkb.chapter-prep.v1', requestId:'req-protect-'+variant, indexSources:['main'],
      scopedCleanups:[], newClassifications:[], newLeafShells:[],
      proofUpgrades:[{noteId:card.noteId, expectedCommentCount:2, paragraphs:['新证明']}]};
    const result = copy(await Prep.apply(h.owner,plan,Prep.preview(h.owner,plan)));
    assert.deepEqual(result.skippedProofUpgradeIds,[card.noteId]);
    assert.deepEqual(copy(card.comments),before);
  }

  {
    const h = createHarness(), Prep = h.ctx.KnowledgeBaseChapterPrep;
    const card = h.nodes.get('PROP_LEGACY_FRAG');
    const plan = {schema:'mnkb.chapter-prep.v1', requestId:'req-stale-field', indexSources:['main'],
      scopedCleanups:[], newClassifications:[], newLeafShells:[],
      proofUpgrades:[{noteId:card.noteId, expectedCommentCount:4, paragraphs:['新证明']}]};
    const prepared = Prep.preview(h.owner,plan);
    card.comments[2].text = '用户刚刚修订的正文';
    const before = copy(card.comments);
    await assert.rejects(Prep.apply(h.owner,plan,prepared), /changed-after-preview/);
    assert.deepEqual(copy(card.comments),before);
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

  // replaceExistingPinkSteps: true replaces multi-level pure unmerged pink proof subtrees,
  // preserves formal counterexamples / excerpts / handwritten subtrees, snapshots in prepared.before,
  // and stays idempotent when replayed with identical steps.
  {
    const h = createHarness();
    const Prep = h.ctx.KnowledgeBaseChapterPrep;
    const target = h.nodes.get('PROP_OUTLINE');

    const oldPinkRoot = h.makeNode('OLD_PINK_ROOT', '旧版推导骨架', 3, false);
    const oldPinkLeaf = h.makeNode('OLD_PINK_LEAF', '', 3, false);
    oldPinkLeaf.comments.push({ type: 'markdownComment', text: '旧版未命名叶步' });
    oldPinkRoot.addChild(oldPinkLeaf);
    target.addChild(oldPinkRoot);

    const formalCounterexample = h.makeNode('KEEP_CE_PINK', '反例', 3, false);
    formalCounterexample.comments.push({ type: 'markdownComment', text: '用户自建反例必须保留' });
    target.addChild(formalCounterexample);

    const excerptPink = h.makeNode('KEEP_EXCERPT_PINK', '旧摘录卡', 3, false);
    excerptPink.excerptText = '原书摘录正文';
    target.addChild(excerptPink);
    const picturePink = h.makeNode('KEEP_PICTURE_EXCERPT_PINK', '图片摘录卡', 3, false);
    picturePink.excerptPic = {hash:'original-picture'};
    target.addChild(picturePink);

    const hwParentPink = h.makeNode('KEEP_HW_PARENT_PINK', '含手写后代的粉色父步', 3, false);
    const hwChildPink = h.makeNode('KEEP_HW_CHILD_PINK', '', 3, false);
    hwChildPink.comments.push({ type: 'paintComment', paint: 'HANDWRITING_BYTES' });
    hwParentPink.addChild(hwChildPink);
    target.addChild(hwParentPink);

    const audioPink = h.makeNode('KEEP_AUDIO_PINK', '', 3, false);
    audioPink.comments.push({ type: 'audioComment', audio: 'recording' });
    target.addChild(audioPink);
    const replacePlan = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'req-replace-pink-steps-1',
      indexSources: ['main'],
      scopedCleanups: [],
      newClassifications: [],
      newLeafShells: [],
      proofTrees: [
        {
          targetRef: 'PROP_OUTLINE',
          mode: 'full',
          replaceExistingPinkSteps: true,
          pinkSyncMode: 'replace',
          steps: [
            {
              title: '模型卡构造步',
              children: [
                {
                  title: '',
                  paragraphs: ['由 [$X$ 紧](marginnote4app://note/BASE_COMPACT) 推出同胚。']
                }
              ]
            }
          ]
        }
      ]
    };

    const badReplacePlan = copy(replacePlan);
    badReplacePlan.proofTrees[0].replaceExistingPinkSteps = 'yes';
    assert.throws(() => Prep.validate(badReplacePlan), /chapter-prep-invalid-replace-existing-pink-steps/);

    const prep1 = Prep.preview(h.owner, replacePlan);
    assert.ok(prep1.before.OLD_PINK_ROOT, 'old pink root must be snapshotted in prepared.before');
    assert.ok(prep1.before.OLD_PINK_LEAF, 'old pink leaf must be snapshotted in prepared.before');
    oldPinkLeaf.comments[0].text = '预览后修改正文';
    await assert.rejects(Prep.apply(h.owner, replacePlan, prep1), /pink-changed-after-preview/);
    oldPinkLeaf.comments[0].text = '旧版未命名叶步';
    const r1 = copy(await Prep.apply(h.owner, replacePlan, prep1));
    assert.equal(r1.status, 'complete');
    assert.deepEqual(r1.replacedPinkProofNodeIds, ['OLD_PINK_LEAF', 'OLD_PINK_ROOT']);
    const remainingIds = target.childNotes.map(ch => ch.noteId);
    assert.ok(!remainingIds.includes('OLD_PINK_ROOT'));
    assert.ok(remainingIds.includes('KEEP_AUDIO_PINK'));
    assert.ok(remainingIds.includes('KEEP_CE_PINK'), 'counterexample must be preserved');
    assert.ok(remainingIds.includes('KEEP_EXCERPT_PINK'), 'excerpt pink card must be preserved');
    assert.ok(remainingIds.includes('KEEP_PICTURE_EXCERPT_PINK'), 'picture excerpt must be preserved');
    assert.ok(remainingIds.includes('KEEP_HW_PARENT_PINK'), 'ancestor of handwritten pink child must be preserved');
    const newRoot = target.childNotes.find(ch => ch.noteTitle === '模型卡构造步');
    assert.ok(newRoot && newRoot.colorIndex === 3 && newRoot.childNotes.length === 1);

    const replayPlan = copy(replacePlan);
    replayPlan.requestId = 'req-replace-pink-steps-2';
    const prep2 = Prep.preview(h.owner, replayPlan);
    const r2 = copy(await Prep.apply(h.owner, replayPlan, prep2));
    assert.equal(r2.status, 'complete');
    assert.deepEqual(r2.skippedProofTreeIds, ['PROP_OUTLINE'], 'identical pink tree must skip idempotently on replay');
    assert.deepEqual(r2.replacedPinkProofNodeIds || [], []);
  }

  // Provenance fingerprint guard + 9-layer protection + hybrid in-place / safe replace
  {
    const h = createHarness();
    const Prep = h.ctx.KnowledgeBaseChapterPrep;
    const target = h.nodes.get('PROP_OUTLINE');

    // Mock MNUtil.isNoteInReview & deleteBookNote tracking while preserving existing Database methods
    const deletedIds = [];
    const inReviewIds = new Set(['PINK_IN_REVIEW']);
    h.ctx.MNUtil.isNoteInReview = nid => inReviewIds.has(String(nid));
    const origDb = h.ctx.Database;
    const origShared = origDb && typeof origDb.sharedInstance === 'function'
      ? origDb.sharedInstance.bind(origDb)
      : null;
    h.ctx.Database = Object.assign({}, origDb || {}, {
      sharedInstance: () => {
        const inst = origShared ? origShared() : {};
        return Object.assign({}, inst, {
          deleteBookNote(nid) { origShared().deleteBookNote(nid); deletedIds.push(String(nid)); }
        });
      }
    });

    // 1) Old AI pink card matching legacy fingerprint (with $slot -> UUID normalized)
    const oldAiTitle = '构造连续同胚';
    const oldAiPara = '由 [$X$ 紧](marginnote4app://note/BASE_COMPACT) 得出性质。';
    const fpAiSlotNormalized = Prep.computePinkStepFingerprint(
      oldAiTitle,
      ['由 [$X$ 紧](marginnote4app://note/$slot:base_compact_slot) 得出性质。'],
      { '$slot:base_compact_slot': 'BASE_COMPACT' }
    );
    const oldAiPink = h.makeNode('PINK_AI_MATCHED', oldAiTitle, 3, false);
    oldAiPink.comments.push({ type: 'markdownComment', text: oldAiPara, markdown: true });
    target.addChild(oldAiPink);

    // 2) Old AI pink card edited by user (fingerprint mismatch -> MUST be protected)
    const userEditedPink = h.makeNode('PINK_USER_EDITED', oldAiTitle, 3, false);
    userEditedPink.comments.push({ type: 'markdownComment', text: oldAiPara.replace('BASE_COMPACT','BASE_HAUSDORFF'), markdown: true });
    target.addChild(userEditedPink);

    // 3) User manually created plain-text pink card without title (fingerprint mismatch -> MUST be protected)
    const userManualPink = h.makeNode('PINK_USER_MANUAL', '', 3, false);
    userManualPink.comments.push({ type: 'textComment', text: '我自己在脑图里随手记的粉卡' });
    target.addChild(userManualPink);

    // 4) Pink card enrolled in review queue (9-layer guard -> MUST be protected even if fingerprint matches!)
    const inReviewPink = h.makeNode('PINK_IN_REVIEW', oldAiTitle, 3, false);
    inReviewPink.comments.push({ type: 'markdownComment', text: oldAiPara, markdown: true });
    target.addChild(inReviewPink);

    // 5) Pink card with external backlinks (9-layer guard -> MUST be protected)
    const backlinkPink = h.makeNode('PINK_BACKLINKED', oldAiTitle, 3, false);
    backlinkPink.comments.push({ type: 'markdownComment', text: oldAiPara, markdown: true });
    backlinkPink.hasExternalBacklinks = true;
    target.addChild(backlinkPink);

    // Validate new schema keys
    const badModePlan = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'req-bad-pink-sync-mode',
      indexSources: ['main'],
      scopedCleanups: [],
      newClassifications: [],
      newLeafShells: [],
      proofTrees: [{
        targetRef: 'PROP_OUTLINE',
        replaceExistingPinkSteps: true,
        pinkSyncMode: 'invalid-mode',
        steps: [{ title: '步', paragraphs: ['内容'] }]
      }]
    };
    assert.throws(() => Prep.validate(badModePlan), /chapter-prep-invalid-pink-sync-mode/);

    const badFpNoReplace = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'req-bad-fp-no-replace',
      indexSources: ['main'],
      scopedCleanups: [],
      newClassifications: [],
      newLeafShells: [],
      proofTrees: [{
        targetRef: 'PROP_OUTLINE',
        legacyStepFingerprints: [fpAiSlotNormalized],
        steps: [{ title: '步', paragraphs: ['内容'] }]
      }]
    };
    assert.throws(() => Prep.validate(badFpNoReplace), /chapter-prep-legacy-fingerprints-requires-replace/);

    // Case A: 1:1 isomorphic update (pinkSyncMode: 'auto') -> in-place update preserving PINK_AI_MATCHED noteId!
    const inPlacePlan = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'req-pink-inplace-v1',
      indexSources: ['main'],
      scopedCleanups: [],
      newClassifications: [],
      newLeafShells: [],
      proofTrees: [{
        targetRef: 'PROP_OUTLINE',
        mode: 'full',
        replaceExistingPinkSteps: true,
        pinkSyncMode: 'auto',
        legacyStepFingerprints: [fpAiSlotNormalized],
        steps: [{
          title: '精调后构造同胚',
          paragraphs: ['由 [$X$ 紧](marginnote4app://note/BASE_COMPACT) 与 Hausdorff 性直接得出。']
        }]
      }]
    };

    const prepInPlace = Prep.preview(h.owner, inPlacePlan);
    assert.equal(prepInPlace.stats.pinkInPlaceTreeCount, 1);
    assert.equal(prepInPlace.stats.pinkInPlaceNodeCount, 1);
    assert.equal(prepInPlace.stats.pinkVerifiedReplaceTreeCount, 0);
    assert.equal(prepInPlace.stats.pinkProtectedSkippedCount, 4);
    const descInPlace = Prep.describe(prepInPlace);
    assert.ok(descInPlace.includes('原地更新 1 棵（1 张卡，保留 ID）'));
    assert.ok(descInPlace.includes('自动保护跳过 4 张'));

    const resInPlace = copy(await Prep.apply(h.owner, inPlacePlan, prepInPlace));
    assert.equal(resInPlace.status, 'complete');
    assert.deepEqual(resInPlace.updatedProofNodeIds, ['PINK_AI_MATCHED']);
    assert.deepEqual(resInPlace.replacedPinkProofNodeIds || [], []);
    assert.equal(deletedIds.length, 0, 'in-place update must perform zero deletions');
    assert.deepEqual(resInPlace.protectedPinkProofNodeIds.sort(), ['PINK_USER_EDITED', 'PINK_USER_MANUAL']);
    assert.equal(userEditedPink.comments[0].text,oldAiPara.replace('BASE_COMPACT','BASE_HAUSDORFF'));
    assert.notEqual(Prep.computePinkStepFingerprint(oldAiTitle,[oldAiPara]), Prep.computePinkStepFingerprint(oldAiTitle,[userEditedPink.comments[0].text]));
    assert.equal(oldAiPink.noteTitle, '精调后构造同胚');
    assert.equal(oldAiPink.comments.length, 1);
    assert.ok(oldAiPink.comments[0].text.includes('Hausdorff 性直接得出'));
    assert.equal(target.childNotes.length, 5, 'all 4 protected pink cards must stay untouched');
    const noHistory = copy(inPlacePlan);
    noHistory.requestId = 'inplace-no-link-history';
    delete noHistory.proofTrees[0].legacyStepFingerprints;
    noHistory.proofTrees[0].pinkSyncMode = 'in-place';
    noHistory.proofTrees[0].steps[0].paragraphs = ['另一种待更新的证明。'];
    const unseen = copy(await Prep.apply(h.owner,noHistory,Prep.preview(h.owner,noHistory)));
    assert.ok(unseen.protectedPinkProofNodeIds.includes(userEditedPink.noteId));
    assert.equal(userEditedPink.comments[0].text,oldAiPara.replace('BASE_COMPACT','BASE_HAUSDORFF'));

    // Case B: pinkSyncMode: 'in-place' when structure is NOT isomorphic -> safe skip, zero deletions
    const fpRefined = Prep.computePinkStepFingerprint(
      '精调后构造同胚',
      ['由 [$X$ 紧](marginnote4app://note/BASE_COMPACT) 与 Hausdorff 性直接得出。']
    );
    const nonIsoInPlacePlan = copy(inPlacePlan);
    nonIsoInPlacePlan.requestId = 'req-pink-inplace-skip-noniso';
    nonIsoInPlacePlan.proofTrees[0].pinkSyncMode = 'in-place';
    nonIsoInPlacePlan.proofTrees[0].legacyStepFingerprints = [fpRefined];
    nonIsoInPlacePlan.proofTrees[0].steps = [
      { title: '拆成两步之一', paragraphs: ['第一步内容。'] },
      { title: '拆成两步之二', paragraphs: ['第二步内容。'] }
    ];
    const prepSkip = Prep.preview(h.owner, nonIsoInPlacePlan);
    assert.equal(prepSkip.stats.pinkInPlaceTreeCount, 0);
    const resSkip = copy(await Prep.apply(h.owner, nonIsoInPlacePlan, prepSkip));
    assert.deepEqual(resSkip.skippedProofTreeIds, ['PROP_OUTLINE']);
    assert.equal(deletedIds.length, 0, 'in-place mode must never delete on shape mismatch');

    // Case C: structure restructure (pinkSyncMode: 'auto', 1 -> 2 steps) -> delete ONLY fingerprint-verified PINK_AI_MATCHED
    const restructurePlan = copy(nonIsoInPlacePlan);
    restructurePlan.requestId = 'req-pink-restructure-auto';
    restructurePlan.proofTrees[0].pinkSyncMode = 'auto';
    const prepRestructure = Prep.preview(h.owner, restructurePlan);
    assert.equal(prepRestructure.stats.pinkVerifiedReplaceTreeCount, 1);
    assert.equal(prepRestructure.stats.pinkVerifiedReplaceDeleteCount, 1);
    assert.equal(prepRestructure.stats.pinkProtectedSkippedCount, 4);
    const resRestructure = copy(await Prep.apply(h.owner, restructurePlan, prepRestructure));
    assert.deepEqual(resRestructure.replacedPinkProofNodeIds, ['PINK_AI_MATCHED']);
    assert.deepEqual(deletedIds, ['PINK_AI_MATCHED']);
    const afterIds = target.childNotes.map(c => c.noteId);
    assert.ok(!afterIds.includes('PINK_AI_MATCHED'));
    assert.ok(afterIds.includes('PINK_USER_EDITED'));
    assert.ok(afterIds.includes('PINK_USER_MANUAL'));
    assert.ok(afterIds.includes('PINK_IN_REVIEW'));
    assert.ok(afterIds.includes('PINK_BACKLINKED'));
    assert.ok(target.childNotes.some(c => c.noteTitle === '拆成两步之一'));
    assert.ok(target.childNotes.some(c => c.noteTitle === '拆成两步之二'));
  }

  // parentOverviewParagraph + legacyParentOverviewFingerprint:
  // write initial overview to empty parent proof field, update in-place on v2 without blocking pink steps,
  // idempotently skip identical replay, and strictly protect user-edited or handwritten parent proofs.
  {
    const h = createHarness();
    const Prep = h.ctx.KnowledgeBaseChapterPrep;
    const T = h.ctx.KnowledgeBaseTemplate;
    // Provide removeCommentsByIndexArr/moveCommentsArrToField on harness template/node
    T.moveCommentsArrToField = function(note, indices, fieldName) {
      const fObj = T.findFieldObjectByNormalizedName(note, fieldName);
      assert.ok(fObj, 'target field must exist: ' + fieldName);
      const moved = [];
      for (const idx of [...indices].sort((a, b) => b - a)) {
        moved.unshift(note.comments.splice(idx, 1)[0]);
      }
      const nextHeader = note.comments.findIndex((c, i) => i > fObj.index && c && c.type === 'HtmlNote');
      const insertAt = nextHeader === -1 ? note.comments.length : nextHeader;
      note.comments.splice(insertAt, 0, ...moved);
    };

    const target = h.nodes.get('PROP_OUTLINE');
    const step1 = h.makeNode('OV_PINK_1', '值域为满射', 3, false);
    step1.comments.push({ type: 'markdownComment', text: '旧满射正文', markdown: true });
    const step2 = h.makeNode('OV_PINK_2', '映射为单射', 3, false);
    step2.comments.push({ type: 'markdownComment', text: '旧单射正文', markdown: true });
    target.addChild(step1);
    target.addChild(step2);

    const fp1 = Prep.computePinkStepFingerprint('值域为满射', ['旧满射正文']);
    const fp2 = Prep.computePinkStepFingerprint('映射为单射', ['旧单射正文']);

    // Validate negative guard: single-leaf tree cannot carry parentOverviewParagraph
    const badSingleLeafOv = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'req-bad-single-leaf-ov',
      indexSources: ['main'],
      scopedCleanups: [],
      newClassifications: [],
      newLeafShells: [],
      proofTrees: [{
        targetRef: 'PROP_OUTLINE',
        parentOverviewParagraph: '单步总纲非法',
        steps: [{ title: '', paragraphs: ['单步正文'] }]
      }]
    };
    assert.throws(() => Prep.validate(badSingleLeafOv), /chapter-prep-parent-overview-requires-multistep/);

    const ov1Text = '> <b>已知</b>\n> - 设 $X$ 紧 Hausdorff。\n>\n> <b>目标</b>　证明 $\\tau$ 为同胚。\n>\n> <b>思路</b>　依次证明以下 2 点：\n> 1. 满射；\n> 2. 单射。\n\n假设上面的 1–2 成立：由 [$X$ 紧](marginnote4app://note/BASE_COMPACT) 得同胚。';
    const planV1 = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'req-parent-overview-v1',
      indexSources: ['main'],
      scopedCleanups: [],
      newClassifications: [],
      newLeafShells: [],
      proofTrees: [{
        targetRef: 'PROP_OUTLINE',
        mode: 'full',
        replaceExistingPinkSteps: true,
        pinkSyncMode: 'in-place',
        legacyStepFingerprints: [fp1, fp2],
        parentOverviewParagraph: ov1Text,
        steps: [
          { title: '值域为满射', paragraphs: ['精调满射正文。'] },
          { title: '映射为单射', paragraphs: ['精调单射正文。'] }
        ]
      }]
    };

    const prep1 = Prep.preview(h.owner, planV1);
    assert.equal(prep1.stats.parentOverviewWriteCount, 1);
    assert.equal(prep1.stats.pinkInPlaceTreeCount, 1);
    assert.ok(Prep.describe(prep1).includes('母命题证明总纲：新写 1 张、血统原地更新 0 张'));
    const res1 = copy(await Prep.apply(h.owner, planV1, prep1));
    assert.deepEqual(res1.parentOverviewWrittenIds, ['PROP_OUTLINE']);
    assert.deepEqual(res1.updatedProofNodeIds, ['OV_PINK_1', 'OV_PINK_2']);
    assert.equal(step1.comments[0].text, '精调满射正文。');
    // Parent proof field should now contain 1 comment
    const fAfter1 = T.findFieldObjectByNormalizedName(target, '证明');
    assert.equal(fAfter1.excludingFieldBlockIndexArr.length, 1);
    assert.ok(target.comments[fAfter1.excludingFieldBlockIndexArr[0]].text.includes('假设上面的 1–2 成立：'));

    // Replay identical v1 -> 100% idempotent skip
    const replayV1 = copy(planV1);
    replayV1.requestId = 'req-parent-overview-v1-replay';
    const resReplay = copy(await Prep.apply(h.owner, replayV1, Prep.preview(h.owner, replayV1)));
    assert.deepEqual(resReplay.skippedProofTreeIds, ['PROP_OUTLINE']);
    assert.deepEqual(resReplay.parentOverviewWrittenIds || [], []);
    assert.deepEqual(resReplay.parentOverviewUpdatedIds || [], []);

    // Round 2: refine parent overview AND pink leaves simultaneously using fingerprints -> MUST NOT block by skipByNonEmpty!
    const ov2Text = '> <b>已知</b>\n> - 设 $X$ 紧 Hausdorff，$C(X)$ 为连续函数代数。\n>\n> <b>目标</b>　证明 $\\tau$ 为同胚。\n>\n> <b>思路</b>　依次证明以下 2 点：\n> 1. 满射；\n> 2. 单射。\n\n假设上面的 1–2 成立：由 [同胚判定](marginnote4app://note/BASE_HOMEO) 得 $\\tau$ 为同胚。';
    const planV2 = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'req-parent-overview-v2',
      indexSources: ['main'],
      scopedCleanups: [],
      newClassifications: [],
      newLeafShells: [],
      proofTrees: [{
        targetRef: 'PROP_OUTLINE',
        mode: 'full',
        replaceExistingPinkSteps: true,
        pinkSyncMode: 'in-place',
        legacyStepFingerprints: [
          Prep.computePinkStepFingerprint('值域为满射', ['精调满射正文。']),
          Prep.computePinkStepFingerprint('映射为单射', ['精调单射正文。'])
        ],
        parentOverviewParagraph: ov2Text,
        legacyParentOverviewFingerprint: Prep.computePinkStepFingerprint('', [ov1Text]),
        steps: [
          { title: '值域为满射', paragraphs: ['第二轮精调满射正文。'] },
          { title: '映射为单射', paragraphs: ['第二轮精调单射正文。'] }
        ]
      }]
    };
    const prep2 = Prep.preview(h.owner, planV2);
    assert.equal(prep2.stats.parentOverviewUpdateCount, 1);
    assert.equal(prep2.stats.pinkInPlaceTreeCount, 1);
    assert.ok(Prep.describe(prep2).includes('血统原地更新 1 张'));
    const res2 = copy(await Prep.apply(h.owner, planV2, prep2));
    assert.deepEqual(res2.parentOverviewUpdatedIds, ['PROP_OUTLINE']);
    assert.deepEqual(res2.updatedProofNodeIds, ['OV_PINK_1', 'OV_PINK_2']);
    assert.equal(step2.comments[0].text, '第二轮精调单射正文。');
    const fAfter2 = T.findFieldObjectByNormalizedName(target, '证明');
    assert.equal(fAfter2.excludingFieldBlockIndexArr.length, 1);
    assert.ok(target.comments[fAfter2.excludingFieldBlockIndexArr[0]].text.includes('第二轮') === false && target.comments[fAfter2.excludingFieldBlockIndexArr[0]].text.includes('BASE_HOMEO'));

    // Round 3: simulate user manually editing parent proof -> fingerprint mismatch MUST strictly protect parent & skip!
    target.comments[fAfter2.excludingFieldBlockIndexArr[0]].text = '用户手工补充了自己的完整证明笔记';
    const planV3 = copy(planV2);
    planV3.requestId = 'req-parent-overview-v3-protected';
    planV3.proofTrees[0].legacyParentOverviewFingerprint = Prep.computePinkStepFingerprint('', [ov2Text]);
    planV3.proofTrees[0].parentOverviewParagraph = ov1Text;
    const prep3 = Prep.preview(h.owner, planV3);
    assert.equal(prep3.stats.parentOverviewSkippedCount, 1);
    const res3 = copy(await Prep.apply(h.owner, planV3, prep3));
    assert.deepEqual(res3.parentOverviewSkippedIds, ['PROP_OUTLINE']);
    assert.deepEqual(res3.skippedProofTreeIds, ['PROP_OUTLINE']);
    assert.ok(target.comments[fAfter2.excludingFieldBlockIndexArr[0]].text.includes('用户手工补充了自己的完整证明笔记'));
  }

  // Coexisting protected manual pink card MUST NOT break idempotent replay under in-place OR partial-unchanged replace
  {
    const h = createHarness();
    const Prep = h.ctx.KnowledgeBaseChapterPrep;
    const deletedIds = [];
    const origDb = h.ctx.Database;
    const origShared = origDb.sharedInstance.bind(origDb);
    h.ctx.Database = Object.assign({}, origDb, {
      sharedInstance: () => Object.assign({}, origShared(), {
        deleteBookNote(nid) { origShared().deleteBookNote(nid); deletedIds.push(String(nid)); }
      })
    });

    const target = h.nodes.get('PROP_OUTLINE');
    const protManual = h.makeNode('PROT_MANUAL', '手工保留卡', 3, false);
    protManual.comments.push({ type: 'markdownComment', text: '用户手工补充，不在旧指纹内', markdown: true });
    const ai0 = h.makeNode('AI_STEP_0', '线性性步骤', 3, false);
    ai0.comments.push({ type: 'markdownComment', text: '旧线性性正文，本轮保持不变。', markdown: true });
    const ai1 = h.makeNode('AI_STEP_1', '乘积同态步骤', 3, false);
    ai1.comments.push({ type: 'markdownComment', text: '旧压缩版乘积证明。', markdown: true });
    target.addChild(protManual);
    target.addChild(ai0);
    target.addChild(ai1);

    const fp0 = Prep.computePinkStepFingerprint('线性性步骤', ['旧线性性正文，本轮保持不变。']);
    const fp1 = Prep.computePinkStepFingerprint('乘积同态步骤', ['旧压缩版乘积证明。']);

    // 1) in-place update + idempotent replay despite coexisting PROT_MANUAL
    const inPlacePlan = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'req-coexist-inplace-1',
      indexSources: ['main'],
      scopedCleanups: [],
      newClassifications: [],
      newLeafShells: [],
      proofTrees: [{
        targetRef: 'PROP_OUTLINE',
        mode: 'full',
        replaceExistingPinkSteps: true,
        pinkSyncMode: 'in-place',
        legacyStepFingerprints: [fp0, fp1],
        steps: [
          { title: '线性性步骤', paragraphs: ['旧线性性正文，本轮保持不变。'] },
          { title: '乘积同态步骤', paragraphs: ['微调后单卡乘积证明。'] }
        ]
      }]
    };
    const resIn1 = copy(await Prep.apply(h.owner, inPlacePlan, Prep.preview(h.owner, inPlacePlan)));
    assert.deepEqual(resIn1.updatedProofNodeIds, ['AI_STEP_0', 'AI_STEP_1']);
    assert.equal(deletedIds.length, 0);
    assert.equal(protManual.parentNote.noteId, 'PROP_OUTLINE');

    const inPlaceReplay = copy(inPlacePlan);
    inPlaceReplay.requestId = 'req-coexist-inplace-replay';
    const prepInReplay = Prep.preview(h.owner, inPlaceReplay);
    assert.equal(prepInReplay.stats.pinkInPlaceTreeCount, 0);
    const resInReplay = copy(await Prep.apply(h.owner, inPlaceReplay, prepInReplay));
    assert.deepEqual(resInReplay.skippedProofTreeIds, ['PROP_OUTLINE']);
    assert.deepEqual(resInReplay.updatedProofNodeIds || [], []);

    // 2) auto partial-unchanged structural replace (steps[0] unchanged, steps[1] split into grouping + 2 children)
    // followed by replay MUST skip idempotently without duplicating children or deleting steps[0]!
    const fp1Updated = Prep.computePinkStepFingerprint('乘积同态步骤', ['微调后单卡乘积证明。']);
    const replacePlan = {
      schema: 'mnkb.chapter-prep.v1',
      requestId: 'req-coexist-replace-1',
      indexSources: ['main'],
      scopedCleanups: [],
      newClassifications: [],
      newLeafShells: [],
      proofTrees: [{
        targetRef: 'PROP_OUTLINE',
        mode: 'full',
        replaceExistingPinkSteps: true,
        pinkSyncMode: 'auto',
        legacyStepFingerprints: [fp0, fp1Updated],
        steps: [
          { title: '线性性步骤', paragraphs: ['旧线性性正文，本轮保持不变。'] },
          {
            title: '乘积同态步骤',
            paragraphs: ['分组总纲说明。'],
            children: [
              { title: '构造嵌套围道并拆项', paragraphs: ['第一子步推导。'] },
              { title: '计算内层积分', paragraphs: ['第二子步推导。'] }
            ]
          }
        ]
      }]
    };
    const prepRep1 = Prep.preview(h.owner, replacePlan);
    assert.equal(prepRep1.stats.pinkVerifiedReplaceTreeCount, 1);
    assert.equal(prepRep1.stats.pinkVerifiedReplaceDeleteCount, 2);
    const resRep1 = copy(await Prep.apply(h.owner, replacePlan, prepRep1));
    assert.deepEqual(resRep1.replacedPinkProofNodeIds, ['AI_STEP_0', 'AI_STEP_1']);
    assert.equal(resRep1.createdProofNodeIds.length, 4);
    assert.deepEqual(deletedIds, ['AI_STEP_0', 'AI_STEP_1']);
    assert.ok(target.childNotes.some(c => c.noteId === 'PROT_MANUAL'));

    const replaceReplay = copy(replacePlan);
    replaceReplay.requestId = 'req-coexist-replace-replay';
    const prepRepReplay = Prep.preview(h.owner, replaceReplay);
    assert.equal(prepRepReplay.stats.pinkVerifiedReplaceTreeCount, 0);
    assert.equal(prepRepReplay.stats.pinkInPlaceTreeCount, 0);
    const resRepReplay = copy(await Prep.apply(h.owner, replaceReplay, prepRepReplay));
    assert.deepEqual(resRepReplay.skippedProofTreeIds, ['PROP_OUTLINE']);
    assert.deepEqual(resRepReplay.createdProofNodeIds || [], []);
    assert.equal(deletedIds.length, 2, 'replay must perform zero extra deletions or duplications');
    assert.equal(target.childNotes.length, 3, 'PROT_MANUAL + steps[0] + steps[1] grouping');
  }

  console.log('chapter-prep-proof-trees-regression ok');
})().catch(err => {
  console.error(err);
  process.exit(1);
});
