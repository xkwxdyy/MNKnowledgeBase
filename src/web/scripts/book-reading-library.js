'use strict'

const byId = id => document.getElementById(id)
const session = new URLSearchParams(location.search).get('session')
const labels = { '': '待导入', legacy: '曾尝试发送，导入状态未知', unconfirmed: '尚未确认导入，请在 MN Pinner 中核对位置。',
  received: 'MN Pinner 已收到章节，尚未确认导入。请先核对导入位置。', complete: '已导入', updated: '有更新，待导入', failed: '导入失败', cancelled: '已取消', 'not-sent': '未发出' }
const selection = { active: '', removed: '' }
let books = [], revision = '', sequence = 0, requestNumber = 0
let pending = null, overdue = null, busy = false, loaded = false, unavailable = false
let showingRemoved = false, edit = null, timer, visibleBookKey = null

function notice(message, error = false) {
  byId('notice').textContent = message
  byId('notice').classList.toggle('error', error)
}
function send(action, params = {}) {
  if (pending || (action !== 'refresh' && (overdue || unavailable || busy))) return
  const request = String(++requestNumber)
  pending = { action, request, title: params.title, focus: document.activeElement, editor: edit }
  notice(action === 'preview' ? '请在 MN Pinner 中选择导入位置。' : '')
  draw()
  timer = setTimeout(() => {
    if (!overdue || action !== 'refresh') overdue = pending
    pending = null
    if (byId('editor').open) byId('edit-error').textContent = '尚未收到结果，请先刷新核对。'
    notice(action === 'preview' ? '可继续在 MN Pinner 中选择位置，或刷新核对导入状态。' : '尚未收到结果，请刷新核对。', action !== 'preview')
    draw()
  }, 8000)
  const query = Object.entries({ ...params, session, request }).map(([key, value]) => key + '=' + encodeURIComponent(value)).join('&')
  window.location.href = 'mnknowledgebase-comment://bookreading' + action + '?' + query
}
function button(text, id, action, style = '') {
  const el = document.createElement('button')
  el.type = 'button'
  el.textContent = text
  el.id = id
  el.onclick = action
  el.className = style
  return el
}
function setEditMode(kind) {
  edit.kind = kind
  const menu = kind === 'menu', rename = kind === 'rename'
  byId('edit-title').textContent = menu ? '更多操作' : rename ? '重命名' : '移出顺读库'
  showEditTarget()
  byId('rename').hidden = byId('remove').hidden = !menu
  byId('edit-name').hidden = !rename
  byId('edit-name').required = rename
  byId('edit-save').hidden = menu
  byId('edit-save').textContent = rename ? '保存' : '移除'
  byId('edit-save').dataset.kind = kind
  byId('edit-error').textContent = ''
  if (edit.params.revision !== revision) reconcileEditor()
  updateEditorControls()
  if (rename) { byId('edit-name').focus(); byId('edit-name').select() }
  if (kind === 'remove') byId('edit-cancel').focus()
}
function showEditTarget() {
  byId('edit-text').textContent = edit.kind === 'remove' ? '移出「' + edit.name + '」？可在「已移除」中恢复。' : edit.name
}
function updateEditorControls() {
  const stale = edit && edit.params.revision !== revision
  byId('edit-save').disabled = Boolean(stale || overdue || pending || unavailable || busy)
  byId('edit-cancel').disabled = Boolean(edit && pending)
  byId('edit-name').readOnly = Boolean(pending || overdue)
  byId('edit-refresh').hidden = !(overdue || unavailable || stale)
  byId('edit-refresh').disabled = Boolean(pending)
}
function actionButton(book, section, locked) {
  const name = section ? section.title : book.bookTitle
  const restore = (section || book).removed
  const bookKey = book.bookKey, sectionId = section?.sectionId
  const id = 'manage-' + JSON.stringify([bookKey, sectionId])
  const control = button(restore ? '恢复' : '⋯', id, () => {
    const params = { book: bookKey, revision }
    if (sectionId !== undefined) params.section = sectionId
    if (restore) return send('restore', params)
    edit = { name, params, opener: id }
    byId('edit-name').value = name
    setEditMode('menu')
    byId('editor').showModal()
    byId('rename').focus()
  }, restore ? '' : 'more')
  control.disabled = locked
  control.title = restore ? '恢复「' + name + '」' : name + '的更多操作'
  control.setAttribute('aria-label', control.title)
  if (!restore) control.setAttribute('aria-haspopup', 'dialog')
  return control
}
function makeSectionRow(book, sec, locked) {
  const row = document.createElement('div'), detail = document.createElement('div')
  const title = document.createElement('div'), meta = document.createElement('div')
  row.className = 'row'
  detail.className = 'detail'
  title.className = 'row-title'
  title.textContent = sec.title
  meta.className = 'meta'
  const error = document.createElement('p')
  error.className = 'meta error'
  detail.append(title, meta, error)
  row.append(detail)
  if (!showingRemoved || !book.removed) {
    const actions = document.createElement('div')
    actions.className = 'row-actions'
    if (!showingRemoved) {
      const bookKey = book.bookKey, sectionId = sec.sectionId
      const select = button('在 MN Pinner 中选位置', 'send-' + JSON.stringify([bookKey, sectionId]), () =>
        send('preview', { book: bookKey, section: sectionId, revision }), 'send')
      select.title = sec.pinCount === null ? '章节清单不完整，请重新归档后再导入。' : '在 MN Pinner 中选择「' + sec.title + '」的导入位置'
      select.setAttribute('aria-label', select.title)
      select.disabled = locked
      actions.append(select)
    }
    actions.append(actionButton(book, sec, locked))
    row.append(actions)
  }
  return row
}

function sectionRow(book, sec, locked, previous) {
  const signature = JSON.stringify([showingRemoved, book.removed, sec.removed, sec.title, sec.pinCount === null])
  const row = previous?.sectionSignature === signature ? previous : makeSectionRow(book, sec, locked)
  row.sectionSignature = signature
  const parts = [sec.pinCount === null ? '章节清单不完整，请重新归档后再导入。' : sec.pinCount + ' 条']
  if (sec.pinCount !== null || sec.status) parts.push(labels[sec.status] || '状态未知')
  if (sec.status === 'complete') {
    if (sec.targetLabel) parts.push(sec.targetLabel)
    if (Number.isInteger(sec.imported)) parts.push('新增 ' + sec.imported + ' 条')
    if (sec.verifiedExisting) parts.push('已存在 ' + sec.verifiedExisting + ' 条')
  }
  const summary = parts.join(' · '), meta = row.querySelector('.meta')
  if (meta.textContent !== summary) meta.textContent = summary
  const error = row.querySelector('.error'), message = ['failed', 'not-sent'].includes(sec.status) && sec.error || ''
  if (error.textContent !== message) error.textContent = message
  if (row.actionsLocked !== locked) {
    for (const control of row.querySelectorAll('button')) control.disabled = locked || (sec.pinCount === null && control.classList.contains('send'))
    row.actionsLocked = locked
  }
  return row
}

// Keep each unchanged item in the document so a receipt cannot interrupt reading or text selection.
function syncList(container, items, keyOf, render) {
  const old = new Map(Array.from(container.children, node => [node.dataset.key, node]))
  const nodes = items.map(item => {
    const key = keyOf(item), previous = old.get(key)
    const node = render(item, previous)
    if (node === previous) old.delete(key)
    else node.dataset.key = key
    return node
  })
  for (const node of old.values()) node.remove()
  let cursor = container.firstElementChild
  for (const node of nodes) {
    if (node !== cursor) container.insertBefore(node, cursor)
    cursor = node.nextElementSibling
  }
}
function draw() {
  const focusId = document.activeElement.id
  const query = byId('filter').value.trim().toLocaleLowerCase()
  const matches = title => String(title || '').toLocaleLowerCase().includes(query)
  const inView = book => book.sections.filter(sec => showingRemoved ? book.removed || sec.removed : !sec.removed)
  const visible = books.filter(book => showingRemoved ? book.removed || inView(book).length : !book.removed)
    .filter(book => matches(book.bookTitle) || inView(book).some(sec => matches(sec.title)))
  const group = showingRemoved ? 'removed' : 'active'
  const book = visible.find(item => item.bookKey === selection[group]) || visible[0]
  if (!query && book) selection[group] = book.bookKey
  const locked = Boolean(pending || busy || overdue || unavailable)
  byId('refresh').disabled = Boolean(pending)
  byId('removed').setAttribute('aria-pressed', String(showingRemoved))
  updateEditorControls()
  syncList(byId('books'), visible, item => item.bookKey, (item, previous) => {
    const key = item.bookKey
    const control = previous || button(item.bookTitle, 'book-' + key, () => {
      selection[showingRemoved ? 'removed' : 'active'] = key
      draw()
      document.querySelector('.sections').scrollTop = 0
    })
    if (control.textContent !== item.bookTitle) control.textContent = item.bookTitle
    if (control.title !== item.bookTitle) control.title = item.bookTitle
    control.setAttribute('aria-current', String(item === book))
    return control
  })
  const key = book?.bookKey ?? null
  if (key !== visibleBookKey && book) {
    const rail = byId('books'), item = byId('book-' + key).getBoundingClientRect(), bounds = rail.getBoundingClientRect()
    if (item.left < bounds.left) rail.scrollLeft += item.left - bounds.left
    else if (item.right > bounds.right) rail.scrollLeft += item.right - bounds.right
    if (item.top < bounds.top) rail.scrollTop += item.top - bounds.top
    else if (item.bottom > bounds.bottom) rail.scrollTop += item.bottom - bounds.bottom
  }
  visibleBookKey = key
  const title = book?.bookTitle || ''
  if (byId('title').textContent !== title) byId('title').textContent = title
  const manageable = book && (!showingRemoved || book.removed)
  syncList(byId('book-actions'), manageable ? [book] : [], item => JSON.stringify([item.bookKey, item.bookTitle, item.removed]), (item, previous) => {
    const control = previous || actionButton(item, null, locked)
    control.disabled = locked
    return control
  })
  const sections = book ? inView(book).filter(sec => matches(book.bookTitle) || matches(sec.title)) : []
  syncList(byId('rows'), sections, sec => JSON.stringify([book.bookKey, sec.sectionId]),
    (sec, previous) => sectionRow(book, sec, locked, previous))
  byId('empty').textContent = unavailable || overdue || sections.length ? '' : !loaded ? '正在读取书目…'
    : book ? '当前书目尚无章节。' : query ? '没有匹配的书目或章节。'
    : showingRemoved ? '暂无已移除的书目或章节。' : '导入章节预备包后，书目和章节会显示在此处。'
  if (focusId && document.activeElement === document.body && !byId('editor').open) {
    const next = byId(focusId) || (book ? byId('title') : byId('filter'))
    next.focus({ preventScroll: true })
  }
}
function reconcileEditor(reply, error, uncertain) {
  if (!edit || !byId('editor').open) return
  const message = byId('edit-error')
  if (reply === 'rename' || reply === 'remove') {
    if (!error) { byId('editor').close(); return }
    message.textContent = error
  }
  if (unavailable) { message.textContent = error || '暂时无法读取归档，请刷新核对。'; return }
  const book = books.find(item => item.bookKey === edit.params.book)
  const target = edit.params.section === undefined ? book : book?.sections.find(sec => sec.sectionId === edit.params.section)
  const name = target && (target.bookTitle || target.title)
  if (reply === 'refresh' && uncertain?.editor === edit && target &&
      ((uncertain.action === 'remove' && target.removed) || (uncertain.action === 'rename' && name === uncertain.title))) {
    byId('editor').close()
    return
  }
  if (!target || book.removed || target.removed) {
    message.textContent = '该条目已移除或已不存在，请返回书目查看。'
    return
  }
  if (reply === 'refresh') {
    edit.name = name
    edit.params.revision = revision
    showEditTarget()
    message.textContent = '已读取当前条目，请核对后再操作。'
  } else if (edit.params.revision !== revision && !pending && !overdue) {
    if (edit.kind === 'rename' && name === edit.name) edit.params.revision = revision
    else message.textContent = '归档已变化，请刷新核对后再操作。'
  }
}
window.renderBookLibrary = data => {
  if (data.session !== session) return false
  const sent = pending && data.request === pending.request ? pending :
    overdue && data.request === overdue.request ? overdue : null
  const reply = sent?.action
  if (data.sequence <= sequence && !reply) return false
  const uncertain = overdue
  const wasBusy = busy
  if (sent && sent === pending) { clearTimeout(timer); pending = null }
  if (sent && sent === overdue) overdue = null
  if (data.sequence > sequence) {
    sequence = data.sequence
    busy = data.busy
    books = data.books
    revision = data.revision
    unavailable = data.archiveUnavailable
    loaded = true
  }
  const editing = byId('editor').open
  if (!unavailable && (reply === 'refresh' && !(busy && overdue?.action === 'preview') ||
      wasBusy && !busy && overdue?.action === 'preview')) overdue = null
  reconcileEditor(sent?.editor && sent.editor !== edit ? undefined : reply, data.error, uncertain)
  if (reply || !data.request || unavailable) {
    if (data.error && !(editing && reply && !unavailable)) notice(data.error, true)
    else if (busy) notice('MN Pinner 正在处理章节导入。')
    else if (!pending && !overdue) notice('')
  }
  draw()
  if (sent?.focus?.isConnected && !sent.focus.disabled && sent.focus !== document.body &&
      document.activeElement === document.body && sent.editor === edit && (!editing || byId('editor').open)) {
    sent.focus.focus({ preventScroll: true })
  }
  return true
}
byId('rename').onclick = () => setEditMode('rename')
byId('remove').onclick = () => setEditMode('remove')
byId('edit-form').onsubmit = event => {
  event.preventDefault()
  if (!edit || !['rename', 'remove'].includes(edit.kind) || byId('edit-save').disabled) return
  const params = { ...edit.params }
  if (edit.kind === 'rename') {
    params.title = byId('edit-name').value.trim()
    if (!params.title) {
      byId('edit-error').textContent = '请输入名称。'
      byId('edit-name').focus()
      return
    }
  }
  byId('edit-error').textContent = ''
  send(edit.kind, params)
}
byId('edit-cancel').onclick = () => byId('editor').close()
byId('edit-refresh').onclick = () => send('refresh')
byId('editor').oncancel = event => { if (pending) event.preventDefault() }
window.dismissBookEditor = () => {
  if (!byId('editor').open) return false
  if (!pending) byId('editor').close()
  return true
}
byId('editor').onclose = () => {
  if (byId('editor').open) return
  const target = edit && byId(edit.opener)
  edit = null
  const focusTarget = target && !target.disabled ? target : byId('filter')
  focusTarget.focus({ preventScroll: true })
}
byId('removed').onclick = () => {
  showingRemoved = !showingRemoved
  draw()
  document.querySelector('.sections').scrollTop = 0
}
byId('filter').oninput = () => { draw(); document.querySelector('.sections').scrollTop = 0 }
byId('refresh').onclick = () => send('refresh')
send('refresh')
