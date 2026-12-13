#!/usr/bin/env node
'use strict';

const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(resolveRuntimePath('KnowledgeBaseReviewQueue.js'), 'utf8');

function note(noteId, type, links = [], extra = {}) {
  return { noteId, type, links, ...extra };
}

async function run(options = {}) {
  const notes = new Map((options.notes || []).map(item => [item.noteId.toUpperCase(), item]));
  const reviewed = new Set((options.reviewed || []).map(id => id.toUpperCase()));
  const unconfirmed = new Set((options.unconfirmed || []).map(id => id.toUpperCase()));
  const notifications = [];
  const delays = [];
  const win = {};
  const controller = {
    notebookController: { notebookId: 'study' },
    isNoteInReview: id => reviewed.has(String(id).toUpperCase()),
  };
  const context = vm.createContext({
    console, module: { exports: {} }, Map, Set, Promise,
    KnowledgeBaseTemplate: {
      types: {
        定义: { colorIndex: 2 }, 命题: { colorIndex: 10 }, 例子: { colorIndex: 7 },
        反例: { colorIndex: 3 }, 思想方法: { colorIndex: 9 }, 问题: { colorIndex: 12 },
        思路: { colorIndex: 5 }, 归类: { colorIndex: 0 },
      },
      getNoteType: current => current && current.type || '',
      isClassificationNote: current => !!(current && (current.classification === true || current.type === '归类')),
      isUnmergedProofStepPinkCard: current => !!(current && current.unmergedPink === true),
      extractNoteLinkUrlsFromField: (current, field) => field === '证明' ? (current.links || []) : [],
      extractNoteIdFromLinkUrl: url => url,
    },
    MNUtil: {
      currentWindow: win,
      currentNotebookId: 'study',
      delay: async seconds => {
        delays.push(seconds);
        if (options.switchOnDelay) controller.notebookController.notebookId = 'other-study';
      },
      log() {},
    },
    Application: { sharedInstance: () => ({ studyController: () => controller }) },
    Database: { sharedInstance: () => ({ getNoteById: id => notes.get(String(id).toUpperCase()) || null }) },
    MNNote: { new: current => current },
    NSNotificationCenter: {
      defaultCenter: () => ({
        postNotificationNameObjectUserInfo(name, target, info) {
          notifications.push({ name, noteId: info.note.noteId, target });
          if (!unconfirmed.has(String(info.note.noteId).toUpperCase())) {
            reviewed.add(String(info.note.noteId).toUpperCase());
          }
        },
      }),
    },
  });
  vm.runInContext(source, context);
  const Queue = context.module.exports;
  const result = JSON.parse(JSON.stringify(await Queue.run(notes.get(String(options.rootId).toUpperCase()), {
    reviewEverytime: options.reviewEverytime === true,
    maxNodes: options.maxNodes,
    maxDepth: options.maxDepth,
    yieldEvery: options.yieldEvery,
    confirmAttempts: options.confirmAttempts || 3,
  })));
  return { result, notifications, reviewed, delays };
}

(async () => {
  {
    // A -> B -> C: breadth-first, including an intermediate that is already scheduled.
    const { result, notifications } = await run({
      rootId: 'A',
      notes: [note('A', '命题', ['B']), note('B', '命题', ['C']), note('C', '定义')],
    });
    assert.equal(result.status, 'success');
    assert.deepEqual(result.added, ['A', 'B', 'C']);
    assert.deepEqual(result.skipped, []);
    assert.deepEqual(result.failed, []);
    assert.equal(result.checked, 2);
    assert.equal(result.addedToReview, true);
    assert.deepEqual(notifications.map(item => item.noteId), ['A', 'B', 'C']);
  }

  {
    // Cycles are cut by the seeded seen set.
    const { result, notifications } = await run({
      rootId: 'A',
      notes: [note('A', '命题', ['B']), note('B', '命题', ['A'])],
    });
    assert.equal(result.status, 'success');
    assert.deepEqual(result.added, ['A', 'B']);
    assert.equal(result.checked, 1);
    assert.equal(notifications.length, 2);
  }

  {
    // A reviewed intermediary must still expose its deeper, unqueued prerequisite.
    const { result, notifications } = await run({
      rootId: 'A',
      reviewed: ['B'],
      notes: [note('A', '命题', ['B']), note('B', '命题', ['C']), note('C', '定义')],
    });
    assert.equal(result.status, 'success');
    assert.deepEqual(result.added, ['A', 'C']);
    assert.deepEqual(result.skipped, ['B']);
    assert.equal(result.skippedDetails[0].reason, 'already-in-review');
    assert.deepEqual(notifications.map(item => item.noteId), ['A', 'C']);
  }

  {
    // A formal counterexample (pink, type 反例) stays admitted; an unmerged pink step card does not.
    const formal = await run({
      rootId: 'A',
      notes: [note('A', '命题', ['CEX']), note('CEX', '反例', [], { colorIndex: 3 })],
    });
    assert.equal(formal.result.status, 'success');
    assert.deepEqual(formal.result.added, ['A', 'CEX']);

    const unmerged = await run({
      rootId: 'A',
      notes: [note('A', '命题', ['PINK']), note('PINK', '命题', [], { colorIndex: 3, unmergedPink: true })],
    });
    assert.deepEqual(unmerged.result.added, ['A']);
    assert.deepEqual(unmerged.result.skipped, ['PINK']);
    assert.equal(unmerged.result.skippedDetails[0].reason, 'unmerged-proof-step');
    assert.deepEqual(unmerged.notifications.map(item => item.noteId), ['A']);
  }

  {
    // Classification buckets, empty/unknown types and caller filters are rejected before notification.
    const classification = await run({
      rootId: 'A',
      notes: [note('A', '命题', ['CLS']), note('CLS', '归类')],
    });
    assert.deepEqual(classification.result.skipped, ['CLS']);
    assert.equal(classification.result.skippedDetails[0].reason, 'classification');
    assert.deepEqual(classification.notifications.map(item => item.noteId), ['A']);

    const marked = await run({
      rootId: 'A',
      notes: [note('A', '命题', ['CLS']), note('CLS', '命题', [], { classification: true })],
    });
    assert.deepEqual(marked.result.skipped, ['CLS']);

    const unknown = await run({
      rootId: 'A',
      notes: [note('A', '命题', ['EMPTY']), note('EMPTY', '')],
    });
    assert.deepEqual(unknown.result.skipped, ['EMPTY']);
    assert.equal(unknown.result.skippedDetails[0].reason, 'type-not-admitted');
    assert.deepEqual(unknown.notifications.map(item => item.noteId), ['A']);
  }

  {
    // A missing link is recorded as partial failure; the rest of the chain still completes.
    const { result } = await run({
      rootId: 'A',
      notes: [note('A', '命题', ['MISSING', 'B']), note('B', '定义')],
    });
    assert.equal(result.status, 'partial');
    assert.deepEqual(result.failed, [{ noteId: 'MISSING', reason: 'link-target-missing' }]);
    assert.deepEqual(result.added, ['A', 'B']);
  }

  {
    // A single unconfirmed card fails alone; later siblings are still processed.
    const { result } = await run({
      rootId: 'A',
      unconfirmed: ['B'],
      notes: [note('A', '命题', ['B']), note('B', '命题', ['C']), note('C', '定义')],
    });
    assert.equal(result.status, 'partial');
    assert.deepEqual(result.failed, [{ noteId: 'B', reason: 'review-not-confirmed' }]);
    assert.deepEqual(result.added, ['A', 'C']);
  }

  {
    // The node ceiling returns a truncated receipt instead of pretending success.
    const { result } = await run({
      rootId: 'A',
      maxNodes: 1,
      notes: [note('A', '命题', ['B', 'C', 'D']), note('B', '定义'), note('C', '定义'), note('D', '定义')],
    });
    assert.equal(result.status, 'truncated');
    assert.equal(result.truncated, true);
    assert.equal(result.checked, 1);
    assert.deepEqual(result.added, ['A', 'B']);
  }

  {
    // Switching the study set aborts with the completed items preserved.
    const { result } = await run({
      rootId: 'A',
      yieldEvery: 1,
      switchOnDelay: true,
      notes: [note('A', '命题', ['B', 'C']), note('B', '定义'), note('C', '定义')],
    });
    assert.equal(result.status, 'aborted');
    assert.equal(result.aborted, true);
    assert.deepEqual(result.added, ['A', 'B']);
  }

  {
    // reviewEverytime=false on a scheduled root sends no notification.
    const scheduled = await run({
      rootId: 'A',
      reviewed: ['A'],
      notes: [note('A', '命题')],
    });
    assert.equal(scheduled.result.status, 'skipped');
    assert.equal(scheduled.result.rootStatus, 'present');
    assert.equal(scheduled.result.addedToReview, true);
    assert.deepEqual(scheduled.result.skipped, ['A']);
    assert.equal(scheduled.notifications.length, 0);

    // Only an explicit true re-sends the root.
    const forced = await run({
      rootId: 'A',
      reviewed: ['A'],
      reviewEverytime: true,
      notes: [note('A', '命题')],
    });
    assert.equal(forced.result.status, 'success');
    assert.equal(forced.result.rootStatus, 'added');
    assert.equal(forced.notifications.length, 1);
  }

  console.log('proof review chain regression: recursive admission, cycles, partial failures, truncation and aborts passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
