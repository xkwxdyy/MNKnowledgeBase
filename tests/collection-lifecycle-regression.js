'use strict'
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const { harness, start } = require('./research-core-regression')
async function run() {
  {
    const h = harness(), inbox = h.add('inbox'), old = h.add('existing-inbox-child', '命题', inbox)
    let mode = 'broad'; h.deps.collectionMode = () => mode; h.deps.defaultAnchor = () => inbox
    const r = h.add('receiver', '归类'); r.acceptType = '定义'
    await h.command('setReceiver', { noteId: r.noteId })
    const match = await h.service.processExcerpt(h.main, h.add('match', '定义'))
    assert.equal(match.route, 'receiver'); assert.equal(match.madeCard, true)
    const unmatched = await h.service.processExcerpt(h.main, h.add('unmatched', '命题'))
    assert.equal(unmatched.route, 'inbox'); assert.equal(unmatched.madeCard, false)
    assert.equal(h.notes.get(unmatched.noteId).parentNote.parentNote, inbox)
    assert.equal(old.parentNote, inbox, 'Existing Inbox content is never migrated')
    await h.command('addTemplate', { noteId: 'match', receive: true })
    assert.equal(h.service.state(h.main).receiver.noteId, r.noteId, 'Creation cannot replace a receiver')
    let finish; h.ocr(() => new Promise(resolve => { finish = resolve }))
    const waiting = h.service.processExcerpt(h.main, h.add('waiting', '定义'))
    const queued = h.service.processExcerpt(h.main, h.add('queued', '定义'))
    await Promise.resolve(); await Promise.resolve()
    mode = 'intensive'
    assert.equal(h.service.state(h.main).receiver.active, false)
    assert.equal((await h.service.processExcerpt(h.main, h.add('proof-step'))).skipped, 'no-active-receiver')
    await h.command('setReceiver', { noteId: r.noteId })
    assert.equal(h.service.state(h.main).receiver.active, true)
    finish(); assert.equal((await waiting).skipped, 'context-changed'); assert.equal((await queued).skipped, 'context-changed')
    h.ocr(null); mode = 'broad'
    assert.equal(h.service.state(h.main).receiver.active, false)
    assert.equal((await h.service.processExcerpt(h.main, h.add('after-return', '定义'))).route, 'inbox')
    await h.command('setReceiver', { noteId: r.noteId })
    assert.equal((await h.service.processExcerpt(h.main, h.add('after-restore', '定义'))).route, 'receiver')
    h.service.close(h.main, 'study')
    assert.equal(h.service.state(h.main).receiver.active, false)
    assert.equal((await h.service.processExcerpt(h.main, h.add('closed'))).handled, false)
    h.service.connect(h.main)
    assert.equal((await h.service.processExcerpt(h.main, h.add('reopen'))).route, 'inbox')
    assert.equal(h.service.state(h.main).receiver.active, false)
  }
  {
    const h = harness(); await start(h)
    let finish; h.ocr(() => new Promise(resolve => { finish = resolve }))
    const pending = h.service.processExcerpt(h.main, h.add('closing'))
    await Promise.resolve(); await Promise.resolve(); h.service.close(h.main, 'study'); finish()
    assert.equal((await pending).skipped, 'context-changed')
    assert.equal(h.calls.filter(c => c[0] === 'convert').length, 0)
    h.service.connect(h.main); assert.equal(h.service.state(h.main).activeProject, null)
  }
  {
    const source = fs.readFileSync(resolveRuntimePath('main.js'), 'utf8'), calls = []
    const h = harness(), instance = h.main
    h.deps.collectionMode = () => 'research'
    await start(h)
    const receiver = h.add('native-receiver', '归类'); receiver.acceptType = '命题'
    await h.command('setReceiver', { noteId: receiver.noteId })
    const runtime = {
      close: (...args) => { calls.push(['close', ...args]); return h.service.close(...args) },
      connect: (...args) => { calls.push(['connect', ...args]); return h.service.connect(...args) },
    }
    const context = vm.createContext({ self: instance,
      KnowledgeBaseResearchCore: { getRuntime: () => runtime },
      KnowledgeBaseTitleRename: { clear: owner => calls.push(['clear', owner]) },
      KnowledgeBaseUtils: { addErrorLog(e) { throw e } }, JSB: { log() {} },
    })
    const instanceMarker = source.indexOf('/*=== 实例成员（Instance members）===')
    const classMarker = source.indexOf('/*=== 类成员（Class members）===', instanceMarker)
    const objectStart = source.indexOf('{', instanceMarker), objectEnd = source.lastIndexOf('  },', classMarker)
    assert(instanceMarker >= 0 && classMarker > instanceMarker && objectEnd > objectStart)
    const actualObject = source.slice(objectStart, objectEnd + 3)
    // Evaluate the entire callback object: JavaScript's last-key-wins behavior
    // must be exercised, rather than extracting the first matching callback.
    const callbacks = vm.runInContext('(' + actualObject + ')', context)
    callbacks.notebookWillClose('study')
    assert.equal(h.service.state(instance).sceneActive, false)
    assert.equal(h.service.state(instance).receiver.active, false)
    assert.equal(h.service.state(instance).activeProject, null)
    callbacks.notebookWillOpen('study')
    assert.equal(h.service.state(instance).sceneActive, true, 'The actual native open callback must reconnect the closed Core session')
    assert.equal(h.service.state(instance).receiver.active, false, 'Opening cannot resume collection implicitly')
    assert.equal(h.service.state(instance).activeProject, null, 'Opening cannot restart a project implicitly')
    assert.equal(instance.readingCollectionStopped, true)
    assert.deepEqual(calls.map(row => row[0]), ['clear', 'close', 'clear', 'connect'])
    await h.command('registerProject', { anchorNoteId: 'P', title: 'Reopened project' })
    assert.equal(h.service.state(instance).projects[0].title, 'Reopened project')
    callbacks.notebookWillClose('study'); callbacks.notebookWillOpen('other-study')
    h.windows.get(instance.window).notebookId = 'other-study'
    const other = h.service.state(instance)
    assert.equal(other.sceneActive, true); assert.equal(other.notebookId, 'other-study')
    assert.equal(other.receiver, null); assert.equal(other.activeProject, null)
    const lifecycles = ['sceneWillConnect', 'sceneDidDisconnect', 'sceneWillResignActive', 'sceneDidBecomeActive', 'notebookWillOpen', 'notebookWillClose', 'documentDidOpen', 'documentWillClose']
    for (const name of lifecycles) {
      const matches = actualObject.match(new RegExp('^    ' + name + ': function\\s*\\(', 'gm')) || []
      assert.equal(matches.length, 1, name + ' must be defined once in the native callback object')
    }
    const a = source.indexOf('    onPopupMenuOnNote:'), b = source.indexOf('处理来自其他插件的通信消息', a)
    assert.doesNotMatch(source.slice(a,b), /commitReadingFollowTarget|scheduleUntitledReadingFollowTarget/, 'Ordinary selection cannot activate or replace receiver')
  }
  {
    const calls = [], coreSource = fs.readFileSync(resolveRuntimePath('KnowledgeBaseResearchCore.js'), 'utf8')
    let scene = 'broad'
    const context = vm.createContext({ console: {log() {}}, module: {exports:{}}, capture: deps => deps,
      KnowledgeBaseTemplate: { getReadingScene: () => scene }, KnowledgeBaseConfig: { config: { excerptOCRMode: 2, readingFollowMode: true } },
      Application: { sharedInstance: () => ({}) } })
    vm.runInContext(coreSource.replace('runtime = create({', 'runtime = capture({'), context)
    const deps = context.module.exports.getRuntime(), valid = () => false
    const instance = { applyOCRToTitleWithMode: (...args) => calls.push(['markdown', ...args]), applyQuickReadingOCRToTitle: (...args) => calls.push(['plain', ...args]) }
    deps.ocr(instance, {noteId:'fixture'}, { researchScene:false, valid })
    assert.equal(calls[0][0], 'markdown'); assert.equal(calls[0][2], 2); assert.equal(calls[0][3].valid, valid)
    context.KnowledgeBaseConfig.config.excerptOCRMode = 1; deps.ocr(instance, {}, {valid})
    assert.equal(calls[1][0], 'plain'); assert.equal(calls[1][2].skipIndex, true)
    scene = 'intensive'; assert.equal(deps.collectionMode(instance), 'intensive')
    scene = ''; instance.readingCollectionStopped = true; assert.equal(deps.collectionMode(instance), '')
    instance.readingCollectionStopped = false; assert.equal(deps.collectionMode(instance), 'broad')
  }
  {
    const main = fs.readFileSync(resolveRuntimePath('main.js'), 'utf8')
    const a = main.indexOf('  MNKnowledgeBaseClass.prototype.toggleReadingFollowMode = '), b = main.indexOf('  MNKnowledgeBaseClass.prototype.demoModeToggledInternal', a)
    let state = {sceneActive:true,collectionMode:'broad',notebookId:'study',receiver:{noteId:'old',title:'紧算子',type:'命题',active:false,available:true}}
    const commands = [], owner = {window:{},getSelectedNotes:()=>[{noteId:'selected'}]}, choices = [2,1]
    const context = vm.createContext({KnowledgeBaseTemplate:{getReadingScene:()=> 'broad'}, KnowledgeBaseConfig:{config:{}},
      KnowledgeBaseResearchCore:{getRuntime:()=>({state:()=>state,dispatch:(_,request)=>commands.push(request)})},
      MNUtil:{currentWindow:owner.window,currentNotebookId:'study',userSelect:async(title,detail,actions)=>{assert.match(detail,/等待手动恢复/);assert.deepEqual(Array.from(actions),['将选中卡片设为接收目标','恢复上次接收目标']);return choices.shift()}}})
    const menu = vm.runInContext('('+main.slice(main.indexOf(' = ',a)+3,b).trim()+')',context)
    await menu.call(owner); await menu.call(owner)
    assert.deepEqual(commands.map(c=>[c.command,c.payload.noteId]),[['setReceiver','old'],['setReceiver','selected']])
  }
  console.log('Collection lifecycle: Inbox fallback, matching, explicit restore, scene changes, queued OCR, close/reopen and native selectors passed')
}
run().catch(error => { console.error(error); process.exitCode = 1 })
