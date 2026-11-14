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
  if (dom.typeFilterPills) {
    dom.typeFilterPills.querySelectorAll('[data-type-filter]').forEach((pill) => {
      const active = pill.dataset.typeFilter === state.typeFilter;
      pill.classList.toggle('active', active);
      pill.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }
  if (dom.workbenchStrip) {
    const rangeQuickBtn = dom.workbenchStrip.querySelector('[data-quick-select="range"]');
    if (rangeQuickBtn) {
      const rangeActive = state.selectionMode === 'range';
      rangeQuickBtn.classList.toggle('active', rangeActive);
      rangeQuickBtn.setAttribute('aria-pressed', rangeActive ? 'true' : 'false');
    }
  }
  const bar = document.getElementById('selectionActionBar');
  if (!bar) return;
  const wasBarHidden = bar.hidden;
  bar.hidden = !state.selectedIndices.size && !state.moveMode;
  bar.classList.toggle('picking-position', state.moveMode);
  if (dom.moveModeHint) dom.moveModeHint.hidden = !state.moveMode;
  const scope = document.getElementById('selectionScope');
  if (scope) {
    scope.textContent = bar.hidden ? '' : describeSelectionScope();
    scope.hidden = state.moveMode || !scope.textContent;
  }
  const trayClear = document.getElementById('trayClearBtn');
  if (trayClear) trayClear.hidden = state.moveMode;
  const visible = new Set(getVisibleCommentIndices());
  const hidden = [...state.selectedIndices].filter(index => !visible.has(index)).length;
  document.getElementById('hiddenSelectedCount').textContent = hidden ? ` · ${hidden} 隐藏` : '';
  const busy = state.pendingMutations.size > 0 || state.isCommentsRendering || state.moveMode;
  if ((bar.hidden || busy) && typeof closeDeleteConfirmPopover === 'function') {
    closeDeleteConfirmPopover({ restoreFocus: false });
  }
  const block = getSelectedContiguousBlock();
  evaluateSelectionCapabilities(block, busy);
  let canStepUp = false;
  let canStepDown = false;
  if (block && block.indices && block.indices.length > 0) {
    if (typeof KnowledgeBaseCommentMove !== 'undefined' && typeof KnowledgeBaseCommentMove.planStep === 'function') {
      try {
        canStepUp = KnowledgeBaseCommentMove.planStep(state.comments.length, block.indices, 'up', 1).changed;
        canStepDown = KnowledgeBaseCommentMove.planStep(state.comments.length, block.indices, 'down', 1).changed;
      } catch (_) {}
    } else if (block.contiguous) {
      canStepUp = block.startPos > 0;
      canStepDown = block.endPos < state.comments.length - 1;
    }
  }
  if (dom.moveUpBtn) dom.moveUpBtn.disabled = busy || !canStepUp;
  if (dom.moveDownBtn) dom.moveDownBtn.disabled = busy || !canStepDown;
  document.getElementById('moveFieldBtn').disabled = busy || !state.selectedIndices.size;
  [dom.extractBtn, dom.deleteBtn].forEach(button => { if (button) button.disabled = busy || !state.selectedIndices.size; });
  // Single-row controls are also locked during a pending write; multi-select syncs step availability.
  dom.commentsList.classList.toggle('workspace-busy', busy);
  dom.commentsList.querySelectorAll('input[type="checkbox"], .comment-drag-handle').forEach(node => {node.disabled = busy;});
  const lastPos = state.comments.length - 1;
  const isMultiSelect = state.selectedIndices.size > 1;
  commentCardNodeMap.forEach((card, commentIndex) => {
    const pos = getCommentPositionByIndex(commentIndex);
    const inMulti = isMultiSelect && state.selectedIndices.has(commentIndex);
    const upBtn = card.querySelector('.quick-move-btn[data-direction="up"]');
    const downBtn = card.querySelector('.quick-move-btn[data-direction="down"]');
    if (upBtn) {
      upBtn.disabled = busy || (inMulti ? !canStepUp : pos <= 0);
      upBtn.title = inMulti ? `同步上移已选 ${state.selectedIndices.size} 条（长按置顶）` : '上移一位（长按置顶）';
    }
    if (downBtn) {
      downBtn.disabled = busy || (inMulti ? !canStepDown : (pos < 0 || pos >= lastPos));
      downBtn.title = inMulti ? `同步下移已选 ${state.selectedIndices.size} 条（长按置底）` : '下移一位（长按置底）';
    }
  });
  if (wasBarHidden && !bar.hidden && state.selectionAnchor != null && dom.commentsSection) {
    requestAnimationFrame(() => {
      if (bar.hidden || !dom.commentsSection) return;
      const anchorCard = commentCardNodeMap.get(state.selectionAnchor);
      if (!anchorCard || anchorCard.closest('[hidden]')) return;
      const cardRect = anchorCard.getBoundingClientRect();
      const barRect = bar.getBoundingClientRect();
      if (barRect.height > 0 && cardRect.bottom > barRect.top - 8) {
        dom.commentsSection.scrollBy({ top: cardRect.bottom - barRect.top + 12, behavior: 'smooth' });
      }
    });
  }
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
function submitCommentStepMove(indices, direction, steps = 1, options = {}) {
  if (!state.noteId || state.pendingMutations.size || state.isCommentsRendering) return false;
  try {
    const plan = KnowledgeBaseCommentMove.planStep(state.comments.length, indices, direction, steps);
    if (!plan.changed) return false;
    return Bridge.moveComments(state.noteId, plan.selected, 0, {
      ...options,
      stepDirection: direction,
      steps,
    });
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
// Short location text for the selection tray and destination sheet.
function describeSelectionScope() {
  const indices = getUniqueSortedIndices(state.selectedIndices);
  if (!indices.length) return '';
  const fields = Array.isArray(state.fields) ? state.fields : [];
  const names = new Set();
  indices.forEach(index => {
    const header = fields.find(f => f.index === index);
    names.add(getFieldDisplayName(header || findFieldContainingPosition(getCommentPositionByIndex(index))));
  });
  if (indices.length === 1) {
    const index = indices[0], header = fields.find(f => f.index === index);
    if (header) return `「${getFieldDisplayName(header)}」字段标题`;
    const field = findFieldContainingPosition(getCommentPositionByIndex(index));
    if (field && field.comments.length) {
      return `「${getFieldDisplayName(field)}」第 ${getCommentPositionByIndex(index) - field.startIndex + 1}/${field.comments.length} 条`;
    }
    return `「${getFieldDisplayName(field)}」`;
  }
  const block = getSelectedContiguousBlock();
  const where = names.size === 1 ? `「${[...names][0]}」` : `跨 ${names.size} 个字段`;
  return `${where} · ${block && block.contiguous ? '连续' : '不连续'}`;
}
function refreshFieldMoveList() {
  const list = document.getElementById('fieldMoveList');
  if (!list) return;
  list.replaceChildren();
  const selected = [...state.selectedIndices];
  const busy = state.pendingMutations.size > 0 || state.isCommentsRendering;
  const summary = document.getElementById('moveDestinationSummary');
  if (summary) summary.textContent = selected.length ? `移动 ${selected.length} 条 · 现在位于${describeSelectionScope()}` : '先在列表中选择要移动的评论';
  const fields = state.fields.some(f => f.index < 0) ? state.fields : [{name:'摘录',index:-1,comments:[],startIndex:0,endIndex:-1}, ...state.fields];
  fields.forEach(field => {
    const name = getFieldDisplayName(field);
    const row = document.createElement('div'); row.className = 'field-move-row';
    const info = document.createElement('div'); info.className = 'field-move-info';
    const label = document.createElement('span'); label.className = 'field-move-name'; label.textContent = name;
    const meta = document.createElement('span'); meta.className = 'field-move-meta';
    const own = field.comments.filter(c => state.selectedIndices.has(c.index)).length;
    meta.textContent = field.comments.length ? `${field.comments.length} 条${own ? ` · 含已选 ${own}` : ''}` : '空字段';
    info.append(label, meta); row.appendChild(info);
    const actions = document.createElement('div'); actions.className = 'field-move-actions';
    ['top', 'bottom'].forEach(boundary => {
      const button = document.createElement('button'); button.className = 'field-move-btn'; button.type = 'button';
      const title = `${name}${boundary === 'top' ? '顶部' : '底部'}`;
      button.title = `移到「${name}」${boundary === 'top' ? '顶部' : '底部'}`; button.setAttribute('aria-label', title);
      const target = getCommentIndexAtPosition(boundary === 'top' ? field.startIndex : Math.max(field.startIndex, field.endIndex + 1), {fallbackToAppend: true});
      let unchanged = false;
      try { unchanged = selected.length > 0 && !KnowledgeBaseCommentMove.plan(state.comments.length, selected, target).changed; } catch (_) {}
      button.innerHTML = uiIcon(boundary, 16);
      const text = document.createElement('span'); text.textContent = unchanged ? '已在此' : (boundary === 'top' ? '顶部' : '底部');
      button.appendChild(text);
      button.classList.toggle('is-here', unchanged);
      button.disabled = !selected.length || busy || unchanged;
      button.addEventListener('click', () => {
        const current = fieldLookupById.get(getFieldUID(field)) || (field.index < 0 ? field : null);
        if (!current) return;
        const next = getCommentIndexAtPosition(boundary === 'top' ? current.startIndex : Math.max(current.startIndex, current.endIndex + 1), {fallbackToAppend: true});
        if (submitCommentMove([...state.selectedIndices], next)) closeCompactToolsPanel({restoreFocus: false});
      }); actions.appendChild(button);
    }); row.appendChild(actions); list.appendChild(row);
  });
}
const ROW_MOVE_ITEMS = [
  ['field-top', 'top', '移到本字段顶部'],
  ['field-bottom', 'bottom', '移到本字段底部'],
  ['destination', 'fieldIn', '移动到其他字段…'],
];
function buildRowMoveSection(card) {
  const index = Number(card.dataset.index);
  const position = getCommentPositionByIndex(index);
  const field = typeof findFieldContainingPosition === 'function' ? findFieldContainingPosition(position) : null;
  const fieldName = field ? getFieldDisplayName(field) : '';
  const section = document.createDocumentFragment();
  const heading = document.createElement('div'); heading.className = 'row-menu-section'; heading.textContent = '位置跳转';
  section.appendChild(heading);
  ROW_MOVE_ITEMS.forEach(([action, icon, text]) => {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'row-move-btn';
    button.dataset.rowMove = action; button.dataset.index = String(index);
    let label = text;
    if (fieldName && (action === 'field-top' || action === 'field-bottom')) label = `移到「${fieldName}」${action === 'field-top' ? '顶部' : '底部'}`;
    button.innerHTML = uiIcon(icon, 16);
    const span = document.createElement('span'); span.textContent = label; button.appendChild(span);
    button.setAttribute('aria-label', label);
    button.disabled = (action === 'field-top' && (!field || position <= field.startIndex))
      || (action === 'field-bottom' && (!field || position >= field.endIndex));
    section.appendChild(button);
  });
  return section;
}
function decorateCommentControls(card) {
  const header = card.querySelector('.comment-header');
  if (!header) return;
  const indexStr = String(card.dataset.index);
  const indexNum = Number(indexStr);
  const position = getCommentPositionByIndex(indexNum);
  const lastPos = state.comments.length - 1;
  const checkbox = card.querySelector('.comment-checkbox');
  if (checkbox) {
    checkbox.setAttribute('aria-label', `选择第 ${indexNum + 1} 条评论`);
    const hit = document.createElement('label'); hit.className = 'comment-select-hit';
    checkbox.replaceWith(hit); hit.appendChild(checkbox);
  }
  // Keep .copy-comment-btn inline on header and keep .link-actions inline inside link rows.
  const pinButton = card.querySelector('.pin-comment-btn');
  const copyButton = card.querySelector('.copy-comment-btn');
  const hasMedia = !!card.querySelector('.thumbnail');

  const orderControls = document.createElement('div');
  orderControls.className = 'comment-order-controls';
  ['up', 'down'].forEach((dir) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quick-move-btn';
    btn.dataset.index = indexStr;
    btn.dataset.direction = dir;
    const isUp = dir === 'up';
    btn.setAttribute('aria-label', isUp ? '上移一位' : '下移一位');
    btn.title = isUp ? '上移一位（长按置顶）' : '下移一位（长按置底）';
    btn.innerHTML = uiIcon(dir, 16);
    btn.disabled = isUp ? position <= 0 : (position < 0 || position >= lastPos);
    orderControls.appendChild(btn);
  });
  header.appendChild(orderControls);

  {
    const menu = document.createElement('details'); menu.className = 'comment-row-menu';
    const trigger = document.createElement('summary'); trigger.className = 'icon-btn'; trigger.innerHTML = uiIcon('more'); trigger.title = '更多评论操作'; trigger.setAttribute('aria-label', '更多评论操作');
    menu.appendChild(trigger);
    const panel = document.createElement('div'); panel.className = 'comment-row-actions';
    panel.appendChild(buildRowMoveSection(card));
    const actionHeading = document.createElement('div'); actionHeading.className = 'row-menu-section'; actionHeading.textContent = '评论操作';
    panel.appendChild(actionHeading);
    if (hasMedia) {
      const previewBtn = document.createElement('button');
      previewBtn.type = 'button';
      previewBtn.className = 'media-open-preview-btn';
      previewBtn.dataset.index = indexStr;
      previewBtn.setAttribute('aria-label', '查看大图');
      previewBtn.innerHTML = uiIcon('zoomIn', 16);
      const span = document.createElement('span'); span.textContent = '查看大图…';
      previewBtn.appendChild(span);
      panel.appendChild(previewBtn);
    }
    if (copyButton) {
      const menuCopyBtn = document.createElement('button');
      menuCopyBtn.type = 'button';
      menuCopyBtn.className = 'row-copy-comment-btn';
      menuCopyBtn.dataset.index = indexStr;
      menuCopyBtn.setAttribute('aria-label', '复制文本');
      menuCopyBtn.innerHTML = uiIcon('copy', 16);
      const span = document.createElement('span'); span.textContent = '复制文本';
      menuCopyBtn.appendChild(span);
      panel.appendChild(menuCopyBtn);
    }
    if (pinButton) {
      const text = document.createElement('span');
      text.textContent = pinButton.getAttribute('aria-label') || pinButton.title || 'Pin 到 MNPinner';
      pinButton.appendChild(text);
      panel.appendChild(pinButton);
    }
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'row-delete-single-btn danger-item';
    removeBtn.dataset.index = indexStr;
    removeBtn.setAttribute('aria-label', '从当前卡片移除');
    removeBtn.innerHTML = uiIcon('trash', 16);
    const removeSpan = document.createElement('span'); removeSpan.textContent = '从当前卡片移除';
    removeBtn.appendChild(removeSpan);
    panel.appendChild(removeBtn);

    menu.appendChild(panel); header.appendChild(menu);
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
// Drag tuning: one slot per step of vertical travel; edge zones scroll continuously.
const COMMENT_DRAG_STEP_FINE = 32;
const COMMENT_DRAG_STEP_COARSE = 40;
const COMMENT_DRAG_EDGE = 44;
const COMMENT_DRAG_CANCEL_MARGIN = 56;
function stopCommentDragEdgeRepeat(session = commentDrag) {
  if (!session) return;
  if (session.edgeTimer) clearTimeout(session.edgeTimer);
  session.edgeTimer = 0;
  session.edgeDir = 0;
  if (session.overlay) session.overlay.dataset.edge = '0';
}
function finishCommentDrag(commit) {
  const session = commentDrag;
  if (!session) return;
  stopCommentDragEdgeRepeat(session);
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
  const coarse = !keyboard && (event.pointerType === 'touch' || event.pointerType === 'pen');
  const y = keyboard ? grip.top + grip.height/2 : event.clientY;
  commentDrag = {trigger, pointerId: event.pointerId, keyboard, coarse, indices, remaining, from, target: from,
    x: keyboard ? grip.left : event.clientX, y, currentX: null, currentY: null,
    anchorY: y, anchorTarget: from, step: coarse ? COMMENT_DRAG_STEP_COARSE : COMMENT_DRAG_STEP_FINE,
    mode: 'step', railZone: null, edgeTimer: 0, edgeDir: 0,
    scrollTop: dom.commentsSection.scrollTop, scrollLeft: dom.commentsSection.scrollLeft,
    noteId: state.noteId, revision: state.revision, rect,
    summaries: new Map(state.comments.map(c => [c.index, {text: commentPlainText(c), image: getCommentMediaSources(c)[0]?.src || ''}])),
    active: false, cancelled: false};
  try { if (!keyboard) dom.commentsSection.setPointerCapture(event.pointerId); } catch (_) {}
  if (keyboard) activateCommentDrag();
}
// Rail entries: every field (including the leading excerpt area) offers its top and bottom slot.
function buildCommentDragRail(slots) {
  const fields = [];
  slots.forEach((slot, position) => {
    const last = fields[fields.length - 1];
    if (!last || last.key !== slot.fieldKey) fields.push({key: slot.fieldKey, name: slot.fieldName, top: position, bottom: position, count: slot.total});
    else last.bottom = position;
  });
  return fields;
}
function createCommentDragOverlay(s) {
  const overlay = document.createElement('section');
  overlay.className = 'comment-drag-overview';
  overlay.setAttribute('aria-label', '评论移动');
  Object.assign(overlay.style, {left: `${s.rect.left}px`, top: `${s.rect.top}px`, width: `${s.rect.width}px`, height: `${s.rect.height}px`});
  const head = document.createElement('header'); head.className = 'drag-head';
  const title = document.createElement('div'); title.className = 'drag-title';
  const count = document.createElement('strong'); count.textContent = `移动 ${s.indices.length} 条`;
  const source = document.createElement('span'); source.className = 'drag-source';
  source.textContent = s.summaries.get(s.indices[0])?.text || '';
  title.append(count, source);
  const position = document.createElement('span'); position.className = 'drag-position'; position.setAttribute('aria-live', 'polite');
  head.append(title, position);
  const body = document.createElement('div'); body.className = 'drag-body';
  const view = document.createElement('div'); view.className = 'drag-window';
  const strip = document.createElement('div'); strip.className = 'drag-strip';
  view.appendChild(strip);
  ['top', 'bottom'].forEach(edge => {
    const zone = document.createElement('div'); zone.className = `drag-edge drag-edge-${edge}`;
    zone.innerHTML = uiIcon(edge === 'top' ? 'up' : 'down', 14);
    view.appendChild(zone);
  });
  const rail = document.createElement('nav'); rail.className = 'drag-rail'; rail.setAttribute('aria-label', '字段快速定位');
  const railTitle = document.createElement('div'); railTitle.className = 'drag-rail-title'; railTitle.textContent = '拖到左侧 · 字段首尾';
  rail.appendChild(railTitle);
  const railList = document.createElement('div'); railList.className = 'drag-rail-list';
  s.railFields.forEach(field => {
    const row = document.createElement('div'); row.className = 'drag-rail-field'; row.dataset.key = field.key;
    const name = document.createElement('span'); name.className = 'drag-rail-name'; name.textContent = field.name;
    const meta = document.createElement('span'); meta.className = 'drag-rail-count'; meta.textContent = field.count ? `${field.count} 条` : '空';
    const label = document.createElement('div'); label.className = 'drag-rail-label'; label.append(name, meta);
    const zones = document.createElement('div'); zones.className = 'drag-rail-zones';
    [['top', '顶部', 'up'], ['bottom', '底部', 'down']].forEach(([edge, text, icon]) => {
      const zone = document.createElement('span'); zone.className = 'drag-rail-zone'; zone.dataset.edge = edge;
      zone.innerHTML = uiIcon(icon, 12); zone.append(text);
      zones.appendChild(zone);
    });
    row.append(label, zones);
    railList.appendChild(row);
  });
  rail.appendChild(railList);
  body.append(rail, view);
  const foot = document.createElement('footer'); foot.className = 'drag-foot';
  overlay.append(head, body, foot);
  return overlay;
}
function measureCommentDragGeometry(s) {
  const view = s.overlay.querySelector('.drag-window').getBoundingClientRect();
  const rail = s.overlay.querySelector('.drag-rail');
  const railRect = rail.getBoundingClientRect();
  const rows = [...rail.querySelectorAll('.drag-rail-field')];
  const compact = rows.length > 0 && railRect.height / rows.length < 52;
  rail.classList.toggle('is-compact', compact);
  s.geometry = {top: s.rect.top, bottom: s.rect.bottom, windowTop: view.top, windowBottom: view.bottom,
    railRight: railRect.width > 0 ? railRect.right : -Infinity};
  s.railZones = [];
  rows.forEach((row, i) => {
    const r = row.getBoundingClientRect(), field = s.railFields[i], mid = r.top + r.height / 2;
    s.railZones.push({field, edge: 'top', slot: field.top, top: r.top, bottom: mid, node: row.querySelector('[data-edge="top"]'), row});
    s.railZones.push({field, edge: 'bottom', slot: field.bottom, top: mid, bottom: r.bottom, node: row.querySelector('[data-edge="bottom"]'), row});
  });
}
function activateCommentDrag() {
  const s = commentDrag; if (!s || s.active) return;
  s.active = true;
  state.selectionMode = 'manual'; state.rangeSelectStart = null; dom.rangeSelectHint.classList.remove('show');
  clearRangeSelectionStyles(); setSelectionModeButtonActive('manual');
  dom.commentsList.querySelectorAll('details[open]').forEach(menu => { menu.open = false; });
  dom.commentsSection.classList.add('comment-drag-active'); dom.commentsList.inert = true;
  s.headerNames = getFieldHeaderNameMap();
  s.slots = buildSlotDescriptors(s.remaining, s.headerNames);
  s.railFields = buildCommentDragRail(s.slots);
  s.overlay = createCommentDragOverlay(s);
  s.overlay.classList.toggle('is-keyboard', s.keyboard);
  document.body.appendChild(s.overlay);
  measureCommentDragGeometry(s);
  renderCommentDrag();
}
function symmetricSlotRound(value) {
  return value >= 0 ? Math.floor(value + 0.5) : -Math.floor(-value + 0.5);
}
// Relative stepping; clamping re-anchors so reversing direction responds immediately.
function stepCommentDragTarget(s) {
  const last = s.remaining.length;
  const raw = s.anchorTarget + symmetricSlotRound((s.currentY - s.anchorY) / s.step);
  if (raw < 0 || raw > last) {
    s.anchorTarget = raw < 0 ? 0 : last;
    s.anchorY = s.currentY;
  }
  s.target = KnowledgeBaseCommentMove.stepTarget(s.anchorTarget, last + 1, s.currentY - s.anchorY, s.step);
}
function scheduleCommentDragEdgeRepeat(s, delay) {
  s.edgeTimer = setTimeout(() => {
    if (commentDrag !== s || !s.edgeDir) return;
    const last = s.remaining.length;
    if ((s.edgeDir < 0 && s.target <= 0) || (s.edgeDir > 0 && s.target >= last)) { s.edgeTimer = 0; return; }
    s.anchorTarget = Math.max(0, Math.min(last, s.anchorTarget + s.edgeDir));
    stepCommentDragTarget(s);
    renderCommentDrag();
    scheduleCommentDragEdgeRepeat(s, Math.max(48, Math.round(delay * 0.8)));
  }, delay);
}
function setCommentDragEdgeRepeat(s, dir) {
  if (s.edgeDir === dir) return;
  stopCommentDragEdgeRepeat(s);
  s.edgeDir = dir;
  if (s.overlay) s.overlay.dataset.edge = String(dir);
  if (dir) scheduleCommentDragEdgeRepeat(s, 300);
}
function updateCommentDragFromPointer() {
  const s = commentDrag; if (!s || !s.overlay || s.currentY == null) return;
  const g = s.geometry, x = s.currentX, y = s.currentY;
  s.cancelled = y < g.top - COMMENT_DRAG_CANCEL_MARGIN || y > g.bottom + COMMENT_DRAG_CANCEL_MARGIN;
  if (s.cancelled) { stopCommentDragEdgeRepeat(s); renderCommentDrag(); return; }
  if (x <= g.railRight && s.railZones.length) {
    stopCommentDragEdgeRepeat(s);
    let zone = s.railZones.find(z => y >= z.top && y < z.bottom);
    if (!zone) zone = y < s.railZones[0].top ? s.railZones[0] : s.railZones[s.railZones.length - 1];
    s.mode = 'rail'; s.railZone = zone; s.target = zone.slot;
  } else {
    if (s.mode === 'rail') { s.mode = 'step'; s.railZone = null; s.anchorY = y; s.anchorTarget = s.target; }
    const fullSweep = Math.abs(y - s.y) > (g.bottom - g.top) * 0.5;
    if (fullSweep && (y <= g.top + 32 || y >= g.bottom - 32)) {
      s.target = y <= g.top + 32 ? 0 : s.remaining.length;
      s.anchorTarget = s.target;
      s.anchorY = y;
    } else {
      stepCommentDragTarget(s);
    }
    setCommentDragEdgeRepeat(s, y < g.windowTop + COMMENT_DRAG_EDGE ? -1 : (y > g.windowBottom - COMMENT_DRAG_EDGE ? 1 : 0));
  }
  renderCommentDrag();
}
function renderCommentDragStrip(s) {
  const target = s.target, last = s.remaining.length;
  const viewport = s.overlay.querySelector('.drag-window');
  const radius = Math.max(4, Math.min(16, Math.ceil(viewport.clientHeight / 40) + 1));
  const start = Math.max(0, target - radius), end = Math.min(last, target + radius);
  const strip = s.overlay.querySelector('.drag-strip'); strip.replaceChildren();
  const slot = s.slots[target];
  const appendFieldRow = (name, isStart) => {
    const row = document.createElement('div'); row.className = 'drag-field-row';
    if (isStart) row.classList.add('is-card-start');
    const label = document.createElement('span'); label.textContent = name;
    row.appendChild(label); strip.appendChild(row);
  };
  if (start === 0 && !(s.remaining[0] && s.headerNames.has(s.remaining[0].index))) appendFieldRow('摘录', true);
  for (let i = start; i <= end; i++) {
    if (i === target) {
      const landing = document.createElement('div'); landing.className = 'drag-landing';
      const where = document.createElement('div'); where.className = 'drag-landing-label';
      where.textContent = target === s.from ? `原位 · ${slot.label}` : `放到 ${slot.label}`;
      const what = document.createElement('div'); what.className = 'drag-landing-text';
      what.textContent = s.indices.length > 1 ? `${s.indices.length} 条评论（保持原有顺序）` : (s.summaries.get(s.indices[0])?.text || '评论');
      landing.append(where, what);
      strip.appendChild(landing);
    }
    if (i === end) break;
    const comment = s.remaining[i];
    if (s.headerNames.has(comment.index)) { appendFieldRow(s.headerNames.get(comment.index), false); continue; }
    const info = s.summaries.get(comment.index) || {text: ''};
    const distance = i < target ? target - 1 - i : i - target;
    const row = document.createElement('div');
    row.className = `drag-summary${distance === 0 ? ' neighbor' : ''}${distance > 3 ? ' far' : ''}`;
    const ordinal = document.createElement('small'); ordinal.textContent = String(comment.index + 1); row.appendChild(ordinal);
    if (info.image) { const img = document.createElement('img'); img.src = info.image; img.alt = '评论缩略图'; row.appendChild(img); }
    const text = document.createElement('span'); text.textContent = info.text || comment.type; row.appendChild(text);
    strip.appendChild(row);
  }
  if (end === last) {
    const tail = document.createElement('div'); tail.className = 'drag-card-end'; tail.textContent = '卡片末尾';
    strip.appendChild(tail);
  }
}
function renderCommentDrag() {
  const s = commentDrag; if (!s || !s.overlay) return;
  const target = s.target, slot = s.slots[target];
  s.overlay.classList.toggle('cancelled', s.cancelled);
  s.overlay.classList.toggle('is-noop', !s.cancelled && target === s.from);
  s.overlay.classList.toggle('is-rail', s.mode === 'rail');
  s.overlay.querySelector('.drag-position').textContent = `第 ${target + 1} / ${s.remaining.length + 1} 位`;
  s.overlay.querySelector('.drag-foot').textContent = s.cancelled ? '松手取消移动'
    : target === s.from ? (s.keyboard ? '原位 · ↑↓ 逐条 · PageUp/PageDown 跳到字段首尾 · Esc 取消' : '原位 · 松手不移动 · 上下拖动逐条，拖到左侧选字段')
    : s.keyboard ? `回车放到${slot.label} · Esc 取消`
    : s.mode === 'rail' ? `松手放到${slot.label}` : `松手放到${slot.label} · 拖到左侧可直达字段首尾`;
  if (s.renderedTarget !== target) { s.renderedTarget = target; renderCommentDragStrip(s); }
  s.railZones.forEach(zone => {
    zone.node.classList.toggle('is-active', s.mode === 'rail' && zone === s.railZone);
    zone.node.classList.toggle('is-target', zone.slot === target);
  });
  s.railFields.forEach((field, i) => {
    const row = s.railZones[i * 2] && s.railZones[i * 2].row;
    if (row) row.classList.toggle('is-current', slot.fieldKey === field.key);
  });
  const viewport = s.overlay.querySelector('.drag-window'), landing = s.overlay.querySelector('.drag-landing');
  const strip = s.overlay.querySelector('.drag-strip');
  const viewRect = viewport.getBoundingClientRect();
  const half = landing.offsetHeight / 2 + 6;
  const anchor = s.keyboard || s.mode === 'rail' || s.currentY == null
    ? viewport.clientHeight / 2
    : s.currentY - viewRect.top;
  const center = Math.max(half, Math.min(viewport.clientHeight - half, anchor));
  strip.style.transform = `translateY(${center - landing.offsetTop - landing.offsetHeight / 2}px)`;
}
function moveCommentDrag(event) {
  const s = commentDrag; if (!s || s.keyboard || event.pointerId !== s.pointerId) return;
  if (s.noteId !== state.noteId || s.revision !== state.revision || state.pendingMutations.size) return cancelCommentDrag();
  if (!s.active && Math.hypot(event.clientX-s.x,event.clientY-s.y) <= (s.coarse ? 8 : 6)) return;
  event.preventDefault();
  if (!s.active) activateCommentDrag();
  s.currentX = event.clientX; s.currentY = event.clientY;
  updateCommentDragFromPointer();
}
function stepCommentDragByKeyboard(key) {
  const s = commentDrag; if (!s) return;
  const last = s.remaining.length;
  if (key === 'Home') s.target = 0;
  else if (key === 'End') s.target = last;
  else if (key === 'PageUp' || key === 'PageDown') {
    const edges = [...new Set(s.railFields.flatMap(f => [f.top, f.bottom]))].sort((a, b) => a - b);
    s.target = key === 'PageUp'
      ? ([...edges].reverse().find(p => p < s.target) ?? 0)
      : (edges.find(p => p > s.target) ?? last);
  } else s.target = Math.max(0, Math.min(last, s.target + (key === 'ArrowUp' ? -1 : 1)));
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
  if (dom.typeFilterPills) {
    dom.typeFilterPills.addEventListener('click', (event) => {
      const pill = event.target && event.target.closest ? event.target.closest('[data-type-filter]') : null;
      if (!pill) return;
      const nextFilter = pill.dataset.typeFilter || 'all';
      filter.value = nextFilter;
      cancelCommentDrag();
      if (state.moveMode) exitMoveMode();
      state.typeFilter = nextFilter;
      applyCommentFilters();
    });
  }
  if (dom.workbenchStrip) {
    dom.workbenchStrip.addEventListener('click', (event) => {
      const quickBtn = event.target && event.target.closest ? event.target.closest('[data-quick-select]') : null;
      if (!quickBtn) return;
      const action = quickBtn.dataset.quickSelect;
      if (action === 'all') selectAll();
      else if (action === 'range') setSelectionMode(state.selectionMode === 'range' ? 'manual' : 'range');
      else if (action === 'autoNew') selectAutoNewContent();
      else if (action === 'last1') selectLastN(1);
      else if (action === 'last2') selectLastN(2);
      else if (action === 'invert') invertSelection();
    });
  }
  const workspaceRoot = document.querySelector('.comment-workspace');
  if (dom.outlineCollapseBtn && workspaceRoot) {
    dom.outlineCollapseBtn.addEventListener('click', () => {
      workspaceRoot.classList.add('is-outline-collapsed');
      if (dom.outlineExpandBtn) dom.outlineExpandBtn.hidden = false;
      scheduleFieldHeaderPositionRefresh();
    });
  }
  if (dom.outlineExpandBtn && workspaceRoot) {
    dom.outlineExpandBtn.addEventListener('click', () => {
      workspaceRoot.classList.remove('is-outline-collapsed');
      dom.outlineExpandBtn.hidden = true;
      scheduleFieldHeaderPositionRefresh();
    });
  }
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
  (dom.commentsList.parentElement || dom.commentsSection).appendChild(empty);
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
  // 「移动到」按钮自身带 data-compact-panel="organize"，由面板切换逻辑统一打开。
  document.getElementById('trayClearBtn')?.addEventListener('click', () => { if (!state.moveMode) clearSelection(); });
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
    if (dom.deleteConfirmPopover && !dom.deleteConfirmPopover.hidden && !event.target.closest('.delete-action-wrap')) {
      if (typeof closeDeleteConfirmPopover === 'function') closeDeleteConfirmPopover({ restoreFocus: false });
      else dom.deleteConfirmPopover.hidden = true;
    }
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
    if(!s.keyboard||!['ArrowUp','ArrowDown','Home','End','PageUp','PageDown','Enter',' '].includes(event.key))return;
    event.preventDefault();event.stopImmediatePropagation();
    if(['Enter',' '].includes(event.key))return finishCommentDrag(true);
    stepCommentDragByKeyboard(event.key);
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
