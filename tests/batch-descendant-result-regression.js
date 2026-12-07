'use strict';

const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');
const hud = [];
const Template = vm.runInNewContext(source + '\nKnowledgeBaseConfig.config = {}; KnowledgeBaseTemplate', {
  MNNote: class { constructor(raw) { Object.assign(this, raw); } },
  MNUtil: { undoGrouping(fn) { fn(); }, showHUD(message) { hud.push(message); } },
});
const root = { childNotes: [], focusInMindMap() {} };
Template.getAllDescendantNotes = () => root.childNotes;
const run = () => JSON.parse(JSON.stringify(Template.batchMakeDescendants(root, true)));
assert.equal(run().success, false);

// Use the production conversion: an untitled color-zero card is deliberately left untouched.
const blank = { noteId: 'blank', title: '', noteTitle: '', parentNote: root, colorIndex: Template.types['归类'].colorIndex };
Object.assign(Template, {
  withImportedTemplateRepair: () => ({ handled: false }),
  shouldAutoAddToReview: () => false,
  checkExcerptShellLocation() {},
  getExistingDefinitionPropositionParent: () => null,
  assertMakeCardTemplateAvailable() {},
  isIntermediateKnowledge: () => false,
  isClassificationNote: () => false,
  _hasClassificationTemplate: () => false,
  _beginMakeCardPerf() {},
  _finishMakeCardPerf() {},
});
root.childNotes = [blank];
const batch = Template.batchMakeDescendants(root);
assert.deepEqual(JSON.parse(JSON.stringify(batch)), { success: true, successCount: 0, skippedCount: 1, failedCount: 0 });
assert.ok(hud.includes('当前卡片标题为空，无法转为归类卡片'));
assert.equal(Template.makeNote(blank, false, false, false), blank, 'interactive callers still receive the original card');

// The inner makeCard may also skip after processing a replacement note.
const replacement = { noteId: 'replacement' };
Object.assign(Template, {
  getQuickReadingMakeCardPolicy: () => ({ mode: 'normal' }),
  sanitizeNoteCommentsForMake() {},
  processNote: () => replacement,
  makeCard(note, _review, _everyTime, options) {
    assert.equal(note, replacement);
    assert.equal(options.requireSynchronous, true);
    assert.equal(options.requireSuccessfulWrite, true);
    return null;
  },
});
root.childNotes = [{ noteId: 'normal', noteTitle: 'Normal', colorIndex: 10 }];
assert.deepEqual(run(), { success: true, successCount: 0, skippedCount: 1, failedCount: 0 });


root.childNotes = ['skip', 'empty-result', 'throws', 'ok'].map(id => ({
  noteId: id, noteTitle: id === 'skip' ? '  ' : id,
}));
const attempted = [];
Template.makeNote = (note, _review, _everyTime, _focus, options) => {
  attempted.push(note.noteId);
  if (note.noteId === 'throws') throw new Error('synthetic failure');
  if (note.noteId === 'empty-result') return undefined;
  return { noteId: 'replacement' };
};
const mixed = run();
assert.deepEqual(attempted, ['empty-result', 'throws', 'ok']);
assert.equal(mixed.successCount, 1);
assert.equal(mixed.skippedCount, 1);
assert.equal(mixed.failedCount, 2);
assert.equal(mixed.success, false);
assert.match(hud.at(-1), /失败.*2/);

root.childNotes = [{ noteId: 'ok', noteTitle: 'valid' }];
Template.makeNote = (note, review, everyTime, focus, options) => {
  assert.deepEqual([review, everyTime, focus], [true, true, false]);
  assert.equal(options.undoGrouping, false);
  assert.equal(options.requireSynchronous, true);
  assert.equal(options.requireSuccessfulWrite, true);
  assert.equal(options.throwOnFailure, true);
  return note;
};
assert.deepEqual(run(), { success: true, successCount: 1, skippedCount: 0, failedCount: 0 });
console.log('Batch make distinguishes completed, deliberately skipped, and failed cards');
