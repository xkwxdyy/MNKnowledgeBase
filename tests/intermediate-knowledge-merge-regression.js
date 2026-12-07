#!/usr/bin/env node
'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(resolveRuntimePath('utils.js', root), 'utf8');
const mergeSource = fs.readFileSync(resolveRuntimePath('KnowledgeBaseMergeTransaction.js', root), 'utf8');
const cp = value => JSON.parse(JSON.stringify(value));
const nativeGeometryValues = new WeakMap();
const nativeGeometry = value => { const result = {}; nativeGeometryValues.set(result, value); return result; };
const txt = (text, options = {}) => ({ type: 'TextNote', text, ...options });
const md = text => txt(text, { markdown: true });
const field = text => ({ type: 'HtmlComment', text });
const url = id => `marginnote4app://note/${id}`;
const link = noteid => txt(url(noteid));
const isNoteURL = value => /^marginnote[34]app:\/\/note\/[^\s]+$/.test(value || '');

function harness(options = {}) {
  const registry = new Map();
  const deferredCommits = [];
  const calls = { indexes: [], pins: [], refreshed: [], clones: [], warnings: [], deletions: [], merges: [], replacements: [], parentLinks: [] };
  let insideNativeGroup = false;
  const pins = [{ identity: 'pin-a', noteId: 'A', title: 'custom' }, { identity: 'pin-b', noteId: 'B', title: 'original B' }];
  class Note {
    constructor(noteId, comments = [], config = {}) {
      this.noteId = noteId; this.comments = cp(comments); this.type = config.type || '命题';
      this.noteTitle = config.title || `【命题】${noteId}`; this.tags = config.tags || []; this.childNotes = [];
      this.excerptText = config.excerptText || ''; this.excerptPic = config.excerptPic || null;
      for (const field of ['excerptTextMarkdown', 'textFirst', 'docMd5', 'startPage', 'endPage']) this[field] = config[field];
      this.note = this; registry.set(noteId, this);
      Object.defineProperty(this, 'hidden', { get() { return false; } });
    }
    static new(value) {
      if (value instanceof Note) return value;
      return registry.get(String(value || '').replace(/^marginnote[34]app:\/\/note\//, ''));
    }
    get title() { return this.noteTitle; }
    set title(value) { this.noteTitle = value; }
    get noteURL() { return url(this.noteId); }
    get MNComments() {
      return this.comments.map((comment, index) => ({
        index,
        detail: comment,
        type: comment.type === 'TextNote' ? (isNoteURL(comment.text) ? 'linkComment' : options.managerTreatsProvenanceAsMerged && comment.noteid ? 'mergedMarkdownComment' : (comment.markdown ? 'markdownComment' : 'textComment'))
          : comment.type === 'LinkNote' ? (comment.q_hblank ? 'blankImageComment' : comment.draft ? 'mergedChildMapComment'
            : comment.q_hpic ? (comment.q_hpic.drawing ? 'mergedImageCommentWithDrawing' : 'mergedImageComment')
              : comment.markdown ? 'mergedMarkdownComment' : 'mergedTextComment')
          : comment.type,
        get text() { return options.managerTreatsProvenanceAsMerged && comment.type === 'TextNote' && comment.noteid && !isNoteURL(comment.text) ? undefined : comment.type === 'LinkNote' ? comment.q_htext || '' : comment.text || ''; },
        get note() { return registry.get(comment.type === 'TextNote' && isNoteURL(comment.text) ? comment.text.split('/').pop() : comment.noteid); },
        set text(value) {
          if (!comment.q_htext) throw new Error('fixture setter only models merged excerpt text');
          const backing = registry.get(comment.noteid);
          if (!backing) throw new Error('missing backing');
          backing.excerptText = value;
          for (const note of registry.values()) for (const item of note.comments) if (item.noteid === backing.noteId && item.q_htext) item.q_htext = value;
        },
      }));
    }
    addChild(child) {
      if (child.parentNote) child.parentNote.childNotes.splice(child.parentNote.childNotes.indexOf(child), 1);
      this.childNotes.push(child); child.parentNote = this;
      if (options.failChildMove && this.noteId === 'B') { options.failChildMove = false; throw new Error('child move failed'); }
      return child;
    }
    removeFromParent() { if (this.parentNote) this.parentNote.childNotes.splice(this.parentNote.childNotes.indexOf(this), 1); this.parentNote = null; }
    clone(withDescendants) {
      calls.clones.push(this.noteId); throw new Error('native clone is forbidden in this merge path');
    }
    removeTags(tags) { this.tags = this.tags.filter(tag => !tags.includes(tag)); }
    appendTags(tags) { this.tags = [...new Set(this.tags.concat(tags))]; }
    merge(other) {
      calls.merges.push({ target: this.noteId, source: other.noteId, insideNativeGroup });
      other.nativeMergeAttempted = true;
      if (options.failMergeBefore) throw new Error('merge failed before append');
      if (!options.omitNativeExcerpt && (other.excerptText || other.excerptPic)) this.comments.push({ type: 'LinkNote', noteid: other.noteId, q_htext: other.excerptText, q_hpic: other.excerptPic });
      this.comments.push(...other.comments.map(comment => ({ ...cp(comment), ...(comment.type !== 'LinkNote' ? { noteid: other.noteId } : {}) })));
      const retire = () => {
        if (options.realGroupOnly) other.realGroupNoteIdForTopicId = () => this.noteId;
        else other.groupNoteId = this.noteId;
        if (options.retireRemovesParent) other.removeFromParent();
      };
      if (options.deferRetirement) deferredCommits.push(retire); else retire();
      if (options.nativeMergeChangesTitle) this.noteTitle += `;${other.noteTitle}`;
      if (options.mutateTargetOriginal) this.comments[0].text = 'unexpected native mutation';
      if (options.nativeMergeDropsTags) this.tags = [];
      if (options.nativeMergeAddsTags) this.tags.push('new native tag');
      if (options.nativeMergeRemovesSource) registry.delete('A');
      if (options.mutateSourceExcerpt) Object.assign(other, cp(options.mutateSourceExcerpt));
      if (options.mutateSourceExcerptInPlace) options.mutateSourceExcerptInPlace(other);
      if (options.nativeRemovesSourceLinks) {
        other.removeFromParent(); registry.delete(other.noteId);
        for (const note of registry.values()) note.comments = note.comments.filter(comment =>
          !(comment.type === 'TextNote' && comment.text === url(other.noteId)));
      }
      if (options.autoRewriteIncoming) {
        for (const note of registry.values()) if (note !== this && note !== other) for (const comment of note.comments) {
          if (comment.type === 'TextNote' && comment.text) comment.text = comment.text.split(url(other.noteId)).join(url(this.noteId));
        }
      }
      if (options.nativeMergeBlocksSourceRead) options.failNextSourceRead = true;
      if (options.failMergeAfter) throw new Error('merge failed after append');
      if (options.badNativePayload) this.comments[this.comments.length - 1].text = 'corrupted copy';
      if (options.corruptMergedDraft) this.comments.find(comment => comment.type === 'LinkNote' && comment.draft).draft = false;
      return this;
    }
    sortCommentsByNewIndices(destinations) {
      if (options.silentSortFailure) return;
      const sorted = [];
      destinations.forEach((destination, index) => { sorted[destination] = this.comments[index]; });
      this.comments = sorted;
      if (options.failSortAfter) throw new Error('sort failed after moving');
    }
    removeCommentByIndex(index) { this.comments.splice(index, 1); if (options.failRemoveSuffixAfter) throw new Error('suffix removal failed'); }
    replaceWithMarkdownComment(text, index) {
      calls.replacements.push({ noteId: this.noteId, index });
      if (options.failIncomingRemoved && this.noteId === 'C') { options.failIncomingRemoved = false; this.comments.splice(index, 1); throw new Error('incoming failed after removal'); }
      this.comments[index] = md(text);
      if (options.failIncomingOnce && this.noteId === 'C') { options.failIncomingOnce = false; throw new Error('incoming failed after replace'); }
    }
    replaceWithTextComment(text, index) { this.comments[index] = txt(text); }
    appendNoteLink(note) { this.comments.push(link(note.noteId)); }
    appendMarkdownComment(value) { this.comments.push(md(value)); }
    appendTextComment(value) { this.comments.push(txt(value)); }
    moveComment(from, to) { this.comments.splice(to, 0, this.comments.splice(from, 1)[0]); }
    _delete() {
      calls.deletions.push(this.noteId);
      throw new Error('physical deletion is forbidden in this merge path');
    }
    refresh() { calls.refreshed.push(this.noteId); }
    focusInMindMap() {}
  }
  const sandbox = {
    console, MNNote: Note, Map, Set, WeakMap,
    MNUtil: { NSValue2String: value => nativeGeometryValues.has(value) ? nativeGeometryValues.get(value) : value, currentNotebookId: 'TOPIC', getNoteById: value => { if (value === 'A' && options.failNextSourceRead) throw new Error('native read unavailable'); return registry.get(value); }, showHUD() {}, log() {} },
    KnowledgeBaseUtils: { log() {}, addErrorLog(error) { throw error; } },
    HtmlMarkdownUtils: { isHtmlMDComment() { return false; } },
  };
  if (options.pinner !== false) {
    sandbox.pinnerUtils = options.oldPinner ? {} : {
      prepareCardPinsNoteIdMigration(oldId, newId) {
        const selected = pins.filter(pin => pin.noteId === oldId);
        return {
          apply() { calls.pins.push('apply'); selected.forEach(pin => { pin.noteId = newId; }); if (options.failPin) throw new Error('pin persist failed'); return { success: true }; },
          verify() { calls.pins.push('verify'); assert.ok(selected.every(pin => pin.noteId === newId)); return { success: true }; },
          rollback() { calls.pins.push('rollback'); selected.forEach(pin => { pin.noteId = oldId; }); return { success: true }; },
          commit() { calls.pins.push('commit'); if (options.failPinCommit) throw new Error('pin UI failed'); return { success: true }; },
        };
      },
    };
  }
  sandbox.global = sandbox; sandbox.globalThis = sandbox;
  const context = vm.createContext(sandbox);
  vm.runInContext(`${source.slice(0, source.indexOf('\nclass KnowledgeBaseIndexer'))}\nthis.Template = KnowledgeBaseTemplate;`, context);
  vm.runInContext(`${mergeSource}\nthis.merge = KnowledgeBaseMergeTransaction;`, context);
  const Template = context.Template;
  Template.getNoteType = note => note.type;
  Template.mergeTitleLinkWords = (target, from) => { target.noteTitle += `;${from.noteTitle}`; };
  Template.syncFinalMakeCardIndex = (note, config) => {
    calls.indexes.push({ noteId: note.noteId, config: { ...config } });
    if (options.failIndexOnce) { options.failIndexOnce = false; return { success: false, error: 'index write failed' }; }
    return { success: true, entry: { id: note.noteId }, indexSource: 'main' };
  };
  Template.publishFinalMakeCardIndexPatch = () => {};
  Template.linkParentNote = note => {
    calls.parentLinks.push(note.noteId);
    const parentField = Template.findFieldObjectByNormalizedName(note, '所属');
    if (!parentField || !note.parentNote) throw new Error('parent-link fixture lacks field or native parent');
    const indices = Array.from(parentField.excludingFieldBlockIndexArr).sort((a, b) => b - a);
    for (const index of indices) if (note.comments[index].type === 'TextNote' && isNoteURL(note.comments[index].text)) note.removeCommentByIndex(index);
    note.appendNoteLink(note.parentNote); note.moveComment(note.comments.length - 1, parentField.index + 1);
  };
  const run = (target, from, config = {}) => context.merge.run(Template, target, from, config, () => ({ legacy: true }));
  const merge = (target, from, config = {}) => context.merge.finalizeSourceRemoval(run(target, from, config));
  const flushNativeCommits = () => { while (deferredCommits.length) deferredCommits.shift()(); };
  const withNativeGroup = fn => {
    insideNativeGroup = true;
    try { return fn(); }
    finally { insideNativeGroup = false; flushNativeCommits(); }
  };
  return { context, Note, Template, merge, run, flushNativeCommits, withNativeGroup, api: context.merge, registry, calls, pins };
}
function base(h, config = {}) {
  const a = new h.Note('A', [txt('new excerpt'), link('C')], config);
  const required = new h.Note('REQUIRED', [], { type: '归类', title: '“所需命题”相关命题' });
  required.addChild(a);
  assert.equal(h.Template.isRequiredPropositionsClassification(required), true);
  assert.equal(h.Template.ifTemplateMerged(a), false);
  assert.equal(h.Template.isIntermediateKnowledge(a), true);
  const b = new h.Note('B', [txt('old excerpt'), field('证明'), md('old proof'), field('应用'), link('D')]);
  const c = new h.Note('C', [md(`using [A](${url('A')}) and [B](${url('B')})`), link('A')]);
  const d = new h.Note('D');
  return { a, b, c, d, required };
}
const cleanComments = note => cp(note.comments).map(comment => { if (comment.type !== 'LinkNote') delete comment.noteid; return comment; });
let passed = 0;
function test(name, fn) { fn(); passed++; console.log(`ok ${passed} - ${name}`); }
function assertNoNativeCopyOrDelete(h) { assert.deepEqual(h.calls.clones, []); assert.deepEqual(h.calls.deletions, []); }

test('identical existing and incoming native excerpt comments preserve both copies', () => {
  for (const toBottom of [true, false]) {
    const h = harness(); const { a, b } = base(h);
    new h.Note('SHARED', [], { excerptText: 'shared excerpt' });
    const shared = { type: 'LinkNote', noteid: 'SHARED', q_htext: 'shared excerpt' };
    a.comments.unshift(cp(shared)); b.comments.unshift(cp(shared));
    const result = h.merge(b, a, { toBottom });
    assert.equal(result.success, true, result.error);
    assert.equal(b.comments.filter(c => c.type === 'LinkNote' && c.noteid === 'SHARED').length, 2);
    assert.deepEqual(h.registry.get('SHARED').excerptText, 'shared excerpt');
    assertNoNativeCopyOrDelete(h);
  }
});
test('merging roots only reads the structure of unrelated descendants and ancestors', () => {
  const h = harness(); const { a, b, required } = base(h);
  const group = a.addChild(new h.Note('GROUP')), leaf = group.addChild(new h.Note('LEAF'));
  const oldChild = b.addChild(new h.Note('OLD-CHILD')), ancestor = new h.Note('ANCESTOR');
  ancestor.addChild(required); ancestor.addChild(b);
  for (const note of [group, leaf, oldChild, ancestor]) for (const field of ['comments', 'excerptPic', 'excerptText']) {
    Object.defineProperty(note, field, { get() { throw Error('unrelated-content-must-not-be-read:' + note.noteId + ':' + field); } });
  }
  const prepared = h.api.prepareBeforeUndoGroup(h.Template, b, a);
  const result = h.merge(b, a, { _preparedMerge: prepared });
  assert.equal(result.success, true, result.error); assert.equal(group.parentNote, b); assert.equal(leaf.parentNote, group);
  assert.equal(oldChild.parentNote, b); assertNoNativeCopyOrDelete(h);
});

test('direct merge keeps A as backing, routes excerpt/application, updates incoming links and preserves B title', () => {
  const h = harness({ nativeMergeChangesTitle: true }); const { a, b, c } = base(h); const sourceBefore = cp(a.comments);
  const result = h.merge(b, a);
  assert.equal(result.success, true); assert.equal(h.registry.get('A'), a); assert.equal(a.groupNoteId, 'B'); assert.equal(a.parentNote, null);
  assert.equal(b.noteTitle, '【命题】B'); assert.deepEqual(a.comments, sourceBefore);
  assert.deepEqual(cleanComments(b), [txt('old excerpt'), txt('new excerpt'), field('证明'), md('old proof'), field('应用'), link('D'), link('C')]);
  assert.equal(c.MNComments[0].text, `using [A](${url('B')}) and [B](${url('B')})`); assert.equal(c.comments[1].text, url('B'));
  assert.equal(h.pins[0].noteId, 'B'); assert.equal(h.pins[0].title, 'custom'); assert.equal(h.pins[1].noteId, 'B');
  assert.equal(h.api.getUndoReceipts().length, 1); assert.equal(result._undoReceipt.isSourceActive(), false);
  assert.deepEqual(cp(h.calls.indexes[0].config.staleIds), ['A']); assertNoNativeCopyOrDelete(h);
});
test('body inline references stay in excerpt and only incoming application duplicates are removed', () => {
  const h = harness(); const { a, b } = base(h); const oldD = b.comments.at(-1);
  a.comments.push(md(`body [C](${url('C')}) remains here`), md(`[C](${url('C')})`), link('D'));
  assert.equal(h.merge(b, a).success, true); assert.ok(b.comments.includes(oldD));
  const app = h.Template.findFieldObjectByNormalizedName(b, '应用');
  assert.deepEqual(cp(app.excludingFieldBlockIndexArr.map(index => b.MNComments[index].text)), [url('D'), url('C')]);
  assert.ok(b.comments.findIndex(comment => comment.text && comment.text.includes('body [C]')) < b.comments.findIndex(comment => comment.text === '证明'));
  assertNoNativeCopyOrDelete(h);
});
test('main image excerpt retains A identity, handwriting and descendant hierarchy', () => {
  const h = harness(); const { a, b } = base(h, { excerptPic: { paint: 'image-1', drawing: 'overlay' } });
  a.comments.push({ type: 'PaintNote', paint: 'drawing-1', drawing: true });
  const group = a.addChild(new h.Note('GROUP')); const leaf = group.addChild(new h.Note('LEAF')); a.addChild(new h.Note('OTHER'));
  b.addChild(new h.Note('OLD'));
  assert.equal(h.merge(b, a).success, true);
  assert.deepEqual(b.childNotes.map(note => note.noteId), ['OLD', 'GROUP', 'OTHER']); assert.equal(leaf.parentNote, group);
  const excerpt = b.comments.find(comment => comment.q_hpic); assert.equal(excerpt.noteid, 'A'); assert.equal(excerpt.q_hpic.paint, 'image-1');
  assert.equal(b.comments.filter(comment => comment.q_hpic).length, 1); assert.ok(h.registry.has('A'));
  assert.ok(b.comments.some(comment => comment.paint === 'drawing-1')); assertNoNativeCopyOrDelete(h);
});
test('field mapping removes only new field headers and skipped contents, never source or existing B fields', () => {
  const h = harness(); const { a, b } = base(h); const oldHeader = b.comments[1];
  a.type = '思想方法'; a.comments = [txt('excerpt'), field('原理'), md('new proof'), field('应用'), link('C'), field('相关链接'), link('D')];
  const sourceBefore = cp(a.comments); assert.equal(h.Template.isIntermediateKnowledge(a), false);
  assert.equal(h.merge(b, a, { removeTitle: true }).success, true);
  assert.deepEqual(cleanComments(b), [txt('old excerpt'), txt('excerpt'), field('证明'), md('old proof'), md('new proof'), field('应用'), link('D'), link('C')]);
  assert.equal(b.comments[2], oldHeader); assert.deepEqual(a.comments, sourceBefore); assertNoNativeCopyOrDelete(h);
});
test('ordinary simple merge retains legacy path without cloning', () => {
  const h = harness({ pinner: false }); const { a, b } = base(h); a.removeFromParent();
  assert.equal(h.api.prepareBeforeUndoGroup(h.Template, b, a), null); assert.equal(h.merge(b, a).legacy, true); assertNoNativeCopyOrDelete(h);
});
test('ordinary source with descendants migrates hierarchy and honors title option', () => {
  const h = harness({ pinner: false }); const { a, b } = base(h); a.removeFromParent(); a.addChild(new h.Note('CHILD'));
  assert.equal(h.merge(b, a).success, true); assert.match(b.noteTitle, /A/); assert.equal(b.childNotes[0].noteId, 'CHILD'); assertNoNativeCopyOrDelete(h);
});
test('required-proposition ancestors identify untemplated knowledge and user tags stay intact', () => {
  const h = harness(); const { a, b, required } = base(h, { tags: ['personal annotation'] });
  const step = required.addChild(new h.Note('STEP')); step.addChild(a); b.tags = ['original'];
  assert.equal(h.Template.isIntermediateKnowledge(a), true); assert.equal(h.merge(b, a).success, true);
  assert.deepEqual(a.tags, ['personal annotation']); assert.deepEqual(b.tags, ['original']);
});
for (const fault of ['failPin', 'failChildMove']) test(`${fault}: pre-native failure restores exact children and Pins`, () => {
  const h = harness({ [fault]: true }); const { a, b, c } = base(h); const child = a.addChild(new h.Note('CHILD'));
  const beforeB = cp(b.comments), beforeC = cp(c.comments);
  assert.throws(() => h.merge(b, a)); assert.equal(child.parentNote, a); assert.equal(h.registry.has('A'), true);
  assert.deepEqual(b.comments, beforeB); assert.deepEqual(c.comments, beforeC); assert.equal(h.pins[0].noteId, 'A'); assert.equal(h.pins[1].noteId, 'B');
  assert.equal(h.calls.merges.length, 0); assertNoNativeCopyOrDelete(h);
});
for (const fault of ['failMergeBefore', 'failMergeAfter', 'badNativePayload', 'silentSortFailure', 'failSortAfter', 'failIncomingOnce', 'failIncomingRemoved', 'failIndexOnce', 'mutateTargetOriginal']) {
  test(`${fault}: after native merge attempt retain target and Pins, require explicit native undo`, () => {
    const h = harness({ [fault]: true }); const { a, b } = base(h); const child = a.addChild(new h.Note('CHILD'));
    const result = h.merge(b, a);
    assert.equal(result.success, false); assert.equal(result.committed, true); assert.equal(result.requiresUndo, true); assert.match(result.error, /原生撤销/);
    assert.equal(child.parentNote, b); assert.equal(h.pins[0].noteId, 'B'); assert.equal(h.calls.pins.includes('rollback'), false);
    assert.equal(h.registry.has('A'), true); assertNoNativeCopyOrDelete(h);
  });
}
test('missing target field and native-owned skipped LinkNote reject before any mutation', () => {
  {
    const h = harness(); const { a, b } = base(h); b.comments = [txt('old excerpt'), field('证明')];
    assert.throws(() => h.merge(b, a), /缺少字段/); assert.equal(h.calls.pins.length, 0); assertNoNativeCopyOrDelete(h);
  }
  {
    const h = harness(); const { a, b } = base(h);
    a.comments.push(field('相关链接'), { type: 'LinkNote', noteid: 'E', q_htext: 'owned excerpt' });
    assert.throws(() => h.api.prepareBeforeUndoGroup(h.Template, b, a), /底层卡片/);
    assert.equal(h.calls.merges.length, 0); assert.equal(h.calls.pins.length, 0); assertNoNativeCopyOrDelete(h);
  }
});
test('partial suffix removal failure reports native undo without touching original target prefix', () => {
  const h = harness({ failRemoveSuffixAfter: true }); const { a, b } = base(h); const originals = b.comments.slice();
  a.comments.push(field('相关链接'), link('D'));
  const result = h.merge(b, a); assert.equal(result.requiresUndo, true);
  originals.forEach((comment, index) => assert.equal(b.comments[index], comment)); assert.equal(h.pins[0].noteId, 'B');
});
test('cycle, identical-source, installed old MNPinner and already-backed source fail closed', () => {
  const h = harness(); const { a, b } = base(h); a.addChild(b);
  assert.throws(() => h.merge(b, a), /子树/); assert.throws(() => h.merge(a, a), /不同/); assertNoNativeCopyOrDelete(h);
  const old = harness({ oldPinner: true }); const data = base(old);
  assert.throws(() => old.merge(data.b, data.a), /MNPinner/); assert.equal(old.calls.pins.length, 0);
  const backed = harness(); const cards = base(backed); cards.a.groupNoteId = 'C';
  assert.throws(() => backed.merge(cards.b, cards.a), /摘录保留/); assert.equal(backed.calls.merges.length, 0);
});
test('actual shared entry preserves keepOnlyExcerpt application routing', () => {
  const h = harness(); const { a, b, c } = base(h);
  const result = h.Template.renewKnowledgeNotesInTransaction(b, a, { keepOnlyExcerpt: true }); h.api.finalizeSourceRemoval(result);
  assert.equal(result.success, true); assert.equal(h.registry.has('A'), true);
  const app = h.Template.findFieldObjectByNormalizedName(b, '应用');
  assert.deepEqual(cp(app.excludingFieldBlockIndexArr.map(index => b.MNComments[index].text)), [url('D'), url('C')]); assert.equal(c.comments[1].text, url('B'));
});
test('main excerpt without comments or field headers merges exactly once with A backing', () => {
  const h = harness({ pinner: false }); const { a } = base(h, { excerptText: 'source native excerpt' }); a.comments = [];
  const b = new h.Note('B', [txt('old text')]); assert.equal(h.merge(b, a).success, true);
  assert.equal(b.comments.length, 2); assert.equal(b.comments[1].noteid, 'A'); assert.equal(b.comments[1].q_htext, 'source native excerpt'); assertNoNativeCopyOrDelete(h);
});
test('missing native main excerpt requires undo and never deletes backing source', () => {
  const h = harness({ omitNativeExcerpt: true }); const { a, b } = base(h, { excerptText: 'source main' });
  const result = h.merge(b, a); assert.equal(result.requiresUndo, true); assert.match(result.error, /主摘录/); assert.equal(h.registry.has('A'), true); assertNoNativeCopyOrDelete(h);
});
test('merged Markdown incoming proof updates its existing backing excerpt', () => {
  const h = harness(); const { a, b, c } = base(h); const original = `merged proof uses [A](${url('A')})`;
  const backing = new h.Note('E', [], { excerptText: original }); c.comments.push({ type: 'LinkNote', noteid: 'E', q_htext: original, markdown: true });
  assert.equal(h.merge(b, a).success, true); assert.equal(backing.excerptText, `merged proof uses [A](${url('B')})`); assert.equal(c.comments.at(-1).noteid, 'E');
});
test('native loss of original target tags requires native undo and keeps Pins on B', () => {
  const h = harness({ nativeMergeDropsTags: true }); const { a, b } = base(h); b.tags = ['original'];
  const result = h.merge(b, a); assert.equal(result.requiresUndo, true); assert.match(result.error, /标签/); assert.equal(h.pins[0].noteId, 'B');
});
test('unreadable source keeps a safe history receipt but cannot pass retirement verification', () => {
  const h = harness({ nativeMergeBlocksSourceRead: true }); const { a, b } = base(h); const result = h.merge(b, a);
  assert.equal(result.success, false); assert.equal(result.pendingVerification, true); assert.equal(h.pins[0].noteId, 'B'); assert.equal(h.api.getUndoReceipts().length, 1);
  assert.throws(() => result._undoReceipt.isSourceActive(), /unavailable/); assertNoNativeCopyOrDelete(h);
});
test('pure preparation and deferred retirement finish after group commit without native clone or delete', () => {
  const h = harness({ deferRetirement: true, retireRemovesParent: true }); const { a, b } = base(h); const group = a.addChild(new h.Note('GROUP')); const leaf = group.addChild(new h.Note('LEAF'));
  const beforeA = cp(a.comments), beforeB = cp(b.comments), count = h.registry.size;
  const prepared = h.api.prepareBeforeUndoGroup(h.Template, b, a);
  assert.equal(prepared.nativeMutationFree, true); assert.equal(h.registry.size, count); assert.deepEqual(a.comments, beforeA); assert.deepEqual(b.comments, beforeB); assert.equal(group.parentNote, a);
  const result = h.run(b, a, { _preparedMerge: prepared });
  assert.equal(result.pendingVerification, true); assert.equal(result.preparedBeforeUndoGroup, true); assert.equal(h.api.finalizeSourceRemoval(result).success, false);
  assert.equal(h.api.getUndoReceipts().length, 1); assert.equal(result._undoReceipt.isSourceActive(), false); assert.equal(h.pins[0].noteId, 'B');
  h.flushNativeCommits(); assert.equal(h.api.finalizeSourceRemoval(result).success, true); assert.equal(result.pendingVerification, false);
  assert.equal(h.api.getUndoReceipts().length, 1); h.api.finalizeSourceRemoval(result); assert.equal(h.api.getUndoReceipts().length, 1);
  assert.equal(group.parentNote, b); assert.equal(leaf.parentNote, group); assert.equal(h.registry.get('A'), a); assertNoNativeCopyOrDelete(h);
});
test('fresh realGroupNoteIdForTopicId alone verifies native retirement', () => {
  const h = harness({ realGroupOnly: true }); const { a, b } = base(h); const result = h.merge(b, a);
  assert.equal(a.groupNoteId, undefined); assert.equal(result.success, true); assert.equal(result._undoReceipt.isSourceActive(), false);
});
test('prepared merges reject changed merged-root content and child order before moving Pins', () => {
  for (const change of [({ a }) => { a.comments[0].text = 'edited'; }, ({ b }) => { b.comments[0].text = 'edited'; }, ({ a }) => { a.childNotes.reverse(); }]) {
    const h = harness(); const data = base(h); const group = data.a.addChild(new h.Note('GROUP')); const leaf = group.addChild(new h.Note('LEAF')); data.a.addChild(new h.Note('OTHER'));
    const prepared = h.api.prepareBeforeUndoGroup(h.Template, data.b, data.a); change({ ...data, leaf });
    assert.throws(() => h.run(data.b, data.a, { _preparedMerge: prepared }), /过期/); assert.equal(h.calls.pins.length, 0); assert.equal(group.parentNote, data.a);
    assert.throws(() => h.run(data.b, data.a, { _preparedMerge: prepared }), /已使用/); assertNoNativeCopyOrDelete(h);
  }
});
test('unrelated descendant content edits do not invalidate root merge preparation', () => {
  const h = harness(); const { a, b } = base(h);
  const group = a.addChild(new h.Note('GROUP')), leaf = group.addChild(new h.Note('LEAF'));
  const prepared = h.api.prepareBeforeUndoGroup(h.Template, b, a);
  leaf.comments.push(txt('edited leaf body')); leaf.excerptPic = { paint: 'new leaf image' };
  const result = h.merge(b, a, { _preparedMerge: prepared });
  assert.equal(result.success, true, result.error); assert.equal(leaf.parentNote, group);
  assert.deepEqual(cp(leaf.comments), [txt('edited leaf body')]); assert.deepEqual(leaf.excerptPic, { paint: 'new leaf image' });
});
test('derived picture layout caches do not invalidate root merge preparation', () => {
  for (const side of ['source', 'target']) {
    const h = harness(); const { a, b } = base(h);
    const note = side === 'source' ? a : b;
    note.comments.unshift({ type: 'LinkNote', noteid: 'PICTURE', q_hpic: { paint: 'retained pixels' } });
    const prepared = h.api.prepareBeforeUndoGroup(h.Template, b, a);
    note.comments[0].q_hpic.size = { width: 100, height: 80 };
    note.comments[0].q_hpic.selList = ['derived layout cache'];
    const result = h.merge(b, a, { _preparedMerge: prepared });
    assert.equal(result.success, true, result.error);
    assert.ok(b.comments.some(c => c.noteid === 'PICTURE' && c.q_hpic.paint === 'retained pixels'));
  }
});
test('actual picture payload changes still invalidate root merge preparation', () => {
  for (const change of [picture => { picture.paint = 'changed pixels'; }, picture => { picture.selLst = [{ rect: { x: 1, y: 2, width: 3, height: 4 } }]; }]) {
    const h = harness(); const { a, b } = base(h);
    a.comments.unshift({ type: 'LinkNote', noteid: 'PICTURE', q_hpic: { paint: 'before' } });
    const prepared = h.api.prepareBeforeUndoGroup(h.Template, b, a); change(a.comments[0].q_hpic);
    assert.throws(() => h.run(b, a, { _preparedMerge: prepared }), /过期/);
    assert.equal(h.calls.merges.length, 0);
  }
});
test('prepared plans bind card identity and field options', () => {
  const h = harness(); const { a, b } = base(h); const prepared = h.api.prepareBeforeUndoGroup(h.Template, b, a);
  assert.throws(() => h.run(new h.Note('OTHER'), a, { _preparedMerge: prepared }), /其他卡片/);
  assert.throws(() => h.run(b, a, { _preparedMerge: prepared, keepOnlyExcerpt: true }), /选项/); assert.equal(h.calls.pins.length, 0); assertNoNativeCopyOrDelete(h);
});
test('one native group contains direct merge and no native clone or physical deletion', () => {
  const h = harness({ deferRetirement: true, retireRemovesParent: true }); const { a, b } = base(h); const prepared = h.api.prepareBeforeUndoGroup(h.Template, b, a);
  const result = h.withNativeGroup(() => h.run(b, a, { _preparedMerge: prepared })); assert.equal(h.api.finalizeSourceRemoval(result).success, true);
  assert.deepEqual(h.calls.merges, [{ target: 'B', source: 'A', insideNativeGroup: true }]); assertNoNativeCopyOrDelete(h);
});
test('history receipt distinguishes restored A from backing and refreshes restored/merged indexes', () => {
  const h = harness(); const { a, b, required } = base(h); const originalB = cp(b.comments); const result = h.merge(b, a); const receipt = result._undoReceipt;
  assert.equal(receipt.isSourceActive(), false);
  a.groupNoteId = undefined; required.addChild(a); b.comments = cp(originalB); assert.equal(receipt.isSourceActive(), true);
  receipt.pinMigration.rollback(); receipt.onStateReconciled('restored');
  assert.equal(h.pins[0].noteId, 'A'); assert.deepEqual(h.calls.indexes.slice(-3).map(call => call.noteId), ['A', 'B', 'C']);
  a.groupNoteId = 'B'; a.removeFromParent(); assert.equal(receipt.isSourceActive(), false);
  receipt.pinMigration.apply(); receipt.onStateReconciled('merged');
  assert.equal(h.pins[0].noteId, 'B'); assert.deepEqual(cp(h.calls.indexes.at(-2).config.staleIds), ['A']); assert.equal(h.calls.indexes.at(-1).noteId, 'C');
});
test('index-only receipts without MNPinner refresh modified proof indexes on merge and undo', () => {
  const h = harness({ pinner: false }); const { a, b } = base(h); const result = h.merge(b, a);
  assert.equal(result.success, true); assert.equal(result._undoReceipt.pinMigration, null); assert.equal(h.api.getUndoReceipts().length, 1);
  assert.deepEqual(h.calls.indexes.map(call => call.noteId), ['B', 'C']);
  a.groupNoteId = undefined; result._undoReceipt.onStateReconciled('restored');
  assert.deepEqual(h.calls.indexes.slice(-3).map(call => call.noteId), ['A', 'B', 'C']);
});
test('history index persistence failures propagate for retry', () => {
  const h = harness(); const { a, b } = base(h); const receipt = h.merge(b, a)._undoReceipt;
  h.Template.syncFinalMakeCardIndex = () => ({ success: false, error: 'disk unavailable' });
  assert.throws(() => receipt.onStateReconciled('merged'), /disk unavailable/);
});
test('native merge may consume plain A and remove ordinary parent references; rebuild ownership without overwriting shifted headers', () => {
  const h = harness({ nativeRemovesSourceLinks: true }); const { a, b, c } = base(h);
  b.comments.splice(3, 0, field('相关链接'));
  const group = a.addChild(new h.Note('GROUP', [field('所属'), link('A'), field('相关思考'), field('包含')], { type: '归类', title: '“所需命题”相关命题' }));
  const thoughtHeader = group.comments[2], containsHeader = group.comments[3];
  const leaf = group.addChild(new h.Note('LEAF')); a.comments.push(link('GROUP'));
  const result = h.merge(b, a);
  assert.equal(result.success, true, result.error); assert.equal(h.registry.has('A'), false); assert.equal(result._undoReceipt.isSourceActive(), false);
  assert.equal(group.parentNote, b); assert.equal(leaf.parentNote, group); assert.deepEqual(h.calls.parentLinks, ['GROUP']);
  assert.deepEqual(group.comments, [field('所属'), link('B'), field('相关思考'), field('包含')]);
  assert.equal(group.comments[2], thoughtHeader); assert.equal(group.comments[3], containsHeader);
  assert.equal(c.comments[0].text, `using [A](${url('B')}) and [B](${url('B')})`); assert.equal(c.comments[1].text, url('B'));
  const related = h.Template.findFieldObjectByNormalizedName(b, '相关链接');
  const app = h.Template.findFieldObjectByNormalizedName(b, '应用');
  assert.deepEqual(cp(related.excludingFieldBlockIndexArr.map(index => b.comments[index].text)), [url('GROUP')]);
  assert.deepEqual(cp(app.excludingFieldBlockIndexArr.map(index => b.comments[index].text)), [url('D'), url('C')]);
  assertNoNativeCopyOrDelete(h);
});
test('raw TextNote with provenance remains a normal writable comment even when manager labels it mergedMarkdown', () => {
  const h = harness({ managerTreatsProvenanceAsMerged: true }); const { a, b, c } = base(h);
  c.comments = [{ ...md(`body [A](${url('A')})`), noteid: 'A' }];
  assert.equal(c.MNComments[0].type, 'mergedMarkdownComment'); assert.equal(c.MNComments[0].text, undefined);
  const result = h.merge(b, a); assert.equal(result.success, true, result.error);
  assert.equal(c.comments[0].text, `body [A](${url('B')})`); assert.equal(a.excerptText, '');
  assert.deepEqual(h.calls.replacements, [{ noteId: 'C', index: 0 }]);
});
test('already rewritten native incoming Markdown and TextNote URL references are accepted without duplicate replacement', () => {
  const h = harness({ autoRewriteIncoming: true }); const { a, b, c } = base(h);
  const result = h.merge(b, a); assert.equal(result.success, true, result.error);
  assert.equal(c.comments[0].text, `using [A](${url('B')}) and [B](${url('B')})`); assert.equal(c.comments[1].text, url('B'));
  assert.equal(h.calls.replacements.length, 0); assert.ok(h.calls.indexes.some(call => call.noteId === 'C'));
});
test('ordinary TextNote URL incoming reference is rewritten without touching the merged source backing', () => {
  const h = harness(); const { a, b, c } = base(h); const originalLink = c.comments[1];
  const result = h.merge(b, a); assert.equal(result.success, true, result.error);
  assert.notEqual(c.comments[1], originalLink); assert.equal(c.comments[1].text, url('B'));
  assert.equal(originalLink.text, url('A')); assert.equal(a.groupNoteId, 'B'); assert.equal(h.registry.get('A'), a);
  assert.deepEqual(h.calls.replacements, [{ noteId: 'C', index: 0 }, { noteId: 'C', index: 1 }]);
});
test('post-merge error immediately registers receipt but pending native grouping is not mistaken for undo', () => {
  const h = harness({ deferRetirement: true, failIndexOnce: true }); const { a, b, required } = base(h);
  const originalB = cp(b.comments); const child = a.addChild(new h.Note('CHILD'));
  const result = h.run(b, a);
  assert.equal(result.requiresUndo, true); assert.equal(h.api.getUndoReceipts().length, 1);
  assert.equal(a.groupNoteId, undefined); assert.equal(a.parentNote, required); assert.equal(child.parentNote, b);
  assert.equal(result._undoReceipt.isSourceActive(), false); assert.equal(h.pins[0].noteId, 'B');
  a.addChild(child); required.addChild(a); b.comments = cp(originalB);
  assert.equal(result._undoReceipt.isSourceActive(), true, 'only the original native source and target shape represents undo');
});
test('whole-URL TextNote parent link removed by native merge is recognized semantically and rebuilt safely', () => {
  const h = harness({ nativeRemovesSourceLinks: true }); const { a, b, c } = base(h);
  b.comments.splice(3, 0, field('相关链接'));
  const group = a.addChild(new h.Note('GROUP', [field('所属'), txt(url('A')), field('相关思考'), field('包含')], { type: '归类', title: '“所需命题”相关命题' }));
  const thoughtHeader = group.comments[2], containsHeader = group.comments[3];
  a.comments.push(link('GROUP'));
  assert.equal(group.comments[1].type, 'TextNote'); assert.equal(group.MNComments[1].type, 'linkComment');
  assert.equal(h.Template.getStandaloneNoteLinkInfoFromComment(group.MNComments[1]).noteId, 'A');
  const result = h.merge(b, a);
  assert.equal(result.success, true, result.error); assert.equal(h.registry.has('A'), false);
  assert.deepEqual(h.calls.parentLinks, ['GROUP']); assert.deepEqual(group.comments, [field('所属'), link('B'), field('相关思考'), field('包含')]);
  assert.equal(group.comments[2], thoughtHeader); assert.equal(group.comments[3], containsHeader);
  assert.equal(c.comments[0].text, `using [A](${url('B')}) and [B](${url('B')})`);
  assert.equal(group.parentNote, b); assert.equal(h.pins[0].noteId, 'B'); assertNoNativeCopyOrDelete(h);
});

test('native deletion of a primary excerpt cannot pass merge or retirement verification', () => {
  const h = harness({ nativeMergeRemovesSource: true }); const { a, b } = base(h, { excerptText: 'document primary excerpt', docMd5: 'DOC', startPage: 2, endPage: 3 });
  const result = h.merge(b, a);
  assert.equal(result.success, false); assert.equal(result.requiresUndo, true); assert.match(result.error, /主摘录|原生撤销/);
});
for (const mutation of [{ excerptText: 'lost text' }, { excerptPic: { paint: 'other' } }, { excerptPic: { paint: 'image', selLst: [{ pageNo: 2, rect: { x: 99 } }] } }, { docMd5: 'OTHER' }, { startPage: 99 }, { endPage: 99 }, { excerptTextMarkdown: false }, { textFirst: false }]) {
  test(`primary excerpt preservation rejects native mutation ${JSON.stringify(mutation)}`, () => {
    const h = harness({ mutateSourceExcerpt: mutation }); const { a, b } = base(h, { excerptText: 'primary', excerptPic: { paint: 'image', selLst: [{ pageNo: 2, rect: { x: 1 } }] }, docMd5: 'DOC', startPage: 2, endPage: 3, excerptTextMarkdown: true, textFirst: true });
    const result = h.merge(b, a); assert.equal(result.success, false); assert.equal(result.requiresUndo, true); assert.match(result.error, /主摘录|文档关联/);
  });
}
for (const part of ['rect', 'imgRect']) {
  test(`opaque native ${part} changes cannot bypass primary excerpt verification`, () => {
    const h = harness({ mutateSourceExcerptInPlace(a) {
      a.excerptPic.selLst[0][part] = nativeGeometry('{{-1.5, 3.25}, {40, 50}}');
    } });
    const { a, b } = base(h, { excerptText: 'primary', excerptPic: { paint: 'image', size: nativeGeometry('{120.5, 80.25}'), selLst: [{ pageNo: 2, rect: nativeGeometry('{{-1.5, 2.25}, {40, 50}}'), imgRect: nativeGeometry('{{-1.5, 2.25}, {40, 50}}') }] } });
    const result = h.merge(b, a); assert.equal(result.success, false); assert.equal(result.requiresUndo, true);
  });
}
test('derived image getter size and selList caches do not invalidate merge', () => {
  const h = harness({ mutateSourceExcerptInPlace(a) { a.excerptPic.size = { width: 120, height: 5 }; a.excerptPic.selList = [{ pageNo: 2, rect: { x: 1, y: 2, width: 40, height: 50 } }]; } });
  const { a, b } = base(h, { excerptText: 'primary', excerptPic: { paint: 'image', size: nativeGeometry('{120.5, 80.25}'), selLst: [{ pageNo: 2, rect: nativeGeometry('{{1, 2}, {40, 50}}') }] } });
  const result = h.merge(b, a); assert.equal(result.success, true, result.error);
});
test('final verification rejects primary excerpt loss or document mutation after merge returns', () => {
  for (const mutate of [(h) => h.registry.delete('A'), (h, a) => { a.docMd5 = 'OTHER'; }]) {
    const h = harness(); const { a, b } = base(h, { excerptText: 'primary', docMd5: 'DOC', startPage: 2 });
    const result = h.run(b, a); mutate(h, a); h.api.finalizeSourceRemoval(result);
    assert.equal(result.success, false); assert.equal(result.requiresUndo, true); assert.match(result.error, /原生撤销/);
  }
});
test('deferred native ownership with a residual old parent requires undo without finalizer mutation', () => {
  const h = harness({ deferRetirement: true }); const { a, b, required } = base(h, { excerptText: 'primary', docMd5: 'DOC', startPage: 2 });
  const result = h.run(b, a); assert.equal(a.parentNote, required); assert.equal(result.requiresUndo, false);
  h.flushNativeCommits(); h.api.finalizeSourceRemoval(result); assert.equal(result.success, false); assert.equal(result.requiresUndo, true); assert.equal(result.pendingVerification, false); assert.equal(a.parentNote, required);
});
test('direct-child source with residual parent requires undo instead of indefinite verification', () => {
  const h = harness({ deferRetirement: true }); const { a, b } = base(h, { excerptText: 'primary' }); b.addChild(a);
  const result = h.run(b, a); h.flushNativeCommits(); h.api.finalizeSourceRemoval(result);
  assert.equal(result.success, false); assert.equal(result.requiresUndo, true); assert.equal(result.pendingVerification, false); assert.equal(a.parentNote, b);
});
test('post-merge editing of the backing excerpt does not look like undo or invalidate history', () => {
  const h = harness(); const { a, b } = base(h, { excerptText: 'primary', docMd5: 'DOC', startPage: 2 }); const result = h.merge(b, a);
  assert.equal(result.success, true); a.excerptText = 'OCR corrected primary';
  assert.doesNotThrow(() => result._undoReceipt.isSourceActive()); assert.equal(result._undoReceipt.isSourceActive(), false);
});
test('direct-child source waits for native group retirement before final child-list verification', () => {
  const h = harness({ deferRetirement: true, retireRemovesParent: true }); const { a, b } = base(h, { excerptText: 'primary' }); b.addChild(a);
  const result = h.run(b, a); assert.equal(result.requiresUndo, false, result.error); assert.equal(a.parentNote, b);
  h.flushNativeCommits(); h.api.finalizeSourceRemoval(result); assert.equal(result.success, true, result.error); assert.equal(a.parentNote, null);
});
test('prepared merge rejects document-linkage changes before native mutation', () => {
  const h = harness(); const { a, b } = base(h, { excerptText: 'primary', docMd5: 'DOC', startPage: 2 });
  const prepared = h.api.prepareBeforeUndoGroup(h.Template, b, a); a.docMd5 = 'OTHER';
  assert.throws(() => h.run(b, a, { _preparedMerge: prepared }), /过期/); assert.equal(h.calls.merges.length, 0); assert.equal(h.calls.pins.length, 0);
});
test('ordinary leaf source with owned native excerpt LinkNote cannot use legacy copying', () => {
  const h = harness({ pinner: false }); const a = new h.Note('A', [{ type: 'LinkNote', noteid: 'E', q_htext: 'owned excerpt' }]); const b = new h.Note('B'); new h.Note('E', [], { excerptText: 'owned excerpt' });
  assert.equal(h.Template.isIntermediateKnowledge(a), false);
  const prepared = h.api.prepareBeforeUndoGroup(h.Template, b, a); assert.ok(prepared);
  const result = h.merge(b, a); assert.equal(result.legacy, undefined); assert.equal(result.success, true); assert.equal(b.comments[0].noteid, 'E'); assert.equal(h.registry.has('E'), true); assertNoNativeCopyOrDelete(h);
});

test('ordinary legacy fallback rejects backing cards, cross-notebook pairs and deleted native identities before writes', () => {
  for (const fault of ['source-backed', 'target-backed', 'foreign-notebook', 'source-deleted', 'target-deleted']) {
    const h = harness({ pinner: false }); const a = new h.Note('A'); const b = new h.Note('B');
    if (fault === 'source-backed') a.groupNoteId = 'OTHER';
    if (fault === 'target-backed') b.groupNoteId = 'OTHER';
    if (fault === 'foreign-notebook') { a.notebookId = 'BOOK-1'; b.notebookId = 'BOOK-2'; }
    if (fault === 'source-deleted') h.registry.delete('A');
    if (fault === 'target-deleted') h.registry.delete('B');
    assert.throws(() => h.api.prepareBeforeUndoGroup(h.Template, b, a), /合并失败|学习集|摘录保留/);
    assert.throws(() => h.run(b, a), /合并失败|学习集|摘录保留/);
    assert.equal(h.calls.merges.length, 0); assertNoNativeCopyOrDelete(h);
  }
});

test('empty and draft native LinkNotes route ordinary leaf sources through direct native merge', () => {
  for (const flags of [{}, { draft: true }]) {
    const h = harness({ pinner: false });
    const owned = { type: 'LinkNote', noteid: 'E', ...flags };
    const a = new h.Note('A', [owned]), b = new h.Note('B'), backing = new h.Note('E', [], { excerptText: 'owned source content' });
    assert.equal(a.MNComments[0].type, flags.draft ? 'mergedChildMapComment' : 'mergedTextComment');
    assert.equal(h.Template.isIntermediateKnowledge(a), false);
    assert.ok(h.api.prepareBeforeUndoGroup(h.Template, b, a), 'a raw LinkNote always needs the direct native path');
    const result = h.merge(b, a);
    assert.equal(result.legacy, undefined); assert.equal(result.success, true, result.error);
    assert.deepEqual(b.comments[0], owned); assert.equal(h.registry.get('E'), backing);
    assertNoNativeCopyOrDelete(h);
  }
});
test('empty and draft native LinkNotes in skipped fields reject before any mutation', () => {
  for (const flags of [{}, { draft: true }]) {
    const h = harness(); const { a, b } = base(h);
    a.comments.push(field('相关链接'), { type: 'LinkNote', noteid: 'E', ...flags });
    const sourceBefore = cp(a.comments), targetBefore = cp(b.comments);
    assert.throws(() => h.api.prepareBeforeUndoGroup(h.Template, b, a), /底层卡片/);
    assert.deepEqual(a.comments, sourceBefore); assert.deepEqual(b.comments, targetBefore);
    assert.equal(h.calls.merges.length, 0); assert.equal(h.calls.pins.length, 0); assertNoNativeCopyOrDelete(h);
  }
});
test('native consumption of plain source links preserves unrelated empty and draft ownership comments', () => {
  for (const flags of [{}, { draft: true }]) {
    const h = harness({ nativeRemovesSourceLinks: true }); const { a, b, c } = base(h);
    const owned = { type: 'LinkNote', noteid: 'E', ...flags };
    const backing = new h.Note('E', [], { excerptText: 'owned source content' }); c.comments.push(owned);
    const result = h.merge(b, a); assert.equal(result.success, true, result.error);
    assert.equal(h.registry.has('A'), false); assert.equal(h.registry.get('E'), backing);
    assert.equal(c.comments[1], owned, 'the native-owned comment must survive while the removed ordinary reference is rebuilt after it');
    assert.deepEqual(c.comments[1], { type: 'LinkNote', noteid: 'E', ...flags });
    assert.equal(c.comments.filter(comment => comment.type === 'LinkNote' && comment.noteid === 'E').length, 1);
    assert.equal(c.comments.at(-1).text, url('B')); assertNoNativeCopyOrDelete(h);
  }
});
test('native loss of a draft ownership marker requires undo instead of passing content verification', () => {
  const h = harness({ pinner: false, corruptMergedDraft: true });
  const a = new h.Note('A', [{ type: 'LinkNote', noteid: 'E', draft: true }]), b = new h.Note('B');
  new h.Note('E', [], { excerptText: 'child mind-map source content' });
  const result = h.merge(b, a);
  assert.equal(result.success, false); assert.equal(result.requiresUndo, true);
  assert.match(result.error, /未完整保留|原生撤销/); assert.equal(h.registry.has('E'), true); assertNoNativeCopyOrDelete(h);
});
test('changing a draft ownership marker invalidates a prepared merge before any native mutation', () => {
  const h = harness({ pinner: false });
  const a = new h.Note('A', [{ type: 'LinkNote', noteid: 'E', draft: true }]), b = new h.Note('B');
  new h.Note('E');
  const prepared = h.api.prepareBeforeUndoGroup(h.Template, b, a); a.comments[0].draft = false;
  assert.throws(() => h.run(b, a, { _preparedMerge: prepared }), /过期/);
  assert.equal(h.calls.merges.length, 0); assertNoNativeCopyOrDelete(h);
});

test('incoming MN3 scheme auto-rewrite, multi-step duplicate citations and derived layout cache updates succeed cleanly', () => {
  // 1. MN3 scheme auto-rewritten by native merge: marginnote3app://note/A -> marginnote3app://note/B
  {
    const h = harness();
    const { a, b, c } = base(h);
    c.comments = [
      md('是线性子空间 [网判据](marginnote3app://note/a)'),
      txt('marginnote3app://note/A')
    ];
    const origMerge = b.merge.bind(b);
    b.merge = other => {
      const res = origMerge(other);
      c.comments[0].text = '是线性子空间 [网判据](marginnote3app://note/B)';
      c.comments[1].text = 'marginnote3app://note/B';
      return res;
    };
    const result = h.merge(b, a);
    assert.equal(result.success, true, result.error);
    assert.equal(result.requiresUndo, false);
  }
  // 2. Caller has an earlier removed plain link + two identical markdown citations in different proof steps
  {
    const h = harness({ nativeRemovesSourceLinks: true });
    const { a, b, c } = base(h);
    c.comments = [
      link('A'),
      md(`step 1 uses [A](${url('A')})`),
      txt('intermediate step'),
      md(`step 1 uses [A](${url('A')})`)
    ];
    const result = h.merge(b, a);
    assert.equal(result.success, true, result.error);
    assert.equal(c.comments.filter(cm => cm.text === `step 1 uses [A](${url('B')})`).length, 2);
  }
  // 3. Native layout cache (size / html) populated on caller comment during merge without altering text
  {
    const h = harness();
    const { a, b, c } = base(h);
    c.comments = [md(`proof cites [A](${url('A')})`)];
    const origMerge = b.merge.bind(b);
    b.merge = other => {
      const res = origMerge(other);
      c.comments[0].size = '{320, 48}';
      c.comments[0].html = '<p>cached</p>';
      return res;
    };
    const result = h.merge(b, a);
    assert.equal(result.success, true, result.error);
    assert.equal(c.comments[0].text, `proof cites [A](${url('B')})`);
  }
  // 4. Bare note URL stored with markdown:true (from prior replaceWithMarkdownComment) removed by native merge
  {
    const h = harness({ nativeRemovesSourceLinks: true });
    const { a, b, c } = base(h);
    assert.equal(
      h.Template.getStandaloneNoteLinkInfoFromComment({ type: 'markdownComment', text: url('A') }).noteId,
      'A',
      'Bare note URL classified as markdownComment is recognized as standalone link'
    );
    c.comments = [
      md(url('A')),
      txt('marginnote3app://note/A'),
      txt('marginnote3app://note/A')
    ];
    const result = h.merge(b, a);
    assert.equal(result.success, true, result.error);
    assert.equal(c.comments.every(cm => cm.text === url('B')), true);
    assert.equal(c.comments.length, 2);
  }
  // 5. Legacy MN3 leaf card (history-card / 思想方法) with structural 所属 / 包含 and historical fields (核心思路, 所需知识, 归纳总结) merges into 命题 target lacking 所属
  {
    const h = harness();
    const a = new h.Note('HIST_TM', [
      field('所属'),
      link('OLD_CLS_PARENT'),
      txt('所属下遗留的非链接批注'),
      field('核心思路'),
      md('由完全性直接推出规范正交基'),
      field('所需知识'),
      link('D'),
      field('归纳总结'),
      txt('历史归纳备注'),
      field('包含'),
      link('OLD_CHILD_1')
    ], { type: '思想方法', title: '【思想方法：规范正交基】证明完全性' });
    const b = new h.Note('MAIN_PROP', [
      field('证明'),
      txt('已有证明步骤'),
      field('相关思考'),
      field('关键词'),
      field('相关链接'),
      field('应用')
    ], { type: '命题', title: '【命题 >> 规范正交基的判定：充分条件】完全性判据' });
    const result = h.merge(b, a);
    assert.equal(result.success, true, result.error);
    assert.equal(result.requiresUndo, false);
    const proofField = h.Template.findFieldObjectByNormalizedName(b, '证明');
    const thoughtField = h.Template.findFieldObjectByNormalizedName(b, '相关思考');
    const proofTexts = proofField.excludingFieldBlockIndexArr.map(i => b.comments[i].text);
    const thoughtTexts = thoughtField.excludingFieldBlockIndexArr.map(i => b.comments[i].text);
    assert.ok(proofTexts.includes('由完全性直接推出规范正交基'), '核心思路 mapped into 证明');
    assert.ok(proofTexts.includes(url('D')), '所需知识 mapped into 证明');
    assert.ok(thoughtTexts.includes('所属下遗留的非链接批注'), 'Non-link text under 所属 preserved in 相关思考');
    assert.ok(thoughtTexts.includes('历史归纳备注'), '归纳总结 mapped into 相关思考');
    assert.ok(!b.comments.some(cm => cm.text === url('OLD_CLS_PARENT')), 'Structural 所属 link discarded');
    assert.ok(!b.comments.some(cm => cm.text === url('OLD_CHILD_1')), 'Structural 包含 link discarded');
  }
});

test('Mac transport-ship definition card splits definition body and intuition into 相关思考 cleanly', () => {
  // 1. Default merge routes strict definition into top 摘录 and 直觉：... into 相关思考
  {
    const h = harness();
    const ship = new h.Note('DEF_SHIP', [
      md('严格定义：满足递增嵌套与边界命中条件的区域族。'),
      md('直觉：从包住 λ 的小气球慢慢吹大，直到边界撞上 μ 时定格。'),
    ], { type: '定义', title: '【定义 >> 测试】; 专门穷竭' });
    const target = new h.Note('DEF_IPAD', [
      field('相关思考'),
      field('相关链接'),
    ], { type: '定义', title: '【定义 >> 测试】; 专门穷竭' });
    const result = h.merge(target, ship);
    assert.equal(result.success, true, result.error);
    const thoughtField = h.Template.findFieldObjectByNormalizedName(target, '相关思考');
    const linksField = h.Template.findFieldObjectByNormalizedName(target, '相关链接');
    assert.ok(thoughtField.index > 0, 'strict definition placed before 相关思考 header in 摘录');
    assert.equal(target.comments[0].text, '严格定义：满足递增嵌套与边界命中条件的区域族。');
    assert.deepStrictEqual(
      thoughtField.excludingFieldBlockIndexArr.map(i => target.comments[i].text),
      ['直觉：从包住 λ 的小气球慢慢吹大，直到边界撞上 μ 时定格。']
    );
    assert.equal(linksField.excludingFieldBlockIndexArr.length, 0);
  }
  // 2. keepOnlyExcerpt keeps both comments in top 摘录 area
  {
    const h = harness();
    const ship = new h.Note('DEF_SHIP2', [
      md('严格定义正文'),
      md('直觉：补充理解'),
    ], { type: '定义', title: '【定义 >> 测试】; 专门穷竭' });
    const target = new h.Note('DEF_IPAD2', [
      field('相关思考'),
      field('相关链接'),
    ], { type: '定义', title: '【定义 >> 测试】; 专门穷竭' });
    const result = h.merge(target, ship, { keepOnlyExcerpt: true });
    assert.equal(result.success, true, result.error);
    const thoughtField = h.Template.findFieldObjectByNormalizedName(target, '相关思考');
    assert.equal(thoughtField.index, 2, 'both comments kept before 相关思考 when keepOnlyExcerpt=true');
    assert.equal(thoughtField.excludingFieldBlockIndexArr.length, 0);
  }
});

test('deep merge preparation reads each descendant once and still detects changes', () => {
  const h = harness(); const { a, b } = base(h);
  let parent = a;
  for (let i = 0; i < 6500; i++) {
    const child = new h.Note('DEEP-' + i); parent.addChild(child); parent = child;
  }
  const originalRead = h.context.MNUtil.getNoteById; let reads = 0;
  h.context.MNUtil.getNoteById = id => { if (id.startsWith('DEEP-')) reads++; return originalRead(id); };
  const prepared = h.api.prepareBeforeUndoGroup(h.Template, b, a);
  assert.equal(reads, 6500);
  parent.addChild(new h.Note('LAST'));
  assert.throws(() => h.run(b, a, { _preparedMerge: prepared }), /过期/);
  assert.equal(h.calls.merges.length, 0);
});
test('editing after undo is not a redo and receipts resume only in their original library', () => {
  const h = harness(); const { a, b, required } = base(h); const originalB = cp(b.comments);
  const env = h.context.MNUtil; env.dbFolder = '/fixture/one';
  const result = h.merge(b, a);
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseMergeHistory.js', root), 'utf8'), h.context);
  const history = h.context.KnowledgeBaseMergeHistory;
  a.groupNoteId = undefined; required.addChild(a); b.comments = cp(originalB);
  const before = h.calls.indexes.length;
  env.dbFolder = '/fixture/two'; history.reconcile(); assert.equal(h.calls.indexes.length, before, 'another database uses independent undo state');
  env.dbFolder = '/fixture/one'; env.currentNotebookId = 'OTHER'; history.reconcile(); assert.equal(h.calls.indexes.length, before);
  env.currentNotebookId = 'TOPIC'; history.reconcile(); assert.equal(h.pins[0].noteId, 'A');
  a.comments.push(txt('new edit after undo')); const restored = h.calls.indexes.length;
  history.reconcile(); assert.equal(h.pins[0].noteId, 'A'); assert.equal(h.calls.indexes.length, restored);
  a.groupNoteId = 'B'; a.removeFromParent(); history.reconcile(); assert.equal(h.pins[0].noteId, 'B');
  assert.equal(result.success, true);
});
test('a consumed source needs matching target evidence to distinguish redo from manual deletion', () => {
  const h = harness({ nativeRemovesSourceLinks: true }); const { a, b, required } = base(h); const originalB = cp(b.comments);
  const result = h.merge(b, a); assert.equal(result.success, true, result.error);
  const receipt = result._undoReceipt, mergedB = cp(b.comments); assert.equal(receipt.getMergeState(), 'merged');
  h.registry.set('A', a); a.groupNoteId = undefined; required.addChild(a); b.comments = cp(originalB);
  assert.equal(receipt.isSourceActive(), true); h.registry.delete('A');
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseMergeHistory.js', root), 'utf8'), h.context);
  h.registry.set('A', a); h.context.KnowledgeBaseMergeHistory.reconcile(); h.registry.delete('A');
  h.context.KnowledgeBaseMergeHistory.reconcile(); assert.equal(h.pins[0].noteId, 'A');
  b.comments = mergedB; h.context.KnowledgeBaseMergeHistory.reconcile(); assert.equal(h.pins[0].noteId, 'B');
});
test('remerging a restored source replaces its old undo branch', () => {
  const h = harness(); const make = (from, to) => ({ sourceNoteId: from, targetNoteId: to, isSourceActive: () => true,
    pinMigration: Object.fromEntries(['rollback', 'apply', 'verify', 'commit'].map(method => [method, () => ({ success: true })])) });
  const old = make('A', 'B'), replacement = make('A', 'C');
  h.api.registerExternalUndoReceipt(old); h.api.registerExternalUndoReceipt(replacement); h.api.forgetUndoReceipt(old);
  assert.equal(h.api.getUndoReceipts().length, 1); assert.equal(h.api.getUndoReceipts()[0], replacement);
});
test('preparation and delayed retirement verification stay in the original database', () => {
  const h = harness({ deferRetirement: true, retireRemovesParent: true }); const { a, b } = base(h);
  h.context.MNUtil.dbFolder = '/fixture/one'; const prepared = h.api.prepareBeforeUndoGroup(h.Template, b, a);
  h.context.MNUtil.dbFolder = '/fixture/two'; assert.throws(() => h.run(b, a, { _preparedMerge: prepared }), /数据库|学习集/);
  assert.equal(h.calls.merges.length, 0); h.context.MNUtil.dbFolder = '/fixture/one';
  const result = h.withNativeGroup(() => h.run(b, a));
  h.context.MNUtil.dbFolder = '/fixture/two'; h.api.finalizeSourceRemoval(result); assert.equal(result.pendingVerification, true);
  h.context.MNUtil.dbFolder = '/fixture/one'; assert.equal(h.api.finalizeSourceRemoval(result).success, true);
});

console.log(`intermediate knowledge merge regression: ${passed} scenarios passed`);
