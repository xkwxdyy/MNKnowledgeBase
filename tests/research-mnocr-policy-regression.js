'use strict'
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const Core = require(resolveRuntimePath('KnowledgeBaseResearchCore.js'))
const root = path.join(__dirname, '..')
const source = fs.readFileSync(resolveRuntimePath('utils.js', root), 'utf8')
const existing = fs.readFileSync(path.join(__dirname, 'research-ocr-recovery-regression.js'), 'utf8')
const shared = vm.createContext({ vm, fs, path, root, source, Core, JSON, Promise, resolveRuntimePath })
vm.runInContext(existing.slice(existing.indexOf('function fixture()'), existing.indexOf('\n;(async () =>')), shared)
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve() }

function researchFixture(active = true) {
  const h = shared.fixture(), images = [], concepts = []
  const initialConfig = h.context.KnowledgeBaseConfig.config
  h.context.KnowledgeBaseTemplate.getConfiguredReferenceList = () => []
  h.context.KnowledgeBaseTemplate.getConfiguredReference = () => ''
  vm.runInContext(source.slice(source.indexOf('class KnowledgeBaseConfig'), source.indexOf('\nclass HtmlMarkdownUtils')) + '\nthis.KnowledgeBaseConfig = KnowledgeBaseConfig;', h.context)
  h.context.KnowledgeBaseConfig.config = { ...initialConfig, ocrFixedPostprocessEnabled: true, quickReadingOCRModel: 'deepseek-flash', quickReadingOCRFallbackModel: 'deepseek-flash' }
  h.context.KnowledgeBaseResearchCore = { sceneSnapshot: Core.sceneSnapshot }
  h.context.Application = { immersiveTemplateForAddon: () => ({ allowed: active, config: { scene: 'research' } }) }
  h.context.ocrConfig.inModelSource = () => true
  h.context.ocrConfig.modelSource = alias => ({ model: alias, url: 'https://ocr.example', apiKey: 'fixture-key' })
  h.context.ocrNetwork.initRequestForChatGPT = (_, url, model) => ({ model, json: { messages: JSON.parse(JSON.stringify(h.context.ocrNetwork.history)) }, setTimeoutInterval() {} })
  h.context.MNConnection.sendRequest = async request => { images.push(request); return { choices: [{ message: { content: 'A compact operator maps bounded sets to relatively compact sets' } }] } }
  h.context.ocrNetwork.sendRequest = h.context.MNConnection.sendRequest
  h.context.MNUtil.isNSNull = value => value == null
  h.context.MNUtil.getLocalDataByKey = () => []
  h.context.MNUtil.setLocalDataByKey = () => {}
  h.context.IntermediateKnowledgeIndexer = { addToIncrementalIndex: () => ({ success: true }) }
  h.context.chatAIConfig = { getConfigFromSource: () => ({ url: 'https://api.deepseek.com/chat/completions', key: 'fixture-official-key' }) }
  h.context.NSOperationQueue = { mainQueue: () => ({}) }
  h.context.NSJSONSerialization = { JSONObjectWithDataOptions: value => value }
  h.context.NSURLConnection = { sendAsynchronousRequestQueueCompletionHandler(request, queue, callback) {
    concepts.push(request.json)
    callback({ statusCode: () => 200 }, { choices: [{ finish_reason: 'stop', message: { content: '{"titles":[{"zh":"紧算子","en":"compact operator"}]}' } }] }, null)
  } }
  return { ...h, images, concepts }
}

;(async () => {
  {
    const h = researchFixture(), C = h.context.KnowledgeBaseConfig
    assert.equal(C.getResearchOCRModel(), 'deepseek-flash')
    assert(h.context.Network.getOCRResultFormatViolation(String.raw`$f=\begin{cases}x & x>0\end{cases}$`,2))
    assert.equal(C.getResearchOCRModel('', 2), 'doubao-seed-2-0-mini-nothinking')
    assert.equal(C.getResearchOCRModel('Doc2X', 2), 'Doc2X', 'manual document OCR remains available')
    assert.equal(C.getResearchOCRModel('deepseek-pro'), 'deepseek-flash', 'automatic research choices stay lightweight')
    C.config.researchOCRModel = 'qwen3.8-flash-nothinking'
    assert.equal(C.getResearchOCRModel(), 'qwen3.8-flash-nothinking')
    assert.equal(C.getResearchOCRModel('deepseek-flash'), 'deepseek-flash')
    assert.deepEqual(Array.from(C.getAvailableOCRSources(1)), Array.from(C.DIRECT_EXCERPT_OCR_SOURCES))
    const calls = []
    h.context.Definition.requestOfficial = async body => { calls.push(body); return 'recognized A* and xₙ' }
    C.config.researchOCRModel = 'deepseek-flash'
    const note = h.add('official-default')
    assert.equal(await h.context.Network.OCRToTitle(note, 1), true)
    assert.equal(note.title, 'recognized A* and xₙ')
    assert.equal(calls.length, 1, 'research must not add optional image correction to the primary request')
    assert(calls[0].messages[0].content.includes('当前模式规则'))
    assert.equal(C.config.ocrFixedPostprocessEnabled, true, 'global optional correction preference is preserved')
    assert.equal(h.concepts.length, 0)
    const copied = []; h.context.MNUtil.copy = value => copied.push(value)
    assert.equal(typeof await h.context.Network.OCRDirectlyToClipboard({ note }), 'string')
    assert.equal(copied.length, 1)
  }
  for (const failure of ['timeout', 'empty', 'error', 'format', 'truncated']) {
    const h = researchFixture(), note = h.add(failure), diagnostic = {}
    let late
    h.context.Definition.requestOfficial = () => failure === 'timeout' ? new Promise(resolve => { late = resolve })
      : failure === 'format' ? Promise.resolve('$x_n') : failure === 'empty' ? Promise.resolve(' ')
      : Promise.reject(Error(failure === 'truncated' ? 'completion-length' : 'http-503'))
    const task = h.context.Network.OCRToTitle(note, 1, false, 'all', { ocrDiagnosticTarget: diagnostic })
    if (failure === 'timeout') {
      await flush();
      // Transport receives the remaining deadline, which can be 0.999 seconds
      // after setup consumes a millisecond of the one-second request budget.
      assert.equal(h.timers.length, 1, 'Schedule one deadline for the pending primary transport');
      const timeout = h.timers[0];
      assert(timeout.seconds > 0 && timeout.seconds <= 1, 'Use the remaining positive request budget');
      timeout.resolve();
    }
    assert.equal(await task, true)
    assert.equal(diagnostic.finalModel, 'qwen3.8-flash-nothinking')
    assert.equal(diagnostic.attempts.length, 2)
    assert.equal(h.images.length, 1)
    if (late) { late('late wrong title'); await flush(); assert.equal(note.title, 'A compact operator maps bounded sets to relatively compact sets') }
  }
  {
    const h = researchFixture(), diagnostic = {}, note = h.add('exhausted')
    h.context.Definition.requestOfficial = async () => { throw Error('http-503') }
    h.context.MNConnection.sendRequest = async request => { h.images.push(request); return { error: 'unavailable' } }
    assert.equal(await h.context.Network.OCRToTitle(note, 1, false, 'all', { ocrDiagnosticTarget: diagnostic }), false)
    assert.equal(note.title, 'original'); assert.equal(diagnostic.success, false)
    const models = diagnostic.attempts.map(x => x.model)
    assert.equal(new Set(models).size, models.length)
    assert.equal(models.length, h.context.KnowledgeBaseConfig.DIRECT_EXCERPT_OCR_SOURCES.length)
  }
  for (const available of [true, false]) {
    const h = researchFixture(), note = h.add('definition', '定义'), made = []
    h.context.KnowledgeBaseConfig.config.researchOCRModel = 'qwen3.8-flash-nothinking'
    if (!available) delete h.context.chatAIConfig
    await h.core.processExcerpt(h.instance, note)
    const manager = h.context.Definition.getRuntime()
    assert.equal(manager.deferMakeCard(note, current => made.push(current.title)), true)
    h.timers.find(t => t.seconds < 0.01).resolve(); await flush()
    assert.equal(h.images.length, 1); assert.equal(made.length, 1)
    assert.equal(manager.pending(), 0)
    if (available) {
      assert.equal(h.concepts.length, 1)
      assert.equal(typeof h.concepts[0].messages[1].content, 'string', 'concept extraction remains text-only')
      assert.equal(note.title, '紧算子; compact operator')
    } else assert.equal(note.title, 'A compact operator maps bounded sets to relatively compact sets')
  }
  {
    const h = researchFixture(false), calls = []
    h.context.Definition.requestOfficial = async body => { calls.push(body); return calls.length === 1 ? 'raw recognized' : '{"readable":true,"text":"corrected recognized"}' }
    assert.equal(await h.context.Network.OCR('image', 'deepseek-flash', 'ordinary rules', { mode: 1, timeoutSeconds: 2 }), 'corrected recognized')
    assert.equal(calls.length, 2, 'ordinary optional image correction remains independent')
  }
  console.log('Measured research defaults, mode isolation, official/broker fallback, failed-format gate, late-result safety and two-stage definitions passed')
})().catch(error => { console.error(error); process.exitCode = 1 })
