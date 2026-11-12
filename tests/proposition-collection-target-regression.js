'use strict'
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
      assert.equal(options.at(-1).markdown, mode === 'research', 'Only research proposition receivers force Markdown')
      assert.equal(options.at(-1).valid(), true)
      assert.equal(h.notes.get(result.noteId).noteTitle, '$\\sum_{n=1}^{\\infty} a_n$ converges')
      assert.equal(result.madeCard, false); assert.equal(result.addedToReview, false)
    }
    await h.command('stopReceiver')
    await h.service.processExcerpt(h.main, h.add('after-stop'))
    assert.equal(options.at(-1).markdown, false, 'Stopping a receiver clears the per-call override')
    const category = h.add('category', '归类'); category.acceptType = '命题'
    await h.command('setReceiver', { noteId: category.noteId })
    const made = await h.service.processExcerpt(h.main, h.add('matching'))
    assert.equal(options.at(-1).markdown, false, 'Classification targets retain the existing OCR policy')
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
  const core = fs.readFileSync(path.join(root, 'KnowledgeBaseResearchCore.js'), 'utf8')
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
    for (const markdown of [false, true]) {
      const valid = () => true
      assert.equal(await ocr(instance, {}, { markdown, researchScene: true, valid }), true)
      const call = calls.at(-1)
      assert.equal(call.mode, markdown || globalMode === 2 ? 2 : 1)
      assert.equal(call.options.valid, valid)
      assert.equal(call.options.ignoreDefinitionSkip, true)
      assert.equal(call.options.skipIndex, true)
      assert.equal(call.options.deferPresentation, true)
      assert.equal(call.options.quickReadingPlainText, undefined)
      assert.equal(context.KnowledgeBaseConfig.config.excerptOCRMode, globalMode, 'Never persist the automatic override')
    }
  }
  const source = fs.readFileSync(path.join(root, 'utils.js'), 'utf8')
  const recovery = fs.readFileSync(path.join(__dirname, 'research-ocr-recovery-regression.js'), 'utf8')
  const fixtureContext = vm.createContext({ vm, fs, path, root, source, Core: require(path.join(root, 'KnowledgeBaseResearchCore')), Promise, JSON })
  vm.runInContext(recovery.slice(recovery.indexOf('function fixture()'), recovery.indexOf('\n;(async () =>')), fixtureContext)
  const h = fixtureContext.fixture(), Network = h.context.Network
  Object.assign(h.context.KnowledgeBaseConfig, { getResearchOCRModel: () => 'fixture-model', RESEARCH_OCR_FALLBACK: 'fixture-fallback' })
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8')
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
    assert.equal(await nativeOCR(native, note, { markdown: true, researchScene: true, valid: () => true }), true)
    assert.equal(note.title, formula)
    assert.equal(note.noteTitle, formula)
  }
  const stale = h.add('stale-formula')
  assert.equal(await nativeOCR(native, stale, { markdown: true, researchScene: true, valid: () => false }), false)
  assert.equal(stale.title, 'original')
  assert.equal(requested, 3)
  console.log('Research proposition receiver Markdown: routing, definition bypass, formulas, stopped/classification/broad isolation, queued cancellation and native OCR mode selection: ok')
}

run().catch(error => { console.error(error); process.exitCode = 1 })
