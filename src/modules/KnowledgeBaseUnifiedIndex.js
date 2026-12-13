/* Unified rebuilds keep the established source manifests and card builders.
 * Only verified generations become visible; indexing never edits source cards. */
var KnowledgeBaseUnifiedIndex = (function () {
  'use strict'
  var busySources = new Set()
  var targetTypes = ['定义', '命题', '例子', '反例', '归类', '思想方法', '问题']
  function id(note) { return String(note && note.noteId || '').trim().toUpperCase() }
  async function report(deps, phase, processedCount, totalCount, validCount) {
    if (deps.progress) await deps.progress({ phase: phase, processedCount: processedCount || 0, totalCount: totalCount || 0, validCount: validCount || 0 })
  }
  function normalize(value) {
    var text = String(value || '').trim()
    var match = text.match(/(?:marginnote4app:\/\/note\/)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i)
    return match ? match[1].toUpperCase() : text.toUpperCase()
  }
  function roots(values, resolve) {
    var seen = new Set(), notes = []
    const notRegistry = registryFilter()
    ;(values || []).forEach(function (value) {
      var key = normalize(value)
      if (!key || seen.has(key)) return
      var note = resolve(value)
      if (!note || !id(note)) throw new Error('索引根卡片无法读取：' + key)
      seen.add(key)
      if (notRegistry(note)) notes.push(note)
    })
    return notes
  }
  function readOnlyNote(note, deps) {
    if (Array.isArray(note._mnkbReadOnlyIndexComments)) return note
    var template = deps.template
    // Index readers need comment text/types, never MNComment.new's backlink,
    // summary-link or native comment-state processing. Keep raw comments intact.
    var rawComments = deps.minimalDiagnostics ? [] : template.getSafeComments(note, false)
    var comments = rawComments.map(function (comment, index) {
      var type = template.getSafeCommentType(comment)
      if (['TextNote', 'HtmlNote', 'LinkNote'].indexOf(type) < 0) return comment
      var text = template.getSafeCommentText(comment)
      if (type === 'TextNote') {
        type = /^#\S/.test(text) ? 'tagComment' : /^marginnote\dapp:\/\/note\//.test(text)
          ? (text.indexOf('summary') >= 0 ? 'summaryComment' : 'linkComment')
          : comment.markdown ? 'markdownComment' : 'textComment'
      } else if (type === 'HtmlNote') type = 'HtmlComment'
      else if (type === 'LinkNote') {
        type = comment.q_hblank ? 'blankImageComment' : comment.draft ? 'mergedChildMapComment'
          : comment.q_hpic && !template.isNSNullLike(comment.q_hpic) ? 'mergedImageComment'
          : comment.markdown ? 'mergedMarkdownComment' : 'mergedTextComment'
        if (!text) text = template.getSafeCommentText({ text: comment.q_htext })
      }
      return { type: type, text: text, detail: comment, index: index, noteid: comment && comment.noteid }
    })
    var view = Object.create(note)
    Object.defineProperties(view, {
      comments: { value: rawComments },
      MNComments: { value: comments },
      _mnkbReadOnlyIndexComments: { value: comments },
    })
    return view
  }
  function registryFilter() {
    const excluded = typeof KnowledgeBaseExcerptWorkflow === 'undefined' ? null : KnowledgeBaseExcerptWorkflow.exclusionPredicate()
    return note => !excluded || !excluded(note)
  }
  function excerptIndexEvidence(indexer, id, base, expectedEntry) {
    const index = indexer.loadIncrementalIndex()
    if (!index || indexer.getRemovedIdsFromIncrementalIndex(index).includes(id)) return null
    const rows = index.cards.filter(row => row.id === id)
    if (rows.length !== 1 || (expectedEntry && !KnowledgeBasePlanCore.same(rows[0], expectedEntry))) return null
    const {usageScore, indexSource, ...content} = rows[0]
    const generation = base.manifest?.metadata?.generation
    return {
      mode: base.actualMode || null,
      generation: typeof generation === 'string' && generation ? generation : null,
      overlayGeneration: index.metadata?.baseGeneration || null,
      digest: KnowledgeBasePlanDigest.sha256(KnowledgeBasePlanCore.canonical(content)),
    }
  }
  async function collect(rootNotes, source, deps, notRegistry = registryFilter()) {
    var queue = [], visited = new Set(), entries = new Map()
    rootNotes.filter(notRegistry).forEach(function (root) {
      queue.push({ note: root, root: root, depth: 0, mode: source === 'main' ? 'main' : source === 'intermediate' ? 'research' : 'library', type: '', underProofCard: false })
    })
    function add(note, plan, rank) {
      var previous = entries.get(id(note))
      if (!previous || previous.rank <= rank) entries.set(id(note), { note: note, options: plan, rank: rank })
    }
    var lastYield = Date.now()
    for (var i = 0; i < queue.length; i++) {
      if (i % 20 === 0 || Date.now() - lastYield >= 8) {
        await report(deps, 'scanning', visited.size, queue.length)
        await deps.yield(); lastYield = Date.now()
      }
      var item = queue[i], note = item.note, key = id(note)
      queue[i] = null
      if (!notRegistry(note)) continue
      if (!key) throw new Error('索引子卡片无法读取')
      var visitKey = [key, item.mode, item.type, item.mode === 'main' ? id(item.root) : ''].join('|')
      if (visited.has(visitKey)) continue
      visited.add(visitKey)
      if (deps.checkpoint) deps.checkpoint(source, key, 'collect.beforeComments', { processedCount: i, queuedCount: queue.length })
      note = readOnlyNote(note, deps)
      var mode = item.mode, type = item.type, template = deps.template
      var plan = { includeAllText: true }, rank = 1
      if (deps.checkpoint) deps.checkpoint(source, key, 'collect.beforeChildNotes', { processedCount: i, queuedCount: queue.length })
      var skipChildren = source !== 'main' && deps.skipChildIds && deps.skipChildIds.has(key)
      var children = skipChildren ? [] : Array.from(note.childNotes || []).filter(notRegistry)
      var childUnderProofCard = !!item.underProofCard
      if (mode === 'main') {
        var resolvedMainType = template.getNoteType(note)
        var ownMainType = template.getNoteType(note, true, false)
        var isPinkStep = template.isUnmergedProofStepPinkCard && template.isUnmergedProofStepPinkCard(note, { underProofCard: item.underProofCard })
        if (!isPinkStep && ['命题', '例子', '反例', '思想方法'].indexOf(ownMainType || resolvedMainType) >= 0 && !template.isClassificationNote(note)) {
          childUnderProofCard = true
        }
        if (!isPinkStep && deps.shouldIndexMain(note, { rootNote: item.root, isRoot: item.depth === 0, underProofCard: item.underProofCard }) && targetTypes.indexOf(resolvedMainType) >= 0) add(note, {}, 3)
      } else if (mode === 'research') {
        var isProject = deps.isProject(note, item)
        if (!template.isRequiredPropositionsClassification(note)) {
          if (isProject) plan.containerType = '课题'
          add(note, plan, 3)
        }
        if (!skipChildren && isProject) {
          deps.relatedClassifications(note).forEach(function (linked) {
            if (String(linked.notebookId || '') !== String(note.notebookId || '')) throw new Error('课题关联归类不属于当前学习集')
            children.push(linked)
          })
        }
      } else if (mode === 'library') {
        if (deps.isLiterature(note)) {
          plan.containerType = '文献'; add(note, plan, 3); mode = 'outside'
        }
      } else {
        var readingType = template.getReadingClassificationType(note)
        if (readingType && template.isReadingClassificationNote(note)) {
          mode = 'reading'; type = readingType
        } else if (mode !== 'outside') {
          var completeClassification = template.isClassificationNote(note) && template._hasClassificationTemplate(note)
          var completeKnowledge = template.getKnowledgePointCompletionState(note).complete
          if (completeClassification) { mode = 'regular'; type = ''; rank = 3 }
          if (completeClassification || completeKnowledge) {
            add(note, plan, mode === 'regular' ? 3 : 2)
          } else if (mode === 'reading' && type) {
            plan.forcedType = type; plan.forcedIntermediate = true; add(note, plan, 2)
          }
        }
      }
      children.forEach(function (child) {
        queue.push({ note: child, root: item.root, depth: item.depth + 1, mode: mode, type: type, underProofCard: childUnderProofCard })
      })
      // Preserve the legacy merged-child-map branches without recursive native traversal.
      ;(skipChildren ? [] : deps.mergedNotes(note, source)).filter(notRegistry).forEach(function (merged) {
        queue.push({ note: merged, root: item.root, depth: item.depth + 1, mode: mode, type: type, underProofCard: childUnderProofCard })
      })
    }
    return Array.from(entries.values()).filter(function (item) { return source === 'main' || !deps.skipIds || !deps.skipIds.has(id(item.note)) })
  }
  function cardText(note, deps) {
    note = readOnlyNote(note, deps)
    var parts = [], seen = new Set(), template = deps.template
    function append(value, html) {
      var text = String(value || '')
      if (html) text = text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<\/?(?:span|div|p|br|a|b|i|em|strong|s|u|sub|sup|table|tr|td|th|ul|ol|li|blockquote|h[1-6]|code|pre)\b[^>]*>/gi, ' ')
      text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/marginnote4app:\/\/note\/[0-9a-f-]{36}/gi, ' ')
      text = deps.main.normalizeSupplementalSearchText(text)
      if (text && !seen.has(text)) { seen.add(text); parts.push(text) }
    }
    append(note.text); append(deps.main.extractExcerptAreaText(note))
    note.MNComments.forEach(function (comment) {
      var type = template.getSafeCommentType(comment)
      if (['textComment', 'markdownComment', 'mergedTextComment', 'mergedMarkdownComment', 'HtmlComment'].indexOf(type) >= 0) append(template.getSafeCommentText(comment), type === 'HtmlComment' || type === 'markdownComment' || type === 'mergedMarkdownComment')
    })
    return parts.join(' ')
  }
  function buildEntry(item, source, mode, deps, score) {
    var note = readOnlyNote(item.note, deps), options = Object.assign({ skipRenewLinks: true, usageScore: score || 0, diagnostic: { steps: [], reasons: [] } }, source === 'main' ? {} : deps.buildOptions, item.options)
    var entry = source === 'main' ? deps.main.buildIndexEntry(note, mode, options) : deps.secondary.buildIndexEntry(note, mode, options)
    if (options.diagnostic.reason === 'build-exception') throw new Error('卡片索引构建失败：' + id(note))
    if (source === 'main' || deps.template.isRequiredPropositionsClassification(note)) return entry
    if (options.titleOnly) return entry
    var content = cardText(note, deps), title = deps.main.normalizeSupplementalSearchText(note.noteTitle || note.title || '')
    if (!entry && (title || content)) entry = { id: note.noteId, title: title, type: deps.template.getNoteType(note) || '历史卡片', parentId: note.parentNoteId || null, isTemplated: false, usageScore: score || 0 }
    if (!entry) return null
    if (options.containerType) { entry.type = options.containerType; entry.isTemplated = false }
    if (options.forcedType) { entry.type = options.forcedType; entry.isTemplated = false }
    if (options.forcedIntermediate) entry.intermediate = true
    if (options.containerType || options.forcedType) entry.indexingContext = {
      containerType: options.containerType || '', forcedType: options.forcedType || '', forcedIntermediate: !!options.forcedIntermediate,
    }
    entry.searchText = [entry.searchText || title, content].filter(Boolean).join(' ').toLowerCase()
    if (content) {
      entry.searchEvidence = (entry.searchEvidence || []).concat([{ field: 'cardContent', text: deps.main.truncateSearchEvidenceText(content) }])
    }
    return entry
  }
  async function build(rootNotes, source, mode, deps) {
    try {
      var manifest = await buildGeneration(rootNotes, source, mode, deps)
      if (deps.checkpoint) deps.checkpoint(source, id(rootNotes[0]), 'completed', { validCount: manifest.metadata.totalCards, totalParts: manifest.parts.length })
      return manifest
    } catch (error) {
      if (deps.checkpoint) deps.checkpoint(source, id(rootNotes[0]), 'failed', { errorMessage: String(error && error.message || error) })
      throw error
    }
  }
  async function buildGeneration(rootNotes, source, mode, deps) {
    const notRegistry = registryFilter()
    rootNotes = rootNotes.filter(notRegistry)
    if (!rootNotes.length) throw new Error('索引范围没有可用根卡片，原有索引已保留')
    if (deps.assertCurrent) deps.assertCurrent()
    var prefix = source === 'main' ? 'kb-search-index-' + mode : source === 'intermediate' ? 'intermediate-kb-index' : 'literature-classification-kb-index'
    var path = deps.folder + '/' + prefix + '-manifest.json'
    var incrementalPath = deps.folder + '/' + (source === 'main' ? 'kb-incremental-index' : source === 'intermediate' ? 'intermediate-kb-incremental-index' : prefix + '-incremental-index') + '.json'
    var previous = deps.read(path), incremental = deps.read(incrementalPath)
    var baseline = JSON.stringify(incremental), previousSignature = JSON.stringify(previous)
    await report(deps, 'preparing', 0, rootNotes.length)
    await deps.yield()
    if (source === 'main' && deps.prepareMain) deps.prepareMain()
    var generation = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
    var manifest = { metadata: { version: source === 'main' ? '3.0' : '2.0', type: source, mode: mode, indexPrefix: prefix, generation: generation, totalCards: 0, totalParts: 0, partSize: 500, targetTypes: targetTypes, rootIds: rootNotes.map(id), tempFiles: [] }, parts: [] }
    var scores = source === 'main' ? deps.main.getPersistedUsageScoreMap(mode) : deps.secondary.getPersistedUsageScoreMap(prefix)
    var items = await collect(rootNotes, source, deps, notRegistry), batch = []
    function writeVerified(file, payload) {
      var expected = JSON.stringify(payload)
      if (deps.assertCurrent) deps.assertCurrent()
      if (deps.write(file, payload) === false || JSON.stringify(deps.read(file)) !== expected) throw new Error('索引文件保存校验失败：' + file.split('/').pop())
    }
    function flush() {
      if (!batch.length) return
      var number = manifest.parts.length + 1, filename = prefix + '-' + generation + '-part-' + number + '.json'
      writeVerified(deps.folder + '/' + filename, { partNumber: number, data: batch, count: batch.length, mode: mode })
      manifest.parts.push({ partNumber: number, filename: filename, cardCount: batch.length, count: batch.length })
      batch = []
    }
    var lastYield = Date.now()
    for (var i = 0; i < items.length; i++) {
      if (i % 20 === 0 || Date.now() - lastYield >= 8) {
        await report(deps, 'building', i, items.length, manifest.metadata.totalCards)
        await deps.yield(); lastYield = Date.now()
      }
      if (deps.checkpoint) deps.checkpoint(source, id(items[i].note), 'beforeBuildEntry', { processedCount: i, totalEstimatedCount: items.length })
      var entry = buildEntry(items[i], source, mode, deps, scores.get(String(items[i].note.noteId)))
      if (entry) { batch.push(entry); manifest.metadata.totalCards += 1 }
      if (batch.length >= manifest.metadata.partSize) flush()
    }
    await report(deps, 'saving', items.length, items.length, manifest.metadata.totalCards)
    await deps.yield()
    if (rootNotes.some(note => !notRegistry(note))) throw new Error('索引根卡片已变化，原有索引已保留')
    flush()
    if (deps.assertCurrent) deps.assertCurrent()
    if (JSON.stringify(deps.read(incrementalPath)) !== baseline || JSON.stringify(deps.read(path)) !== previousSignature) throw new Error('索引期间已有索引更新，请重新执行')
    manifest.metadata.totalParts = manifest.parts.length
    manifest.metadata.lastUpdated = new Date().toISOString()
    manifest.metadata.updateTime = Math.floor(Date.now() / 1000)
    try {
      // No await across the commit: an excerpt cannot update the incremental file halfway through.
      writeVerified(path, manifest)
      writeVerified(incrementalPath, { metadata: { version: source === 'main' ? 'incremental-1.0' : 'intermediate-incremental-1.0', cardCount: 0, ...(source === 'main' ? {baseGeneration: generation} : {}), lastUpdated: manifest.metadata.lastUpdated }, cards: [] })
    } catch (error) {
      var restoreFailures = []
      function restore(file, payload) {
        try { writeVerified(file, payload) }
        catch (_) { restoreFailures.push(file.split('/').pop()) }
      }
      restore(path, previous || { metadata: { totalCards: 0, totalParts: 0 }, parts: [] })
      if (incremental) restore(incrementalPath, incremental)
      if (restoreFailures.length) throw new Error(String(error && error.message || error) + '；旧索引恢复校验失败：' + restoreFailures.join('、'))
      throw error
    }
    return manifest
  }
  async function run(tasks, lifecycle) {
    var sources = Array.from(new Set(tasks.map(function (task) { return task.source })))
    if (sources.some(function (source) { return busySources.has(source) })) throw new Error('该来源的知识库索引正在运行，请等待本次处理结束')
    sources.forEach(function (source) { busySources.add(source) })
    var results = []
    try {
      if (lifecycle && lifecycle.start) await lifecycle.start()
      for (var task of tasks) {
        try { results.push({ source: task.source, manifest: await task.build() }) }
        catch (error) { results.push({ source: task.source, error: String(error && error.message || error) }) }
      }
      if (lifecycle && lifecycle.finish) await lifecycle.finish(results)
      return results
    } catch (error) {
      if (lifecycle && lifecycle.error) await lifecycle.error(error)
      throw error
    } finally { sources.forEach(function (source) { busySources.delete(source) }) }
  }
  return { roots: roots, excerptIndexEvidence: excerptIndexEvidence, readOnlyNote: readOnlyNote, collect: collect, cardText: cardText, buildEntry: buildEntry, build: build, run: run }
})()
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseUnifiedIndex
