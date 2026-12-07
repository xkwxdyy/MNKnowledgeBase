'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const { KBT: T, FakeNote: Note, addField, linkNative, linkMarkdown, notesById } = require('./definition-related-links-regression');
function category(title) { const n = new Note(title, '归类'); ['所属', '包含', '相关链接'].forEach(f => addField(n, f)); return n; }
function fieldIds(n, f) { return Array.from(T.extractNoteLinkUrlsFromField(n, f), url => T.normalizeNoteIdForCompare(T.extractNoteIdFromLinkUrl(url))); }
function has(n, f, target) { return fieldIds(n, f).includes(target.noteId); }
function text(n, f) { const field = T.findFieldObjectByNormalizedName(n, f); return field.excludingFieldBlockIndexArr.map(i => n.comments[i].text); }
function fixture() { const b=category('B'),c=category('C'),d=category('D'),a=category('A');a.parentNote=b;b.childNotes.push(a);return {a,b,c,d}; }
function move(a, parent) { if(a.parentNote) a.parentNote.childNotes=a.parentNote.childNotes.filter(n=>n!==a);a.parentNote=parent;if(parent)parent.childNotes.push(a); }
function belongs(a, parent, markdown=false) { if(markdown)linkMarkdown(a,parent.noteTitle,parent);else linkNative(a,parent);T.moveCommentsArrToField(a,'Z','所属'); }
function sync(a) { T.linkParentNote(a); T.cleanupMakeCardClassificationLinkFields(a); }
const checks=[];
function check(name,fn) { fn();checks.push(name); }
check('manual native and Markdown belonging survive make; reverse containment is deferred until make',()=>{
 const {a,b,c,d}=fixture();belongs(a,c);belongs(a,d,true);assert.equal(has(c,'包含',a),false);sync(a);
 assert.deepEqual(fieldIds(a,'所属'),[b.noteId,c.noteId,d.noteId]);assert.ok(has(b,'包含',a)&&has(c,'包含',a)&&has(d,'包含',a));
 const before=JSON.stringify([a.comments,b.comments,c.comments,d.comments]);sync(a);assert.equal(JSON.stringify([a.comments,b.comments,c.comments,d.comments]),before);
});
check('moving changes only the managed parent, preserving manually reordered belonging and unrelated old-parent prose',()=>{
 const {a,b,c,d}=fixture();sync(a);belongs(a,d);sync(a);
 const index=T.findFieldObjectByNormalizedName(a,'所属').excludingFieldBlockIndexArr.find(i=>T.getSafeCommentText(a.comments[i]).includes(d.noteId));T.moveCommentsArrToField(a,[index],'所属',false);
 b.appendMarkdownComment(`普通正文 [A](${a.noteURL}) 继续保留`);T.moveCommentsArrToField(b,'Z','相关链接');
 move(a,c);sync(a);assert.deepEqual(new Set(fieldIds(a,'所属')),new Set([c.noteId,d.noteId]));assert.equal(has(b,'包含',a),false);assert.equal(has(c,'包含',a),true);assert.equal(has(d,'包含',a),true);assert.ok(text(b,'相关链接').some(t=>t.includes('普通正文')));
});
check('an explicit belonging that becomes the structural parent stays manual after another move',()=>{
 const {a,b,c,d}=fixture();sync(a);belongs(a,c);sync(a);move(a,c);sync(a);move(a,d);sync(a);
 assert.deepEqual(new Set(fieldIds(a,'所属')),new Set([d.noteId,c.noteId]));assert.equal(has(b,'包含',a),false);assert.equal(has(c,'包含',a),true);
});
check('manual declaration of the current managed parent survives moving',()=>{
 const {a,b,c}=fixture();sync(a);T.markManualClassificationBelonging(a,[b.noteId]);move(a,c);sync(a);assert.equal(has(a,'所属',b),true);assert.equal(has(b,'包含',a),true);
});
check('unmarked historical belonging is preserved instead of guessed as an old parent',()=>{
 const {a,b,c}=fixture();belongs(a,b);linkMarkdown(b,'A',a);T.moveCommentsArrToField(b,'Z','包含');move(a,c);sync(a);assert.ok(has(a,'所属',b)&&has(b,'包含',a));assert.equal(has(a,'所属',c),true);
});
check('unrelated links never become belonging; missing and invalid manual targets are retained',()=>{
 const {a,b,c}=fixture();linkNative(a,c);T.moveCommentsArrToField(a,'Z','相关链接');
 a.appendMarkdownComment('- [离线旧归类](marginnote4app://note/MISSING-PARENT)');T.moveCommentsArrToField(a,'Z','所属');sync(a);
 assert.equal(has(a,'所属',c),false);assert.equal(has(c,'包含',a),false);assert.equal(has(a,'相关链接',c),true);assert.ok(fieldIds(a,'所属').includes('MISSING-PARENT'));
});
check('removing a manual belonging before make clears only its managed reverse entry',()=>{
 const {a,b,c}=fixture();sync(a);belongs(a,c);sync(a);T.removeLinksToNoteInField(a,'所属',c.noteId);sync(a);assert.equal(has(c,'包含',a),false);assert.equal(has(a,'所属',b),true);
});
check('undo restoring comments also restores relation provenance; moving again cleans the correct old parent',()=>{
 const {a,b,c,d}=fixture();sync(a);belongs(a,d);sync(a);const ns=[a,b,c,d],before=ns.map(n=>JSON.parse(JSON.stringify(n.comments)));
 move(a,c);sync(a);ns.forEach((n,i)=>{n.comments=before[i];});move(a,b);sync(a);assert.ok(has(a,'所属',b)&&has(a,'所属',d));move(a,c);sync(a);assert.equal(has(a,'所属',b),false);assert.ok(has(a,'所属',c)&&has(a,'所属',d));
});
check('definition parents use related links and keep manual belonging when the physical parent changes',()=>{
 const {a,b,c}=fixture();const def=new Note('定义父卡','定义');addField(def,'相关链接');move(a,def);sync(a);belongs(a,b);sync(a);move(a,c);sync(a);assert.equal(has(def,'相关链接',a),false);assert.ok(has(b,'包含',a)&&has(c,'包含',a));
});
check('root classifications can sync extra belonging; moving to root removes only the recorded automatic parent',()=>{
 const {a,b,c}=fixture();sync(a);belongs(a,c);sync(a);move(a,null);sync(a);assert.equal(has(a,'所属',b),false);assert.equal(has(b,'包含',a),false);assert.ok(has(a,'所属',c)&&has(c,'包含',a));
});
check('missing target fields abort before deleting an old managed parent',()=>{
 const {a,b}=fixture();sync(a);const invalid=new Note('缺少模板的父卡','归类');move(a,invalid);const before=JSON.stringify([a.comments,b.comments]);assert.throws(()=>sync(a),/包含|字段/);assert.equal(JSON.stringify([a.comments,b.comments]),before);
});
check('classification mode without force also updates the managed parent',()=>{
 const {a,b,c,d}=fixture();T.linkParentNote(a,false);belongs(a,d);T.linkParentNote(a,false);move(a,c);T.linkParentNote(a,false);assert.equal(has(a,'所属',b),false);assert.ok(has(a,'所属',c)&&has(a,'所属',d));
});
check('deleted or corrupt provenance is conservative rather than deleting a manual belonging',()=>{
 const {a,b,c}=fixture();sync(a);b.comments.forEach(comment=>{if(comment.type==='markdownComment')comment.text=T.stripClassificationBelongingMarker(comment.text);});move(a,c);sync(a);assert.equal(has(a,'所属',b),true);
});
check('making a parent classification does not strip child relation provenance',()=>{
 const {a,b,c}=fixture();sync(a);sync(b);assert.equal(T.readClassificationBelongingRecord(b,a).auto,true);move(a,c);sync(a);assert.equal(has(a,'所属',b),false);
});
check('making knowledge owners never reverses their owned classification belonging',()=>{
 for(const type of ['命题','例子','反例','思想方法','定义']) {
  const outer=category('外层归类'),owner=new Note('知识父卡',type),child=category('下属归类');
  addField(owner,'相关链接');move(owner,outer);move(child,owner);
  sync(child);const provenance=T.readClassificationBelongingRecord(owner,child);
  for(let i=0;i<3;i++) {
   sync(owner);
   assert.equal(has(child,'所属',owner),true,`${type}: preserve child-to-owner belonging`);
   assert.equal(has(child,'包含',owner),false,`${type}: never treat the owner as contained by its child`);
   assert.equal(has(owner,'相关链接',child),true);
   assert.equal(T.readClassificationBelongingRecord(owner,child).auto,provenance.auto);
   sync(child);
  }
  const next=category('新的父归类');move(child,next);sync(child);
  assert.equal(has(child,'所属',owner),false);assert.equal(has(owner,'相关链接',child),false);
  assert.equal(has(child,'所属',next),true);
 }
});
check('physical descendants are excluded even before their belonging field has been populated',()=>{
 const outer=category('外层归类'),owner=new Note('命题父卡','命题'),child=category('下属归类');
 addField(owner,'相关链接');move(owner,outer);move(child,owner);
 linkNative(owner,child);T.moveCommentsArrToField(owner,'Z','相关链接');
 linkNative(child,owner);T.moveCommentsArrToField(child,'Z','相关链接');
 sync(owner);
 assert.equal(has(child,'包含',owner),false);assert.equal(has(child,'相关链接',owner),true);
 assert.equal(has(owner,'相关链接',child),true);
});
check('making an owner repairs only standalone inverted contain entries and preserves prose',()=>{
 const outer=category('外层归类'),owner=new Note('命题父卡','命题'),child=category('下属归类');
 addField(owner,'相关链接');move(owner,outer);move(child,owner);sync(child);
 linkMarkdown(child,'命题父卡',owner);T.moveCommentsArrToField(child,'Z','包含');
 const prose=`正文仍可引用 [知识父卡](${owner.noteURL})，不作为归属条目。`;
 child.appendMarkdownComment(prose);T.moveCommentsArrToField(child,'Z','包含');
 sync(owner);
 assert.deepEqual(text(child,'包含'),[prose]);assert.equal(has(child,'所属',owner),true);
 assert.equal(T.readClassificationBelongingRecord(owner,child).auto,true);
});
check('declared ownership also protects a classification outside the physical child tree',()=>{
 const outer=category('外层归类'),owner=new Note('命题父卡','命题'),child=category('独立归类');
 addField(owner,'相关链接');move(owner,outer);belongs(child,owner);sync(child);
 sync(owner);assert.equal(has(child,'所属',owner),true);assert.equal(has(child,'包含',owner),false);
});
check('making the child restores belonging previously misplaced into contain by the old path',()=>{
 const outer=category('外层归类'),owner=new Note('命题父卡','命题'),child=category('下属归类');
 addField(owner,'相关链接');move(owner,outer);move(child,owner);sync(child);
 const field=T.findFieldObjectByNormalizedName(child,'所属');
 T.moveCommentsArrToField(child,field.excludingFieldBlockIndexArr,'包含');
 sync(owner);sync(child);sync(owner);
 assert.equal(has(child,'所属',owner),true);assert.equal(has(child,'包含',owner),false);
 assert.equal(has(owner,'相关链接',child),true);
});
check('foreign relation metadata cannot authorize removal',()=>{
 const {a,b,c}=fixture();belongs(a,b);b.appendMarkdownComment(`- [A](${a.noteURL}) <!--mnkb-belonging:${JSON.stringify({version:1,noteId:'OTHER-NOTE',parentId:b.noteId,auto:true,manual:false,parents:[]})}-->`);T.moveCommentsArrToField(b,'Z','包含');move(a,c);sync(a);assert.equal(has(a,'所属',b),true);
});
check('compound Markdown belonging preserves prose and synchronizes each declared parent',()=>{
 const {a,c,d}=fixture();const body=`同时属于 [C](${c.noteURL}) 与 [D](${d.noteURL})`;a.appendMarkdownComment(body);T.moveCommentsArrToField(a,'Z','所属');sync(a);assert.ok(has(c,'包含',a)&&has(d,'包含',a));assert.ok(text(a,'所属').includes(body));
});
check('comment previews hide provenance while keeping the stored Markdown intact',()=>{
 const fs=require('node:fs'),vm=require('node:vm'),context=vm.createContext({console});
 vm.runInContext(fs.readFileSync(resolveRuntimePath('scripts/comment-manager/bridge-utils.js'),'utf8'),context);
 context.escapeHtml=value=>String(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
 const {a,b}=fixture();sync(a);const raw=text(b,'包含')[0];assert.match(raw,/mnkb-belonging/);
 const rendered=context.renderMarkdownPreview(raw);assert.doesNotMatch(rendered,/mnkb-belonging|parentId/);assert.match(rendered,/A/);assert.equal(text(b,'包含')[0],raw);
});
check('failed provenance writes are reported rather than treated as completed',()=>{
 const {a,b}=fixture();sync(a);const original=b.replaceWithMarkdownComment;b.replaceWithMarkdownComment=()=>{};assert.throws(()=>T.markManualClassificationBelonging(a,[b.noteId]),/保存核验/);b.replaceWithMarkdownComment=original;
});

check('required knowledge groupings use native links through legacy repair and repeated make',()=>{
 for (const title of ['所需知识', '“所需知识”相关命题', '所需命题', '【归类】所需命题']) {
  const owner=new Note('命题父卡','命题'),group=category(title);addField(owner,'相关链接');move(group,owner);
  const provenance={version:1,noteId:group.noteId,parentId:owner.noteId,auto:true,manual:false,parents:[owner.noteId]};
  owner.appendMarkdownComment(`- [旧链接](${group.noteURL}) <!--mnkb-belonging:${JSON.stringify(provenance)}-->`);
  T.moveCommentsArrToField(owner,'Z','相关链接');
  owner.appendMarkdownComment(`证明中的 [引用](${group.noteURL}) 仍需保留`);T.moveCommentsArrToField(owner,'Z','相关链接');
  for(let i=0;i<3;i++) {
   sync(group);sync(owner);
   const field=T.findFieldObjectByNormalizedName(owner,'相关链接');
   const entries=field.excludingFieldBlockIndexArr.map(j=>owner.comments[j]);
   assert.equal(entries.filter(c=>c.type==='linkComment'&&c.text===group.noteURL).length,1);
   assert.equal(entries.filter(c=>c.type==='markdownComment'&&c.text.startsWith('- [')).length,0);
   assert.ok(entries.some(c=>c.text.startsWith('证明中的')),'preserve prose references');
   assert.ok(has(group,'所属',owner));
  }
  // Every inline-maintenance entry must retain the workflow exception.
  T.upsertNoteInlineLinkInField(owner,group,'相关链接');
  assert.equal(T.getNoteIndexInAnotherNote(group,owner)>=0,true);
 }
});

(async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),source=fs.readFileSync(resolveRuntimePath('knowledgebaseWebController.js'),'utf8');
 const start=source.indexOf('knowledgebaseWebController.prototype.moveCommentsToField ='),end=source.indexOf('\n/**',source.indexOf('knowledgebaseWebController.prototype.moveComments =',start));
 let groups=0;const context={knowledgebaseWebController:function(){},MNNote:{new:id=>notesById.get(String(id).toUpperCase())},KnowledgeBaseTemplate:T,KnowledgeBaseCommentMove:require(resolveRuntimePath('KnowledgeBaseCommentMove.js')),MNUtil:{undoGrouping(fn){groups++;fn();}}};
 vm.createContext(context);vm.runInContext(source.slice(start,end),context);
 const controller=new context.knowledgebaseWebController();controller.loadCommentData=async()=>{};controller.getCommentDataRevision=note=>JSON.stringify(note.comments);
 const {a,b,c,d}=fixture();a.refresh=()=>{};sync(a);belongs(a,d);sync(a);
 const field=T.findFieldObjectByNormalizedName(a,'所属');const index=field.excludingFieldBlockIndexArr.find(i=>T.getStandaloneNoteLinkInfoFromComment(a.comments[i]).noteId===b.noteId);
 const beforeReverse=fieldIds(b,'包含');await controller.moveCommentsToField(a.noteId,[index],'所属',true);
 assert.equal(groups,1);assert.equal(T.readClassificationBelongingRecord(b,a).manual,true);assert.deepEqual(fieldIds(b,'包含'),beforeReverse,'manual intent must not add reverse entries before make');
 move(a,c);sync(a);assert.ok(has(a,'所属',b)&&has(a,'所属',c)&&has(a,'所属',d));
 checks.push('real comment-field move records explicit retention in the same undo group; make synchronizes later');
 console.log(`classification multiple belonging: ${checks.length} scenarios passed`);
})().catch(error=>{console.error(error);process.exitCode=1;});
