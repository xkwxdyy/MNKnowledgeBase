'use strict'
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const api = require(resolveRuntimePath('KnowledgeBaseResearchCore.js'))
function harness(saved) {
  const calls = [], notes = new Map(), windows = new Map(), categories = new Map()
  const main = { window: {} }, other = { window: {} }
  windows.set(main.window, { notebookId: 'study', active: true })
  windows.set(other.window, { notebookId: 'study', active: true })
  let persisted = saved, ocrHook, makeHook, assertHook, sequence = 0
  function add(id, type = '命题', parent) {
    const note = { noteId: id, notebookId: 'study', noteTitle: id, type, parentNote: parent, childNotes: [], colorIndex: type === '定义' ? 2 : 10 }
    if (parent) parent.childNotes.push(note)
    notes.set(id, note); return note
  }
  const deps = {
    load: () => persisted,
    save: data => { persisted = data },
    notebookId: instance => windows.get(instance.window).notebookId,
    isCurrentWindow: () => true,
    sceneActive: instance => windows.get(instance.window).active,
    getNote: id => notes.get(id),
    noteNotebookId: n => n.notebookId,
    title: n => n.noteTitle,
    isClassification: n => n.type === '归类',
    classificationType: n => n.acceptType,
    cardType: n => n.type,
    groupId: n => n.groupNoteId,
    excerptType: (_, n) => { calls.push(['type', n.noteId]); const type = n.tag || n.type; delete n.tag; return type },
    classification: (anchor, type) => {
      const key = anchor.noteId + ':' + type
      if (!categories.has(key)) { const n = add('cat-' + ++sequence, '归类', anchor); n.acceptType = type; categories.set(key, n); calls.push(['create', anchor.noteId, type]) }
      return categories.get(key)
    },
    move: (n, parent) => { if (n.parentNote) n.parentNote.childNotes = n.parentNote.childNotes.filter(i => i !== n); n.parentNote = parent; parent.childNotes.push(n); calls.push(['move', n.noteId, parent.noteId]) },
    ocr: async (_, n) => { calls.push(['ocr', n.noteId]); if (ocrHook) await ocrHook(n) },
    convert: n => { const converted = { ...n, noteId: n.noteId + '-converted', converted: true }; notes.set(converted.noteId, converted); calls.push(['convert', n.noteId]); return converted },
    syncIndex: (a, b) => calls.push(['index', a.noteId, b.noteId]),
    refresh: n => calls.push(['refresh', n.noteId]),
    makeCard: (n, type, valid) => { if (!valid()) throw Error('context-changed'); calls.push(['make', n.noteId, type]); if (makeHook) return makeHook(n); n.fields = true; return { note: n, pending: false } },
    assertCard: (n, type) => { if (assertHook) assertHook(n, type) },
    addTemplate: async (n, payload) => { const first = add('template-first', '归类', n.parentNote); first.acceptType = '命题'; const last = add('template-last', '归类', first); last.acceptType = '定义'; return last },
    log: error => calls.push(['error', error.message]),
  }
  const service = api.create(deps)
  let request = 0
  const command = async (name, payload = {}, instance = main, notebookId = 'study') => {
    const dispatch = payload => service.dispatch(instance, { version: 1, requestId: String(++request), command: name, notebookId, payload })
    const result = await dispatch(payload)
    return result.requiresOCRMode ? dispatch({ ...payload, receiverChoiceId: result.receiverChoiceId, ocrMode: 2 }) : result
  }
  return { service, command, add, notes, calls, main, other, windows, deps, saved: () => persisted, ocr: fn => { ocrHook = fn }, make: fn => { makeHook = fn }, assertCard: fn => { assertHook = fn } }
}
async function start(h, id = 'P', instance = h.main) {
  const anchor = h.notes.get(id) || h.add(id)
  await h.command('registerProject', { anchorNoteId: id, title: '课题' + id }, instance)
  await h.command('startProject', { projectId: id }, instance)
  return anchor
}
async function tests() {
  // Exercise the production layout callback: disabled scene addons may receive no toolbar query.
  {
    const h = harness(); await start(h)
    const receiver = h.add('layout-receiver', '归类'); receiver.acceptType = '命题'
    await h.command('setReceiver', {noteId: receiver.noteId})
    let finish; h.ocr(() => new Promise(resolve => { finish = resolve }))
    const pending = h.service.processExcerpt(h.main, h.add('layout-pending'))
    await Promise.resolve(); await Promise.resolve()
    const main = fs.readFileSync(resolveRuntimePath('main.js'), 'utf8')
    const body = main.match(/controllerWillLayoutSubviews: function\(controller\) \{([\s\S]*?)\n    \},/)
    assert.ok(body, 'production layout callback must be extracted')
    const layout = vm.runInNewContext('(function(controller){' + body[1] + '})', {
      self: h.main, MNUtil: {}, KnowledgeBaseMergeHistory: {schedule() {}},
      KnowledgeBaseResearchCore: {getRuntime: () => h.service},
    })
    h.windows.get(h.main.window).active = false; layout({})
    h.windows.get(h.main.window).active = true; layout({})
    assert.equal(h.service.state(h.main).receiver.active, false, 'scene exit must stop receiving even when no command queried the disabled addon')
    finish(); assert.equal((await pending).skipped, 'context-changed')
    assert.equal(h.calls.some(call => call[0] === 'convert' || call[0] === 'make'), false)
  }
  {
    const h = harness(), entries = [], previous = global.MNUtil
    global.MNUtil = { log: entry => entries.push(entry) }
    try {
      h.deps.refresh = () => false
      await h.service.processExcerpt(h.main, h.add('presentation-not-confirmed'))
      assert.equal(entries.filter(e => e.message === 'excerpt.finished').at(-1).detail.ok, false)
    } finally { if (previous === undefined) delete global.MNUtil; else global.MNUtil = previous }
  }
  {
    const h = harness(), original = h.add('no-conversion-result')
    h.deps.convert = () => undefined
    await assert.rejects(h.service.processExcerpt(h.main, original), /excerpt-conversion-failed/)
    assert.equal(h.calls.some(c => ['index', 'make', 'refresh'].includes(c[0])), false, 'Failed conversion must not continue against the stale backing source')
  }
  // Execute real parent-link maintenance for an unformatted project, including JSB swallowing errors.
  {
    const fixtureSource = fs.readFileSync(path.join(__dirname, 'definition-related-links-regression.js'), 'utf8')
    const fixtureContext = { require, module: { exports: {} }, __dirname, console }
    vm.createContext(fixtureContext)
    vm.runInContext(fixtureSource.replace(/\nrun\(\);\nconsole\.log\('definition related links regression ok'\);\s*$/, '') + '\nthis.Support = { KBT, FakeNote, addField, notesById }', fixtureContext)
    const { KBT: T, FakeNote: BaseNote, addField, notesById } = fixtureContext.Support
    const calls = [], saved = new Map(), win = {}, instance = { window: win, getReadingAutoTypeFromNote: () => '定义', applyQuickReadingOCRToTitle: async () => true }
    let sequence = 0, undoMode = 'normal', delayed, cloneFailure = false
    function add(title, type) {
      const n = new BaseNote(title, type)
      Object.defineProperty(n, 'title', { get: () => n.noteTitle, set: value => { n.noteTitle = value }, configurable: true })
      n.note = n; n.notebookId = 'study'
      n.addChild = child => { if (child.parentNote) child.parentNote.childNotes = child.parentNote.childNotes.filter(x => x !== child); child.parentNote = n; n.childNotes.push(child) }
      n.clone = () => { if (cloneFailure) throw Error('fixture-copy-failed'); const copy = add(n.noteTitle, n._type); copy.comments = n.comments.map(c => ({ ...c })); calls.push(['clone', n.noteId]); return copy }
      n.mergeInto = target => { target.comments.push(...n.comments); n.groupNoteId = target.noteId }
      return n
    }
    const categoryTemplate = add('归类模板', '归类'), relationTemplate = add('关系字段模板', '')
    for (const f of ['所属', '相关思考', '包含']) addField(categoryTemplate, f)
    addField(relationTemplate, '相关链接')
    relationTemplate.appendMarkdownComment('Template example must not enter a project')
    const context = { module: { exports: {} }, console, KnowledgeBaseUtils: { addErrorLog() {} }, KnowledgeBaseTemplate: T, KnowledgeBaseConfig: { config: {} },
      MNUtil: { currentWindow: win, currentNotebookId: 'study', log() {} },
      Application: { sharedInstance: () => ({ studyController: () => ({ notebookController: { notebookId: 'study' } }) }) },
      NSUserDefaults: { standardUserDefaults: () => ({ objectForKey: k => saved.get(k), setObjectForKey: (v, k) => saved.set(k, v) }) },
      MNNote: { new: n => typeof n === 'object' ? n : notesById.get(String(n).toUpperCase()), clone: id => context.MNNote.new(id).clone(false) },
      KnowledgeBaseIndexer: { addToIncrementalIndex: n => calls.push(['index', n.noteId]) },
    }
    vm.createContext(context)
    const utils = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8')
    const a = utils.indexOf('  static createClassificationNoteAsChildNote('), b = utils.indexOf('\n  static getDefaultClassificationTitleContent(', a)
    vm.runInContext('this.Creator = class {' + utils.slice(a, b) + '}', context)
    Object.assign(T, {
      types: { 归类: { templateNoteId: categoryTemplate.noteId } }, getReadingScene: () => 'research',
      requireConfiguredReference: id => id, getConfiguredReference: () => relationTemplate.noteId,
      requireMakeCardTemplate: id => { const n = context.MNNote.new(id); if (!n) throw Error('KB_TEMPLATE_MISSING'); return n },
      createClassificationNoteAsChildNote: context.Creator.createClassificationNoteAsChildNote,
      parseNoteTitle: n => ({ type: n && n._type === '归类' ? (n.noteTitle.match(/相关(.+)$/) || [])[1] || '归类' : n && n._type, content: n && n.noteTitle }),
      toNoExcerptVersion: n => n, presentOCRResult: async () => true, refreshNoteLocally: n => calls.push(['refresh', n.noteId]),
      runUndoGroupingWithoutGlobalDBRefresh: fn => { if (undoMode === 'defer') { delayed = fn; return } try { fn(); if (undoMode === 'duplicate') fn() } catch (_) {} },
    })
    vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseResearchCore.js'), 'utf8'), context)
    const core = context.module.exports.getRuntime()
    const command = (command, payload) => core.dispatch(instance, { version: 1, requestId: 'c-' + ++sequence, command, notebookId: 'study', payload })
    async function project(anchor) { await command('registerProject', { anchorNoteId: anchor.noteId }); await command('startProject', { projectId: anchor.noteId }) }
    const anchor = add('普通课题入口', '命题'); anchor.appendMarkdownComment('Keep original project content')
    const broken = add('“普通课题入口”相关定义', '归类'); anchor.addChild(broken)
    for (const f of ['所属', '相关思考', '包含']) addField(broken, f)
    assert.throws(() => T.linkParentNote(broken), /相关链接/, 'The real shared linker reproduces the missing-field failure')
    await project(anchor)
    const excerpt = add('定义摘录', '定义'), result = await core.processExcerpt(instance, excerpt)
    assert.equal(result.targetNoteId, broken.noteId, 'Reuse the category left by a failed Native callback')
    assert.equal(excerpt.parentNote, broken); assert.equal(anchor.childNotes.length, 1)
    assert.equal(T.hasNoteLinkInField(broken, '所属', anchor.noteId), true)
    assert.equal(T.hasNoteLinkInField(anchor, '相关链接', broken.noteId), true)
    assert.equal(anchor.comments[0].text, 'Keep original project content')
    assert.equal(anchor.comments.some(c => String(c.text).includes('Template example')), false)
    const cloneCount = calls.filter(c => c[0] === 'clone').length
    await core.processExcerpt(instance, add('后续定义', '定义'))
    assert.equal(calls.filter(c => c[0] === 'clone').length, cloneCount, 'Healthy routing must not clone another header or category')
    for (const kind of ['命题', '归类']) {
      const n = add('新课题' + kind, kind); await project(n); undoMode = 'duplicate'
      const x = await core.processExcerpt(instance, add('新摘录' + kind, '定义'))
      assert.ok(x.targetNoteId); assert.equal(n.childNotes.length, 1)
      assert.ok(T.findFieldObjectByNormalizedName(n, kind === '归类' ? '包含' : '相关链接'))
    }
    undoMode = 'normal'; cloneFailure = true
    const failed = add('失败课题', '命题'); await project(failed)
    await assert.rejects(core.processExcerpt(instance, add('失败摘录', '定义')), /fixture-copy-failed/)
    assert.equal(failed.childNotes.length, 0); cloneFailure = false
    await command('stopProject', {})
    const savedConverter = T.toNoExcerptVersion
    T.toNoExcerptVersion = () => { throw Error('native-conversion-failed') }
    const beforeFailure = calls.length
    await assert.rejects(core.processExcerpt(instance, add('原生转换失败', '定义')), /excerpt-conversion-failed|native-conversion-failed/)
    assert.equal(calls.slice(beforeFailure).some(c => c[0] === 'index'), false)
    T.toNoExcerptVersion = savedConverter
    undoMode = 'defer'; const deferred = add('延后课题', '命题'); await project(deferred)
    await assert.rejects(core.processExcerpt(instance, add('延后摘录', '定义')), /classification-create-failed/)
    delayed(); assert.equal(deferred.childNotes.length, 0); assert.equal(deferred.comments.length, 0)
  }
  for (const mode of ['research', 'intensive']) {
    const h = harness(), parent = h.add('parent'), receiver = h.add('receiver', '归类');
    receiver.acceptType = '命题'; h.deps.collectionMode = () => mode;
    await h.command('setReceiver', {noteId: receiver.noteId});
    const before = h.service.state(h.main).receiver;
    h.deps.addTemplate = () => { throw Error('shortcut must not prompt for a title') };
    h.deps.createRequiredKnowledge = n => { assert.equal(n, parent); return h.add('required', '归类', n) };
    const result = await h.command('createRequiredKnowledge', {noteId: parent.noteId});
    assert.equal(result.noteId, 'required'); assert.deepEqual(result.receiver, before);
    assert.deepEqual(h.calls, []);
    h.deps.createRequiredKnowledge = () => { throw Error('missing-template') };
    await assert.rejects(h.command('createRequiredKnowledge', {noteId: parent.noteId}), /missing-template/);
    h.deps.createRequiredKnowledge = () => null;
    await assert.rejects(h.command('createRequiredKnowledge', {noteId: parent.noteId}), /classification-create-failed/);
    h.deps.isCurrentWindow = () => false;
    h.deps.createRequiredKnowledge = () => { throw Error('must not write after switching windows') };
    await assert.rejects(h.command('createRequiredKnowledge', {noteId: parent.noteId}), /context-changed|window|research-scene-inactive/);
  }

  {
    const source = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8'), entries = []
    const start = source.indexOf('  static _logMakeCardPerf('), end = source.indexOf('  static _beginMakeCardPerf(', start)
    assert.ok(start >= 0 && end > start)
    const context = { MNUtil: { log: entry => entries.push(entry) } }
    vm.createContext(context)
    vm.runInContext('class Perf { static _shouldLogMakeCardPerf() { return false }\n' + source.slice(start, end) + '\n}; this.Perf = Perf', context)
    context.Perf._logMakeCardPerf({ message: '制卡开始: makeNote', detail: { action: 'makeNote', traceId: 'trace-1', addToReview: false, noteTitle: 'PRIVATE_TITLE', noteId: 'PRIVATE_ID', body: 'PRIVATE_BODY' } })
    context.Perf._logMakeCardPerf({ message: '制卡阶段耗时: index', detail: { step: 'index', durationMs: 555, slow: true } }, { slow: true })
    context.Perf._logMakeCardPerf({ message: '制卡完成: makeNote', detail: { status: 'failed', totalDurationMs: 556 } })
    assert.equal(entries.length, 3)
    assert.ok(entries.every(item => item.source === 'MN KnowledgeBase:cardMaking'))
    assert.equal(entries[1].level, 'WARN'); assert.equal(entries[2].level, 'ERROR')
    assert.equal(entries[0].detail.addToReview, false)
    assert.equal(JSON.stringify(entries).includes('PRIVATE_'), false)
    context.MNUtil.log = () => { throw Error('sink-unavailable') }
    assert.doesNotThrow(() => context.Perf._logMakeCardPerf({ message: '制卡开始: makeNote' }))
  }
  {
    const h = harness(), receiver = h.add('proposition', '命题')
    const state = await h.command('setReceiver', { noteId: receiver.noteId })
    assert.equal(state.receiver.kind, 'proposition')
    h.deps.beginDefinition = () => { throw Error('Proposition collection must only OCR and convert') }
    h.assertCard(() => { throw Error('Proposition collection must not need a makeCard template') })
    for (const type of ['命题', '定义', '例子', '反例', '约定', '']) {
      const n = h.add('excerpt-' + (type || 'untyped'), type)
      const result = await h.service.processExcerpt(h.main, n)
      assert.equal(result.route, 'receiver', type)
      assert.equal(result.targetNoteId, receiver.noteId)
      assert.equal(result.madeCard, false); assert.equal(result.cardPending, false)
      assert.equal(result.addedToReview, false)
      assert.equal(h.notes.get(result.noteId).parentNote, receiver)
      assert.deepEqual(h.calls.filter(c => c[1] === n.noteId).map(c => c[0]), ['type', 'move', 'ocr', 'convert', 'index'])
    }
    assert.equal(h.calls.filter(c => c[0] === 'make' || c[0] === 'create').length, 0)
    await start(h, 'other-project')
    assert.equal((await h.service.processExcerpt(h.main, h.add('after-switch'))).targetNoteId, receiver.noteId)
    const restarted = api.create(h.deps)
    assert.equal(restarted.state(h.main).receiver.kind, 'proposition')
    assert.equal(restarted.state(h.main).receiver.active, false)
    await h.command('stopReceiver')
    assert.equal((await h.service.processExcerpt(h.main, h.add('after-stop'))).route, 'project')
    await h.command('setReceiver', { noteId: receiver.noteId }); h.service.close(h.main, 'study')
    assert.equal(h.service.state(h.main).receiver.active, false)
  }
  {
    const h = harness(), receiver = h.add('proposition', '命题')
    await h.command('setReceiver', { noteId: receiver.noteId })
    let finish; h.ocr(() => new Promise(resolve => { finish = resolve }))
    const first = h.service.processExcerpt(h.main, h.add('waiting'))
    const second = h.service.processExcerpt(h.main, h.add('queued'))
    await Promise.resolve(); await Promise.resolve()
    receiver.type = '定义'; finish()
    assert.equal((await first).skipped, 'context-changed')
    assert.equal((await second).skipped, 'context-changed')
    assert.equal(h.service.state(h.main).receiver.active, false)
    assert.equal(h.calls.filter(c => c[0] === 'convert').length, 0)
  }
  assert.equal(api.sceneSnapshot({ allowed: true, config: { scene: 'research' } }), true)
  assert.equal(api.sceneSnapshot({ allowed: false, config: { scene: 'research' } }), false)
  assert.equal(api.sceneSnapshot({ allowed: '0', config: { scene: 'research' } }), false)
  assert.equal(api.sceneSnapshot({ allowed: true, config: { scene: 'reading' } }), false)
  assert.equal(api.sceneSnapshot({ config: { scene: 'research' } }), false)
  assert.equal(api.sceneSnapshot({ allowed: true, config: '{"scene":"research"}' }), true)
  assert.equal(api.sceneSnapshot('broken'), false)
  {
    const h = harness(), anchor = await start(h), first = h.add('E1')
    let result = await h.service.processExcerpt(h.main, first)
    assert.equal(result.route, 'project'); assert.equal(result.noteId, 'E1-converted'); assert.equal(result.madeCard, false)
    assert.equal(h.notes.get(result.noteId).parentNote.parentNote, anchor)
    assert.equal(h.calls.filter(c => c[0] === 'make').length, 0)
    await h.service.processExcerpt(h.main, h.add('E2'))
    assert.equal(h.calls.filter(c => c[0] === 'create').length, 1, 'Reuse existing type category')
    assert.equal(h.service.state(h.main).projects[0].projectId, 'P')
    assert.equal(h.service.state(h.main).activeProject.anchorNoteId, 'P')
    const restarted = api.create(h.deps)
    assert.equal(restarted.state(h.main).projects.length, 1)
    assert.equal(restarted.state(h.main).activeProject, null, 'Restart does not start routing')
  }
  {
    const h = harness(), anchor = await start(h), receiver = h.add('R', '归类', anchor)
    receiver.acceptType = '定义'
    await h.command('setReceiver', { noteId: 'R' })
    await start(h, 'Q')
    const same = await h.service.processExcerpt(h.main, h.add('D', '定义'))
    assert.equal(same.route, 'receiver'); assert.equal(same.targetNoteId, 'R'); assert.equal(same.madeCard, true)
    assert.equal(same.addedToReview, false); assert.equal(h.notes.get(same.noteId).parentNote, receiver)
    const other = await h.service.processExcerpt(h.main, h.add('L', '命题'))
    assert.equal(other.route, 'project'); assert.equal(h.notes.get(other.noteId).parentNote.parentNote.noteId, 'Q')
    assert.equal(h.service.state(h.main).receiver.noteId, 'R'); assert.equal(h.service.state(h.main).receiver.active, true)
    const restarted = api.create(h.deps)
    assert.equal(restarted.state(h.main).receiver.noteId, 'R'); assert.equal(restarted.state(h.main).receiver.active, false)
    await h.command('stopReceiver'); assert.equal(h.service.state(h.main).receiver.active, false)
    await h.command('setReceiver', { noteId: 'R' }); h.service.close(h.main, 'study')
    assert.equal(h.service.state(h.main).receiver.active, false); assert.equal(h.service.state(h.main).activeProject, null)
  }
  {
    const h = harness(), originalParent = h.add('original'), excerpt = h.add('E', '命题', originalParent)
    const result = await h.service.processExcerpt(h.main, excerpt)
    assert.equal(result.route, 'in-place'); assert.equal(h.notes.get(result.noteId).parentNote, originalParent)
    assert.equal(h.calls.filter(c => c[0] === 'ocr').length, 1)
    assert.equal(h.calls.filter(c => c[0] === 'make' || c[0] === 'move').length, 0)
    const r = h.add('R', '归类'); r.acceptType = '命题'
    await h.command('setReceiver', { noteId: 'R' })
    const explicit = await h.service.processExcerpt(h.main, h.add('E2'))
    assert.equal(explicit.route, 'receiver', 'Receiver works with no started project')
  }
  {
    const h = harness(); await start(h)
    h.windows.get(h.main.window).active = false
    assert.equal((await h.service.processExcerpt(h.main, h.add('E'))).handled, false)
    await assert.rejects(h.command('setReceiver', { noteId: 'P' }), /research-scene-inactive/)
    assert.equal((await h.command('getState')).sceneActive, false)
    assert.equal(h.calls.length, 0)
  }
  {
    const h = harness(); await start(h); const n = h.add('E'); n.tag = '约定'
    const result = await h.service.processExcerpt(h.main, n)
    assert.equal(result.noteType, '约定'); assert.equal(h.calls.filter(c => c[0] === 'type').length, 1)
    assert.equal(h.notes.get(result.noteId).parentNote.acceptType, '约定')
    assert.equal((await h.service.processExcerpt(h.main, n)).duplicate, true)
    assert.equal((await h.service.processExcerpt(h.main, h.notes.get(result.noteId))).duplicate, true)
    assert.equal(h.calls.filter(c => c[0] === 'ocr').length, 1)
  }
  {
    const h = harness(); await start(h)
    assert.equal(h.service.state(h.other).activeProject, null, 'State is window scoped')
    await assert.rejects(h.command('startProject', { projectId: 'P' }, h.main, 'different'), /different-notebook/)
    const foreign = h.add('foreign'); foreign.notebookId = 'other'
    await assert.rejects(h.command('registerProject', { anchorNoteId: 'foreign' }), /different-notebook/)
    h.add('unsupported', '作者')
    await assert.rejects(h.command('setReceiver', { noteId: 'unsupported' }), /receiver-must-be-classification-or-proposition/)
    await assert.rejects(h.command('registerProject', { anchorNoteId: '__proto__' }), /invalid-id/)
    assert.equal((await h.service.processExcerpt(h.main, foreign)).skipped, 'different-notebook')
  }
  {
    const h = harness(), anchor = await start(h), r = h.add('R', '归类'); r.acceptType = '命题'
    await h.command('setReceiver', { noteId: 'R' })
    let finish; const waiting = new Promise(resolve => { finish = resolve }); h.ocr(() => waiting)
    const first = h.service.processExcerpt(h.main, h.add('E1')), second = h.service.processExcerpt(h.main, h.add('E2'))
    await Promise.resolve(); await h.command('stopReceiver'); finish();
    assert.equal((await first).skipped, 'context-changed'); assert.equal((await second).skipped, 'context-changed')
    assert.equal(h.calls.filter(c => c[0] === 'convert' || c[0] === 'make').length, 0)
    assert.ok(anchor)
  }
  {
    const h = harness(); await start(h)
    let finish; const waiting = new Promise(resolve => { finish = resolve }); h.ocr(() => waiting)
    const first = h.service.processExcerpt(h.main, h.add('E1')), queued = h.service.processExcerpt(h.main, h.add('E2'))
    await Promise.resolve(); await start(h, 'Q'); finish()
    assert.equal((await first).skipped, 'context-changed'); assert.equal((await queued).skipped, 'context-changed')
    assert.equal(h.calls.filter(c => c[0] === 'create' && c[1] === 'Q').length, 0, 'Queued excerpt must not adopt a later project')
  }
  {
    const h = harness(); await start(h); const r = h.add('R', '归类'); r.acceptType = '命题'; await h.command('setReceiver', { noteId: 'R' })
    let finish; const waiting = new Promise(resolve => { finish = resolve }); h.ocr(() => waiting)
    const first = h.service.processExcerpt(h.main, h.add('E1')); await Promise.resolve(); await start(h, 'Q'); finish()
    assert.equal((await first).route, 'receiver', 'Project switch does not cancel independent receiver')
  }
  {
    const h = harness(); await start(h); let fail = true
    h.ocr(async () => { if (fail) { fail = false; throw Error('offline') } })
    await assert.rejects(h.service.processExcerpt(h.main, h.add('E1')), /offline/)
    assert.equal((await h.service.processExcerpt(h.main, h.add('E2'))).route, 'project')
    const r = h.add('R', '归类'); r.acceptType = '命题'; await h.command('setReceiver', { noteId: 'R' })
    h.assertCard(() => { throw Error('KB_TEMPLATE_MISSING') })
    const e = h.add('E3')
    await assert.rejects(h.service.processExcerpt(h.main, e), /KB_TEMPLATE_MISSING/)
    assert.equal(e.parentNote, undefined, 'No move or conversion after missing-template preflight')
    await assert.rejects(h.command('makeCard', { noteId: 'E3' }), /KB_TEMPLATE_MISSING/)
    assert.equal(h.notes.has('E3-converted'), false)
  }
  {
    const h = harness(); const n = h.add('manual'), parent = h.add('parent'); n.parentNote = parent
    h.make(n => ({ note: n, pending: true }))
    const result = await h.command('makeCard', { noteId: 'manual' })
    assert.equal(result.noteId, 'manual-converted'); assert.equal(result.cardPending, true); assert.equal(result.addedToReview, false)
    assert.equal(h.notes.get(result.noteId).parentNote, parent)
    const template = await h.command('addTemplate', { noteId: 'manual', receive: true })
    assert.equal(template.noteId, 'template-last'); assert.equal(template.receiver, null, 'AddTemplate must never activate receiving, including legacy receive payloads')
  }
  {
    const h = harness(); await start(h); const definition = h.add('D', '定义'); let finished = 0, retargeted = 0
    h.deps.beginDefinition = () => ({ token: 'definition' }); h.deps.finishDefinition = () => { finished++ }
    const previousSync = h.deps.syncIndex; h.deps.syncIndex = (a,b) => { retargeted++; previousSync(a,b) }
    const result = await h.service.processExcerpt(h.main, definition)
    assert.equal(result.route, 'project'); assert.equal(finished, 1); assert.equal(retargeted, 1)
    assert.equal(h.calls.filter(c => c[0] === 'ocr').length, 0, 'Do not repeat synchronous OCR when definition pipeline owns it')
  }
  {
    const h = harness(), original = h.add('cancel-source'), receiver = h.add('keep-receiver', '归类')
    receiver.acceptType = '命题'
    await h.command('setReceiver', { noteId: receiver.noteId })
    const before = JSON.stringify(h.service.state(h.main).receiver)
    h.deps.addTemplate = async () => undefined
    const result = await h.command('addTemplate', { noteId: original.noteId, receive: true })
    assert.equal(result.cancelled, true)
    assert.equal(JSON.stringify(h.service.state(h.main).receiver), before, 'view/cancel keeps the receiver unchanged')
    assert.equal(h.calls.filter(c => c[0] === 'error' || c[0] === 'move' || c[0] === 'make').length, 0)
  }
  // Exercise the native adapter and the actual makeCard body; saved rough policy must not bypass full fields.
  {
    const source = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8')
    const begin = source.indexOf('  static makeCard(note, addToReview = true, reviewEverytime = true, options = {}) {')
    const end = source.indexOf('\n  /**', begin)
    const actualMake = source.slice(begin, end)
    const calls = [], notes = new Map(), storage = new Map(), reviewed = new Set(), win = {}, instance = { window: win }
    const context = { console, module: { exports: {} }, KnowledgeBaseConfig: { config: { readingFollowMode: true } },
      Application: { sharedInstance: () => ({ studyController: () => ({ notebookController: { notebookId: 'study' }, isNoteInReview: id => reviewed.has(id) }) }), immersiveTemplateForAddon: () => ({ allowed: true, config: { scene: 'research' } }) },
      MNUtil: { currentWindow: win, currentNotebookId: 'study', postNotification: (name, info) => calls.push(['response', name, info]) },
      NSUserDefaults: { standardUserDefaults: () => ({ objectForKey: k => storage.get(k), setObjectForKey: (v,k) => storage.set(k,v) }) },
      MNNote: { new: id => typeof id === 'object' ? id : notes.get(id) },
      Database: { sharedInstance: () => ({getNoteById: id => notes.get(id)}) },
      NSNotificationCenter: { defaultCenter: () => ({postNotificationNameObjectUserInfo: (_,c,info) => reviewed.add(info.note.noteId)}) },
      IntermediateKnowledgeIndexer: { upsertIncrementalIndexEntry: () => ({ success: true }) },
      KnowledgeBaseUtils: { addErrorLog: error => { throw error } },
    }
    vm.createContext(context)
    const refreshStart = source.indexOf('  static refreshNote(note) {')
    const refreshEnd = source.indexOf('\n  /**', refreshStart)
    assert(refreshStart > 0 && refreshEnd > refreshStart)
    const policyStart = source.indexOf('  static getMakeCardReviewPolicy(requested) {')
    const policyEnd = source.indexOf('  /** Recursive review', policyStart)
    const enqueueStart = source.indexOf('  static enqueueMakeCardReview(note,', policyEnd)
    const enqueueEnd = source.indexOf('  static getConfiguredReference', enqueueStart)
    assert(policyStart > 0 && policyEnd > policyStart && enqueueStart > policyEnd && enqueueEnd > enqueueStart)
    vm.runInContext('class Template {' + source.slice(policyStart, policyEnd) + source.slice(enqueueStart, enqueueEnd) +
      actualMake + source.slice(refreshStart, refreshEnd) +
      '}\nthis.KnowledgeBaseTemplate = Template', context)
    const T = context.KnowledgeBaseTemplate
    Object.assign(T, {
      types: { 归类: { colorIndex: 0 } }, checkExcerptShellLocation() {},
      withImportedTemplateRepair: () => ({ handled: false }), hasCompleteMakeCardFields: () => false,
      getNoteType: () => '命题', extractNoteLinkUrlsFromField: () => [],
      assertMakeCardTemplateAvailable: () => {},
      getQuickReadingMakeCardPolicy: () => ({ mode: 'rough', noteType: '命题' }),
      makeQuickReadingRoughCard: () => { throw Error('Research must not use legacy rough policy') },
      _beginMakeCardPerf: () => null, _finishMakeCardPerf: () => {}, _makeCardPerfNow: () => 0, _recordMakeCardPerf: () => {},
      isOldTemplateCard: () => false, isIntermediateKnowledge: () => false, completeIntermediateKnowledge() {}, queueIntermediateKnowledgeCompletion() {}, sanitizeNoteCommentsForMake: () => {}, renewNote: note => { calls.push(['renew']); return note; },
      mergeTemplateAndAutoMoveNoteContent: () => calls.push(['fields']), templateMergedCardMake: () => calls.push(['full']),
      addToReview: () => { throw Error('Review is forbidden') }, syncFinalMakeCardIndex: () => {}, shouldSuppressQuickReadingDefinitionIndexHUD: () => true,
      runUndoGroupingWithoutGlobalDBRefresh: block => block(), toNoExcerptVersion: n => n,
      refreshNoteLocally: () => {},
    })
    const note = { noteId: 'E', note: {}, notebookId: 'study', colorIndex: 10, focusInMindMap() {} }; notes.set('E', note)
    vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseResearchCore.js'), 'utf8'), context)
    const native = context.module.exports.getRuntime()
    const result = await native.dispatch(instance, { version: 1, requestId: 'make', command: 'makeCard', notebookId: 'study', payload: { noteId: 'E' } })
    assert.equal(result.noteId, 'E'); assert.equal(result.cardPending, false)
    assert.deepEqual(calls.filter(c => c[0] !== 'response').map(c => c[0]), ['renew', 'fields', 'full'])
    assert.equal(T.getQuickReadingMakeCardPolicy().mode, 'rough', 'Do not modify global class or saved flags')
    assert.equal(context.KnowledgeBaseConfig.config.readingFollowMode, true)
    let deferred, applying = false
    context.KnowledgeBaseDefinitionConcept = { getRuntime: () => ({
      retarget: () => {},
      deferMakeCard: (_, block) => { if (applying) return false; deferred = block; return true },
    }) }
    const pending = await native.dispatch(instance, { version: 1, requestId: 'pending', command: 'makeCard', notebookId: 'study', payload: { noteId: 'E' } })
    assert.equal(pending.cardPending, true); assert.equal(pending.noteId, 'E')
    assert.equal(calls.filter(c => c[0] === 'full').length, 1, 'Pending concept must not be reported as a completed card')
    applying = true; deferred(note)
    assert.equal(calls.filter(c => c[0] === 'full').length, 2, 'Successful concept callback performs full no-review card')
    delete context.KnowledgeBaseDefinitionConcept
    await context.module.exports.handleNotification(instance, { userInfo: { window: {}, json: '{}' } })
    assert.equal(calls.filter(c => c[0] === 'response').length, 0, 'Ignore another window envelope')
    await context.module.exports.handleNotification(instance, { userInfo: { window: win, json: JSON.stringify({ version: 1, requestId: 'state', command: 'getState', notebookId: 'study' }) } })
    const response = calls.find(c => c[0] === 'response')
    assert.equal(response[1], 'MNKBResearchResult'); assert.equal(response[2].window, win)
    assert.equal(JSON.parse(response[2].json).requestId, 'state'); assert.equal(JSON.parse(response[2].json).ok, true)
    await context.module.exports.handleNotification(instance, { userInfo: { window: win, json: JSON.stringify({ version: 1, requestId: 'wrong-study', command: 'getState', notebookId: 'different' }) } })
    const error = JSON.parse(calls.filter(c => c[0] === 'response').at(-1)[2].json)
    assert.equal(error.ok, false); assert.equal(error.error.code, 'different-notebook')
  }
  // Exercise the actual notification bridge with dictionary/method wrappers, diagnostics and error replies.
  {
    const records = new Map(), lines = [], responses = [], win = {}, instance = { window: win }
    let sendFails = false
    const context = { module: { exports: {} }, console: { log: line => lines.push(line) },
      NSUserDefaults: { standardUserDefaults: () => ({ objectForKey: k => records.get(k), setObjectForKey: (v,k) => records.set(k,v) }) },
      Application: { sharedInstance: () => ({ studyController: () => ({ notebookController: { notebookId: 'study' } }) }), immersiveTemplateForAddon: () => ({ allowed: true, config: { scene: 'research' } }) },
    }
    vm.createContext(context); vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseResearchCore.js'), 'utf8'), context)
    const core = context.module.exports, key = core.diagnosticsKey
    const logs = () => lines.map(line => typeof line === 'string' ? JSON.parse(line.slice('[MNKB ResearchCore] '.length)) : line.detail)
    assert.equal(key, 'MNKB_ResearchDiagnostics_v1'); assert.equal(core.coreRevision, '1.87.11.r2.20261107')
    assert.equal(logs()[0].stage, 'module.loaded'); assert.equal(logs()[0].hasMNUtil, false, 'Module load is visible before MNUtil exists')
    context.MNUtil = { currentWindow: win, currentNotebookId: 'study', log: line => lines.push(line), postNotification: (name, info) => { if (sendFails) throw Error('PRIVATE_BODY_SHOULD_NOT_BE_LOGGED'); responses.push({ name, info, data: JSON.parse(info.json) }) } }
    const dictionary = fields => ({ objectForKey(k) { return fields[k] } })
    const wrappedString = string => ({ toString() { return string } })
    const request = (id, command = 'getState', notebookId = 'study') => ({ version: 1, requestId: id, command, notebookId, clientVersion: '0.1.1' })
    const envelope = (json, window = win) => ({ userInfo() { return dictionary({ window, json }) } })
    await core.handleNotification(instance, envelope(wrappedString(JSON.stringify(request('native-string')))))
    assert.equal(responses.at(-1).data.requestId, 'native-string'); assert.equal(responses.at(-1).data.ok, true)
    assert.equal(responses.at(-1).data.coreRevision, '1.87.11.r2.20261107'); assert.equal(responses.at(-1).data.build, '1.87.11')
    assert.equal(responses.at(-1).info.window, win)
    const nativeRequest = dictionary({ ...request('native-dictionary'), version: { integerValue() { return 1 } }, payload: dictionary({ title: 'PRIVATE_CARD_TITLE' }) })
    await core.handleNotification(instance, envelope(nativeRequest))
    assert.equal(responses.at(-1).data.requestId, 'native-dictionary'); assert.equal(responses.at(-1).data.ok, true)
    let count = responses.length
    await core.handleNotification(instance, envelope(JSON.stringify(request('foreign-window')), {}))
    assert.equal(responses.length, count, 'A foreign window receives no state or reply')
    assert.equal(logs().at(-1).stage, 'command.rejected'); assert.equal(logs().at(-1).reason, 'window-mismatch')
    await core.handleNotification(instance, { userInfo: dictionary({ json: JSON.stringify(request('missing-window')) }) })
    assert.equal(responses.length, count); assert.equal(logs().at(-1).reason, 'envelope-window-missing')
    await core.handleNotification(instance, envelope(JSON.stringify({ ...request('bad-protocol'), version: 2 })))
    assert.equal(responses.at(-1).data.requestId, 'bad-protocol'); assert.equal(responses.at(-1).data.ok, false)
    assert.equal(responses.at(-1).data.error.code, 'invalid-request')
    await core.handleNotification(instance, envelope(JSON.stringify(request('wrong-notebook', 'getState', 'other'))))
    assert.equal(responses.at(-1).data.requestId, 'wrong-notebook'); assert.equal(responses.at(-1).data.error.code, 'different-notebook')
    await core.handleNotification(instance, envelope('{broken-json'))
    assert.equal(responses.at(-1).data.error.code, 'invalid-json'); assert.equal(logs().at(-2).reason, 'request-decode-failed')
    await core.handleNotification(instance, envelope(JSON.stringify(request('unknown-command', 'PRIVATE_UNSUPPORTED_COMMAND'))))
    assert.equal(responses.at(-1).data.error.code, 'unknown-command')
    sendFails = true
    await core.handleNotification(instance, envelope(JSON.stringify(request('send-failed'))))
    assert.equal(logs().at(-1).stage, 'result.send-failed')
    assert.equal(logs().at(-1).errorCode, 'result-send-failed')
    core.trace('init.error', { initStage: 'config.init', noteId: 'PRIVATE_NOTE_ID', body: 'PRIVATE_BODY_SHOULD_NOT_BE_LOGGED', requestId: 'trace-test' })
    assert.equal(logs().at(-1).initStage, 'config.init')
    assert.equal(logs().at(-1).noteId, undefined); assert.equal(logs().at(-1).body, undefined)
    assert.ok(lines.some(item => item && item.source === 'MN KnowledgeBase:researchCore' && item.message === 'dispatch.succeeded'))
    const serialized = JSON.stringify(logs()) + JSON.stringify(lines)
    for (const secret of ['PRIVATE_CARD_TITLE', 'PRIVATE_UNSUPPORTED_COMMAND', 'PRIVATE_NOTE_ID', 'PRIVATE_BODY_SHOULD_NOT_BE_LOGGED']) assert.equal(serialized.includes(secret), false, 'Diagnostic output must contain metadata only')
    const dispatchStages = logs().filter(item => item.requestId === 'native-string').map(item => item.stage)
    assert.deepEqual(dispatchStages, ['command.received', 'dispatch.started', 'dispatch.succeeded', 'result.sent'])
    for (let i = 0; i < 85; i++) core.trace('test.bound', { requestId: 'bound-' + i })
    assert.equal(records.has(key), false, 'diagnostic logs must not be duplicated in preferences'); assert.equal(logs().at(-1).requestId, 'bound-84')
    assert.ok(logs().every(item => item.side === 'core' && item.version === '1.87.11' && item.build === '1.87.11' && item.coreRevision === '1.87.11.r2.20261107'))
    context.NSUserDefaults.standardUserDefaults = () => { throw Error('unavailable') }
    context.MNUtil.log = () => { throw Error('unavailable') }; context.console.log = () => { throw Error('unavailable') }
    assert.doesNotThrow(() => core.trace('test.no-sinks'))
    const throwingDetails = Object.defineProperty({}, 'requestId', { get() { throw Error('getter-failed') } })
    assert.doesNotThrow(() => core.trace('test.bad-details', throwingDetails))
  }
  // Real pipeline stages reach MNLog through MNUtils, without storing card content or blocking on a log sink.
  {
    const entries = [], h = harness(), records = new Map()
    const context = { module: { exports: {} }, MNUtil: { log: entry => entries.push(entry) },
      NSUserDefaults: { standardUserDefaults: () => ({ objectForKey: k => records.get(k), setObjectForKey: (v, k) => records.set(k, v) }) } }
    vm.createContext(context); vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseResearchCore.js'), 'utf8'), context)
    const core = context.module.exports, service = core.create(h.deps), writesBefore = records.get(core.diagnosticsKey)
    const source = h.add('PRIVATE_NOTE_ID'); source.noteTitle = 'PRIVATE_CARD_TEXT'
    h.deps.syncIndex = () => ({ success: false, skipped: true, reason: 'empty-content' })
    h.ocr(async () => true)
    await service.processExcerpt(h.main, source)
    const pipeline = entries.filter(item => item.source === 'MN KnowledgeBase:researchPipeline')
    assert.deepEqual(pipeline.map(item => item.message), ['excerpt.queued', 'excerpt.started', 'route.finished', 'ocr.started', 'ocr.finished', 'convert.finished', 'index.finished', 'refresh.finished', 'excerpt.finished'])
    assert.ok(pipeline.every(item => item.detail.traceId === pipeline[0].detail.traceId))
    assert.equal(pipeline.find(item => item.message === 'index.finished').detail.skipped, true)
    assert.equal(pipeline.find(item => item.message === 'index.finished').detail.ok, true)
    assert.equal(pipeline.find(item => item.message === 'index.finished').detail.indexed, false)
    assert.equal(pipeline.at(-1).detail.ok, true)
    assert.equal(records.get(core.diagnosticsKey), writesBefore, 'Pipeline does not rewrite persistent diagnostics per stage')
    h.deps.syncIndex = () => ({ success: false })
    await service.processExcerpt(h.main, h.add('INDEX_FAILURE'))
    assert.equal(entries.filter(item => item.message === 'index.finished').at(-1).detail.ok, false)
    h.ocr(async () => { throw Error('PRIVATE_BODY') })
    await assert.rejects(service.processExcerpt(h.main, h.add('PRIVATE_FAIL_ID')))
    const failed = entries.find(item => item.message === 'excerpt.failed')
    assert.equal(failed.detail.phase, 'ocr'); assert.equal(failed.level, 'ERROR'); assert.equal(failed.detail.reason, 'exception')
    core.pipeline('test.privacy', { traceId: 'safe', body: 'PRIVATE_BODY', noteId: 'PRIVATE_NOTE_ID', durationMs: 1.2 })
    assert.equal(JSON.stringify(entries).includes('PRIVATE_'), false)
    context.MNUtil.log = () => { throw Error('sink-unavailable') }
    h.ocr(async () => true)
    assert.equal((await service.processExcerpt(h.main, h.add('AFTER_LOG_ERROR'))).handled, true)
  }
  // Exercise AddTemplate sibling creation and createTemplateChain against an OCR-only definition.
  {
    const source = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8')
    const addStart = source.indexOf('static async addTemplate(note,')
    assert(addStart >= 0, 'production AddTemplate must be extracted')
    const addBody = source.slice(addStart, source.indexOf('\n  static getTemplateChainBaseTitle(', addStart))
    const confirmStart = source.indexOf('static async confirmSingleDefinitionTemplateCreation(')
    const confirmBody = source.slice(confirmStart, addStart)
    const chainStart = source.indexOf('static createTemplateChain(note, options = {})')
    const chainBody = source.slice(chainStart, source.indexOf('\n  static focusCreatedTemplateNote(', chainStart))
    const focusStart = source.indexOf('static focusCreatedTemplateNote(')
    const focusBody = source.slice(focusStart, source.indexOf('\n\n\n  /**', focusStart))
    assert.ok(focusStart >= 0 && focusBody.includes('MNUtil.delay(0.2)'), 'production delayed focus must be exercised')
    const notes = new Map(), created = [], win = {}, instance = { window: win }, saved = new Map()
    let input = '紧空间的命题//及其性质', sequence = 0, cardType = '定义', inputHook = null, creationHook = null, sceneAllowed = true, inputButton = 2, selectHook = null
    const focused = [], delayedFocus = []
    const flushFocus = async () => { delayedFocus.splice(0).forEach(resolve => resolve()); await Promise.resolve(); await Promise.resolve() }
    const makeNote = (id, colorIndex = 0) => {
      const n = { noteId: id, notebookId: 'study', colorIndex, childNotes: [], indexInBrotherNotes: 0, noteTitle: '', moveTo(index) { this.indexInBrotherNotes = index }, addChild(child) { child.parentNote = this; this.childNotes.push(child) } }
      n.focusInMindMap = () => focused.push(id)
      n.note = n; notes.set(id, n); return n
    }
    const parent = makeNote('parent'), definition = makeNote('raw-definition', 2)
    definition.noteTitle = '紧空间; compact space'; parent.addChild(definition)
    const originalParts = Object.freeze({ type: '', content: definition.noteTitle, titleLinkWordsArr: [definition.noteTitle], prefixContent: '', extraTitleData: 'preserve' })
    const diagnostics = new Proxy({}, { get: () => () => ({}) })
    const context = { module: { exports: {} }, console,
      Application: { sharedInstance: () => ({ studyController: () => ({ notebookController: { get notebookId() { return context.MNUtil.currentNotebookId } } }) }), immersiveTemplateForAddon: () => ({ allowed: sceneAllowed, config: { scene: 'research' } }) },
      MNUtil: { currentWindow: win, currentNotebookId: 'study', copy: () => {}, showHUD: message => { throw Error(String(message)) }, userInput: async () => { if (inputHook) await inputHook(); return { button: inputButton, input } }, userSelect: async () => { if (selectHook) await selectHook(); return 1 }, delay: () => new Promise(resolve => delayedFocus.push(resolve)) },
      MNNote: { new: id => notes.get(id), clone: () => { const n = makeNote('created-' + ++sequence); created.push(n); if (creationHook) creationHook(); return n } },
      NSUserDefaults: { standardUserDefaults: () => ({ objectForKey: k => saved.get(k), setObjectForKey: (v,k) => saved.set(k,v) }) },
      KnowledgeBaseConfig: { config: {}, getConfig: () => null }, KnowledgeBaseUtils: diagnostics, KnowledgeBaseIndexer: { addToIncrementalIndex: () => {} },
    }
    vm.createContext(context)
    vm.runInContext('class Template {' + confirmBody + '\n' + addBody + '\n' + chainBody + '\n' + focusBody + '}\nthis.KnowledgeBaseTemplate = Template', context)
    const T = context.KnowledgeBaseTemplate
    Object.assign(T, {
      types: { 归类: { templateNoteId: 'fixture-classification' } },
      parseNoteTitle: n => n === definition ? originalParts : ({ type: (n.noteTitle.match(/相关(.+)$/) || [])[1] || '', content: n.noteTitle }),
      getNoteType: n => n === definition ? cardType : '归类', getNoteTypeByColor: color => color === 2 ? '定义' : '归类',
      getAddTemplateDefaultTitle: function (n) { const parsed = this.parseNoteTitle(n); assert.equal(parsed.content, originalParts.content); assert.equal(parsed.extraTitleData, 'preserve'); return parsed.content },
      getTypeFromInputText: title => /命题|性质/.test(title) ? '命题' : '', normalizeTitleSpaces: text => String(text || '').trim(),
      requireConfiguredReference: id => id, runUndoGroupingWithoutGlobalDBRefresh: block => block(), linkParentNote: () => {},
      refreshTemplateCreationNotes: () => {}, refreshCreatedTemplateNotesForFocus: () => {}, scheduleTemplateCreationSearchRefresh: () => {},
      getDiagnosticNoteBrief: n => ({ noteId: n.noteId, noteTitle: n.noteTitle }),
      normalizeTemplateChainInputLines: value => String(value).split('\n').filter(Boolean), getTemplateChainBaseTitle: () => definition.noteTitle,
      buildTemplateChainTitles: line => line.split('//'),
      createClassificationNoteAsChildNote: (n, title, type) => { const child = context.MNNote.clone(); child.noteTitle = '“' + title + '”相关' + type; n.addChild(child); return child },
      isClassificationNote: n => n !== definition,
      makeCard: () => { throw Error('AddTemplate must not automatically make the source card') },
    })
    // The unadapted real legacy branch reproduces the host bug: type is absent, nothing is created.
    assert.equal(await T.addTemplate(definition), undefined); assert.equal(created.length, 0)
    vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseResearchCore.js'), 'utf8'), context)
    const core = context.module.exports.getRuntime()
    const command = (requestId, payload) => core.dispatch(instance, { version: 1, requestId, command: 'addTemplate', notebookId: 'study', payload: { noteId: definition.noteId, ...payload } })
    const dialogResult = await command('dialog', { receive: true })
    assert.equal(created.length, 2); assert.equal(created[0].parentNote, parent); assert.equal(created[1].parentNote, created[0])
    assert.equal(dialogResult.noteId, created[1].noteId); assert.equal(dialogResult.receiver, null, 'Even a legacy receive payload only creates templates')
    assert.equal(created[0].noteTitle, '“紧空间的命题”相关命题'); assert.equal(created[1].noteTitle, '“紧空间的命题及其性质”相关命题')
    const direct = await command('direct', { mode: 'sibling', titleInput: '紧空间的辅助知识', receive: false })
    assert.equal(notes.get(direct.noteId).noteTitle, '“紧空间的辅助知识”相关定义', 'Direct chain inherits color-derived definition instead of hard-coded proposition')
    cardType = ''; input = '紧空间的辅助知识'
    const byColor = await command('color', { receive: false })
    assert.equal(notes.get(byColor.noteId).noteTitle, '“紧空间的辅助知识”相关定义', 'Fall back to color when direct type is unavailable')
    assert.equal(T.parseNoteTitle(definition), originalParts); assert.equal(originalParts.type, '', 'Shared parser and raw source remain unchanged')
    assert.equal(definition.noteTitle, '紧空间; compact space'); assert.equal(definition.colorIndex, 2); assert.equal(definition.parentNote, parent)
    await flushFocus()
    assert.equal(focused.length, 3, 'normal interactive and direct paths retain their production delayed focus')
    const restoreContext = () => {
      inputHook = null; creationHook = null; selectHook = null; inputButton = 2; sceneAllowed = true
      instance.window = win; context.MNUtil.currentWindow = win; context.MNUtil.currentNotebookId = 'study'
      core.connect(instance); core.state(instance)
    }
    const promptFaults = {
      close: () => core.close(instance, 'study'),
      disconnect: () => core.disconnect(instance),
      'switch-notebook': () => { context.MNUtil.currentNotebookId = 'another-study' },
      'switch-notebook-and-return': () => { context.MNUtil.currentNotebookId = 'another-study'; core.state(instance); context.MNUtil.currentNotebookId = 'study'; core.state(instance) },
      'switch-current-window': () => { context.MNUtil.currentWindow = {} },
      'replace-owner-window': () => { instance.window = {}; context.MNUtil.currentWindow = instance.window },
      'scene-change': () => { sceneAllowed = false },
      'timeout-close-then-late-input': async () => { await Promise.resolve(); core.close(instance, 'study'); await Promise.resolve() },
    }
    for (const [fault, change] of Object.entries(promptFaults)) {
      restoreContext(); const before = created.length, beforeFocus = focused.length
      inputHook = change
      await assert.rejects(command('late-' + fault, {}), /context-changed/, fault)
      await flushFocus()
      assert.equal(created.length, before, fault + ': stale prompt must not clone or reparent')
      assert.equal(focused.length, beforeFocus, fault + ': stale prompt must not schedule focus')
    }
    restoreContext()
    const beforeCreated = created.length, beforeFocused = focused.length
    creationHook = () => core.close(instance, 'study')
    await assert.rejects(command('closed-during-creation', {}), /context-changed/, 'afterCreate must not report success after a reentrant close')
    await flushFocus()
    assert.ok(created.length > beforeCreated, 'a close after creation starts must not pretend that no write occurred')
    assert.equal(focused.length, beforeFocused, 'afterCreate rejection must prevent focus')
    restoreContext()
    const result = await command('close-before-deferred-focus', {})
    assert.ok(result.noteId); const focusCount = focused.length
    core.close(instance, 'study'); core.connect(instance)
    await flushFocus()
    assert.equal(focused.length, focusCount, 'a delayed focus must not run after close/reopen in the same notebook')
    restoreContext()
    const directResult = await command('direct-close-before-deferred-focus', { mode: 'sibling', titleInput: '紧空间的直接模板' })
    assert.ok(directResult.noteId); const directFocusCount = focused.length
    context.MNUtil.currentWindow = {}
    await flushFocus()
    assert.equal(focused.length, directFocusCount, 'direct synchronous creation also guards its deferred focus')
    restoreContext(); inputButton = 1; cardType = '定义'; input = '紧空间的命题'
    const existing = makeNote('duplicate-existing'); existing.noteTitle = '“紧空间的命题”相关命题'; definition.addChild(existing)
    const duplicateWrites = created.length, duplicateFocus = focused.length
    const viewed = await command('view-existing-template', {})
    assert.equal(viewed.cancelled, true); assert.equal(created.length, duplicateWrites)
    assert.equal(focused.length, duplicateFocus + 1); assert.equal(focused.at(-1), existing.noteId, 'normal duplicate browse keeps its existing-card focus')
    for (const [fault, change] of Object.entries(promptFaults)) {
      restoreContext(); inputButton = 1; const beforeFocus = focused.length
      selectHook = change
      await assert.rejects(command('late-duplicate-' + fault, {}), /context-changed/, fault)
      assert.equal(created.length, duplicateWrites); assert.equal(focused.length, beforeFocus, fault + ': stale duplicate browse must not focus')
    }
    restoreContext(); inputButton = 1
    const secondExisting = makeNote('duplicate-existing-2'); secondExisting.noteTitle = existing.noteTitle; definition.addChild(secondExisting)
    let selectCount = 0; const beforeCandidateFocus = focused.length
    selectHook = () => { if (++selectCount === 2) core.close(instance, 'study') }
    await assert.rejects(command('late-duplicate-candidate-selection', {}), /context-changed/)
    assert.equal(selectCount, 2); assert.equal(created.length, duplicateWrites); assert.equal(focused.length, beforeCandidateFocus)
    restoreContext()
    const resumed = await command('normal-after-cancelled-prompts', {})
    await flushFocus()
    assert.equal(focused.at(-1), resumed.noteId, 'a cancelled operation must not poison later template creation')
  }
  // Runtime wiring: the research route is earlier than definition capture and all legacy branches.
  {
    const main = fs.readFileSync(resolveRuntimePath('main.js'), 'utf8')
    const sceneStart = main.indexOf('sceneWillConnect: function()')
    const scene = main.slice(sceneStart, main.indexOf('\n    /**', sceneStart)).replace(/,\s*$/, '')
    for (const failure of ['', 'config', 'date', 'observer', 'runtime']) {
      const calls = [], traces = [], errors = [], instance = { window: {} }
      const ctx = { self: instance, mainPath: '/fixture', ROOT_NOTE_IDS: {}, knowledgeBaseRuntimeOwners: new Set(),
        KnowledgeBaseTitleRename: { connect() {}, disconnect() {}, clear() {}, fail() {} },
        NSNotificationCenter: { defaultCenter: () => ({ addObserverSelectorName: (owner, selector, name) => {
          calls.push('observer.register')
          if (failure === 'observer') throw Error('native-register-failed')
          assert.equal(owner, instance); assert.equal(selector, 'onResearchCoreCommand:'); assert.equal(name, 'MNKBResearchCommand')
        } }) },
        KnowledgeBaseResearchCore: { trace: (stage, details = {}) => traces.push({ stage, ...details }), getRuntime: () => ({ connect: () => { calls.push('runtime.connect'); if (failure === 'runtime') throw Error('runtime-connect-failed') } }) },
        KnowledgeBaseConfig: { config: { autoApplyCircularPatch: false }, init: () => { calls.push('config.init'); if (failure === 'config') throw Error('saved-config-failed') } },
        resolveAvailableNote: () => null, safeGetChildNotes: () => ({ childNotes: [] }),
        MNUtil: { getDateObject: () => { calls.push('legacy.date'); if (failure === 'date') throw Error('date-failed'); return { year: 2026, month: 10, day: 22 } }, addObserver: () => {} },
        KnowledgeBaseUtils: { addErrorLog: (_, source) => errors.push(source) },
        MNKnowledgeBaseClass: { prototype: { requestLiteratureReadingModeSync: () => {} } },
      }
      ctx.global = ctx; vm.createContext(ctx); vm.runInContext('this.scene = ({' + scene + '}).sceneWillConnect', ctx)
      ctx.scene()
      assert.equal(calls[0], 'observer.register', 'Research notification registers before saved config/legacy roots')
      if (failure === 'config' || failure === 'date') {
        assert.ok(traces.some(item => item.stage === 'observer.registered'))
        const failed = traces.find(item => item.stage === 'scene.legacy.failed')
        assert.equal(failed.initStage, failure === 'config' ? 'config.init' : 'legacy.roots')
        assert.equal(calls[1], 'runtime.connect', 'Research remains connected despite later legacy failure')
      } else if (failure === 'observer' || failure === 'runtime') {
        const failed = traces.find(item => item.stage === 'scene.research.failed')
        assert.equal(failed.initStage, failure === 'observer' ? 'observer.register' : 'runtime.connect')
        assert.equal(traces.some(item => item.stage === 'observer.registered'), failure !== 'observer')
        assert.ok(calls.includes('config.init'), 'Independent legacy init still runs after Research init failure')
      } else {
        assert.ok(traces.some(item => item.stage === 'scene.connect.ready')); assert.equal(errors.length, 0)
      }
    }
    const disconnectStart = main.indexOf('sceneDidDisconnect: function()')
    const disconnect = main.slice(disconnectStart, main.indexOf('\n    /**', disconnectStart)).replace(/,\s*$/, '')
    for (const failure of ['', 'core-disconnect', 'legacy-remove']) {
      const calls = [], traces = [], instance = { window: {} }, observers = []
      const nativeCenter = {
        addObserverSelectorName(owner, selector, name) { observers.push({ owner, selector, name }); calls.push('native.add') },
        removeObserverName(owner, name) {
          calls.push('native.remove')
          assert.equal(owner, instance); assert.equal(name, 'MNKBResearchCommand')
          for (let index = observers.length - 1; index >= 0; index--) if (observers[index].owner === owner && observers[index].name === name) observers.splice(index, 1)
        },
      }
      const ctx = { self: instance, mainPath: '/fixture', ROOT_NOTE_IDS: {}, knowledgeBaseRuntimeOwners: new Set(),
        KnowledgeBaseTitleRename: { connect() {}, disconnect() {}, clear() {}, fail() {} },
        NSNotificationCenter: { defaultCenter: () => nativeCenter },
        KnowledgeBaseResearchCore: { trace: (stage, details = {}) => traces.push({ stage, ...details }), getRuntime: () => ({ connect: () => calls.push('core.connect'), disconnect: () => { calls.push('core.disconnect'); if (failure === 'core-disconnect') throw Error('core-disconnect-failed') } }) },
        KnowledgeBaseConfig: { config: { autoApplyCircularPatch: false }, init: () => {} }, resolveAvailableNote: () => null, safeGetChildNotes: () => ({ childNotes: [] }),
        MNUtil: { getDateObject: () => ({ year: 2026, month: 10, day: 22 }), addObserver: () => {}, removeObservers: () => { calls.push('legacy.remove'); if (failure === 'legacy-remove') throw Error('legacy-remove-failed') }, showHUD: () => {}, undoGrouping: block => { calls.push('legacy.undo'); if (failure === 'legacy-undo') throw Error('legacy-undo-failed'); block() } },
        KnowledgeBaseUtils: { addErrorLog: () => {} }, MNKnowledgeBaseClass: { prototype: { requestLiteratureReadingModeSync: () => {} } },
      }
      ctx.global = ctx; vm.createContext(ctx)
      vm.runInContext(main.match(/function disconnectKnowledgeBaseScene\(owner\) \{[\s\S]*?\n  \}/)[0], ctx)
      vm.runInContext('this.connect = ({' + scene + '}).sceneWillConnect; this.disconnect = ({' + disconnect + '}).sceneDidDisconnect', ctx)
      ctx.connect(); assert.equal(observers.length, 1)
      calls.length = 0
      if (failure === 'legacy-undo') assert.throws(() => ctx.disconnect(), /legacy-undo-failed/)
      else assert.doesNotThrow(() => ctx.disconnect())
      assert.equal(calls[0], 'native.remove', 'Native Research observer is removed before Core and legacy cleanup')
      assert.equal(observers.length, 0, 'Neither Core nor legacy cleanup failure leaks the Research observer')
      assert.ok(traces.some(item => item.stage === 'observer.removed'))
      if (failure === 'core-disconnect') assert.ok(traces.some(item => item.stage === 'scene.research.disconnect-failed'))
      if (!failure) {
        ctx.connect(); assert.equal(observers.length, 1, 'Reconnect has exactly one Research observer')
        ctx.disconnect(); assert.equal(observers.length, 0)
        assert.equal(traces.filter(item => item.stage === 'observer.registered').length, 2)
      }
    }
    const event = main.slice(main.indexOf('onProcessNewExcerpt: async function (sender)'), main.indexOf('\n    queryAddonCommandStatus:'))
    assert.ok(event.indexOf('runtime.processExcerpt') < event.indexOf('definitionConceptTask = KnowledgeBaseDefinitionConcept'))
    const calls = [], note = { noteId: 'event' }, self = { window: 'w', shouldSkipReadingOCR: () => { throw Error('Old definition branch ran') } }
    const context = { self, MNUtil: { currentWindow: 'w' }, MNNote: { new: () => note }, isKnowledgeBaseExtendNote: () => false,
      KnowledgeBaseResearchCore: { getRuntime: () => ({ isSceneActive: () => true, processExcerpt: async () => { calls.push('research') } }) }, KnowledgeBaseUtils: { addErrorLog: e => { throw e } } }
    vm.createContext(context); vm.runInContext('this.event = ({' + event.replace(/,\s*$/, '') + '}).onProcessNewExcerpt', context)
    await context.event({ userInfo: { noteid: 'event' } }); assert.deepEqual(calls, ['research'])
    const editingStart = main.indexOf('onTextDidEndEditing: function(param)')
    const editing = main.slice(editingStart, main.indexOf('\n    /**', editingStart)).replace(/,\s*$/, '')
    for (const active of [true, false]) {
      const calls = [], self = { window: 'w', isCreatingNewNote: true, newNoteCreatedFromMindMap: { noteId: 'new' }, processReadingModeNote: () => calls.push('legacy') }
      const ctx = { self, MNUtil: { currentWindow: 'w' }, MNNote: { new: () => ({ noteId: 'new', noteTitle: '手工新卡' }) }, KnowledgeBaseConfig: { config: { readingFollowMode: true } }, KnowledgeBaseResearchCore: { getRuntime: () => ({ isSceneActive: () => active }) }, KnowledgeBaseUtils: { addErrorLog: e => { throw e } } }
      vm.createContext(ctx); vm.runInContext('this.editing = ({' + editing + '}).onTextDidEndEditing', ctx)
      ctx.editing({}); assert.deepEqual(calls, active ? [] : ['legacy']); assert.equal(self.isCreatingNewNote, false)
    }
    const payload = require('../build/build.js').loadPayload()
    assert.ok(payload.includes('KnowledgeBaseResearchCore.js'))
  }
  console.log('Research Core: scene gate, window/study isolation, registry, receiver priority, lazy types, no-review make, pending definitions, dedupe and lifecycle passed')
}
module.exports = { harness, start }
if (require.main === module) tests().catch(error => { console.error(error); process.exitCode = 1 })
