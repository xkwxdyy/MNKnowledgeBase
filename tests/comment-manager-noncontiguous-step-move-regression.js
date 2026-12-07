'use strict';

const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const move = require(resolveRuntimePath('KnowledgeBaseCommentMove.js'));

// 1. Exhaustive verification of planStep across all selection masks, directions, and step counts (1..3)
for (let count = 1; count <= 6; count += 1) {
  for (let mask = 1; mask < (1 << count); mask += 1) {
    const selected = Array.from({ length: count }, (_, i) => i).filter((i) => mask & (1 << i));
    for (const direction of ['up', 'down']) {
      for (const steps of [1, 2, 3]) {
        const p = move.planStep(count, selected, direction, steps);
        // Permutation integrity
        assert.deepEqual(
          p.order.slice().sort((a, b) => a - b),
          Array.from({ length: count }, (_, i) => i),
        );
        // Relative order among selected items is strictly preserved
        assert.deepEqual(
          p.selectedIndices.map((idx) => p.order[idx]),
          selected,
        );
        // Relative order among unselected items is strictly preserved
        assert.deepEqual(
          p.order.filter((i) => !selected.includes(i)),
          Array.from({ length: count }, (_, i) => i).filter((i) => !selected.includes(i)),
        );
        // Replaying operations sequentially via move.plan produces the exact same final order
        let replayed = Array.from({ length: count }, (_, i) => i);
        for (const op of p.operations) {
          const single = move.plan(count, op.indices, op.targetIndex);
          replayed = single.order.map((idx) => replayed[idx]);
        }
        assert.deepEqual(replayed, p.order);
      }
    }
  }
}

// 2. Specific non-contiguous & boundary-packing scenarios
{
  // [1, 3] in [0, 1, 2, 3, 4] moving up 1 -> [0, 2]
  const up1 = move.planStep(5, [1, 3], 'up', 1);
  assert.equal(up1.changed, true);
  assert.deepEqual(Array.from(up1.order), [1, 0, 3, 2, 4]);
  assert.deepEqual(Array.from(up1.selectedIndices), [0, 2]);

  // [0, 2] moving up 1 -> #0 stays pinned at top while #2 packs right behind #0 -> [0, 1]
  const upPack = move.planStep(5, [0, 2], 'up', 1);
  assert.equal(upPack.changed, true);
  assert.deepEqual(Array.from(upPack.order), [0, 2, 1, 3, 4]);
  assert.deepEqual(Array.from(upPack.selectedIndices), [0, 1]);

  // [0, 1] moving up 1 -> already packed at top -> no-op
  const upNoop = move.planStep(5, [0, 1], 'up', 1);
  assert.equal(upNoop.changed, false);
  assert.equal(upNoop.operations.length, 0);

  // [1, 3] in [0, 1, 2, 3, 4] moving down 1 -> [2, 4]
  const down1 = move.planStep(5, [1, 3], 'down', 1);
  assert.equal(down1.changed, true);
  assert.deepEqual(Array.from(down1.order), [0, 2, 1, 4, 3]);
  assert.deepEqual(Array.from(down1.selectedIndices), [2, 4]);

  // [2, 4] moving down 1 -> #4 stays pinned at bottom while #2 packs into #3 -> [3, 4]
  const downPack = move.planStep(5, [2, 4], 'down', 1);
  assert.equal(downPack.changed, true);
  assert.deepEqual(Array.from(downPack.order), [0, 1, 3, 2, 4]);
  assert.deepEqual(Array.from(downPack.selectedIndices), [3, 4]);

  // [3, 4] moving down 1 -> already packed at bottom -> no-op
  const downNoop = move.planStep(5, [3, 4], 'down', 1);
  assert.equal(downNoop.changed, false);
}

// 3. Frontend triggerRowQuickMove dispatches simultaneous move on selected multi-selection vs single-row move on unselected card
{
  function createFrontendMoveHarness(selected) {
    const requests = [];
    const ui = {
      console,
      KnowledgeBaseCommentMove: move,
      window: { addEventListener() {} },
      document: { activeElement: null, documentElement: { classList: { toggle() {} } } },
      state: {
        noteId: 'fixture',
        revision: 'r1',
        pendingMutations: new Map(),
        comments: Array.from({ length: 6 }, (_, index) => ({ index, text: `C${index}` })),
        fields: [],
        selectedIndices: new Set(selected),
        collapsedFields: new Set(),
      },
      dom: {},
      htmlMDGroupCollapsedIds: new Set(),
      commentCardNodeMap: new Map(),
      fieldHeaderByIndexMap: new Map(),
      normalizeCommentIndex: Number,
      getCommentPositionByIndex: (index) => index,
      getAppendTargetIndex: () => 6,
      getUniqueSortedIndices: (set) => Array.from(set).sort((a, b) => a - b),
      getSelectedContiguousBlock() {
        const indices = Array.from(ui.state.selectedIndices).sort((a, b) => a - b);
        if (!indices.length) return null;
        const contiguous = indices.every((v, i) => i === 0 || v === indices[i - 1] + 1);
        return { indices, contiguous, startPos: indices[0], endPos: indices[indices.length - 1] };
      },
      requireNoteId: () => ui.state.noteId,
      showToast() {},
      debugLog() {},
      formatLogPayload() {},
      notifyCommentInteractionSettled() {},
      syncHtmlMDGroupCollapseVisibility() {},
      captureCommentViewState: () => ({ selected: [], expanded: [] }),
      replaceSelection: (indices) => { ui.state.selectedIndices = new Set(indices); },
      restoreSafeSelection() {},
      applyDeferredCommentSnapshotIfReady() {},
      sendURLToNative(action, params) { requests.push({ action, params }); },
    };
    vm.createContext(ui);
    for (const file of ['actions-move.js', 'interactions.js', 'bridge-api.js']) {
      vm.runInContext(fs.readFileSync(resolveRuntimePath(`scripts/comment-manager/${file}`), 'utf8'), ui);
    }
    ui.Bridge = ui.window.Bridge;
    ui.updateUI = ui.applyCommentFilters = () => {};
    return { ui, requests };
  }

  // Clicking quick-move on selected card #4 in non-contiguous selection [1, 4] -> stepDirection='up' for [1, 4]
  const multi = createFrontendMoveHarness([1, 4]);
  multi.ui.triggerRowQuickMove(4, 'up');
  assert.equal(multi.requests.length, 1);
  assert.deepEqual(JSON.parse(multi.requests[0].params.indexArr), [1, 4]);
  assert.equal(multi.requests[0].params.stepDirection, 'up');
  assert.equal(multi.requests[0].params.steps, 1);
  assert.equal(multi.requests[0].params.preferredOriginalIndex, 4);

  // Clicking quick-move on unselected card #2 while [1, 4] is selected -> moves only [2], keeping single-row contract
  const single = createFrontendMoveHarness([1, 4]);
  single.ui.triggerRowQuickMove(2, 'down');
  assert.equal(single.requests.length, 1);
  assert.deepEqual(JSON.parse(single.requests[0].params.indexArr), [2]);
  assert.equal('stepDirection' in single.requests[0].params, false);
}

// 4. Native controller moveComments with stepDirection executes all runs inside ONE undoGrouping
{
  const source = fs.readFileSync(resolveRuntimePath('knowledgebaseWebController.js'), 'utf8');
  const start = source.indexOf('knowledgebaseWebController.prototype.moveCommentsToField =');
  const end = source.indexOf('\n/**', source.indexOf('knowledgebaseWebController.prototype.moveComments =', start));

  (async () => {
    let undoGroups = 0;
    let moveCalls = 0;
    const note = {
      noteId: 'note-step',
      comments: [
        { type: 'TextNote', text: 'A0' },
        { type: 'TextNote', text: 'B1' },
        { type: 'HtmlNote', text: '证明' },
        { type: 'TextNote', text: 'C3' },
        { type: 'TextNote', text: 'D4' },
      ],
      moveCommentsByIndexArr(indices, target) {
        moveCalls += 1;
        const p = move.plan(this.comments.length, indices, target);
        this.comments = p.order.map((i) => this.comments[i]);
      },
      refresh() {},
    };

    const context = {
      KnowledgeBaseCommentMove: move,
      knowledgebaseWebController: function () {},
      MNNote: { new: () => note },
      MNUtil: {
        undoGrouping(fn) {
          undoGroups += 1;
          fn();
        },
      },
      KnowledgeBaseTemplate: {
        parseNoteComments: () => ({ htmlCommentsObjArr: [{ index: 2, text: '证明' }] }),
        normalizeFieldName: (s) => s,
        resolveFieldName: (s) => s,
        getNoteType: () => '命题',
        extractMarginNoteLinksFromComments: () => [],
        processExtractedMarginNoteLinks() {},
      },
    };
    vm.createContext(context);
    vm.runInContext(source.slice(start, end), context);

    const controller = new context.knowledgebaseWebController();
    controller.loadCommentData = async () => {};
    controller.getCommentDataRevision = () => move.signature(note.comments);

    // Move non-contiguous [1, 4] up by 1 step (crosses field header at index 2 for #4 -> index 3)
    const res = await controller.moveComments('note-step', [1, 4], 0, {
      stepDirection: 'up',
      steps: 1,
      preferredOriginalIndex: 4,
    });

    assert.equal(undoGroups, 1, 'non-contiguous step move must execute in a single undoGrouping');
    assert.equal(moveCalls, 2, 'two disjoint runs perform two moveCommentsByIndexArr calls inside the single undo group');
    assert.deepEqual(note.comments.map((c) => c.text), ['B1', 'A0', '证明', 'D4', 'C3']);
    assert.deepEqual(Array.from(res.selectedIndices), [0, 3]);
    assert.equal(res.preferredCommentIndex, 3);
    console.log('comment manager non-contiguous step move regression ok');
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
