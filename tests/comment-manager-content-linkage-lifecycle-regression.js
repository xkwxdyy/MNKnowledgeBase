'use strict';

const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const KnowledgeBaseCommentMove = require(resolveRuntimePath('KnowledgeBaseCommentMove.js', root));

function readScript(name) {
  return fs.readFileSync(resolveRuntimePath(`scripts/comment-manager/${name}`, root), 'utf8');
}

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...names) => names.forEach((n) => set.add(n)),
    remove: (...names) => names.forEach((n) => set.delete(n)),
    contains: (name) => set.has(name),
    toggle(name, force) {
      const next = force === undefined ? !set.has(name) : Boolean(force);
      if (next) set.add(name); else set.delete(name);
      return next;
    },
    toArray: () => Array.from(set),
  };
}

// 1. Contextual Smart Actions & Drawer Capability Badges
{
  const badges = new Map();
  ['updateLink', 'convertInline', 'mergeInline', 'mergeText'].forEach((key) => {
    badges.set(key, {
      hidden: true,
      textContent: '',
      classList: makeClassList(),
    });
  });

  const dom = {
    updateLinkBtn: { disabled: false },
    ctxMergeTextBtn: { hidden: true, disabled: true },
    ctxMergeInlineBtn: { hidden: true, disabled: true },
    ctxConvertInlineBtn: { hidden: true, disabled: true },
    ctxUpdateLinkBtn: { hidden: true, disabled: true },
    contextualActionGroup: { hidden: true },
    selectionToolsPanel: {
      querySelector(selector) {
        const match = selector.match(/data-capability-for="([^"]+)"/);
        return match ? badges.get(match[1]) || null : null;
      },
    },
  };

  const comments = [
    { index: 0, type: 'textComment', text: '第一段文本' },
    { index: 1, type: 'textComment', text: '第二段文本' },
    { index: 2, type: 'linkComment', linkedNoteUrl: 'marginnote4app://note/NOTE_A', text: 'marginnote4app://note/NOTE_A' },
    { index: 3, type: 'drawingComment', text: '' },
  ];

  const state = {
    comments,
    selectedIndices: new Set(),
    moveMode: false,
  };

  const ctx = vm.createContext({
    document: { activeElement: null },
    dom,
    state,
    getUniqueSortedIndices: (set) => Array.from(set).sort((a, b) => a - b),
    getCommentByIndex: (idx) => comments.find((c) => c.index === idx) || null,
    extractMarginNoteNoteId: (raw) => {
      const m = String(raw || '').match(/marginnote4app:\/\/note\/([A-Za-z0-9_-]+)/);
      return m ? m[1] : '';
    },
    getTextMergeUnsupportedComments: (indices) => indices.filter((idx) => {
      const c = comments.find((item) => item.index === idx);
      return !c || c.type !== 'textComment';
    }),
    getInlineMergeUnsupportedComments: (indices) => indices.filter((idx) => {
      const c = comments.find((item) => item.index === idx);
      return !c || (c.type !== 'textComment' && c.type !== 'linkComment');
    }),
  });

  vm.runInContext(readScript('interactions.js'), ctx);

  // 0 selected
  ctx.evaluateSelectionCapabilities(null, false);
  assert.strictEqual(dom.contextualActionGroup.hidden, true);
  assert.strictEqual(dom.updateLinkBtn.disabled, true);
  assert.strictEqual(badges.get('mergeText').hidden, true);

  // 1 pure link selected (#2)
  state.selectedIndices = new Set([2]);
  ctx.evaluateSelectionCapabilities({ contiguous: true, indices: [2] }, false);
  assert.strictEqual(dom.contextualActionGroup.hidden, false);
  assert.strictEqual(dom.ctxUpdateLinkBtn.hidden, false);
  assert.strictEqual(dom.ctxConvertInlineBtn.hidden, false);
  assert.strictEqual(dom.ctxMergeTextBtn.hidden, true);
  assert.strictEqual(dom.ctxMergeInlineBtn.hidden, true);
  assert.strictEqual(badges.get('updateLink').textContent, '就绪');
  assert.strictEqual(badges.get('convertInline').textContent, '就绪');
  assert.strictEqual(badges.get('mergeInline').textContent, '需≥2条');

  // 2 non-contiguous text/link comments (#0, #2)
  state.selectedIndices = new Set([0, 2]);
  ctx.evaluateSelectionCapabilities({ contiguous: false, indices: [0, 2] }, false);
  assert.strictEqual(dom.contextualActionGroup.hidden, true);
  assert.strictEqual(badges.get('mergeInline').textContent, '需连续');
  assert.strictEqual(badges.get('mergeText').textContent, '需连续');

  // 2 contiguous text comments (#0, #1)
  state.selectedIndices = new Set([0, 1]);
  ctx.evaluateSelectionCapabilities({ contiguous: true, indices: [0, 1] }, false);
  assert.strictEqual(dom.contextualActionGroup.hidden, false);
  assert.strictEqual(dom.ctxMergeTextBtn.hidden, false);
  assert.strictEqual(dom.ctxMergeInlineBtn.hidden, false);
  assert.strictEqual(badges.get('mergeText').textContent, '就绪');
  assert.strictEqual(badges.get('mergeInline').textContent, '就绪');

  // 2 contiguous mixed text + link (#1, #2) -> inline merge ready, text merge blocked
  state.selectedIndices = new Set([1, 2]);
  ctx.evaluateSelectionCapabilities({ contiguous: true, indices: [1, 2] }, false);
  assert.strictEqual(dom.ctxMergeInlineBtn.hidden, false);
  assert.strictEqual(dom.ctxMergeTextBtn.hidden, true);
  assert.strictEqual(badges.get('mergeInline').textContent, '就绪');
  assert.strictEqual(badges.get('mergeText').textContent, '仅限文本');
}

// 2. Inline Merge Auto-Pair + Text Merge Live Separator Sync
{
  const materialNodes = [];
  const textMaterialNodes = [];
  const separatorButtons = ['space', 'comma', 'newline'].map((kind) => ({
    dataset: { separatorKind: kind },
    classList: makeClassList(kind === 'space' ? ['active'] : []),
  }));
  const toasts = [];

  const dom = {
    mergeMaterialList: {
      innerHTML: '',
      querySelectorAll: () => materialNodes,
    },
    mergeBuilderText: { value: '' },
    mergeBuilderLink: { value: '' },
    mergeCookingText: {
      value: '',
      focus() {},
      setSelectionRange() {},
    },
    mergeInlineConfirmBtn: { disabled: true },
    mergeInlinePreviewDetails: { open: true },
    mergeInlinePreviewBody: { innerHTML: '' },
    mergeInlineModal: { classList: makeClassList() },
    textMergeMaterialList: {
      innerHTML: '',
      querySelectorAll: () => textMaterialNodes,
    },
    textMergeSeparatorGroup: {
      querySelectorAll: () => separatorButtons,
    },
    textMergeCustomSeparator: { value: '' },
    textMergeCookingText: {
      value: '',
      selectionStart: 0,
      selectionEnd: 0,
      focus() {},
      setSelectionRange() {},
    },
    mergeTextConfirmBtn: { disabled: true },
    mergeTextPreviewDetails: { open: true },
    mergeTextPreviewBody: { innerHTML: '' },
    mergeTextModal: { classList: makeClassList() },
  };

  const comments = [
    { index: 0, type: 'textComment', text: '柯西收敛准则' },
    { index: 1, type: 'linkComment', linkedNoteTitle: '柯西卡片', linkedNoteUrl: 'marginnote4app://note/CAUCHY1', text: 'marginnote4app://note/CAUCHY1' },
    { index: 2, type: 'linkComment', linkedNoteTitle: '补充引理', linkedNoteUrl: 'marginnote4app://note/LEMMA2', text: 'marginnote4app://note/LEMMA2' },
    { index: 3, type: 'textComment', text: '条件甲' },
    { index: 4, type: 'textComment', text: '条件乙' },
  ];

  const state = {
    noteId: 'NOTE_ROOT',
    comments,
    selectedIndices: new Set([0, 1, 2]),
    compactPanel: '',
  };

  const mergeCtx = vm.createContext({
    dom,
    state,
    commentLookupByIndex: new Map(comments.map((c) => [c.index, c])),
    requireNoteId: () => state.noteId,
    escapeHtml: (s) => String(s || ''),
    renderMarkdownPreview: (md) => `<p>${md}</p>`,
    showToast: (msg) => toasts.push(msg),
    showManagedModal() {},
    hideManagedModal() {},
    notifyCommentInteractionSettled() {},
    extractMarginNoteNoteId: (raw) => {
      const m = String(raw || '').match(/marginnote4app:\/\/note\/([A-Za-z0-9_-]+)/);
      return m ? m[1] : '';
    },
    extractMarkdownLinkTokens: () => [],
    escapeMarkdownLinkText: (s) => String(s || ''),
    formatMarkdownLinkDestination: (s) => String(s || ''),
    getCommentByIndex: (idx) => comments.find((c) => c.index === idx) || null,
    normalizeCommentIndex: (idx) => Number(idx),
    getSelectedContiguousBlock: () => {
      const arr = Array.from(state.selectedIndices).sort((a, b) => a - b);
      return { contiguous: true, indices: arr, startPos: arr[0], endPos: arr[arr.length - 1] };
    },
  });

  vm.runInContext(readScript('actions-merge.js'), mergeCtx);
  vm.runInContext(readScript('actions-text-merge.js'), mergeCtx);

  // Setup mock material nodes for inline merge
  [0, 1, 2].forEach((i) => {
    materialNodes.push({
      dataset: { materialIndex: String(i) },
      classList: makeClassList(),
      querySelector: () => null,
      appendChild() {},
    });
  });

  mergeCtx.openInlineMergeModal();
  mergeCtx.autoPairInlineMergeMaterials();
  assert.strictEqual(
    dom.mergeCookingText.value,
    '[柯西收敛准则](marginnote4app://note/CAUCHY1)\n- [补充引理](marginnote4app://note/LEMMA2)',
    'autoPairInlineMergeMaterials pairs adjacent text+link and bullets trailing standalone link',
  );
  assert.strictEqual(dom.mergeInlineConfirmBtn.disabled, false);
  assert.ok(dom.mergeInlinePreviewBody.innerHTML.includes('CAUCHY1'), 'live inline merge preview renders markdown');
  assert.ok(materialNodes.every((node) => node.classList.contains('is-used')), 'all paired materials marked is-used');

  // Text merge live separator sync vs manual edit protection
  state.selectedIndices = new Set([3, 4]);
  [0, 1].forEach((i) => {
    textMaterialNodes.push({
      dataset: { textMaterialIndex: String(i) },
      classList: makeClassList(),
      querySelector: () => null,
      appendChild() {},
    });
  });

  mergeCtx.openTextMergeModal();
  assert.strictEqual(dom.textMergeCookingText.value, '条件甲 条件乙');
  mergeCtx.setTextMergeSeparator('comma');
  assert.strictEqual(dom.textMergeCookingText.value, '条件甲，条件乙', 'switching preset separator auto-rebuilds untouched draft');

  dom.textMergeCustomSeparator.value = ' => ';
  mergeCtx.handleTextMergeCustomSeparatorInput();
  assert.strictEqual(dom.textMergeCookingText.value, '条件甲 => 条件乙', 'typing custom separator auto-rebuilds untouched draft');

  // User manually edits textarea -> changing separator must NOT clobber manual edits
  dom.textMergeCookingText.value = '手动改写：条件甲与条件乙';
  dom.textMergeCustomSeparator.value = '';
  mergeCtx.setTextMergeSeparator('newline');
  assert.strictEqual(dom.textMergeCookingText.value, '手动改写：条件甲与条件乙', 'manual edits are never overwritten by separator switch');
}

// 3. Move Mode No-Op Insertion Point Suppression
{
  const state = {
    comments: Array.from({ length: 5 }, (_, index) => ({ index, type: 'textComment', text: `C${index}` })),
    selectedIndices: new Set([1, 2]),
  };
  const moveCtx = vm.createContext({
    KnowledgeBaseCommentMove,
    state,
    dom: {},
    insertPointNodes: [],
    escapeHtml: (s) => String(s || ''),
    describeCommentLanding: (t) => `landing-${t}`,
    document: {
      createElement() {
        const attrs = new Map();
        return {
          className: '',
          dataset: {},
          innerHTML: '',
          classList: makeClassList(),
          setAttribute: (k, v) => attrs.set(k, v),
          getAttribute: (k) => attrs.get(k),
        };
      },
    },
  });
  vm.runInContext(readScript('actions-move.js'), moveCtx);

  const activeTop = moveCtx.createInsertPoint(0, '摘录', '置顶');
  const noopBeforeFirst = moveCtx.createInsertPoint(1, '摘录', null);
  const noopInside = moveCtx.createInsertPoint(2, '摘录', null);
  const noopAfterLast = moveCtx.createInsertPoint(3, '摘录', null);
  const activeBottom = moveCtx.createInsertPoint(5, '摘录', '置底');

  assert.strictEqual(activeTop.classList.contains('is-noop'), false);
  assert.strictEqual(noopBeforeFirst.classList.contains('is-noop'), true);
  assert.strictEqual(noopBeforeFirst.getAttribute('aria-hidden'), 'true');
  assert.strictEqual(noopInside.classList.contains('is-noop'), true);
  assert.strictEqual(noopAfterLast.classList.contains('is-noop'), true);
  assert.strictEqual(activeBottom.classList.contains('is-noop'), false);
}

// 4. Content-Click Linkages & Lifecycle Hygiene
{
  const locateCalls = [];
  const editModalCalls = [];
  const mediaModalCalls = [];
  let selectedFieldCalls = 0;

  const commentsList = {
    contains: () => true,
  };
  const state = {
    noteId: 'N_MAIN',
    comments: [
      { index: 0, type: 'linkComment', text: 'link' },
      { index: 1, type: 'markdownComment', text: 'md' },
      { index: 2, type: 'drawingComment', text: '' },
    ],
    fields: [{ name: '证明', index: 10, uid: 'field-10', comments: [{ index: 0 }, { index: 1 }] }],
    selectedIndices: new Set(),
    selectionMode: 'manual',
    selectionAnchor: null,
    moveMode: false,
    pendingMutations: new Map(),
    isCommentsRendering: false,
    lastPreviewTextSelection: { text: '缓存的预览选区文本', at: Date.now() },
  };

  const listCtx = vm.createContext({
    window: {},
    document: {
      activeElement: null,
      getSelection: () => ({ toString: () => '' }),
    },
    dom: {
      commentsList,
      editLinkModal: { contains: () => false },
    },
    state,
    fieldHeaderClickTimer: null,
    fieldLookupById: new Map([['field-10', state.fields[0]]]),
    htmlMDGroupLookupById: new Map(),
    htmlMDGroupCollapsedIds: new Set(),
    locateLinkedCard: (noteId, opts) => locateCalls.push({ noteId, floatWindow: !!opts.floatWindow, title: opts.title }),
    showEditLinkModal: (cIdx, lIdx, text, url) => editModalCalls.push({ cIdx, lIdx, text, url }),
    openMediaPreviewModal: (cIdx, mIdx) => mediaModalCalls.push({ cIdx, mIdx }),
    copyCommentText() {},
    pinCommentText() {},
    selectFieldComments: () => { selectedFieldCalls += 1; },
    toggleSelection: (idx) => {
      if (state.selectedIndices.has(idx)) state.selectedIndices.delete(idx);
      else state.selectedIndices.add(idx);
    },
    getVisibleCommentIndices: () => [0, 1, 2],
    updateUI() {},
    handleWorkspaceListClick: () => false,
  });

  vm.runInContext(readScript('events-list.js'), listCtx);
  vm.runInContext(readScript('actions-edit.js'), listCtx);
  listCtx.showEditLinkModal = (cIdx, lIdx, text, url) => editModalCalls.push({ cIdx, lIdx, text, url });

  function fakeTarget(matchesMap, cardIndex = 0) {
    const card = {
      dataset: { index: String(cardIndex) },
      contains: () => true,
      querySelector: () => null,
    };
    return {
      dataset: matchesMap.selfDataset || {},
      closest(selector) {
        if (selector === '.comment-card') return matchesMap['.comment-card'] === false ? null : card;
        for (const [key, val] of Object.entries(matchesMap)) {
          if (selector === key || selector.split(',').map((s) => s.trim()).includes(key)) {
            return val;
          }
        }
        return null;
      },
    };
  }

  // 4a. Clicking .link-target locates in main mindmap; Alt+click locates in float window
  const linkTargetNode = { dataset: { noteId: 'TARGET_1', linkedTitle: '目标一' } };
  listCtx.handleCommentsListClick({
    target: fakeTarget({ '.link-target': linkTargetNode }, 0),
    altKey: false,
    preventDefault() {},
    stopPropagation() {},
  });
  listCtx.handleCommentsListClick({
    target: fakeTarget({ '.link-target': linkTargetNode }, 0),
    altKey: true,
    preventDefault() {},
    stopPropagation() {},
  });
  assert.deepStrictEqual(locateCalls, [
    { noteId: 'TARGET_1', floatWindow: false, title: '目标一' },
    { noteId: 'TARGET_1', floatWindow: true, title: '目标一' },
  ]);

  // 4b. Clicking external .link-subitem (without noteId) opens edit modal directly
  const externalSubitem = {
    dataset: {
      noteId: '',
      commentIndex: '1',
      linkIndex: '0',
      displayText: encodeURIComponent('参考资料'),
      linkUrl: encodeURIComponent('https://example.com/ref'),
    },
  };
  listCtx.handleCommentsListClick({
    target: fakeTarget({ '.link-subitem': externalSubitem }, 1),
    preventDefault() {},
    stopPropagation() {},
  });
  assert.deepStrictEqual(editModalCalls, [
    { cIdx: 1, lIdx: 0, text: '参考资料', url: 'https://example.com/ref' },
  ]);

  // 4c. Clicking .thumbnail toggles card selection without opening lightbox; .media-open-preview-btn opens lightbox
  const thumbNode = { dataset: { mediaIndex: '1' } };
  listCtx.handleCommentsListClick({
    target: fakeTarget({ '.thumbnail': thumbNode }, 2),
    preventDefault() {},
    stopPropagation() {},
  });
  assert.strictEqual(mediaModalCalls.length, 0, 'clicking .thumbnail must not open media preview modal');
  assert.deepStrictEqual(Array.from(state.selectedIndices), [2], 'clicking .thumbnail selects the comment card');
  state.selectedIndices.clear();
  state.selectionAnchor = null;

  const previewOpenBtn = { dataset: { index: '2' } };
  listCtx.handleCommentsListClick({
    target: fakeTarget({ '.media-open-preview-btn': previewOpenBtn }, 2),
    preventDefault() {},
    stopPropagation() {},
  });
  assert.deepStrictEqual(mediaModalCalls, [{ cIdx: 2, mIdx: 0 }], '.media-open-preview-btn opens media preview modal');

  // 4d. Clicking .field-count selects field children immediately in 1 click
  const fieldHeaderNode = { dataset: { fieldId: 'field-10' } };
  listCtx.handleCommentsListClick({
    target: fakeTarget({ '.field-header': fieldHeaderNode, '.field-count': {}, '.comment-card': false }),
    preventDefault() {},
    stopPropagation() {},
  });
  assert.strictEqual(selectedFieldCalls, 1);

  // 4e. Whole-card click (.comment-preview & .comment-header) toggles selection & Shift-clicks range, unless dragging text
  let simulatedSelectionText = '选中的公式与文本';
  listCtx.window.getSelection = () => ({
    isCollapsed: simulatedSelectionText.length === 0,
    toString: () => simulatedSelectionText,
  });
  listCtx.handleCommentsListClick({
    target: fakeTarget({ '.comment-preview': {} }, 0),
    preventDefault() {},
    stopPropagation() {},
  });
  assert.strictEqual(state.selectedIndices.size, 0, 'active text drag selection must not toggle card selection');

  simulatedSelectionText = '';
  listCtx.handleCommentsListClick({
    target: fakeTarget({ '.comment-preview': {} }, 0),
    shiftKey: false,
    preventDefault() {},
    stopPropagation() {},
  });
  assert.deepStrictEqual(Array.from(state.selectedIndices), [0], 'clicking .comment-preview selects card');

  listCtx.handleCommentsListClick({
    target: fakeTarget({ '.comment-preview': {} }, 2),
    shiftKey: true,
    preventDefault() {},
    stopPropagation() {},
  });
  assert.deepStrictEqual(Array.from(state.selectedIndices).sort(), [0, 1, 2], 'Shift-clicking .comment-preview selects range');

  // 4f. Cached .comment-preview text selection feeds #useSelectionBtn inside #editLinkModal
  assert.deepStrictEqual({ ...listCtx.getCurrentSelectionSnapshot() }, {
    text: '缓存的预览选区文本',
    source: 'textview',
  });
}

console.log('comment manager content linkage and lifecycle regression ok');
