'use strict'
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

const source = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8')
const key = 'KnowledgeBaseTemplate_ProofTemplates'
const entry = (id, fields = {}) => ({ id, name: id, type: 'equivalence',
  forwardTemplate: '{A} implies {B}', reverseTemplate: '{B} implies {A}', enabled: true, ...fields })
const library = (...templates) => ({ version: '1.0', lastModified: 10, templates })
function store() {
  return { values: new Map(), objectForKey(k) { return this.values.get(k) }, setObjectForKey(v, k) { this.values.set(k, v) },
    removeObjectForKey(k) { this.values.delete(k) }, synchronize() { return true } }
}
function fixture(...initial) {
  const local = store(), cloud = store(), choices = [], inputs = [], hud = [], notes = new Map(), files = new Map()
  let sequence = 0
  const native = { dbFolder: '/example', currentNotebookId: 'study', currentWindow: {}, tempFolder: '/tmp',
    UUID: () => String(++sequence), userSelect: async () => choices.shift() ?? 0, confirm: async () => choices.shift() ?? false,
    showHUD: msg => hud.push(msg), addErrorLog() {}, getNoteById: id => notes.get(id), undoGrouping: fn => fn(),
    readText: p => files.get(p), writeJSON(p, data) { files.set(p, JSON.stringify(data)); return true },
    saveFile(p) { this.chosen = p }, importFile: async () => native.chosen,
    db: { deleteBookNote(id) {
      const row = notes.get(id)
      if (row?.parentNote) row.parentNote.childNotes = row.parentNote.childNotes.filter(c => c !== row)
      notes.delete(id)
    } },
  }
  function card(id, title, notebookId) {
    const row = { noteId: id, noteTitle: title, notebookId, childNotes: [], refresh() {}, realGroupNoteForTopicId() { return this },
      addChild(child) { child.parentNote = this; this.childNotes.push(child) } }
    notes.set(id, row)
    return row
  }
  const parent = card('target', 'parent', 'study')
  const MNNote = { new(arg) {
    if (!arg || arg.noteId) return arg
    if (typeof arg === 'string') return notes.get(arg)
    return card('child-' + ++sequence, arg.title, arg.notebookId || native.currentNotebookId)
  } }
  const ctx = vm.createContext({ MNUtil: native, MNNote,
    KnowledgeBaseUtils: { emitRuntimeLog() {} }, toolbarConfig: { iCloudSync: true },
    NSUserDefaults: { standardUserDefaults: () => local }, NSUbiquitousKeyValueStore: { defaultStore: () => cloud } })
  vm.runInContext(source.slice(source.indexOf('// https://github.com/vinta/pangu.js'), source.indexOf('class ProofParser')), ctx)
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBasePlanRuntime.js'), 'utf8'), ctx)
  vm.runInContext(source.slice(0, source.indexOf('\nclass KnowledgeBaseIndexer')) + '\nthis.T=KnowledgeBaseTemplate;', ctx)
  if (initial.length) local.values.set(key, JSON.stringify(library(...initial)))
  const T = ctx.T
  T.showInputDialog = async () => inputs.shift() ?? null
  return { T, native, MNNote, parent, notes, choices, inputs, hud, local, cloud, files, ctx }
}

test('first use reads built-ins once without recursive persistence', () => {
  const { T, local } = fixture()
  let reads = 0
  local.objectForKey = () => { if (++reads > 4) throw new Error('recursive read'); return undefined }
  assert.equal(T.getEnabledProofTemplates().length, 2)
  assert.ok(reads <= 2, String(reads))
  assert.equal(local.values.size, 0)
})

test('a corrupt local copy cannot mask the valid cloud library or overwrite it on read', () => {
  const { T, local, cloud } = fixture()
  local.values.set(key, '{')
  cloud.values.set(key, JSON.stringify(library(entry('cloud'))))
  assert.deepEqual(Array.from(T.getProofTemplates(), x => x.id), ['cloud'])
  assert.equal(local.values.get(key), '{')
})

test('latest valid synchronized library wins, including a deliberate empty library', () => {
  const { T, local, cloud, ctx } = fixture(entry('older'))
  cloud.values.set(key, JSON.stringify({ ...library(), lastModified: '11' }))
  assert.equal(T.getProofTemplates().length, 0)
  ctx.toolbarConfig.iCloudSync = false
  T.proofTemplates = null
  assert.equal(T.getProofTemplates()[0].id, 'older')
  local.values.set(key, JSON.stringify({ templates: [null] }))
  T.proofTemplates = null
  assert.equal(T.getEnabledProofTemplates().length, 2)
})

test('placeholders are prompted from active directions and input is inserted literally once', async () => {
  const { T, choices, inputs, parent } = fixture(entry('one', { forwardTemplate: 'B={B}', reverseTemplate: 'A={A}, B={B}' }))
  choices.push(1)
  inputs.push('x{B}$&', 'y$&')
  await T.addEquivalenceProof(parent)
  assert.deepEqual(parent.childNotes.map(n => n.noteTitle), ['B=y$&', 'A=x{B}$&, B=y$&'])
})

test('unused reverse template does not prompt for an implication', async () => {
  const { T, choices, inputs, parent } = fixture(entry('one', { type: 'implication', forwardTemplate: 'fixed', reverseTemplate: '{B}' }))
  choices.push(1)
  await T.addEquivalenceProof(parent)
  assert.deepEqual(parent.childNotes.map(n => n.noteTitle), ['fixed'])
  assert.equal(inputs.length, 0)
})

test('a changed window, notebook, database or deleted parent receives no new cards', async () => {
  for (const change of [f => { f.native.currentWindow = {} }, f => { f.native.currentNotebookId = 'other' },
    f => { f.native.dbFolder = '/other' }, f => f.notes.delete('target')]) {
    const f = fixture(entry('one'))
    f.choices.push(1)
    f.T.showInputDialog = async () => { change(f); return 'term' }
    await f.T.addEquivalenceProof(f.parent)
    assert.equal(f.parent.childNotes.length, 0)
    assert.ok(f.notes.size <= 1)
  }
})

test('failure on the second creation or attachment leaves existing children alone', async () => {
  for (const failure of ['create', 'attach']) {
    const f = fixture(entry('one'))
    const create = f.MNNote.new
    const existing = create({ title: 'keep' })
    f.parent.addChild(existing)
    let count = 0
    if (failure === 'create') f.MNNote.new = arg => arg?.title !== undefined && ++count === 2 ? undefined : create(arg)
    else {
      const attach = f.parent.addChild.bind(f.parent)
      f.parent.addChild = child => { if (++count === 1) attach(child) }
    }
    f.choices.push(1); f.inputs.push('a', 'b')
    await f.T.addEquivalenceProof(f.parent)
    assert.deepEqual([...f.notes.keys()], [f.parent.noteId, existing.noteId])
    assert.deepEqual(f.parent.childNotes.map(n => n.noteId), [existing.noteId])
    assert.ok(!f.hud.some(s => s.includes('已添加')))
  }
})

test('late or duplicate undo callback cannot create extra cards', async () => {
  for (const late of [false, true]) {
    const f = fixture(entry('one'))
    let callback
    f.native.undoGrouping = fn => { callback = fn; if (!late) { fn(); fn() } }
    f.choices.push(1); f.inputs.push('a', 'b')
    await f.T.addEquivalenceProof(f.parent)
    callback()
    assert.equal(f.parent.childNotes.length, late ? 0 : 2)
  }
})

test('cancel discards edits and an ignored write leaves the current library intact', async () => {
  const f = fixture(entry('one'))
  f.choices.push(1, 0); f.inputs.push('unsaved')
  await f.T.editTemplate(f.T.getProofTemplates()[0])
  assert.equal(f.T.getProofTemplates()[0].name, 'one')
  f.local.setObjectForKey = () => {}
  f.choices.push(1)
  await f.T.toggleTemplateBySelection()
  assert.equal(f.T.proofTemplates.templates[0].enabled, true)
  assert.ok(!f.hud.some(s => s.includes('已禁用')))
})

test('delete confirmation cannot remove a template changed by another editor', async () => {
  const f = fixture(entry('one'))
  f.choices.push(1)
  f.native.confirm = async () => {
    f.local.values.set(key, JSON.stringify({ ...library(entry('one', { name: 'updated elsewhere' })), lastModified: 99 }))
    return true
  }
  await f.T.deleteTemplateBySelection()
  assert.equal(JSON.parse(f.local.values.get(key)).templates[0].name, 'updated elsewhere')
})

test('manager exports and restores a library through the native file picker', async () => {
  const f = fixture(entry('one'))
  f.choices.push(6, 8)
  await f.T.manageProofTemplates()
  assert.equal(f.files.size, 1)
  const data = JSON.parse(f.files.get(f.native.chosen))
  assert.equal(data.templates[0].id, 'one')
  data.templates[0].name = 'restored'
  f.files.set(f.native.chosen, JSON.stringify(data))
  f.choices.push(5, true, 8)
  await f.T.manageProofTemplates()
  assert.equal(JSON.parse(f.local.values.get(key)).templates[0].name, 'restored')
})

test('confirmed edits preserve concurrent changes to other templates', async () => {
  const f = fixture(entry('one'), entry('two'))
  const initial = f.T.getProofTemplates()[0]
  f.choices.push(1, 5)
  f.T.showInputDialog = async () => {
    const newer = library(entry('one'), entry('two', { name: 'other edit' }))
    f.local.values.set(key, JSON.stringify({ ...newer, lastModified: 100 }))
    return 'new name'
  }
  await f.T.editTemplate(initial)
  assert.deepEqual(JSON.parse(f.local.values.get(key)).templates.map(t => t.name), ['new name', 'other edit'])
})

test('invalid or cancelled file import preserves existing templates; failed export opens no panel', async () => {
  const f = fixture(entry('one'))
  const old = f.local.values.get(key)
  for (const payload of ['{', JSON.stringify(library(entry('dup'), entry('dup'))), JSON.stringify(library())]) {
    f.native.chosen = '/selected'
    f.files.set('/selected', payload)
    f.choices.push(5)
    if (payload === JSON.stringify(library())) f.choices.push(false)
    f.choices.push(8)
    await f.T.manageProofTemplates()
    assert.equal(f.local.values.get(key), old)
    f.choices.length = 0
  }
  delete f.native.chosen
  f.native.writeJSON = () => true
  f.choices.push(6, 8)
  await f.T.manageProofTemplates()
  assert.equal(f.native.chosen, undefined)
})

test('template disabled during entry cannot be applied, and interrupted cleanup is reported', async () => {
  const changed = fixture(entry('one'))
  changed.choices.push(1)
  changed.T.showInputDialog = async () => {
    changed.local.values.set(key, JSON.stringify(library(entry('one', { enabled: false }))))
    return 'input'
  }
  await changed.T.addEquivalenceProof(changed.parent)
  assert.equal(changed.notes.size, 1)

  const failed = fixture(entry('one'))
  failed.choices.push(1); failed.inputs.push('a', 'b')
  failed.parent.addChild = () => {}
  failed.native.db.deleteBookNote = () => {}
  await failed.T.addEquivalenceProof(failed.parent)
  assert.equal(failed.notes.size, 2)
  assert.match(failed.hud.at(-1), /未能回收/)
})

test('native refresh can fail after commit or the native group can roll back after the callback', async () => {
  for (const rollback of [false, true]) {
    const f = fixture(entry('one'))
    f.choices.push(1); f.inputs.push('a', 'b')
    f.native.undoGrouping = fn => {
      fn()
      if (rollback) for (const child of [...f.parent.childNotes]) f.native.db.deleteBookNote(child.noteId)
      else throw new Error('refresh failed after commit')
    }
    assert.equal(await f.T.addEquivalenceProof(f.parent), !rollback)
    assert.equal(f.parent.childNotes.length, rollback ? 0 : 2)
  }
})
