#!/usr/bin/env node
'use strict';

const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(resolveRuntimePath('KnowledgeBaseReviewQueue.js'), 'utf8');
const utilsSource = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');

// Load the real production type resolver and pink-step predicate so admission
// cannot drift from the runtime behaviour. Only unrelated host helpers are stubbed.
function methodSource(name) {
  const start = utilsSource.indexOf('  static ' + name + '(');
  assert.ok(start >= 0, 'Missing method: ' + name);
  let end = utilsSource.indexOf('\n  static ', start + 12);
  const comment = utilsSource.indexOf('\n  /**', start + 12);
  if (end < 0 || (comment >= 0 && comment < end)) end = comment;
  assert.ok(end > start, 'Cannot delimit method: ' + name);
  return utilsSource.slice(start, end);
}

const realMethods = ['isNSNullLike', 'getSafeComments', 'getSafeCommentType',
  'isRequiredPropositionsClassification', 'isClassificationNote', 'isKnowledgeNote',
  'getNoteTypeByColor', 'getNoteType', 'isUnmergedProofStepPinkCard'];

function card(noteId, title = '', extra = {}) {
  return { noteId, title, noteTitle: title, colorIndex: 10, links: [], comments: [], parentNote: null, ...extra };
}

function createHarness(options = {}) {
  const notes = new Map((options.notes || []).map(item => [item.noteId.toUpperCase(), item]));
  const reviewed = new Set((options.reviewed || []).map(id => id.toUpperCase()));
  const unconfirmed = new Set((options.unconfirmed || []).map(id => id.toUpperCase()));
  const notifications = [];
  const delays = [];
  let pendingConfirm = [];
  let delayCalls = 0;
  const win = {};
  const controller = {
    notebookController: { notebookId: 'study' },
    isNoteInReview: id => reviewed.has(String(id).toUpperCase()),
  };
  const context = vm.createContext({
    console, module: { exports: {} }, Map, Set, WeakMap, Promise, JSON,
  });
  vm.runInContext('class Template {\n' + realMethods.map(methodSource).join('') + '\n}\nthis.Template = Template', context);
  const Template = context.Template;
  Template.types = {
    定义: { prefixName: '定义', colorIndex: 2 },
    命题: { prefixName: '命题', colorIndex: 10 },
    例子: { prefixName: '例子', colorIndex: 7 },
    反例: { prefixName: '反例', colorIndex: 3 },
    思想方法: { prefixName: '思想方法', colorIndex: 9 },
    问题: { prefixName: '问题', colorIndex: 12 },
    思路: { prefixName: '思路', colorIndex: 5 },
    归类: { prefixName: '归类', colorIndex: 0 },
  };
  Template.knowledgeNoteTypes = ['定义', '命题', '例子', '反例', '思想方法', '问题', '思路', '总结'];
  Template.noteTypeCache = new Map();
  Template.getFirstClassificationParentNote = () => null;
  Template.parseNoteTitle = note => {
    const match = String(note && (note.title || note.noteTitle) || '').match(/^【(.{2,4})\s*(?:>>|：)/);
    return { type: match ? match[1].trim() : undefined };
  };
  Template.extractNoteLinkUrlsFromField = (current, field) => field === '证明' ? (current.links || []) : [];
  Template.extractNoteIdFromLinkUrl = url => url;

  context.KnowledgeBaseTemplate = Template;
  context.MNUtil = {
    currentWindow: win,
    currentNotebookId: 'study',
    delay(seconds) {
      delays.push(seconds);
      delayCalls += 1;
      if (options.confirmAfterCalls && delayCalls >= options.confirmAfterCalls) {
        for (const id of pendingConfirm) reviewed.add(id);
        pendingConfirm = [];
      }
      if (options.switchOnDelay && delayCalls >= (options.switchAfterCalls || 1)) {
        controller.notebookController.notebookId = 'other-study';
      }
      return Promise.resolve();
    },
    log() {},
  };
  context.Application = { sharedInstance: () => ({ studyController: () => controller }) };
  context.Database = { sharedInstance: () => ({ getNoteById: id => notes.get(String(id).toUpperCase()) || null }) };
  context.MNNote = { new: current => current };
  context.NSNotificationCenter = {
    defaultCenter: () => ({
      postNotificationNameObjectUserInfo(name, target, info) {
        const noteId = String(info.note.noteId).toUpperCase();
        notifications.push({ name, noteId, target });
        if (unconfirmed.has(noteId)) return;
        if (options.confirmAfterCalls) pendingConfirm.push(noteId);
        else reviewed.add(noteId);
      },
    }),
  };
  vm.runInContext(source, context);
  const Queue = context.module.exports;
  return {
    notes, reviewed, notifications, delays, controller,
    async run(rootId, runOptions = {}) {
      const note = notes.get(String(rootId).toUpperCase());
      return Queue.run(note, {
        reviewEverytime: runOptions.reviewEverytime === true,
        recursive: runOptions.recursive,
        maxNodes: runOptions.maxNodes,
        maxDepth: runOptions.maxDepth,
        yieldEvery: runOptions.yieldEvery,
        confirmAttempts: runOptions.confirmAttempts || 3,
        valid: runOptions.valid,
      });
    },
  };
}

async function run(options = {}) {
  const harness = createHarness(options);
  const result = JSON.parse(JSON.stringify(await harness.run(options.rootId, options)));
  return { result, harness, notifications: harness.notifications, delays: harness.delays };
}

(async () => {
  {
    // A -> B -> C: breadth-first, including an intermediate that is already scheduled.
    const { result, notifications } = await run({
      rootId: 'A',
      notes: [card('A', '【命题 >> 链】A', { links: ['B'] }),
        card('B', '【命题 >> 链】B', { links: ['C'] }), card('C', '【定义 >> 链】C', { colorIndex: 2 })],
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
      notes: [card('A', '【命题 >> 链】A', { links: ['B'] }), card('B', '【命题 >> 链】B', { links: ['A'] })],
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
      notes: [card('A', '【命题 >> 链】A', { links: ['B'] }),
        card('B', '【命题 >> 链】B', { links: ['C'] }), card('C', '【定义 >> 链】C', { colorIndex: 2 })],
    });
    assert.equal(result.status, 'success');
    assert.deepEqual(result.added, ['A', 'C']);
    assert.deepEqual(result.skipped, ['B']);
    assert.equal(result.skippedDetails[0].reason, 'already-in-review');
    assert.deepEqual(notifications.map(item => item.noteId), ['A', 'C']);
  }

  {
    // Production type resolution: a formal counterexample (declared by its title) stays admitted.
    const formal = await run({
      rootId: 'A',
      notes: [card('A', '【命题 >> 链】A', { links: ['CEX'] }),
        card('CEX', '【反例 >> 链】存在反例', { colorIndex: 3 })],
    });
    assert.equal(formal.result.status, 'success');
    assert.deepEqual(formal.result.added, ['A', 'CEX']);

    // An unmerged pure pink proof step has no declared type and must be rejected.
    const root = card('A', '【命题 >> 链】A', { links: ['PINK'] });
    const unmerged = await run({
      rootId: 'A',
      notes: [root, card('PINK', '', { colorIndex: 3, parentNote: root })],
    });
    assert.deepEqual(unmerged.result.added, ['A']);
    assert.deepEqual(unmerged.result.skipped, ['PINK']);
    assert.equal(unmerged.result.skippedDetails[0].reason, 'unmerged-proof-step');
    assert.deepEqual(unmerged.notifications.map(item => item.noteId), ['A']);
  }

  {
    // A pink excerpt without a type title is NOT a counterexample, even though color 3 maps to 反例.
    const excerpt = await run({
      rootId: 'A',
      notes: [card('A', '【命题 >> 链】A', { links: ['PINK-EXCERPT'] }),
        card('PINK-EXCERPT', '', { colorIndex: 3, excerptText: '普通粉色摘录' })],
    });
    assert.deepEqual(excerpt.result.added, ['A']);
    assert.deepEqual(excerpt.result.skipped, ['PINK-EXCERPT']);
    assert.equal(excerpt.result.skippedDetails[0].reason, 'type-not-admitted');
    assert.deepEqual(excerpt.notifications.map(item => item.noteId), ['A']);

    // An untyped non-pink draft whose colour maps to 命题 is rejected too.
    const draft = await run({
      rootId: 'A',
      notes: [card('A', '【命题 >> 链】A', { links: ['DRAFT'] }),
        card('DRAFT', '随手写下的草稿', { colorIndex: 10 })],
    });
    assert.deepEqual(draft.result.added, ['A']);
    assert.deepEqual(draft.result.skipped, ['DRAFT']);
    assert.equal(draft.result.skippedDetails[0].reason, 'type-not-admitted');
    assert.deepEqual(draft.notifications.map(item => item.noteId), ['A']);

    // An unknown type title is rejected, and its proof links are never expanded.
    const unknown = await run({
      rootId: 'A',
      notes: [card('A', '【命题 >> 链】A', { links: ['UNKNOWN'] }),
        card('UNKNOWN', '【未知类型 >> 链】内容', { links: ['LEAK'] }),
        card('LEAK', '【定义 >> 链】本不该被通知', { colorIndex: 2 })],
    });
    assert.deepEqual(unknown.result.added, ['A']);
    assert.deepEqual(unknown.result.skipped, ['UNKNOWN']);
    assert.deepEqual(unknown.notifications.map(item => item.noteId), ['A']);
    assert.equal(unknown.result.checked, 1, 'a rejected node must not expand its proof links');
  }

  {
    // Classification buckets and caller filters are rejected before notification.
    const classification = await run({
      rootId: 'A',
      notes: [card('A', '【命题 >> 链】A', { links: ['CLS'] }),
        card('CLS', '“局部道路连通”相关 命题', { colorIndex: 0 })],
    });
    assert.deepEqual(classification.result.skipped, ['CLS']);
    assert.equal(classification.result.skippedDetails[0].reason, 'classification');
    assert.deepEqual(classification.notifications.map(item => item.noteId), ['A']);

    const marked = await run({
      rootId: 'A',
      notes: [card('A', '【命题 >> 链】A', { links: ['CLS'] }),
        card('CLS', '“局部道路连通”：“拓扑空间”相关 命题')],
    });
    assert.deepEqual(marked.result.skipped, ['CLS']);
    assert.equal(marked.result.skippedDetails[0].reason, 'classification');

    const empty = await run({
      rootId: 'A',
      notes: [card('A', '【命题 >> 链】A', { links: ['EMPTY'] }), card('EMPTY', '')],
    });
    assert.deepEqual(empty.result.skipped, ['EMPTY']);
    assert.equal(empty.result.skippedDetails[0].reason, 'type-not-admitted');
    assert.deepEqual(empty.notifications.map(item => item.noteId), ['A']);
  }

  {
    // The root itself is filtered by the same admission rules.
    const untypedRoot = await run({
      rootId: 'ROOT',
      notes: [card('ROOT', '', { colorIndex: 3, excerptText: '粉色摘录' })],
    });
    assert.equal(untypedRoot.result.rootStatus, 'not-admitted');
    assert.equal(untypedRoot.result.status, 'skipped');
    assert.deepEqual(untypedRoot.notifications, []);
  }

  {
    // Single-card mode processes the root only and never follows proof links.
    const single = await run({
      rootId: 'A',
      recursive: false,
      notes: [card('A', '【命题 >> 链】A', { links: ['B'] }), card('B', '【命题 >> 链】B')],
    });
    assert.equal(single.result.status, 'success');
    assert.deepEqual(single.result.added, ['A']);
    assert.equal(single.result.checked, 0);
    assert.deepEqual(single.notifications.map(item => item.noteId), ['A']);
  }

  {
    // Two native tasks sharing one prerequisite: one send, one shared confirmation.
    const harness = createHarness({
      reviewed: ['A', 'B'],
      confirmAfterCalls: 3,
      notes: [card('A', '【命题 >> 链】A', { links: ['C'] }),
        card('B', '【命题 >> 链】B', { links: ['C'] }),
        card('C', '【定义 >> 链】C', { colorIndex: 2 })],
    });
    const [first, second] = await Promise.all([harness.run('A'), harness.run('B')]);
    assert.equal(first.status, 'success');
    assert.equal(second.status, 'success');
    assert.deepEqual(harness.notifications.filter(item => item.noteId === 'C').length, 1,
      'a shared prerequisite must be notified once');
    assert.deepEqual(JSON.parse(JSON.stringify(first.added)), ['C']);
    assert.deepEqual(JSON.parse(JSON.stringify(second.added)), ['C']);
  }

  {
    // The same card started twice before the host confirms is sent once.
    const harness = createHarness({ confirmAfterCalls: 2, notes: [card('C', '【定义 >> 链】C', { colorIndex: 2 })] });
    const [first, second] = await Promise.all([harness.run('C'), harness.run('C')]);
    assert.equal(first.status, 'success');
    assert.equal(second.status, 'success');
    assert.equal(harness.notifications.length, 1, 'an in-flight send must be reused, not repeated');
  }

  {
    // Timing A: the first caller's scene dies while the reuser stays alive.
    // The reuser must still receive the shared confirmation and expand C.
    let sceneValid = true;
    const harness = createHarness({
      confirmAfterCalls: 2,
      notes: [card('B', '【命题 >> 链】B', { links: ['C'] }), card('C', '【定义 >> 链】C', { colorIndex: 2 })],
    });
    const first = harness.run('B', { valid: () => sceneValid });
    const second = harness.run('B');
    sceneValid = false;
    const [dropped, kept] = await Promise.all([first, second]);
    assert.equal(dropped.status, 'aborted', 'an invalid first caller must abort');
    assert.equal(dropped.aborted, true);
    assert.equal(kept.status, 'success', 'a live reuser must still confirm');
    assert.deepEqual(JSON.parse(JSON.stringify(kept.added)), ['B', 'C']);
    assert.deepEqual(harness.notifications.map(item => item.noteId), ['B', 'C'],
      'the shared send must not repeat B and the surviving caller must expand C');
  }

  {
    // Timing B: the first caller stays alive while the reuser's scene dies.
    // The shared confirmation must never report success to the invalid caller.
    let sceneValid = true;
    const harness = createHarness({
      confirmAfterCalls: 2,
      notes: [card('B', '【命题 >> 链】B', { links: ['C'] }), card('C', '【定义 >> 链】C', { colorIndex: 2 })],
    });
    const first = harness.run('B');
    const second = harness.run('B', { valid: () => sceneValid });
    sceneValid = false;
    const [kept, dropped] = await Promise.all([first, second]);
    assert.equal(kept.status, 'success');
    assert.deepEqual(JSON.parse(JSON.stringify(kept.added)), ['B', 'C']);
    assert.equal(dropped.status, 'aborted', 'an invalid reuser must not report success');
    assert.equal(dropped.aborted, true);
    assert.equal(harness.notifications.filter(item => item.noteId === 'B').length, 1,
      'the shared send must not repeat B');
    assert.deepEqual(harness.notifications.map(item => item.noteId), ['B', 'C']);
  }

  {
    // A real study-set switch aborts every subscriber of the shared entry.
    const harness = createHarness({
      confirmAfterCalls: 2,
      switchOnDelay: true,
      switchAfterCalls: 2,
      notes: [card('B', '【命题 >> 链】B', { links: ['C'] }), card('C', '【定义 >> 链】C', { colorIndex: 2 })],
    });
    const [first, second] = await Promise.all([harness.run('B'), harness.run('B')]);
    assert.equal(first.status, 'aborted');
    assert.equal(second.status, 'aborted');
    assert.deepEqual(harness.notifications.map(item => item.noteId), ['B']);
  }

  {
    // Explicit re-review keeps the re-send semantics even for concurrent callers.
    const harness = createHarness({ notes: [card('C', '【定义 >> 链】C', { colorIndex: 2 })] });
    await Promise.all([
      harness.run('C', { reviewEverytime: true }),
      harness.run('C', { reviewEverytime: true }),
    ]);
    assert.equal(harness.notifications.length, 2, 'reviewEverytime must keep the explicit re-send');
  }

  {
    // A settled in-flight entry is released, so a later attempt may retry the send.
    const harness = createHarness({
      reviewed: ['A'],
      unconfirmed: ['C'],
      confirmAttempts: 2,
      notes: [card('A', '【命题 >> 链】A', { links: ['C'] }), card('C', '【定义 >> 链】C', { colorIndex: 2 })],
    });
    const failed = await harness.run('A');
    assert.equal(failed.status, 'partial');
    assert.deepEqual(JSON.parse(JSON.stringify(failed.failed)), [{ noteId: 'C', reason: 'review-not-confirmed' }]);
    const retried = await harness.run('A');
    assert.equal(retried.status, 'partial');
    assert.equal(harness.notifications.filter(item => item.noteId === 'C').length, 2,
      'the in-flight entry must be released after failure');
  }

  {
    // A missing link is recorded as partial failure; the rest of the chain still completes.
    const { result } = await run({
      rootId: 'A',
      notes: [card('A', '【命题 >> 链】A', { links: ['MISSING', 'B'] }), card('B', '【定义 >> 链】B', { colorIndex: 2 })],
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
      notes: [card('A', '【命题 >> 链】A', { links: ['B'] }),
        card('B', '【命题 >> 链】B', { links: ['C'] }), card('C', '【定义 >> 链】C', { colorIndex: 2 })],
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
      notes: [card('A', '【命题 >> 链】A', { links: ['B', 'C', 'D'] }),
        card('B', '【定义 >> 链】B', { colorIndex: 2 }), card('C', '【定义 >> 链】C', { colorIndex: 2 }),
        card('D', '【定义 >> 链】D', { colorIndex: 2 })],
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
      notes: [card('A', '【命题 >> 链】A', { links: ['B', 'C'] }),
        card('B', '【定义 >> 链】B', { colorIndex: 2 }), card('C', '【定义 >> 链】C', { colorIndex: 2 })],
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
      notes: [card('A', '【命题 >> 链】A')],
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
      notes: [card('A', '【命题 >> 链】A')],
    });
    assert.equal(forced.result.status, 'success');
    assert.equal(forced.result.rootStatus, 'added');
    assert.equal(forced.notifications.length, 1);
  }

  console.log('proof review chain regression: production type admission, no colour guess, single-card mode, shared in-flight sends, cycles, partial failures, truncation and aborts passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
