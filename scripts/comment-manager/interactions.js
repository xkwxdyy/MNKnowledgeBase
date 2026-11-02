/* Direct interaction layer. All indices refer to the complete native snapshot. */
let commentDrag = null;
let pendingCommentMoveReceipt = null;
let commentFilterFrame = 0;
let workspaceShiftClick = false;
const mediaPreviewState = {
  items: [],
  activeFlatIndex: 0,
  zoomed: false,
};

function commentPlainText(comment) {
  return String(comment ? [comment.text, comment.linkedNoteTitle, comment.title].filter(Boolean).join(' ') || comment.type || '' : '')
    .replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}
function commentFilterType(comment) {
  const type = String(comment.type || comment.originalType || '').toLowerCase();
  if (/image|drawing|paint/.test(type)) return 'image';
  if (/link|summary/.test(type)) return 'link';
  if (/html/.test(type)) return 'html';
  if (/text|markdown|tag/.test(type)) return 'text';
  return 'other';
}
function commentMatchesFilter(comment) {
  return (state.typeFilter === 'all' || commentFilterType(comment) === state.typeFilter)
    && (!state.search || commentPlainText(comment).toLocaleLowerCase().includes(state.search));
}
function getVisibleCommentIndices() {
  return state.comments.filter(comment => {
    if (!commentMatchesFilter(comment)) return false;
    const node = commentCardNodeMap.get(comment.index) || fieldHeaderByIndexMap.get(comment.index);
    return node && !node.closest('[hidden], .htmlmd-group.collapsed .htmlmd-group-comments, .field-collapsed .field-comments');
  }).map(comment => comment.index);
}
function updateSearchCountAndIndicators(filtering, visibleCount) {
  const totalCount = Array.isArray(state.comments) ? state.comments.length : 0;
  const searchBar = document.getElementById('commentSearchBar');
  const searchToggleBtn = document.getElementById('searchToggleBtn');
  if (searchToggleBtn) {
    searchToggleBtn.classList.toggle('has-active-filter', filtering);
  }
  if (dom.commentSearchCount) {
    if (filtering) {
      dom.commentSearchCount.textContent = `${visibleCount} / ${totalCount}`;
    } else if (searchBar && !searchBar.hidden && totalCount > 0) {
      dom.commentSearchCount.textContent = `${totalCount} 条`;
    } else {
      dom.commentSearchCount.textContent = '';
    }
  }
}

function clearActiveCommentFilters(options = {}) {
  const { focusSearch = false } = options;
  const search = document.getElementById('commentSearch');
  const filter = document.getElementById('commentTypeFilter');
  const searchBar = document.getElementById('commentSearchBar');
  cancelCommentDrag();
  if (state.moveMode && typeof exitMoveMode === 'function') exitMoveMode();
  if (search) search.value = '';
  if (filter) filter.value = 'all';
  state.search = '';
  state.typeFilter = 'all';
  applyCommentFilters();
  if (focusSearch && search && searchBar && !searchBar.hidden) {
    search.focus();
  }
}

function toggleCommentSearchBar() {
  cancelCommentDrag();
  const bar = document.getElementById('commentSearchBar');
  const search = document.getElementById('commentSearch');
  const toggleBtn = document.getElementById('searchToggleBtn');
  if (!bar || !search) return;
  bar.hidden = !bar.hidden;
  if (toggleBtn) toggleBtn.setAttribute('aria-expanded', String(!bar.hidden));
  if (!bar.hidden) {
    applyCommentFilters();
    search.focus();
    if (typeof search.select === 'function') search.select();
  } else {
    updateSearchCountAndIndicators(
      Boolean(state.search || state.typeFilter !== 'all'),
      getVisibleCommentIndices().length,
    );
  }
}

function openOrFocusCommentSearch() {
  cancelCommentDrag();
  const bar = document.getElementById('commentSearchBar');
  const search = document.getElementById('commentSearch');
  const toggleBtn = document.getElementById('searchToggleBtn');
  if (!bar || !search) return;
  if (bar.hidden) {
    bar.hidden = false;
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'true');
    applyCommentFilters();
  }
  search.focus();
  if (typeof search.select === 'function') search.select();
}

function toggleOrFocusCommentSearch() {
  openOrFocusCommentSearch();
}

function isPureConvertibleLinkComment(comment) {
  if (!comment) return false;
  if (comment.type !== 'linkComment' && comment.type !== 'linkToNote' && comment.type !== 'summaryComment') {
    return false;
  }
  return typeof extractMarginNoteNoteId === 'function'
    && !!extractMarginNoteNoteId(comment.linkedNoteUrl || comment.text || '');
}

function isSingleUpdatableLinkComment(comment) {
  if (!comment) return false;
  if (isPureConvertibleLinkComment(comment)) return true;
  if (Array.isArray(comment.markdownLinks) && comment.markdownLinks.length === 1) return true;
  if (typeof extractMarkdownLinkTokens === 'function' && typeof comment.text === 'string') {
    return extractMarkdownLinkTokens(comment.text).length === 1;
  }
  return false;
}

function updateTopbarSpatialContext() {
  const totalCount = Array.isArray(state.comments) ? state.comments.length : 0;
  if (dom.currentFieldChip) {
    const shouldShow = Boolean(state.hasNativeData || totalCount > 0);
    dom.currentFieldChip.hidden = !shouldShow;
  }
  if (dom.topbarTotalCount) {
    dom.topbarTotalCount.textContent = String(totalCount);
  }
  if (dom.topbarCurrentField) {
    if (totalCount === 0) {
      dom.topbarCurrentField.textContent = '空卡片';
    } else if (dom.currentField && dom.currentField.textContent && dom.currentField.textContent !== '-') {
      dom.topbarCurrentField.textContent = dom.currentField.textContent;
    }
  }
  if (dom.mutationStatusPill) {
    if (state.pendingMutations && state.pendingMutations.size > 0) {
      dom.mutationStatusPill.textContent = '正在同步变更…';
      dom.mutationStatusPill.hidden = false;
    } else if (state.handwritingPendingCount > 0) {
      dom.mutationStatusPill.textContent = `手写转换 (${state.handwritingPendingCount})`;
      dom.mutationStatusPill.hidden = false;
    } else {
      dom.mutationStatusPill.hidden = true;
    }
  }
}

function updateCapabilityBadge(key, selectedCount, ready, fallbackHint) {
  if (!dom.selectionToolsPanel) return;
  const badge = dom.selectionToolsPanel.querySelector(`[data-capability-for="${key}"]`);
  if (!badge) return;
  if (selectedCount === 0) {
    badge.hidden = true;
    badge.classList.remove('is-ready');
    return;
  }
  badge.hidden = false;
  badge.classList.toggle('is-ready', ready);
  badge.textContent = ready ? '就绪' : fallbackHint;
}

function evaluateSelectionCapabilities(block, busy) {
  const selectedIndices = typeof getUniqueSortedIndices === 'function'
    ? getUniqueSortedIndices(state.selectedIndices)
    : Array.from(state.selectedIndices || []);
  const selectedCount = selectedIndices.length;
  const selectedComments = selectedIndices
    .map((idx) => (typeof getCommentByIndex === 'function' ? getCommentByIndex(idx) : null))
    .filter(Boolean);

  const canUpdateLink = selectedCount === 1
    && selectedComments.length === 1
    && isSingleUpdatableLinkComment(selectedComments[0]);
  const canConvertInline = selectedCount >= 1
    && selectedComments.length === selectedCount
    && selectedComments.every(isPureConvertibleLinkComment);
  const canMergeText = Boolean(
    block
    && block.contiguous
    && block.indices
    && block.indices.length >= 2
    && typeof getTextMergeUnsupportedComments === 'function'
    && getTextMergeUnsupportedComments(block.indices).length === 0,
  );
  const canMergeInline = Boolean(
    block
    && block.contiguous
    && block.indices
    && block.indices.length >= 2
    && typeof getInlineMergeUnsupportedComments === 'function'
    && getInlineMergeUnsupportedComments(block.indices).length === 0,
  );

  if (dom.updateLinkBtn) {
    dom.updateLinkBtn.disabled = busy || selectedCount === 0;
  }
  if (dom.ctxMergeTextBtn) {
    dom.ctxMergeTextBtn.hidden = !canMergeText;
    dom.ctxMergeTextBtn.disabled = busy || !canMergeText;
  }
  if (dom.ctxMergeInlineBtn) {
    dom.ctxMergeInlineBtn.hidden = !canMergeInline;
    dom.ctxMergeInlineBtn.disabled = busy || !canMergeInline;
  }
  if (dom.ctxConvertInlineBtn) {
    dom.ctxConvertInlineBtn.hidden = !canConvertInline;
    dom.ctxConvertInlineBtn.disabled = busy || !canConvertInline;
  }
  if (dom.ctxUpdateLinkBtn) {
    dom.ctxUpdateLinkBtn.hidden = !canUpdateLink;
    dom.ctxUpdateLinkBtn.disabled = busy || !canUpdateLink;
  }
  if (dom.contextualActionGroup) {
    const anyContextual = canMergeText || canMergeInline || canConvertInline || canUpdateLink;
    dom.contextualActionGroup.hidden = state.moveMode || !anyContextual;
  }

  updateCapabilityBadge(
    'updateLink',
    selectedCount,
    canUpdateLink,
    selectedCount !== 1 ? '限1条' : '需链接',
  );
  updateCapabilityBadge(
    'convertInline',
    selectedCount,
    canConvertInline,
    '需纯链接',
  );
  updateCapabilityBadge(
    'mergeInline',
    selectedCount,
    canMergeInline,
    selectedCount < 2 ? '需≥2条' : (!block || !block.contiguous ? '需连续' : '含不支持项'),
  );
  updateCapabilityBadge(
    'mergeText',
    selectedCount,
    canMergeText,
    selectedCount < 2 ? '需≥2条' : (!block || !block.contiguous ? '需连续' : '仅限文本'),
  );
}

function applyCommentFilters() {
  if (commentFilterFrame) cancelAnimationFrame(commentFilterFrame);
  commentFilterFrame = 0;
  const filtering = !!state.search || state.typeFilter !== 'all';
  commentCardNodeMap.forEach((card, index) => { card.hidden = !commentMatchesFilter(getCommentByIndex(index)); });
  fieldGroupNodeMap.forEach((node, id) => {
    const field = fieldLookupById.get(id);
    const any = field && field.comments.some(commentMatchesFilter);
    const headerMatches = field && field.index >= 0 && commentMatchesFilter(getCommentByIndex(field.index));
    node.hidden = filtering && !any && !headerMatches;
    node.classList.toggle('field-collapsed', state.collapsedFields.has(id));
    const toggle = node.querySelector('.field-fold-btn');
    if (toggle) { toggle.setAttribute('aria-expanded', String(!state.collapsedFields.has(id))); }
  });
  htmlMDGroupHeaderNodeMap.forEach((header, id) => {
    const group = htmlMDGroupLookupById.get(id);
    header.parentNode.classList.toggle('filter-empty', filtering && group && !group.comments.some(commentMatchesFilter));
  });
  const visibleIndices = getVisibleCommentIndices();
  const noMatches = document.getElementById('commentNoMatches');
  if (noMatches) noMatches.hidden = !filtering || visibleIndices.length > 0;
  updateSearchCountAndIndicators(filtering, visibleIndices.length);
  rebuildFieldHeaderPositions();
  updateCommentWorkspaceUI();
}
function updateCommentWorkspaceUI() {
  updateTopbarSpatialContext();
  const bar = document.getElementById('selectionActionBar');
  if (!bar) return;
  bar.hidden = !state.selectedIndices.size && !state.moveMode;
  bar.classList.toggle('picking-position', state.moveMode);
  if (dom.moveModeHint) dom.moveModeHint.hidden = !state.moveMode;
  const visible = new Set(getVisibleCommentIndices());
  const hidden = [...state.selectedIndices].filter(index => !visible.has(index)).length;
  document.getElementById('hiddenSelectedCount').textContent = hidden ? ` · ${hidden} 隐藏` : '';
  const busy = state.pendingMutations.size > 0 || state.isCommentsRendering || state.moveMode;
  const block = getSelectedContiguousBlock();
  evaluateSelectionCapabilities(block, busy);
  if (dom.moveUpBtn) dom.moveUpBtn.disabled = busy || !block || !block.contiguous || block.startPos === 0;
  if (dom.moveDownBtn) dom.moveDownBtn.disabled = busy || !block || !block.contiguous || block.endPos === state.comments.length - 1;
  document.getElementById('moveFieldBtn').disabled = busy || !state.selectedIndices.size;
  [dom.extractBtn, dom.deleteBtn].forEach(button => { if (button) button.disabled = busy || !state.selectedIndices.size; });
  // Single-row controls are also locked during a pending write.
  dom.commentsList.classList.toggle('workspace-busy', busy);
  dom.commentsList.querySelectorAll('input[type="checkbox"], .comment-drag-handle').forEach(node => {node.disabled = busy;});
  if (dom.mediaPreviewModal && dom.mediaPreviewModal.classList.contains('show')) {
    syncMediaPreviewSelectionButton();
  }
}
function describeCommentLanding(targetIndex) {
  const source = state.comments;
  const position = source.findIndex(c => c.index === targetIndex);
  const i = position < 0 ? source.length : position;
  return `${i ? commentPlainText(source[i - 1]).slice(0, 50) : '卡片开头'} → ${i < source.length ? commentPlainText(source[i]).slice(0, 50) : '卡片末尾'}`;
}
function submitCommentMove(indices, targetIndex, options = {}) {
  if (!state.noteId || state.pendingMutations.size || state.isCommentsRendering) return false;
  try {
    const plan = KnowledgeBaseCommentMove.plan(state.comments.length, indices, targetIndex);
    if (!plan.changed) return false;
    return Bridge.moveComments(state.noteId, plan.selected, targetIndex, options);
  } catch (error) { showToast(error.message); return false; }
}
function applyCommentMoveReceipt() {
  const receipt = pendingCommentMoveReceipt;
  if (!receipt || state.isCommentsRendering) return;
  pendingCommentMoveReceipt = null;
  if (receipt.noteId !== String(state.noteId) || receipt.currentRevision !== state.revision) return;
  if (Array.isArray(receipt.order)) {
    const remap = (ids, prefix) => new Set(ids.map(id => {
      if (id === 'field-default') return id;
      const position = receipt.order.indexOf(Number(id.slice(prefix.length)));
      return position < 0 ? null : prefix + position;
    }).filter(Boolean));
    state.collapsedFields = remap(receipt.collapsedFields || [], 'field-');
    htmlMDGroupCollapsedIds = remap(receipt.collapsedGroups || [], 'htmlmd-group-');
    (receipt.expanded || []).forEach(item => {
      const card = commentCardNodeMap.get(receipt.order.indexOf(item.index));
      const preview = card?.querySelector('.comment-preview'), button = card?.querySelector('.expand-btn');
      if (preview && button) { preview.classList.remove('collapsed'); button.textContent = '收起'; }
    });
  }
  replaceSelection(receipt.selectedIndices);
  state.selectionAnchor = receipt.selectedIndices[0];
  const index = receipt.preferredCommentIndex;
  const field = state.fields.find(f => f.index === index || f.comments.some(c => c.index === index));
  if (field) {
    state.collapsedFields.delete(getFieldUID(field));
    (field.htmlMDGroups || []).forEach(group => {
      if (group.comments.some(c => c.index === index)) htmlMDGroupCollapsedIds.delete(group.uid);
    });
  }
  syncHtmlMDGroupCollapseVisibility();
  applyCommentFilters();
  updateUI();
  const card = commentCardNodeMap.get(index) || fieldHeaderByIndexMap.get(index);
  // An active filter is preserved; hidden moved items remain explicitly counted.
  if (card && !card.closest('[hidden]')) {
    card.scrollIntoView({block: 'nearest'});
    const selector = receipt.focusSelector || '.comment-drag-handle';
    const target = card.querySelector(selector);
    if (target) target.focus({preventScroll: true});
  }
}
function refreshFieldMoveList() {
  const list = document.getElementById('fieldMoveList');
  if (!list) return;
  list.hidden = !state.fieldMoveMode;
  dom.fieldNavList.hidden = state.fieldMoveMode;
  list.replaceChildren();
  if (!state.fieldMoveMode) return;
  const fields = state.fields.some(f => f.index < 0) ? state.fields : [{name:'摘录',index:-1,comments:[],startIndex:0,endIndex:-1}, ...state.fields];
  fields.forEach(field => {
    const row = document.createElement('div'); row.className = 'field-move-row';
    const label = document.createElement('span'); label.textContent = field.name + (field.comments.length ? '' : ' · 空'); row.appendChild(label);
    ['top', 'bottom'].forEach(boundary => {
      const button = document.createElement('button'); button.className = 'icon-btn'; button.type = 'button';
      button.innerHTML = uiIcon(boundary);
      const title = `${field.name.replace(/[：:]+$/g, '')}${boundary === 'top' ? '顶部' : '底部'}`;
      button.title = title; button.setAttribute('aria-label', title);
      button.disabled = !state.selectedIndices.size || state.pendingMutations.size > 0;
      button.addEventListener('click', () => {
        const current = fieldLookupById.get(getFieldUID(field)) || (field.index < 0 ? field : null);
        if (!current) return;
        const target = getCommentIndexAtPosition(boundary === 'top' ? current.startIndex : Math.max(current.startIndex, current.endIndex + 1), {fallbackToAppend: true});
        if (submitCommentMove([...state.selectedIndices], target)) closeCompactToolsPanel();
      }); row.appendChild(button);
    }); list.appendChild(row);
  });
}
function decorateCommentControls(card) {
  const header = card.querySelector('.comment-header');
  if (!header) return;
  const checkbox = card.querySelector('.comment-checkbox');
  if (checkbox) {
    checkbox.setAttribute('aria-label', `选择第 ${Number(card.dataset.index) + 1} 条评论`);
    const hit = document.createElement('label'); hit.className = 'comment-select-hit';
    checkbox.replaceWith(hit); hit.appendChild(checkbox);
  }
  const actions = [...card.querySelectorAll('.copy-comment-btn, .pin-comment-btn, .link-update-btn, .placeholder-replace-btn, .link-edit-btn, .link-locate-btn')];
  if (actions.length) {
    const menu = document.createElement('details'); menu.className = 'comment-row-menu';
    const trigger = document.createElement('summary'); trigger.className = 'icon-btn'; trigger.innerHTML = uiIcon('more'); trigger.title = '评论操作'; trigger.setAttribute('aria-label', '评论操作');
    menu.appendChild(trigger);
    const panel = document.createElement('div'); panel.className = 'comment-row-actions';
    actions.forEach(button => {
      const item = button.closest('.link-subitem');
      const context = item?.querySelector('.link-display-text')?.textContent;
      const label = (button.getAttribute('aria-label') || button.title) + (context ? ' · ' + context : '');
      const text = document.createElement('span'); text.textContent = label; button.appendChild(text); panel.appendChild(button);
    }); menu.appendChild(panel); header.appendChild(menu);
    menu.addEventListener('toggle', () => {
      if (!menu.open) return;
      dom.commentsList.querySelectorAll('details[open]').forEach(other => {if (other !== menu) other.open = false;});
      const rect = trigger.getBoundingClientRect(), height = window.visualViewport?.height || innerHeight;
      panel.style.position = 'fixed'; panel.style.maxHeight = `${Math.max(44, height - 16)}px`;
      panel.style.left = `${Math.max(8, Math.min(innerWidth - panel.offsetWidth - 8, rect.right - panel.offsetWidth))}px`;
      panel.style.right = 'auto'; panel.style.top = `${Math.max(8, Math.min(height - panel.offsetHeight - 8, rect.bottom))}px`;
    });
  }
  const grip = document.createElement('button'); grip.type = 'button'; grip.className = 'icon-btn comment-drag-handle';
  grip.dataset.index = card.dataset.index; grip.setAttribute('aria-label', '拖动评论'); grip.title = '拖动评论；空格进入键盘移动';
  grip.innerHTML = uiIcon('grip', 20);
  header.appendChild(grip);
}
function handleWorkspaceListClick(event) {
  const target = event.target;
  if (state.pendingMutations.size || state.isCommentsRendering) { event.preventDefault(); return true; }
  if (target.closest('.comment-row-menu summary, .comment-drag-handle')) return true;
  const fold = target.closest('.field-fold-btn');
  if (fold) {
    const id = fold.closest('.field-group').dataset.fieldId;
    if (state.collapsedFields.has(id)) state.collapsedFields.delete(id); else state.collapsedFields.add(id);
    applyCommentFilters(); return true;
  }
  const box = target.closest('.comment-checkbox');
  if (!box) return false;
  const index = Number(box.closest('.comment-card').dataset.index);
  if (event.shiftKey && state.selectionAnchor != null) {
    event.preventDefault();
    const indices = getVisibleCommentIndices(), a = indices.indexOf(state.selectionAnchor), b = indices.indexOf(index);
    if (a >= 0 && b >= 0) { indices.slice(Math.min(a,b), Math.max(a,b)+1).forEach(i => state.selectedIndices.add(i)); updateUI(); }
    workspaceShiftClick = true; queueMicrotask(() => { workspaceShiftClick = false; }); return true;
  }
  if (state.selectionMode === 'range') { event.preventDefault(); handleRangeSelect(index); return true; }
  return false;
}
function cancelCommentDrag() { finishCommentDrag(false); }
function finishCommentDrag(commit) {
  const session = commentDrag;
  if (!session) return;
  commentDrag = null;
  dom.commentsSection.classList.remove('comment-drag-active');
  dom.commentsList.inert = false;
  if (session.overlay) session.overlay.remove();
  try { if (dom.commentsSection.hasPointerCapture(session.pointerId)) dom.commentsSection.releasePointerCapture(session.pointerId); } catch (_) {}
  if (session.trigger.isConnected) session.trigger.focus({preventScroll: true});
  if (commit && session.active && !session.cancelled && session.noteId === state.noteId && session.revision === state.revision) {
    submitCommentMove(session.indices, session.remaining[session.target]?.index ?? state.comments.length);
  }
}
function beginCommentDrag(event, keyboard = false) {
  const trigger = event.target.closest('.comment-drag-handle');
  if (!trigger || commentDrag || state.pendingMutations.size || state.isCommentsRendering || state.moveMode || state.compactPanel || getVisibleManagedModals().length) return;
  if (!keyboard && (event.button !== 0 || event.isPrimary === false)) return;
  const index = Number(trigger.dataset.index);
  const indices = state.selectedIndices.has(index) ? [...state.selectedIndices].sort((a,b) => a-b) : [index];
  if (indices.length >= state.comments.length) return;
  event.preventDefault(); event.stopPropagation();
  const rect = dom.commentsSection.getBoundingClientRect();
  const selected = new Set(indices), remaining = state.comments.filter(c => !selected.has(c.index));
  const from = state.comments.slice(0, indices[0]).filter(c => !selected.has(c.index)).length;
  const grip = trigger.getBoundingClientRect();
  commentDrag = {trigger, pointerId: event.pointerId, keyboard, indices, remaining, from, target: from,
    x: keyboard ? grip.left : event.clientX, y: keyboard ? grip.top + grip.height/2 : event.clientY,
    scrollTop: dom.commentsSection.scrollTop, scrollLeft: dom.commentsSection.scrollLeft,
    noteId: state.noteId, revision: state.revision, rect, top: rect.top + 30, bottom: rect.bottom - 28,
    summaries: new Map(state.comments.map(c => [c.index, {text: commentPlainText(c), image: getCommentMediaSources(c)[0]?.src || ''}])),
    active: false, cancelled: false};
  try { if (!keyboard) dom.commentsSection.setPointerCapture(event.pointerId); } catch (_) {}
  if (keyboard) activateCommentDrag();
}
function activateCommentDrag() {
  const s = commentDrag; if (!s || s.active) return;
  s.active = true;
  state.selectionMode = 'manual'; state.rangeSelectStart = null; dom.rangeSelectHint.classList.remove('show');
  clearRangeSelectionStyles(); setSelectionModeButtonActive('manual');
  dom.commentsList.querySelectorAll('details[open]').forEach(menu => { menu.open = false; });
  dom.commentsSection.classList.add('comment-drag-active'); dom.commentsList.inert = true;
  const overlay = document.createElement('section'); overlay.className = 'comment-drag-overview'; overlay.setAttribute('aria-label', '评论移动总览');
  Object.assign(overlay.style, {left: `${s.rect.left}px`, top: `${s.rect.top}px`, width: `${s.rect.width}px`, height: `${s.rect.height}px`});
  overlay.innerHTML = '<header><span>移动评论</span><span class="drag-position" aria-live="polite"></span></header><div class="drag-window"><div class="drag-strip"></div></div><div class="drag-track"><div class="drag-thumb">' + uiIcon('grip', 16) + '</div></div><footer></footer>';
  document.body.appendChild(overlay); s.overlay = overlay; renderCommentDrag();
}
function renderCommentDrag() {
  const s = commentDrag; if (!s || !s.overlay) return;
  const target = s.target;
  s.overlay.classList.toggle('cancelled', s.cancelled);
  s.overlay.querySelector('.drag-position').textContent = `${target + 1} / ${s.remaining.length + 1}`;
  s.overlay.querySelector('footer').textContent = s.cancelled ? '松手取消' : s.keyboard ? '方向键定位 · 回车确认 · Esc 取消' : '松手移动 · 横向移开取消';
  if (s.renderedTarget !== target) {
    s.renderedTarget = target;
    const radius = Math.max(4, Math.ceil(s.rect.height / 36));
    const start = Math.max(0, target - radius), end = Math.min(s.remaining.length, target + radius);
    const strip = s.overlay.querySelector('.drag-strip'); strip.replaceChildren();
    for (let i = start; i <= end; i++) {
      if (i === target) {
        const landing = document.createElement('div'); landing.className = 'drag-landing';
        const rawTarget = s.remaining[target]?.index ?? state.comments.length;
        const field = [...state.fields].reverse().find(f => f.index < rawTarget);
        landing.textContent = `${field?.name || '摘录区'} · ${s.indices.length > 1 ? s.indices.length + ' 条评论' : s.summaries.get(s.indices[0]).text.slice(0, 100)}`;
        strip.appendChild(landing);
      }
      if (i === end) break;
      const comment = s.remaining[i], info = s.summaries.get(comment.index);
      const row = document.createElement('div'); row.className = `drag-summary${i === target - 1 || i === target ? ' neighbor' : ''}`;
      const ordinal = document.createElement('small'); ordinal.textContent = String(comment.index + 1); row.appendChild(ordinal);
      if (info.image) { const img = document.createElement('img'); img.src = info.image; img.alt = '评论缩略图'; row.appendChild(img); }
      const text = document.createElement('span'); text.textContent = info.text || comment.type; row.appendChild(text); strip.appendChild(row);
    }
  }
  const viewport = s.overlay.querySelector('.drag-window'), landing = s.overlay.querySelector('.drag-landing');
  const y = s.keyboard ? s.top + target / Math.max(1,s.remaining.length) * (s.bottom-s.top) : Math.max(s.top, Math.min(s.bottom,s.currentY ?? s.y));
  const center = Math.max(landing.offsetHeight/2 + 4, Math.min(viewport.clientHeight-landing.offsetHeight/2-4, y-s.rect.top-30));
  s.overlay.querySelector('.drag-strip').style.transform = `translateY(${center-landing.offsetTop-landing.offsetHeight/2}px)`;
  s.overlay.querySelector('.drag-thumb').style.top = `${center}px`;
}
function moveCommentDrag(event) {
  const s = commentDrag; if (!s || s.keyboard || event.pointerId !== s.pointerId) return;
  if (s.noteId !== state.noteId || s.revision !== state.revision || state.pendingMutations.size) return cancelCommentDrag();
  if (!s.active && Math.hypot(event.clientX-s.x,event.clientY-s.y) <= 6) return;
  event.preventDefault();
  if (!s.active) activateCommentDrag();
  s.currentY = event.clientY;
  s.cancelled = Math.abs(event.clientX-s.x)>100 || event.clientY<s.rect.top-55 || event.clientY>s.rect.bottom+55;
  s.target = KnowledgeBaseCommentMove.dragTarget(s.from, s.remaining.length+1, event.clientY,s.y,s.top,s.bottom);
  renderCommentDrag();
}
function revealFocusedCommentModalInput() {
  const input = document.activeElement;
  if (!input?.matches('input, textarea, select, [contenteditable="true"]')) return;
  const body = input.closest('.modal-overlay.show .modal-body');
  if (!body) return;
  const bounds = body.getBoundingClientRect(), rect = input.getBoundingClientRect();
  // Scroll only the modal body; scrolling the page makes iPad pan the visual viewport again.
  const top = bounds.top + 8, bottom = bounds.bottom - 8;
  if (rect.top < top) body.scrollTop += rect.top - top;
  else if (rect.bottom > bottom) body.scrollTop += Math.min(rect.bottom - bottom, rect.top - top);
}

function findFieldContainingCommentIndex(commentIndex) {
  const fields = Array.isArray(state.fields) ? state.fields : [];
  return fields.find(
    (field) => field
      && Array.isArray(field.comments)
      && field.comments.some((comment) => comment && comment.index === commentIndex),
  ) || null;
}

function getMediaDiagnosticText(comment, source) {
  if (!comment || !source || source.kind !== 'drawing') return '';
  if (comment.drawingPreviewOnly) {
    const isLegacy = Array.isArray(comment.drawingPreviewDiagnostics)
      && comment.drawingPreviewDiagnostics.some((item) => item && item.code === 'legacy-preview');
    return isLegacy
      ? '兼容显示；笔色和笔触样式可能与原始手写不同。'
      : '绘图格式尚未完全支持，仅供近似预览。';
  }
  if (comment.drawingPreviewPending) {
    return '手写内容正在转换，完成后将自动刷新。';
  }
  return '';
}

function collectCardMediaItems() {
  const items = [];
  const comments = Array.isArray(state.comments) ? state.comments : [];
  comments.forEach((comment) => {
    if (!comment || typeof getCommentMediaSources !== 'function') return;
    const sources = getCommentMediaSources(comment);
    if (!Array.isArray(sources) || sources.length === 0) return;
    const typeInfo = typeof getTypeInfo === 'function'
      ? getTypeInfo(comment.type)
      : { label: '评论媒体' };
    const field = findFieldContainingCommentIndex(comment.index);
    const plainText = commentPlainText(comment);
    sources.forEach((source, mediaIndex) => {
      if (!source || !source.src) return;
      items.push({
        commentIndex: comment.index,
        mediaIndex,
        kind: source.kind || 'image',
        src: source.src,
        typeLabel: source.kind === 'drawing' ? `${typeInfo.label} · 手写预览` : typeInfo.label,
        field,
        warning: getMediaDiagnosticText(comment, source),
        plainText: plainText && plainText !== comment.type ? plainText : '',
      });
    });
  });
  return items;
}

function syncMediaPreviewSelectionButton() {
  if (!dom.mediaPreviewSelectBtn) return;
  const item = mediaPreviewState.items[mediaPreviewState.activeFlatIndex];
  const isSelected = Boolean(item && state.selectedIndices && state.selectedIndices.has(item.commentIndex));
  dom.mediaPreviewSelectBtn.textContent = isSelected ? '已选中评论' : '选中评论';
  dom.mediaPreviewSelectBtn.setAttribute('aria-pressed', String(isSelected));
}

function renderMediaPreviewModal() {
  const items = mediaPreviewState.items;
  const item = items[mediaPreviewState.activeFlatIndex];
  if (!item || !dom.mediaPreviewModal) return;

  if (dom.mediaPreviewModalTitle) {
    dom.mediaPreviewModalTitle.textContent = `#${item.commentIndex + 1} ${item.typeLabel}`;
  }
  if (dom.mediaPreviewCounter) {
    dom.mediaPreviewCounter.textContent = `${mediaPreviewState.activeFlatIndex + 1} / ${items.length}`;
  }
  if (dom.mediaPreviewImg) {
    dom.mediaPreviewImg.src = item.src;
    dom.mediaPreviewImg.alt = `#${item.commentIndex + 1} ${item.typeLabel}`;
  }
  if (dom.mediaPreviewStage) {
    dom.mediaPreviewStage.classList.toggle('is-zoomed', Boolean(mediaPreviewState.zoomed));
    if (mediaPreviewState.zoomed) {
      dom.mediaPreviewStage.setAttribute('tabindex', '0');
    } else {
      dom.mediaPreviewStage.removeAttribute('tabindex');
    }
  }
  if (dom.mediaPreviewZoomBtn) {
    dom.mediaPreviewZoomBtn.textContent = mediaPreviewState.zoomed ? '适应窗口' : '放大查看';
    dom.mediaPreviewZoomBtn.setAttribute('aria-pressed', String(Boolean(mediaPreviewState.zoomed)));
  }
  if (dom.mediaPreviewCaption) {
    const fieldName = item.field && item.field.name ? String(item.field.name).replace(/[：:]+$/g, '') : '摘录';
    const parts = [`所属字段：${fieldName}`];
    if (item.warning) parts.push(item.warning);
    if (item.plainText) parts.push(item.plainText.slice(0, 140));
    dom.mediaPreviewCaption.textContent = parts.join(' · ');
  }
  if (dom.mediaPreviewPrevBtn) dom.mediaPreviewPrevBtn.disabled = items.length <= 1;
  if (dom.mediaPreviewNextBtn) dom.mediaPreviewNextBtn.disabled = items.length <= 1;

  if (dom.mediaPreviewProofBtn) {
    const rawFieldName = item.field && item.field.name ? String(item.field.name).trim() : '';
    const normalizedFieldName = typeof normalizeFieldLabelForOutline === 'function'
      ? normalizeFieldLabelForOutline(rawFieldName)
      : rawFieldName.replace(/[：:]+$/g, '').trim();
    const isProofField = ['证明', '反例', '原理'].includes(normalizedFieldName);
    dom.mediaPreviewProofBtn.hidden = !isProofField;
    if (isProofField) {
      dom.mediaPreviewProofBtn.textContent = `${normalizedFieldName}阅读`;
    }
  }

  syncMediaPreviewSelectionButton();
}

function openMediaPreviewModal(commentIndex, mediaIndex = 0, triggerNode = null) {
  if (!dom.mediaPreviewModal) return false;
  const items = collectCardMediaItems();
  if (items.length === 0) {
    showToast('当前卡片没有可检视的媒体');
    return false;
  }
  let targetFlatIndex = items.findIndex(
    (entry) => entry.commentIndex === commentIndex && entry.mediaIndex === mediaIndex,
  );
  if (targetFlatIndex < 0) {
    targetFlatIndex = items.findIndex((entry) => entry.commentIndex === commentIndex);
  }
  mediaPreviewState.items = items;
  mediaPreviewState.activeFlatIndex = targetFlatIndex >= 0 ? targetFlatIndex : 0;
  mediaPreviewState.zoomed = false;

  if (triggerNode && typeof triggerNode.focus === 'function' && document.activeElement === document.body) {
    triggerNode.focus({ preventScroll: true });
  }
  renderMediaPreviewModal();
  showManagedModal(dom.mediaPreviewModal, {
    initialFocus: dom.mediaPreviewCloseBtn || dom.mediaPreviewZoomBtn,
  });
  return true;
}

function closeMediaPreviewModal() {
  if (!dom.mediaPreviewModal) return;
  mediaPreviewState.zoomed = false;
  if (dom.mediaPreviewStage) {
    dom.mediaPreviewStage.classList.remove('is-zoomed');
    dom.mediaPreviewStage.removeAttribute('tabindex');
  }
  hideManagedModal(dom.mediaPreviewModal);
  if (typeof notifyCommentInteractionSettled === 'function') {
    notifyCommentInteractionSettled();
  }
}

function stepMediaPreview(delta) {
  const count = mediaPreviewState.items.length;
  if (count <= 1) return;
  mediaPreviewState.activeFlatIndex = (mediaPreviewState.activeFlatIndex + delta + count) % count;
  mediaPreviewState.zoomed = false;
  renderMediaPreviewModal();
}

function toggleMediaPreviewZoom() {
  mediaPreviewState.zoomed = !mediaPreviewState.zoomed;
  if (dom.mediaPreviewStage) {
    dom.mediaPreviewStage.classList.toggle('is-zoomed', mediaPreviewState.zoomed);
    if (mediaPreviewState.zoomed) {
      dom.mediaPreviewStage.setAttribute('tabindex', '0');
    } else {
      dom.mediaPreviewStage.removeAttribute('tabindex');
    }
  }
  if (dom.mediaPreviewZoomBtn) {
    dom.mediaPreviewZoomBtn.textContent = mediaPreviewState.zoomed ? '适应窗口' : '放大查看';
    dom.mediaPreviewZoomBtn.setAttribute('aria-pressed', String(mediaPreviewState.zoomed));
  }
}

function toggleMediaPreviewCommentSelection() {
  const item = mediaPreviewState.items[mediaPreviewState.activeFlatIndex];
  if (!item) return;
  if (state.pendingMutations.size > 0 || state.isCommentsRendering) return;
  toggleSelection(item.commentIndex);
  state.selectionAnchor = item.commentIndex;
  syncMediaPreviewSelectionButton();
}

function locateMediaPreviewComment() {
  const item = mediaPreviewState.items[mediaPreviewState.activeFlatIndex];
  closeMediaPreviewModal();
  if (!item) return;
  const fieldId = item.field && typeof getFieldUID === 'function' ? getFieldUID(item.field) : '';
  if (typeof revealNavigationTargetContext === 'function') {
    revealNavigationTargetContext(fieldId, item.commentIndex);
  }
  let card = commentCardNodeMap.get(item.commentIndex);
  if (card && card.closest('[hidden]') && (state.search || state.typeFilter !== 'all')) {
    clearActiveCommentFilters();
    card = commentCardNodeMap.get(item.commentIndex);
  }
  if (card) {
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (typeof flashHtmlMDAnchorCard === 'function') {
      flashHtmlMDAnchorCard(card);
    }
  }
}

function openMediaPreviewProofWorkbench() {
  const item = mediaPreviewState.items[mediaPreviewState.activeFlatIndex];
  const rawFieldName = item && item.field && item.field.name ? String(item.field.name).trim() : '';
  const fieldName = typeof normalizeFieldLabelForOutline === 'function'
    ? normalizeFieldLabelForOutline(rawFieldName)
    : rawFieldName.replace(/[：:]+$/g, '').trim();
  closeMediaPreviewModal();
  if (!state.noteId || !fieldName || !window.Bridge || typeof Bridge.openProofStructureWorkbench !== 'function') {
    showToast('结构图入口尚未就绪');
    return;
  }
  Bridge.openProofStructureWorkbench(state.noteId, fieldName);
}

function handleMediaPreviewKeydown(event) {
  if (!event || !dom.mediaPreviewModal || !dom.mediaPreviewModal.classList.contains('show')) return false;
  const active = document.activeElement;
  const isStageScrolled = mediaPreviewState.zoomed && active === dom.mediaPreviewStage;
  if (event.key === 'ArrowLeft' && !isStageScrolled) {
    if (mediaPreviewState.items.length > 1) {
      event.preventDefault();
      stepMediaPreview(-1);
      return true;
    }
  }
  if (event.key === 'ArrowRight' && !isStageScrolled) {
    if (mediaPreviewState.items.length > 1) {
      event.preventDefault();
      stepMediaPreview(1);
      return true;
    }
  }
  if (event.key === ' ') {
    const activeTag = String((active && active.tagName) || '').toUpperCase();
    if (!['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY', 'A'].includes(activeTag)) {
      event.preventDefault();
      toggleMediaPreviewZoom();
      return true;
    }
  }
  return false;
}

function bindCommentWorkspace() {
  const search = document.getElementById('commentSearch'), filter = document.getElementById('commentTypeFilter');
  const apply = () => {
    cancelCommentDrag(); if (state.moveMode) exitMoveMode();
    state.search = search.value.trim().toLocaleLowerCase(); state.typeFilter = filter.value;
    commentFilterFrame = requestAnimationFrame(applyCommentFilters);
  };
  search.addEventListener('input', apply); filter.addEventListener('change', apply);
  search.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
    if (getVisibleManagedModals().length > 0 || state.compactPanel || state.moveMode) return;
    event.preventDefault();
    event.stopPropagation();
    if (search.value || filter.value !== 'all') {
      clearActiveCommentFilters({ focusSearch: true });
      return;
    }
    const bar = document.getElementById('commentSearchBar');
    const toggleBtn = document.getElementById('searchToggleBtn');
    if (bar) bar.hidden = true;
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-expanded', 'false');
      toggleBtn.focus();
    }
    updateSearchCountAndIndicators(false, 0);
  });
  document.getElementById('clearCommentFilter').addEventListener('click', () => clearActiveCommentFilters({ focusSearch: true }));
  document.getElementById('searchToggleBtn').addEventListener('click', () => toggleCommentSearchBar());
  const empty = document.createElement('div');
  empty.id = 'commentNoMatches';
  empty.className = 'comment-no-matches';
  empty.hidden = true;
  empty.innerHTML = '<div class="comment-no-matches-title">没有匹配的评论</div><button type="button" class="text-btn primary-text-btn clear-filter-inline-btn" data-clear-comment-filter="true">清除筛选条件</button>';
  empty.addEventListener('click', event => {
    if (event.target && event.target.closest && event.target.closest('[data-clear-comment-filter]')) {
      clearActiveCommentFilters({ focusSearch: true });
    }
  });
  dom.commentsSection.appendChild(empty);
  document.addEventListener('selectionchange', () => {
    if (!document.getSelection || !dom.commentsList) return;
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed) return;
    const text = String(selection.toString() || '').trim();
    if (!text) return;
    const anchorNode = selection.anchorNode;
    const focusNode = selection.focusNode;
    const anchorEl = anchorNode && (anchorNode.nodeType === 1 ? anchorNode : anchorNode.parentElement);
    const focusEl = focusNode && (focusNode.nodeType === 1 ? focusNode : focusNode.parentElement);
    const insidePreview = (anchorEl && anchorEl.closest && anchorEl.closest('.comment-preview') && dom.commentsList.contains(anchorEl))
      || (focusEl && focusEl.closest && focusEl.closest('.comment-preview') && dom.commentsList.contains(focusEl));
    if (insidePreview) {
      state.lastPreviewTextSelection = { text, at: Date.now() };
    }
  });
  dom.compactToolTabs.forEach(button => button.addEventListener('click', () => {state.fieldMoveMode=false;refreshFieldMoveList();}));
  document.getElementById('moveFieldBtn').addEventListener('click', () => {state.fieldMoveMode=true;openCompactToolsPanel('fields');});
  dom.commentsList.addEventListener('pointerdown', event => beginCommentDrag(event));
  dom.commentsList.addEventListener('keydown', event => { if ([' ', 'Enter'].includes(event.key) && !event.isComposing) beginCommentDrag(event,true); });
  document.addEventListener('pointermove', moveCommentDrag, {passive:false,capture:true});
  document.addEventListener('pointerup', event => {
    if (!commentDrag || commentDrag.keyboard || event.pointerId !== commentDrag.pointerId) return;
    if (commentDrag.active) moveCommentDrag(event); finishCommentDrag(true);
  },true);
  document.addEventListener('pointerdown', event => {if(commentDrag && event.pointerId!==commentDrag.pointerId)cancelCommentDrag();},true);
  document.addEventListener('touchstart', event => {if(event.touches.length>1)cancelCommentDrag();},{passive:true,capture:true});
  document.addEventListener('pointercancel',cancelCommentDrag,true);
  document.addEventListener('click', event => {
    if (!event.target.closest('.comment-row-menu')) dom.commentsList.querySelectorAll('details[open]').forEach(menu => {menu.open = false;});
  });
  dom.commentsSection.addEventListener('lostpointercapture',cancelCommentDrag);
  window.addEventListener('blur',cancelCommentDrag); window.addEventListener('pagehide',cancelCommentDrag);
  window.addEventListener('scroll', event => {
    if (!commentDrag) return;
    if (event.target === dom.commentsSection && dom.commentsSection.scrollTop === commentDrag.scrollTop && dom.commentsSection.scrollLeft === commentDrag.scrollLeft) return;
    cancelCommentDrag();
  }, true);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)cancelCommentDrag();});
  document.addEventListener('keydown',event=>{
    const s=commentDrag;
    if (!s && event.key === 'Escape') {
      const menu = dom.commentsList.querySelector('details[open]');
      if (menu) {event.preventDefault(); event.stopImmediatePropagation(); menu.open=false; menu.querySelector('summary').focus();}
      return;
    }
    if(!s||event.isComposing||event.keyCode===229)return;
    if(['Escape','Tab'].includes(event.key)){event.preventDefault();event.stopImmediatePropagation();cancelCommentDrag();return;}
    if(!s.keyboard||!['ArrowUp','ArrowDown','Home','End','Enter',' '].includes(event.key))return;
    event.preventDefault();event.stopImmediatePropagation();
    if(['Enter',' '].includes(event.key))return finishCommentDrag(true);
    s.target=event.key==='Home'?0:event.key==='End'?s.remaining.length:Math.max(0,Math.min(s.remaining.length,s.target+(event.key==='ArrowUp'?-1:1)));renderCommentDrag();
  },true);
  let viewportFrame = 0;
  const resize = () => {
    cancelCommentDrag();
    const viewport = window.visualViewport, style = document.documentElement.style;
    style.setProperty('--comment-viewport-height', `${viewport ? viewport.height : innerHeight}px`);
    style.setProperty('--comment-viewport-top', `${viewport ? viewport.offsetTop : 0}px`);
    cancelAnimationFrame(viewportFrame);
    viewportFrame = requestAnimationFrame(revealFocusedCommentModalInput);
  };
  window.addEventListener('resize', resize);
  window.visualViewport?.addEventListener('resize', resize);
  window.visualViewport?.addEventListener('scroll', resize);
  document.addEventListener('focusin', () => {
    cancelAnimationFrame(viewportFrame);
    viewportFrame = requestAnimationFrame(revealFocusedCommentModalInput);
  });
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    const r = dom.commentsSection.getBoundingClientRect();
    if (commentDrag && (r.width !== commentDrag.rect.width || r.height !== commentDrag.rect.height)) cancelCommentDrag();
  }) : null;
  observer?.observe(dom.commentsSection);
  resize();applyCommentFilters();
}
