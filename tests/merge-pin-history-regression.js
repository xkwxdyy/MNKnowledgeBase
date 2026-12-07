const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(resolveRuntimePath('KnowledgeBaseMergeHistory.js'), 'utf8');
function fixture(chain = false) {
  const live = new Set(chain ? ['C'] : ['B']);
  const pins = [{ noteId: chain ? 'C' : 'B', title: 'custom' }, { noteId: 'B', title: 'original B' }];
  const calls = [], errors = [], receipts = [];
  const add = (oldId, newId) => receipts.push({ sourceNoteId: oldId, targetNoteId: newId,
    pinMigration: {
      rollback() { assert.equal(pins[0].noteId, newId); pins[0].noteId = oldId; calls.push('undo:' + oldId); return { success: true }; },
      apply() { assert.equal(pins[0].noteId, oldId); pins[0].noteId = newId; calls.push('redo:' + oldId); return { success: true }; },
      verify() { assert.equal(pins[0].noteId, newId); return { success: true }; }, commit() { calls.push('commit:' + newId); return { success: true }; },
    } });
  add('A', 'B'); if (chain) add('B', 'C');
  const context = vm.createContext({ module: { exports: {} }, KnowledgeBaseMergeTransaction: { getUndoReceipts: () => receipts },
    MNUtil: { getNoteById: id => live.has(id) ? { noteId: id } : null, showHUD: message => errors.push(message) },
    KnowledgeBaseUtils: { addErrorLog() {} }, Date, WeakMap, Set });
  vm.runInContext(source, context);
  return { api: context.module.exports, context, live, pins, calls, errors, receipts };
}
{
  const h = fixture(); h.api.reconcile(); assert.deepEqual(h.calls, []);
  h.live.add('A'); h.api.reconcile(); h.api.reconcile(); assert.deepEqual(h.calls, ['undo:A']);
  assert.equal(h.pins[0].noteId, 'A'); assert.equal(h.pins[0].title, 'custom'); assert.equal(h.pins[1].noteId, 'B');
  h.live.delete('A'); h.api.reconcile(); assert.deepEqual(h.calls, ['undo:A', 'redo:A', 'commit:B']);
  assert.equal(h.pins[0].noteId, 'B'); assert.deepEqual(h.errors, []);
}
{
  const h = fixture(true); h.live.add('A'); h.live.add('B'); h.api.reconcile();
  assert.deepEqual(h.calls, ['undo:B', 'undo:A']); assert.equal(h.pins[0].noteId, 'A');
  h.live.delete('A'); h.live.delete('B'); h.api.reconcile();
  assert.deepEqual(h.calls, ['undo:B', 'undo:A', 'redo:A', 'commit:B', 'redo:B', 'commit:C']);
  assert.equal(h.pins[0].noteId, 'C'); assert.deepEqual(h.errors, []);
}
{
  const h = fixture(); h.live.add('A'); h.api.reconcile(); h.live.clear(); h.api.reconcile(); h.api.reconcile();
  assert.equal(h.errors.length, 1); assert.equal(h.pins[0].noteId, 'A');
  h.live.add('B'); h.api.reconcile(); assert.equal(h.pins[0].noteId, 'B');
}
{
  const h = fixture(); h.live.add('A'); h.receipts[0].pinMigration.rollback = () => { throw Error('config changed'); };
  h.api.reconcile(); h.api.reconcile(); assert.equal(h.errors.length, 1); assert.equal(h.pins[0].noteId, 'B');
}
{
  const h = fixture(); h.live.add('A');
  let active = false;
  h.receipts[0].isSourceActive = nativeSource => !!nativeSource && active;
  h.api.reconcile(); assert.deepEqual(h.calls, [], 'merged backing note must not trigger undo');
  active = true; h.api.reconcile(); assert.deepEqual(h.calls, ['undo:A']);
  active = false; h.api.reconcile(); assert.deepEqual(h.calls, ['undo:A', 'redo:A', 'commit:B']);
}
{
  const h = fixture(); h.receipts[0].isSourceActive = () => { throw Error('state unavailable'); };
  h.api.reconcile(); assert.deepEqual(h.calls, []); assert.equal(h.errors.length, 1);
}
{
  const h=fixture(), sync=[];
  h.receipts[0].onStateReconciled=direction=>sync.push(direction);
  h.live.add('A');h.api.reconcile();h.live.delete('A');h.api.reconcile();
  assert.deepEqual(sync,['restored','merged']);
}
{
  const h=fixture(), sync=[];h.receipts[0].pinMigration=null;
  h.receipts[0].onStateReconciled=direction=>sync.push(direction);
  h.live.add('A');h.api.reconcile();h.live.delete('A');h.api.reconcile();
  assert.deepEqual(sync,['restored','merged']);
}
{
  const h = fixture(), receipt = h.receipts[0]; let failIndex = true;
  receipt.onStateReconciled = () => { if (failIndex) throw Error('temporary index failure'); };
  h.live.add('A'); h.api.reconcile(); failIndex = false; h.api.reconcile();
  assert.deepEqual(h.calls, ['undo:A']);
  let verified = false, commits = 0, indexed = 0;
  receipt.pinMigration.verify = () => ({ success: verified });
  receipt.pinMigration.commit = () => ({ success: ++commits >= 2 });
  receipt.onStateReconciled = () => { indexed++; };
  h.live.delete('A'); h.api.reconcile(); assert.equal(commits, 0); assert.equal(indexed, 0);
  verified = true; h.api.reconcile(); assert.equal(indexed, 0);
  h.api.reconcile(); h.api.reconcile(); assert.equal(commits, 2); assert.equal(indexed, 1);
  assert.deepEqual(h.calls, ['undo:A', 'redo:A']);
}
{
  const h = fixture(true), first = h.receipts[0], second = h.receipts[1];
  h.live.add('A'); h.live.add('B');
  const rollback = second.pinMigration.rollback; second.pinMigration.rollback = () => ({ success: false });
  let attempts = 0; const original = first.pinMigration.rollback;
  first.pinMigration.rollback = () => { attempts++; return original(); };
  h.api.reconcile(); assert.equal(attempts, 0, 'dependent undo waits until the later merge is restored');
  second.pinMigration.rollback = rollback; h.api.reconcile(); assert.equal(h.pins[0].noteId, 'A');
  h.live.delete('A'); h.live.delete('B'); const apply = first.pinMigration.apply;
  first.pinMigration.apply = () => ({ success: false }); let later = 0; const next = second.pinMigration.apply;
  second.pinMigration.apply = () => { later++; return next(); };
  h.api.reconcile(); assert.equal(later, 0); first.pinMigration.apply = apply; h.api.reconcile();
  assert.equal(h.pins[0].noteId, 'C'); assert.equal(later, 1);
}
{
  const h = fixture(true); h.live.add('A'); h.live.add('B'); h.api.reconcile();
  h.live.delete('A'); h.live.delete('C');
  // B remains readable as an excerpt backing, but the actual destination C is gone.
  h.receipts[1].isSourceActive = () => false; h.api.reconcile();
  assert.equal(h.pins[0].noteId, 'A');
  let refreshed; h.receipts[0].onStateReconciled = (direction, target) => { refreshed = target; };
  h.live.add('C'); h.api.reconcile(); assert.equal(refreshed, 'C'); assert.equal(h.pins[0].noteId, 'C');
}
const main = fs.readFileSync(resolveRuntimePath('main.js'), 'utf8');
assert.match(main, /controllerWillLayoutSubviews:[\s\S]*?KnowledgeBaseMergeHistory\.schedule\(\)/);
assert.match(main, /onPopupMenuOnNote:[\s\S]*?KnowledgeBaseMergeHistory\.schedule\(\)/);
assert.doesNotMatch(source, /MNUtil\.(?:undo|redo)\(/);
(async () => {
  const h = fixture(), env = h.context.MNUtil; h.live.add('A');
  const turn = () => new Promise(resolve => setImmediate(resolve));
  env.delay = () => { throw Error('timer unavailable'); }; h.api.schedule(); await turn();
  let resume; env.delay = () => new Promise(resolve => { resume = resolve; });
  env._undoGroupingDepth = 1; h.api.schedule(); await turn(); resume(); await turn();
  assert.equal(h.calls.length, 0); env._undoGroupingDepth = 0; resume(); await turn();
  assert.deepEqual(h.calls, ['undo:A']);
  console.log('merge Pin history: context, chain ordering, phase retries, terminal targets and deferred reconciliation passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
