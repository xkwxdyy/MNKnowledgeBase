'use strict'
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const test = require('node:test')
const move = require(resolveRuntimePath('KnowledgeBaseCommentMove.js'))
const controller = fs.readFileSync(resolveRuntimePath('knowledgebaseWebController.js'), 'utf8')
const start = controller.indexOf('knowledgebaseWebController.prototype.moveCommentsToField =')
const end = controller.indexOf('\n/**', controller.indexOf('knowledgebaseWebController.prototype.moveComments =', start))

function fixture(rows = ['A','B','C','D','E'], fields = [], bulk = true) {
  const events = { moves: 0, sorts: 0, links: [], marked: [], loads: 0 }
  const native = { dbFolder: '/example', currentNotebookId: 'study', currentWindow: {}, undoGrouping: fn => fn() }
  const note = {
    noteId: 'source', notebookId: 'study', comments: rows.map(text => ({ text })), refresh() {},
    // MNUtils accepts a batch on one side of a slot. A slot inside the batch is ignored.
    moveCommentsByIndexArr(indices, target) {
      events.moves++
      const first = indices[0], last = indices.at(-1)
      if (target >= first && target <= last) return
      const result = move.plan(this.comments.length, Array.from(indices), target)
      this.comments = result.order.map(i => this.comments[i])
    },
  }
  if (bulk) note.sortCommentsByNewIndices = positions => {
    events.sorts++
    const previous = note.comments
    const next = new Array(previous.length)
    positions.forEach((position, i) => { next[position] = previous[i] })
    note.comments = next
  }
  const context = vm.createContext({
    knowledgebaseWebController: function(){}, MNUtil: native, MNNote: { new: id => typeof id === 'object' ? id : id === 'source' ? note : {noteId:id} },
    KnowledgeBaseCommentMove: move, KnowledgeBaseTemplate: {
      getNoteType: () => '归类', normalizeFieldName: x => x, resolveFieldName: x => x,
      parseNoteComments: () => ({ htmlCommentsObjArr: fields }),
      getSafeComments: () => note.comments,
      getStandaloneNoteLinkInfoFromComment: row => row.text.startsWith('link:') && { noteId:row.text.slice(5) },
      readClassificationBelongingRecord: () => ({ auto:true, manual:false }),
      markManualClassificationBelonging: (_note, ids) => events.marked.push(...ids),
      extractMarginNoteLinksFromComments: (_note, indices) => indices.map(i => rows[i]).filter(v => v.startsWith('link:')),
      processExtractedMarginNoteLinks: (_note, links) => events.links.push(...links),
    },
  })
  vm.runInContext(controller.slice(start,end),context)
  const c = new context.knowledgebaseWebController()
  c.loadCommentData = async () => { events.loads++ }
  c.getCommentDataRevision = () => move.signature(note.comments)
  return { c, note, native, events, texts: () => Array.from(note.comments, r => r.text) }
}

test('a drop between selected rows agrees with the preview, with native sorting or the older batch mover', async () => {
  for (const bulk of [true,false]) {
    const f = fixture(undefined, [], bulk)
    const receipt = await f.c.moveComments('source', [0,4], 2)
    assert.deepEqual(f.texts(), ['B','A','E','C','D'])
    assert.deepEqual(Array.from(receipt.selectedIndices), [1,2])
    if (bulk) assert.deepEqual([f.events.sorts,f.events.moves], [1,0])
  }
})

test('proof and classification links follow the final field when its header is in the selection', async () => {
  for (const field of ['证明','所属']) {
    const f = fixture([field,'link:X','其他','body'], [{index:0,text:field},{index:2,text:'其他'}])
    await f.c.moveComments('source', [0,1], 4)
    assert.deepEqual(f.texts(), ['其他','body',field,'link:X'])
    assert.deepEqual(f.events.links, field === '证明' ? ['link:X'] : [])
    assert.deepEqual(f.events.marked, field === '所属' ? ['X'] : [])
  }
})

test('a heading inserted ahead of a selected link prevents a backlink in the preceding field', async () => {
  const f=fixture(['其他','link:X','证明','body'],[{index:0,text:'其他'},{index:2,text:'证明'}])
  await f.c.moveComments('source',[0,1],4)
  assert.deepEqual(f.events.links, [])
})

test('a late or duplicate undo callback cannot execute the same positions again', async () => {
  const late=fixture()
  let captured
  late.native.undoGrouping=fn=>{captured=fn}
  await assert.rejects(late.c.moveComments('source',[0],4))
  captured()
  assert.deepEqual(late.texts(),['A','B','C','D','E'])
  const twice=fixture()
  twice.native.undoGrouping=fn=>{fn();fn()}
  await twice.c.moveComments('source',[0],4)
  assert.deepEqual(twice.texts(),['B','C','D','A','E'])
})

test('a changed source or window at undo entry prevents the first native write', async () => {
  for (const change of [f=>{f.native.currentWindow={}},f=>{f.native.dbFolder='/other'},f=>{f.native.currentNotebookId='next'},
    f=>{f.note.comments.unshift({text:'new'})}]) {
    const f=fixture()
    f.native.undoGrouping=fn=>{change(f);fn()}
    await assert.rejects(f.c.moveComments('source',[1],4))
    assert.equal(f.events.moves+f.events.sorts,0)
  }
})

test('a skipped first legacy batch stops subsequent writes and field effects', async () => {
  const f=fixture(undefined,[],false)
  const nativeMove=f.note.moveCommentsByIndexArr.bind(f.note)
  let calls=0
  f.note.moveCommentsByIndexArr=(indices,slot)=>{if(++calls>1)nativeMove(indices,slot)}
  await assert.rejects(f.c.moveComments('source',[1,3],0,{stepDirection:'up',steps:1}))
  assert.equal(calls,1)
  assert.deepEqual(f.texts(),['A','B','C','D','E'])
})

test('moving many steps needs at most one native batch per original contiguous selection', () => {
  const p=move.planStep(200,[20,21,40,60,61,62,90],'down',55)
  assert.ok(p.operations.length<=4, String(p.operations.length))
  assert.deepEqual(p.selectedIndices,[75,76,95,115,116,117,145])
})

test('a wide selection can be planned without a function argument per comment', () => {
  const selected=Array.from({length:165000},(_,i)=>i+1)
  const p=move.plan(selected.length+1,selected,0)
  assert.equal(p.order.at(-1),0)
  assert.equal(p.selectedIndices.at(-1),selected.length-1)
})

test('native comment identities distinguish equal-text rows on readback', async () => {
  const f=fixture(['same','same'])
  const ids=new Map(f.note.comments.map((row,i)=>[row,'row-'+i]))
  f.note.commentState=()=>({ok:true,noteid:'source',comments:f.note.comments.map(row=>({commentId:ids.get(row)}))})
  f.note.sortCommentsByNewIndices=()=>{}
  f.note.moveCommentsByIndexArr=()=>{}
  await assert.rejects(f.c.moveComments('source',[0],2))
  assert.equal(f.events.loads,0)
})

test('a missing or replaced card at transaction entry cannot write through the old wrapper', async () => {
  for (const replacement of [null,{noteId:'source',notebookId:'study',comments:[{text:'replaced'}]}]) {
    const f=fixture()
    let live=f.note
    f.native.getNoteById=()=>live
    f.native.undoGrouping=fn=>{live=replacement; fn()}
    await assert.rejects(f.c.moveComments('source',[0],4))
    assert.equal(f.events.moves+f.events.sorts,0)
  }
})

test('the movement bridge rejects a malformed slot, direction or distance before dispatch', async () => {
  const normalizer = controller.slice(controller.indexOf('function normalizeIndexArray('),controller.indexOf('\n}',controller.indexOf('function normalizeIndexArray('))+2)
  const a = controller.indexOf('      case "moveComments":')
  const b = controller.indexOf('\n      case ',controller.indexOf('          throw error',a))
  const ctx = vm.createContext({ getNoteIdFromParams:()=> 'source', MNUtil:{showHUD(){}},KnowledgeBaseUtils:{log(){}} })
  vm.runInContext(normalizer+'\nthis.dispatch=async function(config){let success=false,commentMoveResult; switch("moveComments"){\n'+controller.slice(a,b)+'\n}return success}',ctx)
  async function send(params) {
    let calls=0
    const accepted=await ctx.dispatch.call({moveComments(){ calls++ }},{params:{indexArr:[0],...params}})
    return {calls,accepted}
  }
  for (const params of [{targetIndex:'2x'},{targetIndex:1.8},{targetIndex:'1',stepDirection:'sideways'},
    {stepDirection:'up',steps:'2.5'},{stepDirection:'down',steps:0}]) {
    assert.deepEqual(await send(params),{calls:0,accepted:false})
  }
  assert.deepEqual(await send({targetIndex:'2'}),{calls:1,accepted:true})
  assert.deepEqual(await send({stepDirection:'up',steps:'2'}),{calls:1,accepted:true})
})

test('legacy batches replay the intended order for every slot and selection on short lists', () => {
  for(let n=1;n<=7;n++) for(let mask=1;mask<2**n;mask++) {
    const selected=Array.from({length:n},(_,i)=>i).filter(i=>mask&(1<<i))
    for(let target=0;target<=n;target++) {
      const p=move.plan(n,selected,target)
      let actual=Array.from({length:n},(_,i)=>i)
      const operations=p.operations || [{indices:selected,targetIndex:target}]
      for(const op of operations) {
        if(op.targetIndex>=op.indices[0] && op.targetIndex<=op.indices.at(-1)) continue
        const section=actual.splice(op.indices[0],op.indices.length)
        const position=op.targetIndex<op.indices[0]?op.targetIndex:op.targetIndex-section.length
        actual=actual.slice(0,position).concat(section,actual.slice(position))
      }
      assert.deepEqual(actual,p.order)
    }
  }
})

test('a later rejected legacy batch reverses only the verified steps', async () => {
  for(const foreign of [false,true]) {
    const f=fixture(undefined,[],false)
    const moveRun=f.note.moveCommentsByIndexArr.bind(f.note)
    let calls=0
    f.note.moveCommentsByIndexArr=(indices,slot)=>{
      if(++calls===2) { if(foreign) f.note.comments.unshift({text:'new'}); return }
      moveRun(indices,slot)
    }
    await assert.rejects(f.c.moveComments('source',[1,3],0,{stepDirection:'up',steps:1}))
    assert.equal(calls,foreign?2:3)
    assert.deepEqual(f.texts(),foreign?['new','B','A','C','D','E']:['A','B','C','D','E'])
  }
})

test('a verified move is reported once when the native group refresh throws after commit', async () => {
  const f=fixture()
  f.native.undoGrouping=fn=>{fn();throw new Error('refresh failed after commit')}
  await f.c.moveComments('source',[0],4)
  assert.deepEqual(f.texts(),['B','C','D','A','E'])
  assert.equal(f.events.loads,1)
})
