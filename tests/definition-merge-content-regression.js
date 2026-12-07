#!/usr/bin/env node
'use strict';

const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');
const mergeSource = fs.readFileSync(resolveRuntimePath('KnowledgeBaseMergeTransaction.js'), 'utf8');

function harness(options = {}) {
  const registry = new Map();
  const calls = { undoGroups: 0, hud: [], errors: [], preprocess: [], extractOptions: [], deletions: [], nativeMerges: [] };
  const context = {
    KnowledgeBaseProofMergeRecord: require(resolveRuntimePath('KnowledgeBaseProofMergeRecord.js')),
    console, Map, Set, WeakMap, Array, Object, String, Number, Boolean, RegExp, Date, Math, Promise,
    MNNote: { new(id) { return registry.get(String(id)); } },
    MNUtil: {
      getNoteById(id) { return registry.get(String(id)); },
      undoGrouping(block) { calls.undoGroups += 1; block(); },
      showHUD(message) { calls.hud.push(message); },
      copyJSON(error) { calls.errors.push(error); },
      log() {},
    },
    KnowledgeBaseUtils: { log() {}, emitRuntimeLog() {}, addErrorLog(error) { throw error; } },
    HtmlMarkdownUtils: { isHtmlMDComment() { return false; } },
  };
  context.global = context;
  context.globalThis = context;
  vm.createContext(context);
  const end = source.indexOf('\nclass KnowledgeBaseIndexer');
  assert.notEqual(end, -1);
  vm.runInContext(`${source.slice(0, end)}\nthis.Template = KnowledgeBaseTemplate;`, context);
  vm.runInContext(mergeSource, context);
  const Template = context.Template;
  // This suite exercises the actual legacy implementation; transaction routing has its own suite.
  Template.renewKnowledgeNotesInTransaction = Template.renewKnowledgeNotesLegacyInTransaction;
  const productionExtractComments = Template.extractComments;

  // These adapters model the host comments; the parser and merge algorithm stay production code.
  Template.getSafeComments = note => note.comments;
  Template.getSafeCommentType = comment => comment && comment.type;
  Template.getSafeCommentText = comment => comment && comment.text || '';
  Template.getNoteType = note => note.type;
  Template.extractComments = (note, indices, options) => {
    calls.extractOptions.push(options);
    const comments = indices.map(index => ({ ...note.comments[index] }));
    if (optionsForHarness.copyMissingComment) comments.pop();
    if (optionsForHarness.copyExtraComment) comments.push({ type: 'markdownComment', text: 'unknown extra content' });
    if (optionsForHarness.copyChangedComment) comments[0].text = 'corrupted copied content';
    const extracted = noteFactory(`EXTRACT-${calls.extractOptions.length}`, comments);
    if (optionsForHarness.copyUnexpectedChild) extracted.childNotes.push({ noteId: 'UNEXPECTED-CHILD' });
    if (optionsForHarness.copyExtraExcerpt) extracted.excerptText = 'unexpected copied main excerpt';
    if (optionsForHarness.copyBlankContainer || optionsForHarness.copyBlankConsumed) {
      extracted.isBlankNote = true;
      extracted.note = { ...extracted, excerptPic: { paint: 'BLANK-PLACEHOLDER', selLst: [] }, excerptText: '' };
      Object.defineProperty(extracted, 'excerptPic', { get: () => undefined });
      registry.set(extracted.noteId, extracted.note);
    }
    return extracted;
  };
  Template.cleanupExtractedContentLinks = () => {};
  Template.autoMoveNewContentToField = (target, fieldName) => {
    const content = target.comments.splice(target.pendingContentStart);
    if (fieldName === '摘录' || fieldName === '摘录区') {
      target.comments.unshift(...content);
      delete target.pendingContentStart;
      return;
    }
    const resolvedField = Template.resolveFieldName(fieldName, target.type);
    const fieldIndex = target.comments.findIndex(comment => comment.type === 'HtmlComment' &&
      Template.normalizeFieldName(comment.text) === resolvedField);
    assert.ok(fieldIndex >= 0, `fixture target must explicitly define ${resolvedField}`);
    let insertIndex = target.comments.findIndex((comment, index) => index > fieldIndex && comment.type === 'HtmlComment');
    if (insertIndex < 0) insertIndex = target.comments.length;
    target.comments.splice(insertIndex, 0, ...content);
    delete target.pendingContentStart;
  };

  const optionsForHarness = options;
  function noteFactory(id, comments) {
    const value = {
      noteId: id,
      type: '定义',
      noteTitle: `【定义】${id}`,
      noteURL: `marginnote4app://note/${id}`,
      comments: comments.map(comment => ({ ...comment })),
      childNotes: [],
      get MNComments() { return this.comments; },
      convertLinksToNewVersion() { calls.preprocess.push('convertLinksToNewVersion'); },
      cleanupBrokenLinks() { calls.preprocess.push('cleanupBrokenLinks'); },
      fixMergeProblematicLinks() { calls.preprocess.push('fixMergeProblematicLinks'); },
      removeCommentsByIndexArr(indices) {
        indices.slice().sort((left, right) => right - left).forEach(index => this.comments.splice(index, 1));
      },
      removeCommentByIndex(index) { this.comments.splice(index, 1); },
      replaceWithMarkdownComment(text, index) { this.comments[index] = { type: 'markdownComment', text }; },
      refresh() {},
      delete() {
        calls.deletions.push(this.noteId);
        this.deleted = true;
        registry.delete(this.noteId);
      },
      mergeInto(target) {
        calls.nativeMerges.push({ sourceId: this.noteId, targetId: target.noteId });
        const isCopy = this.noteId.startsWith('EXTRACT-');
        if ((isCopy && options.copyMergeNoop) || (!isCopy && options.mainMergeNoop)) return;
        target.pendingContentStart = target.comments.length;
        const native = this.note || this;
        if ((native.excerptText || native.excerptPic) && !(isCopy && options.copyBlankConsumed)) {
          target.comments.push({ type: 'LinkNote',
            noteid: this.noteId, text: native.excerptText || '', q_htext: native.excerptText, q_hpic: native.excerptPic,
            ...(this.isBlankNote ? { q_hblank: true } : {}) });
          this.groupNoteId = target.noteId;
          native.groupNoteId = target.noteId;
        } else {
          registry.delete(this.noteId);
        }
        target.comments.push(...this.comments.map(comment => ({ ...comment,
          ...(options.copyNativeProvenance && comment.type === 'TextNote' ? { noteid: this.noteId } : {}) })));
        if (isCopy && options.copyMergeMissingComment) target.comments.pop();
        if (isCopy && options.copyMergeChangesPrefix) target.comments[0].text = 'corrupted original target content';
        if (!isCopy && options.mainMergeDeletesBackend) registry.delete(this.noteId);
        this.merged = true;
      },
    };
    registry.set(id, value);
    return value;
  }
  return { calls, Template, note: noteFactory, registry, productionExtractComments };
}

function runFixture(prelude) {
  const runtime = harness();
  const target = runtime.note('TARGET', [{ type: 'HtmlComment', text: '核心总结' }]);
  const sourceNote = runtime.note('SOURCE', [
    ...prelude,
    { type: 'HtmlComment', text: '核心总结：' },
    { type: 'markdownComment', text: '归入核心总结的内容' },
    { type: 'HtmlComment', text: '所属：' },
    { type: 'markdownComment', text: '[旧父卡片](marginnote4app://note/OLD-PARENT)' },
  ]);
  const result = runtime.Template.renewKnowledgeNotesInTransaction(target, sourceNote, {
    removeTitle: true,
    showHUD: false,
    refreshTarget: false,
    focusAfterMerge: false,
    skipFields: ['所属'],
  });
  return {
    result,
    sourceMerged: sourceNote.merged,
    sourceDeleted: sourceNote.deleted,
    targetComments: target.comments,
    undoGroups: runtime.calls.undoGroups,
    hud: runtime.calls.hud,
  };
}

function runProbe() {
  return {
    markdownBeforeField: runFixture([{ type: 'markdownComment', text: '字段之前的重要原文' }]),
    textBeforeField: runFixture([{ type: 'textComment', text: '字段之前的重要文字' }]),
    drawingBeforeField: runFixture([{ type: 'drawingComment', paint: 'DRAWING-DATA' }]),
    imageBeforeField: runFixture([{ type: 'mergedImageComment', text: 'IMAGE-DATA' }]),
    mixedBeforeField: runFixture([
      { type: 'mergedImageComment', text: 'IMAGE-DATA' },
      { type: 'markdownComment', text: '字段之前的重要原文' },
      { type: 'drawingComment', paint: 'DRAWING-DATA' },
    ]),
  };
}

function assertFixed(results) {
  const markers = {
    markdownBeforeField: '字段之前的重要原文',
    textBeforeField: '字段之前的重要文字',
    drawingBeforeField: 'DRAWING-DATA',
    imageBeforeField: 'IMAGE-DATA',
  };
  for (const [name, result] of Object.entries(results)) {
    assert.equal(result.result.success, true, name);
    assert.equal(result.sourceMerged, true, name);
    assert.equal(result.sourceDeleted, undefined, `${name}: merging must not physically delete the source`);
    assert.equal(result.undoGroups, 0, `${name}: transaction helper must not open inner undo groups`);
    assert.deepEqual(result.hud, [], `${name}: silent transaction must not show success HUD`);
    const text = JSON.stringify(result.targetComments);
    assert.ok(text.includes('归入核心总结的内容'), `${name}: field content lost`);
    assert.ok(!text.includes('OLD-PARENT'), `${name}: skipped structural field leaked`);
    const expectedMarkers = name === 'mixedBeforeField'
      ? ['IMAGE-DATA', '字段之前的重要原文', 'DRAWING-DATA']
      : [markers[name]];
    expectedMarkers.forEach(marker => assert.ok(text.includes(marker), `${name}: pre-field content lost: ${marker}`));
  }
}

const mergeOptions = {
  removeTitle: true,
  showHUD: false,
  refreshTarget: false,
  focusAfterMerge: false,
  skipFields: ['所属'],
};

function assertSilent(runtime) {
  assert.equal(runtime.calls.undoGroups, 0, 'transaction helper must not create an inner undo group');
  assert.deepEqual(runtime.calls.hud, [], 'transaction helper must not display a success HUD');
  assert.deepEqual(runtime.calls.errors, [], 'incoming-link maintenance must not silently fail');
  assert.deepEqual(runtime.calls.deletions, [], 'duplicate merge must never physically delete its source');
  runtime.calls.extractOptions.forEach(options => {
    assert.equal(options && options.createChildUndoGrouping, false,
      'renew must disable child creation undo groups for every field extraction');
    assert.equal(options && options.cloneChildren, false, 'field copying must not copy unrelated child trees');
    assert.equal(options && options.inheritLinks, false, 'field copying must not inherit additional relationship comments');
  });
}

function assertExtractionUndoOptionsForwarded() {
  [undefined, { createChildUndoGrouping: false }].forEach(options => {
    const runtime = harness();
    const sourceNote = runtime.note('SOURCE', [
      { type: 'HtmlComment', text: '核心总结' },
      { type: 'markdownComment', text: 'unselected text' },
      { type: 'markdownComment', text: 'selected text' },
    ]);
    const sourceBefore = JSON.stringify(sourceNote.comments);
    let clonedChildDetached = false;
    let addedClone = null;
    let conversionOptions = null;
    sourceNote.clone = () => {
      const clone = runtime.note('CLONE', sourceNote.comments);
      clone.childNotes.push({
        removeFromParent() { clonedChildDetached = true; clone.childNotes = []; },
      });
      return clone;
    };
    sourceNote.addChild = clone => { addedClone = clone; clone.parentNote = sourceNote; };
    runtime.Template.getRawCommentIndicesForManagerIndices = (note, indices) => {
      assert.equal(note, sourceNote);
      return indices.slice();
    };
    runtime.Template.noteHasExtractableExcerpt = () => true;
    runtime.Template.toNoExcerptVersion = (clone, parent, forwarded) => {
      assert.equal(clone, addedClone);
      assert.equal(parent, sourceNote);
      conversionOptions = forwarded;
      return runtime.note('CONVERTED', [
        { type: 'markdownComment', text: 'conversion wrapper' },
        ...clone.comments,
      ]);
    };
    runtime.Template.removeConvertedSourceExcerptComment = (converted, hadExcerpt) => {
      assert.equal(converted.noteId, 'CONVERTED');
      assert.equal(hadExcerpt, true);
    };
    runtime.Template.resolveClonedCommentIndicesBySourceIndices = (note, indices, converted) => {
      assert.equal(note, sourceNote);
      return indices.map(index => converted.comments.findIndex(comment =>
        comment.type === note.comments[index].type && comment.text === note.comments[index].text));
    };
    const extracted = options === undefined
      ? runtime.productionExtractComments.call(runtime.Template, sourceNote, [2])
      : runtime.productionExtractComments.call(runtime.Template, sourceNote, [2], options);
    assert.equal(clonedChildDetached, true);
    assert.equal(conversionOptions.allowTextExcerpt, true);
    assert.equal(conversionOptions.createChildUndoGrouping, options === undefined);
    assert.deepEqual(extracted.comments, [{ type: 'markdownComment', text: 'selected text' }]);
    assert.equal(extracted.noteTitle, '');
    assert.equal(extracted.title, '');
    assert.equal(JSON.stringify(sourceNote.comments), sourceBefore);
    assertSilent(runtime);
  });
}

function assertMergeBranches() {
  const fixtures = [
    {
      name: 'no fields',
      comments: [
        { type: 'markdownComment', text: 'unstructured text' },
        { type: 'drawingComment', paint: 'unstructured drawing' },
      ],
      expected: ['unstructured text', 'unstructured drawing'],
    },
    {
      name: 'first field at index zero',
      comments: [
        { type: 'HtmlComment', text: '核心总结' },
        { type: 'markdownComment', text: 'field content' },
        { type: 'HtmlComment', text: '所属' },
        { type: 'markdownComment', text: 'skipped belonging' },
      ],
      expected: ['field content'],
      excluded: ['skipped belonging'],
      targetFields: ['核心总结'],
    },
    {
      name: 'empty duplicate field before content',
      comments: [
        { type: 'HtmlComment', text: '核心总结：' },
        { type: 'HtmlComment', text: '核心总结' },
        { type: 'markdownComment', text: 'second field content' },
        { type: 'HtmlComment', text: '所属' },
        { type: 'markdownComment', text: 'skipped belonging' },
      ],
      expected: ['second field content'],
      excluded: ['skipped belonging'],
      targetFields: ['核心总结'],
    },
    {
      name: 'source and target field mapping',
      comments: [
        { type: 'HtmlComment', text: '原理' },
        { type: 'markdownComment', text: 'mapped principle content' },
      ],
      expected: ['mapped principle content'],
      targetFields: ['证明'],
      sourceType: '思想方法',
      targetType: '命题',
    },
    {
      name: 'field alias mapping',
      comments: [
        { type: 'HtmlComment', text: '证明' },
        { type: 'markdownComment', text: 'aliased proof content' },
      ],
      expected: ['aliased proof content'],
      targetFields: ['反例'],
      sourceType: '反例',
      targetType: '反例',
    },
    {
      name: 'keep excerpt only',
      comments: [
        { type: 'markdownComment', text: 'excerpt text' },
        { type: 'drawingComment', paint: 'excerpt drawing' },
        { type: 'HtmlComment', text: '核心总结' },
        { type: 'markdownComment', text: 'excluded field content' },
      ],
      expected: ['excerpt text', 'excerpt drawing'],
      excluded: ['excluded field content'],
      options: { keepOnlyExcerpt: true },
    },
  ];
  fixtures.forEach(fixture => {
    const runtime = harness();
    const target = runtime.note('TARGET', (fixture.targetFields || [])
      .map(field => ({ type: 'HtmlComment', text: field })));
    if (fixture.targetType) target.type = fixture.targetType;
    const sourceNote = runtime.note('SOURCE', fixture.comments);
    if (fixture.sourceType) sourceNote.type = fixture.sourceType;
    const result = runtime.Template.renewKnowledgeNotesInTransaction(target, sourceNote,
      { ...mergeOptions, ...fixture.options });
    assert.equal(result.success, true, fixture.name);
    assert.equal(sourceNote.merged, true, fixture.name);
    assert.equal(sourceNote.deleted, undefined, `${fixture.name}: physical source deletion is forbidden`);
    const content = JSON.stringify(target.comments);
    fixture.expected.forEach(text => assert.ok(content.includes(text), `${fixture.name}: lost ${text}`));
    (fixture.excluded || []).forEach(text => assert.ok(!content.includes(text), `${fixture.name}: leaked ${text}`));
    assertSilent(runtime);
  });

  const runtime = harness();
  const target = runtime.note('TARGET', []);
  const sourceNote = runtime.note('SOURCE', [
    { type: 'HtmlComment', text: '核心总结' },
    { type: 'markdownComment', text: 'field only' },
  ]);
  assert.throws(() => runtime.Template.renewKnowledgeNotesInTransaction(target, sourceNote,
    { ...mergeOptions, keepOnlyExcerpt: true }), /没有摘录区内容/);
  assert.equal(sourceNote.deleted, undefined);
  assert.deepEqual(target.comments, []);
  assertSilent(runtime);
}

function assertFailuresPropagate() {
  ['extract', 'retain', 'merge', 'final native merge'].forEach(stage => {
    const runtime = harness();
    const target = runtime.note('TARGET', [{ type: 'HtmlComment', text: '核心总结' }]);
    const comments = stage === 'merge'
      ? [{ type: 'markdownComment', text: 'body' }]
      : stage === 'retain'
        ? [{ type: 'markdownComment', text: 'body' }, { type: 'HtmlComment', text: '所属' },
          { type: 'markdownComment', text: 'old parent' }]
        : [{ type: 'HtmlComment', text: '核心总结' }, { type: 'markdownComment', text: 'field' }];
    const sourceNote = runtime.note('SOURCE', comments);
    const error = new Error(`fixture ${stage} failure`);
    if (stage === 'extract') runtime.Template.extractComments = () => { throw error; };
    if (stage === 'retain') sourceNote.removeCommentsByIndexArr = () => { throw error; };
    if (stage === 'merge') sourceNote.mergeInto = () => { throw error; };
    if (stage === 'final native merge') sourceNote.mergeInto = () => { throw error; };
    assert.throws(() => runtime.Template.renewKnowledgeNotesInTransaction(target, sourceNote, mergeOptions),
      value => value === error, `${stage}: failure must reach the outer undo transaction`);
    assert.equal(sourceNote.deleted, undefined, `${stage}: source must not be reported deleted`);
    assertSilent(runtime);
  });
}

function primaryExcerptIdentity(note) {
  return JSON.stringify({ noteId: note.noteId, excerptText: note.excerptText, excerptPic: note.excerptPic,
    docMd5: note.docMd5, startPage: note.startPage, endPage: note.endPage,
    startPos: note.startPos, endPos: note.endPos, excerptRect: note.excerptRect });
}

function attachPrimaryExcerpt(note, kind) {
  Object.assign(note, {
    excerptText: kind === 'text' ? 'Original primary document excerpt' : '',
    excerptPic: kind === 'image' ? { md5: 'IMAGE-DATA', rect: { x: 12, y: 23, width: 34, height: 45 } } : null,
    docMd5: 'DOCUMENT-MD5', startPage: 4, endPage: 5, startPos: 23, endPos: 78,
    excerptRect: { x: 10, y: 20, width: 100, height: 30 },
  });
  return primaryExcerptIdentity(note);
}

function assertPrimaryDocumentExcerptsRetained() {
  const shapes = [
    { name: 'primary excerpt only', comments: [] },
    { name: 'all fields transferred', comments: [
      { type: 'HtmlComment', text: '核心总结' }, { type: 'markdownComment', text: 'field content' },
    ], fieldContent: true },
    { name: 'only skipped fields remain', comments: [
      { type: 'HtmlComment', text: '所属' }, { type: 'markdownComment', text: 'skipped old parent' },
      { type: 'HtmlComment', text: '相关链接' }, { type: 'markdownComment', text: 'skipped related content' },
    ] },
    { name: 'excerpt comments and fields', comments: [
      { type: 'markdownComment', text: 'existing excerpt comment' },
      { type: 'HtmlComment', text: '核心总结' }, { type: 'markdownComment', text: 'field content' },
    ], fieldContent: true, excerptComment: true },
  ];
  for (const kind of ['text', 'image']) for (const keepOnlyExcerpt of [false, true]) for (const shape of shapes) {
    const label = `${kind}, keepOnlyExcerpt=${keepOnlyExcerpt}, ${shape.name}`;
    const runtime = harness();
    const target = runtime.note('TARGET', [{ type: 'HtmlComment', text: '核心总结' }]);
    const sourceNote = runtime.note('SOURCE', shape.comments);
    const originalIdentity = attachPrimaryExcerpt(sourceNote, kind);
    const result = runtime.Template.renewKnowledgeNotesInTransaction(target, sourceNote,
      { ...mergeOptions, keepOnlyExcerpt });
    assert.equal(result.success, true, label);
    assert.equal(sourceNote.deleted, undefined, `${label}: document excerpt was physically deleted`);
    assert.equal(sourceNote.merged, true, `${label}: source must enter the native merge`);
    assert.equal(runtime.registry.get('SOURCE'), sourceNote, `${label}: native backing source must still exist`);
    assert.equal(sourceNote.groupNoteId, 'TARGET', `${label}: backing must belong to the merged target`);
    assert.equal(primaryExcerptIdentity(sourceNote), originalIdentity, `${label}: document identity changed`);
    assert.deepEqual(runtime.calls.nativeMerges.filter(call => call.sourceId === 'SOURCE'), [{ sourceId: 'SOURCE', targetId: 'TARGET' }],
      `${label}: primary excerpt must merge exactly once`);
    const shells = target.comments.filter(comment => comment.noteid === 'SOURCE');
    assert.equal(shells.length, 1, `${label}: target must contain one native primary-excerpt link`);
    assert.equal(shells[0].q_htext, sourceNote.excerptText, label);
    assert.equal(shells[0].q_hpic, sourceNote.excerptPic, label);
    const content = JSON.stringify(target.comments);
    if (shape.fieldContent) assert.equal(content.includes('field content'), !keepOnlyExcerpt, label);
    if (shape.excerptComment) assert.ok(content.includes('existing excerpt comment'), label);
    assert.ok(!content.includes('skipped old parent'), label);
    assert.ok(!content.includes('skipped related content'), label);
    assertSilent(runtime);
  }
}

function assertMissingExcerptRejectsBeforeWrites() {
  for (const comments of [[], [
    { type: 'HtmlComment', text: '核心总结' },
    { type: 'markdownComment', text: '[target](marginnote4app://note/TARGET)' },
  ]]) {
    const runtime = harness();
    const sourceNote = runtime.note('SOURCE', comments);
    const target = runtime.note('TARGET', [
      { type: 'HtmlComment', text: '核心总结' },
      { type: 'markdownComment', text: '[source](marginnote4app://note/SOURCE)' },
    ]);
    const snapshot = note => JSON.stringify({ title: note.title, noteTitle: note.noteTitle, comments: note.comments,
      deleted: note.deleted, merged: note.merged });
    const sourceBefore = snapshot(sourceNote), targetBefore = snapshot(target);
    assert.throws(() => runtime.Template.renewKnowledgeNotesInTransaction(target, sourceNote,
      { ...mergeOptions, removeTitle: false, keepOnlyExcerpt: true }), /没有摘录/);
    assert.equal(snapshot(sourceNote), sourceBefore, 'missing excerpts must fail before source mutations');
    assert.equal(snapshot(target), targetBefore, 'missing excerpts must fail before title or incoming-link mutations');
    assert.deepEqual(runtime.calls.preprocess, [], 'missing excerpts must fail before source preprocessing');
    assert.deepEqual(runtime.calls.nativeMerges, []);
    assertSilent(runtime);
  }
}

function assertPrimaryExcerptMergeFailurePreservesSource() {
  for (const kind of ['text', 'image']) for (const keepOnlyExcerpt of [false, true]) {
    const runtime = harness();
    const target = runtime.note('TARGET', [{ type: 'HtmlComment', text: '核心总结' }]);
    const sourceNote = runtime.note('SOURCE', [
      { type: 'HtmlComment', text: '核心总结' }, { type: 'markdownComment', text: 'field content' },
    ]);
    const originalIdentity = attachPrimaryExcerpt(sourceNote, kind);
    const failure = new Error('fixture primary-excerpt native merge failure');
    sourceNote.mergeInto = () => { throw failure; };
    assert.throws(() => runtime.Template.renewKnowledgeNotesInTransaction(target, sourceNote,
      { ...mergeOptions, keepOnlyExcerpt }), error => error === failure);
    assert.equal(runtime.registry.get('SOURCE'), sourceNote);
    assert.equal(primaryExcerptIdentity(sourceNote), originalIdentity);
    assert.equal(sourceNote.deleted, undefined);
    assert.equal(sourceNote.merged, undefined);
    assertSilent(runtime);
  }
}

function assertOwnedFieldExcerptsRejectBeforeWrites() {
  const ownedPayloads = [{}, { draft: true }, { q_htext: 'owned document excerpt' }, { q_hpic: { md5: 'OWNED-IMAGE' } }, { q_hblank: true }];
  for (const flags of ownedPayloads) {
    for (const keepOnlyExcerpt of [false, true]) for (const fieldName of ['核心总结', '相关链接']) {
      const runtime = harness();
      const sourceNote = runtime.note('SOURCE', [
        { type: 'HtmlComment', text: fieldName }, { type: 'LinkNote', noteid: 'OWNED', ...flags },
      ]);
      attachPrimaryExcerpt(sourceNote, 'text');
      const target = runtime.note('TARGET', [
        { type: 'HtmlComment', text: '核心总结' },
        { type: 'markdownComment', text: '[source](marginnote4app://note/SOURCE)' },
      ]);
      const snapshot = note => JSON.stringify({ title: note.title, noteTitle: note.noteTitle, comments: note.comments,
        document: primaryExcerptIdentity(note), deleted: note.deleted, merged: note.merged });
      const sourceBefore = snapshot(sourceNote), targetBefore = snapshot(target);
      assert.throws(() => runtime.Template.assertMergeCommentRemovalSafe(sourceNote, [1]), /字段中的原生摘录/,
        'every raw LinkNote, including empty and draft payloads, owns its backing source');
      assert.throws(() => runtime.Template.renewKnowledgeNotesInTransaction(target, sourceNote,
        { ...mergeOptions, removeTitle: false, keepOnlyExcerpt }), /字段中的原生摘录/);
      assert.equal(snapshot(sourceNote), sourceBefore, 'owned field excerpts must reject before source writes');
      assert.equal(snapshot(target), targetBefore, 'owned field excerpts must reject before title or incoming-link writes');
      assert.deepEqual(runtime.calls.preprocess, []);
      assert.deepEqual(runtime.calls.extractOptions, []);
      assert.deepEqual(runtime.calls.nativeMerges, []);
      assertSilent(runtime);
    }
  }
  for (const keepOnlyExcerpt of [false, true]) for (const flags of ownedPayloads) {
    const runtime = harness();
    const sourceNote = runtime.note('SOURCE', [
      { type: 'LinkNote', noteid: 'OWNED', ...flags },
      { type: 'HtmlComment', text: '核心总结' }, { type: 'markdownComment', text: 'field content' },
    ]);
    const target = runtime.note('TARGET', [{ type: 'HtmlComment', text: '核心总结' }]);
    assert.equal(runtime.Template.renewKnowledgeNotesInTransaction(target, sourceNote,
      { ...mergeOptions, keepOnlyExcerpt }).success, true);
    assert.equal(target.comments.filter(comment => comment.noteid === 'OWNED').length, 1,
      'native excerpt links in the retained excerpt block must remain mergeable');
    assertSilent(runtime);
  }
}

function assertNullNativeValuesAreNotExcerpts() {
  const runtime = harness();
  const placeholder = { paint: 'ONE-PIXEL-BLANK-PLACEHOLDER' };
  assert.equal(runtime.Template.noteHasExtractableExcerpt({ isBlankNote: true, excerptPic: undefined,
    note: { excerptText: '', excerptPic: placeholder } }), false, 'a confirmed blank container has no real primary excerpt');
  assert.equal(runtime.Template.noteHasExtractableExcerpt({ isBlankNote: true, excerptText: 'actual primary text',
    note: { excerptPic: placeholder } }), true, 'blank metadata cannot hide actual primary text');
  assert.equal(runtime.Template.noteHasExtractableExcerpt({ isBlankNote: true, excerptPic: undefined,
    note: { excerptText: 'actual native primary text', excerptPic: placeholder } }), true);
  const nativeNull = { className: () => 'NSNull', toString: () => '[object NSNull]' };
  for (const empty of [undefined, null, '', 'null', '<null>', 'NSNull', nativeNull]) {
    assert.equal(runtime.Template.noteHasExtractableExcerpt({ excerptText: empty, excerptPic: empty }), false,
      'native null values cannot qualify a source as a document excerpt');
    assert.equal(runtime.Template.noteHasExtractableExcerpt({ note: { excerptText: empty, excerptPic: empty } }), false,
      'native null values on the backing note cannot qualify as excerpts');
  }
  assert.equal(runtime.Template.noteHasExtractableExcerpt({ excerptText: nativeNull, excerptPic: null,
    note: { excerptText: 'actual primary excerpt' } }), true);
  assert.equal(runtime.Template.noteHasExtractableExcerpt({ excerptText: null, excerptPic: nativeNull,
    note: { excerptPic: { md5: 'ACTUAL-IMAGE' } } }), true);
  const sourceNote = runtime.note('SOURCE', [{ type: 'HtmlComment', text: '核心总结' }]);
  sourceNote.excerptText = nativeNull;
  sourceNote.excerptPic = nativeNull;
  const target = runtime.note('TARGET', []);
  assert.throws(() => runtime.Template.renewKnowledgeNotesInTransaction(target, sourceNote,
    { ...mergeOptions, keepOnlyExcerpt: true }), /没有摘录/);
  assert.deepEqual(runtime.calls.preprocess, []);
  assert.deepEqual(runtime.calls.nativeMerges, []);
  assertSilent(runtime);
}

function assertIncomingFailurePropagates() {
  const runtime = harness();
  const target = runtime.note('TARGET', [{ type: 'HtmlComment', text: '核心总结' }]);
  const beforeTargetComments = JSON.stringify(target.comments);
  const sourceNote = runtime.note('SOURCE', [
    { type: 'HtmlComment', text: '核心总结' },
    { type: 'markdownComment', text: '[其他](marginnote4app://note/THIRD)' },
  ]);
  const third = runtime.note('THIRD', []);
  const error = new Error('fixture incoming link read failure');
  Object.defineProperty(third, 'MNComments', { get() { throw error; } });
  assert.throws(() => runtime.Template.renewKnowledgeNotesInTransaction(target, sourceNote, mergeOptions),
    value => value === error, 'failed incoming-link maintenance must stop source deletion');
  assert.equal(sourceNote.deleted, undefined);
  assert.equal(JSON.stringify(target.comments), beforeTargetComments);
  assert.equal(runtime.calls.undoGroups, 0);
  assert.deepEqual(runtime.calls.hud, []);
}

function assertMissingTargetFieldRejectsBeforeWrites() {
  [
    ['补充材料', '核心总结'],
    ['核心总结', '核心总结补充'],
  ].forEach(([sourceField, targetField]) => {
    const runtime = harness();
    const sourceNote = runtime.note('SOURCE', [
      { type: 'markdownComment', text: '- ' },
      { type: 'HtmlComment', text: sourceField },
      { type: 'markdownComment', text: '[目标](marginnote4app://note/TARGET) important source content' },
    ]);
    const target = runtime.note('TARGET', [
      { type: 'HtmlComment', text: targetField },
      { type: 'markdownComment', text: '[来源](marginnote4app://note/SOURCE) existing target content' },
    ]);
    const snapshot = note => JSON.stringify({
      noteTitle: note.noteTitle, title: note.title, comments: note.comments, deleted: note.deleted,
    });
    const sourceBefore = snapshot(sourceNote);
    const targetBefore = snapshot(target);
    assert.throws(() => runtime.Template.renewKnowledgeNotesInTransaction(target, sourceNote, mergeOptions),
      error => /字段/.test(error.message) && error.message.includes(sourceField),
      `missing ${sourceField} must reject before touching either card`);
    assert.equal(snapshot(sourceNote), sourceBefore);
    assert.equal(snapshot(target), targetBefore);
    assert.deepEqual(runtime.calls.preprocess, [], 'missing target field must fail before source preprocessing');
    assertSilent(runtime);
  });
}

function assertPreciseStructuralLinkCleanup() {
  const runtime = harness();
  const note = runtime.note('SOURCE', [
    { type: 'HtmlComment', text: '核心总结' },
    { type: 'markdownComment', text: '正文 [目标](marginnote4app://note/TARGET) 保留' },
    { type: 'drawingComment', paint: 'BODY-DRAWING' },
    { type: 'HtmlComment', text: '相关链接' },
    { type: 'linkComment', text: 'marginnote4app://note/TARGET' },
    { type: 'markdownComment', text: '说明 [目标](marginnote4app://note/TARGET) 与 [其他](marginnote4app://note/THIRD) 末尾' },
    { type: 'markdownComment', text: '[不同编号](marginnote4app://note/TARGET-OTHER)' },
    { type: 'HtmlComment', text: '证明' },
    { type: 'markdownComment', text: '证明 [目标](marginnote4app://note/TARGET) 保留' },
  ]);
  assert.equal(runtime.Template.removeLinksToNoteInField(note, '相关链接', 'TARGET'), 2);
  const fields = runtime.Template.parseNoteComments(note).htmlCommentsObjArr;
  const related = fields.find(field => field.text === '相关链接');
  const relatedText = related.excludingFieldBlockIndexArr.map(index => note.comments[index].text).join('\n');
  assert.ok(!relatedText.includes('note/TARGET)'));
  assert.ok(relatedText.includes('[其他](marginnote4app://note/THIRD)'));
  assert.ok(relatedText.includes('TARGET-OTHER'));
  assert.ok(relatedText.includes('说明') && relatedText.includes('末尾'));
  assert.ok(note.comments.some(comment => comment.text === '正文 [目标](marginnote4app://note/TARGET) 保留'));
  assert.ok(note.comments.some(comment => comment.text === '证明 [目标](marginnote4app://note/TARGET) 保留'));
  assert.ok(note.comments.some(comment => comment.paint === 'BODY-DRAWING'));
  assertSilent(runtime);
}

function assertIncomingLinksAndBodyPreserved() {
  const runtime = harness();
  const sourceNote = runtime.note('SOURCE', [
    { type: 'HtmlComment', text: '核心总结' },
    { type: 'markdownComment', text: '来源正文 [目标](marginnote4app://note/TARGET) [其他](marginnote4app://note/THIRD)' },
    { type: 'HtmlComment', text: '相关链接' },
    { type: 'markdownComment', text: '[目标](marginnote4app://note/TARGET)' },
    { type: 'markdownComment', text: '[其他](marginnote4app://note/THIRD)' },
  ]);
  const target = runtime.note('TARGET', [
    { type: 'HtmlComment', text: '核心总结' },
    { type: 'markdownComment', text: '目标正文 [来源](marginnote4app://note/SOURCE)' },
    { type: 'HtmlComment', text: '相关链接' },
    { type: 'markdownComment', text: '[来源](marginnote4app://note/SOURCE)' },
  ]);
  const third = runtime.note('THIRD', [
    { type: 'markdownComment', text: '外部入链 [来源](marginnote4app://note/SOURCE)' },
  ]);
  runtime.Template.removeLinksToNoteInField(sourceNote, '相关链接', target.noteId);
  runtime.Template.removeLinksToNoteInField(target, '相关链接', sourceNote.noteId);
  const result = runtime.Template.renewKnowledgeNotesInTransaction(target, sourceNote,
    { ...mergeOptions, mergeRelatedLinks: true });
  runtime.Template.removeLinksToNoteInField(target, '相关链接', target.noteId);
  assert.equal(result.success, true);
  assert.ok(target.comments.some(comment => comment.text ===
    '来源正文 [目标](marginnote4app://note/TARGET) [其他](marginnote4app://note/THIRD)'));
  assert.ok(target.comments.some(comment => comment.text === '目标正文 [来源](marginnote4app://note/TARGET)'));
  assert.equal(third.comments[0].text, '外部入链 [来源](marginnote4app://note/TARGET)');
  const related = runtime.Template.findFieldObjectByNormalizedName(target, '相关链接');
  const relatedText = related.excludingFieldBlockIndexArr.map(index => target.comments[index].text).join('\n');
  assert.ok(!relatedText.includes('note/TARGET'));
  assert.ok(relatedText.includes('[其他](marginnote4app://note/THIRD)'));
  assertSilent(runtime);
}

function assertTargetBodyUpdatedAfterCounterpartLinksRemoved() {
  const runtime = harness();
  const sourceNote = runtime.note('SOURCE', [
    { type: 'HtmlComment', text: '核心总结' },
    { type: 'markdownComment', text: '来源正文没有目标链接' },
    { type: 'HtmlComment', text: '相关链接' },
    { type: 'markdownComment', text: '[目标](marginnote4app://note/TARGET)' },
  ]);
  const target = runtime.note('TARGET', [
    { type: 'HtmlComment', text: '核心总结' },
    { type: 'markdownComment', text: '正文 [来源](marginnote4app://note/SOURCE) 保留' },
    { type: 'HtmlComment', text: '相关链接' },
    { type: 'markdownComment', text: '[来源](marginnote4app://note/SOURCE)' },
  ]);
  runtime.Template.removeLinksToNoteInField(sourceNote, '相关链接', target.noteId);
  runtime.Template.removeLinksToNoteInField(target, '相关链接', sourceNote.noteId);
  assert.ok(!JSON.stringify(sourceNote.comments).includes('note/TARGET'),
    'target must no longer be reachable through a source comment');
  const result = runtime.Template.renewKnowledgeNotesInTransaction(target, sourceNote,
    { ...mergeOptions, mergeRelatedLinks: true });
  runtime.Template.removeLinksToNoteInField(target, '相关链接', target.noteId);
  assert.equal(result.success, true);
  assert.ok(target.comments.some(comment => comment.text === '正文 [来源](marginnote4app://note/TARGET) 保留'));
  assert.ok(!JSON.stringify(target.comments).includes('note/SOURCE'));
  assert.ok(target.comments.some(comment => comment.text === '来源正文没有目标链接'));
  assertSilent(runtime);
}

function assertFieldCopyAndAppendMustVerifyBeforeSourceRemoval() {
  for (const fault of ['copyMissingComment', 'copyExtraComment', 'copyChangedComment', 'copyUnexpectedChild', 'copyExtraExcerpt',
    'copyMergeNoop', 'copyMergeMissingComment', 'copyMergeChangesPrefix']) {
    const runtime = harness({ [fault]: true });
    const sourceNote = runtime.note('SOURCE', [{ type: 'HtmlComment', text: '核心总结' },
      { type: 'markdownComment', text: 'first original field body' }, { type: 'markdownComment', text: 'second original field body' }]);
    const target = runtime.note('TARGET', [{ type: 'HtmlComment', text: '核心总结' },
      { type: 'markdownComment', text: 'existing target body' }]);
    const original = JSON.stringify(sourceNote.comments);
    assert.throws(() => runtime.Template.renewKnowledgeNotesInTransaction(target, sourceNote, mergeOptions),
      error => /副本|合并|核验/.test(error.message) && error.searchMutationUncertain === true,
      `${fault}: incomplete extraction or native append must stop before source removal`);
    assert.equal(JSON.stringify(sourceNote.comments), original, `${fault}: the complete source field must remain`);
    assert.equal(runtime.registry.get('SOURCE'), sourceNote); assert.deepEqual(runtime.calls.deletions, []);
    assert.equal(runtime.calls.nativeMerges.some(call => call.sourceId === 'SOURCE'), false,
      `${fault}: the original source must not enter final merge after failed field verification`);
  }
}

function assertBlankCopyContainersRemainMergeable() {
  for (const copyBlankConsumed of [false, true]) {
  const runtime = harness({ copyBlankContainer: !copyBlankConsumed, copyBlankConsumed });
  const sourceNote = runtime.note('SOURCE', [{ type: 'HtmlComment', text: '核心总结' },
    { type: 'markdownComment', text: 'complete copied field body' }]);
  const target = runtime.note('TARGET', [{ type: 'HtmlComment', text: '核心总结' }]);
  const result = runtime.Template.renewKnowledgeNotesInTransaction(target, sourceNote, mergeOptions);
  assert.equal(result.success, true, 'a legitimate blank copy container is not an unexpected document excerpt');
  assert.ok(target.comments.some(comment => comment.text === 'complete copied field body'));
  const blank = target.comments.find(comment => comment.type === 'LinkNote' && comment.q_hblank);
  if (copyBlankConsumed) {
    assert.equal(blank, undefined); assert.equal(runtime.registry.has('EXTRACT-1'), false,
      'the native merge may consume a known blank temporary container after all its comments are copied');
  } else {
    assert.equal(blank.noteid, 'EXTRACT-1'); assert.ok(runtime.registry.has(blank.noteid));
  }
  assert.deepEqual(runtime.calls.deletions, []);
  }
}

function assertFinalNativeMergeMustPreserveMainExcerpt() {
  for (const fault of ['mainMergeNoop', 'mainMergeDeletesBackend']) {
    const runtime = harness({ [fault]: true });
    const sourceNote = runtime.note('SOURCE', []); attachPrimaryExcerpt(sourceNote, 'text');
    const target = runtime.note('TARGET', [{ type: 'markdownComment', text: 'existing target body' }]);
    const result = runtime.Template.renewKnowledgeNotes(target, sourceNote, { ...mergeOptions, undoGrouping: false });
    assert.equal(result.success, false, `${fault}: a missing native main excerpt cannot report success`);
    assert.equal(result.requiresUndo, true, `${fault}: native failure must preserve the explicit undo requirement`);
    assert.deepEqual(runtime.calls.deletions, []);
  }
}

function assertNativeTextProvenanceDoesNotChangeCopiedContent() {
  const runtime = harness({ copyNativeProvenance: true });
  const sourceNote = runtime.note('SOURCE', [{ type: 'HtmlComment', text: '核心总结' },
    { type: 'TextNote', text: 'original field body', markdown: true }]);
  const target = runtime.note('TARGET', [{ type: 'HtmlComment', text: '核心总结' }]);
  const result = runtime.Template.renewKnowledgeNotesInTransaction(target, sourceNote, mergeOptions);
  assert.equal(result.success, true);
  assert.ok(target.comments.some(comment => comment.text === 'original field body' && comment.noteid === 'EXTRACT-1'));
  assert.deepEqual(runtime.calls.deletions, []);
}

function assertLegacyReadsCurrentNativeFieldBeforeCopying() {
  const runtime = harness();
  const stale = runtime.note('SOURCE', [{ type: 'HtmlComment', text: '核心总结' },
    { type: 'TextNote', text: 'stale cached field body' }]);
  const cached = Object.create(stale); cached.note = stale;
  Object.defineProperty(cached, 'comments', { get() { return this.note.comments; } });
  Object.defineProperty(cached, 'MNComments', { get() { return this.note.comments; } });
  runtime.note('SOURCE', [{ type: 'HtmlComment', text: '核心总结' },
    { type: 'TextNote', text: 'latest native field body' }]);
  const target = runtime.note('TARGET', [{ type: 'HtmlComment', text: '核心总结' }]);
  const result = runtime.Template.renewKnowledgeNotesInTransaction(target, cached, mergeOptions);
  assert.equal(result.success, true);
  assert.ok(target.comments.some(comment => comment.text === 'latest native field body'));
  assert.equal(target.comments.some(comment => comment.text === 'stale cached field body'), false);
}

assertFieldCopyAndAppendMustVerifyBeforeSourceRemoval();
assertBlankCopyContainersRemainMergeable();
assertFinalNativeMergeMustPreserveMainExcerpt();
assertNativeTextProvenanceDoesNotChangeCopiedContent();
assertLegacyReadsCurrentNativeFieldBeforeCopying();
assertPrimaryDocumentExcerptsRetained();
assertMissingExcerptRejectsBeforeWrites();
assertPrimaryExcerptMergeFailurePreservesSource();
assertOwnedFieldExcerptsRejectBeforeWrites();
assertNullNativeValuesAreNotExcerpts();
assertFixed(runProbe());
assertExtractionUndoOptionsForwarded();
assertMergeBranches();
assertFailuresPropagate();
assertIncomingFailurePropagates();
assertMissingTargetFieldRejectsBeforeWrites();
assertPreciseStructuralLinkCleanup();
assertIncomingLinksAndBodyPreserved();
assertTargetBodyUpdatedAfterCounterpartLinksRemoved();
console.log('definition merge content regression: ok');
