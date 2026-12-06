'use strict';

const iconClickStates = new WeakMap();
const CARD_ACTION_CONFIRM_WINDOW_MS = 2200;
let pendingCardActionIcon = null;

function clearCardActionLongPressState(target) {
  if (!target) return;
  target.classList.remove('long-press-pending');
  target.removeAttribute('data-long-press-pending');
}

function armCardActionLongPressState(target) {
  if (!target) return;
  clearCardActionLongPressState(target);
  target.classList.add('long-press-pending');
  target.setAttribute('data-long-press-pending', 'true');
}

function clearPendingCardActionIcon(target = pendingCardActionIcon) {
  if (!target) return;
  const clickState = iconClickStates.get(target);
  if (clickState && clickState.timer) {
    clearTimeout(clickState.timer);
    clickState.timer = null;
    clickState.armed = false;
  }
  target.classList.remove('confirm-pending');
  target.removeAttribute('data-confirm-pending');
  if (clickState && clickState.originalTitle) {
    target.setAttribute('title', clickState.originalTitle);
    target.setAttribute('aria-label', clickState.originalTitle);
  }
  if (pendingCardActionIcon === target) {
    pendingCardActionIcon = null;
  }
}

function armCardActionIcon(target) {
  clearPendingCardActionIcon();
  const originalTitle = (target.getAttribute && (target.getAttribute('title') || target.getAttribute('aria-label'))) || '';
  const clickState = iconClickStates.get(target) || { timer: null, armed: false, originalTitle };
  if (originalTitle && !clickState.originalTitle) {
    clickState.originalTitle = originalTitle;
  }
  clickState.armed = true;
  clickState.timer = setTimeout(() => {
    clearPendingCardActionIcon(target);
  }, CARD_ACTION_CONFIRM_WINDOW_MS);
  iconClickStates.set(target, clickState);
  pendingCardActionIcon = target;
  target.classList.add('confirm-pending');
  target.setAttribute('data-confirm-pending', 'true');
  target.setAttribute('title', '再点一次确认建立双向链接（Esc 取消）');
  target.setAttribute('aria-label', '再点一次确认建立双向链接');
}

// ==================== 📍 长按浮窗定位 ====================
const LOCATE_LONG_PRESS_MS = 520;

// Apple Pencil contact is reported as pointerType=pen or Touch.touchType=stylus.
// Keep finger/mouse timing unchanged, while giving Pencil a larger hold window
// so a slightly slow tap does not become a long press.
function getLongPressDelay(event, baseMs) {
  const pointerType = String(event?.pointerType || '').toLowerCase();
  const touch = (event?.touches && event.touches[0]) || (event?.changedTouches && event.changedTouches[0]);
  const touchType = String(touch?.touchType || '').toLowerCase();
  const isPencil = pointerType === 'pen' || pointerType === 'stylus' || touchType === 'stylus';
  return isPencil ? Math.min(Number(baseMs) + 220, 760) : Number(baseMs);
}
const LOCATE_LONG_PRESS_MOVE_TOLERANCE_PX = 12;
let _locateLongPressTimer = null;
let _locateLongPressIcon = null;
let _locateLongPressStartPoint = null;

function clearLocateLongPress() {
  if (_locateLongPressTimer) {
    clearTimeout(_locateLongPressTimer);
    _locateLongPressTimer = null;
  }
  clearCardActionLongPressState(_locateLongPressIcon);
  _locateLongPressIcon = null;
  _locateLongPressStartPoint = null;
}

function getTouchPoint(e) {
  const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]);
  if (!t) return null;
  return { x: t.clientX, y: t.clientY };
}

function getLongPressPoint(event) {
  return getTouchPoint(event) || (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
    ? { x: event.clientX, y: event.clientY } : null);
}

function handleLocateLongPressStart(e) {
  if (e.touches && e.touches.length !== 1) { clearLocateLongPress(); return; }
  const icon = e.target.closest('.card-action-icon[data-action="focus-mindmap"]');
  if (!icon || icon.disabled) return;

  const card = icon.closest('.card');
  const id = card?.dataset?.id;
  if (!id) return;

  clearPendingCardActionIcon();
  clearLocateLongPress();
  _locateLongPressIcon = icon;
  armCardActionLongPressState(icon);
  _locateLongPressStartPoint = getTouchPoint(e) || { x: e.clientX, y: e.clientY };

  _locateLongPressTimer = setTimeout(() => {
    _locateLongPressTimer = null;
    if (!icon.isConnected || icon.disabled) {
      clearLocateLongPress();
      return;
    }
    if (_locateLongPressIcon) {
      _locateLongPressIcon.dataset.longPressFired = '1';
      clearCardActionLongPressState(_locateLongPressIcon);
    }

    if (!postBridge('focusCardInFloatMindMap', withSearchUsageParams(
      { id },
      id,
      SEARCH_USAGE_TIER_POINTS.locate,
    ))) {
      showToast('操作未完成：在浮窗中定位');
    }
  }, getLongPressDelay(e, LOCATE_LONG_PRESS_MS));
}

function handleLocateLongPressMove(e) {
  if (e.touches && e.touches.length !== 1) { clearLocateLongPress(); return; }
  if (!_locateLongPressTimer || !_locateLongPressStartPoint) return;
  const point = getLongPressPoint(e);
  if (!point) return;

  const dx = point.x - _locateLongPressStartPoint.x;
  const dy = point.y - _locateLongPressStartPoint.y;
  if (Math.hypot(dx, dy) > LOCATE_LONG_PRESS_MOVE_TOLERANCE_PX) {
    clearLocateLongPress();
  }
}

        function handleLocateLongPressEnd() {
          clearLocateLongPress();
        }
  
        // ==================== 📌 长按 Pin 到 Focus ====================
        const PIN_LONG_PRESS_MS = 520;
        const PIN_LONG_PRESS_MOVE_TOLERANCE_PX = 12;
        let _pinLongPressTimer = null;
        let _pinLongPressIcon = null;
        let _pinLongPressStartPoint = null;
  
        function clearPinLongPress() {
          if (_pinLongPressTimer) {
            clearTimeout(_pinLongPressTimer);
            _pinLongPressTimer = null;
          }
          clearCardActionLongPressState(_pinLongPressIcon);
          _pinLongPressIcon = null;
          _pinLongPressStartPoint = null;
        }
  
        function handlePinLongPressStart(e) {
          if (e.touches && e.touches.length !== 1) { clearPinLongPress(); return; }
          const icon = e.target.closest('.card-action-icon[data-action="pin-card"]');
          if (!icon || icon.disabled) return;
  
          const card = icon.closest('.card');
          const id = card?.dataset?.id;
          if (!id) return;
  
          clearPendingCardActionIcon();
          clearPinLongPress();
          _pinLongPressIcon = icon;
          armCardActionLongPressState(icon);
          _pinLongPressStartPoint = getTouchPoint(e) || { x: e.clientX, y: e.clientY };
  
          _pinLongPressTimer = setTimeout(() => {
            _pinLongPressTimer = null;
            if (!icon.isConnected || icon.disabled) {
              clearPinLongPress();
              return;
            }
            if (_pinLongPressIcon) {
              _pinLongPressIcon.dataset.longPressFired = '1';
              clearCardActionLongPressState(_pinLongPressIcon);
            }
  
            if (!postBridge('pinCard', withSearchUsageParams(
              { id },
              id,
              SEARCH_USAGE_TIER_POINTS.auxiliary,
            ))) {
              showToast('操作失败');
            }
          }, PIN_LONG_PRESS_MS);
        }
  
        function handlePinLongPressMove(e) {
          if (e.touches && e.touches.length !== 1) { clearPinLongPress(); return; }
          if (!_pinLongPressTimer || !_pinLongPressStartPoint) return;
          const point = getLongPressPoint(e);
          if (!point) return;
  
          const dx = point.x - _pinLongPressStartPoint.x;
          const dy = point.y - _pinLongPressStartPoint.y;
          if (Math.hypot(dx, dy) > PIN_LONG_PRESS_MOVE_TOLERANCE_PX) {
            clearPinLongPress();
          }
        }
  
        function handlePinLongPressEnd() {
          clearPinLongPress();
        }

// 🔗 长按：HTML 卡片 → 脑图当前选中卡片，方向与 Pin 一致。
let linkLongPressTimer = null;
let linkLongPressIcon = null;
let linkLongPressStartPoint = null;

function clearLinkLongPress() {
  if (linkLongPressTimer) clearTimeout(linkLongPressTimer);
  clearCardActionLongPressState(linkLongPressIcon);
  linkLongPressTimer = null;
  linkLongPressIcon = null;
  linkLongPressStartPoint = null;
}

function handleLinkLongPressStart(event) {
  const icon = event.target.closest('.card-action-icon[data-action="bi-link"]');
  const id = icon?.closest('.card')?.dataset?.id;
  clearLinkLongPress();
  if (!id || icon.disabled || (event.touches && event.touches.length !== 1)) return;
  if (isSearchMutationPending()) return;
  linkLongPressIcon = icon;
  linkLongPressStartPoint = getLongPressPoint(event);
  armCardActionLongPressState(icon);
  linkLongPressTimer = setTimeout(() => {
    if (!icon.isConnected || icon.disabled) {
      clearLinkLongPress();
      return;
    }
    icon.dataset.longPressFired = '1';
    clearPendingCardActionIcon();
    clearLinkLongPress();
    if (!postTrackedSidebarAction('merge', 'linkSearchCardToCurrentMNSelection', withSearchUsageParams(
      { id }, id, SEARCH_USAGE_TIER_POINTS.link,
    ), '单向链接：HTML 卡片 → 脑图选中卡片')) {
      showToast('操作失败');
    }
  }, getLongPressDelay(event, LOCATE_LONG_PRESS_MS));
}

function handleLinkLongPressMove(event) {
  if (!linkLongPressTimer || !linkLongPressStartPoint) return;
  const point = getLongPressPoint(event);
  if ((event.touches && event.touches.length !== 1) || (point && Math.hypot(
    point.x - linkLongPressStartPoint.x, point.y - linkLongPressStartPoint.y,
  ) > LOCATE_LONG_PRESS_MOVE_TOLERANCE_PX)) clearLinkLongPress();
}

function shouldSuppressLongPressClick(actionIcon) {
  if (!actionIcon) return false;
  if (actionIcon.dataset.longPressFired !== '1') return false;
  delete actionIcon.dataset.longPressFired;
  return true;
}

function handleResultActionIconInteraction(event) {
  const actionIcon = event.target.closest('.card-action-icon');
  if (!actionIcon) return false;

  event.stopPropagation();
  // dblclick follows two click events; it must not dispatch a third action.
  if (event.type !== 'click' || actionIcon.disabled) return true;

  if (shouldSuppressLongPressClick(actionIcon)) {
    return true;
  }

  const action = actionIcon.dataset.action;
  const cardEl = actionIcon.closest('.card');
  if (pendingCardActionIcon && pendingCardActionIcon !== actionIcon) {
    clearPendingCardActionIcon();
  }
  if (action && cardEl) {
    handleCardAction(action, cardEl.dataset.id, actionIcon);
  }
  return true;
}

function hasActiveTextSelection() {
  return !!window.getSelection().toString();
}

function handleResultCardInteraction(event) {
  const workbenchTrigger = event.target.closest('.card-workbench-trigger');
  if (workbenchTrigger) {
    event.stopPropagation();
    if (event.type !== 'click' || workbenchTrigger.disabled) return;
    const cardEl = workbenchTrigger.closest('.card');
    const cardId = cardEl?.dataset?.id;
    if (cardId && state.selectedCardId !== cardId) {
      toggleSelection(cardId, cardEl);
    }
    openSidebar();
    return;
  }

  const cardEl = event.target.closest('.card');
  if (!cardEl) return;

  clearPendingCardActionIcon();
  const cardId = cardEl.dataset.id;

  if (event.type === 'dblclick') {
    if (state.selectedCardId !== cardId) {
      toggleSelection(cardId, cardEl);
    }
    openSidebar();
    return;
  }

  if (event.type === 'click') {
    if (event.detail !== 0 && hasActiveTextSelection()) return;
    toggleSelection(cardId, cardEl, { pointerClick: event.detail > 0 });
  }
}

// ==================== 悬浮窗内切换目标卡片 ====================
// 钻取（上级 / 子卡）记入返回栈；结果间上一张 / 下一张与外部重新选卡会清空返回栈。
const WORKBENCH_HISTORY_LIMIT = 20;
const workbenchHistory = [];

function getDocElementById(id) {
  return typeof document !== 'undefined' && typeof document.getElementById === 'function'
    ? document.getElementById(id)
    : null;
}

function resetWorkbenchHistory() {
  workbenchHistory.length = 0;
  syncWorkbenchBackButton();
}

function syncWorkbenchBackButton() {
  const button = getDocElementById('workbenchBackBtn');
  if (!button) return;
  const previousId = workbenchHistory[workbenchHistory.length - 1];
  const previous = previousId ? getCardById(previousId) : null;
  button.hidden = !previousId;
  if (!previousId) return;
  const parsedPrevious = previous && typeof parseCardDisplay === 'function' ? parseCardDisplay(previous) : null;
  const previousShortTitle = previous
    ? (parsedPrevious?.primaryTitle || previous.title || normalizeUntitledCardPreviewText(previous) || '(无标题)')
    : '上一张卡片';
  const previousFullTitle = previous
    ? (previous.title || normalizeUntitledCardPreviewText(previous) || '(无标题)')
    : '上一张卡片';
  const label = button.querySelector('.workbench-back-btn__label');
  if (label) label.textContent = `返回：${previousShortTitle}`;
  button.title = `返回上一张查看的卡片：${previousFullTitle}`;
  button.setAttribute('aria-label', `返回上一张查看的卡片：${previousFullTitle}`);
}

function resetWorkbenchScroll() {
  dom.sidebar?.querySelectorAll?.('.sidebar-inspector-col').forEach((column) => {
    if (column.scrollTop) column.scrollTop = 0;
  });
  if (state.workbenchTab === 'inspect' && dom.sidebar?.scrollTop) {
    dom.sidebar.scrollTop = 0;
  }
}

function selectWorkbenchCard(nextId, { pushHistory = false } = {}) {
  const id = normalizeCardId(nextId);
  if (!id || id === state.selectedCardId) return false;
  if (pushHistory && state.selectedCardId) {
    workbenchHistory.push(state.selectedCardId);
    if (workbenchHistory.length > WORKBENCH_HISTORY_LIMIT) workbenchHistory.shift();
  }
  state.selectedCardId = id;
  const element = getRenderedCardElementById(id);
  setSelectedCardElement(element);
  if (typeof sidebarReturnFocusTarget !== 'undefined' && sidebarReturnFocusTarget
    && (!sidebarReturnFocusTarget.isConnected || dom.results?.contains(sidebarReturnFocusTarget))) {
    sidebarReturnFocusTarget = element?.querySelector('.card-select-btn') || dom.sidebarPanelBtn;
  }
  // 结果区在玻璃遮罩下同步滚动，关闭悬浮窗时目标卡片已在可见位置。
  element?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  updateSelectionInfo();
  updateActionButtonsState();
  syncWorkbenchBackButton();
  resetWorkbenchScroll();
  return true;
}

function focusWorkbenchFallback(preferred) {
  const active = document.activeElement;
  if (active && active !== document.body && active.isConnected && dom.sidebar?.contains(active)) return;
  const candidates = [preferred, getDocElementById('workbenchBackBtn'), getDocElementById('sidebarCloseBtn')];
  const target = candidates.find((item) => item && !item.hidden && !item.disabled);
  target?.focus({ preventScroll: true });
}

function stepWorkbenchSelection(delta) {
  const nextId = getWorkbenchStepTarget(delta);
  if (!nextId) return false;
  workbenchHistory.length = 0;
  selectWorkbenchCard(nextId);
  focusWorkbenchFallback(getDocElementById(delta > 0 ? 'workbenchNextBtn' : 'workbenchPrevBtn'));
  return true;
}

function goBackInWorkbench() {
  const previousId = workbenchHistory.pop();
  if (!previousId) {
    syncWorkbenchBackButton();
    return false;
  }
  selectWorkbenchCard(previousId);
  focusWorkbenchFallback(getDocElementById('workbenchBackBtn'));
  return true;
}

function searchWorkbenchTerm(word) {
  const query = formatSearchTermQuery(word);
  if (!query || !dom.searchInput) return;
  if (state.aiCardSearch?.active && typeof deactivateAICardSearch === 'function') deactivateAICardSearch();
  closeSidebar({ restoreFocus: false });
  dom.searchInput.value = query;
  dom.searchInput.dispatchEvent(new Event('input', { bubbles: true }));
  dom.searchInput.focus({ preventScroll: true });
}

function isWorkbenchArrowTarget(target) {
  if (!target || target === document.body) return true;
  if (!dom.sidebar?.contains(target)) return false;
  return !target.closest('input, textarea, select, [contenteditable="true"], [role="slider"], [role="tablist"], .dataset-toggle');
}

function handleWorkbenchKeydown(event) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229
    || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  if (!dom.sidebar?.classList.contains('show')) return;
  if (getDocElementById('organizationDialog')?.open) return;
  if (!isWorkbenchArrowTarget(event.target)) return;
  event.preventDefault();
  stepWorkbenchSelection(event.key === 'ArrowRight' ? 1 : -1);
}

function setupWorkbenchNavigation() {
  getDocElementById('workbenchPrevBtn')?.addEventListener('click', () => stepWorkbenchSelection(-1));
  getDocElementById('workbenchNextBtn')?.addEventListener('click', () => stepWorkbenchSelection(1));
  getDocElementById('workbenchBackBtn')?.addEventListener('click', goBackInWorkbench);
  document.addEventListener?.('keydown', handleWorkbenchKeydown);
}

function handleSelectedCardInspectorClick(event) {
  const selectChip = event.target.closest('[data-inspector-select-id]');
  if (selectChip) {
    const nextId = normalizeCardId(selectChip.dataset.inspectorSelectId);
    if (!nextId) return;
    selectWorkbenchCard(nextId, { pushHistory: true });
    focusWorkbenchFallback(getDocElementById('workbenchBackBtn'));
    return;
  }

  const termPill = event.target.closest('[data-inspector-search-term]');
  if (termPill) {
    searchWorkbenchTerm(termPill.dataset.inspectorSearchTerm);
    return;
  }

  const openDocBtn = event.target.closest('[data-inspector-open-doc-md5]');
  if (openDocBtn && !openDocBtn.disabled) {
    const docMd5 = String(openDocBtn.dataset.inspectorOpenDocMd5 || '').trim();
    const pdfPage = Number(openDocBtn.dataset.inspectorOpenPdfPage);
    const rawFraction = openDocBtn.dataset.inspectorPageFraction;
    const cardId = normalizeCardId(state.selectedCardId);
    if (!postBridge('openBookSourcePage', { id: cardId || '', docMd5, pdfPage, ...(rawFraction !== undefined ? { pageFraction: Number(rawFraction) } : {}) })) {
      showToast('操作未完成：打开专著页面');
    }
    return;
  }

  const actionBtn = event.target.closest('[data-inspector-action]');
  if (!actionBtn || actionBtn.disabled) return;
  const action = actionBtn.dataset.inspectorAction;
  if (action === 'more-children') {
    const previousCount = inspectorChildrenVisibleCount;
    inspectorChildrenVisibleCount += 8;
    updateSelectionInfo();
    dom.selectedCardInfo.querySelectorAll('.inspector-child-chip[data-inspector-select-id]')[previousCount]?.focus({ preventScroll: true });
    return;
  }
  if (action === 'clear-selection') {
    resetWorkbenchHistory();
    clearSelection();
    focusWorkbenchFallback(null);
    return;
  }
  const cardId = normalizeCardId(state.selectedCardId);
  if (!cardId) return;
  if (action === 'focus-float-mindmap') {
    if (!postBridge('focusCardInFloatMindMap', withSearchUsageParams(
      { id: cardId },
      cardId,
      SEARCH_USAGE_TIER_POINTS.locate,
    ))) {
      showToast('操作未完成：在浮窗中定位');
    }
    return;
  }
  if (action === 'local-search') {
    // 局部搜索会替换结果列表，关闭悬浮窗让用户直接看到新的范围。
    closeSidebar({ restoreFocus: false });
    handleCardAction(action, cardId, actionBtn);
    return;
  }
  handleCardAction(action, cardId, actionBtn);
}

function handleResultsInteraction(event) {
  if (handleResultActionIconInteraction(event)) {
    return;
  }
  handleResultCardInteraction(event);
}

function handleResultsKeydown(event) {
  const button = event.target.closest('.card-select-btn, .card-action-icon');
  if (!button || button.disabled) return;
  if (event.isComposing || event.keyCode === 229 || event.repeat) {
    // Native buttons synthesize clicks on Enter; held keys must never confirm an action.
    if (event.key === 'Enter' || event.key === ' ') event.preventDefault();
    return;
  }
  if (event.key === 'Escape' && pendingCardActionIcon) {
    event.preventDefault();
    event.stopPropagation();
    clearPendingCardActionIcon();
    return;
  }
  if (!button.classList.contains('card-select-btn') || event.altKey || event.ctrlKey || event.metaKey) return;
  const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  const cards = getRenderedResultCardNodes();
  const index = cards.indexOf(button.closest('.card'));
  if (index < 0) return;
  const columns = getRenderedResultColumnCount(cards);
  const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
  const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? cards.length - 1
    : Math.max(0, Math.min(cards.length - 1, index + offsets[event.key]));
  const nextButton = cards[nextIndex]?.querySelector('.card-select-btn');
  if (!nextButton || nextButton.disabled) return;
  event.preventDefault();
  nextButton.focus({ preventScroll: true });
  nextButton.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function handleResultsFocusOut(event) {
  if (event.target === pendingCardActionIcon) clearPendingCardActionIcon();
}

function bindResultsTouchLongPress(startHandler, moveHandler, endHandler) {
  dom.results.addEventListener('touchstart', startHandler, { passive: true });
  dom.results.addEventListener('touchend', endHandler, { passive: true });
  dom.results.addEventListener('touchcancel', endHandler, { passive: true });
  dom.results.addEventListener('touchmove', moveHandler, { passive: true });
}

function bindResultsMouseLongPress(startHandler, moveHandler, endHandler) {
  dom.results.addEventListener('mousedown', (event) => {
    if (event.button !== 0) return;
    startHandler(event);
  });
  dom.results.addEventListener('mousemove', moveHandler);
  dom.results.addEventListener('mouseup', endHandler);
  dom.results.addEventListener('mouseleave', endHandler);
}

function cancelPendingResultGestures() {
  clearLocateLongPress();
  clearPinLongPress();
  clearLinkLongPress();
  clearPendingCardActionIcon();
}

function setupDelegation() {
  dom.results.addEventListener('click', handleResultsInteraction);
  dom.results.addEventListener('dblclick', handleResultsInteraction);
  dom.results.addEventListener('keydown', handleResultsKeydown);
  dom.results.addEventListener('focusout', handleResultsFocusOut);
  dom.selectedCardInfo?.addEventListener('click', handleSelectedCardInspectorClick);
  setupWorkbenchNavigation();

  bindResultsTouchLongPress(handleLocateLongPressStart, handleLocateLongPressMove, handleLocateLongPressEnd);
  bindResultsTouchLongPress(handlePinLongPressStart, handlePinLongPressMove, handlePinLongPressEnd);
  bindResultsMouseLongPress(handleLocateLongPressStart, handleLocateLongPressMove, handleLocateLongPressEnd);
  bindResultsMouseLongPress(handlePinLongPressStart, handlePinLongPressMove, handlePinLongPressEnd);
  bindResultsTouchLongPress(handleLinkLongPressStart, handleLinkLongPressMove, clearLinkLongPress);
  bindResultsMouseLongPress(handleLinkLongPressStart, handleLinkLongPressMove, clearLinkLongPress);
  window.addEventListener('blur', cancelPendingResultGestures);
  window.addEventListener('pagehide', cancelPendingResultGestures);
  document.addEventListener('scroll', cancelPendingResultGestures, true);
  document.addEventListener('touchstart', event => {
    if (event.touches && event.touches.length !== 1) cancelPendingResultGestures();
  }, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancelPendingResultGestures();
  });
}

function postCardActionRequest(
  actionName,
  cardId,
  failureToast,
  usageTier = 0,
) {
  const params = usageTier
    ? withSearchUsageParams({ id: cardId }, cardId, usageTier)
    : { id: cardId };
  if (!postBridge(actionName, params)) {
    showToast(failureToast || '操作失败');
    return false;
  }
  return true;
}

function handleAddTemplateCardAction(cardId) {
  postTrackedSidebarAction('template', 'addTemplate', { id: cardId }, '增加模板');
}

function handleFocusDocCardAction(cardId) {
  if (!postBridge('focusFirstExcerptInDocument', withSearchUsageParams(
    { id: cardId },
    cardId,
    SEARCH_USAGE_TIER_POINTS.auxiliary,
  ))) {
    showToast('操作未完成：在文档中定位');
    return;
  }
}

function handleRefreshSearchIndexCardAction(cardId) {
  const card = typeof getCardById === 'function' ? getCardById(cardId) : null;
  const params = { id: cardId };
  if (card && card.indexSource) {
    params.indexSource = String(card.indexSource);
  }
  if (!postBridge('refreshSearchCardIndex', params)) {
    showToast('操作失败');
    return;
  }
}

function handlePinCardAction(cardId) {
  postCardActionRequest(
    'pinToCurrentNode',
    cardId,
    '操作失败',
    SEARCH_USAGE_TIER_POINTS.auxiliary,
  );
}

function handleCopyLinkCardAction(cardId) {
  postCardActionRequest(
    'copyMarkdownLink',
    cardId,
    '操作未完成：复制行内链接',
    SEARCH_USAGE_TIER_POINTS.link,
  );
}

function handleCopyUrlCardAction(cardId) {
  postCardActionRequest('copyNoteURL', cardId, '操作未完成：复制卡片 URL');
}

function handleBiLinkCardAction(cardId, target) {
  if (isSearchMutationPending()) {
    clearPendingCardActionIcon();
    showToast('已有卡片修改尚未确认完成，请先核对结果');
    return;
  }
  const clickState = iconClickStates.get(target) || { timer: null, armed: false };
  if (pendingCardActionIcon === target && clickState.armed) {
    clearPendingCardActionIcon(target);
    if (!postTrackedSidebarAction('merge', 'bidirectionalLinkFromeFocusNoteToTargetNote', withSearchUsageParams(
      { id: cardId },
      cardId,
      SEARCH_USAGE_TIER_POINTS.link,
    ), '建立双向链接')) {
      showToast('操作失败');
    }
    return;
  }

  armCardActionIcon(target);
}

function handleCardAction(action, cardId, target) {
  if (!cardId) return;

  switch (action) {
    case 'add-template':
      handleAddTemplateCardAction(cardId);
      break;
    case 'focus-mindmap':
      handleCardFocus(cardId);
      break;
    case 'focus-doc':
      handleFocusDocCardAction(cardId);
      break;
    case 'refresh-search-index':
      handleRefreshSearchIndexCardAction(cardId);
      break;
    case 'pin-card':
      handlePinCardAction(cardId);
      break;
    case 'copy-link':
      handleCopyLinkCardAction(cardId);
      break;
    case 'copy-url':
      handleCopyUrlCardAction(cardId);
      break;
    case 'bi-link':
      handleBiLinkCardAction(cardId, target);
      break;
    case 'local-search':
      handleLocalSearchCardAction(cardId);
      break;
    default:
      showToast('未知操作');
      break;
  }
}

function handleLocalSearchCardAction(cardId) {
  const card = typeof getCardById === 'function' ? getCardById(cardId) : null;
  if (!card) {
    showToast('未找到卡片信息');
    return;
  }
  if (typeof activateLocalSearch === 'function') {
    activateLocalSearch(cardId, card.title || '', {
      usageTier: SEARCH_USAGE_TIER_POINTS.auxiliary,
    });
  } else {
    showToast('局部搜索功能未就绪');
  }
}
