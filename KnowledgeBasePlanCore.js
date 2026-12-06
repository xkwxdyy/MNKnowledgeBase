/* JSON-only validation and deterministic previews; native writes belong to KnowledgeBasePlanRuntime. */
var KnowledgeBasePlanCore = (function () {
  'use strict';
  const limits = Object.freeze({ nodes: 20000, operations: 200, titleLength: 10000,
    projectedNodes: 2000000, jsonDepth: 100, jsonValues: 2000000 });
  const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
  function require(value, message) { if (!value) throw new Error(message); }
  function canonical(input) {
    const ancestors = new Set(); let values = 0;
    function visit(value, depth) {
      require(++values <= limits.jsonValues && depth <= limits.jsonDepth, 'json-limit-exceeded');
      if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
      if (typeof value === 'number') {
        require(Number.isFinite(value), 'invalid-json-number'); return JSON.stringify(value);
      }
      require(value && typeof value === 'object', 'invalid-json-value');
      require(!ancestors.has(value), 'cyclic-json-value');
      const array = Array.isArray(value), prototype = Object.getPrototypeOf(value);
      require(array || prototype === null || (Object.getPrototypeOf(prototype) === null && Object.prototype.toString.call(value) === '[object Object]'), 'plain-json-object-required');
      require(Object.getOwnPropertySymbols(value).length === 0, 'invalid-json-symbol');
      const names = Object.keys(value);
      if (array) require(names.length === value.length && names.every((key, index) => key === String(index)), 'invalid-json-array');
      for (const key of names) require(own(Object.getOwnPropertyDescriptor(value, key), 'value'), 'json-accessor-not-supported');
      ancestors.add(value);
      const result = array ? '[' + names.map(key => visit(value[key], depth + 1)).join(',') + ']'
        : '{' + names.sort().map(key => JSON.stringify(key) + ':' + visit(value[key], depth + 1)).join(',') + '}';
      ancestors.delete(value); return result;
    }
    return visit(input, 0);
  }
  const clone = value => JSON.parse(canonical(value));
  const same = (a, b) => canonical(a) === canonical(b);
  function keys(value, required, optional = []) {
    require(value && typeof value === 'object' && !Array.isArray(value), 'object-required');
    const actual = Object.keys(value);
    require(required.every(key => own(value, key)) &&
      (optional.length ? actual.every(key => required.includes(key) || optional.includes(key)) : actual.length === required.length), 'unsupported-or-missing-fields');
  }
  function id(value) { require(typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value), 'invalid-id'); }
  function ids(value) {
    require(Array.isArray(value), 'id-list-required'); value.forEach(id);
    require(new Set(value).size === value.length, 'duplicate-id');
  }
  function digest(value) { require(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value), 'sha256-required'); }
  function title(value) { require(typeof value === 'string' && value.length <= limits.titleLength, 'invalid-or-oversize-title'); }
  function validateSnapshot(input) {
    const result = clone(input);
    keys(result, ['schema', 'studySetId', 'complete', 'revision', 'roots', 'nodes', 'archive']);
    require(['mnkb.organization-snapshot.v1', 'mnkb.organization-snapshot.v2'].includes(result.schema) && result.complete === true, 'incomplete-or-unsupported-snapshot');
    id(result.studySetId); digest(result.revision); ids(result.roots);
    if (result.schema === 'mnkb.organization-snapshot.v2') {
      require(same(result.roots, result.roots.slice().sort()), 'snapshot-v2-roots-not-canonical');
    }
    require(Array.isArray(result.nodes) && result.nodes.length <= limits.nodes, 'snapshot-node-limit');
    const map = new Map();
    for (const node of result.nodes) {
      keys(node, ['id', 'parentId', 'children', 'title', 'contentDigest']);
      id(node.id); ids(node.children); title(node.title); digest(node.contentDigest);
      require(!map.has(node.id), 'duplicate-node');
      if (node.parentId !== null) id(node.parentId);
      map.set(node.id, node);
    }
    require(same(result.roots.slice().sort(), result.nodes.filter(node => node.parentId === null).map(node => node.id).sort()), 'root-inventory-mismatch');
    const listedChildren = new Set();
    for (const node of result.nodes) for (const child of node.children) {
      require(map.has(child) && map.get(child).parentId === node.id, 'child-missing-or-inconsistent');
      listedChildren.add(child);
    }
    for (const node of result.nodes) if (node.parentId !== null) require(listedChildren.has(node.id), 'parent-missing-or-inconsistent');
    const seen = new Set(), queue = result.roots.slice();
    while (queue.length) {
      const next = queue.pop(); require(!seen.has(next), 'cycle-or-repeated-node'); seen.add(next);
      for (const child of map.get(next).children) queue.push(child);
    }
    require(seen.size === map.size, 'unreachable-cycle');
    keys(result.archive, [...map.keys()]);
    for (const node of result.nodes) require(result.archive[node.id] && typeof result.archive[node.id] === 'object' && !Array.isArray(result.archive[node.id]), 'native-archive-required');
    result.nodes.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    return result;
  }
  function requireWritableSnapshot(input) {
    const result = validateSnapshot(input);
    require(result.schema === 'mnkb.organization-snapshot.v2', 'snapshot-v1-read-only');
    return result;
  }
  function projection(snapshot) {
    const value = { studySetId: snapshot.studySetId, roots: snapshot.roots, nodes: snapshot.nodes };
    // V1 read-only projections retain their historical shape and hashes.
    return clone(snapshot.schema === 'mnkb.organization-snapshot.v2' ? { schema: snapshot.schema, ...value } : value);
  }
  function referenceTitles(snapshot) {
    const known = new Set(snapshot.nodes.map(node => node.id)), result = new Map();
    for (const node of snapshot.nodes) {
      const reference = snapshot.archive[node.id].reference;
      if (!reference || reference.isReference !== true) continue;
      const sourceId = reference.resolvedSourceNoteId;
      if (typeof sourceId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(sourceId) || !known.has(sourceId) || sourceId === node.id) continue;
      // NativeScope resolves chains to a normal visible source. The core never guesses or follows another reference.
      const sourceReference = snapshot.archive[sourceId].reference;
      if (sourceReference && sourceReference.isReference === true) continue;
      if (!result.has(sourceId)) result.set(sourceId, []);
      result.get(sourceId).push(node.id);
    }
    return result;
  }
  function simulate(before, operation, aliases) {
    const after = clone(before), map = new Map(after.nodes.map(node => [node.id, node]));
    const source = map.get(operation.noteId); require(source, 'operation-node-missing');
    if (operation.op === 'rename') {
      source.title = operation.title;
      for (const aliasId of aliases.get(source.id) || []) map.get(aliasId).title = operation.title;
      return after;
    }
    const target = map.get(operation.targetParentId); require(target, 'operation-target-missing');
    for (let node = target; node; node = map.get(node.parentId)) require(node.id !== source.id, 'move-would-create-cycle');
    const positioned = own(operation, 'beforeSiblingId');
    if (positioned && operation.beforeSiblingId !== null) require(operation.beforeSiblingId !== source.id && target.children.includes(operation.beforeSiblingId), 'invalid-before-sibling');
    // Omitted positioning preserves an existing sibling position. Explicit null means append.
    if (source.parentId === target.id && !positioned) return after;
    const siblings = source.parentId === null ? after.roots : map.get(source.parentId).children;
    siblings.splice(siblings.indexOf(source.id), 1);
    const position = positioned && operation.beforeSiblingId !== null ? target.children.indexOf(operation.beforeSiblingId) : target.children.length;
    target.children.splice(position, 0, source.id); source.parentId = target.id;
    return after;
  }
  function inspectPlanData(input, writable) {
    const plan = clone(input);
    keys(plan, ['schema', 'requestId', 'studySetId', 'before', 'operations']);
    require(plan.schema === 'mnkb.organization-plan.v1', 'unsupported-plan-schema'); id(plan.requestId); id(plan.studySetId);
    const before = writable ? requireWritableSnapshot(plan.before) : validateSnapshot(plan.before);
    require(before.studySetId === plan.studySetId, 'cross-study-set-plan');
    require(Array.isArray(plan.operations) && plan.operations.length > 0 && plan.operations.length <= limits.operations, 'operation-limit');
    require(before.nodes.length * (plan.operations.length + 1) <= limits.projectedNodes, 'plan-projection-limit-split-batch');
    const sources = new Set(), steps = [], aliases = referenceTitles(before); let current = projection(before);
    for (const operation of plan.operations) {
      require(operation && ['move', 'rename'].includes(operation.op), 'unsupported-operation');
      if (operation.op === 'move') {
        keys(operation, ['op', 'noteId', 'targetParentId'], ['beforeSiblingId']); id(operation.targetParentId);
        if (own(operation, 'beforeSiblingId') && operation.beforeSiblingId !== null) id(operation.beforeSiblingId);
      } else { keys(operation, ['op', 'noteId', 'title']); title(operation.title); }
      id(operation.noteId);
      const key = operation.op + ':' + operation.noteId;
      require(!sources.has(key), 'duplicate-operation-source'); sources.add(key);
      const after = simulate(current, operation, aliases);
      const oldTitles = new Map(current.nodes.map(node => [node.id, node.title]));
      const relatedTitleChanges = operation.op === 'rename' ? after.nodes.filter(node => node.id !== operation.noteId && node.title !== oldTitles.get(node.id))
        .map(node => ({ noteId: node.id, sourceNoteId: operation.noteId, beforeTitle: oldTitles.get(node.id), afterTitle: node.title })) : [];
      steps.push({ operation, before: current, after, changed: !same(current, after), relatedTitleChanges }); current = after;
    }
    return { before, after: current, steps };
  }
  function inspectPlan(input) { return inspectPlanData(input, false); }
  function prepare(input) { return inspectPlanData(input, true); }
  // Recovery hints describe confirmed writes only. Applying a hint still requires a fresh native validation.
  function recovery(completed) {
    require(Array.isArray(completed), 'completed-list-required');
    return completed.filter(row => row.changed).slice().reverse().map(row => {
      const node = row.before.nodes.find(item => item.id === row.operation.noteId);
      require(node, 'recovery-node-missing');
      const result = { operationIndex: row.index, op: row.operation.op, noteId: node.id, before: clone(row.before), expectedCurrent: clone(row.after) };
      if (row.operation.op === 'rename') result.restoreTitle = node.title;
      else {
        result.restoreParentId = node.parentId;
        if (node.parentId === null && row.before.schema === 'mnkb.organization-snapshot.v2') {
          result.beforeSiblingId = null;
          result.rootPlacement = 'native-version-recovery-required';
        } else {
          const siblings = node.parentId === null ? row.before.roots : row.before.nodes.find(item => item.id === node.parentId).children;
          result.beforeSiblingId = siblings[siblings.indexOf(node.id) + 1] || null;
        }
      }
      return result;
    });
  }
  return { canonical, same, validateSnapshot, requireWritableSnapshot, projection, inspectPlan, prepare, recovery, limits };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBasePlanCore;
