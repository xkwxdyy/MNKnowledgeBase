/* Small explicit plans over public note metadata. No notebook export or full inventory. */
var KnowledgeBaseScopedPlan = (function () {
  'use strict';
  const Core = KnowledgeBasePlanCore, Runtime = KnowledgeBasePlanRuntime;
  const clone = value => JSON.parse(Core.canonical(value)), same = Core.same;
  const SOURCES = ['main','intermediate','history-card','literature-classification'];
  let busy = false;
  function need(value, message) { if (!value) throw Error(message); }
  function keys(value, names) { need(value && typeof value === 'object' && !Array.isArray(value) && same(Object.keys(value).sort(), names.slice().sort()), 'scoped-invalid-fields'); }
  function id(value) { need(typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value), 'scoped-invalid-id'); }
  function title(value) { need(typeof value === 'string' && value.length <= 10000 && !/[\uD800-\uDFFF]/u.test(value) && !value.includes('\u0000'), 'scoped-invalid-title'); }
  function digest(value) { return KnowledgeBasePlanDigest.sha256(Core.canonical(value)); }
  function validate(plan) {
    Core.canonical(plan); keys(plan, ['schema','requestId','relationMode','indexSources','operations']); id(plan.requestId);
    need(plan.schema === 'mnkb.scoped-plan.v1' && plan.relationMode === 'preserve-fields', 'scoped-unsupported-plan');
    need(Array.isArray(plan.indexSources) && new Set(plan.indexSources).size === plan.indexSources.length && plan.indexSources.every(s => SOURCES.includes(s)), 'scoped-invalid-index-sources');
    need(Array.isArray(plan.operations) && plan.operations.length > 0 && plan.operations.length <= 3, 'scoped-operation-limit');
    const seen = new Set();
    for (const op of plan.operations) {
      need(op && ['move','rename'].includes(op.op), 'scoped-unsupported-operation');
      keys(op, op.op === 'rename' ? ['op','noteId','expectedTitle','title'] : ['op','noteId','expectedTitle','targetParentId','expectedTargetTitle']);
      id(op.noteId); title(op.expectedTitle); const key = op.op + ':' + op.noteId; need(!seen.has(key), 'scoped-duplicate-operation'); seen.add(key);
      if (op.op === 'rename') title(op.title); else { id(op.targetParentId); title(op.expectedTargetTitle); need(op.noteId !== op.targetParentId, 'scoped-self-parent'); }
    }
    return plan;
  }
  function epoch(owner) { return Number(owner._mnkbScopedEpoch) || 0; }
  function invalidate(owner) { owner._mnkbScopedEpoch = epoch(owner) + 1; }
  function context(owner, expected) {
    need(owner && owner.window === MNUtil.currentWindow && MNUtil.currentNotebookId && MNUtil.dbFolder, 'scoped-context-unavailable');
    const value = { studySetId: String(MNUtil.currentNotebookId), databaseFolder: MNUtil.dbFolder };
    need(!expected || same(value, expected), 'scoped-context-changed'); return value;
  }
  function paths(plan) { return Runtime.paths().directory + '/scoped/' + plan.requestId; }
  function previous(owner, plan) {
    const result = Runtime.readJSON(paths(plan) + '.json'); if (!result) return null;
    need(result.schema === 'mnkb.scoped-receipt.v1' && result.requestId === plan.requestId && result.planHash === digest(plan) && same(result.context, context(owner)), 'scoped-receipt-conflict');
    need(result.status === 'complete', 'scoped-prior-result-requires-inspection'); return result;
  }
  function capture(owner, ids) {
    const result = {};
    for (const noteId of [...ids].sort()) {
      const card = Runtime.captureLocalCard(owner, noteId);
      need(card.children.length <= 2000 && new Set(card.children).size === card.children.length, 'scoped-child-budget-or-duplicates');
      result[noteId] = card;
      need(Core.canonical(result).length <= 2 * 1024 * 1024, 'scoped-structure-budget');
    }
    return result;
  }
  function preview(owner, input) {
    const plan = validate(input), binding = context(owner), old = previous(owner, plan);
    if (old) return { replayed: true, receipt: clone(old) };
    need(!busy && !owner._searchMutationInFlight, 'scoped-busy');
    const ids = new Set(), cache = new Map(), affected = new Set();
    function read(noteId) {
      if (!cache.has(noteId)) { need(ids.size < 64, 'scoped-card-limit'); ids.add(noteId); cache.set(noteId, Runtime.captureLocalCard(owner, noteId)); }
      return cache.get(noteId);
    }
    function subtree(noteId, stack = new Set()) {
      need(!stack.has(noteId), 'scoped-cycle'); stack = new Set(stack); stack.add(noteId);
      const card = read(noteId); need(card.editable, 'scoped-protected-card'); affected.add(noteId);
      need(card.children.length <= 64, 'scoped-subtree-too-large');
      for (const child of card.children) { need(read(child).parentId === noteId, 'scoped-inconsistent-tree'); subtree(child, stack); }
    }
    for (const op of plan.operations) {
      const source = read(op.noteId); need(source.editable, 'scoped-protected-card'); need(source.title === op.expectedTitle, 'scoped-title-changed:' + op.noteId);
      affected.add(op.noteId);
      // Moving a whole branch and title-based inference both affect descendants.
      subtree(op.noteId);
      if (source.parentId) { const parent = read(source.parentId); need(parent.children.includes(op.noteId), 'scoped-inconsistent-tree'); }
      if (op.op === 'move') {
        const target = read(op.targetParentId); need(target.editable && target.title === op.expectedTargetTitle, 'scoped-target-changed-or-protected');
        const visited = new Set([op.noteId]); let ancestor = op.targetParentId;
        while (ancestor) { need(!visited.has(ancestor), 'scoped-cycle'); visited.add(ancestor); ancestor = read(ancestor).parentId; }
      }
    }
    const before = capture(owner, ids); need(same(before, Object.fromEntries([...cache].sort((a,b) => a[0] < b[0] ? -1 : 1))), 'scoped-state-changed-during-preview');
    const current = clone(before), steps = [];
    for (const op of plan.operations) {
      const card = current[op.noteId], changed = op.op === 'rename' ? card.title !== op.title : card.parentId !== op.targetParentId;
      const restore = { title: card.title, parentId: card.parentId, nextSiblingId: card.parentId ? (current[card.parentId].children[current[card.parentId].children.indexOf(card.id) + 1] || null) : null };
      if (changed) {
        if (op.op === 'move') { const seen = new Set([card.id]); let ancestor = op.targetParentId;
          while (ancestor) { need(!seen.has(ancestor), 'scoped-cycle'); seen.add(ancestor); need(current[ancestor], 'scoped-ancestor-missing'); ancestor = current[ancestor].parentId; } }
        if (op.op === 'rename') card.title = op.title;
        else { if (card.parentId) current[card.parentId].children = current[card.parentId].children.filter(id => id !== card.id);
          current[op.targetParentId].children.push(card.id); card.parentId = op.targetParentId; }
      }
      steps.push({ operation: clone(op), changed, restore, after: clone(current) });
    }
    context(owner, binding);
    return { schema: 'mnkb.scoped-preview.v1', planHash: digest(plan), context: binding, epoch: epoch(owner), before, steps, after: current, affectedIds: [...affected].sort(), cardCount: ids.size };
  }
  function describe(prepared) {
    if (prepared.replayed) return '该请求已经完成，本次不会再次修改卡片。';
    return prepared.steps.map((step,i) => {
      const op = step.operation;
      if (op.op === 'rename') return (i+1) + '. 标题：' + op.expectedTitle + ' → ' + op.title;
      const parent = prepared.before[op.noteId].parentId;
      return (i+1) + '. 移动：' + op.expectedTitle + '\n原父级：' + (parent ? prepared.before[parent].title : '顶层') + '\n目标父级：' + op.expectedTargetTitle;
    }).join('\n\n') + '\n\n仅调整标题和脑图父子位置，所属等模板字段保持原状。\n局部核验 ' + prepared.cardCount + ' 张卡片；执行前再次核验，整批支持原生撤销。';
  }
  async function apply(owner, input, prepared) {
    const plan = validate(input), old = previous(owner, plan); if (old) return { ...clone(old), replayed: true };
    need(prepared && !prepared.replayed && prepared.planHash === digest(plan), 'scoped-preview-required');
    context(owner, prepared.context); need(prepared.epoch === epoch(owner), 'scoped-scene-changed'); need(!busy && !owner._searchMutationInFlight, 'scoped-busy');
    need(same(capture(owner, Object.keys(prepared.before)), prepared.before), 'scoped-state-changed-after-preview');
    const path = paths(plan), record = { schema: 'mnkb.scoped-receipt.v1', requestId: plan.requestId, planHash: prepared.planHash, context: prepared.context,
      status: 'running', completed: [], nativeAttempted: false, requiresUndo: false, index: { status: 'pending', completed: [] } };
    const persist = () => Runtime.writeJSON(path + '.json', record);
    busy = true; owner._searchMutationInFlight = true;
    try {
      const membership = plan.indexSources.length ? Runtime.sourceMembership(owner) : new Map();
      const jobs = [];
      for (const id of prepared.affectedIds) for (const source of membership.get(id) || []) if (plan.indexSources.includes(source)) jobs.push({ id, source });
      need(jobs.length <= 64, 'scoped-index-job-budget');
      Runtime.writeJSON(path + '.before.json', { plan, prepared }); persist();
      let ran = false, finished = false, failure = null, current = prepared.before;
      MNUtil.undoGrouping(() => {
        ran = true;
        try {
          for (let i = 0; i < prepared.steps.length; i++) {
            context(owner, prepared.context); need(prepared.epoch === epoch(owner), 'scoped-scene-changed'); need(same(capture(owner, Object.keys(current)), current), 'scoped-state-changed-before-write');
            const step = prepared.steps[i], op = step.operation;
            if (step.changed) {
              record.nativeAttempted = true; record.active = i; persist();
              const source = MNUtil.getNoteById(op.noteId, false);
              if (op.op === 'rename') source.noteTitle = op.title;
              else MNNote.new(MNUtil.getNoteById(op.targetParentId, false), false).addChild(MNNote.new(source, false));
            }
            need(same(capture(owner, Object.keys(current)), step.after), 'scoped-native-result-mismatch');
            current = step.after; record.completed.push({ index: i, changed: step.changed, operation: op, restore: step.restore }); record.active = null; persist();
          }
          finished = true;
        } catch (error) { failure = error; }
      }, prepared.context.studySetId);
      need(ran && finished && !failure, failure ? String(failure.message || failure) : 'scoped-undo-group-not-synchronous');
      record.status = 'complete'; record.after = prepared.after; record.index.jobs = jobs; persist();
      Application.sharedInstance().refreshAfterDBChanged(prepared.context.studySetId);
      try {
        for (const job of jobs) {
          await MNUtil.delay(.01); context(owner, prepared.context); need(prepared.epoch === epoch(owner), 'scoped-scene-changed');
          need(same(capture(owner, Object.keys(prepared.after)), prepared.after), 'scoped-index-state-changed');
          const result = await owner.refreshSearchCardIndex(job.id, { indexSource: job.source, allowCardMutation: false, showErrorHUD: false, showSuccessHUD: false,
            expectedDbFolder: prepared.context.databaseFolder, expectedNotebookId: prepared.context.studySetId, reason: 'organization.scoped' });
          context(owner, prepared.context); need(prepared.epoch === epoch(owner), 'scoped-scene-changed'); need(result && result.success === true, 'scoped-index-refresh-failed');
          need(same(capture(owner, Object.keys(prepared.after)), prepared.after), 'scoped-index-mutated-cards');
          record.index.completed.push(job); persist();
        }
        record.index.status = 'complete';
      } catch (error) { record.index.status = 'failed'; record.index.error = String(error.message || error); }
      persist(); return clone(record);
    } catch (error) {
      record.status = 'failed'; record.error = String(error.message || error); record.requiresUndo = record.nativeAttempted;
      try { persist(); } catch (_) {}
      throw Error(record.error + (record.requiresUndo ? '；请执行原生撤销，不要重复导入。' : ''));
    } finally { busy = false; owner._searchMutationInFlight = false; }
  }
  return { validate, preview, describe, apply, invalidate };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseScopedPlan;
