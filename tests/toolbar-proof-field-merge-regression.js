'use strict';

const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const path = require('node:path');
const fs = require('./support/integration-fs');
const { harness, comment, check } = require('./proof-merge-check-fold-regression');
const { toolbarMultiSelectExtraction } = require('./comment-extraction-integrity-regression');
const read = name => fs.readFileSync(path.resolve(__dirname, name), 'utf8');
const toolbar = read('../../mntoolbar/mntoolbar/xdyy_custom_actions_registry.js');
const utils = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');
const mnutils = read('../../mnutils/mnutils/xdyyutils.js');
const moveStart = mnutils.indexOf('MNNote.prototype.moveCommentsByIndexArr =');
const classEnd = utils.indexOf('\nclass KnowledgeBaseIndexer');
assert.ok(moveStart >= 0 && classEnd > 0);

function fixture(title, record = true, nativeProvenance = true, owned = true) {
  const h = harness({ proofRecord: record, nativeProvenance });
  const hud = [], logs = [], backlinks = [], events = [], delayed = [], refreshed = [];
  let popup, groups = 0, insideGroup = false;
  const host = vm.createContext({
    global: {}, MNNote: h.Note, HtmlMarkdownUtils: h.api,
    KnowledgeBaseUtils: { log() {}, addErrorLog(error) { throw error; } },
    MNUtil: {
      undoGrouping(fn) {
        assert.equal(insideGroup, false, 'The menu must not nest its undo group');
        groups++; insideGroup = true;
        try { assert.equal(fn(), undefined); } finally { insideGroup = false; }
      },
      log(entry) { logs.push(entry); },
      delay() { return new Promise(resolve => delayed.push(resolve)); },
      showHUD(message) { hud.push(String(message)); },
    },
    UIAlertView: { showWithTitleMessageStyleCancelButtonTitleOtherButtonTitlesTapBlock(...args) { popup = args.at(-1); } },
  });
  if (owned) {
    h.Note.prototype.notebookId = 'DEV';
    Object.assign(h.MNUtil, {
      currentNotebookId: 'DEV',
      currentWindow: {},
      dbFolder: '/dev',
      undoGrouping: host.MNUtil.undoGrouping,
      postNotification(name, { message }) {
        assert.equal(name, 'AddonBroadcast');
        assert.equal(message, 'mnknowledgebase?action=runToolbarKnowledgeOperation');
        host.currentAddon = 'mnknowledgebase';
        try { h.api.runToolbarKnowledgeOperation(this.currentWindow); }
        finally { host.currentAddon = 'mntoolbar'; }
      },
    });
    Object.assign(host.MNUtil, {currentNotebookId: 'DEV', currentWindow: h.MNUtil.currentWindow, dbFolder: '/dev'});
  } else {
    h.api.requestToolbarKnowledgeOperation = undefined;
  }
  vm.runInContext(mnutils.slice(moveStart, mnutils.indexOf('\n/**', moveStart)), host);
  const Template = vm.runInContext(utils.slice(0, classEnd) + '\nKnowledgeBaseTemplate', host);
  Object.setPrototypeOf(h.template, Template);
  Object.assign(Template, {
    getNoteType: note => note.knowledge ? '命题' : '',

  });
  h.Note.prototype.removeCommentsByIndexArr = function(indices) {
    for (const i of [...indices].sort((a, b) => b - a)) this.removeCommentByIndex(i);
  };
  const lemma = new h.Note('LEMMA', [
    comment('links', '应用', { type: 'HtmlNote' }), comment('related', '相关链接', { type: 'HtmlNote' }),
  ]);
  lemma.appendNoteLink = function(note) {
    assert.ok(insideGroup);
    backlinks.push('marginnote4app://note/LEMMA');
    this.comments.push(comment('backlink', 'marginnote4app://note/' + note.noteId, { type: 'LinkNote', noteid: note.noteId }));
  };
  vm.runInContext(toolbar, host);
  host._xdyy_refreshNotesAfterMakeCardDBRefresh = notes => {
    assert.equal(insideGroup, false);
    refreshed.push(...notes);
  };
  // Review itself has a separate native-queue regression. Observe its handoff here.
  host._xdyy_ensureProofLinkedNotesInReview = () => {
    assert.equal(insideGroup, false);
    events.push('review');
    return Promise.resolve({ status: 'completed' });
  };
  const root = new h.Note('ROOT', [
    comment('proof', '证明', { type: 'HtmlNote' }),
    comment('existing', '相同文字', { commentId: 'EXISTING' }),
    comment('application', '应用', { type: 'HtmlNote' }),
    comment('tail', '相同文字', { commentId: 'TAIL' }),
    comment('standalone', '[保留](marginnote4app://note/REF)', { markdown: true }),
  ], { knowledge: true });
  const child = root.addChild(new h.Note('CHILD', [
    comment('new', '相同文字', { commentId: 'NEW' }),
    comment('inline', '参见 [引理](marginnote4app://note/LEMMA)', { markdown: true }),
    check('checked'),
  ], { title }));
  const action = host.global.customActions.upwardMergeWithStyledCommentsAndMove;
  return { h, root, child, lemma, hud, logs, events, backlinks, delayed, refreshed, Template, host, actions: host.global.customActions, groups: () => groups,
    run: () => action({ focusNote: root }), select: index => popup(null, index) };
}

(async () => {
  for (const route of ['all', 'manual', 'range']) await toolbarMultiSelectExtraction(toolbar, route);
  {
    const f = fixture('', true, true, true);
    f.child.comments.splice(0, f.child.comments.length, comment('first-step', '第一步推导', { markdown: true }));
    f.root.addChild(new f.h.Note('CHILD-2', [
      comment('second-step', '第二步推导', { markdown: true }),
    ], { title: '' }));
    // Native metadata writes are scoped to the currently executing addon.
    const options = f.root.note.options = {};
    f.root.note.setAddonValueForKey = function(value, key) {
      const addon = f.host.currentAddon || 'mntoolbar';
      const values = options['addon.marginnote.extension.' + addon] ||= {};
      if (value === null) delete values[key]; else values[key] = value;
      return true;
    };
    f.h.api.runToolbarKnowledgeOperation(f.h.MNUtil.currentWindow);
    assert.equal(f.groups(), 0, 'A broadcast without a local request cannot mutate cards');
    assert.equal(f.root.childNotes.length, 2);
    await f.run();
    assert.deepEqual(f.hud, []);
    assert.equal(f.root.childNotes.length, 0);
    assert.equal(f.h.record.records(f.root).length, 1);
    assert.equal(options['addon.marginnote.extension.mntoolbar'], undefined);
  }
  for (const name of ['upwardMergeWithStyledComments', 'mergeIntoParentNoteAndMoveToProofArea']) {
    const f = fixture('', true, true, true);
    const note = name === 'upwardMergeWithStyledComments' ? f.root : f.child;
    await f.actions[name]({ focusNote: note });
    assert.deepEqual(f.hud, []);
    assert.deepEqual(f.events, []);
    assert.equal(f.groups(), 1);
    assert.equal(f.root.childNotes.length, 0);
    assert.equal(f.h.record.records(f.root).length, 1);
  }
  {
    const f = fixture('', true, true, true);
    f.h.MNUtil.postNotification = () => f.h.api.runToolbarKnowledgeOperation({});
    await f.run();
    assert.match(f.hud.join(' '), /知识库未执行操作/);
    assert.equal(f.groups(), 0);
    assert.equal(f.root.childNotes.length, 1);
  }
  for (const missing of [false, undefined, null]) {
    for (const action of ['upwardMergeWithStyledCommentsAndMove', 'upwardMergeWithStyledComments',
      'mergeIntoParentNoteAndMoveToProofArea', 'manageCommentsByPopup', 'renewKnowledgeNoteIntoParentNote']) {
      const f = fixture('', true, true, false);
      if (missing !== false) f.host.HtmlMarkdownUtils = missing;
      const context = {focusNote: action.includes('ParentNote') ? f.child : f.root};
      assert.equal(await f.host.global.executeCustomAction(action, context), action !== 'renewKnowledgeNoteIntoParentNote');
      assert.equal(f.groups(), 0);
      assert.equal(f.root.childNotes.length, 1);
      assert.match(f.hud.join(' '), /安装或更新.*MNKnowledgeBase/);
      assert.equal(f.logs.length, 1);
      assert.equal(f.logs[0].level, 'ERROR');
    }
  }
  for (const action of ['upwardMergeWithStyledCommentsAndMove', 'upwardMergeWithStyledComments']) {
    for (const key of ['currentWindow', 'currentNotebookId', 'dbFolder']) {
      const f = fixture('分步证明');
      await f.actions[action]({focusNote: f.root});
      f.host.MNUtil[key] = f.h.MNUtil[key] = 'changed';
      await f.select(3);
      assert.equal(f.groups(), 0);
      assert.equal(f.root.childNotes.length, 1);
      assert.match(f.hud.join(' '), /已切换/);
    }
  }
  {
    const f = fixture('分步证明');
    await f.run();
    f.h.MNUtil.postNotification = () => {
      f.h.MNUtil.dbFolder = '/other';
      f.h.api.runToolbarKnowledgeOperation(f.h.MNUtil.currentWindow);
    };
    await f.select(3);
    assert.match(f.hud.join(' '), /数据库已切换/);
    assert.equal(f.groups(), 0);
    assert.equal(f.root.childNotes.length, 1);
  }
  {
    const f = fixture('');
    let pending;
    f.h.MNUtil.undoGrouping = fn => { pending = fn; };
    await f.run();
    assert.match(f.hud.join(' '), /撤销分组未同步执行/);
    pending();
    assert.equal(f.root.childNotes.length, 1);
    assert.equal(f.h.record.records(f.root).length, 0);
    assert.deepEqual(f.events, []);
  }
  for (const title of ['', '分步证明']) for (const record of [true, false]) {
    const f = fixture(title, record);
    await f.run();
    if (title) {
      assert.equal(f.groups(), 0);
      assert.deepEqual(f.events, []);
      await f.select(3); // level1
    }
    assert.deepEqual(f.hud, []);
    assert.equal(f.groups(), 1);
    assert.deepEqual(f.events, ['review']);
    assert.deepEqual(f.backlinks, ['marginnote4app://note/LEMMA']);
    assert.deepEqual(f.lemma.comments.map(c => c.testTag), ['links', 'backlink', 'related']);
    assert.equal(f.root.childNotes.length, 0);
    const tags = f.root.comments.map(c => c.testTag);
    const application = tags.indexOf('application');
    assert.deepEqual(tags.slice(0, 2), ['proof', 'existing']);
    assert.deepEqual(tags.slice(application), ['application', 'standalone']);
    assert.deepEqual(tags.filter(t => ['tail', 'new', 'inline', 'checked'].includes(t)), ['tail', 'new', 'inline', 'checked']);
    assert.deepEqual(f.root.comments.filter(c => c.collapsed).map(c => c.testTag), ['new', 'inline', 'checked']);
    assert.equal(f.root.comments.some(c => c.text.includes('分步证明') && !c.text.includes('<!--') && c.text.includes('level1')), !!title);
    if (record) assert.equal(f.h.record.records(f.root).length, 1);
  }
  for (const operation of ['cancel', 'protect', 'fail-fold']) {
    const f = fixture('步骤'), before = f.root.comments.map(c => c.text);
    await f.run();
    if (operation === 'protect') f.child.classification = true;
    if (operation === 'fail-fold') f.root.nativeFailure = 'revision';
    await f.select(operation === 'cancel' ? 0 : 3);
    assert.deepEqual(f.events, []);
    if (operation === 'fail-fold') assert.equal(f.hud.length, 1);
    else {
      assert.deepEqual(f.root.comments.map(c => c.text), before);
      assert.equal(f.root.childNotes.length, 1);
      assert.deepEqual(f.hud, []);
    }
  }
  // A lookalike field cannot receive a proof merge or its backlinks.
  for (const title of ['', '分步证明']) {
    const f = fixture(title);
    if (title) await f.run();
    f.root.comments[0].text = '证明思路';
    const before = JSON.stringify(f.root.comments);
    if (title) await f.select(3); else await f.run();
    assert.equal(f.root.childNotes.length, 1, 'Missing proof field must preserve the source tree');
    assert.equal(JSON.stringify(f.root.comments), before);
    assert.deepEqual(f.events, []);
    assert.deepEqual(f.backlinks, []);
    assert.match(f.hud.join(' '), /证明/);
  }
  {
    const f = fixture('');
    const note = new f.h.Note('BOTH', [
      comment('a', 'A'), comment('proof', '证明：', { type: 'HtmlNote' }), comment('b', 'B'),
      comment('lookalike', '证明思路', { type: 'HtmlNote' }), comment('c', 'C'),
      comment('other', '应用', { type: 'HtmlNote' }), comment('d', 'D'),
    ]);
    f.Template.moveCommentsArrToField(note, [0, 4, 6], '证明', true);
    assert.deepEqual(note.comments.map(c => c.testTag), ['proof', 'b', 'a', 'c', 'd', 'lookalike', 'other']);
  }
  for (const name of ['mergeToParentAndMoveCommentToExcerpt', 'mergeToParentAndMoveCommentToTop']) {
    const f = fixture('original');
    await f.actions[name]({ focusNote: f.child });
    assert.equal(f.delayed.length, 0, name + ' must finish inside the undo group');
    assert.deepEqual(f.hud, []);
    assert.equal(f.root.comments[0].testTag, 'new');
    f.root.appendMarkdownComment('unrelated edit after the menu returns');
    assert.equal(f.root.comments.at(-1).text, 'unrelated edit after the menu returns');
  }
  for (const name of ['mergeToPreviousBrotherExcerpt', 'mergeToPreviousBrotherExcerptToTop',
    'mergeLastChildToExcerpt', 'mergeLastChildToExcerptToTop', 'mergeToLastBrotherNoteThought']) {
    const f = fixture('原题');
    const sibling = name.includes('Brother');
    const thought = name.endsWith('Thought');
    if (sibling) { f.child.brotherNotes = [f.root, f.child]; f.child.indexInBrotherNotes = 1; }
    if (thought) f.root.comments[0].text = '相关思考';
    await f.actions[name]({ focusNote: sibling ? f.child : f.root });
    assert.deepEqual(f.hud, []);
    assert.deepEqual(f.refreshed, [f.root]);
    assert.equal(f.groups(), 1);
    assert.equal(f.root.comments.filter(c => c.testTag === 'new').length, 1);
    if (thought) {
      const field = f.Template.getHtmlFieldObjectByName(f.root, '相关思考');
      assert.deepEqual(Array.from(field.excludingFieldBlockIndexArr, i => f.root.comments[i].text).slice(0, 3),
        ['相同文字', '- 原题', '相同文字']);
    } else assert.equal(f.root.comments[0].testTag, 'new');
  }
  for (const name of ['mergeExerptAreToParentAndMoveCommentToExcerpt', 'mergeExerptAreToParentAndMoveCommentToExcerptTop']) {
    for (const mode of ['empty', 'image', 'delete-noop']) {
      const f = fixture('保留原标题');
      if (mode !== 'empty') {
        f.child.comments.unshift(comment('image', '', { type: 'LinkNote', q_hpic: { imageHash: 'pic' } }));
        const wrap = Object.getOwnPropertyDescriptor(f.h.Note.prototype, 'MNComments').get;
        Object.defineProperty(f.child, 'MNComments', { get() {
          return wrap.call(this).map(c => c.rawComment.q_hpic ? { ...c, type: 'mergedImageComment' } : c);
        } });
      }
      if (mode === 'delete-noop') f.child.removeCommentsByIndexArr = () => {};
      await f.actions[name]({ focusNote: f.child });
      assert.equal(f.groups(), 1);
      if (mode === 'image') {
        assert.deepEqual(f.hud, []);
        assert.equal(f.root.comments[0].testTag, 'image');
        assert.equal(f.root.comments.some(c => c.testTag === 'new'), false);
      } else {
        assert.ok(f.hud.length);
        assert.equal(f.child.title, '保留原标题');
        assert.equal(f.root.childNotes.length, 1);
      }
      assert.equal(Object.hasOwn(f.root, 'merge'), false);
    }
  }
  for (const field of ['证明', '证明思路']) {
    const f = fixture('');
    f.root.comments[0].text = field;
    await f.actions.mergeIntoParentNoteAndMoveToProofArea({ focusNote: f.child });
    assert.equal(f.root.childNotes.length, field === '证明' ? 0 : 1);
    assert.equal(f.hud.length, field === '证明' ? 0 : 1);
    assert.deepEqual(f.root.comments.slice(-3).map(c => c.testTag), ['application','tail','standalone']);
  }
  for (const [insertAt, hasCheck, hasExcerpt] of [[0, false, false], [1, true, true]]) {
    const f = fixture('');
    f.root.comments.unshift(comment('parent-excerpt', '相同文字', { commentId: 'PARENT-EXCERPT' }));
    f.root.mergeInsertAt = insertAt;
    if (!hasCheck) {
      f.child.comments.splice(1);
      delete f.root.comments[0].commentId;
      delete f.child.comments[0].commentId;
    }
    if (hasExcerpt) f.child.excerptText = '子卡摘录';
    await f.actions.mergeIntoParentNoteAndMoveToProofArea({ focusNote: f.child });
    assert.deepEqual(f.hud, []);
    assert.equal(f.groups(), 1);
    assert.equal(f.root.childNotes.length, 0);
    const field = f.Template.findFieldObjectByNormalizedName(f.root, '证明');
    const indices = Array.from(field.excludingFieldBlockIndexArr);
    const tags = indices.map(i => f.root.comments[i].testTag);
    assert.deepEqual(tags, hasExcerpt ? ['existing', 'excerpt:CHILD', 'new', 'inline', 'checked'] : ['existing', 'new']);
    const record = f.h.record.resolve(f.root, f.root.MNComments.map((_, index) => ({ index })), indices, f.Template);
    assert.deepEqual(Array.from(record.warnings), []);
    assert.equal(record.groups.length, 1);
    assert.deepEqual(Array.from(record.groups[0].consumeIndices, i => f.root.comments[i].testTag), tags.slice(1));
    assert.equal(f.root.comments[0].testTag, 'parent-excerpt');
    assert.deepEqual(f.root.comments.slice(-3).map(c => c.testTag), ['application', 'tail', 'standalone']);
    assert.deepEqual(f.root.comments.filter(c => c.collapsed).map(c => c.testTag), hasCheck ? tags.slice(1) : []);
  }
  {
    const f = fixture('', true, false);
    f.root.comments.unshift(comment('parent-excerpt', '相同文字'));
    f.root.mergeInsertAt = 0;
    f.child.comments.splice(1);
    delete f.child.comments[0].commentId;
    await f.actions.mergeIntoParentNoteAndMoveToProofArea({ focusNote: f.child });
    assert.match(f.hud.join(' '), /位置存在歧义/);
    assert.deepEqual(f.root.comments.slice(0, 3).map(c => c.testTag), ['new', 'parent-excerpt', 'proof']);
  }
  {
    const f = fixture('原子卡标题');
    f.root.mergeInsertAt = 0;
    const mergeInto = f.h.Note.prototype.mergeInto;
    f.h.Note.prototype.mergeInto = function(target) {
      target.appendMarkdownComment(f.h.api.createHtmlMarkdownText(this.title, 'none'));
      this.title = '';
      return mergeInto.call(this, target);
    };
    await f.actions.mergeIntoParentNoteAndMoveToProofArea({ focusNote: f.child });
    assert.deepEqual(f.hud, []);
    const proof = f.Template.findFieldObjectByNormalizedName(f.root, '证明');
    const indices = Array.from(proof.excludingFieldBlockIndexArr);
    const record = f.h.record.resolve(f.root, f.root.MNComments.map((_, index) => ({ index })), indices, f.Template);
    assert.equal(record.groups.length, 1);
    const [node] = record.groups[0].nodes;
    assert.equal(node.title, '原子卡标题');
    assert.equal(node.headingIndex, indices[1]);
    assert.equal(node.contents[0].index, indices[2]);
    assert.equal(f.root.comments[indices[2]].testTag, 'new');
  }
  for (const fail of [false, true]) {
    const f = fixture('title');
    const initial = Object.getOwnPropertyDescriptor(f.root, 'merge');
    const mergeInto = f.child.mergeInto;
    f.child.mergeInto = function(target) {
      target.comments[1].text = '原有链接清理后的正文';
      if (fail) throw Error('host error');
      mergeInto.call(this, target);
    };
    await f.actions.mergeLastChildToExcerpt({focusNote:f.root});
    assert.equal(f.hud.length, fail ? 1 : 0);
    assert.equal(f.refreshed.length, fail ? 0 : 1);
    assert.deepEqual(Object.getOwnPropertyDescriptor(f.root, 'merge'), initial);
    assert.ok(f.root.comments.findIndex(c => c.testTag === 'existing') > f.root.comments.findIndex(c => c.testTag === 'proof'));
  }
  for (const mode of ['missing', 'already-linked', 'append-noop', 'sort-noop']) {
    const f = fixture('');
    if (mode === 'missing') f.lemma.comments[0].text = '应用举例';
    if (mode === 'already-linked') f.lemma.comments.splice(1, 0, comment('prior', '[旧链接](marginnote4app://note/ROOT)', { markdown: true }));
    if (mode === 'append-noop') f.lemma.appendNoteLink = () => {};
    if (mode === 'sort-noop') f.root.sortNoop = true;
    const before = f.lemma.comments.map(c => c.testTag);
    await f.run();
    assert.deepEqual(f.lemma.comments.map(c => c.testTag), before);
    const failed = mode.endsWith('noop');
    assert.equal(f.hud.length, failed ? 1 : 0);
    assert.equal(f.events.length, failed ? 0 : 1);
  }
  // The old MNUtils mover accepts indices from only one side at a time.
  // Exercise every selection of the four non-field rows on both APIs.
  for (const bulk of [true, false]) for (const toBottom of [true, false]) {
    const f = fixture('');
    for (let mask = 1; mask < 16; mask++) {
      const rows = [comment('0', '0'), comment('1', '证明', { type: 'HtmlNote' }),
        comment('2','2'), comment('3','3'), comment('4','应用',{type:'HtmlNote'}), comment('5','5')];
      const note = new f.h.Note('ORDER', rows);
      if (!bulk) note.sortCommentsByNewIndices = undefined;
      const selected = [0,2,3,5].filter((_, bit) => mask & (1 << bit));
      const boundary = toBottom ? 4 : 2;
      const original = rows.map((_, i) => i);
      const expected = [...original.filter(i => i < boundary && !selected.includes(i)), ...selected,
        ...original.filter(i => i >= boundary && !selected.includes(i))];
      f.Template.moveCommentsArrToField(note, selected, '证明', toBottom);
      assert.deepEqual(note.comments.map(c => c.testTag), expected.map(String));
    }
  }
  {
    const f = fixture('');
    f.root.comments[0].text = '反例';
    f.Template.getNoteType = note => note === f.root ? '反例' : '';
    f.h.template.getNoteType = f.Template.getNoteType;
    await f.run();
    assert.deepEqual(f.hud, []);
    assert.deepEqual(f.events, ['review']);
  }
  {
    const f = fixture('标题');
    f.child.brotherNotes = [f.root, f.child]; f.child.indexInBrotherNotes = 1;
    await f.actions.mergeToLastBrotherNoteThought({focusNote: f.child});
    assert.equal(f.child.title, '标题');
    assert.equal(f.root.childNotes.length, 1);
    assert.deepEqual(f.refreshed, []);
    assert.match(f.hud.join(' '), /相关思考/);
  }
  // Run the actual MNUtils mergeInto link cleanup before its native append.
  {
    const f = fixture('');
    const { host, root, child } = f;
    const id = 'marginnote4app://note/CHILD';
    child.noteURL = id;
    root.comments[1] = comment('resident', '原有正文 [来源](' + id + ')', {markdown:true});
    child.comments.splice(1);
    Object.assign(host.MNUtil, { studyController: { isNoteInReview: () => false },
      isMergeMarkdownComment: c => c.type === 'markdownComment',
      getMergeCommentTextAccess: c => ({ text:c.text, write(text){c.rawComment.text=text;} }),
    });
    child.convertLinksToNewVersion = child.cleanupBrokenLinks = child.fixMergeProblematicLinks = () => {};
    root.getLinkCommentsIndexArr = () => [];
    const start = mnutils.indexOf('MNNote.prototype.mergeInto =');
    assert.ok(start >= 0);
    vm.runInContext(mnutils.slice(start, mnutils.indexOf('\n/**', start)), host);
    await f.actions.mergeToParentAndMoveCommentToExcerpt({focusNote:child});
    assert.deepEqual(f.hud, []);
    assert.deepEqual(root.comments.slice(0,3).map(c=>c.testTag), ['new','proof','resident']);
    assert.equal(root.comments[2].text, '原有正文 ');
  }
  console.log('Toolbar merge menus, native append boundaries, field placement, proof backlinks and failure guards passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
