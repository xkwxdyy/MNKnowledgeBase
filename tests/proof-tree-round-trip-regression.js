'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { harness, comment, drawing, link } = require('./proof-merge-check-fold-regression');
const core = require('./support/proof-structure-core.js');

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
  clone() {
    const clone = new Note('COPY-' + ++serial, this.comments, {title:this.title});
    clone.note.options = structuredClone(this.note.options);
    return clone;
  },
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
function load(name) {return fs.readFileSync(resolveRuntimePath(`${name}.js`),'utf8')}
for(const file of ['KnowledgeBasePlanCore','KnowledgeBasePlanDigest','KnowledgeBaseProofRestore']) vm.runInContext(load(file),context);
const utils=require('./support/runtime-paths.js').readUtilsSource();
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
assert.equal(root.comments.length,merged.length);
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
assert.deepEqual(Object.keys(root.note.options['addon.marginnote.extension.mnknowledgebase']),[]);
assert.deepEqual(childData(root.childNotes[0]),before);
for (const child of root.descendantNodes.descendant)
  assert.deepEqual(Object.keys(child.note.options?.['addon.marginnote.extension.mnknowledgebase'] || {}),[]);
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
const stored = JSON.parse(JSON.stringify(host.record.records(grand)[0]));
assert.deepEqual(stored.nodes.find(n=>n.sourceNoteId===outer.noteId).retainedChildren || [],[]);
const innerOwner = stored.nodes.find(n=>n.sourceNoteId===inner.noteId);
assert.deepEqual(innerOwner.retainedChildren.map(c=>c.id),[kept.noteId]);
function loadStoredRecord(record) {
  host.record.publish(grand,[record]);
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

// Reconstruct the v1 wire format used by shipped builds, including its
// relative physical marker and SHA-256 checksum.
function convertToLegacy(n) {
  const binding=app.prepareProofStructureWorkbenchData(n,'证明').proofGroups[0];
  const [group]=host.record.records(n);
  const entries=group.entries.map(({delta,...entry},i)=>({...entry,offset:binding.consumeIndices[i]-n.comments.length}));
  const legacy={version:1,key:group.key,nodes:group.nodes,entries};
  const checksum=require('node:crypto').createHash('sha256').update(JSON.stringify(legacy)).digest('hex');
  host.record.publish(n,[]);
  n.appendMarkdownComment('<!--mnkb-proof-tree:'+encodeURIComponent(JSON.stringify({...legacy,checksum})).replace(/-/g,'%2D')+'-->');
}
for (const migrate of [true,false]) {
  const n=new Note('LEGACY-'+migrate,[comment('field-l','证明',{type:'HtmlNote'})]);
  mergeOne(n,n.addChild(new Note('L-'+migrate,[comment('legacy','旧卡正文')],{title:'旧步骤'})));
  convertToLegacy(n);
  const get=()=>app.prepareProofStructureWorkbenchData(n,'证明');
  assert.ok(get().proofGroups[0].markerIndex>=0);
  assert.ok(n.comments.some(c=>host.record.isMarker(c.text)));
  if (migrate) {
    mergeOne(n,n.addChild(new Note('NEW-L',[comment('new-l','新正文')],{title:'新步骤'})));
    assert.equal(host.record.records(n).length,2);
    assert.ok(!n.comments.some(c=>host.record.isMarker(c.text)));
  }
  runtime.apply(n,runtime.prepare(n,get()),get);
  assert.deepEqual(n.comments.map(c=>c.text),['证明']);
  assert.deepEqual(n.childNotes.map(c=>c.comments[0].text),migrate ? ['旧卡正文','新正文'] : ['旧卡正文']);
  assert.deepEqual(Object.keys(n.note.options['addon.marginnote.extension.mnknowledgebase']),[]);
}

// Restore one field and migrate a verified legacy batch retained in another.
const mixed=new Note('MIXED',[comment('fm','证明',{type:'HtmlNote'})]);
const donor=new Note('DONOR',[comment('fd','证明',{type:'HtmlNote'})]);
for (const n of [mixed,donor]) {
  mergeOne(n,n.addChild(new Note(n.noteId+'-STEP',[comment('body-'+n.noteId,n.noteId)],{title:n.noteId+' 方法'})));
  convertToLegacy(n);
}
mixed.comments.push(comment('other','反例',{type:'HtmlNote'}),...donor.comments.slice(1));
template.parseNoteComments=n=>{
  const fields=[];
  n.comments.forEach((c,index)=>{
    if (c.type==='HtmlNote') fields.push({text:c.text,index,excludingFieldBlockIndexArr:[]});
    else fields.at(-1).excludingFieldBlockIndexArr.push(index);
  });
  return {htmlCommentsObjArr:fields};
};
for (const field of ['证明','反例']) {
  const get=()=>app.prepareProofStructureWorkbenchData(mixed,field);
  runtime.apply(mixed,runtime.prepare(mixed,get()),get);
  assert.ok(!mixed.comments.some(c=>host.record.isMarker(c.text)));
  assert.equal(host.record.records(mixed).length,field==='证明' ? 1 : 0);
}
assert.deepEqual(mixed.childNotes.map(n=>n.comments[0].text),['MIXED','DONOR']);

// Run both merges and the field-count check through the production field parser.
{
  const production = vm.runInNewContext(utils + '\nKnowledgeBaseTemplate', {
    MNNote: Note, MNUtil: {typeOf: value => typeof value}, console,
  });
  Object.setPrototypeOf(host.template, production);
  template.parseNoteComments = n => production.parseNoteComments(n);
  template.getSafeComments = (n, wrappers) => production.getSafeComments(n, wrappers);
  let interrupt = true;
  Note.prototype.appendHtmlComment = function(html, text, size, tag) {
    const htmlSize = {'NS.sizeval':'{' + size.width + ', ' + size.height + '}', 'NS.special':2};
    this.comments.push(comment('restored-field', text, {type:'HtmlNote', html, htmlSize, tag}));
    this.revision++;
    if (interrupt) { interrupt = false; throw Error('injected-after-header-append'); }
  };
  const style = {type:'HtmlNote', html:'<b style="color:#036">证明：</b>',
    htmlSize:{'NS.sizeval':'{112.5, 26}', 'NS.special':2}, tag:'proof', collapsed:true};
  const g = new Note('HEADER-G', [comment('g-header','证明',{type:'HtmlNote'})]);
  const a = g.addChild(new Note('HEADER-A', [
    comment('intro','字段前的说明'), comment('a-header','证明：',style), comment('proof','字段内的正文'),
  ], {title:'A'}));
  const b = a.addChild(new Note('HEADER-B', [comment('b-body','子卡正文')], {title:'B'}));
  const fields = n => production.parseNoteComments(n).htmlCommentsObjArr.filter(f=>f.text==='证明');
  const original = a.comments.map(c=>({...c}));
  assert.equal(fields(a).length,1);
  assert.equal(host.api.mergeChildIntoProof(a,b),true);
  assert.equal(host.api.mergeChildIntoProof(g,a),true);
  assert.equal(fields(g).length,1);
  assert.ok(!g.comments.some(c=>c.html===style.html));
  const merged = host.record.records(g)[0];
  assert.deepEqual(structuredClone(merged.nodes.find(n=>n.sourceNoteId===a.noteId).proofHeader.comment),original[1]);
  assert.equal(merged.nodes.find(n=>n.sourceNoteId===b.noteId).proofHeader,undefined);
  const get = () => app.prepareProofStructureWorkbenchData(g,'证明');
  const plan = runtime.prepare(g,get());
  assert.throws(()=>runtime.apply(g,plan,get),/injected-after-header-append/);
  assert.equal(runtime.apply(g,plan,get).createdCount,2);
  const [restoredA] = g.childNotes, [restoredB] = restoredA.childNotes;
  assert.deepEqual(Array.from(fields(restoredA),f=>f.index),[1]);
  assert.deepEqual(restoredA.comments.map(({noteid,...row})=>row),original);
  assert.deepEqual(restoredB.comments.map(c=>c.text),['子卡正文']);
  assert.equal(fields(restoredB).length,0);
  assert.equal(host.api.mergeChildIntoProof(restoredA,restoredB),true);
  assert.equal(fields(restoredA).length,1);
  assert.ok(restoredA.comments.some(c=>c.text==='子卡正文'));

  // An identical surviving template header can be copied natively,
  // preserving opaque RTF and media properties across the round trip.
  const rich = {...style,rtf:'native-rtf',medialst:['native-resource']};
  for (const [sourceFold,targetFold,failReadback] of [[true,true],[false,true],[true,false],[true,false,true]]) {
    const suffix = sourceFold + '-' + targetFold + (failReadback ? '-retry' : '');
    const common = new Note('RICH-G-' + suffix,[comment('gh','证明：',{...rich,collapsed:sourceFold})]);
    const richA = common.addChild(new Note('RICH-A-' + suffix,[
      comment('ah','证明：',{...rich,collapsed:targetFold}),comment('body','正文'),
    ],{title:'A'}));
    const richB = richA.addChild(new Note('RICH-B-' + suffix,[comment('b','子卡正文')],{title:'B'}));
    assert.equal(host.api.mergeChildIntoProof(richA,richB),true);
    assert.equal(host.api.mergeChildIntoProof(common,richA),true);
    const richPayload = () => app.prepareProofStructureWorkbenchData(common,'证明');
    if (failReadback) {
      Note.prototype.nativeFailure = 'readback';
      try {
        assert.throws(()=>runtime.apply(common,runtime.prepare(common,richPayload()),richPayload),/折叠状态未写入/);
        assert.ok(host.record.restoreMarker(common));
      } finally {
        delete Note.prototype.nativeFailure;
      }
    }
    assert.equal(runtime.apply(common,runtime.prepare(common,richPayload()),richPayload).createdCount,2);
    assert.ok(host.record.restoreMarker(common) == null);
    assert.equal(common.comments.length,1);
    assert.equal(common.comments[0].collapsed,sourceFold);
    const [copy] = common.childNotes;
    assert.deepEqual(Array.from(fields(copy),f=>f.index),[0]);
    assert.deepEqual(copy.comments[0],{...common.comments[0],collapsed:targetFold});
    assert.equal(host.api.mergeChildIntoProof(copy,copy.childNotes[0]),true);
    assert.equal(fields(copy).length,1);
    assert.ok(copy.comments.some(c=>c.text==='子卡正文'));
  }
}

// An ordinary proposition with two untitled color-3 leaves, each
// containing a single multi-line Markdown proof and no excerpt or field header.
{
  const root = new Note('PROPOSITION', [
    comment('proof', '证明', { type: 'HtmlNote' }),
    comment('existing-proof', '> **已知** 取值于可逆元群。\n\n母卡已有证明。', { markdown: true }),
    comment('thoughts', '相关思考', { type: 'HtmlNote' }),
    comment('keywords', '关键词', { type: 'HtmlNote' }),
    comment('links', '相关链接', { type: 'HtmlNote' }),
    link('related', 'RELATED'),
    comment('application', '应用', { type: 'HtmlNote' }),
    link('application-link', 'APPLICATION'),
  ], { title: '【命题】取逆映射全纯', knowledge: true });
  root.notebookId = 'DEV';
  const createChildNote = root.createChildNote;
  root.createChildNote = function(config) {
    const child = createChildNote.call(this, config);
    child.notebookId = this.notebookId;
    return child;
  };
  const clone = root.clone;
  root.clone = function() {
    const child = clone.call(this);
    child.notebookId = this.notebookId;
    return child;
  };
  for (let index = 1; index <= 2; index++) {
    const part = root.addChild(new Note('UNTITLED-' + index, [
      comment('derivation-' + index, '> **已知** 复单位代数。\n\n**求证** 取逆映射全纯。\n\n推导 ' + index, { markdown: true }),
    ], { title: '' }));
    part.colorIndex = 3;
  }
  const wrongNamespace = { proofTreeRecord: '{"pending":true}' };
  root.note.options = { 'addon.marginnote.extension.mntoolbar': wrongNamespace };
  let addon = 'mntoolbar';
  const previous = root.note.setAddonValueForKey;
  root.note.setAddonValueForKey = function(value, key) {
    if (addon === 'mnknowledgebase') return previous.call(this, value, key);
    wrongNamespace[key] = value;
    return true;
  };
  const originalTree = root.childNotes.map(childData);
  const originalFields = root.comments.map(c => [c.type, c.text, c.markdown, c.noteid]);
  Object.assign(host.MNUtil, {
    currentNotebookId: 'DEV',
    currentWindow: {},
    dbFolder: '/dev',
    postNotification(name, { message }) {
      assert.equal(name, 'AddonBroadcast');
      assert.equal(message, 'mnknowledgebase?action=runToolbarKnowledgeOperation');
      addon = 'mnknowledgebase';
      try { host.api.runToolbarKnowledgeOperation(this.currentWindow); }
      finally { addon = 'mntoolbar'; }
    },
  });
  const proofPayload = () => app.prepareProofStructureWorkbenchData(root, '证明');
  assert.equal(host.api.requestToolbarKnowledgeOperation('moveProof', {sourceWindow:host.MNUtil.currentWindow, notebookId:'DEV', db:'/dev'}, root), true);
  assert.equal(root.childNotes.length, 0);
  assert.equal(host.record.records(root)[0].nodes.length, 2);
  assert.deepEqual(wrongNamespace, { proofTreeRecord: '{"pending":true}' });
  addon = 'mnknowledgebase';
  const plan = runtime.prepare(root, proofPayload());
  assert.equal(runtime.apply(root, plan, proofPayload).createdCount, 2);
  assert.deepEqual(root.childNotes.map(childData), originalTree);
  assert.deepEqual(root.comments.map(c => [c.type, c.text, c.markdown, c.noteid]), originalFields);
  assert.equal(host.record.records(root).length, 0);
  assert.deepEqual(wrongNamespace, { proofTreeRecord: '{"pending":true}' });
}
