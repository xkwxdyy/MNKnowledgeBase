'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'utils.js'), 'utf8');
const start = source.indexOf('  static batchMakeDescendants(');
const end = source.indexOf('\n  /**', start);
assert.ok(start >= 0 && end > start);
const hud = [];
const Template = vm.runInNewContext('(class {' + source.slice(start, end) + '})', {
  MNNote: class { constructor(raw) { Object.assign(this, raw); } },
  MNUtil: { undoGrouping(fn) { fn(); }, showHUD(message) { hud.push(message); } },
});
const root = { childNotes: [], focusInMindMap() {} };
Template.getAllDescendantNotes = () => root.childNotes;
const run = () => JSON.parse(JSON.stringify(Template.batchMakeDescendants(root, true)));
assert.equal(run().success, false);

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
  assert.equal(options.throwOnFailure, true);
  return note;
};
assert.deepEqual(run(), { success: true, successCount: 1, skippedCount: 0, failedCount: 0 });
console.log('Batch make distinguishes completed, deliberately skipped, and failed cards');
