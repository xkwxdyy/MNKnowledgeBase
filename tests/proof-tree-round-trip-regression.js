'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { harness, comment, drawing, link } = require('./proof-merge-check-fold-regression');
const core = require('../scripts/proof-structure-workbench/core');

const host = harness({ proofRecord: true, nativeProvenance: true });
const Note = host.Note;
let serial = 0;
const root = new Note('ROOT', [
  comment('field', '证明', { type: 'HtmlNote' }),
  comment('root-step', '<span id="step">根卡原有步骤</span>', { markdown: true }),
]);
const branch = root.addChild(new Note('METHOD', [], { title: '取逆法' }));
branch.addChild(new Note('LEAF-1', [comment('one', ' 第一句 ')], { title: '' }));
branch.addChild(new Note('LEAF-2', [comment('two', '第二句', { markdown: true })], { title: '' }));
branch.addChild(new Note('CHECK', [
  drawing('ink'), link('ref', 'REF'),
  {type:'LinkNote',noteid:'USER-LINK',markdown:false,textFirst:false},
], { title: '验算' }));

Object.assign(Note.prototype, {
  createChildNote(config) {
    const child = new Note('NEW-' + ++serial, [], config);
    child.documentContainer = true;
    return this.addChild(child);
  },
  clone() { return new Note('COPY-' + ++serial, this.comments, { title:this.title }); },
  removeCommentsByIndexArr(indices) { for (const i of [...indices].sort((a,b)=>b-a)) this.removeCommentByIndex(i); },
  insertChildBefore(child, anchor) {
    this.addChild(child);
    this.childNotes.pop();
    this.childNotes.splice(this.childNotes.indexOf(anchor), 0, child);
  },
  appendTextComment(text, index = this.comments.length) {
    this.comments.splice(index, 0, comment('plain', text));
    this.revision++;
  },
});
const receipts = new Map();
const template = {
  normalizeFieldName: x => x,
  fieldAliasMapping: {},
  resolveFieldName: () => '证明',
  getNoteType: () => '命题',
  parseNoteComments: n => ({htmlCommentsObjArr:[{text:'证明',index:0,
    excludingFieldBlockIndexArr:n.comments.map((_,i)=>i).slice(1)}]}),
  getSafeComments: n => n.comments, getSafeCommentText: c => c.text,
  getSafeCommentType: c => c.type,
  getRawCommentIndexForManagerIndex: (_,i) => i,
  noteHasExtractableExcerpt: () => false,
  toNoExcerptVersion: n => n, removeConvertedSourceExcerptComment() {},
};
const context = vm.createContext({
  ProofStructureCore:core, KnowledgeBaseProofMergeRecord:host.record, KnowledgeBaseTemplate:template,
  MNKnowledgeBaseClass:function(){}, MNNote:Note,
  MNUtil:{undoGrouping:fn=>fn(),dbFolder:'/synthetic'},
  KnowledgeBasePlanRuntime:{paths:()=>({directory:'/synthetic'}),readJSON:p=>receipts.get(p)||null,
    writeJSON:(p,r)=>receipts.set(p,structuredClone(r))},
  KnowledgeBaseUtils:{log(){},addErrorLog(err){throw err}},
});
function load(name) {return fs.readFileSync(require.resolve('../'+name),'utf8')}
for(const file of ['KnowledgeBasePlanCore','KnowledgeBasePlanDigest','KnowledgeBaseProofRestore']) vm.runInContext(load(file),context);
const utils=load('utils');
const copyMethods=['extractComments','clearTitleForCommentExtraction','getRawCommentIndicesForManagerIndices',
  'resolveClonedCommentIndicesBySourceIndices','getCommentExtractionSignature','getLegacyCommentContentSignature','getCommentExtractionType'];
const methods=copyMethods.map(name=>{
  const start=utils.indexOf('  static '+name+'(');assert.notEqual(start,-1);
  return utils.slice(start,utils.indexOf('\n  }',start)+4);
});
const NativeCopy=vm.runInContext('(class {'+methods.join('\n')+'})',context);
for(const name of copyMethods)template[name]=NativeCopy[name];
const main=load('main');
const start=main.indexOf('  MNKnowledgeBaseClass.prototype.prepareProofStructureWorkbenchData =');
const end=main.indexOf('  MNKnowledgeBaseClass.prototype.openProofRestoreQueue =',start);
vm.runInContext(main.slice(start,end),context);
const app=new context.MNKnowledgeBaseClass();
app.prepareCommentDataForManager=n=>({revision:n.revisionToken(), comments:n.MNComments.map((c,index)=>({
  index,text:c.text, detailedType:c.type, markdown:c.markdown,
}))});
const payload=()=>app.prepareProofStructureWorkbenchData(root,'证明');
const merge=()=>host.api.runProofMergeWithCheckFolding(root,null,()=>host.api.upwardMergeWithStyledComments(root,'method'));
const fields=()=>root.comments.filter(c=>!host.record.isMarker(c.text)).map(c=>[c.type,c.text,c.drawing,c.type==='LinkNote'?c.noteid:'']);
const childData=n=>[n.title,n.colorIndex,n.comments.map(c=>[c.type,c.text,c.markdown,c.drawing,c.type==='LinkNote'?c.noteid:'']),n.childNotes.map(childData)];
root.colorIndex=10;
branch.colorIndex=3;
branch.childNotes.forEach((n,i)=>{n.colorIndex=[3,0,3][i];});
const before=childData(branch);
merge();
const merged=fields();
const data=payload();
const map=core.parsePayload(data).tree.children.find(n=>n.title==='取逆法');
assert.ok(map);
assert.deepEqual(map.children.map(n=>n.evidence.map(c=>c.sourceIndex)),[
  [data.proofGroups[0].nodes[1].contents[0].index],[data.proofGroups[0].nodes[2].contents[0].index],
  Array.from(data.proofGroups[0].nodes[3].contents,c=>c.index),
]);
const runtime=context.KnowledgeBaseProofRestore;
const plan=runtime.prepare(root,data);
assert.equal(plan.nodes.length,4);
assert.equal(runtime.apply(root,plan,payload).createdCount,4);
assert.equal(root.childNotes.length,1);
assert.deepEqual(childData(root.childNotes[0]),before);
assert.ok(root.childNotes[0].noteId!=='METHOD');
assert.equal(root.childNotes[0].colorIndex,3);
assert.equal(root.colorIndex,10);
assert.deepEqual(root.comments.map(c=>c.testTag),['field','root-step']);
assert.equal(runtime.prepare(root,payload()).nodes.length,0,'重新打开不会拆走根卡原有步骤');
{
  const restored=root.childNotes[0], [first,second,third]=restored.childNotes;
  const elsewhere=new Note('ELSEWHERE',[]);
  const reopen=()=>runtime.prepare(root,payload());
  const replay=()=>runtime.apply(root,plan,payload);
  function rejectBoth(reason) {
    assert.throws(reopen,reason);
    assert.throws(replay,reason);
  }
  elsewhere.addChild(second);
  rejectBoth(/父子关系或顺序/);
  assert.equal(second.parentNote,elsewhere);
  restored.insertChildBefore(second,third);
  restored.insertChildBefore(second,first);
  rejectBoth(/父子关系或顺序/);
  restored.insertChildBefore(first,second);
  const oldText=second.comments[0].text;
  second.comments[0].text='人工修订';
  rejectBoth(/标题或内容/);
  assert.equal(second.comments[0].text,'人工修订');
  second.comments[0].text=oldText;

  // New siblings may be inserted between recorded outputs at either depth.
  const outer=new Note('EXTRA-OUTER',[]), inner=new Note('EXTRA-INNER',[]);
  root.insertChildBefore(outer,restored);
  restored.insertChildBefore(inner,second);
  assert.equal(reopen().nodes.length,0);
  assert.equal(replay().alreadyApplied,true);
  assert.deepEqual(root.childNotes.map(n=>n.noteId),[outer.noteId,restored.noteId]);
  assert.deepEqual(restored.childNotes.map(n=>n.noteId),[first.noteId,inner.noteId,second.noteId,third.noteId]);
  elsewhere.addChild(outer); elsewhere.addChild(inner);
}

merge();
assert.deepEqual(fields(),merged,'重新合并后的可见字段与顺序一致');
console.log('real merge → field payload → shared map → native restore → merge passed');

function restoreAcrossBatches(parent,expectedTree,expectedNative=expectedTree) {
  const read = () => app.prepareProofStructureWorkbenchData(parent,'证明');
  const snapshot = read();
  const map = core.parsePayload(snapshot).tree;
  function mapTitles(n) { return [n.title,n.children.map(mapTitles)]; }
  assert.deepEqual(map.children.map(mapTitles),expectedTree);
  const plan = runtime.prepare(parent,snapshot);
  runtime.apply(parent,plan,read);
  function physicalTitles(n) { return [n.title,n.childNotes.map(physicalTitles)]; }
  assert.deepEqual(parent.childNotes.map(physicalTitles),expectedNative);
}
const mergeOne=(parent,child)=>host.api.runProofMergeWithCheckFolding(parent,[child],()=>child.mergeInto(parent));
const layered=new Note('R-ABC',[comment('field-abc','证明',{type:'HtmlNote'})]);
for (const title of ['A','B','C']) layered.addChild(new Note('R-'+title,[comment('text-'+title,title+'正文')],{title}));
mergeOne(layered,layered.childNotes[1]);
host.api.runProofMergeWithCheckFolding(layered,null,()=>host.api.upwardMergeWithStyledComments(layered,'level1'));
restoreAcrossBatches(layered,[['A',[]],['B',[]],['C',[]]]);

const promotedParent=new Note('R-PROM',[comment('field-prom','证明',{type:'HtmlNote'})]);
const promotedSource=promotedParent.addChild(new Note('R-P',[comment('p','父方法')],{title:'P'}));
const leaves=['L','R'].map(title=>promotedSource.addChild(new Note('R-P-'+title,[comment('child-'+title,'叶子'+title)],{title})));
mergeOne(promotedParent,promotedSource);
mergeOne(promotedParent,leaves[1]);
mergeOne(promotedParent,leaves[0]);
restoreAcrossBatches(promotedParent,[['P',[['L',[]],['R',[]]]]]);
console.log('successive native merges preserve sibling anchors and promoted children');

const withProtected=new Note('R-PROTECTED',[comment('field-protected','证明',{type:'HtmlNote'})]);
const fixedRows=['A','保留的归类','C'].map(title=>withProtected.addChild(new Note('R-FIXED-'+title,[comment('p-'+title,title)],{title})));
mergeOne(withProtected,fixedRows[2]);
mergeOne(withProtected,fixedRows[0]);
restoreAcrossBatches(withProtected,[['A',[]],['C',[]]],[['A',[]],['保留的归类',[]],['C',[]]]);
assert.equal(withProtected.childNotes[1].noteId,fixedRows[1].noteId);

const grand = new Note('GRAND',[comment('grand-field','证明',{type:'HtmlNote'})]);
const outer = grand.addChild(new Note('OUTER',[comment('outer-field','证明',{type:'HtmlNote'})],{title:'A'}));
const inner = outer.addChild(new Note('INNER',[comment('inner','正文')],{title:'P'}));
const kept = inner.addChild(new Note('KEPT',[comment('keep','保留')],{title:'K'}));
mergeOne(outer,inner);
mergeOne(grand,outer);
assert.deepEqual(grand.childNotes.map(n=>n.noteId),[kept.noteId]);
const marker = grand.comments.find(row=>host.record.isMarker(row.text));
const prefix = '<!--mnkb-proof-tree:';
const stored = JSON.parse(decodeURIComponent(marker.text.slice(prefix.length,-3)));
delete stored.checksum;
assert.deepEqual(stored.nodes.find(n=>n.sourceNoteId===outer.noteId).retainedChildren || [],[]);
const innerOwner = stored.nodes.find(n=>n.sourceNoteId===inner.noteId);
assert.deepEqual(innerOwner.retainedChildren.map(c=>c.id),[kept.noteId]);
function loadStoredRecord(record) {
  const checksum = require('node:crypto').createHash('sha256').update(JSON.stringify(record)).digest('hex');
  marker.text = prefix + encodeURIComponent(JSON.stringify({...record,checksum})).replace(/-/g,'%2D') + '-->';
}
const oldRecord = structuredClone(stored);
oldRecord.nodes.find(n=>n.sourceNoteId===outer.noteId).retainedChildren = [{id:kept.noteId,order:0}];
const ambiguous = structuredClone(oldRecord);
ambiguous.nodes.push({id:'other',parentId:null,order:1,sourceNoteId:'ANOTHER-ROOT',title:'其他',
  retainedChildren:[{id:kept.noteId,order:0}]});
loadStoredRecord(ambiguous);
const conflict = core.restorePlan(app.prepareProofStructureWorkbenchData(grand,'证明'));
assert.equal(conflict.nodes.length,0);
assert.ok(conflict.warnings.some(w=>w.includes('多个上级')));
loadStoredRecord(oldRecord);
restoreAcrossBatches(grand,[['A',[['P',[]]]]],[['A',[['P',[['K',[]]]]]]]);
assert.equal(grand.childNotes[0].childNotes[0].childNotes[0].noteId,kept.noteId);
