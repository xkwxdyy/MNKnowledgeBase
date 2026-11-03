#!/usr/bin/env node

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const addonRoot = path.resolve(__dirname, '..')
const source = fs.readFileSync(path.join(addonRoot, 'utils.js'), 'utf8')

function loadTemplate() {
  const registry = new Map()
  const context = {
    console,
    Map,
    Set,
    WeakMap,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Date,
    Math,
    Promise,
    MNUtil: {
      db: {
        createNoteWithTitleTopicid() {},
      },
      log() {},
      showHUD() {},
    },
    MNNote: {
      new(noteId) {
        return registry.get(String(noteId))
      },
      detachMergedSourceFromParent(sourceNote, targetNote, expectedParent) {
        assert.strictEqual(sourceNote.parentNote, expectedParent)
        assert.strictEqual(sourceNote.groupNoteId, targetNote.noteId)
        sourceNote.removeFromParent()
        return true
      },
    },
    KnowledgeBaseUtils: {
      addErrorLog(error) {
        throw error
      },
    },
    HtmlMarkdownUtils: {
      isHtmlMDComment() {
        return false
      },
    },
  }
  context.global = context
  context.globalThis = context
  context.__registry = registry

  const end = source.indexOf('\nclass KnowledgeBaseIndexer')
  assert.notEqual(end, -1, 'Cannot locate KnowledgeBaseTemplate')
  vm.createContext(context)
  vm.runInContext(
    `${source.slice(0, end)}\nthis.KnowledgeBaseTemplate = KnowledgeBaseTemplate;`,
    context,
    { filename: 'mnknowledgebase-utils.js' },
  )
  return context
}

function assertExcerptConversionRemovesOnlyTheStaleStructuralParent() {
  const context = loadTemplate()
  const Template = context.KnowledgeBaseTemplate
  const registry = context.__registry
  const currentDocument = { docId: 'GUIDE-DOC', pageNumber: 8 }
  const parent = {
    noteId: 'PARENT-1',
    notebookId: 'BOOK-1',
    docMd5: 'PARENT-DOC',
    startPage: 12,
    childNotes: [],
    createChildNote(config) {
      this.lastCreateConfig = config
      const target = {
        noteId: 'TARGET-1',
        noteTitle: config.title,
        notebookId: 'BOOK-1',
        // MNUtils defaults creation to the current document unless docId is explicit.
        docMd5: config.docId || currentDocument.docId,
        startPage: config.pageNumber ?? currentDocument.pageNumber,
        parentNote: this,
        childNotes: [],
        comments: [],
        moveTo(index) {
          this.movedTo = index
        },
      }
      this.childNotes.push(target)
      registry.set(target.noteId, target)
      return target
    },
  }
  const sourceNote = {
    noteId: 'SOURCE-1',
    notebookId: 'BOOK-1',
    docMd5: 'SOURCE-DOC',
    startPage: 3,
    noteTitle: 'Excerpt title',
    colorIndex: 2,
    excerptType: 'image',
    parentNote: parent,
    childNotes: [],
    comments: [],
    indexInBrotherNotes: 0,
    mergeInto(target) {
      this.groupNoteId = target.noteId
      target.comments.push({ type: 'LinkNote', noteid: this.noteId })
    },
    removeFromParent() {
      const index = this.parentNote.childNotes.indexOf(this)
      if (index >= 0) this.parentNote.childNotes.splice(index, 1)
      this.parentNote = null
      this.removeFromParentCalls = (this.removeFromParentCalls || 0) + 1
    },
  }
  parent.childNotes.push(sourceNote)
  registry.set(parent.noteId, parent)
  registry.set(sourceNote.noteId, sourceNote)

  const originals = {
    collect: Template.collectClassificationNotesForContainSync,
    parent: Template.getFirstClassificationParentNote,
    cleanup: Template.cleanupConvertedExcerptSourceLinks,
  }
  Template.collectClassificationNotesForContainSync = () => []
  Template.getFirstClassificationParentNote = () => null
  Template.cleanupConvertedExcerptSourceLinks = () => {}
  try {
    const converted = Template.toNoExcerptVersion(sourceNote)
    assert.strictEqual(converted.noteId, 'TARGET-1')
    assert.equal(parent.lastCreateConfig.docId, sourceNote.docMd5, 'Nested conversion must pass the source document to MNUtils')
    assert.equal(parent.lastCreateConfig.pageNumber, sourceNote.startPage)
    assert.equal(parent.lastCreateConfig.inheritDocMetaData, undefined, 'Parent metadata must not replace the source anchor')
    assert.equal(converted.docMd5, 'SOURCE-DOC')
    assert.equal(converted.startPage, 3)
    assert.strictEqual(converted.movedTo, 0)
    assert.strictEqual(sourceNote.removeFromParentCalls, 1)
    assert.deepStrictEqual(parent.childNotes.map(note => note.noteId), ['TARGET-1'])
    assert.equal(parent.lastCreateConfig._mnkbMakeCardDiagnostic, undefined)
    assert.equal(converted.comments[0].noteid, 'SOURCE-1')
  } finally {
    Template.collectClassificationNotesForContainSync = originals.collect
    Template.getFirstClassificationParentNote = originals.parent
    Template.cleanupConvertedExcerptSourceLinks = originals.cleanup
  }
}

function assertTopLevelExcerptConversion() {
  const context = loadTemplate()
  const Template = context.KnowledgeBaseTemplate
  Template.collectClassificationNotesForContainSync = () => []
  Template.getFirstClassificationParentNote = () => null
  Template.cleanupConvertedExcerptSourceLinks = () => {}
  const sourceNote = {
    noteId: 'ROOT-SOURCE', noteTitle: 'Root excerpt', notebookId: 'BOOK-1',
    docMd5: 'DOC-1', startPage: 3, colorIndex: 2,
    excerptType: 'image', parentNote: null, indexInBrotherNotes: -1,
    mergeInto(target) { target.comments.push({ type: 'LinkNote', noteid: this.noteId }) },
  }
  const target = { noteId: 'ROOT-TARGET', parentNote: null, comments: [],
    moveTo() { assert.fail('A root note cannot move through a parent') } }
  let createdConfig
  context.MNNote.new = config => { createdConfig = config; return target }
  assert.strictEqual(Template.toNoExcerptVersion(sourceNote), sourceNote, 'Legacy callers retain the root guard')
  const result = Template.toNoExcerptVersion(sourceNote, undefined, { allowTopLevel: true })
  assert.strictEqual(result, target)
  assert.equal(createdConfig.notebookId, 'BOOK-1')
  assert.equal(createdConfig.docId, 'DOC-1')
  assert.equal(createdConfig.pageNumber, 3)
  assert.equal(result.parentNote, null)
  assert.equal(result.comments[0].noteid, 'ROOT-SOURCE')
  assert.equal(result.kbSourceExcerptNoteId, 'ROOT-SOURCE')
  sourceNote.noteTitle = 'Title before failed creation'
  context.MNNote.new = () => null
  assert.throws(() => Template.toNoExcerptVersion(sourceNote, undefined, { allowTopLevel: true }), /non-excerpt-create-failed/)
  assert.equal(sourceNote.noteTitle, 'Title before failed creation')
}

function assertIncompleteSourceMetadataPreservesKnownDocument() {
  for (const nested of [false, true]) {
    for (const metadata of [{ docMd5: 'DOC', startPage: undefined }, { docMd5: 'DOC', startPage: NaN }, { docMd5: '', startPage: 3 }]) {
      const context = loadTemplate(), T = context.KnowledgeBaseTemplate
      T.collectClassificationNotesForContainSync = () => []
      T.getFirstClassificationParentNote = () => null
      T.cleanupConvertedExcerptSourceLinks = () => {}
      let createdConfig
      const target = { noteId: 'TARGET', comments: [], moveTo() {} }
      const create = config => {
        createdConfig = config
        target.docMd5 = config.docId || 'CURRENT-GUIDE-DOC'
        return target
      }
      const parent = nested ? { noteId: 'PARENT', createChildNote: create } : null
      const source = Object.assign({ noteId: 'SOURCE', notebookId: 'BOOK', noteTitle: 'Excerpt',
        excerptType: 'image', parentNote: parent, indexInBrotherNotes: 0,
        mergeInto(result) { result.comments.push({ type: 'LinkNote', noteid: this.noteId }) }
      }, metadata)
      context.MNNote.new = create
      T.toNoExcerptVersion(source, parent, { allowTopLevel: true })
      assert.equal(createdConfig.docId, metadata.docMd5 || undefined, 'A known source document must not depend on an available source page')
      assert.equal(createdConfig.pageNumber, undefined, 'An unavailable source page remains unspecified')
      assert.equal(target.docMd5, metadata.docMd5 || 'CURRENT-GUIDE-DOC')
    }
  }
}

function assertConversionRejectsIncompleteMergeAndReusesVerifiedTarget() {
  function fixture(fault) {
    const context = loadTemplate(), T = context.KnowledgeBaseTemplate
    T.collectClassificationNotesForContainSync = () => []
    T.getFirstClassificationParentNote = () => null
    T.cleanupConvertedExcerptSourceLinks = () => {}
    const targets = [], pins = []
    context.pinnerUtils = { updateCardPinsNoteId(...ids) { pins.push(ids) } }
    const parent = { noteId: 'PARENT', notebookId: 'BOOK', childNotes: [], createChildNote(config) {
      const target = { noteId: `TARGET-${targets.length}`, notebookId: 'BOOK', noteTitle: config.title,
        colorIndex: config.color, comments: [], childNotes: [], parentNote: this,
        moveTo(index) { this.movedTo = index } }
      targets.push(target); this.childNotes.push(target); context.__registry.set(target.noteId, target)
      return target
    } }
    const note = { noteId: 'SOURCE', notebookId: 'BOOK', parentNote: parent,
      noteTitle: fault === 'untitled' ? '' : 'Original title', colorIndex: 15,
      excerptType: 'image', excerptPic: { paint: 'synthetic' }, comments: [], childNotes: [],
      docMd5: 'DOC', startPage: 1, indexInBrotherNotes: 15,
      mergeInto(target) {
        if (fault === 'throw') throw new Error('synthetic merge failure')
        if (fault === 'noop' || fault === 'untitled') return
        if (this.groupNoteId) return
        this.groupNoteId = target.noteId
        target.comments.push({ type: 'LinkNote', noteid: fault === 'wrong-source' ? 'OTHER' : this.noteId })
      },
      removeFromParent() { parent.childNotes = parent.childNotes.filter(n => n !== this); this.parentNote = null }
    }
    parent.childNotes.push(note); context.__registry.set(note.noteId, note)
    return { T, context, parent, note, targets, pins }
  }
  for (const fault of ['noop', 'untitled', 'wrong-source', 'throw']) {
    const f = fixture(fault), title = f.note.noteTitle
    assert.throws(() => f.T.toNoExcerptVersion(f.note, f.parent), undefined, fault)
    assert.equal(f.note.noteTitle, title, `${fault}: preserve source title`)
    assert.equal(f.note.parentNote, f.parent, `${fault}: preserve source placement`)
    assert.equal(f.pins.length, 0, `${fault}: no false success pin update`)
    assert.equal(f.targets[0].movedTo, undefined, `${fault}: do not position an unverified target as the final card`)
    assert.equal(f.context.__registry.has('SOURCE'), true, `${fault}: retain source data`)
  }
  const f = fixture('success')
  const converted = f.T.toNoExcerptVersion(f.note, f.parent)
  assert.strictEqual(f.T.toNoExcerptVersion(f.note, f.parent), converted)
  assert.equal(f.targets.length, 1, 'repeated conversion must not allocate another empty card')
  assert.equal(f.pins.length, 1)
  assert.equal(converted.noteTitle, 'Original title')
  converted.comments = [{ type: 'LinkNote', noteid: 'OTHER' }]
  assert.throws(() => f.T.toNoExcerptVersion(f.note, f.parent), /non-excerpt-merged-source-unverified/)
  assert.equal(f.targets.length, 1, 'unverified group must reject before creation')
  converted.comments = [{ type: 'LinkNote', noteid: f.note.noteId }]
  converted.notebookId = 'FOREIGN'
  assert.throws(() => f.T.toNoExcerptVersion(f.note, f.parent), /non-excerpt-merged-source-unverified/)
  assert.equal(f.targets.length, 1, 'foreign group must reject before creation')
}

function assertConversionPreservesDescendantTrees() {
  for (const silentMoveFailure of [false, true]) {
    const context = loadTemplate(), T = context.KnowledgeBaseTemplate
    T.collectClassificationNotesForContainSync = () => []
    T.getFirstClassificationParentNote = () => null
    T.cleanupConvertedExcerptSourceLinks = () => {}
    let merges = 0
    const parent = { noteId: 'P', notebookId: 'BOOK', childNotes: [] }
    const sourceNote = { noteId: 'S', noteTitle: 'Source', notebookId: 'BOOK', parentNote: parent,
      excerptType: 'image', excerptPic: { paint: 'IMAGE' }, docMd5: 'DOC', startPage: 1,
      childNotes: [], comments: [], indexInBrotherNotes: 0,
      mergeInto(target) { merges++; this.groupNoteId = target.noteId; target.comments.push({ type: 'LinkNote', noteid: 'S' }) },
      removeFromParent() { parent.childNotes = parent.childNotes.filter(n => n !== this); this.parentNote = null },
    }
    const child = { noteId: 'C', notebookId: 'BOOK', parentNote: sourceNote, childNotes: [], comments: [{ text: 'Child proof' }] }
    const leaf = { noteId: 'L', parentNote: child, childNotes: [], comments: [{ text: 'Nested proof' }] }
    sourceNote.childNotes = [child]; child.childNotes = [leaf]; parent.childNotes = [sourceNote]
    const target = { noteId: 'T', notebookId: 'BOOK', parentNote: parent, childNotes: [], comments: [], moveTo() {},
      addChild(note) {
        if (silentMoveFailure) return this
        note.parentNote.childNotes = note.parentNote.childNotes.filter(n => n !== note)
        note.parentNote = this; this.childNotes.push(note); return this
      },
    }
    parent.createChildNote = () => { parent.childNotes.push(target); return target }
    for (const n of [parent, sourceNote, child, leaf, target]) context.__registry.set(n.noteId, n)
    if (silentMoveFailure) {
      assert.throws(() => T.toNoExcerptVersion(sourceNote), /child|子卡|子树/)
      assert.equal(merges, 0, 'failed child migration must stop before retiring the source excerpt')
      assert.equal(sourceNote.noteTitle, 'Source'); assert.equal(child.parentNote, sourceNote)
    } else {
      const converted = T.toNoExcerptVersion(sourceNote)
      assert.deepEqual(converted.childNotes.map(n => n.noteId), ['C'], 'native comment merge does not migrate children')
      assert.equal(child.parentNote, converted); assert.equal(leaf.parentNote, child)
      assert.equal(leaf.comments[0].text, 'Nested proof'); assert.equal(child.comments[0].text, 'Child proof')
      assert.equal(sourceNote.childNotes.length, 0); assert.equal(merges, 1)
    }
  }
}

assertConversionPreservesDescendantTrees()
assertExcerptConversionRemovesOnlyTheStaleStructuralParent()
assertTopLevelExcerptConversion()
assertIncompleteSourceMetadataPreservesKnownDocument()
assertConversionRejectsIncompleteMergeAndReusesVerifiedTarget()
assert(!source.includes('makeCardConversionDiagnostic'))
assert(!source.includes('_mnkbMakeCardDiagnostic'))
console.log('make-card conversion regression: ok')
