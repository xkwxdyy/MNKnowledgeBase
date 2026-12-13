/*
 * Shared recursive enqueue-to-review pipeline for cards created by hand.
 * The module only sends directed AddToReview notifications and verifies
 * membership. It never edits note content and never schedules review directly.
 */
var KnowledgeBaseReviewQueue = (function () {
  'use strict'
  var ADMIT_TYPES = ['定义', '命题', '例子', '反例', '思想方法', '问题', '思路']
  var EXPAND_TYPES = ['命题', '例子']
  var DEFAULT_MAX_DEPTH = 200
  var DEFAULT_MAX_NODES = 20000
  var DEFAULT_YIELD_EVERY = 8
  var DEFAULT_CONFIRM_ATTEMPTS = 35

  // One in-flight send-and-confirm promise per window, study set and card.
  // A second caller reuses it instead of posting another AddToReview.
  var inFlight = Object.create(null)
  var windowIds = typeof WeakMap === 'function' ? new WeakMap() : null
  var windowSeq = 0

  function text(value) { return value == null ? '' : String(value).trim() }
  function key(value) { return text(value).toUpperCase() }
  function template() { return typeof KnowledgeBaseTemplate !== 'undefined' ? KnowledgeBaseTemplate : null }
  function reasonOf(error) { return text(error && (error.message || error)) || 'review-failed' }
  function listOption(options, name, fallback) {
    var value = options && options[name]
    return Array.isArray(value) && value.length ? value.slice() : fallback.slice()
  }
  function numberOption(options, name, fallback, minimum) {
    var value = Number(options && options[name])
    return Number.isFinite(value) && value >= minimum ? Math.floor(value) : fallback
  }
  function windowKeyOf(win) {
    if (!win || (typeof win !== 'object' && typeof win !== 'function')) return 'window:none'
    if (!windowIds) return 'window:shared'
    var id = windowIds.get(win)
    if (!id) { windowSeq += 1; id = 'window:' + windowSeq; windowIds.set(win, id) }
    return id
  }

  // Admission and expansion resolve the declared type directly from the title.
  // `getNoteType(note, true, false)` disables the colour guess, so an untyped
  // excerpt that happens to be pink is not treated as a formal counterexample.
  function typeOf(note) {
    var maker = template()
    if (!maker || typeof maker.getNoteType !== 'function') return ''
    try { return text(maker.getNoteType(note, true, false)) } catch (_) { return '' }
  }

  // Reading proof links must stay side-effect free. Missing host helpers mean "no links".
  function proofLinkIds(note) {
    var maker = template(), urls
    if (!maker || typeof maker.extractNoteLinkUrlsFromField !== 'function') return []
    try { urls = maker.extractNoteLinkUrlsFromField(note, '证明', { rawComments: true }) } catch (_) { return [] }
    var ids = []
    for (var index = 0; index < (urls || []).length; index++) {
      var id
      try {
        id = typeof maker.extractNoteIdFromLinkUrl === 'function'
          ? maker.extractNoteIdFromLinkUrl(urls[index]) : urls[index]
      } catch (_) { id = '' }
      id = key(id)
      if (id) ids.push(id)
    }
    return ids
  }

  function filterReason(note, admitTypes, skip) {
    var maker = template(), type = typeOf(note)
    if (type === '归类') return 'classification'
    try {
      if (maker && typeof maker.isClassificationNote === 'function' && maker.isClassificationNote(note)) return 'classification'
    } catch (_) {}
    try {
      if (maker && typeof maker.isUnmergedProofStepPinkCard === 'function' && maker.isUnmergedProofStepPinkCard(note)) return 'unmerged-proof-step'
    } catch (_) {}
    if (!type || admitTypes.indexOf(type) < 0) return 'type-not-admitted'
    try {
      if (typeof skip === 'function' && skip(note)) return 'skipped-by-caller'
    } catch (_) {}
    return ''
  }

  function resolveContext() {
    var util = typeof MNUtil !== 'undefined' ? MNUtil : null
    var origin = util ? util.currentWindow : undefined
    var controller = null, notebookId = ''
    try {
      if (typeof Application !== 'undefined' && Application && typeof Application.sharedInstance === 'function') {
        var app = Application.sharedInstance()
        if (app && typeof app.studyController === 'function') controller = app.studyController(origin)
      }
    } catch (_) { controller = null }
    try {
      notebookId = text(controller && controller.notebookController && controller.notebookController.notebookId)
    } catch (_) { notebookId = '' }
    return { util: util, origin: origin, controller: controller, notebookId: notebookId }
  }

  function inReview(controller, id, maker) {
    try {
      if (controller && typeof controller.isNoteInReview === 'function') return !!controller.isNoteInReview(id)
    } catch (_) {}
    try {
      if (maker && typeof maker.isNoteInReview === 'function') return !!maker.isNoteInReview(id)
    } catch (_) {}
    try {
      var util = typeof MNUtil !== 'undefined' ? MNUtil : null
      if (util && typeof util.isNoteInReview === 'function') return !!util.isNoteInReview(id)
    } catch (_) {}
    return null
  }

  async function run(rootNote, options) {
    options = options || {}
    var result = {
      status: 'skipped', checked: 0, added: [], skipped: [], skippedDetails: [], failed: [],
      truncated: false, aborted: false, rootNoteId: text(rootNote && rootNote.noteId),
      rootStatus: 'not-admitted', addedToReview: false,
    }
    var admitTypes = listOption(options, 'admitTypes', ADMIT_TYPES)
    var expandTypes = listOption(options, 'expandTypes', EXPAND_TYPES)
    var maxDepth = numberOption(options, 'maxDepth', DEFAULT_MAX_DEPTH, 0)
    var maxNodes = numberOption(options, 'maxNodes', DEFAULT_MAX_NODES, 0)
    var yieldEvery = numberOption(options, 'yieldEvery', DEFAULT_YIELD_EVERY, 1)
    var attempts = numberOption(options, 'confirmAttempts', DEFAULT_CONFIRM_ATTEMPTS, 1)
    var reviewEverytime = options.reviewEverytime === true
    var recursive = options.recursive !== false
    var context = resolveContext()
    var util = context.util, controller = context.controller
    var origin = context.origin, notebookId = context.notebookId
    var scopePrefix = windowKeyOf(origin) + '|' + key(notebookId) + '|'
    var delay = util && typeof util.delay === 'function'
      ? function (seconds) { return util.delay(seconds) }
      : function () { return Promise.resolve() }

    function settled() {
      result.addedToReview = result.rootStatus === 'added' || result.rootStatus === 'present'
      return result
    }
    // Host scope only: the window and study set the shared send was started in.
    // The shared poll below is bound to these facts, never to a caller callback.
    function hostValid() {
      if (!util) return false
      if (util.currentWindow !== origin) return false
      var current = null
      try { current = Application.sharedInstance().studyController(origin) } catch (_) { return false }
      if (!controller || !current) return false
      var currentNotebook = ''
      try { currentNotebook = text(current.notebookController && current.notebookController.notebookId) } catch (_) { return false }
      return !!notebookId && currentNotebook === notebookId && typeof current.isNoteInReview === 'function'
    }
    // Each caller validates itself, once before waiting and once after the
    // shared confirmation returns. A caller callback never gates another caller.
    function valid() {
      if (typeof options.valid === 'function') {
        try { if (!options.valid()) return false } catch (_) { return false }
      }
      return hostValid()
    }
    function abort() {
      result.aborted = true
      result.status = 'aborted'
      if (result.rootStatus === 'added' || result.rootStatus === 'present') result.addedToReview = true
      return result
    }
    function finish() {
      if (result.aborted) result.status = 'aborted'
      else if (result.failed.length) result.status = 'partial'
      else if (result.truncated) result.status = 'truncated'
      else if (!result.added.length) result.status = 'skipped'
      else result.status = 'success'
      settled()
      try {
        if (util && typeof util.log === 'function') {
          util.log({ source: 'MNKnowledgeBase.reviewQueue', message: result.status, detail: {
            status: result.status, checked: result.checked, added: result.added, skipped: result.skipped,
            skippedDetails: result.skippedDetails, failed: result.failed, truncated: result.truncated,
            rootStatus: result.rootStatus,
          } })
        }
      } catch (_) {}
      return result
    }
    // One host-level send and membership poll. Callers sharing the same window,
    // study set and card all subscribe to this entry; the poll stops only when
    // the host window or study set changes, or when nobody is left listening.
    function hostConfirm(id, nativeNote) {
      var entry = { subscribers: 1, settled: false, promise: null }
      entry.promise = new Promise(function (resolve, reject) {
        var attempt = 0
        function settle(value) {
          if (entry.settled) return
          entry.settled = true
          resolve(value)
        }
        entry.stop = function () { settle('aborted') }
        function step() {
          if (entry.settled) return
          if (entry.subscribers < 1) { entry.stop(); return }
          if (!hostValid()) { settle('aborted'); return }
          var present = inReview(controller, id, template())
          if (present === true) { settle(true); return }
          if (attempt >= attempts) { settle(present === false ? false : null); return }
          attempt += 1
          var pending
          try { pending = delay(attempt <= 5 ? 0.02 : 1) } catch (_) { settle(false); return }
          Promise.resolve(pending).then(step, function () { settle(false) })
        }
        if (!hostValid()) { settle('aborted'); return }
        try { send(nativeNote) } catch (error) {
          entry.settled = true
          reject(error)
          return
        }
        step()
      })
      return entry
    }
    function send(nativeNote) {
      NSNotificationCenter.defaultCenter().postNotificationNameObjectUserInfo('AddToReview', controller, { note: nativeNote })
    }
    function wrapped(native) {
      try {
        if (typeof MNNote !== 'undefined' && MNNote && typeof MNNote.new === 'function') {
          var note = MNNote.new(native, false)
          if (note) return note
        }
      } catch (_) {}
      return native
    }
    function skip(noteId, reason) {
      result.skipped.push(noteId)
      result.skippedDetails.push({ noteId: noteId, reason: reason })
    }
    // Sends one directed notification and confirms membership. Callers that
    // race on the same card share the host send and poll, which settles exactly
    // once and is released from the table in either outcome. Explicit re-review
    // (`reviewEverytime: true`) always starts a fresh send.
    function reviewSlot(noteId, nativeNote, force) {
      var scope = scopePrefix + key(noteId)
      var entry = !force ? inFlight[scope] : null
      if (entry) {
        entry.subscribers += 1
        return { entry: entry, promise: entry.promise, reused: true }
      }
      entry = hostConfirm(noteId, nativeNote)
      inFlight[scope] = entry
      entry.promise.then(function () {
        if (inFlight[scope] === entry) delete inFlight[scope]
      }, function () {
        if (inFlight[scope] === entry) delete inFlight[scope]
      })
      return { entry: entry, promise: entry.promise, reused: false }
    }
    async function waitForSlot(slot) {
      try { return await slot.promise } finally { slot.entry.subscribers -= 1 }
    }

    if (!rootNote || !result.rootNoteId) { result.status = 'skipped'; return settled() }
    if (!template()) { result.rootStatus = 'unavailable'; return settled() }
    if (!valid()) return abort()

    var rootFilter = filterReason(rootNote, admitTypes, options.skip)
    if (rootFilter) {
      result.rootStatus = rootFilter === 'classification' || rootFilter === 'unmerged-proof-step' || rootFilter === 'type-not-admitted'
        ? 'not-admitted' : 'skipped'
      skip(result.rootNoteId, rootFilter)
      return finish()
    }

    var rootNative = null
    try { rootNative = Database.sharedInstance().getNoteById(rootNote.noteId) } catch (_) { rootNative = null }
    if (!rootNative) {
      result.failed.push({ noteId: result.rootNoteId, reason: 'note-unavailable' })
      result.rootStatus = 'failed'
      return finish()
    }

    var rootPresent = inReview(controller, result.rootNoteId, template())
    if (rootPresent === true && !reviewEverytime) {
      result.rootStatus = 'present'
      skip(result.rootNoteId, 'already-in-review')
    } else {
      try {
        if (!valid()) return abort()
        var rootSlot = reviewSlot(result.rootNoteId, rootNative, reviewEverytime)
        var rootConfirmed = await waitForSlot(rootSlot)
        if (!valid()) return abort()
        if (rootConfirmed === 'aborted') return abort()
        if (rootConfirmed !== true) {
          result.failed.push({ noteId: result.rootNoteId, reason: 'review-not-confirmed' })
          result.rootStatus = 'failed'
          return finish()
        }
        result.rootStatus = 'added'
        result.added.push(result.rootNoteId)
      } catch (error) {
        result.failed.push({ noteId: result.rootNoteId, reason: reasonOf(error) })
        result.rootStatus = 'failed'
        return finish()
      }
    }

    // Single-card mode keeps the same admission, directed notification and
    // confirmation, but never follows proof links.
    if (!recursive) return finish()

    // Breadth-first expansion over proof links. Reviewed intermediaries still expand.
    var queue = [], seen = Object.create(null)
    seen[key(result.rootNoteId)] = true
    function enqueue(note, depth) {
      if (expandTypes.indexOf(typeOf(note)) < 0) return
      var ids = proofLinkIds(note)
      for (var index = 0; index < ids.length; index++) {
        var id = key(ids[index])
        if (!id || seen[id]) continue
        if (depth + 1 > maxDepth || queue.length >= maxNodes) { result.truncated = true; continue }
        seen[id] = true
        queue.push({ noteId: id, depth: depth + 1 })
      }
      result.checked = queue.length
    }
    enqueue(wrapped(rootNative), 0)

    var sliceStart = Date.now()
    for (var index = 0; index < queue.length; index++) {
      if (index > 0 && (index % yieldEvery === 0 || Date.now() - sliceStart >= 8)) {
        var yielded
        try { yielded = delay(0.001) } catch (_) { yielded = null }
        await Promise.resolve(yielded)
        sliceStart = Date.now()
        if (!valid()) return abort()
      }
      if (!valid()) return abort()
      var item = queue[index]
      var nativeNote = null
      try { nativeNote = Database.sharedInstance().getNoteById(item.noteId) } catch (_) { nativeNote = null }
      if (!nativeNote) {
        result.failed.push({ noteId: item.noteId, reason: 'link-target-missing' })
        continue
      }
      var linked = wrapped(nativeNote)
      // Admission comes first: a rejected node must never expose its proof
      // links, otherwise the chain could enqueue cards behind an untyped card.
      var filter = filterReason(linked, admitTypes, options.skip)
      if (filter) { skip(item.noteId, filter); continue }
      // Admitted nodes expand even when already reviewed, so deeper
      // prerequisites stay reachable.
      enqueue(linked, item.depth)
      var present = inReview(controller, item.noteId, template())
      if (present === true) { skip(item.noteId, 'already-in-review'); continue }
      if (!valid()) return abort()
      try {
        var slot = reviewSlot(item.noteId, nativeNote, false)
        var confirmed = await waitForSlot(slot)
        if (!valid()) return abort()
        if (confirmed === 'aborted') return abort()
        if (confirmed !== true) {
          result.failed.push({ noteId: item.noteId, reason: 'review-not-confirmed' })
          continue
        }
        result.added.push(item.noteId)
      } catch (error) {
        result.failed.push({ noteId: item.noteId, reason: reasonOf(error) })
      }
    }
    return finish()
  }

  return {
    run: run,
    admitTypes: ADMIT_TYPES.slice(),
    expandTypes: EXPAND_TYPES.slice(),
    // Read-only capability flag for other clients: proof chains are owned here.
    handlesProofChain: true,
  }
})()
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseReviewQueue
