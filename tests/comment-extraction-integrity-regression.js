'use strict'

const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const root = path.resolve(__dirname, '..')
const read = file => fs.readFileSync(resolveRuntimePath(file, root), 'utf8')
const utils = require('./support/runtime-paths.js').readUtilsSource(), web = read('knowledgebaseWebController.js')
const text = value => ({ type: 'TextNote', text: value })
const sourceId = 'AAAAAAAA-0000-0000-0000-000000000000'
const targetId = 'BBBBBBBB-0000-0000-0000-000000000000'
const link = id => text('marginnote4app://note/' + id)
const data = value => JSON.parse(JSON.stringify(value))

function fixture(rows) {
  const notes = new Map(), dialogs = [], dialogOptions = [], notices = [], errors = []
  const metrics = { clones: 0, wrapped: 0, focus: 0, refreshes: 0 }
  const native = { dbFolder: '/first', currentNotebookId: 'BOOK', delay: async () => {},
    undoGrouping: action => action(), showHUD: msg => notices.push(msg),
    addErrorLog: error => errors.push(error.message), typeOf: value => typeof value,
    focusNoteInMindMapById() { metrics.focus++ } }
  const host = { currentManagedNote: null }
  const context = vm.createContext({ MNUtil: native, MNNote: { new: id => notes.get(id) },
    UIAlertView: { showWithTitleMessageStyleCancelButtonTitleOtherButtonTitlesTapBlock(...args) {
      dialogOptions.push(args.at(-2))
      dialogs.push(args.at(-1))
    } },
    global: { MNKnowledgeBaseInstance: host }, knowledgebaseWebController: function () {} })
  vm.runInContext(read('KnowledgeBaseProofMergeRecord.js'), context)
  vm.runInContext(read('KnowledgeBasePlanCore.js'), context)
  vm.runInContext(utils + '\nObject.assign(this,{T:KnowledgeBaseTemplate,U:KnowledgeBaseUtils,H:HtmlMarkdownUtils})', context)
  const { T, U } = context
  Object.assign(U, { log() {}, addErrorLog: e => errors.push(e.message) })
  const from = web.indexOf('knowledgebaseWebController.prototype.extractComments =')
  vm.runInContext(web.slice(from, web.indexOf('\n}', from) + 2), context)
  const controller = new context.knowledgebaseWebController()
  Object.assign(controller, { currentHTMLType: 'comment-manager', _commentRefreshGeneration: 1,
    async loadCommentData() { metrics.refreshes++ }, async removeMissingSearchCardIndex() {} })
  const options = {}
  class Note {
    constructor(id, comments) {
      this.noteId = id; this.comments = data(comments); this.childNotes = []; this.title = id
      notes.set(id, this)
    }
    get MNComments() {
      metrics.wrapped += this.comments.length
      return this.comments.map((detail, index) => ({ type: detail.type, text: detail.text, index, detail }))
    }
    addChild(child) { child.parentNote = this; this.childNotes.push(child) }
    refresh() {}
    removeCommentsByIndexArr(indices) {
      if (this.skipRemoval || options.skipCloneTrim && this.noteId !== sourceId) return
      for (const i of Array.from(indices).sort((a,b) => b-a)) this.comments.splice(i, 1)
    }
    clone() {
      metrics.clones++
      if (metrics.clones === options.failAt) throw Error('injected copy failure')
      const copy = new Note('COPY-' + metrics.clones, this.comments)
      if (this.options) copy.options = data(this.options)
      if (options.transform) options.transform(copy)
      return copy
    }
    setAddonValueForKey(value,key) {
      const namespace = 'addon.marginnote.extension.' + (options.activeAddon || 'mnknowledgebase')
      if (!options.ignoreMetadataRemoval) delete (this.options[namespace] ||= {})[key]
      return true
    }
    delete() {
      if (this.parentNote) this.parentNote.childNotes = this.parentNote.childNotes.filter(n => n !== this)
      notes.delete(this.noteId)
    }
  }
  const note = new Note(sourceId, rows)
  host.currentManagedNote = note
  Object.assign(T, { toNoExcerptVersion: n => n, handleExtractedNoteLinks() {},
    parseNoteComments: n => ({htmlCommentsObjArr: [{excludingFieldBlockIndexArr: n.comments.map((_,i) => i)}]}) })
  return { notes, note, Note, noteApi: context.MNNote, native, host, dialogs, dialogOptions, errors, notices, T, options, controller, metrics,
    api: context.H, installMergeTransaction: () => vm.runInContext(read('KnowledgeBaseMergeTransaction.js'), context) }
}

async function confirmations() {
  for (const entry of ['panel','native']) {
    for (const event of ['delete','keep','insert','media-change','copy-change','copy-missing','database','notebook','window','focus','noop-delete','repeat']) {
      const h = fixture([text('before'), {type:'AudioNote',audio:'clip-A'}, text('after')])
      const result = entry === 'panel' ? await h.controller.extractComments(sourceId, [1]) : await h.T.performExtract(h.note, [1])
      if (entry === 'panel') assert.equal(result, true)
      const copy = h.note.childNotes[0], answer = h.dialogs[0]
      assert.deepEqual(copy.comments, [{type:'AudioNote', audio:'clip-A'}])
      if (event === 'insert') h.note.comments.unshift(text('new first row'))
      if (event === 'media-change') h.note.comments[1].audio = 'clip-B'
      if (event === 'copy-change') copy.comments[0].audio = 'replaced'
      if (event === 'copy-missing') copy.delete()
      if (event === 'database') h.native.dbFolder = '/second'
      if (event === 'notebook') h.native.currentNotebookId = 'other'
      if (event === 'window') h.native.currentWindow = {}
      if (event === 'focus') h.noteApi.focusNote = {noteId:'OTHER'}
      if (event === 'noop-delete') h.note.skipRemoval = true
      const before = data(h.note.comments)
      answer(null, event === 'keep' ? 0 : 1)
      if (event === 'repeat') answer(null, 1)
      const committed = event === 'delete' || event === 'repeat'
      assert.deepEqual(h.note.comments, committed ? [text('before'), text('after')] : before, entry + '/' + event)
      if (event === 'noop-delete') assert.match(h.notices.at(-1), /未能核验/)
    }
  }
  for (const phase of ['copy', 'remove']) {
    for (const mode of ['late', 'twice', 'changed']) {
      const h = fixture([text('before'), text('selected')])
      let pending
      const intercept = () => { h.native.undoGrouping = fn => {
        pending = fn
        if (mode === 'changed') h.note.comments.unshift(text('new'))
        if (mode !== 'late') fn()
        if (mode === 'twice') fn()
      } }
      if (phase === 'copy') intercept()
      await h.T.performExtract(h.note, [1])
      if (phase === 'remove') {
        intercept()
        h.dialogs[0](null, 1)
      }
      if (mode === 'late') pending()
      assert.equal(h.note.childNotes.length, phase === 'copy' && mode !== 'twice' ? 0 : 1, phase + '/' + mode)
      assert.deepEqual(h.note.comments.map(c => c.text), phase === 'remove' && mode === 'twice' ? ['before']
        : mode === 'changed' ? ['new', 'before', 'selected'] : ['before', 'selected'])
    }
  }
  {
    const h = fixture([text('before'), text('selected')])
    let release
    h.native.delay = () => new Promise(resolve => { release = resolve })
    const extracting = h.T.performExtract(h.note, [1])
    h.noteApi.focusNote = {noteId:'OTHER'}
    release()
    await extracting
    assert.equal(h.note.childNotes.length, 1)
    assert.equal(h.dialogs.length, 0, 'a late prompt must not reopen over another card')
  }
  const h = fixture([text('first'), text('selected')])
  let release
  h.native.delay = () => new Promise(resolve => { release = resolve })
  const pending = h.controller.extractComments(sourceId, [1])
  h.controller._commentRefreshGeneration++
  release()
  assert.equal(await pending, true)
  assert.equal(h.dialogs.length, 0)
  assert.deepEqual(h.note.comments, [text('first'), text('selected')])
  assert.equal(await h.controller.extractComments('missing', [0]), false)
}

function copying() {
  const ink = { type:'PaintNote', paint:'image', drawing:'ink-a', noteid:'source' }
  const recording = { type:'AudioNote', audio:'clip-a' }
  const h = fixture([text('same'), ink, recording, text('same')])
  const T = h.T
  h.options.transform = copy => { copy.comments[1].drawing='other'; copy.comments[2].audio='other' }
  for (const i of [1,2]) assert.throws(() => T.extractComments(h.note,[i]), /未找到/)
  assert.equal(h.notes.size, 1, 'unverified copies must not remain in the notebook')
  delete h.options.transform
  assert.throws(() => T.extractComments(h.note,[1,87]), /索引无效/)
  h.options.skipCloneTrim = true
  assert.throws(() => T.extractComments(h.note,[1]), /不一致/)
  assert.equal(h.notes.size, 1)
  h.options.skipCloneTrim = false
  h.options.transform = copy => { copy.comments[1].noteid = 'new owner'; copy.comments[1].commentId = 'new identity' }
  const copy = T.extractComments(h.note,[3,1])
  assert.deepEqual(copy.comments.map(c=>c.type), ['PaintNote','TextNote'])
  assert.equal(copy.comments[0].drawing, 'ink-a')

  const original = fixture(Array.from({length:500},(_,i)=>text('term-'+i%60)))
  const every = original.note.comments.map((_,i)=>i)
  assert.deepEqual(Array.from(original.T.getRawCommentIndicesForManagerIndices(original.note,every)), every)
  assert.equal(original.metrics.wrapped, 500)
  const signature = original.T.getCommentExtractionSignature.bind(original.T)
  let scans = 0
  original.T.getCommentExtractionSignature = c => { scans++; return signature(c) }
  assert.deepEqual(Array.from(original.T.resolveClonedCommentIndicesBySourceIndices(original.note,every,original.note)),every)
  assert.equal(scans, 1000)
}

function backlinks() {
  for (const [indices, expected] of [[[1],1], [[0,1],0], [[2],1]]) {
    const h = fixture([link(targetId),link(targetId),link(sourceId),text('body')])
    const target = new h.Note(targetId, [link(sourceId),text('unrelated')])
    const before = data(h.note.comments)
    h.T.removeCopiedCommentRows(h.note,before,indices)
    assert.deepEqual(h.note.comments,before.filter((_,i)=>!indices.includes(i)))
    assert.equal(target.comments.length, expected+1)
    assert.deepEqual(target.comments.at(-1),text('unrelated'))
  }
}

function splitting() {
  for (const combined of [false,true]) {
    for (const fault of ['none','copy','trim','source-noop']) {
      const h = fixture([text('a'),text('b'),text('c')])
      if (fault === 'copy') h.options.failAt = combined ? 3 : 2
      if (fault === 'trim') h.options.skipCloneTrim = true
      if (fault === 'source-noop') h.note.skipRemoval = true
      const result = combined ? h.T.extractCommentsAndSeparate(h.note,[0,1,2]) : h.T.splitComments(h.note)
      if (fault === 'none') {
        assert.ok(result)
        if (combined) assert.equal(h.note.comments.length,0)
        const cards = Array.from(h.notes.values()).filter(n=>n.comments.length)
        assert.deepEqual(cards.map(n=>n.comments), [[text('a')],[text('b')],[text('c')]])
      } else {
        assert.ok(!result)
        assert.deepEqual(h.note.comments,[text('a'),text('b'),text('c')], fault)
        assert.equal(h.notes.size,1,'failed staging must leave no duplicate cards')
      }
    }
  }
}

function inputAndReceipts() {
  const bridge = read('scripts/comment-manager/bridge-api.js')
  const nativeIndices = vm.runInNewContext(web.slice(web.indexOf('function normalizeIndexArray('),
    web.indexOf('function isDocumentSelectionActive(')) + '\nnormalizeIndexArray')
  const webIndices = vm.runInNewContext(bridge.slice(bridge.indexOf('function normalizeIndexArrayForNative('),
    bridge.indexOf('function parseIncomingIndexArray(')) + '\nnormalizeIndexArrayForNative')
  for (const value of [[1,'2oops'],[1,null],[-1],[1.2],[false],[Number.MAX_SAFE_INTEGER+1]]) {
    assert.deepEqual(Array.from(webIndices(value)), [])
    assert.deepEqual(Array.from(nativeIndices(JSON.stringify(value))), [])
  }
  assert.deepEqual(Array.from(nativeIndices('3, 2')), [3,2])
  assert.deepEqual(Array.from(webIndices(['3',2])), [3,2])
  const main = read('main.js')
  const start = main.indexOf('  MNKnowledgeBaseClass.prototype.getCommentRevisionForManager =')
  const end = main.indexOf('\n  }\n',start)
  const revision = vm.runInNewContext('function MNKnowledgeBaseClass(){}\n' + main.slice(start,end+4) +
    '\nMNKnowledgeBaseClass.prototype.getCommentRevisionForManager')
  const note = {noteId:sourceId,comments:[{type:'PaintNote',paint:'base',drawing:'ink-a'}]}
  const before = revision(note); note.comments[0].drawing = 'ink-b'
  assert.notEqual(revision(note), before)
  note.comments = [{type:'AudioNote',audio:'clip-a'}]
  const audio = revision(note); note.comments[0].audio = 'clip-b'
  assert.notEqual(revision(note), audio)

  const h = fixture([text('a'),text('b'),text('c')])
  h.note.removeCommentsByIndexArr = () => h.note.comments.splice(1,1)
  assert.equal(h.T.splitComments(h.note), null)
  assert.deepEqual(h.note.comments,[text('a'),text('c')])
  assert.deepEqual(h.note.childNotes.map(n=>n.comments),[[text('b')],[text('c')]], 'preserve verified copies after a partial native write')
}

function bridgeExtraction() {
  const summaryId = 'CCCCCCCC-0000-0000-0000-000000000000'
  const selected = [link(targetId), {type:'PaintNote',drawing:'ink'}, link(summaryId)]
  const h = fixture([text('keep'), ...selected])
  h.Note.prototype.notebookId = 'BOOK'
  const external = new h.Note(targetId, [link(sourceId), text('external')])
  const summary = new h.Note(summaryId, [link(sourceId), text('summary')])
  summary.notebookId = 'OTHER'
  summary.summary = true
  const before = data([external, summary])
  const externalWrites = []
  for (const card of [external, summary]) {
    for (const method of ['removeCommentsByIndexArr', 'refresh']) {
      const original = card[method]
      card[method] = (...args) => {
        externalWrites.push([card.noteId, method])
        return original.apply(card, args)
      }
    }
  }
  const rpc = require(resolveRuntimePath('KnowledgeBaseBridgeExtractComments.js'))
  const deps = {getNote:id=>h.notes.get(id),saveDatabase:()=>true,
    undoManager:()=>({canUndo:()=>false,undo:()=>assert.fail('success must not undo')})}
  const result = rpc.run(h.note,{action:'extractComments',indices:[4,2,3],expectedCount:4,removeOriginal:true,
    allowSummary:false,allowPaint:true,title:'Child',colorIndex:2},deps,{studySetId:'BOOK'},h.T)
  assert.deepEqual(h.note.comments,[text('keep')])
  assert.deepEqual(h.notes.get(result.createdNoteId).comments,selected)
  assert.deepEqual(h.note.childNotes.map(n => n.noteId), [result.createdNoteId])
  assert.deepEqual(externalWrites, [])
  assert.deepEqual(data([external, summary]), before)
  assert.deepEqual(h.dialogs,[]); assert.deepEqual(h.notices,[])
}
async function proofMetadataExtraction() {
  const {harness,comment} = require('./proof-merge-check-fold-regression')
  const mergeHost = harness({proofRecord:true,nativeProvenance:true})
  const merged = new mergeHost.Note(sourceId,[comment('plain','普通正文')])
  const first = merged.addChild(new mergeHost.Note('ORIGINAL',[comment('proof','推导')]))
  const mergeChild = (parent,child) => mergeHost.api.runProofMergeWithCheckFolding(parent,[child],()=>child.mergeInto(parent))
  mergeChild(merged,first)
  const ns = 'addon.marginnote.extension.mnknowledgebase'
  for (const entry of ['UI','Bridge','readback failure']) {
    const h = fixture(merged.comments)
    h.Note.prototype.notebookId = 'BOOK'
    h.note.options = data(merged.note.options)
    Object.assign(h.note.options[ns],{proofTreeRecordChunka0:'old-A',proofTreeRecordChunkb3:'old-B',
      proofRestoreMarker:'restore',bridgeRpcResultChunk0:'keep'})
    if (entry === 'UI') delete h.note.options[ns].proofRestoreMarker
    const before = data(h.note.options)
    if (entry === 'readback failure') {
      h.options.ignoreMetadataRemoval = true
      assert.throws(()=>h.T.extractComments(h.note,[0]),/回读失败/)
      assert.equal(h.note.childNotes.length,0)
    } else {
      if (entry === 'UI') await h.T.performExtract(h.note,[0])
      else require(resolveRuntimePath('KnowledgeBaseBridgeExtractComments.js')).run(h.note,{indices:[1],expectedCount:merged.comments.length},
        {getNote:id=>h.notes.get(id),saveDatabase:()=>true,undoManager:()=>({undo(){},canUndo:()=>false})},{studySetId:'BOOK'},h.T)
      const child = h.note.childNotes[0]
      assert.deepEqual(child.comments,[data(merged.comments[0])])
      assert.deepEqual(child.options[ns],{bridgeRpcResultChunk0:'keep'})
      // Reopen the extracted card from the resulting native comments and options.
      const parent = new mergeHost.Note('NEXT-'+entry,h.note.comments)
      parent.note.options = data(h.note.options)
      if (entry === 'Bridge') mergeHost.record.setRestoreMarker(parent,null)
      const reopened = parent.addChild(new mergeHost.Note('REOPEN-'+entry,child.comments))
      reopened.note.options = data(child.options)
      mergeChild(parent,reopened)
      assert.deepEqual(Array.from(mergeHost.record.records(parent),g=>g.entries.length),[1,1])
    }
    assert.deepEqual(h.note.options,before)
  }
}
const knowledgeBaseNamespace = 'addon.marginnote.extension.mnknowledgebase'
function toolbarExtractionFixture(rows) {
  const h = fixture(rows)
  h.Note.prototype.notebookId = 'BOOK'
  h.note.options = { [knowledgeBaseNamespace]: { proofTreeRecord:'inherited', proofTreeRecordChunka0:'chunk', unrelated:'keep' } }
  h.options.activeAddon = 'mntoolbar'
  h.native.currentWindow = {}
  const origin = {sourceWindow:h.native.currentWindow, notebookId:'BOOK', db:'/first'}
  const actions = []
  h.native.postNotification = (name, info) => {
    assert.equal(name, 'AddonBroadcast')
    assert.equal(info.message, 'mnknowledgebase?action=runToolbarKnowledgeOperation')
    actions.push(h.api.toolbarKnowledgeRequest.action)
    h.options.activeAddon = 'mnknowledgebase'
    try { h.api.runToolbarKnowledgeOperation(h.native.currentWindow) }
    finally { h.options.activeAddon = 'mntoolbar' }
  }
  return {h, origin, actions}
}
async function toolbarOwnedExtraction() {
  const ns = knowledgeBaseNamespace
  const setup = toolbarExtractionFixture
  {
    const {h} = setup([text('selected')])
    // The old direct path attempts to clear KB metadata under Toolbar identity.
    await h.T.performExtract(h.note, [0])
    assert.match(h.errors.join(' '), /回读失败/)
    assert.equal(h.note.childNotes.length, 0)
  }
  {
    const {h, origin, actions} = setup([text('selected')])
    const before = data(h.note.options)
    h.api.requestToolbarKnowledgeOperation('manageComments', origin, h.note)
    h.dialogs[0](null, 4) // last comment
    h.dialogs[1](null, 3) // extract after the Back option
    await Promise.resolve()
    const [copy] = h.note.childNotes
    assert.deepEqual(actions, ['manageComments', 'extractComments'])
    assert.deepEqual(copy.comments, [text('selected')])
    assert.deepEqual(copy.options, {[ns]:{unrelated:'keep'}})
    assert.deepEqual(h.note.options, before)
    assert.deepEqual(h.errors, [])
  }
  for (const owned of [false, true]) {
    const heading = {type:'HtmlNote',text:'核心总结'}
    const {h, origin} = setup([heading, text('selected')])
    h.installMergeTransaction()
    const target = new h.Note(targetId, [heading])
    target.addChild(h.note)
    const before = data(h.note.options)
    let copied
    Object.assign(h.native, {copyJSON() {}})
    Object.assign(h.T, {
      getNoteType: () => '定义',
      getExcerptBlockIndexArr: () => [],
      parseNoteComments(note) {
        const end = note.comments.length
        return {htmlCommentsObjArr: note.comments[0]?.type === 'HtmlNote' ? [{index:0,text:'核心总结',
          includingFieldBlockIndexArr:Array.from({length:end}, (_,i)=>i),
          excludingFieldBlockIndexArr:Array.from({length:end-1}, (_,i)=>i+1)}] : []}
      },
      removeUnnecessaryComments() {}, mergeTitleLinkWords() {}, updateAllIncomingLinks() {},
      autoMoveNewContentToField() {}, cleanupExtractedContentLinks() {},
    })
    Object.assign(h.Note.prototype, {
      noteURL: 'marginnote4app://note/fixture',
      convertLinksToNewVersion() {}, cleanupBrokenLinks() {}, fixMergeProblematicLinks() {},
      mergeInto(parent) {
        if (this.noteId.startsWith('COPY-')) copied=data(this.options)
        parent.comments.push(...this.comments)
        this.delete()
      },
    })
    const result = owned ? h.api.requestToolbarKnowledgeOperation('renewDuplicate', origin, h.note, targetId)
      : h.T.renewKnowledgeNotes(target, h.note, {showHUD:false})
    assert.equal(result.success, owned, result.error)
    assert.deepEqual(h.note.options, before)
    assert.deepEqual(target.comments, owned ? [heading,text('selected')] : [heading])
    if (owned) assert.deepEqual(copied, {[ns]:{unrelated:'keep'}})
    else assert.match(result.error, /回读失败/)
  }
}

async function toolbarMultiSelectExtraction(toolbar, route) {
  const rows = [text('first'), text('second'), text('third')]
  const {h, actions} = toolbarExtractionFixture(rows)
  const otherNamespace = 'addon.marginnote.extension.mntoolbar'
  h.note.options[knowledgeBaseNamespace].proofTreeRecordChunkb3 = 'other chunk'
  h.note.options[otherNamespace] = {proofTreeRecord:'toolbar value', unrelated:'toolbar metadata'}
  const before = data(h.note.options)
  const title = h.note.title
  const registry = vm.runInNewContext(toolbar + '\nthis.__xdyyToolbarGlobal', {
    MNUtil:h.native, HtmlMarkdownUtils:h.api,
  })
  assert.equal(await registry.executeCustomAction('manageCommentsByPopup', {focusNote:h.note}), true)
  function choose(value) {
    const choices = h.dialogOptions.at(-1)
    const index = typeof value === 'number' ? value : choices.indexOf(value) + 1
    assert.ok(index > 0 && index <= choices.length, [value, ...h.errors].join(' · '))
    assert.equal(h.options.activeAddon, 'mntoolbar')
    h.dialogs.at(-1)(null, index)
  }
  choose('✅ 多选评论内容')
  if (route === 'range') {
    choose('📍 选择范围')
    choose('⬅️ 返回多选')
    choose('📍 选择范围')
    choose(2)
    choose('⬅️ 返回第1步')
    choose(2)
    choose(3)
    choose('📍 选择范围')
    choose(1)
    choose('⬅️ 返回多选')
  } else if (route === 'manual') {
    choose(4)
    choose(6)
  } else {
    choose('☑️ 全选所有内容')
  }
  assert.deepEqual(actions, ['manageComments'], route)
  choose('📤 提取选中项')
  await Promise.resolve()
  assert.deepEqual(actions, ['manageComments', 'extractComments'], [route, ...h.errors].join(' · '))
  assert.equal(h.note.childNotes.length, 1, route)
  const [copy] = h.note.childNotes
  const selected = route === 'range' ? rows.slice(1) : route === 'manual' ? [rows[0], rows[2]] : rows
  assert.deepEqual(copy.comments, selected, route)
  assert.deepEqual(copy.options, {
    [knowledgeBaseNamespace]:{unrelated:'keep'},
    [otherNamespace]:before[otherNamespace],
  }, route)
  assert.deepEqual(h.note.comments, rows, route)
  assert.deepEqual(h.note.options, before, route)
  assert.equal(h.note.title, title, route)
  assert.deepEqual(h.errors, [], route)
}

async function run() { await toolbarOwnedExtraction(); await proofMetadataExtraction(); bridgeExtraction(); inputAndReceipts(); copying(); backlinks(); splitting(); await confirmations() }
module.exports = {toolbarMultiSelectExtraction}
if (require.main === module) {
  run().then(()=>console.log('comment extraction, copy integrity, split rollback, backlinks and delayed confirmations passed'))
    .catch(e=>{console.error(e);process.exitCode=1})
}
