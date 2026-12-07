'use strict'
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { harness } = require('./research-core-regression')

async function registryTests() {
  const h = harness(), anchor = h.add('anchor'), receiver = h.add('receiver', '归类')
  receiver.acceptType = '命题'
  const originalTitle = anchor.noteTitle
  await h.command('registerProject', { anchorNoteId: anchor.noteId, title: '原课题' })
  await h.command('startProject', { projectId: anchor.noteId })
  await h.command('setReceiver', { noteId: receiver.noteId })
  const receiverBefore = h.service.state(h.main).receiver
  const title = '  连续函数的最值\n核对区间条件与反例  '
  const renamed = await h.command('registerProject', { anchorNoteId: anchor.noteId, title, expectedTitle: '原课题' })
  assert.equal(renamed.projects.length, 1)
  assert.equal(renamed.project.title, title.trim())
  assert.equal(renamed.project.id, anchor.noteId)
  assert.equal(renamed.activeProject.id, anchor.noteId)
  assert.equal(renamed.activeProject.title, title.trim())
  assert.deepEqual(renamed.receiver, receiverBefore)
  assert.equal(anchor.noteTitle, originalTitle, 'A display-name change never edits the anchor card')
  const savedBefore = JSON.stringify(h.saved())
  for (const [payload, error] of [
    [{ title: '新名称', expectedTitle: '原课题' }, /project-changed/],
    [{ title: ' \n\t ' }, /project-title-missing/],
    [{ title: '长'.repeat(501) }, /project-title-too-long/],
  ]) await assert.rejects(h.command('registerProject', { anchorNoteId: anchor.noteId, ...payload }), error)
  const unregistered = h.add('unregistered')
  await assert.rejects(h.command('registerProject', { anchorNoteId: unregistered.noteId, title: '不能意外新建', expectedTitle: '已被移除' }), /project-unavailable/)
  assert.equal(JSON.stringify(h.saved()), savedBefore, 'Invalid or stale edits leave the persisted registry untouched')
  const max = '题'.repeat(500)
  assert.equal((await h.command('registerProject', { anchorNoteId: anchor.noteId, title: max, expectedTitle: title.trim() })).project.title, max)
  const legacy = h.add('legacy')
  legacy.noteTitle = '旧'.repeat(510)
  assert.equal((await h.command('registerProject', { anchorNoteId: legacy.noteId })).project.title, legacy.noteTitle.slice(0, 500), 'Omitted title retains legacy registration behavior')
  const restored = harness(h.saved())
  restored.add(anchor.noteId)
  assert.equal(restored.service.state(restored.main).projects[0].title, max)
}

async function inboxTests() {
  const h = harness()
  let mode = 'broad', reads = 0
  h.deps.collectionMode = () => mode
  h.deps.defaultAnchor = () => { throw Error('A read must not initialize or route Inbox') }
  h.deps.inboxInfo = () => { reads += 1; return { noteId: 'inbox', notebookId: 'study', title: '完整\nInbox', available: true, reason: '' } }
  const state = await h.command('getState')
  assert.equal(state.inbox.title, '完整\nInbox')
  assert.equal(reads, 1)
  assert.equal(h.saved(), undefined)
  for (mode of ['intensive', 'research', '']) {
    assert.equal(Object.hasOwn(await h.command('getState'), 'inbox'), false)
  }
  assert.equal(reads, 1, 'Other scenes do not inspect Inbox')
  delete h.deps.inboxInfo; mode = 'broad'
  assert.equal(Object.hasOwn(await h.command('getState'), 'inbox'), false, 'Older injected adapters retain their existing state shape')
}

async function nativeAdapterTests() {
  const win = {}, notes = new Map(), stored = new Map(), responses = []
  const cached = { noteId: 'cached', note: {}, notebookId: 'study', noteTitle: '完整的缓存标题\n保留换行' }
  const configured = { noteId: 'configured', note: {}, notebookId: 'study', noteTitle: '配置标题' }
  notes.set('configured-url', configured); notes.set('anchor', { noteId: 'anchor', note: {}, notebookId: 'study', noteTitle: '入口卡原题' })
  const instance = { window: win, classInputRootNote: cached, classDateNotes: ['keep'], classTodayNote: { id: 'keep' }, ensureInboxAutoMoveTargets() { throw Error('Do not reset routing caches while reading') } }
  const config = { referenceNoteIds: { roots: { classInput: 'configured-url' } } }
  let saves = 0, mode = 'broad'
  const context = { module: { exports: {} }, console: { log() {} },
    Application: { sharedInstance: () => ({ studyController: () => ({ notebookController: { notebookId: 'study' } }) }) },
    MNUtil: { currentWindow: win, currentNotebookId: 'study', postNotification: (name, info) => responses.push(JSON.parse(info.json)) },
    MNNote: { new: id => notes.get(id) },
    KnowledgeBaseConfig: { config, save: () => saves++ },
    KnowledgeBaseTemplate: { getReadingScene: () => mode, getConfiguredReference: () => config.referenceNoteIds.roots.classInput || '' },
    NSUserDefaults: { standardUserDefaults: () => ({ objectForKey: k => stored.get(k), setObjectForKey: (v, k) => stored.set(k, v) }) },
  }
  vm.createContext(context)
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseResearchCore.js'), 'utf8'), context)
  const core = context.module.exports, native = core.getRuntime()
  const state = async () => JSON.parse(JSON.stringify(await native.dispatch(instance, { version: 1, requestId: 'state', command: 'getState', notebookId: 'study' })))
  const before = { config: JSON.stringify(config), dates: instance.classDateNotes, today: instance.classTodayNote, registry: stored.get('MNKB_ResearchCore_v1') }
  assert.equal((await state()).inbox.noteId, 'cached', 'Match actual routing priority when a valid cached target exists')
  assert.equal((await state()).inbox.title, cached.noteTitle)
  delete instance.classInputRootNote
  assert.equal((await state()).inbox.noteId, 'configured')
  configured.notebookId = 'other-study'
  const foreign = (await state()).inbox
  assert.equal(foreign.available, false); assert.equal(foreign.reason, 'different-notebook')
  configured.note = null
  assert.equal((await state()).inbox.reason, 'note-unavailable')
  config.referenceNoteIds.roots.classInput = ''
  assert.equal((await state()).inbox.reason, 'not-configured')
  config.referenceNoteIds.roots.classInput = 'configured-url'
  assert.equal(JSON.stringify(config), before.config)
  assert.equal(instance.classDateNotes, before.dates); assert.equal(instance.classTodayNote, before.today)
  assert.equal(saves, 0); assert.equal(stored.get('MNKB_ResearchCore_v1'), before.registry)
  mode = 'research'
  async function notify(payload) {
    await core.handleNotification(instance, { userInfo: { window: win, json: JSON.stringify({ version: 1, requestId: 'title', command: 'registerProject', notebookId: 'study', payload }) } })
    return responses.at(-1)
  }
  assert.equal((await notify({ anchorNoteId: 'anchor', title: '旧名' })).ok, true)
  assert.equal((await notify({ anchorNoteId: 'anchor', title: '多行\n课题名', expectedTitle: '旧名' })).result.project.title, '多行\n课题名')
  const conflict = await notify({ anchorNoteId: 'anchor', title: '过期写入', expectedTitle: '旧名' })
  assert.equal(conflict.ok, false); assert.equal(conflict.error.code, 'project-changed', 'Notification decoding preserves expectedTitle')
  assert.equal((await notify({ anchorNoteId: 'anchor', title: ' '.repeat(5) })).error.code, 'project-title-missing')
  assert.equal((await notify({ anchorNoteId: 'anchor', title: '题'.repeat(501) })).error.code, 'project-title-too-long')
}

;(async () => {
  await registryTests(); await inboxTests(); await nativeAdapterTests()
  console.log('Scene panel state: read-only Inbox, full multiline project names, legacy upsert, conflict protection and native protocol decoding passed')
})().catch(error => { console.error(error); process.exitCode = 1 })
