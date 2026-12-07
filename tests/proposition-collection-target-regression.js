'use strict'
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict')
const { harness } = require('./research-core-regression')
async function run() {
  const h = harness(), receiver = h.add('proposition', '命题')
  h.deps.collectionMode = () => 'broad'
  await h.command('setReceiver', { noteId: receiver.noteId })
  h.deps.defaultAnchor = () => { throw Error('Matching manual receiver must not require Inbox') }
  h.deps.beginDefinition = () => { throw Error('Proposition collection must not extract concepts') }
  for (const type of ['命题', '定义', '例子', '反例', '约定', '']) {
    const note = h.add('excerpt-' + (type || 'untyped'), type), result = await h.service.processExcerpt(h.main, note)
    assert.equal(result.targetNoteId, receiver.noteId)
    assert.equal(result.madeCard, false); assert.equal(result.addedToReview, false)
    assert.deepEqual(h.calls.filter(c => c[1] === note.noteId).map(c => c[0]), ['type','move','ocr','convert','index'])
  }
  const typed = h.add('typed', '归类'); typed.acceptType = '命题'
  await h.command('setReceiver', { noteId: typed.noteId })
  const made = await h.service.processExcerpt(h.main, h.add('matching', '命题'))
  assert.equal(made.madeCard, true); assert.equal(made.addedToReview, false)
  await testResearchMarkdownReceiver()
  await testReceiverChoice()
  await testReceiverNotificationProtocol()
  await testReceiverTitleAndColor()
  console.log('Broad proposition targets accept all types with OCR/conversion only; typed targets still make full cards')
}

async function testResearchMarkdownReceiver() {
  for (const mode of ['research', 'broad']) {
    const h = harness(), options = []
    h.deps.collectionMode = () => mode
    h.deps.ocr = async (_, note, settings) => { options.push(settings); note.noteTitle = '$\\sum_{n=1}^{\\infty} a_n$ converges' }
    h.deps.beginDefinition = () => { throw Error('A proposition receiver must not extract concepts') }
    const receiver = h.add('proof-target', '命题')
    await h.command('setReceiver', { noteId: receiver.noteId })
    for (const type of ['命题', '定义', '例子', '反例', '约定', '']) {
      const result = await h.service.processExcerpt(h.main, h.add('proof-' + (type || 'untyped'), type))
      assert.equal(options.at(-1).ocrMode, mode === 'research' ? 2 : undefined, 'Research proposition receivers use the selected mode')
      assert.equal(options.at(-1).valid(), true)
      assert.equal(h.notes.get(result.noteId).noteTitle, '$\\sum_{n=1}^{\\infty} a_n$ converges')
      assert.equal(result.madeCard, false); assert.equal(result.addedToReview, false)
    }
    await h.command('stopReceiver')
    await h.service.processExcerpt(h.main, h.add('after-stop'))
    assert.equal(options.at(-1).ocrMode, undefined, 'Stopping a receiver clears the per-call override')
    const category = h.add('category', '归类'); category.acceptType = '命题'
    await h.command('setReceiver', { noteId: category.noteId })
    const made = await h.service.processExcerpt(h.main, h.add('matching'))
    assert.equal(options.at(-1).ocrMode, undefined, 'Classification targets retain the existing OCR policy')
    assert.equal(made.madeCard, true)
  }
  {
    const h = harness(), calls = []
    const target = h.add('target', '命题')
    await h.command('setReceiver', { noteId: target.noteId })
    let release
    h.deps.ocr = (_, note, options) => { calls.push(options); return new Promise(resolve => { release = resolve }) }
    const first = h.service.processExcerpt(h.main, h.add('pending'))
    const queued = h.service.processExcerpt(h.main, h.add('queued'))
    await Promise.resolve(); await Promise.resolve()
    await h.command('stopReceiver'); release(true)
    assert.equal((await first).skipped, 'context-changed')
    assert.equal((await queued).skipped, 'context-changed')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].valid(), false)
    assert(!h.calls.some(call => call[0] === 'convert'))
  }
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
  const root = process.env.MNKB_TEST_ROOT || path.join(__dirname, '..')
  const core = fs.readFileSync(resolveRuntimePath('KnowledgeBaseResearchCore.js', root), 'utf8')
  const start = core.indexOf('      ocr: function (instance, n, options) {')
  const end = core.indexOf('\n      convert:', start)
  assert(start >= 0 && end > start)
  const context = vm.createContext({ KnowledgeBaseConfig: { config: { excerptOCRMode: 1 } } })
  const ocr = vm.runInContext('({' + core.slice(start, end) + '}).ocr', context)
  const calls = [], instance = {
    applyOCRToTitleWithMode: (note, mode, options) => { calls.push({ mode, options }); return true },
    applyQuickReadingOCRToTitle: (note, options) => { calls.push({ mode: 1, options }); return true },
  }
  for (const globalMode of [0, 1, 2, 3]) {
    context.KnowledgeBaseConfig.config.excerptOCRMode = globalMode
    for (const ocrMode of [undefined, 1, 2]) {
      const valid = () => true
      assert.equal(await ocr(instance, {}, { ocrMode, researchScene: true, valid }), true)
      const call = calls.at(-1)
      assert.equal(call.mode, ocrMode === 2 || (ocrMode === undefined && globalMode === 2) ? 2 : 1)
      assert.equal(call.options.valid, valid)
      assert.equal(call.options.ignoreDefinitionSkip, true)
      assert.equal(call.options.skipIndex, true)
      assert.equal(call.options.deferPresentation, true)
      assert.equal(call.options.quickReadingPlainText, undefined)
      assert.equal(context.KnowledgeBaseConfig.config.excerptOCRMode, globalMode, 'Never persist the automatic override')
    }
  }
  const source = fs.readFileSync(resolveRuntimePath('utils.js', root), 'utf8')
  const recovery = fs.readFileSync(path.join(__dirname, 'research-ocr-recovery-regression.js'), 'utf8')
  const fixtureContext = vm.createContext({ vm, fs, path, root, source, Core: require(resolveRuntimePath('KnowledgeBaseResearchCore.js', root)), Promise, JSON, resolveRuntimePath })
  vm.runInContext(recovery.slice(recovery.indexOf('function fixture()'), recovery.indexOf('\n;(async () =>')), fixtureContext)
  const h = fixtureContext.fixture(), Network = h.context.Network
  Object.assign(h.context.KnowledgeBaseConfig, { getResearchOCRModel: () => 'fixture-model', RESEARCH_OCR_FALLBACK: 'fixture-fallback' })
  const main = fs.readFileSync(resolveRuntimePath('main.js', root), 'utf8')
  h.context.MNKnowledgeBaseClass = function () {}
  for (const method of ['applyOCRToTitleWithMode', 'applyQuickReadingOCRToTitle']) {
    const begin = main.indexOf('  MNKnowledgeBaseClass.prototype.' + method + ' =')
    const end = main.indexOf('\n  }', begin) + '\n  }'.length
    assert(begin >= 0 && end > begin)
    vm.runInContext(main.slice(begin, end), h.context)
  }
  const native = new h.context.MNKnowledgeBaseClass()
  const nativeOCR = vm.runInContext('({' + core.slice(start, end) + '}).ocr', h.context)
  const formula = '由 $\\sum_{n=1}^{\\infty} a_n$ 与 $\\frac{a}{b}$ 得到结论'
  let requested = 0
  Network.OCR = async (_, model, prompt, options) => {
    requested++
    assert.equal(options.mode, 2)
    assert.equal(prompt, Network.OCRToMarkdownNoTransPrompt)
    return formula
  }
  for (const type of ['命题', '定义']) {
    const note = h.add('formula-' + type, type)
    assert.equal(await nativeOCR(native, note, { ocrMode: 2, researchScene: true, valid: () => true }), true)
    assert.equal(note.title, formula)
    assert.equal(note.noteTitle, formula)
  }
  const stale = h.add('stale-formula')
  assert.equal(await nativeOCR(native, stale, { ocrMode: 2, researchScene: true, valid: () => false }), false)
  assert.equal(stale.title, 'original')
  assert.equal(requested, 3)
  console.log('Research proposition receiver Markdown: routing, definition bypass, formulas, stopped/classification/broad isolation, queued cancellation and native OCR mode selection: ok')
}

run().catch(error => { console.error(error); process.exitCode = 1 })

async function testReceiverChoice() {
  const h = harness(), original = h.add('original', '归类'); original.acceptType = '命题'
  await h.command('setReceiver', {noteId: original.noteId})
  const proposition = h.add('proposition-choice', '命题'), definition = h.add('definition-receiver', '定义')
  const example = h.add('example-receiver', '例子')
  let sequence = 0
  const request = payload => h.service.dispatch(h.main, {version: 1, requestId: 'choice-' + (++sequence), command: 'setReceiver', notebookId: 'study', payload})
  let selectedMode
  h.deps.ocr = async (_, note, options) => { selectedMode = options.ocrMode }
  h.deps.beginDefinition = () => { throw Error('Definition receiver is collection only') }
  for (const target of [proposition, example]) for (const mode of [1, 2]) {
    const before = h.service.state(h.main).receiver
    const prepared = await request({noteId: target.noteId})
    assert.equal(prepared.requiresOCRMode, true)
    assert.deepEqual(h.service.state(h.main).receiver, before, 'The choice prompt must not change the active receiver')
    const selected = await request({noteId: target.noteId, receiverChoiceId: prepared.receiverChoiceId, ocrMode: mode})
    assert.equal(selected.receiver.ocrMode, mode)
    assert.equal(selected.receiver.active, true)
    const result = await h.service.processExcerpt(h.main, h.add('choice-excerpt-' + sequence, '定义'))
    assert.equal(result.targetNoteId, target.noteId)
    assert.equal(selectedMode, mode)
    assert.equal(result.madeCard, false)
  }
  const direct = await request({noteId: definition.noteId})
  assert.equal(direct.requiresOCRMode, undefined)
  assert.equal(direct.receiver.kind, 'definition')
  assert.equal(direct.receiver.ocrMode, 1)
  for (const type of ['命题', '定义', '例子']) {
    const result = await h.service.processExcerpt(h.main, h.add('definition-collect-' + type, type))
    assert.equal(result.targetNoteId, definition.noteId)
    assert.equal(selectedMode, 1)
    assert.equal(result.madeCard, false)
  }
  for (const change of ['stop', 'another-choice', 'notebook', 'scene', 'type']) {
    const prepared = await request({noteId: proposition.noteId})
    if (change === 'stop') await h.command('stopReceiver')
    if (change === 'another-choice') await request({noteId: example.noteId})
    if (change === 'notebook') { h.windows.get(h.main.window).notebookId = 'other'; h.service.state(h.main); h.windows.get(h.main.window).notebookId = 'study' }
    if (change === 'scene') { h.deps.collectionMode = () => 'broad'; h.service.state(h.main); h.deps.collectionMode = () => 'research' }
    if (change === 'type') proposition.type = '定义'
    await assert.rejects(request({noteId: proposition.noteId, receiverChoiceId: prepared.receiverChoiceId, ocrMode: 2}), /context-changed/)
    proposition.type = '命题'
  }
  const badMode = await request({noteId: proposition.noteId})
  await assert.rejects(request({noteId: proposition.noteId, receiverChoiceId: badMode.receiverChoiceId, ocrMode: 3}), /invalid-ocr-mode/)
  await request({noteId: proposition.noteId, receiverChoiceId: badMode.receiverChoiceId, ocrMode: 1})
  await h.command('stopReceiver')
  const restoring = await request({noteId: proposition.noteId})
  assert.equal(restoring.requiresOCRMode, true, 'Every explicit restore must ask again')
  assert.equal(h.service.state(h.main).receiver.active, false)
  console.log('Receiver OCR choice: definition direct, proposition/example per-session choice, cancel/no-write, restore and stale prompt guards: ok')
}

async function testReceiverTitleAndColor() {
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
  const root = process.env.MNKB_TEST_ROOT || path.join(__dirname, '..')
  const source = fs.readFileSync(resolveRuntimePath('utils.js', root), 'utf8')
  const start = source.indexOf('  static getNoteType(note, directly = false, bycolor = true) {')
  const end = source.indexOf('\n  /**', start)
  const colors = source.indexOf('  static getNoteTypeByColor(colorIndex) {')
  const colorsEnd = source.indexOf('\n  /**', colors)
  assert(start > 0 && end > start && colors > 0 && colorsEnd > colors)
  const ctx = vm.createContext({ KnowledgeBaseUtils: {log() {}} })
  vm.runInContext('class T {' + source.slice(start, end) + source.slice(colors, colorsEnd) + '} this.T = T;', ctx)
  Object.assign(ctx.T, {isRequiredPropositionsClassification: () => false, types: {
    定义: {prefixName: '定义', colorIndex: 2}, 命题: {prefixName: '命题', colorIndex: 10},
    例子: {prefixName: '例子', colorIndex: 7}, 作者: {prefixName: '作者', colorIndex: 2},
  }})
  const h = harness()
  h.deps.cardType = note => ctx.T.getNoteType(note, true)
  for (const [title, color, kind] of [
    ['【定义 >> 拓扑空间】紧性', 10, 'definition'],
    ['没有类型包装的定义', 2, 'definition'],
    ['【命题 >> 拓扑空间】紧性判据', 2, 'proposition'],
    ['【例子 >> 拓扑空间】紧空间', 2, 'example'],
  ]) {
    const target = h.add('type-color-' + title); target.title = target.noteTitle = title; target.colorIndex = color
    const result = await h.command('setReceiver', {noteId: target.noteId})
    assert.equal(result.receiver.kind, kind, 'Explicit title types take precedence; color 2 is the definition fallback')
    assert.equal(result.receiver.ocrMode, kind === 'definition' ? 1 : 2)
  }
  const author = h.add('author'); author.title = '【作者】姓名'; author.colorIndex = 2
  await assert.rejects(h.command('setReceiver', {noteId: author.noteId}), /receiver-must-be-classification-or-proposition/)
  console.log('Receiver type resolution: explicit titles take precedence over colors; colorIndex 2 falls back to definition: ok')
}


// Exercise the real notification decoder, then route through the same core runtime.
async function testReceiverNotificationProtocol() {
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
  const root = process.env.MNKB_TEST_ROOT || path.join(__dirname, '..')
  const source = fs.readFileSync(resolveRuntimePath('KnowledgeBaseResearchCore.js', root), 'utf8')
  assert.equal(source.split('  var runtime\n').length, 2)
  const dictionary = fields => ({ objectForKey: key => fields[key] })
  for (const encoding of ['json', 'native']) for (const mode of [1, 2]) {
    const h = harness(), replies = [], options = []
    h.deps.ocr = async (_, note, settings) => { options.push(settings) }
    const context = { module: {exports: {}}, __runtime: h.service, console: {log() {}},
      MNUtil: {postNotification: (_, info) => replies.push(JSON.parse(info.json))} }
    vm.createContext(context)
    vm.runInContext(source.replace('  var runtime\n', '  var runtime = __runtime\n'), context)
    let sequence = 0
    async function send(command, payload = {}) {
      const request = {version: 1, requestId: 'wire-' + (++sequence), command, notebookId: 'study', payload}
      const raw = encoding === 'json' ? JSON.stringify(request) : dictionary({...request,
        version: {integerValue: () => 1}, payload: dictionary({...payload,
          ...(payload.ocrMode === undefined ? {} : {ocrMode: {integerValue: () => payload.ocrMode}})})})
      await context.module.exports.handleNotification(h.main, {userInfo: dictionary({window: h.main.window, json: raw})})
      const reply = replies.at(-1)
      assert.equal(reply.requestId, request.requestId)
      return reply
    }
    h.add('active-project'); h.add('proof-target')
    assert.equal((await send('registerProject', {anchorNoteId: 'active-project'})).ok, true)
    assert.equal((await send('startProject', {projectId: 'active-project'})).ok, true)
    const prepare = (await send('setReceiver', {noteId: 'proof-target'})).result
    assert.equal(prepare.requiresOCRMode, true)
    const confirmed = await send('setReceiver', {noteId: 'proof-target', receiverChoiceId: prepare.receiverChoiceId, ocrMode: mode})
    assert.equal(confirmed.ok, true)
    assert.equal(confirmed.result.requiresOCRMode, undefined, 'Confirmation must not restart the choice handshake')
    assert.equal(confirmed.result.receiver.active, true)
    assert.equal(confirmed.result.receiver.ocrMode, mode)
    const routed = await h.service.processExcerpt(h.main, h.add('proof-excerpt', '定义'))
    assert.equal(routed.route, 'receiver')
    assert.equal(routed.targetNoteId, 'proof-target')
    assert.equal(routed.madeCard, false)
    assert.equal(options.at(-1).ocrMode, mode)
    const invalid = (await send('setReceiver', {noteId: 'proof-target'})).result
    const rejected = await send('setReceiver', {noteId: 'proof-target', receiverChoiceId: invalid.receiverChoiceId, ocrMode: 3})
    assert.equal(rejected.ok, false)
    assert.equal(rejected.error.code, 'invalid-ocr-mode')
    await send('stopReceiver')
    const stale = await send('setReceiver', {noteId: 'proof-target', receiverChoiceId: invalid.receiverChoiceId, ocrMode: mode})
    assert.equal(stale.ok, false)
    assert.equal(stale.error.code, 'context-changed')
    const fallback = await h.service.processExcerpt(h.main, h.add('after-stop'))
    assert.equal(fallback.route, 'project')
    assert.equal(options.at(-1).ocrMode, undefined)
  }
}
