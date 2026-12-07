'use strict'
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')

const source = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8')
const liveKey = 'KnowledgeBaseTemplate_SearchConfig'
const plain = value => JSON.parse(JSON.stringify(value))
const config = id => ({
  roots: { default: { id, name: id } }, rootsOrder: ['default'],
  lastUsedRoot: 'default', lastUsedRoots: ['default'], rootGroups: {}, enableRegexSearch: true,
})
function fixture() {
  const kv = () => ({
    entries: new Map(),
    objectForKey(key) { return this.entries.get(key) },
    setObjectForKey(value, key) { this.entries.set(key, value) },
    synchronize() { return true },
  })
  const local = kv(), cloud = kv(), files = new Map(), choices = [], messages = []
  const note = { noteTitle: 'original', excerptText: 'quotation', comments: [],
    appendTextComment(text) { this.comments.push({ type: 'TextNote', text }) } }
  const native = {
    clipboardText: '', tempFolder: '/tmp', UUID: () => 'fixture', copy(text) { this.clipboardText = text },
    showHUD: text => messages.push(text), undoGrouping: fn => fn(),
    userSelect: async () => choices.shift() ?? 0, confirm: async () => choices.shift() ?? 0,
    writeJSON(file, value) { files.set(file, JSON.stringify(value)); return true },
    saveFile(file) { this.chosenFile = file }, importFile: async () => native.chosenFile,
    readText: file => files.get(file),
  }
  const context = vm.createContext({ MNUtil: native, MNNote: { getFocusNote: () => note },
    NSUserDefaults: { standardUserDefaults: () => local },
    NSUbiquitousKeyValueStore: { defaultStore: () => cloud }, toolbarConfig: { iCloudSync: false },
    KnowledgeBaseUtils: { emitRuntimeLog() {} },
    SynonymManager: { getUserLibrary: () => ({ groups: [] }) },
    UIAlertView: { showWithTitleMessageStyleCancelButtonTitleOtherButtonTitlesTapBlock(...args) {
      args.at(-1)(null, choices.shift() ?? 0)
    } },
  })
  vm.runInContext(source.slice(0, source.indexOf('\nclass KnowledgeBaseIndexer')) +
    '\nthis.T = KnowledgeBaseTemplate;', context)
  const T = context.T
  T.getConfiguredReference = () => ''
  T.searchRootConfigs = config('local')
  local.setObjectForKey(JSON.stringify(T.searchRootConfigs), liveKey)
  return { T, local, cloud, files, choices, native, messages, note, context }
}

test('iCloud backup uses a separate key and survives later live sync', async () => {
  const { T, cloud, choices } = fixture()
  cloud.setObjectForKey('existing live value', liveKey)
  choices.push(1)
  await T.exportFullSearchConfig()
  assert.equal(cloud.objectForKey(liveKey), 'existing live value')
  assert.equal(cloud.entries.size, 2)
  T.searchRootConfigs = config('changed')
  choices.push(1, 1)
  await T.importFullSearchConfig()
  assert.equal(T.searchRootConfigs.roots.default.id, 'local')
  assert.equal(T.searchRootConfigs.enableRegexSearch, true)
  cloud.setObjectForKey = () => {}
  T.searchRootConfigs = config('different')
  assert.equal(await T.exportSearchConfigTo('iCloud'), false)
})

test('note backup keeps the title and quotation and imports the most recent backup', async () => {
  const { T, choices, note } = fixture()
  T.searchRootConfigs.roots.default.name = 'name with ``` inside'
  assert.equal(await T.exportSearchConfigTo('currentNote'), true)
  assert.deepEqual([note.noteTitle, note.excerptText], ['original', 'quotation'])
  choices.push(3)
  T.searchRootConfigs = config('newer')
  await T.exportFullSearchConfig()
  note.comments.push({ type: 'textComment', text: 'discussion of "fullSearchConfig"' })
  T.searchRootConfigs = config('changed')
  choices.push(1)
  assert.equal(await T.importSearchConfigFrom('currentNote'), true)
  assert.equal(T.searchRootConfigs.roots.default.id, 'newer')
  note.comments.length = 0
  note.excerptText = '```json\n' + JSON.stringify({ roots: { old: { id: 'a```b' } } }) + '\n```'
  choices.push(1)
  assert.equal(await T.importSearchConfigFrom('currentNote'), true)
  assert.equal(T.searchRootConfigs.roots.old.id, 'a```b')
})

test('file picker round trip, cancelled picker, and failed atomic file write', async () => {
  const { T, choices, native, files } = fixture()
  choices.push(4)
  await T.exportFullSearchConfig()
  assert.equal(files.size, 1)
  T.searchRootConfigs = config('changed')
  choices.push(4, 1)
  await T.importFullSearchConfig()
  assert.equal(T.searchRootConfigs.roots.default.id, 'local')
  native.chosenFile = null
  assert.equal(await T.importSearchConfigFrom('file'), false)
  native.writeJSON = () => false
  assert.equal(await T.exportSearchConfigTo('file'), false)
  assert.equal(native.chosenFile, null)
})

test('merge preserves both colliding roots, group bindings and order on retries', async () => {
  const { T, native, choices } = fixture()
  T.searchRootConfigs.rootGroups.Keep = { name: 'Keep', roots: ['default'] }
  const incoming = config('foreign')
  incoming.roots.extra = { id: 'extra' }
  incoming.rootsOrder = ['missing', 'default', 'default']
  incoming.rootGroups = { Imported: { roots: ['default', 'extra', 'missing'] }, Empty: { roots: [] } }
  native.clipboardText = JSON.stringify({ searchConfig: incoming })
  for (let i = 0; i < 2; i++) {
    choices.push(2)
    assert.equal(await T.importSearchConfigFrom('clipboard'), true)
    choices.length = 0
    const saved = plain(T.searchRootConfigs)
    assert.equal(saved.roots.default.id, 'local')
    assert.deepEqual(saved.rootGroups.Keep.roots, ['default'])
    assert.deepEqual(saved.rootGroups.Imported.roots.map(key => saved.roots[key].id), ['foreign', 'extra'])
    assert.deepEqual(saved.rootsOrder.map(key => saved.roots[key].id), ['local', 'foreign', 'extra'])
    assert.deepEqual(saved.rootGroups.Empty.roots, [])
  }
})

test('invalid input, cancelled import and rejected storage preserve live and durable selections', async () => {
  const { T, local, choices, native } = fixture()
  const old = JSON.stringify(T.searchRootConfigs)
  for (const damage of [{ roots: { bad: null } }, { roots: [], rootsOrder: [] }]) {
    native.clipboardText = JSON.stringify({ searchConfig: damage })
    choices.push(1)
    assert.equal(await T.importSearchConfigFrom('clipboard'), false)
    choices.length = 0
    assert.equal(JSON.stringify(T.searchRootConfigs), old)
  }
  native.clipboardText = JSON.stringify({ searchConfig: config('foreign') })
  choices.push(0)
  assert.equal(await T.importSearchConfigFrom('clipboard'), false)
  local.setObjectForKey = () => {}
  choices.push(1)
  assert.equal(await T.importSearchConfigFrom('clipboard'), false)
  assert.equal(JSON.stringify(T.searchRootConfigs), old)
  assert.equal(local.objectForKey(liveKey), old)
})

test('replace restores temporary scope and switches back to the permanent scope from legacy backups', async () => {
  const { T, native, choices } = fixture()
  T.searchRootConfigs.tempRoot = { id: 'temporary', name: 'Tmp' }
  await T.exportSearchConfigTo('clipboard')
  T.searchRootConfigs = config('changed')
  T.searchRootConfigs.enableRegexSearch = false
  choices.push(1)
  assert.equal(await T.importSearchConfig(), true)
  assert.deepEqual(Array.from(T.getLastUsedRootIds()), ['temporary'])
  assert.equal(T.searchRootConfigs.enableRegexSearch, true)
  native.clipboardText = JSON.stringify({ version: '1.0', roots: { old: { id: 'old' } },
    lastUsedRoot: 'old', settings: { ignorePrefix: true } })
  choices.push(1)
  assert.equal(await T.importSearchConfig(), true)
  assert.deepEqual(Array.from(T.getLastUsedRootIds()), ['old'])
  assert.equal(T.tempRootInfo, null)
  assert.equal(T.searchRootConfigs.ignorePrefix, true)
})

test('one unreadable or malformed store cannot discard its healthy peer', () => {
  const { T, cloud, local, context } = fixture()
  context.toolbarConfig.iCloudSync = true
  const newer = { ...config('newer'), lastModified: '10' }
  local.setObjectForKey(JSON.stringify({ ...config('local'), lastModified: '9' }), liveKey)
  cloud.setObjectForKey(JSON.stringify(newer), liveKey)
  assert.equal(T.loadSearchConfig().roots.default.id, 'newer')
  cloud.setObjectForKey(JSON.stringify({ roots: { bad: null }, lastModified: 20 }), liveKey)
  assert.equal(T.loadSearchConfig().roots.default.id, 'local')
  cloud.objectForKey = () => { throw new Error('cloud unavailable') }
  assert.equal(T.loadSearchConfig().roots.default.id, 'local')
  cloud.objectForKey = () => JSON.stringify(newer)
  local.objectForKey = () => { throw new Error('local unavailable') }
  assert.equal(T.loadSearchConfig().roots.default.id, 'newer')
})

test('replace restores mode, merge keeps mode, root storage failure rolls back the independent preference', async () => {
  const { T, local, native, choices } = fixture()
  local.removeObjectForKey = key => local.entries.delete(key)
  T.saveSearchConfig({ mode: 'full', useSynonyms: true, useExclusion: true })
  await T.exportSearchConfigTo('clipboard')
  const backup = native.clipboardText
  T.saveSearchConfig({ mode: 'exclude', useSynonyms: false, useExclusion: true })
  choices.push(2)
  assert.equal(await T.importSearchConfig(), true)
  assert.equal(T.getSearchConfig().mode, 'exclude')
  choices.push(1)
  assert.equal(await T.importSearchConfig(), true)
  assert.deepEqual(plain(T.getSearchConfig()).useSynonyms, true)
  assert.equal(T.getSearchConfig().mode, 'full')
  const write = local.setObjectForKey.bind(local)
  local.setObjectForKey = (value, key) => { if (key !== liveKey) write(value, key) }
  const other = JSON.parse(backup)
  other.searchConfig.roots.default.id = 'different'
  native.clipboardText = JSON.stringify(other)
  for (const previous of [JSON.stringify({ mode: 'synonym' }), undefined]) {
    local.entries.set('KnowledgeBaseTemplate_SearchModeConfig', previous)
    choices.push(1)
    assert.equal(await T.importSearchConfig(), false)
    assert.equal(local.objectForKey('KnowledgeBaseTemplate_SearchModeConfig'), previous)
    assert.equal(T.searchRootConfigs.roots.default.id, 'local')
  }
})

test('native boolean conflict confirmation and edits made while a dialog is open', async () => {
  const { T, choices, native } = fixture()
  T.searchRootConfigs.rootGroups.Keep = { name: 'Keep', roots: ['default'] }
  const incoming = config('foreign')
  incoming.rootGroups.Keep = { roots: ['default'] }
  native.clipboardText = JSON.stringify({ searchConfig: incoming })
  native.confirm = async () => true
  choices.push(2, 2)
  await T.importFullSearchConfig()
  const target = T.searchRootConfigs.rootGroups.Keep.roots[0]
  assert.equal(T.searchRootConfigs.roots[target].id, 'foreign')
  native.userSelect = async () => {
    T.searchRootConfigs.roots.default.name = 'renamed while waiting'
    return 1
  }
  assert.equal(await T.importSearchConfig(), false)
  assert.equal(T.searchRootConfigs.roots.default.name, 'renamed while waiting')
})

test('legacy live cloud data and intentionally empty backup survive a cold reload', async () => {
  const { T, cloud, choices, native, context } = fixture()
  cloud.setObjectForKey(JSON.stringify(config('legacy')), liveKey)
  choices.push(1)
  assert.equal(await T.importSearchConfigFrom('iCloud'), true)
  assert.equal(T.searchRootConfigs.roots.default.id, 'legacy')
  context.toolbarConfig.iCloudSync = true
  cloud.setObjectForKey = () => { throw new Error('offline') }
  native.clipboardText = JSON.stringify({ searchConfig: { roots: {} } })
  choices.push(1)
  assert.equal(await T.importSearchConfig(), true)
  T.searchRootConfigs = null
  T.getConfiguredReference = () => 'fixture-personal-default'
  assert.deepEqual(Object.keys(T.initSearchConfig().roots), [])
})

test('file import reads the chosen document using the native asynchronous picker', async () => {
  const { T, choices, native, files } = fixture()
  files.set('/selected.json', JSON.stringify({ version: '1.0', roots: { saved: { id: 'from-file' } }, lastUsedRoot: 'saved' }))
  native.chosenFile = '/selected.json'
  choices.push(1)
  assert.equal(await T.importSearchConfigFrom('file'), true)
  assert.deepEqual(Array.from(T.getLastUsedRootIds()), ['from-file'])
})

test('both silent and throwing local writes leave memory and storage at the prior selection', async () => {
  for (const failure of ['silent', 'throw', 'after-write']) {
    const { T, choices, native, local } = fixture()
    const previous = local.objectForKey(liveKey)
    const store = local.setObjectForKey.bind(local)
    let first = true
    local.setObjectForKey = (value, key) => {
      if (!first) return store(value, key)
      first = false
      if (failure === 'after-write') store(value, key)
      if (failure !== 'silent') throw new Error('interrupted store')
    }
    native.clipboardText = JSON.stringify({ searchConfig: config('replacement') })
    choices.push(1)
    assert.equal(await T.importSearchConfig(), false, failure)
    assert.equal(local.objectForKey(liveKey), previous, failure)
    assert.equal(T.searchRootConfigs.roots.default.id, 'local', failure)
  }
})
