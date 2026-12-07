const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const move = require(resolveRuntimePath('KnowledgeBaseCommentMove.js'));
// Exhaustive small lists: preserve every item and both relative orders, even when
// non-contiguous selections straddle the insertion point.
for (let count=1;count<=7;count++) for(let mask=1;mask<(1<<count);mask++) for(let target=0;target<=count;target++) {
  const selected=Array.from({length:count},(_,i)=>i).filter(i=>mask&(1<<i));
  const p=move.plan(count,selected,target);
  assert.deepEqual(p.order.slice().sort((a,b)=>a-b),Array.from({length:count},(_,i)=>i));
  assert.deepEqual(p.selectedIndices.map(i=>p.order[i]),selected);
  assert.deepEqual(p.order.filter(i=>!selected.includes(i)),Array.from({length:count},(_,i)=>i).filter(i=>!selected.includes(i)));
}
for (const args of [[3,[],1],[3,[3],1],[3,[1.5],1],[3,[1],4],[3,[1],-1]]) assert.throws(()=>move.plan(...args));
assert.equal(move.dragTarget(5,20,0,120,30,300),0);
assert.equal(move.dragTarget(5,20,500,120,30,300),19);
// Relative stepping: small travel moves one slot at a time and clamps at both ends.
assert.equal(move.stepTarget(5,20,0,32),5);
assert.equal(move.stepTarget(5,20,15,32),5);
assert.equal(move.stepTarget(5,20,16,32),6);
assert.equal(move.stepTarget(5,20,-16,32),4);
assert.equal(move.stepTarget(5,20,140,32),9);
assert.equal(move.stepTarget(5,20,-1000,32),0);
assert.equal(move.stepTarget(5,20,1000,32),19);
assert.equal(move.stepTarget(0,1,500,32),0);

// Row arrows preserve the existing selection, including duplicate-text comments.
function checkRowMove({ selected = [], direction = 'down', edge = false, batch = false, fail = false } = {}) {
  const ui = {
    console, KnowledgeBaseCommentMove: move,
    window: { addEventListener() {} },
    document: { activeElement: null, documentElement: { classList: { toggle() {} } } },
    state: {
      noteId: 'fixture', revision: 'before', pendingMutations: new Map(),
      comments: Array.from({length: 4}, (_, index) => ({index, text: 'same'})),
      fields: [], selectedIndices: new Set(selected), collapsedFields: new Set(),
    },
    dom: {}, htmlMDGroupCollapsedIds: new Set(),
    commentCardNodeMap: new Map(), fieldHeaderByIndexMap: new Map(),
    normalizeCommentIndex: Number, getCommentPositionByIndex: index => index,
    getAppendTargetIndex: () => 4,
    showToast() {}, debugLog() {}, formatLogPayload() {},
    notifyCommentInteractionSettled() {}, syncHtmlMDGroupCollapseVisibility() {},
    captureCommentViewState: () => ({selected: [...ui.state.selectedIndices].map(index => ({index, fingerprint: 'same'})), expanded: []}),
    replaceSelection: indices => { ui.state.selectedIndices = new Set(indices); },
    restoreSafeSelection: snapshot => { ui.state.selectedIndices = new Set(snapshot.selected.map(item => item.index)); },
    applyDeferredCommentSnapshotIfReady() {},
    sendURLToNative(action, params) { ui.request = params; },
  };
  vm.createContext(ui);
  for (const file of ['actions-move.js', 'interactions.js', 'bridge-api.js']) {
    vm.runInContext(fs.readFileSync(resolveRuntimePath(`scripts/comment-manager/${file}`), 'utf8'), ui);
  }
  ui.Bridge = ui.window.Bridge;
  ui.updateUI = ui.applyCommentFilters = () => {};
  if (batch) ui.moveSelectionBySteps(direction);
  else if (edge) ui.quickMoveSingleCommentToEdge(1, direction);
  else ui.quickMoveSingleComment(1, direction);
  assert(ui.request, 'the move must reach the native transport');
  assert.equal('preserveSelection' in ui.request, false, 'selection policy stays in the frontend');
  const plan = move.plan(4, JSON.parse(ui.request.indexArr), ui.request.targetIndex);
  if (!fail) {
    ui.state.comments = plan.order.map((oldIndex, index) => ({...ui.state.comments[oldIndex], index}));
    ui.state.revision = 'after';
  }
  ui.Bridge.completeAction({
    requestId: ui.request.requestId, noteId: 'fixture', success: !fail,
    order: plan.order, selectedIndices: plan.selectedIndices,
    preferredCommentIndex: plan.selectedIndices[0], currentRevision: 'after',
  });
  const expected = fail ? selected : batch ? plan.selectedIndices : selected.map(index => plan.order.indexOf(index));
  assert.deepEqual([...ui.state.selectedIndices], expected);
  assert.equal(ui.state.pendingMutations.size, 0);
}
for (const direction of ['up', 'down']) for (const edge of [false, true]) {
  for (const selected of [[], [0, 2], [1], [1, 2]]) checkRowMove({direction, edge, selected});
  checkRowMove({direction, edge, selected: [0, 2], fail: true});
}
checkRowMove({selected: [1, 2], batch: true});

// The row menu promises a single-comment move even when that row is part of a
// multi-selection. The batch destination button continues to use its selection.
for (const selected of [[0, 1], [0, 1, 3], [], [0], [1]]) {
  const calls = [];
  const ui = {
    state: { selectedIndices: new Set(selected), selectionAnchor: null },
    normalizeCommentIndex: value => Number(value),
    replaceSelection(indices) { ui.state.selectedIndices = new Set(indices); },
    updateUI() {},
    openCompactToolsPanel(panel) { calls.push([panel, ...ui.state.selectedIndices]); },
  };
  vm.createContext(ui);
  vm.runInContext(fs.readFileSync(resolveRuntimePath('scripts/comment-manager/actions-move.js'), 'utf8'), ui);
  ui.openMoveDestinationForComment(0);
  assert.deepEqual([...ui.state.selectedIndices], [0], 'row destination must never include other selected comments');
  assert.equal(ui.state.selectionAnchor, 0);
  assert.deepEqual(calls, [['organize', 0]]);
}

const source=fs.readFileSync(resolveRuntimePath('knowledgebaseWebController.js'),'utf8');
const start=source.indexOf('knowledgebaseWebController.prototype.moveCommentsToField =');
const end=source.indexOf('\n/**',source.indexOf('knowledgebaseWebController.prototype.moveComments =',start));
async function fixture({fail=false,wrong=false,swallow=false,skip=false,reverseFail=false}={}) {
  let groups=0,refresh=0,links=0;
  const note={noteId:'fixture',comments:[{type:'TextNote',text:'same'},{type:'TextNote',text:'same'},{type:'HtmlNote',text:'证明'},{type:'PaintNote',paint:'hash',drawing:'ink'}],
    moveCommentsByIndexArr(indices,target){if(fail)throw Error('write failed');if(wrong)return;const p=move.plan(this.comments.length,indices,target);this.comments=p.order.map(i=>this.comments[i]);},refresh(){refresh++;}};
  const context={KnowledgeBaseCommentMove:move,knowledgebaseWebController:function(){},MNNote:{new:()=>note},
    MNUtil:{undoGrouping(fn){groups++;if(skip)return;if(swallow){try{fn()}catch{}}else fn();}},
    KnowledgeBaseTemplate:{parseNoteComments:()=>({htmlCommentsObjArr:[{index:2,text:'证明'}]}),normalizeFieldName:s=>s,resolveFieldName:s=>s,getNoteType:()=> '命题',extractMarginNoteLinksFromComments:()=>['link'],processExtractedMarginNoteLinks(){links++;if(reverseFail)throw Error('reverse link failed');}}};
  vm.createContext(context);vm.runInContext(source.slice(start,end),context);
  const controller=new context.knowledgebaseWebController();controller.loadCommentData=async()=>{};controller.getCommentDataRevision=()=>move.signature(note.comments);
  return {note,controller,stats:()=>({groups,refresh,links})};
}
(async()=>{
 const good=await fixture();const result=await good.controller.moveComments('fixture',[0,1],4);
 assert.deepEqual(Array.from(result.selectedIndices),[2,3]);assert.equal(good.note.comments[0].text,'证明');assert.deepEqual(good.stats(),{groups:1,refresh:1,links:1});
 const noOp=await fixture();await noOp.controller.moveComments('fixture',[0,1],2);assert.equal(noOp.stats().groups,0);
 for(const config of [{fail:true},{fail:true,swallow:true},{wrong:true},{skip:true},{reverseFail:true}]) {
  const f=await fixture(config);await assert.rejects(f.controller.moveComments('fixture',[0],4));
 }
 const missing=await fixture();await assert.rejects(missing.controller.moveCommentsToField('fixture',[0],'缺失字段',true),/目标字段不存在/);
 const field=await fixture();const receipt=await field.controller.moveCommentsToField('fixture',[0],'证明',false);assert.deepEqual(Array.from(receipt.selectedIndices),[2]);
 // Strict reverse-link maintenance is opt-in; unrelated callers retain their behavior.
 const utils=fs.readFileSync(resolveRuntimePath('utils.js'),'utf8');
 const methodStart=utils.indexOf('  static processExtractedMarginNoteLinks('),methodEnd=utils.indexOf('\n  static ',methodStart+10);
 const strictContext={MNNote:{new:()=>({appendNoteLink(){throw Error('reverse write failed');}})},KnowledgeBaseUtils:{addErrorLog(){}}};
 vm.createContext(strictContext);vm.runInContext('class Template {'+utils.slice(methodStart,methodEnd)+'}; this.Template=Template;',strictContext);
 strictContext.Template.parseNoteComments=()=>({htmlCommentsTextArr:['应用']});strictContext.Template.normalizeFieldName=x=>x;
 const refs=[{url:'marginnote4app://note/fixture-target'}];
 assert.doesNotThrow(()=>strictContext.Template.processExtractedMarginNoteLinks({},refs));
 assert.throws(()=>strictContext.Template.processExtractedMarginNoteLinks({},refs,{strict:true}),/reverse write failed/);
 console.log('comment move permutation, native failure/readback/undo-group and field resolution contracts passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
