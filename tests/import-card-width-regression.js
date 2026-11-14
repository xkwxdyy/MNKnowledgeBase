'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = process.env.MNKB_TEST_ROOT || path.resolve(__dirname, '..');
let calls = [], result = { ok: true, updated: 1, skipped: [] };
const native = { setMindMapNodeWidths(updates, study) { calls.push([JSON.parse(JSON.stringify(updates)), study]); return result; } };
const context = vm.createContext({ console, MNUtil: { currentNotebookId: 'STUDY', studyController: native }, KnowledgeBaseConfig: { config: {} } });
vm.runInContext(fs.readFileSync(path.join(root, 'utils.js'), 'utf8') + '\nglobalThis.T = KnowledgeBaseTemplate;', context);
const T = context.T, card = { noteId: 'NEW', notebookId: 'STUDY' };
assert.equal(T.setNewImportedCardWidth(card).width, 1072);
assert.deepEqual(calls, [[[{ noteId: 'NEW', width: 1072 }], 'STUDY']]);
for (const bad of [null, { ok: false, updated: 0 }, { ok: true, updated: 0 }, { ok: true, updated: 1, skipped: [{ noteId: 'NEW' }] }]) {
 result = bad; assert.throws(() => T.setNewImportedCardWidth(card), /宽度设置失败/);
}
const before = calls.length;
for (const bad of [null, { noteId: 'X', notebookId: 'OTHER' }, { noteId: '', notebookId: 'STUDY' }]) assert.throws(() => T.setNewImportedCardWidth(bad), /学习集不一致/);
assert.equal(calls.length, before, 'invalid context cannot write widths');
context.MNUtil.studyController = {};
assert.equal(T.setNewImportedCardWidth(card).reason, 'unsupported', 'older hosts retain native/template sizing');
context.MNUtil.studyController = null;
assert.equal(T.setNewImportedCardWidth(card).applied, false);
console.log('Import width: exact native parameters, failure receipts, context guard and older-host fallback passed');
