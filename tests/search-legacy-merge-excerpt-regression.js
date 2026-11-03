#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const utils = fs.readFileSync(path.join(root, 'utils.js'), 'utf8');
const controller = fs.readFileSync(path.join(root, 'knowledgebaseWebController.js'), 'utf8');
const classEnd = utils.indexOf('\nclass KnowledgeBaseIndexer');
const helperStart = controller.indexOf('    const mergeAndLinkOldClassificationParent = ');
const helperEnd = controller.indexOf('\n    }\n', helperStart) + '\n    }'.length;
const actionsStart = controller.indexOf("      case 'mergeFocusNoteToTargetNoteExcerptPart':");
const actionsEnd = controller.indexOf("      case 'bidirectionalLinkFromeFocusNoteToTargetNote':", actionsStart);
assert.ok(classEnd > 0 && helperStart > 0 && helperEnd > helperStart && actionsEnd > actionsStart);
const actionSource = `${controller.slice(helperStart, helperEnd)}\nswitch (action) {\n${controller.slice(actionsStart, actionsEnd)}\n}`;

function commentType(comment) {
  if (comment.type === 'HtmlNote') return 'HtmlComment';
  if (comment.type === 'PaintNote') return comment.drawing ? 'imageCommentWithDrawing' : 'imageComment';
  if (comment.type === 'LinkNote') {
    if (comment.q_hblank) return 'blankImageComment';
    if (comment.q_hpic) return comment.q_hpic.drawing ? 'mergedImageCommentWithDrawing' : 'mergedImageComment';
    return comment.markdown ? 'mergedMarkdownComment' : 'mergedTextComment';
  }
  return comment.markdown ? 'markdownComment' : 'textComment';
}

function harness(action, comments) {
  const calls = { merges: 0, removals: [], moves: [], oldLinks: 0, titleWrites: 0 };
  const context = {
    console, Map, Set, WeakMap, Array, Object, String, Number, Boolean, RegExp, Date, Math, Promise,
    MNUtil: { undoGrouping(block) { return block(); }, showHUD() {} },
    KnowledgeBaseUtils: { log() {}, emitRuntimeLog() {}, addErrorLog(error) { throw error; } },
    HtmlMarkdownUtils: { isHtmlMDComment() { return false; } },
    MNComment: {
      getCommentType: commentType,
      new(comment, index) {
        return { type: commentType(comment), text: comment.text || comment.q_htext || '', index, detail: comment };
      },
    },
  };
  vm.createContext(context);
  vm.runInContext(`${utils.slice(0, classEnd)}\nthis.Template = KnowledgeBaseTemplate;`, context);
  const Template = context.Template;
  Template.removeTitlePrefix = () => {};
  Template.mergeTitleLinkWords = () => {};
  Template.getFirstClassificationParentNote = () => ({ noteId: 'OLD-PARENT' });
  Template.autoMoveNewContentToField = (...args) => calls.moves.push(args);

  const source = {
    noteId: 'SOURCE', noteTitle: 'Original title', comments: structuredClone(comments),
    get title() { return this.noteTitle; },
    set title(value) { calls.titleWrites++; this.noteTitle = value; },
    get MNComments() { return this.comments.map((comment, index) => context.MNComment.new(comment, index)); },
    removeCommentByIndex(index) { calls.removals.push(index); this.comments.splice(index, 1); },
    removeCommentsByIndexArr(indices) {
      [...indices].sort((a, b) => b - a).forEach(index => this.removeCommentByIndex(index));
    },
    refresh() {},
    mergeInto(target) { calls.merges++; target.comments.push(...this.comments); },
  };
  const target = { noteId: 'TARGET', comments: [] };
  Object.assign(context, {
    action, focusNote: source, targetNote: target, success: false,
    appendOldClassificationParentLink() { calls.oldLinks++; },
  });
  return { source, target, calls, run() { vm.runInContext(actionSource, context); return context.success; } };
}

const retainActions = [
  'clearTitleAndMergeFocusNoteToTargetNoteExcerptPart',
  'clearTitleAndMergeFocusNoteToTargetNoteExcerptPartAbove',
  'clearTitleMergeAndLinkOldClassificationToTargetNote',
  'clearTitleMergeAndLinkOldClassificationToTargetNoteAbove',
];
const keepActions = ['keepOnlyExcerptAndMergeToTargetNote', 'keepOnlyExcerptAndMergeToTargetNoteAbove'];
const text = value => ({ type: 'TextNote', text: value });
const field = { type: 'HtmlNote', text: '证明：' };
const ownedText = { type: 'LinkNote', noteid: 'DOCUMENT-EXCERPT', q_htext: 'Original document excerpt' };
const ownedImage = { type: 'LinkNote', noteid: 'DOCUMENT-IMAGE', q_hpic: { paint: 'document-image' } };
const ownedDrawing = { type: 'LinkNote', noteid: 'DOCUMENT-DRAWING', q_hpic: { paint: 'document-image', drawing: 'overlay' } };

for (const action of [...retainActions, ...keepActions]) {
  const h = harness(action, [text('Excerpt prelude'), field, ownedText, text('Field body')]);
  const before = JSON.stringify({ title: h.source.title, comments: h.source.comments });
  assert.throws(() => h.run(), /原生摘录/, action);
  assert.equal(JSON.stringify({ title: h.source.title, comments: h.source.comments }), before, action);
  assert.equal(h.calls.titleWrites, 0, `${action}: rejection must precede clearing the title`);
  assert.deepEqual(h.calls.removals, [], `${action}: rejection must precede every comment removal`);
  assert.equal(h.calls.merges, 0, `${action}: rejected source must not merge`);
  assert.equal(h.calls.oldLinks, 0, `${action}: rejected source must not change classification links`);
}

for (const action of retainActions) {
  for (const retained of [text('Plain excerpt'), ownedText, ownedImage]) {
    const h = harness(action, [retained, field, text('Excluded field body')]);
    assert.equal(h.run(), true, action);
    assert.equal(h.calls.merges, 1, action);
    assert.equal(h.source.title, '', action);
    assert.deepEqual(h.target.comments, [retained], `${action}: the retained excerpt must reach the target`);
    assert.equal(h.calls.oldLinks, action.includes('LinkOldClassification') ? 1 : 0, action);
  }
}

for (const action of keepActions) {
  for (const retained of [{ type: 'PaintNote', paint: 'plain-image' }, ownedImage]) {
    const h = harness(action, [text('Discarded text'), retained, field]);
    assert.equal(h.run(), true, action);
    assert.equal(h.calls.merges, 1, action);
    assert.equal(h.source.title, '', action);
    assert.deepEqual(h.target.comments, [retained], action);
  }
  const h = harness(action, [text('Discarded text'), ownedDrawing]);
  assert.throws(() => h.run(), /原生摘录/, action);
  assert.deepEqual(h.calls.removals, [], action);
  assert.equal(h.source.title, 'Original title', action);
  assert.equal(h.calls.merges, 0, action);
}

for (const action of ['mergeFocusNoteToTargetNoteExcerptPart', 'mergeFocusNoteToTargetNoteExcerptPartAbove']) {
  const comments = [text('Excerpt prelude'), field, ownedText];
  const h = harness(action, comments);
  assert.equal(h.run(), true, action);
  assert.deepEqual(h.target.comments, comments, `${action}: full native merge must retain field excerpts`);
  assert.deepEqual(h.calls.removals, [], action);
  assert.equal(h.calls.merges, 1, action);
}

console.log('search legacy merge excerpt regression: ok');
