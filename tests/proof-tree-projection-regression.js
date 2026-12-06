const assert = require('node:assert/strict');
const Core = require('../scripts/proof-structure-workbench/core');

const comment = (index, text, htmlMarkdownType) => ({
  index, text, htmlMarkdownType, detailedType: htmlMarkdownType ? 'markdownComment' : 'textComment',
});
const payload = {
  noteId: 'TEST-ROOT', revision: 'r1', field: { index: 1, name: '证明' },
  comments: [comment(2, '根卡已有文字'), comment(3, '取逆法', 'method'), comment(4, '甲 乙'),
    comment(5, '验算', 'level1'), { index: 6, detailedType: 'drawingComment', drawingPreviewPending: true },
    comment(7, '<!--record-->'), comment(8, '根卡已有步骤', 'step'), comment(9, '根卡补注')],
  proofMarkerIndices: [7],
  proofGroups: [{ key: 'batch', markerIndex: 7, consumeIndices: [3,4,5,6], nodes: [
    { id:'A', parentId:null, order:1, title:'取逆法', headingIndex:3, contents:[] },
    { id:'B', parentId:'A', order:0, title:'', contents:[{ index:4, text:'甲', markdown:true }] },
    { id:'C', parentId:'A', order:1, title:'', contents:[{ index:4, text:'乙', markdown:false }] },
    { id:'D', parentId:'A', order:2, title:'验算', headingIndex:5, contents:[{ index:6 }] },
  ] }],
};
const p = Core.parsePayload(payload);
const parent = p.tree.children.find(node => node.title === '取逆法');
assert.ok(parent, '方法首层来自原卡记录');
assert.equal(parent.children.length, 3);
assert.deepEqual(parent.children.map(n => n.evidence.map(i => [i.body, i.sourceIndex])), [[['甲',4]],[['乙',4]],[['',6]]]);
assert.equal(parent.children[2].evidence[0].drawingPreviewPending, true);
assert.equal(new Set(p.items.map(i=>i.id)).size, p.items.length);
assert.ok(!p.items.some(i=>i.sourceIndex===7));
const plan = Core.restorePlan(payload);
assert.deepEqual(plan.consumeIndices, [3,4,5,6,7]);
assert.deepEqual(plan.nodes.map(n=>n.title), ['取逆法','','','验算']);
assert.deepEqual(plan.nodes.map(n=>n.parentId), [null,plan.nodes[0].id,plan.nodes[0].id,plan.nodes[0].id]);
const legacy = {...payload, proofGroups:[],proofMarkerIndices:[],comments:[
  comment(2,'前言'),comment(3,'父','level1'),comment(4,'子','level2'),comment(5,'证明正文'),comment(6,'跳级','level6'),comment(7,'归属存疑'),
]};
const oldPlan = Core.restorePlan(legacy);
assert.deepEqual(oldPlan.nodes.map(n=>n.title),['父','子']);
assert.deepEqual(oldPlan.consumeIndices,[3,4,5]);
assert.ok(oldPlan.warnings.length);
assert.deepEqual(Core.restorePlan({...legacy,proofBlockedIndices:[3,4,5,6,7]}).consumeIndices,[]);
const giant = Core.parsePayload({comments:[comment(0,'深层','level10000000000')]});
assert.equal(giant.tree.children[0].diagnostics[0],'LEVEL_GAP');
const quoted = {index:1, text:'<span id="level1">原样引用</span>', htmlMarkdownType:'level1'};
for (const variant of [{detailedType:'textComment',markdown:false}, {originalType:'LinkNote',markdown:true}]) {
  assert.equal(Core.restorePlan({comments:[{...quoted,...variant}]}).nodes.length,0);
}
const uncertain = Core.restorePlan({comments:[
  comment(1,'已知','level1'), comment(2,'已知正文'), comment(3,'自定义标记','custom'),
  comment(4,'归属不明'), comment(5,'下一步','level1'), comment(6,'下一步正文'),
]});
assert.deepEqual(uncertain.consumeIndices,[1,2,5,6]);
assert.ok(uncertain.warnings.length);
assert.equal(Core.restorePlan({comments:[{...quoted, text:quoted.text+' 只是示例', markdown:true}]}).nodes.length,0);
console.log('proof tree projection and restore plan passed');

function grouped(batches, surviving=[]) {
  let i=0;
  const comments=[], groups=[];
  for (const batch of batches) {
    const nodes=batch.map((properties,j)=>{
      const index=++i;
      comments.push(comment(index,properties.sourceNoteId));
      return {id:'n'+j,title:properties.sourceNoteId,parentId:null,order:j,contents:[{index}],...properties};
    });
    const used=nodes.map(n=>n.contents[0].index);
    const markerIndex=++i;
    comments.push(comment(markerIndex,'marker'));
    groups.push({key:'g'+i,markerIndex,consumeIndices:used,nodes});
  }
  return {comments,proofGroups:groups,proofRootChildIds:surviving};
}
const chain=grouped([[{sourceNoteId:'B',beforeSiblingId:'A',afterSiblingId:'C'}],[{sourceNoteId:'A'},{sourceNoteId:'C'}]]);
assert.deepEqual(Core.parsePayload(chain).tree.children.map(c=>c.title),['A','B','C']);
assert.deepEqual(Core.restorePlan(chain).nodes.map(n=>n.title),['A','B','C']);
const promotion=grouped([[{sourceNoteId:'P',retainedChildren:[{id:'L',order:0},{id:'R',order:1}]}],
  [{sourceNoteId:'R',beforeSiblingId:'L'}],[{sourceNoteId:'L'}]]);
const promoted=Core.parsePayload(promotion).tree.children;
assert.deepEqual(promoted.map(n=>n.title),['P']);
assert.deepEqual(promoted[0].children.map(n=>n.title),['L','R']);
const conflict=grouped([[{sourceNoteId:'A',afterSiblingId:'B'}],[{sourceNoteId:'B',afterSiblingId:'A'}]]);
assert.deepEqual(Core.restorePlan(conflict).consumeIndices,[]);
assert.ok(Core.restorePlan(conflict).warnings.length>0);
const unconstrained=grouped([[{sourceNoteId:'A'},{sourceNoteId:'B'}],[{sourceNoteId:'C'},{sourceNoteId:'D'}]]);
assert.deepEqual(Core.restorePlan(unconstrained).nodes.map(n=>n.title),['A','B','C','D']);
const partial=grouped([[{sourceNoteId:'A',afterSiblingId:'B'}],[{sourceNoteId:'B',afterSiblingId:'A'}],[{sourceNoteId:'D'}]]);
assert.deepEqual(Core.restorePlan(partial).nodes.map(n=>n.title),['D']);
