#!/usr/bin/env node
'use strict';

const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');

// Load the real title and color helpers, replacing only external host dependencies.
function methodSource(name) {
  const start = source.indexOf('  static ' + name + '(');
  assert.ok(start >= 0, 'Missing method: ' + name);
  let end = source.indexOf('\n  static ', start + 12);
  const comment = source.indexOf('\n  /**', start + 12);
  if (end < 0 || (comment >= 0 && comment < end)) end = comment;
  assert.ok(end > start, 'Cannot delimit method: ' + name);
  return source.slice(start, end);
}

const methods = ['parseNoteTitle', 'normalizeTitleSpaces', 'normalizeMathOperatorTitleSpacing',
  'createTitlePrefix', 'changeTitle', 'changeNoteColor', 'splitTitleLinkWords'];
const context = vm.createContext({
  console,
  KnowledgeBaseUtils: { log() {} },
  KnowledgeBaseConfig: { config: {} },
  KnowledgeBaseIndexer: { cleanHighlightMarkers: text => text, addToIncrementalIndex() {} },
  MNUtil: { isNoteInReview() { return false } },
});
vm.runInContext('class Template {\n' + methods.map(methodSource).join('') + '\n}\nthis.Template = Template', context);
const Template = context.Template;
Template.noteTypeCache = new Map();
Template.types = { 定义: { colorIndex: 2 }, 命题: { colorIndex: 10 }, 归类: { colorIndex: 0 } };
Template.getReadingClassificationParentNote = () => null;
Template.getQuestionChainContext = () => null;
Template.hasOldClassificationTitle = () => false;
Template.shouldSuppressQuickReadingDefinitionIndexHUD = () => true;
Template.syncClassificationContainInlineLinksForNote = () => {};
Template.createChildNoteTitlePrefixContent = () => 'PREFIX';

let classificationParent = null;
Template.getFirstClassificationParentNote = () => classificationParent;
Template.getNoteType = note => {
  const match = String(note && note.title || '').match(/^【(.{2,4})\s*(?:>>|：)/);
  return match ? match[1].trim() : undefined;
};

function trackedNote(initialTitle, initialColor) {
  let title = initialTitle, colorIndex = initialColor, titleWrites = 0, colorWrites = 0;
  const note = { noteId: 'FIXTURE', comments: [] };
  Object.defineProperty(note, 'title', {
    get() { return title },
    set(value) { titleWrites += 1; title = value },
  });
  Object.defineProperty(note, 'colorIndex', {
    get() { return colorIndex },
    set(value) { colorWrites += 1; colorIndex = value },
  });
  return { note, writes: () => ({ titleWrites, colorWrites }) };
}

const classification = { noteId: 'CLASS', title: '“局部道路连通”相关', colorIndex: 0 };
classificationParent = classification;

// The parser deliberately keeps the separator inside content; the rebuild must strip it.
assert.equal(Template.parseNoteTitle({ title: '【定义 >> PREFIX】; 内容' }, '定义').content, '; 内容');

{
  const { note, writes } = trackedNote('【定义 >> PREFIX】; 内容', 2);
  for (let index = 0; index < 3; index++) {
    Template.changeTitle(note, false, '定义', { syncIndex: false, syncContainLinks: false });
    assert.equal(note.title, '【定义 >> PREFIX】; 内容', 'definition title must stay stable');
    assert.doesNotMatch(note.title, /;\s*;/, 'definition title must not accumulate separators');
  }
  assert.deepEqual(writes(), { titleWrites: 0, colorWrites: 0 },
    'repeated definition make-card must not rewrite an already correct title');
}

{
  // A full-width semicolon is stripped once and then converges, including repeated make-card.
  const { note, writes } = trackedNote('【定义 >> PREFIX】；内容', 2);
  for (let index = 0; index < 3; index++) {
    Template.changeTitle(note, false, '定义', { syncIndex: false, syncContainLinks: false });
    assert.equal(note.title, '【定义 >> PREFIX】; 内容', 'full-width separator must normalise once');
    assert.doesNotMatch(note.title, /；/, 'no full-width separator may remain');
  }
  assert.deepEqual(writes(), { titleWrites: 1, colorWrites: 0 },
    'only the first full-width repair may write the title');
}

{
  // Repeated full-width separators from earlier passes collapse in a single repair.
  const { note, writes } = trackedNote('【定义 >> PREFIX】；；；内容', 2);
  Template.changeTitle(note, false, '定义', { syncIndex: false, syncContainLinks: false });
  assert.equal(note.title, '【定义 >> PREFIX】; 内容');
  Template.changeTitle(note, false, '定义', { syncIndex: false, syncContainLinks: false });
  assert.equal(note.title, '【定义 >> PREFIX】; 内容');
  assert.equal(writes().titleWrites, 1, 'a full-width damaged title must converge in one write');
}

{
  // A card damaged by the old behaviour converges in one pass and then stays untouched.
  const { note, writes } = trackedNote('【定义 >> PREFIX】; ; ; 内容', 2);
  Template.changeTitle(note, false, '定义', { syncIndex: false, syncContainLinks: false });
  assert.equal(note.title, '【定义 >> PREFIX】; 内容');
  Template.changeTitle(note, false, '定义', { syncIndex: false, syncContainLinks: false });
  assert.equal(note.title, '【定义 >> PREFIX】; 内容');
  assert.equal(writes().titleWrites, 1, 'only the first repair may write the title');
}

{
  const { note, writes } = trackedNote('【命题 >> PREFIX】结论', 10);
  for (let index = 0; index < 3; index++) {
    Template.changeTitle(note, false, '命题', { syncIndex: false, syncContainLinks: false });
    assert.equal(Template.changeNoteColor(note, '命题'), true);
    assert.equal(note.title, '【命题 >> PREFIX】结论');
    assert.equal(note.colorIndex, 10);
  }
  assert.deepEqual(writes(), { titleWrites: 0, colorWrites: 0 },
    'repeated proposition make-card must not rewrite a correct title or color');
}

{
  const { note, writes } = trackedNote('【命题 >> PREFIX】结论', 7);
  Template.changeNoteColor(note, '命题');
  Template.changeNoteColor(note, '命题');
  assert.equal(note.colorIndex, 10);
  assert.equal(writes().colorWrites, 1, 'the first color fix writes once; later calls must not');
}

console.log('make card idempotency regression: definition separators and proposition title/color writes are stable');
