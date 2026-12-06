'use strict';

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
assert.equal(superRoot.comments.filter(x=>record.isMarker(x.text)).length,1);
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
assert.equal(other.warnings.length,0);

// A new handle, with independently materialized native comments and an
// unrelated earlier insertion, still resolves each original member.
const reopened = {comments:[c('unrelated','新根正文'),...JSON.parse(JSON.stringify(parent.comments))]};
const restored = read(reopened);
assert.equal(restored.warnings.length,0);
assert.equal(restored.groups[0].nodes[0].title,'单卡');

const duplicate = reopened.comments.find(x=>record.isMarker(x.text));
const encoded = decodeURIComponent(duplicate.text.trim().slice('<!--mnkb-proof-tree:'.length,-3));
duplicate.text = '<!--mnkb-proof-tree:'+encodeURIComponent(encoded.replace('单卡','误改标题'))+'-->';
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
