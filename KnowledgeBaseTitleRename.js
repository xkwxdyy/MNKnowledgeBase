/* Batch title editing requested by the Toolbar card menu. */
var KnowledgeBaseTitleRename = (function () {
  'use strict'
  var ID = 'marginnote.extension.mnknowledgebase'
  function app() { return Application.sharedInstance() }
  function value(object, key) {
    if (!object) return undefined
    try { var member = object[key]; if (member !== undefined) return typeof member === 'function' ? member.call(object) : member } catch (_) {}
    try { return object.objectForKey(key) } catch (_) {}
  }
  function mode() {
    var application = app(), snapshot
    if (typeof Application.immersiveTemplateForAddon === 'function') snapshot = Application.immersiveTemplateForAddon(ID)
    else if (typeof application.immersiveTemplateForAddon === 'function') snapshot = application.immersiveTemplateForAddon(ID)
    if (typeof snapshot === 'string') snapshot = JSON.parse(snapshot)
    var config = value(snapshot, 'config'); if (typeof config === 'string') config = JSON.parse(config)
    return String(value(config, 'scene') || '')
  }
  function study(owner) { return app().studyController(owner.window) }
  function book(owner) { return String(value(value(study(owner), 'notebookController'), 'notebookId') || '') }
  function active(owner) { return !app().focusWindow || app().focusWindow === owner.window }
  function senderMatches(owner, sender) {
    return typeof app().checkNotifySenderInWindow === 'function' ? app().checkNotifySenderInWindow(sender, owner.window) : value(sender, 'object') === owner.window
  }
  function fail(owner, error) {
    try { app().showHUD(String(error && error.message || error), owner.window, 2) } catch (_) {}
  }
  function parse(input) {
    var raw = String(input), text = raw.trim(), regexp, replacement
    if (text.charAt(0) !== '(') { regexp = /^[\s\S]*$/; replacement = raw }
    else {
      var offset = 1
      while (/\s/.test(text.charAt(offset)) && offset < text.length) offset++
      if (text.charAt(offset++) !== '/') throw Error('请输入 (/正则/标志, "替换文字")')
      var start = offset, escaped = false, inClass = false, end = -1
      for (; offset < text.length; offset++) {
        var char = text.charAt(offset)
        if (escaped) { escaped = false; continue }
        if (char === '\\') { escaped = true; continue }
        if (char === '[') inClass = true
        if (char === ']') inClass = false
        if (char === '/' && !inClass) { end = offset; break }
      }
      if (end < 0) throw Error('正则表达式缺少结束分隔符')
      var tail = text.slice(end + 1).match(/^([gimsuy]*)\s*,\s*("(?:\\[\s\S]|[^"\\])*")\s*\)$/)
      if (!tail) throw Error('请输入 (/正则/标志, "替换文字")')
      try { regexp = new RegExp(text.slice(start, end), tail[1]); replacement = JSON.parse(tail[2]) }
      catch (_) { throw Error('正则表达式、标志或替换文字无效') }
    }
    if (/%\[|#\[|\{\{/.test(replacement)) throw Error('当前入口支持正则替换，尚未启用编号或模板变量')
    return { regexp: regexp, replacement: replacement }
  }
  function readTargets(owner, ids) {
    return ids.map(function (id) {
      var note = Database.sharedInstance().getNoteById(id)
      if (!note || String(value(note, 'notebookId') || '') !== book(owner)) throw Error('目标卡片已失效或不属于当前学习集')
      return { id: id, title: String(value(note, 'noteTitle') || '') }
    })
  }
  function connect(owner) {
    if (!owner.kbTitleRename) owner.kbTitleRename = { epoch: 0, pending: null }
  }
  function clear(owner) {
    var state = owner.kbTitleRename; if (!state) return
    state.epoch++
    var pending = state.pending; state.pending = null
    try { if (pending && pending.alert) pending.alert.dismissWithClickedButtonIndexAnimated(-1, false) } catch (error) { fail(owner, error) }
  }
  function disconnect(owner) {
    clear(owner)
    owner.kbTitleRename = null
  }
  function apply(owner, pending, input) {
    var state = owner.kbTitleRename
    if (!state || state.epoch !== pending.epoch || pending.mode !== mode() || pending.book !== book(owner) || !active(owner)) throw Error('学习集、场景或窗口已切换，请重新操作')
    var rule = parse(input), before = readTargets(owner, pending.targets.map(function (row) { return row.id })), changes = []
    before.forEach(function (row, index) {
      if (row.title !== pending.targets[index].title) throw Error('目标标题已变化，请重新操作')
      rule.regexp.lastIndex = 0
      var title = row.title.replace(rule.regexp, rule.replacement)
      if (title !== row.title) changes.push({ note: Database.sharedInstance().getNoteById(row.id), before: row.title, after: title })
    })
    if (!changes.length) return
    // All parsing and stale checks finish before the native synchronous undo block.
    UndoManager.sharedInstance().undoGrouping('正则重命名标题', pending.book, function () {
      var attempted = []
      try {
        changes.forEach(function (row) { attempted.push(row); row.note.noteTitle = row.after })
      } catch (error) {
        var rollbackFailed = false
        attempted.reverse().forEach(function (row) { try { row.note.noteTitle = row.before } catch (_) { rollbackFailed = true } })
        throw Error(rollbackFailed ? '标题写入失败且未能完整恢复，请撤销本次操作' : '标题写入失败，原标题已恢复')
      }
    })
    app().refreshAfterDBChanged(pending.book)
  }
  function request(owner, sender, ids) {
    if (!senderMatches(owner, sender) || !active(owner)) return
    var state = owner.kbTitleRename
    if (!state || state.pending) return
    if (!book(owner)) throw Error('请先打开学习集')
    if (!Array.isArray(ids) || ids.some(function (id) { return typeof id !== 'string' || !id.trim() })) throw Error('卡片选区无效，请重新选择')
    ids = ids.filter(function (id, index) { return ids.indexOf(id) === index })
    if (ids.length < 2) throw Error('请先选中多张卡片')
    var pending = { epoch: state.epoch, mode: mode(), book: book(owner), targets: readTargets(owner, ids) }
    state.pending = pending
    try {
      pending.alert = UIAlertView.showWithTitleMessageStyleCancelButtonTitleOtherButtonTitlesTapBlock(
        '正则重命名标题', '只修改当前选中的卡片标题，可整批撤销。\n输入新标题，或 (/正则/g, "替换文字")；$& 保留匹配内容，$1 引用捕获组。', 2, '取消', ['重命名'],
        function (alert, index) {
          if (state.pending !== pending) return
          state.pending = null
          // Native UIAlertView counts its cancel button as index 0; the action is index 1.
          if (Number(index) !== 1) return
          try { apply(owner, pending, alert.textFieldAtIndex(0).text) } catch (error) { fail(owner, error) }
        }
      )
    } catch (error) { state.pending = null; throw error }
  }
  return { connect: connect, disconnect: disconnect, clear: clear, request: request, fail: fail, parse: parse }
})()
