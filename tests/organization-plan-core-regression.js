'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const vm = require('node:vm');
const Core = require(resolveRuntimePath('KnowledgeBasePlanCore.js', process.env.MNKB_TEST_ROOT || path.resolve(__dirname, '..')));
const copy = value => JSON.parse(JSON.stringify(value));
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
let checks = 0;
function equal(actual, expected, label) { assert.deepEqual(actual, expected, label); checks++; }
function rejects(action, pattern = /./) { assert.throws(action, pattern); checks++; }
function fixture() {
  const rows = [['r', null, ['a', 'b', 'd', 'empty']], ['a', 'r', ['leaf']], ['b', 'r', []],
    ['d', 'r', []], ['empty', 'r', []], ['leaf', 'a', []], ['second-root', null, []]];
  const value = { schema: 'mnkb.organization-snapshot.v2', studySetId: 'fixture', complete: true,
    revision: hash('native raw snapshot'), roots: ['r', 'second-root'], nodes: rows.map(([id, parentId, children]) =>
      ({ id, parentId, children, title: id === 'empty' ? '' : 'same title', contentDigest: hash('immutable:' + id) })), archive: {} };
  rows.forEach(([id]) => { value.archive[id] = { native: { comments: [{ text: 'μ(X)=1', fieldLabel: true }], image: id === 'empty' ? { sha256: hash('real image'), rects: [[1, 2, 3, 4]] } : null }, relations: { manual: ['external'] } }; });
  return value;
}
function plan(operations, before = fixture()) {
  return { schema: 'mnkb.organization-plan.v1', requestId: 'request-1', studySetId: 'fixture', before,
    operations: operations || [{ op: 'move', noteId: 'a', targetParentId: 'b' }] };
}
function node(projection, id) { return projection.nodes.find(item => item.id === id); }
{
  const source = plan([{ op: 'move', noteId: 'a', targetParentId: 'b' }, { op: 'rename', noteId: 'a', title: '测度空间 (X, Σ, μ)' },
    { op: 'move', noteId: 'empty', targetParentId: 'a' }]);
  const saved = copy(source), result = Core.prepare(source);
  equal(source, saved, 'preflight cannot mutate input, native fields or archives');
  equal(node(result.after, 'a').parentId, 'b');
  equal(node(result.after, 'a').children, ['leaf', 'empty'], 'moving a parent retains its full ordered subtree');
  equal(node(result.after, 'a').title, '测度空间 (X, Σ, μ)');
  equal(node(result.after, 'empty').title, '', 'untitled media nodes are included');
  equal(node(result.after, 'a').contentDigest, node(result.before, 'a').contentDigest, 'rename only changes title projection');
  equal(result.before.archive, saved.before.archive, 'raw comments, manual relations and media archive survive preflight');
  equal(result.steps.map(step => step.changed), [true, true, true]);
  equal(result.steps[1].before, result.steps[0].after, 'operations are simulated in submission order');
  equal(result.after.nodes.map(item => item.id), ['a', 'b', 'd', 'empty', 'leaf', 'r', 'second-root'], 'node serialization is deterministic');
}
{
  const sameParent = Core.prepare(plan([{ op: 'move', noteId: 'a', targetParentId: 'r' }]));
  equal(sameParent.steps[0].changed, false, 'omitted position never silently reorders siblings');
  const append = Core.prepare(plan([{ op: 'move', noteId: 'a', targetParentId: 'r', beforeSiblingId: null }]));
  equal(node(append.after, 'r').children, ['b', 'd', 'empty', 'a'], 'explicit null appends within the existing parent');
  const anchored = Core.prepare(plan([{ op: 'move', noteId: 'empty', targetParentId: 'r', beforeSiblingId: 'a' }]));
  equal(node(anchored.after, 'r').children, ['empty', 'a', 'b', 'd'], 'explicit anchor restores exact sibling position');
  const already = Core.prepare(plan([{ op: 'move', noteId: 'b', targetParentId: 'r', beforeSiblingId: 'd' }]));
  equal(already.steps[0].changed, false, 'already placed sibling is a no-op');
  const moveRoot = Core.prepare(plan([{ op: 'move', noteId: 'second-root', targetParentId: 'a', beforeSiblingId: 'leaf' }]));
  equal(moveRoot.after.roots, ['r'], 'moving a root updates the full root inventory');
  equal(node(moveRoot.after, 'a').children, ['second-root', 'leaf']);
  const noRename = Core.prepare(plan([{ op: 'rename', noteId: 'empty', title: '' }]));
  equal(noRename.steps[0].changed, false);
}
for (const mutate of [
  p => { p.schema = 'old'; }, p => { p.requestId = '../path'; }, p => { p.studySetId = 'other'; },
  p => { p.unexpected = true; }, p => { p.operations = []; }, p => { p.operations[0].op = 'delete'; },
  p => { p.operations[0].op = 'merge'; }, p => { p.operations[0].targetParentId = null; },
  p => { p.operations[0].targetParentId = 'missing'; }, p => { p.operations[0].noteId = 'missing'; },
  p => { p.operations[0].targetParentId = 'leaf'; }, p => { p.operations[0].targetParentId = 'a'; },
  p => { p.operations[0].beforeSiblingId = 'leaf'; }, p => { p.operations[0].beforeSiblingId = 'a'; },
  p => { p.operations[0].beforeSiblingId = 'missing'; }, p => { p.operations[0].title = 'unexpected'; },
  p => { p.operations.push({ ...p.operations[0], targetParentId: 'd' }); },
  p => { p.operations.push({ op: 'move', noteId: 'b', targetParentId: 'leaf' }); },
  p => { p.operations = [{ op: 'rename', noteId: 'a', title: 'new', targetParentId: 'b' }]; },
  p => { p.operations = [{ op: 'rename', noteId: 'a', title: 'new' }, { op: 'rename', noteId: 'a', title: 'another' }]; },
  p => { p.operations = [{ op: 'rename', noteId: 'a', title: 5 }]; },
  p => { p.operations = [{ op: 'rename', noteId: 'a', title: 'x'.repeat(Core.limits.titleLength + 1) }]; },
  p => { p.operations = Array.from({ length: Core.limits.operations + 1 }, () => ({ op: 'rename', noteId: 'a', title: 'new' })); },
]) { const value = plan(); mutate(value); rejects(() => Core.prepare(value)); }
for (const mutate of [
  s => { s.complete = false; }, s => { s.schema = 'mnkb.move-snapshot.v0'; },
  s => { s.revision = 'short'; }, s => { s.nodes[0].contentDigest = 'short'; },
  s => { s.nodes[0].extra = true; }, s => { s.nodes.push(copy(s.nodes[0])); },
  s => { s.nodes.pop(); }, s => { s.roots.reverse(); s.roots.push('r'); },
  s => { s.roots = ['r']; }, s => { s.nodes[0].children.push('a'); },
  s => { s.nodes[0].children.push('missing'); }, s => { node(s, 'leaf').parentId = 'missing'; },
  s => { node(s, 'leaf').parentId = 'b'; }, s => { delete s.archive.leaf; },
  s => { s.archive.missing = {}; }, s => { s.archive.leaf = null; },
  s => { node(s, 'a').parentId = 'leaf'; node(s, 'leaf').children = ['a']; node(s, 'r').children.splice(0, 1); },
]) { const value = fixture(); mutate(value); rejects(() => Core.validateSnapshot(value)); }
{
  const ordered = fixture(), reversed = copy(ordered); reversed.roots.reverse();
  rejects(() => Core.validateSnapshot(reversed), /snapshot-v2-roots-not-canonical/, 'v2 serialized root sets must already be canonical');
  equal(reversed.roots, ['second-root', 'r'], 'validation cannot silently sort the supplied snapshot');
  const shuffled = copy(ordered); shuffled.nodes.reverse();
  equal(Core.validateSnapshot(shuffled), Core.validateSnapshot(ordered), 'node inventory order does not change the tree');
  const external = vm.runInNewContext('(' + JSON.stringify(ordered) + ')');
  equal(Core.validateSnapshot(external), Core.validateSnapshot(ordered), 'plain JSON can cross a runtime boundary');
  const projection = Core.projection(ordered); projection.nodes[0].children.pop();
  equal(ordered.nodes[0].children.length, 4, 'projection cannot mutate the original tree');
  equal(Core.projection(ordered).schema, 'mnkb.organization-snapshot.v2', 'v2 projections bind their snapshot semantics');
  const childOrder = fixture(); node(childOrder, 'r').children.reverse();
  equal(node(Core.validateSnapshot(childOrder), 'r').children, ['empty', 'd', 'b', 'a'], 'root-set canonicalization never sorts child arrays');
  equal(Core.same(Core.projection(ordered), Core.projection(childOrder)), false, 'physical child order remains significant');
}
{
  const legacy = fixture(); legacy.schema = 'mnkb.organization-snapshot.v1'; legacy.roots.reverse();
  legacy.nodes.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const withoutRevision = copy(legacy); delete withoutRevision.revision;
  legacy.revision = hash(Core.canonical(withoutRevision));
  const raw = Core.canonical(legacy), input = copy(legacy), validated = Core.validateSnapshot(legacy);
  equal(Core.canonical(validated), raw, 'v1 archived canonical bytes remain unchanged');
  equal(validated.revision, legacy.revision, 'v1 original revision is not replaced');
  equal(validated.roots, ['second-root', 'r'], 'v1 ordered-root semantics remain readable');
  equal(legacy, input, 'legacy validation does not mutate the supplied archive');
  const legacyProjection = { studySetId: legacy.studySetId, roots: legacy.roots, nodes: legacy.nodes };
  equal(Core.projection(legacy), legacyProjection, 'v1 read-only projection retains its old shape');
  equal(hash(Core.canonical(Core.projection(legacy))), hash(Core.canonical(legacyProjection)), 'v1 projection hash is not reinterpreted');
  const otherLegacyOrder = copy(legacy); otherLegacyOrder.roots.reverse();
  equal(Core.same(Core.validateSnapshot(legacy), Core.validateSnapshot(otherLegacyOrder)), false, 'v1 root order remains significant');
  rejects(() => Core.requireWritableSnapshot(legacy), /snapshot-v1-read-only/);
  rejects(() => Core.prepare(plan([{ op: 'rename', noteId: 'a', title: 'new' }], legacy)), /snapshot-v1-read-only/);
  const legacyPlan = plan([{ op: 'rename', noteId: 'a', title: 'read-only simulation' }], legacy), savedLegacyPlan = copy(legacyPlan);
  const inspected = Core.inspectPlan(legacyPlan);
  equal(node(inspected.after, 'a').title, 'read-only simulation', 'legacy plans remain inspectable without becoming writable');
  equal(Object.hasOwn(inspected.after, 'schema'), false, 'legacy inspection preserves its schema-less projection');
  equal(legacyPlan, savedLegacyPlan, 'read-only legacy inspection preserves all input archive bytes');
  rejects(() => Core.inspectPlan(plan([{ op: 'delete', noteId: 'a' }], legacy)), /unsupported-operation/);
  equal(Core.inspectPlan(plan()).after, Core.prepare(plan()).after, 'v2 read-only and writable preparation share one simulation');
  equal(Core.requireWritableSnapshot(fixture()).schema, 'mnkb.organization-snapshot.v2');
  const v2 = fixture(); v2.nodes.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const sameLayoutV1 = copy(v2); sameLayoutV1.schema = 'mnkb.organization-snapshot.v1';
  equal(Core.same(Core.projection(v2), Core.projection(sameLayoutV1)), false, 'identical layout does not erase the v2 projection version');
}
{
  const circular = {}; circular.self = circular;
  const sparse = []; sparse.length = 1;
  const arrayExtra = []; arrayExtra.extra = true;
  let getterCalls = 0; const getter = {}; Object.defineProperty(getter, 'value', { enumerable: true, get() { getterCalls++; return 1; } });
  const deep = {}; let cursor = deep; for (let i = 0; i < Core.limits.jsonDepth + 1; i++) cursor = cursor.next = {};
  for (const invalid of [undefined, NaN, Infinity, BigInt(1), () => {}, new Date(), new Map(), sparse, arrayExtra, circular, getter, deep, { value: undefined }, { [Symbol('hidden')]: 1 }]) rejects(() => Core.canonical(invalid));
  equal(getterCalls, 0, 'validation never invokes an input accessor');
  equal(Core.canonical({ z: 1, a: [true, null, 'μ'] }), '{"a":[true,null,"μ"],"z":1}');
}
{
  const prepared = Core.prepare(plan([{ op: 'move', noteId: 'b', targetParentId: 'a' }, { op: 'rename', noteId: 'a', title: 'new' }]));
  const completed = prepared.steps.map((step, index) => ({ ...step, index }));
  const hints = Core.recovery(completed);
  equal(hints.map(hint => hint.op), ['rename', 'move'], 'compensation hints reverse confirmed execution order');
  equal(hints[0].restoreTitle, 'same title'); equal(hints[1].restoreParentId, 'r'); equal(hints[1].beforeSiblingId, 'd', 'old successor is retained for exact position compensation');
  equal(Object.hasOwn(hints[1], 'rootPlacement'), false, 'ordinary child recovery retains its physical sibling contract');
  equal(Core.recovery([{ ...completed[0], changed: false }]), [], 'no-op does not create a recovery write');
}
{
  const operations = [{ op: 'move', noteId: 'r', targetParentId: 'second-root' }];
  const prepared = Core.prepare(plan(operations));
  equal(prepared.after.roots, ['second-root'], 'moving a canonical root removes only its root membership');
  const hint = Core.recovery([{ ...prepared.steps[0], index: 0 }])[0];
  equal({ restoreParentId: hint.restoreParentId, beforeSiblingId: hint.beforeSiblingId, rootPlacement: hint.rootPlacement },
    { restoreParentId: null, beforeSiblingId: null, rootPlacement: 'native-version-recovery-required' },
    'v2 canonical root IDs are never interpreted as physical root positioning hints');
  const legacy = fixture(); legacy.schema = 'mnkb.organization-snapshot.v1';
  const readOnly = Core.inspectPlan(plan(operations, legacy));
  const legacyHint = Core.recovery([{ ...readOnly.steps[0], index: 0 }])[0];
  equal(legacyHint.beforeSiblingId, 'second-root', 'v1 archived root hints retain their original bytes');
  equal(Object.hasOwn(legacyHint, 'rootPlacement'), false, 'v1 historical hint fields are not extended');
}
{
  const empty = fixture(); empty.nodes = []; empty.roots = []; empty.archive = {};
  equal(Core.validateSnapshot(empty).nodes, [], 'an empty study set is a complete readable snapshot');
  rejects(() => Core.prepare(plan(undefined, empty)), /node-missing/);
  const large = fixture();
  large.nodes = [{ id: 'r', parentId: null, children: [], title: '', contentDigest: hash('root') }]; large.roots = ['r']; large.archive = { r: {} };
  for (let index = 0; index < 10000; index++) {
    const id = 'n' + index; large.nodes[0].children.push(id); large.nodes.push({ id, parentId: 'r', children: [], title: '', contentDigest: hash(id) }); large.archive[id] = {};
  }
  const operations = Array.from({ length: Core.limits.operations }, (_, index) => ({ op: 'rename', noteId: 'n' + index, title: 'new' }));
  rejects(() => Core.prepare(plan(operations, large)), /projection-limit-split-batch/, 'large complete trees require bounded batches rather than truncation');
  large.nodes = Array(Core.limits.nodes + 1).fill(large.nodes[1]);
  rejects(() => Core.validateSnapshot(large), /snapshot-node-limit/);
}
{
  const before = fixture();
  before.archive.a.reference = { isReference: false, resolvedSourceNoteId: 'a' };
  for (const id of ['b', 'd']) before.archive[id].reference = { isReference: true, resolvedSourceNoteId: 'a', authority: 'native-test' };
  before.archive.empty.reference = { isReference: false, resolvedSourceNoteId: 'a', originNoteId: 'a' };
  const saved = copy(before), renamed = Core.prepare(plan([{ op: 'rename', noteId: 'a', title: '测度空间 (X, Σ, μ)' }], before));
  equal(['a', 'b', 'd'].map(id => node(renamed.after, id).title), Array(3).fill('测度空间 (X, Σ, μ)'), 'normal-source title changes appear in every native reference alias');
  equal(node(renamed.after, 'empty').title, '', 'independent clone does not follow a source title merely because its origin matches');
  equal(renamed.steps[0].relatedTitleChanges, [
    { noteId: 'b', sourceNoteId: 'a', beforeTitle: 'same title', afterTitle: '测度空间 (X, Σ, μ)' },
    { noteId: 'd', sourceNoteId: 'a', beforeTitle: 'same title', afterTitle: '测度空间 (X, Σ, μ)' }], 'preview exposes every dependent visible-title change');
  const structure = value => value.nodes.map(n => ({ id: n.id, parentId: n.parentId, children: n.children, contentDigest: n.contentDigest })).sort((a, b) => a.id.localeCompare(b.id));
  equal(structure(renamed.after), structure(before), 'alias title projection never changes physical hierarchy or immutable content digests');
  equal(renamed.before.archive, saved.archive, 'reference authority and all other archived native fields are preserved');
  equal(before, saved, 'preflight does not rewrite reference metadata supplied by NativeScope');
  const unchanged = Core.prepare(plan([{ op: 'rename', noteId: 'a', title: 'same title' }], before));
  equal(unchanged.steps[0].changed, false); equal(unchanged.steps[0].relatedTitleChanges, []);
  const sequence = Core.prepare(plan([{ op: 'rename', noteId: 'a', title: 'new source' }, { op: 'move', noteId: 'a', targetParentId: 'second-root' }, { op: 'rename', noteId: 'empty', title: 'clone only' }], before));
  equal(sequence.steps[1].before.nodes.filter(n => ['b', 'd'].includes(n.id)).map(n => n.title), ['new source', 'new source'], 'later steps use the updated reference-title projection');
  equal(node(sequence.after, 'a').parentId, 'second-root'); equal(node(sequence.after, 'empty').title, 'clone only');
  equal(sequence.steps[1].relatedTitleChanges, [], 'moves introduce no dependent title writes');
  rejects(() => Core.prepare(plan([{ op: 'rename', noteId: 'a', title: 'new' }, { op: 'rename', noteId: 'a', title: 'again' }], before)), /duplicate-operation-source/);
  const directAlias = Core.prepare(plan([{ op: 'rename', noteId: 'b', title: 'alias target' }], before));
  equal(node(directAlias.after, 'a').title, 'same title', 'the pure preview does not infer source mutation from a direct reference operation; Runtime must reject the protected operation');
  equal(node(directAlias.after, 'd').title, 'same title');
}
{
  for (const value of [false, 'true', 1, null]) {
    const before = fixture(); before.archive.b.reference = { isReference: value, resolvedSourceNoteId: 'a' };
    const result = Core.prepare(plan([{ op: 'rename', noteId: 'a', title: 'new' }], before));
    equal(node(result.after, 'b').title, 'same title', 'only a strict true reference flag creates alias propagation');
  }
  for (const sourceId of ['EXTERNAL-SOURCE', '../invalid-source', null]) {
    const before = fixture(); before.archive.b.reference = { isReference: true, resolvedSourceNoteId: sourceId };
    const result = Core.prepare(plan([{ op: 'rename', noteId: 'a', title: 'new' }], before));
    equal(node(result.after, 'b').title, 'same title', 'external or invalid source IDs never become implicit write targets');
  }
  const external = fixture(); external.archive.b.reference = { isReference: true, resolvedSourceNoteId: 'EXTERNAL-SOURCE' };
  rejects(() => Core.prepare(plan([{ op: 'rename', noteId: 'EXTERNAL-SOURCE', title: 'new' }], external)), /operation-node-missing/);
  const chain = fixture(); chain.archive.b.reference = { isReference: true, resolvedSourceNoteId: 'a' }; chain.archive.d.reference = { isReference: true, resolvedSourceNoteId: 'b' };
  const result = Core.prepare(plan([{ op: 'rename', noteId: 'a', title: 'new' }], chain));
  equal(node(result.after, 'b').title, 'new'); equal(node(result.after, 'd').title, 'same title', 'Core does not resolve unnormalized native reference chains');
}
console.log(`organization plan core: ${checks} validation, positioning, immutable-content and recovery scenarios passed`);
