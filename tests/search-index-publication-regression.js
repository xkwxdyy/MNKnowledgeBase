'use strict'

const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.resolve(__dirname, '..')
const utils = fs.readFileSync(resolveRuntimePath('utils.js', root), 'utf8')
const main = fs.readFileSync(resolveRuntimePath('main.js', root), 'utf8')
const card = (id, title, extra = {}) => ({ id, title, searchText: title, type: '定义', ...extra })
const ids = rows => Array.from(rows, row => row.id)

function fixture() {
  const files = new Map(), messages = []
  const native = {
    dbFolder: '/a', tempFolder: '/temp',
    isfileExists: file => files.has(file),
    readText: file => files.get(file),
    readJSON(file) {
      try { return JSON.parse(files.get(file)) } catch { return undefined }
    },
    writeText(file, value) { files.set(file, value); return true },
    writeJSON(file, data) { files.set(file, JSON.stringify(data)); return true },
    moveFileToTempFolder(file) { return files.delete(file) },
    delay: async () => {},
    showHUD: message => messages.push(message),
  }
  const context = vm.createContext({
    MNUtil: native, MNLog: { error() {} },
    KnowledgeBaseConfig: { config: {}, getConfig: () => false },
  })
  vm.runInContext(utils.slice(0, utils.indexOf('\nclass KnowledgeBaseNetwork')) +
    '\nObject.assign(this, {Main: KnowledgeBaseIndexer, Secondary: IntermediateKnowledgeIndexer, Searcher: KnowledgeBaseSearcher, T: KnowledgeBaseTemplate, U: KnowledgeBaseUtils})', context)
  const { Main, Secondary, Searcher, T, U } = context
  Object.assign(U, { emitRuntimeLog() {}, log() {}, addErrorLog() {}, createErrorNotification() {},
    beginCircularReferenceNotificationSession() {}, endCircularReferenceNotificationSession() {} })
  Main.showProgressHUD = () => {}
  T.getActiveExclusions = () => ({ groups: [] })
  Searcher.buildSynonymExpansionMap = () => new Map()
  vm.runInContext('function Owner() {}', context)
  for (const name of ['selectMainManifestForWebView', 'mergeCardsById', 'readJSONIfExists', 'loadMainKnowledgeBaseCards',
    'loadIntermediateKnowledgeBaseCards', 'loadHistoryCardKnowledgeBaseCards', 'loadLiteratureClassificationKnowledgeBaseCards', 'getManifestPartsCacheKey', 'loadCardsFromManifestParts',
    'tagSearchCardsWithIndexSource', 'normalizeSearchIndexSource', 'buildActualSearchIndexExportData', '_loadSearchDataToWebView']) {
    const start = main.indexOf('  MNKnowledgeBaseClass.prototype.' + name + ' = ')
    const end = main.indexOf('\n  }\n', start)
    assert(start >= 0 && end > start, name)
    vm.runInContext(main.slice(start, end + 4).replace('MNKnowledgeBaseClass.prototype', 'Owner.prototype'), context)
  }
  const owner = vm.runInContext('new Owner()', context)
  return { files, native, messages, Main, Secondary, Searcher, owner }
}

async function run() {
  const h = fixture(), { files, native, Main, Secondary, Searcher, owner } = h
  const mainFile = '/a/data/kb-incremental-index.json'
  const secondaryFile = '/a/data/intermediate-kb-incremental-index.json'
  for (const [indexer, file] of [[Main, mainFile], [Secondary, secondaryFile]]) {
    assert.equal(indexer.loadIncrementalIndex(), null)
    for (const broken of ['{', 'null', '{"cards":{}}', '{"cards":[{}]}', '{"cards":[],"metadata":{"removedIds":{}}}']) {
      files.set(file, broken)
      assert.equal(indexer.removeFromIncrementalIndex('x').success, false)
      assert.equal(files.get(file), broken)
    }
    native.writeJSON(file, { cards: [], removedIds: ['active', 'old'], metadata: { removedIds: ['old'] } })
    const data = indexer.loadIncrementalIndex()
    Main.updateIncrementalRemovedIds(data, [' old ', 'retired'], 'active')
    assert.deepEqual(Array.from(Main.getRemovedIdsFromIncrementalIndex(data)), ['old', 'retired'])
    const write = native.writeJSON
    native.writeJSON = () => false
    assert.equal(indexer.removeFromIncrementalIndex('another').success, false)
    assert.equal(indexer.clearIncrementalIndex(), false)
    native.writeJSON = write
    files.delete(file)
  }

  for (const [raw, file, loadNative, loadWeb] of [
    ['main', mainFile, () => Searcher.loadFromFile(), () => owner.loadMainKnowledgeBaseCards().cards],
    ['intermediate', secondaryFile, () => Searcher.loadFromIntermediateKB(), () => owner.loadIntermediateKnowledgeBaseCards()],
  ]) {
    native.writeJSON(file, { cards: [card('a', 'updated')] })
    const searcher = await loadNative()
    assert.deepEqual(ids(await searcher.search('updated')), ['a'], raw)
    assert.deepEqual(ids(loadWeb()), ['a'], raw)
    files.delete(file)
    const legacy = raw === 'main' ? '/a/data/kb-search-index.json' : '/a/data/intermediate-kb-index.json'
    for (const key of ['cards', 'searchData']) {
      native.writeJSON(legacy, { [key]: [card('b', 'legacy')] })
      assert.deepEqual(ids(await (await loadNative()).search('legacy')), ['b'])
      assert.deepEqual(ids(loadWeb()), ['b'])
    }
    native.writeJSON(legacy, { cards: [card('changed', 'old', { keywords: 'obsolete', usageScore: 8 })] })
    native.writeJSON(file, { cards: [card('changed', 'new')] })
    const [updated] = loadWeb()
    assert.equal(updated.title, 'new')
    assert.equal(updated.keywords, undefined)
    assert.equal(updated.usageScore, 8)
    files.delete(file)
    files.delete(legacy)
  }

  for (const [prefix, loadWeb] of [
    ['literature-classification-kb-index', () => owner.loadLiteratureClassificationKnowledgeBaseCards()],
    ['history-card-kb-index', () => owner.loadHistoryCardKnowledgeBaseCards()],
  ]) {
    const file = '/a/data/' + prefix + '.json'
    native.writeJSON(file, { searchData: [card('legacy', 'term')] })
    assert.deepEqual(ids(await (await Searcher.loadFromIntermediateKB(prefix)).search('term')), ['legacy'])
    assert.deepEqual(ids(loadWeb()), ['legacy'])
    files.delete(file)
  }

  const low = Array.from({ length: 310 }, (_, i) => card('row-' + i, 'hit'))
  const best = card('best', 'hit', { keywords: 'hit', titleLinkWords: 'hit', prefix: 'hit' })
  const renamed = card('changed', 'old', { titleLinkWords: 'old' })
  const overlay = { removedIds: ['deleted'], cards: [card('changed', 'discarded'), card('changed', 'new'), card('deleted', 'old')] }
  const resultCards = [...low, renamed, card('deleted', 'old'), best]
  function checkRows(searcher) {
    return Promise.all([['hit', ['best']], ['old', []], ['discarded', []], ['new', ['changed']]].map(async ([query, expected]) => {
      assert.deepEqual(ids(await searcher.search(query, { limit: 1 })), expected, query)
    }))
  }
  await checkRows(new Searcher({ cards: resultCards }, overlay))
  const manifest = { metadata: { totalParts: 2 }, parts: [{ partNumber: 1, filename: 'first', cardCount: low.length }, { partNumber: 2, filename: 'last', cardCount: 3 }] }
  native.writeJSON('/a/data/first', { data: low })
  native.writeJSON('/a/data/last', { data: resultCards.slice(low.length) })
  await checkRows(new Searcher(manifest, overlay))
  files.delete('/a/data/last')
  assert.deepEqual(ids(await new Searcher(manifest).search('hit')), [])
  assert.throws(() => owner.loadCardsFromManifestParts(manifest), /分片/)
  native.writeJSON('/a/data/last', { data: resultCards.slice(low.length) })
  assert.equal(owner.loadCardsFromManifestParts(manifest).length, resultCards.length)
  native.delay = async () => { native.dbFolder = '/b' }
  assert.deepEqual(ids(await new Searcher(manifest).search('hit')), [])
  assert.throws(() => owner.loadCardsFromManifestParts(manifest), /分片/)
  native.dbFolder = '/a'
  native.delay = async () => {}

  native.writeJSON(secondaryFile, { cards: [card('process-only', 'entry')] })
  Object.assign(owner, {
    loadHistoryCardKnowledgeBaseCards: () => [], loadLiteratureClassificationKnowledgeBaseCards: () => [],
    getWebViewKnownRemovedSearchIds: () => [], filterKnownRemovedSearchCards: cards => ({ cards, removedIds: [] }),
    buildWebViewSearchDataCacheKey: () => 'fixture', getActualSearchIndexSourceRevisions: () => ({}),
  })
  assert.deepEqual(ids(owner.buildActualSearchIndexExportData().searchData), ['process-only'])
  let pushed, release, writes = 0
  Object.assign(owner, {
    pushSearchIndexToWebView: async data => { pushed = data; return true },
    readPersistentWebViewSearchDataCache: () => null, writePersistentWebViewSearchDataCache: () => { writes++ },
    isWebViewPushResultSuccess: value => value === true,
  })
  native.delay = () => new Promise(resolve => { release = resolve })
  const panel = await owner._loadSearchDataToWebView()
  assert.equal(panel.success, true)
  assert.deepEqual(ids(pushed.cards), ['process-only'])
  native.dbFolder = '/b'
  release()
  await Promise.resolve()
  assert.equal(writes, 0, 'a deferred cache write must not copy cards into another database')
  const manifestKey = generation => owner.getManifestPartsCacheKey({ ...manifest, metadata: { generation, updateTime: 1 } })
  assert.notEqual(manifestKey('first-build'), manifestKey('second-build'))
  await historyBuild()
}

async function historyBuild() {
  const { files, native, Secondary, messages, Main } = fixture()
  const prefix = 'history-card-kb-index', manifestFile = Secondary.getIndexManifestPath(prefix), overlayFile = Secondary.getIndexIncrementalPath(prefix)
  const options = { indexPrefix: prefix, indexType: 'history-card', titleOnly: true,
    skipMergedChildMap: true, skipLiteratureCheck: true, skipRenewLinks: true, skipTemplateCheck: true, progressNotification: false }
  Secondary.buildIndexEntry = note => card(note.noteId, note.title)
  const note = { noteId: 'root', title: 'root title', noteTitle: 'root title', childNotes: [], MNComments: [] }
  const build = () => Secondary.buildSearchIndex([note], options)
  const write = native.writeJSON, read = native.readJSON
  const baseline = await build()
  assert.equal(baseline?.metadata.totalCards, 1, messages.join('\n'))
  const repeat = await build()
  assert.equal(repeat.parts[0].filename, baseline.parts[0].filename, 'unchanged shard is reused')
  const assertEmptyBatches = () => {
    for (const [file, content] of files) if (file.startsWith('/temp/')) assert.equal(content, '', file);
  }
  assertEmptyBatches();

  // Pause one real generation after staging and let a competing build publish normally.
  let staged, resume;
  const ready = new Promise(resolve => { staged = resolve });
  const gate = new Promise(resolve => { resume = resolve });
  const merge = Secondary.mergeTempFilesToParts;
  Secondary.mergeTempFilesToParts = async function(manifest, ...args) {
    Secondary.mergeTempFilesToParts = merge;
    staged('/temp/' + manifest.metadata.tempFiles[0]);
    await gate;
    return merge.call(this, manifest, ...args);
  }
  const waiting = build();
  const liveBatch = await ready, liveData = files.get(liveBatch);
  assert.equal(JSON.parse(liveData).data[0].id, 'root');
  assert(await build());
  assert.equal(files.get(liveBatch), liveData);
  resume();
  assert.equal(await waiting, null, 'superseded generation detects the new manifest');
  assertEmptyBatches();

  const oldPart = '/a/data/' + baseline.parts[0].filename
  const previous = files.get(manifestFile), previousPart = files.get(oldPart)
  note.title = note.noteTitle = 'new title'
  const pending = { cards: [card('other', 'pending')] }
  write(overlayFile, pending)
  for (const stage of ['batch-write', 'batch-read', 'shard', 'manifest', 'clear', 'concurrent', 'database']) {
    native.writeJSON = (file, data) => {
      if ((stage === 'batch-write' && file.startsWith('/temp/')) || (stage === 'shard' && file.includes('-part-')) ||
          (stage === 'manifest' && file === manifestFile) || (stage === 'clear' && file === overlayFile)) return false
      return write(file, data)
    }
    native.readJSON = file => stage === 'batch-read' && file.startsWith('/temp/') ? undefined : read(file)
    native.delay = async () => {
      if (stage === 'concurrent') write(overlayFile, { cards: [card('other', 'edited while building')] })
      if (stage === 'database') native.dbFolder = '/b'
    }
    assert.equal(await build(), null, stage)
    assertEmptyBatches()
    native.dbFolder = '/a'
    assert.equal(files.get(manifestFile), previous, stage)
    assert.equal(files.get(oldPart), previousPart, stage)
    assert.equal(read(overlayFile).cards[0].title, stage === 'concurrent' ? 'edited while building' : 'pending')
    write(overlayFile, pending)
  }
  native.writeJSON = write
  native.readJSON = read
  native.delay = async () => {}
  const rebuilt = await build()
  assert.notEqual(rebuilt.parts[0].filename, baseline.parts[0].filename)
  assert.equal(read('/a/data/' + rebuilt.parts[0].filename).data[0].title, 'new title')
  assert.equal(read(overlayFile).cards.length, 0)
  assert.equal(files.get(oldPart), previousPart)
  const freshPrefix = 'fresh-index'
  const freshPath = Secondary.getIndexManifestPath(freshPrefix)
  const fresh = Main.beginShardPublication(freshPrefix, overlayFile)
  assert.throws(() => fresh.publish({ metadata: { totalCards: 0 }, parts: [] }, () => false), /清空失败/)
  assert.equal(files.has(freshPath), false)
  const publication = Main.beginShardPublication(prefix, overlayFile)
  assert.throws(() => publication.publish({ metadata: { totalCards: 2 }, parts: [{ cardCount: 1 }] }), /总数/)
}

run().then(() => console.log('incremental search, ranking, shard publication and recovery passed')).catch(error => {
  console.error(error)
  process.exitCode = 1
})
