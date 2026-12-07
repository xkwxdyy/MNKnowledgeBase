'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), crypto = require('node:crypto'), path = require('node:path');
const Core = require(resolveRuntimePath('KnowledgeBasePlanCore.js')), copy = v => JSON.parse(JSON.stringify(v)), hash = v => crypto.createHash('sha256').update(Core.canonical(v)).digest('hex');
const BIND = 'a'.repeat(64), PREFIX = 'wf-' + BIND.slice(0, 24) + '-create-', sources = ['main', 'intermediate', 'history-card', 'literature-classification'];
let checks = 0;
function fixture() {
  const files = new Map(), window = {}, owner = { window }, created = new Map(), receipts = new Map(), calls = []; let snapshots = 0, targetGuards = 0;
  const indexes = Object.fromEntries(sources.map(source => [source, { cards: [{ id: 'FOREIGN', title: 'foreign unchanged', usageScore: 2 }], metadata: { removedIds: ['FOREIGN-DELETED'] } }]));
  indexes.main.cards.push({ id: 'A', title: 'before A' }); indexes.intermediate.cards.push({ id: 'A', title: 'before A' }, { id: 'B', title: 'before B' });
  const state = { schema: 'mnkb.organization-snapshot.v2', studySetId: 'STUDY', complete: true, roots: ['A'], nodes: [
    { id: 'A', parentId: null, children: ['B'], title: 'original A', contentDigest: '1'.repeat(64) }, { id: 'B', parentId: 'A', children: [], title: 'original B', contentDigest: '2'.repeat(64) }], archive: { A: { native: { marker: true } }, B: { native: {} } } };
  function snapshot() { snapshots++; return { ...copy(state), revision: hash(state) }; }
  function membership() {
    const result = new Map();
    for (const source of sources) {
      const data = indexes[source], removed = new Set([...(data.removedIds || []), ...(data.metadata.removedIds || [])]);
      for (const card of data.cards) if (!removed.has(card.id)) { if (!result.has(card.id)) result.set(card.id, []); result.get(card.id).push(source); }
    }
    return result;
  }
  const prefixes = { 'intermediate-kb-index': 'intermediate', 'history-card-kb-index': 'history-card', 'literature-classification-kb-index': 'literature-classification' };
  const c = vm.createContext({ KnowledgeBasePlanCore: Core, Map, Set, Promise,
    MNUtil: { isfileExists: () => false, currentWindow: window, currentNotebookId: 'STUDY', dbFolder: '/db', getNoteById: id => created.get(id), string2data: str => ({ base64Encoding: () => Buffer.from(str).toString('base64') }), sha256FromBase64: str => crypto.createHash('sha256').update(Buffer.from(str, 'base64')).digest('hex') },
    KnowledgeBasePlanRuntime: { verifyIndexTarget(owner, baseline, id, databaseFolder) {
      targetGuards++;
      if (c.MNUtil.dbFolder !== databaseFolder || c.MNUtil.currentNotebookId !== baseline.studySetId || c.MNUtil.currentWindow !== owner.window) throw Error('organization-context-changed');
      if (!Core.same(state.nodes.find(n => n.id === id), baseline.nodes.find(n => n.id === id)) || !Core.same(state.archive[id], baseline.archive[id])) throw Error('organization-index-target-mutated-cards');
    }, paths: () => ({ directory: '/db/data/mnkb-organization' }), snapshot, sourceMembership: membership, readJSON: p => files.has(p) ? copy(files.get(p)) : null, writeJSON: (p, v) => files.set(p, copy(v)) },
    KnowledgeBasePlanCreate: { receipt: (owner, id) => copy(receipts.get(id) || null) },
    KnowledgeBaseIndexer: { loadIncrementalIndex: () => copy(indexes.main) }, IntermediateKnowledgeIndexer: { loadIncrementalIndex: prefix => copy(indexes[prefixes[prefix]]) }
  });
  function modify(id, options, remove) {
    const data = indexes[options.indexSource];
    data.cards = data.cards.filter(c => c.id !== id);
    data.metadata.removedIds = data.metadata.removedIds.filter(n => n !== id);
    if (remove) data.metadata.removedIds.push(id); else data.cards.push({ id, title: state.nodes.find(n => n.id === id).title });
  }
  owner.refreshSearchCardIndex = async (id, options) => { calls.push({ action: 'refresh', id, options }); modify(id, options, false); return { success: true }; };
  owner.removeSearchCardIndex = async (id, options) => { calls.push({ action: 'remove', id, options }); modify(id, options, true); return { success: true }; };
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBasePlanIndexRecovery.js'), 'utf8'), c);
  function receipt(start, ids, beforeRevision = snapshot().revision) {
    const requestId = PREFIX + start;
    const r = { schema: 'mnkb.create-receipt.v1', requestId, studySetId: 'STUDY', databaseFolder: '/db', storageDirectory: '/db/data/mnkb-organization', beforeRevision,
      afterRevision: 'b'.repeat(64), planHash: 'c'.repeat(64), status: 'complete', operationCount: ids.length, aliases: Object.fromEntries(ids.map((n, i) => ['N' + (start + i), n])), profile: { indexSources: ['intermediate'] } };
    const before = snapshot(), afterRaw = copy(state);
    for (const id of ids) { afterRaw.roots.push(id); afterRaw.nodes.push({ id, parentId: null, children: [], title: '', contentDigest: '4'.repeat(64) }); afterRaw.archive[id] = { native: {} }; }
    afterRaw.roots.sort(); afterRaw.nodes.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const after = { ...afterRaw, revision: hash(afterRaw) }; r.afterRevision = after.revision;
    files.set('/db/data/mnkb-organization/creations/' + requestId + '.before.json', before); files.set('/db/data/mnkb-organization/creations/' + requestId + '.after.json', after);
    receipts.set(requestId, r); files.set('/db/data/mnkb-organization/creations/' + requestId + '.json', r);
    return r;
  }
  return { c, owner, api: c.KnowledgeBasePlanIndexRecovery, state, files, indexes, calls, snapshot, created, receipts, receipt, get snapshots() { return snapshots; }, get targetGuards() { return targetGuards; } };
}
async function rejected(f, pattern, ids = []) { const count = f.calls.length; await assert.rejects(() => f.api.reconcile(f.owner, 'WORKFLOW', BIND, ids), pattern); assert.equal(f.calls.length, count); checks++; }
(async () => {
  {
    const legacy = fixture(), local = fixture();
    const wasmDigest = require(resolveRuntimePath('KnowledgeBasePlanDigest.js'));
    assert.equal(await wasmDigest.ready(), true);
    assert.equal(wasmDigest.backendName, 'hash-wasm@4.12.0');
    local.c.KnowledgeBasePlanDigest = wasmDigest;
    local.c.MNUtil.string2data = local.c.MNUtil.sha256FromBase64 = () => { throw Error('legacy-digest-must-not-run'); };
    const expected = legacy.api.capture(legacy.owner, 'WORKFLOW', BIND);
    const actual = local.api.capture(local.owner, 'WORKFLOW', BIND);
    assert.equal(Core.canonical(actual), Core.canonical(expected));
    const capturePayload = copy(actual); delete capturePayload.captureHash;
    assert.equal(actual.captureHash, hash(capturePayload));
    const before = local.snapshot();
    const legacyResult = await legacy.api.reconcile(legacy.owner, 'WORKFLOW', BIND, []);
    const localResult = await local.api.reconcile(local.owner, 'WORKFLOW', BIND, []);
    assert.equal(Core.canonical(localResult), Core.canonical(legacyResult));
    assert.equal(Core.canonical([...local.files]), Core.canonical([...legacy.files]));
    assert.equal(Core.canonical(local.snapshot()), Core.canonical(before));
    const calls = local.calls.length;
    assert.equal(Core.canonical(await local.api.reconcile(local.owner, 'WORKFLOW', BIND, [])), Core.canonical({ ...localResult, replayed: true }));
    assert.equal(local.calls.length, calls);
    assert.equal(Core.canonical([...local.files]), Core.canonical([...legacy.files]));
    const invalid = fixture(); invalid.c.KnowledgeBasePlanDigest = { sha256() { throw Error('local-digest-unavailable'); } };
    assert.throws(() => invalid.api.capture(invalid.owner, 'WORKFLOW', BIND), /local-digest-unavailable/);
    assert.equal(invalid.calls.length, 0); assert.equal(invalid.files.size, 0); checks++;
  }
  {
    const f = fixture(), captured = f.api.capture(f.owner, 'WORKFLOW', BIND);
    assert.deepEqual(copy(captured.memberships), { A: ['intermediate', 'main'], B: ['intermediate'] });
    assert.equal(f.calls.length, 0); assert.equal(f.files.size, 2);
    f.state.nodes[0].title = 'later'; assert.equal(f.api.capture(f.owner, 'WORKFLOW', BIND).captureHash, captured.captureHash);
    assert.throws(() => f.api.capture(f.owner, 'WORKFLOW', 'd'.repeat(64)), /binding-corrupt/);
    await rejected(f, /baseline-not-restored/); checks += 3;
  }
  {
    const f = fixture(), before = f.snapshot(); f.api.capture(f.owner, 'WORKFLOW', BIND);
    const r = f.receipt(0, ['NEW-1', 'NEW-2']); f.indexes.intermediate.cards.push({ id: 'NEW-1' }, { id: 'NEW-2' });
    const result = await f.api.reconcile(f.owner, 'WORKFLOW', BIND, [r.requestId]);
    assert.equal(result.status, 'complete'); assert.equal(result.jobCount, 5); assert.equal(result.cardsMutated, false);
    assert.equal(result.nativeVerification.rawRevisionMatched, true); assert.equal(f.snapshot().revision, before.revision);
    assert.equal(f.indexes.intermediate.cards.some(c => c.id.startsWith('NEW')), false);
    assert.equal(f.indexes.main.cards.find(c => c.id === 'FOREIGN').title, 'foreign unchanged');
    assert.ok(f.calls.every(call => call.options.allowCardMutation === false && call.options.expectedDbFolder === '/db' && call.options.expectedNotebookId === 'STUDY'));
    const count = f.calls.length; const replay = await f.api.reconcile(f.owner, 'WORKFLOW', BIND, [r.requestId]); assert.equal(replay.replayed, true); assert.equal(f.calls.length, count);
    checks += 8;
  }
  for (const drift of ['missing', 'edited', 'tombstone']) {
    const f = fixture(); f.api.capture(f.owner, 'WORKFLOW', BIND);
    assert.equal((await f.api.reconcile(f.owner, 'WORKFLOW', BIND, [])).status, 'complete');
    if (drift === 'missing') f.indexes.intermediate.cards = f.indexes.intermediate.cards.filter(row => row.id !== 'B');
    if (drift === 'edited') f.indexes.intermediate.cards.find(row => row.id === 'B').title = 'stale foreign edit';
    if (drift === 'tombstone') f.indexes.intermediate.metadata.removedIds.push('B');
    const calls = f.calls.length;
    await rejected(f, /completed-index-changed-or-unverified/);
    assert.equal(f.calls.length, calls, 'a stale completed receipt must not silently rebuild rows'); checks++;
  }
  {
    const f = fixture(); f.api.capture(f.owner, 'WORKFLOW', BIND); f.state.archive.A.native.marker = '1';
    const result = await f.api.reconcile(f.owner, 'WORKFLOW', BIND, []);
    assert.equal(result.status, 'complete'); assert.equal(result.nativeVerification.rawRevisionMatched, false); assert.match(result.nativeVerification.rawRepresentationDifference, /not asserted identical/); checks += 3;
  }
  for (const tamper of [f => { f.state.nodes[0].title = 'wrong'; }, f => { f.state.roots.reverse(); f.state.nodes[0].children = []; f.state.nodes[1].parentId = null; f.state.roots.push('B'); }, f => { f.state.nodes.pop(); delete f.state.archive.B; }]) {
    const f = fixture(); f.api.capture(f.owner, 'WORKFLOW', BIND); tamper(f); await rejected(f, /baseline-not-restored|snapshot|child-missing/);
  }
  {
    const f = fixture(); f.api.capture(f.owner, 'WORKFLOW', BIND); const r = f.receipt(0, ['NEW']); f.created.set('NEW', { notebookId: 'OTHER' });
    await rejected(f, /still-exists/, [r.requestId]); f.created.clear(); await rejected(f, /receipt-omitted/);
    await rejected(f, /outside-workflow/, ['arbitrary-other-receipt']);
    f.receipts.get(r.requestId).aliases.N0 = 'A'; await rejected(f, /id-collision/, [r.requestId]);
  }
  {
    const f = fixture(); f.api.capture(f.owner, 'WORKFLOW', BIND); let failures = 1;
    const original = f.owner.refreshSearchCardIndex; f.owner.refreshSearchCardIndex = async (...args) => failures-- > 0 ? { success: false } : original(...args);
    const failed = await f.api.reconcile(f.owner, 'WORKFLOW', BIND, []); assert.equal(failed.status, 'failed'); assert.equal(failed.completed.length, 0);
    const resumed = await f.api.reconcile(f.owner, 'WORKFLOW', BIND, []); assert.equal(resumed.status, 'complete'); assert.equal(resumed.completed.length, 3); checks += 4;
  }
  {
    const f = fixture(); f.api.capture(f.owner, 'WORKFLOW', BIND); const original = f.owner.refreshSearchCardIndex;
    f.owner.refreshSearchCardIndex = async (...args) => { const result = await original(...args); f.state.nodes[0].title = 'illegal mutation'; return result; };
    const result = await f.api.reconcile(f.owner, 'WORKFLOW', BIND, []); assert.equal(result.status, 'failed'); assert.match(result.error, /mutated-cards/); assert.equal(f.calls.length, 1); checks += 3;
  }
  {
    const f = fixture(); f.api.capture(f.owner, 'WORKFLOW', BIND); const original = f.owner.refreshSearchCardIndex;
    f.owner.refreshSearchCardIndex = async (...args) => { const result = await original(...args); f.indexes.main.cards.find(n => n.id === 'FOREIGN').title = 'illegal unrelated write'; return result; };
    const result = await f.api.reconcile(f.owner, 'WORKFLOW', BIND, []); assert.equal(result.status, 'failed'); assert.match(result.error, /unrelated-entries/); assert.equal(f.calls.length, 1); checks += 3;
  }
  {
    const f = fixture(); f.api.capture(f.owner, 'WORKFLOW', BIND); const original = f.owner.refreshSearchCardIndex;
    f.owner.refreshSearchCardIndex = async (...args) => { const result = await original(...args); f.c.MNUtil.dbFolder = '/other'; return result; };
    const result = await f.api.reconcile(f.owner, 'WORKFLOW', BIND, []); assert.equal(result.status, 'failed'); assert.match(result.error, /context-changed/); assert.equal(f.calls.length, 1); assert.equal(f.owner._searchMutationInFlight, false); checks += 4;
  }
  {
    const f = fixture(); f.api.capture(f.owner, 'WORKFLOW', BIND); f.c.KnowledgeBaseIndexer.loadIncrementalIndex = () => null; f.c.MNUtil.isfileExists = () => true;
    await rejected(f, /existing-index-unreadable/);
  }
  {
    const f = fixture(); f.api.capture(f.owner, 'WORKFLOW', BIND);
    f.owner.refreshSearchCardIndex = async (id, options) => {
      f.calls.push({ id, options }); const data = f.indexes[options.indexSource]; data.cards = data.cards.filter(c => c.id !== id); data.metadata.removedIds.push(id);
      return { success: true, skipped: true, reason: 'empty-content' };
    };
    const result = await f.api.reconcile(f.owner, 'WORKFLOW', BIND, []); assert.equal(result.status, 'complete'); assert.ok(result.completed.every(row => row.skipped)); checks += 2;
  }
  for (const corrupt of [result => result.completed.pop(), result => result.jobCount++, result => result.creationReceiptIds.push('OTHER'), result => result.createdIds.push('OTHER')]) {
    const f = fixture(); f.api.capture(f.owner, 'WORKFLOW', BIND); await f.api.reconcile(f.owner, 'WORKFLOW', BIND, []);
    const p = '/db/data/mnkb-organization/index-recovery/WORKFLOW.reconcile.json', result = f.files.get(p); corrupt(result);
    await rejected(f, /binding-conflict/);
  }
  {
    const f = fixture(); f.api.capture(f.owner, 'WORKFLOW', BIND); const r = f.receipt(0, Array.from({ length: 80 }, (_, i) => 'NEW-' + i));
    f.indexes.intermediate.cards.push(...Object.values(r.aliases).map(id => ({ id })));
    const count = f.snapshots; const result = await f.api.reconcile(f.owner, 'WORKFLOW', BIND, [r.requestId]);
    assert.equal(result.status, 'complete'); assert.equal(result.jobCount, 83); checks++;
    assert.equal(f.snapshots - count, 2, 'one full Native snapshot at each reconciliation boundary independent of jobs'); checks++;
    assert.equal(f.targetGuards, 9, 'all three old source jobs keep local guards before and after awaits/qualification'); checks++;
  }
  {
    const f = fixture(); f.api.capture(f.owner, 'WORKFLOW', BIND); const original = f.owner.refreshSearchCardIndex;
    // B is not touched by the first A job. The unrelated native side effect must
    // still fail the complete ending snapshot, even with no later B job.
    const capturedPath = '/db/data/mnkb-organization/index-recovery/WORKFLOW.capture.json';
    const captured = f.files.get(capturedPath); captured.memberships.B = [];
    const raw = { ...captured }; delete raw.captureHash; captured.captureHash = hash(raw);
    f.owner.refreshSearchCardIndex = async (...args) => { const result = await original(...args); f.state.archive.B.native.changed = true; return result; };
    const result = await f.api.reconcile(f.owner, 'WORKFLOW', BIND, []);
    assert.equal(result.status, 'failed'); assert.match(result.error, /index-recovery-index-mutated-cards/); checks++;
  }
  {
    const f = fixture(); f.api.capture(f.owner, 'WORKFLOW', BIND); const r = f.receipt(0, ['NEW']);
    const original = f.owner.refreshSearchCardIndex;
    f.owner.refreshSearchCardIndex = async (...args) => { const result = await original(...args); f.created.set('NEW', { notebookId: 'OTHER' }); return result; };
    const result = await f.api.reconcile(f.owner, 'WORKFLOW', BIND, [r.requestId]);
    assert.equal(result.status, 'failed'); assert.match(result.error, /created-card-still-exists/); assert.equal(f.calls.filter(c => c.action === 'remove').length, 0); checks++;
  }
  {
    const f = fixture(); f.api.capture(f.owner, 'WORKFLOW', BIND); const original = f.owner.refreshSearchCardIndex;
    f.owner.refreshSearchCardIndex = async (...args) => { const result = await original(...args); f.state.archive.B.native.unintended = 'body change'; return result; };
    const failed = await f.api.reconcile(f.owner, 'WORKFLOW', BIND, []);
    assert.equal(failed.status, 'failed'); checks++;
    const baseline = failed.nativeVerification.restoredRevision, count = f.calls.length;
    await assert.rejects(() => f.api.reconcile(f.owner, 'WORKFLOW', BIND, []), /restored-state-changed/); checks++;
    assert.equal(f.calls.length, count); assert.equal(f.files.get('/db/data/mnkb-organization/index-recovery/WORKFLOW.reconcile.json').nativeVerification.restoredRevision, baseline); checks++;
  }
  {
    const f = fixture(); f.state.schema = 'mnkb.organization-snapshot.v1';
    assert.throws(() => f.api.capture(f.owner, 'WORKFLOW', BIND), /snapshot-v1-read-only/);
    assert.equal(f.files.size, 0); assert.equal(f.calls.length, 0); checks++;
  }
  {
    const f = fixture(); f.api.capture(f.owner, 'WORKFLOW', BIND);
    const beforePath = '/db/data/mnkb-organization/index-recovery/WORKFLOW.before.json', capturePath = '/db/data/mnkb-organization/index-recovery/WORKFLOW.capture.json';
    const before = copy(f.files.get(beforePath)); before.schema = 'mnkb.organization-snapshot.v1'; delete before.revision; before.revision = hash(before); f.files.set(beforePath, before);
    const capture = copy(f.files.get(capturePath)); capture.beforeRevision = before.revision; capture.layoutHash = hash({ studySetId: before.studySetId, roots: before.roots, nodes: before.nodes.map(({id,parentId,children,title}) => ({id,parentId,children,title})) }); delete capture.captureHash; capture.captureHash = hash(capture); f.files.set(capturePath, capture);
    const preserved = JSON.stringify([...f.files]); await rejected(f, /snapshot-v1-read-only/); assert.equal(JSON.stringify([...f.files]), preserved); checks++;
  }
  {
    const f = fixture(); f.api.capture(f.owner, 'WORKFLOW', BIND); const r = f.receipt(0, ['NEW']);
    const file = '/db/data/mnkb-organization/creations/' + r.requestId + '.after.json', value = copy(f.files.get(file));
    value.schema = 'mnkb.organization-snapshot.v1'; delete value.revision; value.revision = hash(value); f.files.set(file, value); r.afterRevision = value.revision;
    const preserved = JSON.stringify([...f.files]); await rejected(f, /snapshot-v1-read-only/, [r.requestId]); assert.equal(JSON.stringify([...f.files]), preserved); checks++;
  }
  console.log('Index recovery: ' + checks + ' checks passed (membership, native restore, unrelated entries, read-only jobs, failure resume).');
})().catch(error => { console.error(error); process.exitCode = 1; });
