'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const Move = require(resolveRuntimePath('KnowledgeBaseCommentMove.js'));
const source = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));
function runtime(fault = {}) {
  let groups = 0, merges = 0, removals = 0;
  const templates = new Map();
  const c = vm.createContext({ console, Map, Set, KnowledgeBaseCommentMove: Move,
    KnowledgeBaseConfig: { config: {} }, KnowledgeBaseUtils: { addErrorLog(error) { throw error; } },
    HtmlMarkdownUtils: { isHtmlMDComment: () => false },
    MNUtil: { getNoteById: id => templates.get(id), _undoGroupingDepth: 0,
      undoGrouping(fn) { groups++; if (fault.skipUndo) return; this._undoGroupingDepth++; try { return fn(); } catch (error) { if (!fault.swallowUndo) throw error; } finally { this._undoGroupingDepth--; } }, showHUD(message) { throw Error(message); } },
    MNNote: { new: raw => raw }
  });
  vm.runInContext(source.slice(0, source.indexOf('\nclass KnowledgeBaseIndexer')) + '\nthis.T = KnowledgeBaseTemplate;', c);
  const T = c.T;
  class Note {
    constructor(comments, id = 'CARD') { this.noteId = id; this.noteTitle = '【命题 >> A】'; this.notebookId = 'STUDY'; this.comments = clone(comments); this.note = this; this.colorIndex = 10; this.childNotes = []; }
    get MNComments() { return this.comments.map((item, index) => ({ ...item, index, type: item.type === 'HtmlNote' ? 'HtmlComment' : item.type, comment: item })); }
    get title() { return this.noteTitle; } set title(value) { this.noteTitle = value; }
    clone() { const copy = new Note(this.comments, 'COPY'); if (fault.badCopy) copy.comments[0].html += 'corrupt'; return copy; }
    removeCommentsByIndexArr(indices) { if (this.noteId === 'CARD') removals++; for (const i of [...indices].sort((a,b) => b-a)) this.comments.splice(i,1); }
    merge(raw) { raw.mergeInto(this); }
    mergeInto(target) { merges++; if (!fault.dropMerge) target.comments.push(...clone(this.comments)); }
    moveCommentsByIndexArr(indices, target) { if (!fault.dropMove) this.comments = Move.plan(this.comments.length, indices, target).order.map(i => this.comments[i]); }
  }
  const fields = ['证明', '相关思考', '关键词', '相关链接', '应用'];
  const realHeader = label => ({ type: 'HtmlNote', text: label + '：', html: '<div class="configured-field" style="font-size:32px;color:blue">' + label + '：</div>', size: { width: 800, height: 80 } });
  const badHeader = label => ({ type: 'HtmlNote', text: label, html: '<span style="font-weight:bold">' + label + '</span>', size: { width: 1000, height: 40 } });
  const template = new Note(fields.map(realHeader), 'TEMPLATE'); templates.set('TEMPLATE',template);
  // Keep production parser, raw-index mapping, clone mapping, signatures and repair.
  T.types = { 命题: { colorIndex: 10, templateNoteId: 'TEMPLATE', fields }, 归类: { colorIndex: 0, templateNoteId: 'CLASS', fields: ['所属','相关思考','包含'] } };
  templates.set('CLASS',new Note(T.types.归类.fields.map(realHeader),'CLASS'));
  return { T, c, Note, fields, template, templates, realHeader, badHeader, stats: () => ({ groups, merges, removals }) };
}
let count = 0;
for (const role of ['命题','归类']) {
  const r = runtime(), fields = r.T.types[role].fields;
  const body = [{ type: 'TextNote', text: '保留正文' }, { type: 'LinkNote', noteid: 'TARGET' }, { type: 'PaintNote', paint: 'HASH', drawing: 'DRAW' }, { type: 'TextNote', text: '重复' }, { type: 'TextNote', text: '重复' }];
  const raw = [{ type: 'TextNote', text: '字段前摘录' }]; for (const field of fields) raw.push(r.badHeader(field),...clone(body));
  // Unknown HTML body is not a placeholder field and stays intact.
  raw.push({ type: 'HtmlNote', text: '正文公式', html: '<p>x² + y²</p>' });
  const note = new r.Note(raw); let finalized = 0;
  const result = r.T.withImportedTemplateRepair(note, () => { finalized++; return note; }, { noteType: role });
  assert.equal(result.result,note);assert.equal(finalized,1);assert.equal(r.stats().groups,1);
  const expected = raw.map(c => r.T.isImportedPlaceholderHeader(c) ? r.realHeader(c.text) : c);
  assert.deepEqual(note.comments,expected);assert.equal(note.noteId,'CARD');assert.equal(note.childNotes.length,0);
  assert.equal(r.T.withImportedTemplateRepair(note, () => { throw Error('must not repeat'); }, { noteType:role }).handled,false);
  assert.equal(r.stats().merges,1);count++;
}
for (const kind of ['missing','duplicate','unknown','badTemplate']) {
  const r = runtime(), note = new r.Note([r.badHeader(kind==='unknown'?'未知字段':'证明'),{type:'TextNote',text:'KEEP'}]);
  if (kind==='missing') r.templates.clear();
  if (kind==='duplicate') r.template.comments.push(r.realHeader('证明'));
  if (kind==='badTemplate') r.template.comments[0]=r.badHeader('证明');
  const before=clone(note.comments); assert.throws(()=>r.T.withImportedTemplateRepair(note,()=>{}, {noteType:'命题'}));
  assert.deepEqual(note.comments,before);assert.equal(r.stats().merges,0);assert.equal(r.stats().removals,0);count++;
}
for (const fault of ['badCopy','dropMerge','dropMove','swallowUndo']) {
  const r=runtime({[fault]:true,...(fault==='swallowUndo'?{dropMerge:true}:{})}),note=new r.Note([r.badHeader('证明'),{type:'TextNote',text:'KEEP'}]);
  assert.throws(()=>r.T.withImportedTemplateRepair(note,()=>{}, {noteType:'命题'}), error=>error.requiresUndo===true);
  assert(note.comments.some(c=>c.text==='KEEP'));assert(note.comments.some(c=>r.T.isImportedPlaceholderHeader(c)));
  assert.equal(r.stats().removals,0,'Never remove old headers after unverified copy/merge/move');count++;
}
{
  const r=runtime(), note=new r.Note([r.realHeader('证明'),{type:'HtmlNote',text:'证明',html:'<p>普通HTML正文</p>'}]);
  assert.equal(r.T.withImportedTemplateRepair(note,()=>{}, {noteType:'命题'}).handled,false);assert.equal(r.stats().groups,0);
  const spec=r.T.getEmptyCardTemplateSpec('命题');assert.equal(spec.fields.length,r.fields.length);
  assert.equal(spec.fields[0].signature,r.T.getLegacyCommentContentSignature(r.template.comments[0]));count++;
}
// Actual makeNote/makeCard entry must route repair into the same undo group,
// before the ordinary already-templated branch. Replace only final execution.
for (const entry of ['makeNote','makeCard']) {
  const r=runtime(),note=new r.Note([r.badHeader('证明'),{type:'TextNote',text:'KEEP'}]),real=r.T[entry];let calls=0;
  r.T[entry]=function(n,...args){calls++;assert.equal(r.c.MNUtil._undoGroupingDepth,1);assert(!n.comments.some(c=>r.T.isImportedPlaceholderHeader(c)));assert.equal(args[args.length-1].undoGrouping,false);return n;};
  const result=entry==='makeNote'?real.call(r.T,note,false,false,false,{noteType:'命题'}):real.call(r.T,note,false,false,{noteType:'命题'});
  assert.equal(result,note);assert.equal(calls,1);assert.equal(r.stats().groups,1);count++;
}
{
  const r=runtime({skipUndo:true}), note=new r.Note([r.badHeader('证明')]);
  assert.throws(()=>r.T.withImportedTemplateRepair(note,()=>note,{noteType:'命题'}),/未执行完成/);
  assert.equal(r.stats().merges,0);assert.equal(r.stats().removals,0);count++;
}
// Run actual makeCard -> mergeTemplate -> cloneAndMergeById and the actual
// templateMergedCardMake dispatcher. Only unrelated title/link/index services
// and the native clone/merge boundary are substituted.
for (const damaged of [false,true]) {
  const r=runtime(), T=r.T, note=new r.Note(damaged ? r.fields.flatMap(field => [r.badHeader(field),{type:'TextNote',text:field+'原正文'}]) : []);
  const expected=damaged ? note.comments.map(c=>T.isImportedPlaceholderHeader(c)?r.realHeader(c.text):c) : r.template.comments;
  r.c.MNNote.clone=id=>r.templates.get(id).clone();
  note.merge=raw=>raw.mergeInto(note);
  for (const method of ['sanitizeNoteCommentsForMake','checkExcerptShellLocation','_recordMakeCardPerf','_finishMakeCardPerf','queueIntermediateKnowledgeCompletion','changeTitle','changeNoteColor','moveClassificationLinksFromApplicationToRelatedField','linkParentNote','moveTaskCardLinksToRelatedField','moveSummaryLinksToTop','handleDefinitionPropositionLinks','ensureProofLinkedNotesApplicationLinks','cleanupMakeCardClassificationLinkFields','refreshNotes']) T[method]=()=>{};
  T.getQuickReadingMakeCardPolicy=()=>({mode:'full',noteType:'命题'});
  T._beginMakeCardPerf=()=>null;T._makeCardPerfNow=()=>0;
  T.isOldTemplateCard=()=>false;T.isIntermediateKnowledge=()=>false;T.renewNote=n=>n;
  T.autoGetNewContentToMoveIndexArr=()=>[];
  T.autoMoveNewContent=()=>{if(damaged)throw Error('Repair must retain application body in its assigned field');};
  assert.equal(T.makeCard(note,false,false,{noteType:'命题',requireSynchronous:true,deferFinalIndexSync:true,silent:true}),note);
  assert.deepEqual(note.comments,expected);
  T.autoMoveNewContent=()=>{throw Error('Repeated make must retain existing field bodies');};
  T.makeCard(note,false,false,{noteType:'命题',requireSynchronous:true,deferFinalIndexSync:true,silent:true});
  T.processNote(note,'命题',{syncIndex:false});
  assert.deepEqual(note.comments,expected);count++;
}
// Exercise the chapter parent's in-place path with the production field parser,
// template clone/merge and content movement (only native Note APIs are fake).
for (const body of [
  [{ type: 'TextNote', text: '原定义正文' }, { type: 'LinkNote', noteid: 'EXISTING' }, { type: 'PaintNote', paint: 'HASH', drawing: 'DRAW' }],
  [{ type: 'PaintNote', paint: 'HASH', drawing: 'DRAW' }],
  [{ type: 'HtmlNote', text: '应用：', html: '<div class="configured-field" style="font-size:32px;color:blue">应用：</div>' }, { type: 'TextNote', text: '已有应用内容' }, { type: 'LinkNote', noteid: 'EXISTING' }]
]) {
  const r = runtime(), T = r.T;
  const fields = ['相关链接', '概念背景', '相关思考', '应用'];
  T.types['定义'] = { prefixName: '定义', colorIndex: 2, templateNoteId: 'DEF_TEMPLATE', fields };
  T.types['命题'].prefixName = '命题';
  r.templates.set('DEF_TEMPLATE', new r.Note(fields.map(r.realHeader), 'DEF_TEMPLATE'));
  r.c.KnowledgeBasePlanCore = { same: (a,b) => JSON.stringify(a) === JSON.stringify(b) };
  r.c.KnowledgeBasePlanRuntime = {};
  r.c.KnowledgeBaseIndexer = { cleanHighlightMarkers: title => title };
  r.c.MNNote.clone = id => r.templates.get(id).clone();
  const chapter = fs.readFileSync(resolveRuntimePath('KnowledgeBaseChapterPrep.js'), 'utf8');
  vm.runInContext(chapter.replace('return { validate, preview, describe, apply,', 'return { prepareShellParent, validate, preview, describe, apply,') + '\nthis.parentPrep = KnowledgeBaseChapterPrep;', r.c);
  const outer = new r.Note([], 'OUTER'); outer.noteTitle = '【命题 >> 上级命题】保留原命题';
  const note = new r.Note(body); note.noteTitle = '【定义 >> 原有上下文】; 原定义'; note.colorIndex = 2; note.parentNote = outer;
  note.inReview = true; outer.childNotes.push(note);
  const title = note.title, parentComments = clone(outer.comments);
  for (const forbidden of ['makeCard', 'renewNote', 'toNoExcerptVersion', 'linkParentNote', 'addToReview', 'syncFinalMakeCardIndex']) {
    T[forbidden] = () => { throw Error('In-place parent repair must not call ' + forbidden); };
  }
  assert.equal(r.c.parentPrep.prepareShellParent(note, '归类'), true);
  assert(T.findFieldObjectByNormalizedName(note, '相关链接'));
  assert.equal(T.hasCompleteMakeCardFields(note, '定义'), true);
  assert.equal(note.noteId, 'CARD'); assert.equal(note.title, title); assert.equal(note.parentNote, outer);
  assert.equal(note.inReview, true); assert.deepEqual(outer.comments, parentComments);
  for (const comment of body) assert.equal(note.comments.filter(c => JSON.stringify(c) === JSON.stringify(comment)).length, 1, 'Keep every original body/link/media occurrence');
  assert.equal(r.stats().merges, 1);
  const complete = clone(note.comments);
  assert.equal(r.c.parentPrep.prepareShellParent(note, '归类'), false);
  assert.deepEqual(note.comments, complete); assert.equal(r.stats().merges, 1);
  count++;
}
console.log(`Import template repair: ${count} scenarios passed with production parser, occurrence mapping, merge verification, original body/media preservation, idempotence and make entry routing`);
