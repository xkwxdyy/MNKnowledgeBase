'use strict';

const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const { harness, comment: c } = require('./proof-merge-check-fold-regression');
const h = harness({ proofRecord: true, nativeProvenance: true });
const record = h.record;
const note = (id, title, contents = []) => new h.Note(id, contents, { title });
const root = note('ROOT', '命题', [c('existing','根卡已有的内容')]);
const a = root.addChild(note('A','取逆法'));
a.addChild(note('S1','',[c('s1',' 第一项 ')]));
a.addChild(note('S2','',[c('s2','第二项',{markdown:true})]));
a.addChild(note('S3','验算',[c('s3','',{type:'PaintNote',drawing:'ink-1'})]));
const merge = (n, first) => h.api.runProofMergeWithCheckFolding(n,null,()=>h.api.upwardMergeWithStyledComments(n,first));
const read = n => {
  const cs=n.comments.map((r,i)=>({index:i,text:r.text}));
  return record.resolve(n,cs,cs.map(x=>x.index),{getRawCommentIndexForManagerIndex:(_,i)=>i});
};
merge(root,'method');
let result = read(root);
assert.equal(result.warnings.length,0);
assert.equal(result.groups.length,1);
const g=result.groups[0];
const title = g.nodes.find(n=>n.title==='取逆法');
assert.equal(title.parentId,null);
const children = g.nodes.filter(n=>n.parentId===title.id).sort((a,b)=>a.order-b.order);
assert.deepEqual(Array.from(children,n=>n.title),['','','验算']);
assert.equal(children[0].contents[0].index,children[1].contents[0].index);
assert.equal(children[0].contents[0].text,' 第一项 ');
assert.equal(children[1].contents[0].markdown,true);
assert.equal(root.comments[children[2].contents[0].index].drawing,'ink-1');
assert.ok(!g.consumeIndices.includes(0));
const b = root.addChild(note('B','另一步',[c('b','B 的正文')]));
merge(root,'method');
result=read(root);assert.equal(result.groups.length,2);assert.equal(result.warnings.length,0);
const superRoot=note('SUPER','全证');
superRoot.addChild(root);
merge(superRoot,'level1');
result=read(superRoot);assert.equal(result.groups.length,1);assert.equal(result.warnings.length,0);
const outer=result.groups[0], r=outer.nodes.find(n=>n.title==='命题'), nested=outer.nodes.find(n=>n.title==='取逆法');
assert.equal(nested.parentId,r.id);
assert.equal(nested.sourceNoteId, 'A');
assert.equal(outer.nodes.find(n=>n.title==='另一步').parentId,r.id);
assert.ok(r.contents.some(v=>superRoot.comments[v.index].text==='根卡已有的内容'));
assert.equal(superRoot.comments.filter(x=>record.isMarker(x.text)).length,0);
superRoot.comments[outer.nodes.find(n=>n.title==='验算').contents[0].index].drawing='edited';
result=read(superRoot);assert.equal(result.groups.length,0);assert.ok(result.blockedIndices.length>=4);

// A single selected card can still have live children that the host promotes.
const parent = note('P', '父卡');
parent.addChild(note('LEFT', '左'));
const single = parent.addChild(note('SINGLE', '单卡', [c('inside', '内容')]));
single.addChild(note('CHILD', '仍在的子卡'));
parent.addChild(note('RIGHT', '右'));
// MNUtils.mergeInto itself appends an unstyled title for this Toolbar action.
const nativeMergeInto = single.mergeInto;
single.mergeInto = function(target) {
  target.appendMarkdownComment(h.api.createHtmlMarkdownText(this.title, 'none'));
  this.title = '';
  return nativeMergeInto.call(this, target);
};
h.api.runProofMergeWithCheckFolding(parent, [single], () => single.mergeInto(parent));
const singleGroup = read(parent).groups[0];
assert.equal(singleGroup.nodes[0].beforeSiblingId, 'LEFT');
assert.equal(singleGroup.nodes[0].afterSiblingId, 'RIGHT');
assert.equal(singleGroup.nodes[0].retainedChildren[0].id, 'CHILD');
assert.equal(singleGroup.nodes[0].order, 1);
assert.equal(parent.comments[singleGroup.nodes[0].headingIndex].text,'单卡');
assert.equal(singleGroup.consumeIndices.length,2);

// A different field must not inherit an unrelated healthy marker.
parent.appendMarkdownComment('另一个字段');
const otherIndex = parent.comments.length-1;
const other = record.resolve(parent,parent.comments.map((x,index)=>({index,text:x.text})),[otherIndex],{getRawCommentIndexForManagerIndex:(_,i)=>i});
assert.equal(other.groups.length,0);
assert.equal(other.markerIndices.length,0);
assert.ok(other.warnings.length);

// A new handle, with independently materialized native comments and an
// unrelated earlier insertion, still resolves each original member.
const reopened = {options:structuredClone(parent.note.options),comments:[c('unrelated','新根正文'),...JSON.parse(JSON.stringify(parent.comments))]};
const restored = read(reopened);
assert.equal(restored.warnings.length,0);
assert.equal(restored.groups[0].nodes[0].title,'单卡');

const values = reopened.options['addon.marginnote.extension.mnknowledgebase'];
values.proofTreeRecord = values.proofTreeRecord.replace('单卡','误改标题');
assert.ok(read(reopened).blockedIndices.length > 0, 'Changed metadata must not authorize extraction');

// The final field can reorder a card's body, while restoration must still
// preserve the original order within that native card.
const reordered = note('REORDERED', '命题');
const source = reordered.addChild(note('STEP-AB', '步骤', [c('a','第一段'), c('b','第二段')]));
h.api.runProofMergeWithCheckFolding(reordered, [source], () => {
  source.mergeInto(reordered);
  const a = reordered.comments.findIndex(x => x.text === '第一段');
  const b = reordered.comments.findIndex(x => x.text === '第二段');
  reordered.moveComment(b, a);
});
const content = read(reordered).groups[0].nodes[0].contents;
assert.deepEqual(Array.from(content, part => reordered.comments[part.index].text), ['第一段', '第二段']);

const partial = note('PARTIAL-R','父');
const interrupted = partial.addChild(note('PARTIAL-S','步骤',[c('t','原文')]));
assert.throws(()=>h.api.runProofMergeWithCheckFolding(partial,[interrupted],()=>{
  interrupted.mergeInto(partial);
  throw Error('injected-fault');
}),/injected-fault/);
assert.ok(partial.comments.some(x=>x.text==='原文'));
assert.equal(read(partial).groups.length,0);
assert.ok(read(partial).warnings.some(s=>s.includes('尚未完成')));
console.log('proof merge record: hierarchy, fragments, media, retained children, batches, nesting, reopen, edits and interruption passed');

const ns='addon.marginnote.extension.mnknowledgebase';
const large = note('LARGE','母卡');
const longTitle='证明🧮'.repeat(5200);
large.note.setAddonValueForKey('rpc-keep','bridgeRpcResultChunk0');
large.addChild(note('LONG',longTitle,[c('only','正文')]));
merge(large,'method');
const dict=large.note.options[ns];
const chunks=Object.entries(dict).filter(([k])=>k.startsWith('proofTreeRecordChunk'));
assert.ok(chunks.length>1 && chunks.every(([,v])=>Buffer.byteLength(v)<=16384));
assert.equal(read(large).groups[0].nodes[0].title,longTitle);
const [saved]=record.records(large);
const setter=large.note.setAddonValueForKey;
large.note.setAddonValueForKey=function(v,k) {
  if (k==='proofTreeRecord') return false;
  return setter.call(this,v,k);
};
assert.throws(()=>record.publish(large,[{...saved,key:'new-key'}]),/回读失败/);
assert.equal(read(large).groups[0].key,saved.key);
large.note.setAddonValueForKey=setter;
const small={...saved,nodes:saved.nodes.map(n=>({...n,title:'短标题'}))};
record.publish(large,[small]);
assert.deepEqual(Object.keys(dict).sort(),['bridgeRpcResultChunk0','proofTreeRecord']);
record.publish(large,[]);
assert.deepEqual(dict,{bridgeRpcResultChunk0:'rpc-keep'});

const dup=note('DUP','重复');
dup.addChild(note('DC','来源',[c('dup','原文')]));
merge(dup,'method');
const sequence=dup.comments.map(row=>({...row}));
dup.comments.push(...sequence);
assert.ok(read(dup).warnings.some(w=>w.includes('多处匹配')));
dup.comments.splice(sequence.length);
dup.moveComment(0,1);
assert.equal(read(dup).groups.length,0);
dup.moveComment(1,0);
const firstGroup=record.records(dup)[0];
record.publish(dup,[firstGroup,{...firstGroup,key:'overlap'}]);
assert.ok(read(dup).warnings.some(w=>w.includes('冲突')));

const oldHost=note('OLD-HOST','不支持写入');
oldHost.addChild(note('OLD-CHILD','原卡',[c('orig','原文')]));
delete oldHost.note.setAddonValueForKey;
assert.throws(()=>merge(oldHost,'method'),/宿主不支持/);
assert.equal(oldHost.childNotes.length,1);
assert.equal(oldHost.comments.length,0);

const ordered=note('ORDER','母卡');
const appendBatch=i=>{
  ordered.addChild(note('ORDER-'+i,'组'+i,[c('order-'+i,'正文'+i)]));
  merge(ordered,'method');
};
appendBatch(1);
const boundary=ordered.comments.length;
appendBatch(2);
ordered.comments.push(...ordered.comments.splice(0,boundary));
assert.ok(read(ordered).warnings.some(w=>w.includes('顺序')));

// The native ID can be available exclusively through commentState.
const fieldRoot=note('FIELD','字段母卡',[c('field','证明',{type:'HtmlNote'})]);
const nativeState=fieldRoot.note.commentState;
fieldRoot.note.commentState=function() {
  const state=nativeState();
  state.comments.forEach((row,i)=>{row.commentId=fieldRoot.comments[i].testTag;});
  return state;
};
h.template.getSafeComments=n=>n.comments.map((_,index)=>({index}));
h.template.parseNoteComments=n=>{
  const fields=[];
  n.comments.forEach((c,index)=>{
    if (c.type==='HtmlNote') fields.push({index,text:c.text,excludingFieldBlockIndexArr:[]});
    else if (fields.length) fields.at(-1).excludingFieldBlockIndexArr.push(index);
  });
  return {htmlCommentsObjArr:fields};
};
fieldRoot.addChild(note('F1','分组',[c('f1','检查原生标识')]));
merge(fieldRoot,'method');
assert.equal(record.records(fieldRoot)[0].field,'证明');
assert.ok(record.records(fieldRoot)[0].entries.every(e=>e.commentId));
fieldRoot.comments[0].text='应用';
assert.ok(read(fieldRoot).warnings.some(w=>w.includes('字段边界')));
const parentOfEdited=note('EDITED-PARENT','祖父');
parentOfEdited.addChild(fieldRoot);
assert.throws(()=>merge(parentOfEdited,'method'),/字段边界/);
assert.equal(parentOfEdited.childNotes.length,1);

// Resolve field boundaries from the physical header rows, including on the
// second merge when both destination and source already own a recorded group.
const header = (tag, name='证明') => c(tag,name,{type:'HtmlNote'});
const runtime = require('node:vm').runInNewContext(
  require('node:fs').readFileSync(resolveRuntimePath('utils.js'),'utf8') + '\nKnowledgeBaseTemplate',
  {MNNote:h.Note,MNUtil:{typeOf:value=>typeof value},console}
);
Object.setPrototypeOf(h.template,runtime);
delete h.template.parseNoteComments;
delete h.template.getSafeComments;
const grand = note('NEST-G','祖父',[header('grand-header'),header('application','应用'),c('app','保留应用')]);
h.api.mergeChildIntoProof(grand,grand.addChild(note('NEST-G1','已有步骤',[c('old','原有推导')])));
const nestedParent = grand.addChild(note('NEST-P','父步骤',[header('parent-header'),c('p-body','父卡正文')]));
nestedParent.addChild(note('NEST-C','子步骤',[c('c-body','子卡正文')]));
h.api.mergeChildIntoProof(nestedParent,nestedParent.childNotes[0]);
h.api.mergeChildIntoProof(grand,nestedParent);
assert.deepEqual(grand.comments.filter(row=>row.type==='HtmlNote').map(row=>row.testTag),['grand-header','application']);
assert.equal(grand.comments.at(-1).text,'保留应用');
const nestedGroups = read(grand).groups;
assert.equal(nestedGroups.length,2);
const [outerNode,innerNode] = nestedGroups[1].nodes;
assert.equal(innerNode.parentId,outerNode.id);
assert.deepEqual([outerNode,innerNode].map(n=>Array.from(n.contents,c=>grand.comments[c.index].text)),[['父卡正文'],['子卡正文']]);

for (const names of [['证明','应用'],['证明','证明'],['应用']]) {
  const valid = grand.addChild(note('FIRST','可合并',[c('ok','第一张')]));
  const invalid = grand.addChild(note('SECOND','不可映射',names.map((name,i)=>header('bad-'+i,name)).concat(c('body','正文'))));
  const snapshot = () => JSON.stringify([grand,valid,invalid].map(n=>[n.title,n.comments,n.childNotes.map(c=>c.noteId),n.note.options,n.revision]));
  const before = snapshot(), calls = h.wrapperCalls.length;
  assert.throws(()=>h.api.mergeDescendantsIntoProof(grand,'method'),/无法唯一映射/);
  assert.equal(h.wrapperCalls.length,calls);
  assert.equal(snapshot(),before);
  grand._childNotes.splice(0);
}
