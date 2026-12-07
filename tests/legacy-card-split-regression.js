'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');
const context = vm.createContext({ KnowledgeBaseConfig: { config: {} }, MNUtil: { currentNotebookId: '', currentNotebook: { notes: [] } },
  HtmlMarkdownUtils: { isHtmlMDComment: () => false } });
vm.runInContext(source.slice(0, source.indexOf('\nclass KnowledgeBaseIndexer')) + '\nthis.T = KnowledgeBaseTemplate;', context);
const T = context.T;
T.toNoExcerptVersion = note => note;
const field = text => ({ type: 'HtmlComment', text });
const text = text => ({ type: 'markdownComment', text });
class Note {
  constructor(comments = []) { this.comments = comments; this.childNotes = []; this.cloneCount = 0; }
  get MNComments() {
    return this.comments.map((comment, index) => ({ ...comment, index, detail: comment }))
      .filter(comment => comment.type !== 'RawOnly');
  }
  clone(withChildren) {
    assert.equal(withChildren, false, 'existing child trees must never be cloned');
    if (++this.cloneCount === this.failClone) throw Error('copy failed');
    const result = new Note(structuredClone(this.comments));
    if (this.corruptClone) result.comments.forEach(comment => { if (comment.paint) comment.paint = 'corrupted'; });
    if (this.reownClone) result.comments.forEach(comment => { if (comment.noteid) comment.noteid = 'clone-owner'; });
    if (this.corruptDrawing) result.comments.forEach(comment => { if (comment.drawing) comment.drawing = 'corrupted drawing'; });
    return result;
  }
  removeCommentsByIndexArr(indices) { [...indices].sort((a, b) => b - a).forEach(index => this.comments.splice(index, 1)); }
  addChild(child) { this.childNotes.push(child); child.parentNote = this; }
  refresh() { throw Error('migration must use the outer native refresh'); }
}
function split(note, options = {}) { return T.processOldTemplateCard(note, { refresh: false, ...options }); }
const excerpt = { type: 'mergedImageComment', text: 'primary excerpt', q_hpic: { paint: 'primary', source: 'document' } };
const drawing = { type: 'drawingComment', paint: 'proof ink', drawing: { format: 'native' } };
const attachedDrawing = { type: 'imageCommentWithDrawing', paint: 'proof image and ink' };
const image = { type: 'imageComment', paint: 'first image' };
const secondImage = { type: 'mergedImageComment', paint: 'second image' };
const link = { type: 'linkComment', text: 'marginnote4app://note/reference' };
const unknownHTML = { type: 'HtmlComment', text: '<span data-custom="body">custom content</span>' };
const audio = { type: 'audioComment', audio: 'native audio' };
const note = new Note([excerpt, field('解释：'), text('explanation'), field('证明：'), drawing,
  field('证明关键点：'), text('\u200b'), field('证明过程相关知识：'), link,
  field('证明体现的思想方法：'), field('应用：'), image, text('application'), field('应用：'), text('application'),
  field('所属：'), text('parent annotation'), field('关键词、标签：'), text('keywords'),
  field('Remark：'), text('\u200b'), field('相关概念：'), field('相关定理性质：'), field('相关反例：'),
  field('归纳总结：'), text('- '), field('证明：'), attachedDrawing, secondImage, unknownHTML, audio]);
const originalChild = new Note([text('original child')]);
note.addChild(originalChild);
assert.equal(split(note), note);
assert.deepEqual(note.comments, [excerpt], 'only the original excerpt remains on the original card');
assert.equal(note.childNotes[0], originalChild);
assert.deepEqual(note.childNotes.slice(1).map(child => child.title),
  ['历史内容：手写', '历史内容：图片', '历史内容：图片', '历史内容：应用', '历史内容：其他内容']);
assert.deepEqual(note.childNotes[1].comments, [drawing, attachedDrawing]);
assert.deepEqual(note.childNotes[2].comments, [image]);
assert.deepEqual(note.childNotes[3].comments, [secondImage]);
assert.deepEqual(note.childNotes[4].comments, [field('应用：'), text('application'), field('应用：'), text('application')]);
const archived = note.childNotes.slice(1).flatMap(child => child.comments);
for (const comment of [drawing, attachedDrawing, image, secondImage, link, unknownHTML, audio]) {
  assert.equal(archived.filter(value => JSON.stringify(value) === JSON.stringify(comment)).length, 1, 'native content survives exactly once');
}
for (const label of ['解释：', '证明过程相关知识：', '所属：', '关键词、标签：']) assert(archived.some(comment => comment.text === label));
for (const label of ['Remark：', '相关概念：', '相关定理性质：', '相关反例：', '归纳总结：', '证明关键点：', '证明体现的思想方法：']) {
  assert(!archived.some(comment => comment.text === label), 'empty sections do not become empty archive cards');
}
const count = note.childNotes.length;
split(note);
assert.equal(note.childNotes.length, count, 'repeating the split never duplicates archives');

const empty = new Note([field('Remark：'), text('\ufeff'), field('归纳总结：'), text('- '), field('相关概念：')]);
split(empty);
assert.equal(empty.comments.length, 0);
assert.equal(empty.childNotes.length, 0);
const textExcerpt = { type: 'mergedTextComment', text: 'text excerpt', q_htext: 'native source text' };
const markdownExcerpt = { type: 'mergedMarkdownComment', text: 'markdown excerpt', q_htext: 'native markdown source' };
const markdownPrimary = new Note([markdownExcerpt, field('证明：'), text('proof body')]);
split(markdownPrimary);
assert.deepEqual(markdownPrimary.comments, [markdownExcerpt], 'native Markdown primary excerpts stay on the original card');
const offset = new Note([{ type: 'RawOnly', text: 'unmanaged comment' }, textExcerpt, field('解释：'), text('body')]);
split(offset);
assert.deepEqual(offset.comments.map(comment => comment.text), ['unmanaged comment', 'text excerpt']);
assert.deepEqual(offset.childNotes[0].comments, [field('解释：'), text('body')]);

for (const mode of ['failClone', 'corruptClone']) {
  const failing = new Note([excerpt, field('证明：'), drawing, field('应用：'), text('application')]);
  failing[mode] = mode === 'failClone' ? 2 : true;
  const before = structuredClone(failing.comments);
  assert.throws(() => split(failing), /copy failed|转存不一致/);
  assert.deepEqual(failing.comments, before, 'all original comments survive a partial or corrupted copy');
}
const meaningfulBlank = new Note([field('Remark：'), { type: 'markdownComment', text: '', paint: 'attached-media' }]);
split(meaningfulBlank);
assert.equal(meaningfulBlank.childNotes[0].comments[1].paint, 'attached-media', 'empty text never discards attached content');
const rebound = new Note([excerpt, field('证明：'), { type: 'drawingComment', drawing: 'native drawing bytes', noteid: 'source-owner' }]);
rebound.reownClone = true;
split(rebound);
assert.equal(rebound.childNotes[0].comments[0].drawing, 'native drawing bytes', 'native owner rebinding is not a content change');
const changedDrawing = new Note([excerpt, field('证明：'), drawing]);
changedDrawing.corruptDrawing = true;
assert.throws(() => split(changedDrawing), /转存不一致/, 'complete native drawing data must be compared');
assert(changedDrawing.comments.includes(drawing));
assert.notEqual(T.getLegacyCommentContentSignature({ type: 'LinkNote', noteid: 'source-target' }),
  T.getLegacyCommentContentSignature({ type: 'LinkNote', noteid: 'other-target' }), 'actual linked note IDs remain protected');
const missingChild = new Note([field('证明：'), drawing]);
missingChild.addChild = () => {};
assert.throws(() => split(missingChild), /归属校验失败/);
assert.deepEqual(missingChild.comments, [field('证明：'), drawing]);
const staleSource = new Note([excerpt, field('证明：'), drawing]);
staleSource.removeCommentsByIndexArr = () => {};
assert.throws(() => split(staleSource), /原评论清理校验失败/);
assert(staleSource.comments.includes(drawing), 'a silent native cleanup failure cannot be reported as success');
console.log('legacy card split: real old layout, native media, per-image cards, empty fields, raw offsets, duplicates, replay and copy failure passed');
