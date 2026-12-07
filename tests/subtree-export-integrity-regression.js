'use strict'
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const test = require('node:test')

const source = fs.readFileSync(resolveRuntimePath('main.js'), 'utf8')
const start = source.indexOf('  const SUBTREE_EXPORT_SCHEMA')
const end = source.indexOf('\n  /**', source.indexOf('prototype.exportSubtreeContext =', start))
assert.ok(start !== -1 && end > start)
const script = new vm.Script(source.slice(start, end))
const root = (fields = {}) => ({ noteId: 'root', noteTitle: 'Root', ...fields })
const photo = (paint) => ({ type: 'PaintNote', paint })
function fixture(note, options = {}) {
  const events = { hud: [], clipboard: [], writes: [], panels: [], reads: [] }
  const native = {
    tempPath: '/example', showHUD: message => events.hud.push(message),
    copy(text) { events.clipboard.push(text) },
    saveFile(file, uti) { events.panels.push([file, uti]) },
    ...options.native,
  }
  const utils = {
    log() {}, addErrorLog() {},
    writeTextFile(file, text) { events.writes.push([file, text]); return true },
    ...options.utils,
  }
  function Addon() {}
  script.runInNewContext({
    MNKnowledgeBaseClass: Addon, MNUtil: native, KnowledgeBaseUtils: utils, Date: options.clock || Date,
    MNNote: { getFocusNote: () => note, new: options.wrap || (value => value) },
  })
  const addon = new Addon()
  addon.getCommentManagerMediaBase64 = hash => {
    events.reads.push(hash)
    return options.images?.[hash] || ''
  }
  addon.getCommentManagerDrawingPreview = hash => ({ dataURI: options.drawings?.[hash] || '' })
  return { addon, events, run: format => addon.exportSubtreeContext(format) }
}

test('single-media omissions keep metadata but remove the bytes from the serialized JSON', async () => {
  const bytes = 'A'.repeat(4 * 1024 * 1024)
  const fx = fixture(root({ comments: [photo('big')], getMDContent: () => '[image](' + bytes + ')' }), { images: { big: bytes } })
  const { content, payload } = await fx.run('json')
  assert.equal(payload.stats.omittedMediaCount, 1)
  assert.ok(content.length < 4096, 'omitted bytes remain in JSON')
  assert.equal(JSON.parse(content).nodes[0].media[0].dataURI, '')
  assert.equal(fx.events.writes[0][1], fx.events.clipboard[0])
})

test('attachments rejected by the whole-tree limit contain no data', async () => {
  const bytes = 'A'.repeat(4 * 1024 * 1024 - 128)
  const children = Array.from({ length: 9 }, (_, i) => ({ noteId: 'child-' + i, comments: [photo('img')] }))
  const note = root({ childNotes: children })
  const { addon } = fixture(note, { images: { img: bytes } })
  const payload = await addon.buildSubtreeExportPayload(note)
  const media = payload.nodes.flatMap(node => node.media)
  assert.equal(payload.stats.omittedMediaCount, 1)
  assert.equal(media.reduce((total, item) => total + item.dataURI.length, 0), payload.stats.mediaChars)
  assert.ok(!media.at(-1).included && !media.at(-1).dataURI)
})

test('two images with the same header are independently recoverable', async () => {
  const prefix = '/9j/' + 'A'.repeat(152)
  const images = { one: prefix + 'BBBB', two: prefix + 'CCCC' }
  const note = root({ comments: [photo('one'), photo('two')], getMDContent: () => '[image](' + images.one + ')' })
  for (const format of ['json', 'markdown']) {
    const { content, payload } = await fixture(note, { images }).run(format)
    assert.ok(content.includes(images.one) && content.includes(images.two), 'second image missing')
    assert.equal(payload.nodes[0].media[0].embeddedInContent, true)
    assert.equal(payload.nodes[0].media[1].embeddedInContent, false)
  }
})

test('retain ordinary links and display even small SDK PNG images with their actual type', async () => {
  const bytes = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3y8AAAAASUVORK5CYII='
  const ordinary = '[chapter](' + 'a'.repeat(160) + ')'
  const note = root({ comments: [photo('png')], getMDContent: () => ordinary + '\n[image](' + bytes + ')' })
  const { payload, content } = await fixture(note, { images: { png: bytes } }).run('markdown')
  assert.ok(content.includes(ordinary), 'relative link changed')
  assert.ok(content.includes('![image](data:image/png;base64,' + bytes + ')'))
  assert.equal(payload.nodes[0].media[0].mimeType, 'image/png')
  assert.equal(payload.stats.mediaChars, 'data:image/png;base64,'.length + bytes.length)
})

test('preserve repeated comment and excerpt media references while reading the shared attachment once', async () => {
  const note = root({ comments: [photo('p'), { type: 'LinkNote', q_hpic: { paint: 'p' } }], excerptPic: { paint: 'p' }, excerpt: { imageHash: 'p' } })
  const fx = fixture(note, { images: { p: '/9j/AA==' } })
  const { nodes } = (await fx.run('json')).payload
  assert.deepEqual(Array.from(nodes[0].comments, row => row.media[0]?.hash), ['p', 'p'])
  assert.equal(nodes[0].media.length, 1)
  assert.deepEqual(Array.from(nodes[0].media[0].references, ref => ref.source), ['comment', 'merged-comment', 'excerpt'])
  assert.deepEqual(fx.events.reads, ['p'])
})

test('read native indexed children and comments without losing healthy siblings', async () => {
  const bridge = rows => ({
    length: rows.length, count: () => rows.length,
    objectAtIndex(i) { if (rows[i] === null) throw Error('unreadable row'); return rows[i] },
  })
  const children = bridge([root({ noteId: 'a' }), null, root({ noteId: 'b' })])
  const note = root({ comments: bridge([{ text: 'one' }, { text: 'two' }]), childNotes: children })
  for (const format of ['markdown', 'json']) {
    const fx = fixture(note)
    const { payload, content } = await fx.run(format)
    assert.deepEqual(Array.from(payload.nodes, n => n.id), ['root', 'a', 'b'])
    assert.deepEqual(Array.from(payload.nodes[0].comments, c => c.text), ['one', 'two'])
    assert.equal(payload.nodes[2].order, 2)
    assert.equal(payload.stats.failedCount, 1)
    assert.match(content, /读取子卡片失败/)
    assert.match(fx.events.hud.at(-1), /读取异常 1 项/)
  }
})

test('recover the native child collection when the SDK array wrapper cannot enumerate it', async () => {
  const child = root({ noteId: 'child', comments: [{ text: 'kept' }] })
  const note = root({ note: { childNotes: { count: 1, objectAtIndex: () => child } } })
  Object.defineProperty(note, 'childNotes', { get() { return this.note.childNotes.map(value => value) } })
  const { payload } = await fixture(note).run('json')
  assert.deepEqual(Array.from(payload.nodes, n => n.id), ['root', 'child'])
  assert.equal(payload.stats.failedCount, 0)
})

test('clipboard and file outputs succeed independently, with accurate partial and total failure results', async () => {
  const fail = () => { throw Error('unavailable') }
  const file = fixture(root(), { native: { copy: fail } })
  const saved = await file.run('json')
  assert.ok(saved.success && saved.path)
  assert.equal(saved.copied, false)
  assert.equal(file.events.panels.length, 1)
  const copied = fixture(root(), { utils: { writeTextFile: fail } })
  const partial = await copied.run('markdown')
  assert.ok(partial.success && partial.copied)
  assert.equal(partial.path, '')
  assert.equal(copied.events.panels.length, 0)
  const panel = fixture(root(), { native: { saveFile: fail } })
  const staged = await panel.run('json')
  assert.ok(staged.path && staged.copied && staged.saveRequested === false)
  assert.match(panel.events.hud.at(-1), /未能打开保存面板/)
  const neither = fixture(root(), { native: { copy: fail }, utils: { writeTextFile: () => false } })
  assert.equal((await neither.run('json')).success, false)
  assert.doesNotMatch(neither.events.hud.at(-1), /已导出|已复制/)
})

test('long Unicode titles produce writable single-component filenames', async () => {
  for (const title of ['章'.repeat(80), 'A' + '📖'.repeat(80)]) {
    const fx = fixture(root({ noteTitle: title }), { utils: {
      writeTextFile(file) { return Buffer.byteLength(path.basename(file)) <= 255 },
    } })
    const result = await fx.run('markdown')
    assert.ok(result.path, 'file component exceeds 255 bytes')
    assert.doesNotMatch(result.path, /\uFFFD/u)
    assert.ok(result.path.isWellFormed())
  }
})

test('media limits also apply to the excerpt and original comment fields', async () => {
  const large = 'iVBORw0KGgo' + 'A'.repeat(4 * 1024 * 1024)
  const uri = 'data:image/png;base64,' + large
  const note = root({
    excerptText: 'caption ![excerpt](' + uri + ')',
    comments: [{ type: 'HtmlNote', text: 'text [image](' + large + ')', html: '<p>before<img src="' + uri + '">after</p>' }],
  })
  for (const format of ['markdown', 'json']) {
    const { content, payload } = await fixture(note).run(format)
    assert.ok(content.length < 4096, 'oversized bytes retained in comment or excerpt')
    assert.match(payload.nodes[0].comments[0].html, /before.*after/)
    assert.ok(content.includes('caption') && content.includes('text'))
  }
})

test('exports with the same title and clock tick receive separate temporary paths', async () => {
  class FixedDate extends Date { constructor() { super(0) } }
  const fx = fixture(root(), { clock: FixedDate })
  const results = await Promise.all([fx.run('json'), fx.run('json')])
  assert.ok(results.every(result => result.path))
  assert.notEqual(results[0].path, results[1].path)
})

test('raw focused and child cards use the SDK Markdown and comment projection when available', async () => {
  const child = { noteId: 'child' }
  const note = root({ childNotes: [child] })
  const wrap = raw => ({
    noteId: raw.noteId, note: raw, getMDContent: () => 'SDK-' + raw.noteId,
    comments: [{ type: 'TextNote', text: 'raw' }], MNComments: [{ type: 'textComment', text: 'wrapped' }],
  })
  const { payload } = await fixture(note, { wrap }).run('json')
  assert.deepEqual(Array.from(payload.nodes, n => n.contentMarkdown), ['SDK-root', 'SDK-child'])
  assert.deepEqual(Array.from(payload.nodes, n => n.comments[0].text), ['wrapped', 'wrapped'])
})

test('missing children are reported and cyclic or repeated edges do not duplicate nodes', async () => {
  const note = root()
  const child = root({ noteId: 'child', childNotes: [note] })
  note.childNotes = [null, child, child]
  const { payload } = await fixture(note).run('json')
  assert.deepEqual(Array.from(payload.nodes, n => n.id), ['root', 'child'])
  assert.equal(payload.stats.failedCount, 1)
  assert.deepEqual(Array.from(payload.nodes[1].path), [1])
})
