'use strict';
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict');
const root = process.env.MNKB_TEST_ROOT || path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'utils.js'), 'utf8');

function section(a, b) {
  const start = source.indexOf(a), end = source.indexOf(b, start);
  assert(start >= 0 && end > start, `missing ${a}`);
  return source.slice(start, end);
}

const methods =
  section('  static async confirmSingleDefinitionTemplateCreation(', '  static getTemplateChainBaseTitle(') +
  section('  static createClassificationNoteAsChildNote(', '  static getDefaultClassificationTitleContent(') +
  section('  static normalizeTitleSpaces(', '  /**\n   * 修改标题');

function parseMockTitle(note) {
  const t = String(note && (note.noteTitle || note.title) || '');
  const cls = t.match(/^“(.+)”相关(定义|命题|例子|反例|思想方法|问题)$/);
  if (cls) return { content: cls[1], type: cls[2] };
  return { content: t, type: note && note.acceptType || '命题' };
}

function createHarness(options = {}) {
  const calls = [], config = { lastClassificationNoteId: null };
  let seq = 0, seenLabels = null;
  function makeNote(id, kind, title, parent) {
    const n = {
      noteId: id,
      kind,
      noteTitle: title,
      notebookId: 'study',
      childNotes: [],
      parentNote: null,
      acceptType: '命题',
      indexInBrotherNotes: 0,
      focusInMindMap() { calls.push(['focus', id]); },
      addChild(c) {
        const target = c.note || c;
        if (target.parentNote) target.parentNote.childNotes = target.parentNote.childNotes.filter(x => x !== target);
        target.parentNote = this;
        this.childNotes.push(target);
        calls.push(['attach', this.noteId, target.noteId]);
      },
      moveTo(idx) { calls.push(['moveTo', this.noteId, idx]); }
    };
    Object.defineProperty(n, 'title', { get() { return this.noteTitle; } });
    Object.defineProperty(n, 'note', { get() { return this; } });
    if (parent) parent.addChild(n);
    return n;
  }

  const rootDef = makeNote('def-op', '定义', '【定义 >> 赋范空间 X, Y】; 有界线性算子; T∈B(X, Y)');
  const colonCls = makeNote('cls-suff', '归类', '“赋范空间 X 到 Y 的有界线性算子 T∈B(X, Y) 的判定：充分条件”相关命题', rootDef);
  calls.length = 0;

  const utils = new Proxy({
    beginPersistentDiagnosticSession: () => ({}),
    getActivePersistentDiagnosticSession: () => null,
    finishPersistentDiagnosticSession: (_, status, data) => calls.push(['finish', status, data && data.reason])
  }, { get: (t, k) => k in t ? t[k] : () => {} });

  const context = {
    console,
    KnowledgeBaseUtils: utils,
    KnowledgeBaseConfig: { config, getConfig: () => 0 },
    KnowledgeBaseIndexer: { addToIncrementalIndex: n => calls.push(['index', n.noteId, n.noteTitle]) },
    MNUtil: {
      currentNotebookId: 'study',
      copy() {},
      showHUD: m => calls.push(['hud', String(m)]),
      async userInput(_title, _msg, labels, opts) {
        seenLabels = Array.from(labels);
        return options.input !== undefined ? options.input : { button: 5, input: opts.default };
      },
      async userSelect() { return 0; }
    },
    MNNote: {
      clone() {
        const n = makeNote('cloned-' + (++seq), '归类', '');
        calls.push(['clone', n.noteId]);
        return n;
      }
    }
  };
  vm.createContext(context);
  vm.runInContext('this.T = class T {' + methods + '}', context);
  const T = context.T;
  Object.assign(T, {
    types: { 归类: { templateNoteId: 'tpl-cls' } },
    normalizeMathOperatorTitleSpacing: x => x,
    getNoteType: n => n && n.kind,
    parseNoteTitle: parseMockTitle,
    getTypeFromInputText: () => '',
    getAddTemplateDefaultTitle: n => parseMockTitle(n).content,
    requireConfiguredReference: x => x,
    runUndoGroupingWithoutGlobalDBRefresh(fn, trigger) {
      calls.push(['undo']);
      const result = fn();
      if (trigger.finalRefreshAfterDBChanged) calls.push(['host-refresh']);
      return result;
    },
    linkParentNote: n => calls.push(['link', n.noteId]),
    refreshTemplateCreationNotes() { assert.fail('legacy post-commit refresh'); },
    refreshCreatedTemplateNotesForFocus() { assert.fail('legacy post-focus refresh'); },
    scheduleTemplateCreationSearchRefresh() {},
    focusCreatedTemplateNote: n => calls.push(['focus-created', n.noteId])
  });

  return { T, rootDef, colonCls, makeNote, calls, getLabels: () => seenLabels };
}

(async () => {
  // 1. Default button 5 on '：充分条件' extracts common prefix parent + creates '：等价刻画/充要条件' sibling
  {
    const h = createHarness();
    const createdSibling = await h.T.addTemplate(h.colonCls);
    assert.equal(h.getLabels().length, 6);
    assert.deepEqual(h.calls.filter(call => ['undo', 'host-refresh', 'focus-created'].includes(call[0])),
      [['undo'], ['host-refresh'], ['focus-created', createdSibling.noteId]]);
    assert.equal(h.getLabels()[5], '提取冒号前公共前缀建父归类并建同级分支');
    const commonParent = h.colonCls.parentNote;
    assert.notEqual(commonParent, h.rootDef);
    assert.equal(commonParent.parentNote, h.rootDef);
    assert.equal(commonParent.noteTitle, '“赋范空间 X 到 Y 的有界线性算子 T∈B(X, Y) 的判定”相关命题');
    assert.equal(createdSibling.parentNote, commonParent);
    assert.equal(createdSibling.noteTitle, '“赋范空间 X 到 Y 的有界线性算子 T∈B(X, Y) 的判定：等价刻画/充要条件”相关命题');
  }

  // 2. When parent is ALREADY the extracted common prefix, button 5 reuses parent without creating a second parent
  {
    const h = createHarness({ input: { button: 5, input: '范数估计判据' } });
    const existingCommon = h.makeNote('common-parent', '归类', '“赋范空间 X 到 Y 的有界线性算子 T∈B(X, Y) 的判定”相关命题', h.rootDef);
    existingCommon.addChild(h.colonCls);
    h.calls.length = 0;
    const createdSibling = await h.T.addTemplate(h.colonCls);
    assert.equal(createdSibling.parentNote, existingCommon);
    assert.equal(h.colonCls.parentNote, existingCommon);
    assert.equal(createdSibling.noteTitle, '“赋范空间 X 到 Y 的有界线性算子 T∈B(X, Y) 的判定：范数估计判据”相关命题');
    assert.equal(h.calls.filter(c => c[0] === 'clone').length, 1, 'Only the new sibling classification should be cloned');
  }

  console.log('AddTemplate colon split-and-branch (option 5): all scenarios passed');
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
