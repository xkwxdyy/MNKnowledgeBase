'use strict';

function initIntersectionObserver(sentinel) {
  if (!window.IntersectionObserver) return;
  
  if (resultsIntersectionObserver) {
    resultsIntersectionObserver.disconnect();
    resultsIntersectionObserver = null;
  }
  
  resultsIntersectionObserver = new IntersectionObserver((entries) => {
    if (entries[0].isIntersecting && state.hasMore && !state.isLoadingMore && !state.isRenderingResults) {
      loadMore();
    }
  }, {
    root: dom.container,
    rootMargin: '200px'
  });
  
  resultsIntersectionObserver.observe(sentinel);
}

function initResultWindowTopObserver(sentinel) {
  if (!window.IntersectionObserver || !sentinel) return;

  if (resultsTopIntersectionObserver) {
    resultsTopIntersectionObserver.disconnect();
    resultsTopIntersectionObserver = null;
  }

  resultsTopIntersectionObserver = new IntersectionObserver((entries) => {
    if (entries[0].isIntersecting && !state.isLoadingMore && !state.isRenderingResults) {
      restorePreviousResultWindowSegment();
    }
  }, {
    root: dom.container,
    rootMargin: '200px',
  });

  resultsTopIntersectionObserver.observe(sentinel);
}

function resetResultWindowDomNodes() {
  if (resultsIntersectionObserver) {
    resultsIntersectionObserver.disconnect();
    resultsIntersectionObserver = null;
  }
  if (resultsTopIntersectionObserver) {
    resultsTopIntersectionObserver.disconnect();
    resultsTopIntersectionObserver = null;
  }
  resultWindowTopSpacerNode = null;
  resultWindowBottomSpacerNode = null;
  resultWindowTopSentinelNode = null;
  scrollSentinelNode = null;
}

function createResultWindowSpacer(position) {
  const spacer = document.createElement('div');
  spacer.className = `result-window-spacer result-window-spacer--${position}`;
  spacer.setAttribute('aria-hidden', 'true');
  return spacer;
}

function ensureResultWindowTopSpacer() {
  if (!resultWindowTopSpacerNode) {
    resultWindowTopSpacerNode = createResultWindowSpacer('top');
    resultWindowTopSentinelNode = document.createElement('div');
    resultWindowTopSentinelNode.className = 'result-window-edge-sentinel result-window-edge-sentinel--top';
    resultWindowTopSentinelNode.setAttribute('aria-hidden', 'true');
    resultWindowTopSpacerNode.appendChild(resultWindowTopSentinelNode);
  }
  return resultWindowTopSpacerNode;
}

function ensureResultWindowBottomAnchor() {
  if (!resultWindowBottomSpacerNode) {
    resultWindowBottomSpacerNode = createResultWindowSpacer('bottom');
    resultWindowBottomSpacerNode.appendChild(ensureScrollSentinel());
  }
  return resultWindowBottomSpacerNode;
}

function syncResultWindowSpacers() {
  const topSpacer = ensureResultWindowTopSpacer();
  const bottomSpacer = ensureResultWindowBottomAnchor();
  const topHeight = Math.max(0, Number(state.resultWindowTopSpacerHeight) || 0);
  const bottomHeight = Math.max(0, Number(state.resultWindowBottomSpacerHeight) || 0);

  topSpacer.style.display = topHeight > 0 ? 'block' : 'none';
  topSpacer.style.height = `${topHeight}px`;
  bottomSpacer.style.height = `${Math.max(1, bottomHeight)}px`;
  bottomSpacer.classList.toggle('has-window-gap', bottomHeight > 0);
}

function getRenderedResultCardNodes() {
  return Array.from(dom.results.children).filter((node) => node.classList?.contains('card'));
}

function getRenderedResultColumnCount(cardNodes) {
  if (!Array.isArray(cardNodes) || cardNodes.length === 0) return 1;
  const firstTop = cardNodes[0].offsetTop;
  let count = 0;
  for (const node of cardNodes) {
    if (Math.abs(node.offsetTop - firstTop) > 1) break;
    count += 1;
  }
  return Math.max(1, count);
}

function measureResultCardRangeHeight(cardNodes) {
  if (!Array.isArray(cardNodes) || cardNodes.length === 0) return 0;
  const firstRect = cardNodes[0].getBoundingClientRect();
  const lastRect = cardNodes[cardNodes.length - 1].getBoundingClientRect();
  return Math.max(1, lastRect.bottom - firstRect.top);
}

function getResultGridRowGap() {
  if (!dom.results || typeof window.getComputedStyle !== 'function') return 0;
  const styles = window.getComputedStyle(dom.results);
  return Math.max(0, parseFloat(styles.rowGap || styles.gap) || 0);
}

function detachRenderedResultCard(element) {
  if (!element) return;
  const cardId = normalizeCardId(element.dataset?.id);
  if (cardId) {
    renderedCardElementLookup.delete(cardId);
    renderedCardSignatureLookup.delete(cardId);
  }
  if (selectedCardElement === element) {
    selectedCardElement = null;
  }
  element.remove();
}

function calculateResultWindowTrimCount(cardNodes) {
  const target = getResultWindowTargetCards();
  const excess = Math.max(0, cardNodes.length - target);
  if (excess === 0) return 0;
  const columns = getRenderedResultColumnCount(cardNodes);
  return Math.min(
    cardNodes.length - INITIAL_PAGE_SIZE,
    Math.ceil(excess / columns) * columns,
  );
}

function trimResultWindowTop(cardNodes, trimCount) {
  const removedNodes = cardNodes.slice(0, trimCount);
  if (removedNodes.length === 0) return;
  const priorSegmentGap = state.resultWindowTopSegments.length > 0
    ? getResultGridRowGap()
    : 0;
  const height = measureResultCardRangeHeight(removedNodes) + priorSegmentGap;
  const start = state.resultWindowStart;
  const end = start + removedNodes.length;

  state.resultWindowTopSegments.push({ start, end, height });
  state.resultWindowTopSpacerHeight += height;
  state.resultWindowStart = end;
  removedNodes.forEach(detachRenderedResultCard);
}

function trimResultWindowBottom(cardNodes, trimCount) {
  const removedNodes = cardNodes.slice(cardNodes.length - trimCount);
  if (removedNodes.length === 0) return;
  const height = measureResultCardRangeHeight(removedNodes) + getResultGridRowGap();
  const end = state.resultWindowEnd;
  const start = end - removedNodes.length;

  state.resultWindowBottomSegments.unshift({ start, end, height });
  state.resultWindowBottomSpacerHeight += height;
  state.resultWindowEnd = start;
  removedNodes.forEach(detachRenderedResultCard);
}

function enforceResultWindowLimit(preferredEdge = 'bottom') {
  if (!shouldUseResultWindowing()) {
    syncResultWindowSpacers();
    return false;
  }

  const cardNodes = getRenderedResultCardNodes();
  if (cardNodes.length <= getResultWindowMaxCards()) {
    syncResultWindowSpacers();
    return false;
  }

  const trimCount = calculateResultWindowTrimCount(cardNodes);
  if (trimCount <= 0) return false;
  if (preferredEdge === 'top') {
    trimResultWindowBottom(cardNodes, trimCount);
  } else {
    trimResultWindowTop(cardNodes, trimCount);
  }
  syncResultWindowSpacers();
  return true;
}

function appendCardsToFragment(fragment, cards) {
  (cards || []).forEach((card) => {
    appendRenderedCard(fragment, card);
  });
}

function restorePreviousResultWindowSegment() {
  if (!shouldUseResultWindowing() || state.isLoadingMore || state.isRenderingResults) return false;
  const segment = state.resultWindowTopSegments.pop();
  if (!segment) return false;

  const cards = state.displayedCards.slice(segment.start, segment.end);
  if (cards.length === 0) return false;

  state.isLoadingMore = true;
  state.isRenderingResults = true;
  const previousScrollHeight = dom.container.scrollHeight;
  const previousScrollTop = dom.container.scrollTop;
  const fragment = document.createDocumentFragment();
  appendCardsToFragment(fragment, cards);

  state.resultWindowTopSpacerHeight = Math.max(0, state.resultWindowTopSpacerHeight - segment.height);
  state.resultWindowStart = segment.start;
  const firstCard = getRenderedResultCardNodes()[0] || ensureResultWindowBottomAnchor();
  dom.results.insertBefore(fragment, firstCard);
  enforceResultWindowLimit('top');
  state.isRenderingResults = false;
  state.isLoadingMore = false;

  const heightDelta = dom.container.scrollHeight - previousScrollHeight;
  dom.container.scrollTop = Math.max(0, previousScrollTop + heightDelta);
  updateLoadMoreButton();
  return true;
}

function restoreNextResultWindowSegment() {
  if (!shouldUseResultWindowing() || state.isLoadingMore || state.isRenderingResults) return false;
  const segment = state.resultWindowBottomSegments.shift();
  if (!segment) return false;

  const cards = state.displayedCards.slice(segment.start, segment.end);
  if (cards.length === 0) return false;

  state.resultWindowBottomSpacerHeight = Math.max(0, state.resultWindowBottomSpacerHeight - segment.height);
  syncResultWindowSpacers();
  state.isLoadingMore = true;
  appendCards(cards, {
    onComplete: () => {
      state.isLoadingMore = false;
      updateLoadMoreButton();
    },
  });
  return true;
}

function createResultRenderContext(items, perfStart) {
  const totalCount = Array.isArray(items) ? items.length : 0;
  return {
    items: Array.isArray(items) ? items : [],
    perfStart,
    previousElementLookup: renderedCardElementLookup,
    previousSignatureLookup: renderedCardSignatureLookup,
    nextElementLookup: new Map(),
    nextSignatureLookup: new Map(),
    selectedId: normalizeCardId(state.selectedCardId),
    totalCount,
    renderToken: ++activeResultRenderToken,
    useChunkedRender: shouldUseChunkedResultRender(totalCount),
    chunkSize: Math.max(1, getRenderChunkSize()),
    reusedCount: 0,
    createdCount: 0,
    cursor: 0,
  };
}

function resetResultRenderState(context) {
  dom.results.innerHTML = '';
  resetResultWindowDomNodes();
  renderedCardElementLookup = context.nextElementLookup;
  renderedCardSignatureLookup = context.nextSignatureLookup;
  selectedCardElement = null;
  dom.results.appendChild(ensureResultWindowTopSpacer());
  syncResultWindowSpacers();
}

function updateRenderedCardSelection(element, card, cardId, selectedId) {
  const isSelected = !!(selectedId && cardId && selectedId === cardId);
  if (isSelected) {
    element.classList.add('selected');
  } else {
    element.classList.remove('selected');
  }
  setCardActionsVisible(element, isSelected, card);
}

function resolveRenderedCardElement(card, context) {
  const cardId = normalizeCardId(card && card.id);
  const signature = buildCardRenderSignature(card);
  let element = null;

  if (cardId) {
    const previousElement = context.previousElementLookup.get(cardId);
    const previousSignature = context.previousSignatureLookup.get(cardId);
    if (previousElement && previousSignature === signature) {
      element = previousElement;
      context.reusedCount += 1;
    }
  }

  if (!element) {
    element = createCardElement(card);
    context.createdCount += 1;
  }

  updateRenderedCardSelection(element, card, cardId, context.selectedId);

  if (cardId) {
    context.nextElementLookup.set(cardId, element);
    context.nextSignatureLookup.set(cardId, signature);
  }

  return element;
}

function finalizeResultRender(context) {
  if (context.renderToken !== activeResultRenderToken) return;

  pendingResultRenderHandle = null;
  state.isRenderingResults = false;
  const sentinel = ensureScrollSentinel();
  const bottomAnchor = ensureResultWindowBottomAnchor();
  if (bottomAnchor.parentNode !== dom.results) {
    dom.results.appendChild(bottomAnchor);
  }
  syncResultWindowSpacers();
  initIntersectionObserver(sentinel);
  initResultWindowTopObserver(resultWindowTopSentinelNode);

  if (context.selectedId) {
    setSelectedCardElement(getRenderedCardElementById(context.selectedId));
  }

  updateSearchCount(context.totalCount);
  updateSelectionInfo();
  updateActionButtonsState();
  logPerfMetric(
    'renderResults',
    context.perfStart,
    `count=${context.totalCount} reused=${context.reusedCount} created=${context.createdCount} chunk=${context.useChunkedRender ? 'on' : 'off'}`,
  );
  if (typeof window.mnkbStartupPerfMark === 'function' && window.__MNKB_STARTUP_FIRST_RENDER_DONE__ !== true) {
    window.__MNKB_STARTUP_FIRST_RENDER_DONE__ = true;
    window.mnkbStartupPerfMark(
      'renderResults(first done)',
      `count=${context.totalCount} reused=${context.reusedCount} created=${context.createdCount} chunk=${context.useChunkedRender ? 'on' : 'off'}`,
    );
  }
}

function renderResultChunk(context) {
  if (context.renderToken !== activeResultRenderToken) return;

  const fragment = document.createDocumentFragment();
  const end = context.useChunkedRender
    ? Math.min(context.cursor + context.chunkSize, context.totalCount)
    : context.totalCount;

  for (let index = context.cursor; index < end; index += 1) {
    fragment.appendChild(resolveRenderedCardElement(context.items[index], context));
  }

  dom.results.appendChild(fragment);
  context.cursor = end;

  if (context.cursor >= context.totalCount) {
    finalizeResultRender(context);
    return;
  }

  pendingResultRenderHandle = queueFilterFrame(() => renderResultChunk(context));
}

function renderResults(items) {
  const perfStart = getPerfNow();
  try {
    cancelPendingResultRenderTask();
    state.isRenderingResults = true;
    updateSearchCount(0, { phase: 'pending' });
    if (typeof window.mnkbStartupPerfMark === 'function' && window.__MNKB_STARTUP_FIRST_RENDER_STARTED__ !== true) {
      window.__MNKB_STARTUP_FIRST_RENDER_STARTED__ = true;
      window.mnkbStartupPerfMark('renderResults(first start)', `count=${Array.isArray(items) ? items.length : 0}`);
    }

    const context = createResultRenderContext(items, perfStart);
    resetResultRenderState(context);
    renderResultChunk(context);
  } catch (error) {
    state.isRenderingResults = false;
    console.error('渲染结果失败:', error);
    updateSearchCount(0, { phase: 'error' });
    showToast('渲染失败，请刷新页面');
    logPerfMetric('renderResults(error)', perfStart);
  }
}

const CARD_ACTIONS_BASE = Object.freeze([
  { icon: '📍', title: '在主脑图定位（长按：浮窗定位）', action: 'focus-mindmap' },
  { icon: '📄', title: '在文档中定位第一条摘录', action: 'focus-doc' },
  { icon: '🔄', title: '重新解析并更新索引', action: 'refresh-search-index' },
  { icon: '🔗', title: '双向链接（二次点击确认）', action: 'bi-link' },
  { lines: ['行内', '链接'], title: '复制行内链接', action: 'copy-link', isText: true },
  { lines: ['复制', 'URL'], title: '复制卡片 URL', action: 'copy-url', isText: true },
  { icon: '📌', title: 'Pin 住卡片', action: 'pin-card' },
  { icon: '🌐', title: '以此卡为根，局部搜索子孙卡片', action: 'local-search' },
]);

const CARD_ACTIONS_WITH_TEMPLATE = Object.freeze([
  { lines: ['增加', '模板'], title: '增加模板', action: 'add-template', isText: true },
  ...CARD_ACTIONS_BASE,
]);

function getCardActions(card) {
  if (card && card.type === '归类') {
    return CARD_ACTIONS_WITH_TEMPLATE;
  }
  return CARD_ACTIONS_BASE;
}

function appendInlineTextLines(element, lines) {
  if (!element || !Array.isArray(lines) || !lines.length) return;
  lines.forEach((line, index) => {
    if (index > 0) {
      element.appendChild(document.createElement('br'));
    }
    element.appendChild(document.createTextNode(line));
  });
}

function sanitizeMarkedHtmlNode(node) {
  if (node.nodeType === Node.TEXT_NODE) {
    return document.createTextNode(node.textContent || '');
  }

  if (node.nodeType !== Node.ELEMENT_NODE) {
    return null;
  }

  if (node.tagName !== 'MARK' || node.className !== 'matched') {
    return null;
  }

  const mark = document.createElement('mark');
  mark.className = 'matched';
  Array.from(node.childNodes).forEach((child) => {
    const sanitizedChild = sanitizeMarkedHtmlNode(child);
    if (sanitizedChild) {
      mark.appendChild(sanitizedChild);
    }
  });
  return mark;
}

function buildSanitizedMarkedFragment(trustedHtml) {
  const template = document.createElement('template');
  template.innerHTML = trustedHtml;

  const fragment = document.createDocumentFragment();
  let isValid = true;
  Array.from(template.content.childNodes).forEach((child) => {
    const sanitizedChild = sanitizeMarkedHtmlNode(child);
    if (sanitizedChild) {
      fragment.appendChild(sanitizedChild);
    } else {
      isValid = false;
    }
  });

  return { fragment, isValid };
}

function applyTrustedMarkedText(element, trustedHtml, fallbackText = '') {
  if (!element) return;

  const html = typeof trustedHtml === 'string' ? trustedHtml : '';
  if (!html) {
    element.textContent = fallbackText;
    return;
  }

  const { fragment, isValid } = buildSanitizedMarkedFragment(html);

  element.textContent = '';
  if (!isValid || !fragment.childNodes.length) {
    element.textContent = fallbackText;
    return;
  }

  element.appendChild(fragment);
}

function setCardTitleContent(element, card) {
  if (!element) return;
  const rawTitle = card && card.title ? String(card.title) : '';
  const highlightTokens = Array.isArray(card?.__mnkbHighlightTokens)
    ? card.__mnkbHighlightTokens
    : [];
  const trustedHtml = highlightTokens.length > 0
    ? highlightTextWithTokens(rawTitle, highlightTokens)
    : (card && typeof card.titleHtml === 'string' ? card.titleHtml : '');

  if (!trustedHtml || trustedHtml === escapeHtml(rawTitle)) {
    element.textContent = rawTitle;
    return;
  }

  applyTrustedMarkedText(element, trustedHtml, rawTitle);
}

function createCardActionIconElement(actionConfig) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `card-action-icon${actionConfig.isText ? ' text-icon' : ''}`;
  if (Array.isArray(actionConfig.lines) && actionConfig.lines.length) {
    appendInlineTextLines(btn, actionConfig.lines);
  } else {
    btn.textContent = actionConfig.icon || '';
  }
  btn.title = actionConfig.title;
  btn.setAttribute('aria-label', actionConfig.title);
  btn.dataset.action = actionConfig.action;
  return btn;
}

function createCardRenderErrorElement() {
  const errorElement = document.createElement('div');
  errorElement.className = 'card';
  errorElement.style.borderLeftColor = '#ff6b6b';

  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = '⚠️ 卡片渲染失败';
  errorElement.appendChild(title);
  return errorElement;
}

function initializeCardElement(element, card) {
  const normalizedId = normalizeCardId(card && card.id);
  if (normalizedId) {
    element.dataset.id = normalizedId;
  }

  if (state.selectedCardId && normalizedId && state.selectedCardId === normalizedId) {
    element.classList.add('selected');
  }

  const color = resolveTypeColor(card);
  element.style.borderLeftColor = color;
  return color;
}

function createCardActionsContainer(card) {
  const actionsContainer = document.createElement('div');
  actionsContainer.className = 'card-actions';
  actionsContainer.setAttribute('role', 'group');
  actionsContainer.setAttribute('aria-label', '选中卡片的操作');
  getCardActions(card).forEach((act) => {
    actionsContainer.appendChild(createCardActionIconElement(act));
  });
  return actionsContainer;
}

function clearCardActionInteractionState() {
  if (typeof clearPendingCardActionIcon === 'function') {
    clearPendingCardActionIcon();
  }
  if (typeof clearLocateLongPress === 'function') {
    clearLocateLongPress();
  }
  if (typeof clearPinLongPress === 'function') {
    clearPinLongPress();
  }
}

function createCardWorkbenchTrigger() {
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'card-workbench-trigger';
  trigger.dataset.action = 'open-workbench';
  trigger.title = '打开卡片详情与知识整理悬浮窗（也可再次点击或双击已选卡片）';
  trigger.setAttribute('aria-label', '打开卡片详情与知识整理悬浮窗');
  trigger.innerHTML = [
    '<span class="card-workbench-trigger__badge">目标 A</span>',
    '<span class="card-workbench-trigger__label">打开卡片详情与整理悬浮窗</span>',
    '<span class="card-workbench-trigger__hint">再次点击 / 双击 ↗</span>',
  ].join('');
  return trigger;
}

function setCardActionsVisible(element, visible, card = null) {
  if (!element) return;
  const selectionButton = element.querySelector('.card-select-btn');
  selectionButton?.setAttribute('aria-pressed', visible ? 'true' : 'false');

  const existing = element.querySelector('.card-actions');
  const existingTrigger = element.querySelector('.card-workbench-trigger');
  if (!visible) {
    if (existing) {
      clearCardActionInteractionState();
      existing.remove();
    }
    if (existingTrigger) {
      existingTrigger.remove();
    }
    element.classList.remove('has-card-actions');
    return;
  }

  if (!existing) {
    const resolvedCard = card || getCardById(element.dataset.id);
    if (!resolvedCard) return;
    element.appendChild(createCardActionsContainer(resolvedCard));
  }
  if (!existingTrigger) {
    element.appendChild(createCardWorkbenchTrigger());
  }
  element.classList.add('has-card-actions');
}

function createCardTitleElement(card) {
  const title = document.createElement('button');
  title.type = 'button';
  title.className = 'card-title card-select-btn';
  title.disabled = !normalizeCardId(card && card.id);
  setCardTitleContent(title, card);
  if (!title.textContent.trim()) title.textContent = '未命名卡片';
  title.setAttribute('aria-label', `选择卡片：${title.textContent}`);
  return title;
}

function normalizeUntitledCardPreviewText(card) {
  let text = getUntitledCardPreviewSource(card).replace(/\s+/g, ' ').trim();
  if (!text) return '';

  const sourceCard = getCardRenderSource(card);
  const typePrefixes = Array.from(new Set([
    sourceCard?.type,
    card?.type,
    '中间知识',
    '历史卡片',
  ].map((value) => String(value || '').trim()).filter(Boolean)));

  for (const typePrefix of typePrefixes) {
    if (!text.toLowerCase().startsWith(typePrefix.toLowerCase())) continue;
    const remainder = text.slice(typePrefix.length);
    if (!remainder || /^[\s:：\-—|｜]/.test(remainder)) {
      text = remainder.replace(/^[\s:：\-—|｜]+/, '').trim();
      break;
    }
  }
  return text;
}

function createUntitledCardPreviewElement(card) {
  const previewText = normalizeUntitledCardPreviewText(card);
  const preview = document.createElement('button');
  preview.type = 'button';
  preview.className = `card-snippet card-untitled-preview card-select-btn${previewText ? '' : ' is-empty'}`;
  preview.disabled = !normalizeCardId(card && card.id);
  preview.setAttribute('aria-label', `选择无标题卡片：${previewText || '暂无可显示的文本内容'}`);

  if (!previewText) {
    preview.textContent = '暂无可显示的文本内容';
    return preview;
  }

  const highlightTokens = Array.isArray(card?.__mnkbHighlightTokens)
    ? card.__mnkbHighlightTokens
    : [];
  const snippetTokens = highlightTokens.map((token) => String(token || '').toLowerCase());
  const displayText = typeof extractSnippet === 'function'
    ? extractSnippet(previewText, snippetTokens)
    : (previewText.length > 120 ? `${previewText.slice(0, 120)}…` : previewText);
  const trustedHtml = highlightTokens.length > 0
    ? highlightTextWithTokens(displayText, highlightTokens)
    : '';

  applyTrustedMarkedText(preview, trustedHtml, displayText);
  return preview;
}

function createCardMetaElement(card, color) {
  const intermediate = isUntemplatedCard(card);

  const meta = document.createElement('div');
  meta.className = 'card-meta';

  const typeBadge = document.createElement('span');
  typeBadge.className = 'card-type';
  typeBadge.style.setProperty('--card-type-color', color);
  typeBadge.textContent = card.type || '未知类型';
  meta.appendChild(typeBadge);

  if (intermediate) {
    const stateBadge = document.createElement('span');
    stateBadge.className = 'intermediate-badge';
    stateBadge.textContent = '中间卡片';
    meta.appendChild(stateBadge);
  }

  if (card.type === '归类' && card.classificationSubtype) {
    const subBadge = document.createElement('span');
    subBadge.className = 'classification-subtype';
    subBadge.textContent = card.classificationSubtype;
    meta.appendChild(subBadge);
  }

  if (card.__mnkbAISearch?.roleLabel) {
    const roleBadge = document.createElement('span');
    roleBadge.className = 'ai-card-role';
    roleBadge.textContent = card.__mnkbAISearch.roleLabel;
    meta.appendChild(roleBadge);
  }

  if (card.__mnkbAISearch?.reason) {
    const reason = document.createElement('span');
    reason.className = 'ai-card-reason';
    reason.textContent = card.__mnkbAISearch.reason;
    reason.title = card.__mnkbAISearch.reason;
    meta.appendChild(reason);
  }

  return meta;
}

// 创建单个卡片元素（优化版：无事件监听，使用事件委托）
function createCardElement(card) {
  try {
    const element = document.createElement('div');
    element.className = 'card';

    const color = initializeCardElement(element, card);
    if (shouldShowUntitledCardPreview(card)) {
      element.appendChild(createUntitledCardPreviewElement(card));
    } else {
      element.appendChild(createCardTitleElement(card));
    }
    const meta = createCardMetaElement(card, color);
    if (meta) {
      element.appendChild(meta);
    }
    const isSelected = normalizeCardId(state.selectedCardId) === normalizeCardId(card && card.id);
    setCardActionsVisible(element, isSelected, card);

    return element;
  } catch (error) {
    console.error('创建卡片元素失败:', error, card);
    return createCardRenderErrorElement();
  }
}

function resolveTypeColor(card) {
  if (card.color && /^#/.test(card.color)) return card.color;
  if (typeof card.colorIndex === 'number' && state.config.colorIndexPalette[card.colorIndex]) {
    return state.config.colorIndexPalette[card.colorIndex];
  }
  if (card.type && state.config.typeColors[card.type]) {
    return state.config.typeColors[card.type];
  }
  return '#d4d9e6';
}

function toggleSelection(cardId, element, options = {}) {
  const normalizedId = normalizeCardId(cardId);
  if (!normalizedId) return;

  const isMobile = window.innerWidth <= 1024;
  const wasAlreadySelected = (state.selectedCardId === normalizedId);

  if (wasAlreadySelected) {
    // 再次点击已选中卡片：指针点击或紧凑视图下直接弹出悬浮玻璃工作台
    if (isMobile || options.pointerClick === true) {
      openSidebar();
      return;
    }
    // 桌面端键盘切换：取消选中
    state.selectedCardId = null;
    setSelectedCardElement(null);
  } else {
    // 选中新卡片
    state.selectedCardId = normalizedId;
    const targetElement = element || getRenderedCardElementById(normalizedId);
    setSelectedCardElement(targetElement);
  }

  updateSelectionInfo();
  updateActionButtonsState();
  if (state.selectedCardId) {
    collapseFiltersAfterCardSelection();
  }
}

function pruneSelectionForCurrentCards() {
  const selectedId = normalizeCardId(state.selectedCardId);
  if (selectedId && (!state.cardLookup || !state.cardLookup.has(selectedId))) {
    state.selectedCardId = null;
    setSelectedCardElement(null);
    updateSelectionInfo();
    updateActionButtonsState();
  }
}

function clearSelection() {
  if (!state.selectedCardId) return;
  state.selectedCardId = null;
  setSelectedCardElement(null);
  updateSelectionInfo();
  updateActionButtonsState();
}

let searchResultFeedbackError = false;

function updateSearchCount(count, options = {}) {
  if (options.phase === 'pending' || options.phase === 'ready') searchResultFeedbackError = false;
  if (options.phase === 'error') searchResultFeedbackError = true;
  const failed = searchResultFeedbackError;
  const pending = !failed && (options.phase === 'pending' || state.isFilteringResults || state.isRenderingResults);
  const total = Array.isArray(state.filteredCards) ? state.filteredCards.length : count;
  const waiting = !state.hasRealData && state.cards.length === 0;
  dom.searchCount.textContent = pending ? '正在搜索…'
    : failed ? '搜索未完成'
    : waiting ? '等待数据'
    : state.aiCardSearch?.active ? `${total} 张相关卡片` : `${total} 条结果`;
  dom.searchCount.title = pending || failed || waiting ? '' : `共 ${total} 条结果，已加载 ${Math.min(count, total)} 条`;
  dom.results?.setAttribute('aria-busy', pending ? 'true' : 'false');
  if (dom.loadMoreBtn) dom.loadMoreBtn.disabled = pending || !!state.isLoadingMore;
  updateSearchEmptyState({ pending, failed, waiting, total });
}

function updateSearchEmptyState({ pending, failed, waiting, total }) {
  const panel = document.getElementById('searchEmptyState');
  if (!panel) return;
  // 智能检索已有独立的加载、错误与空结果反馈，避免出现两套状态。
  panel.hidden = pending || !!state.aiCardSearch?.active || (!failed && total > 0);
  if (panel.hidden) return;
  const hasFilters = getActiveFilterCount() > 0;
  const hasQuery = !!state.userInput;
  const hasCards = state.cards.length > 0;
  const local = !!state.localSearchRootId;
  const sourceLimited = !local && Array.isArray(state.searchSources) && !state.searchSources.includes('all');
  const noSources = sourceLimited && state.searchSources.length === 0;
  const title = failed ? '这次搜索未完成'
    : waiting ? '等待知识库数据'
    : !hasCards ? '当前知识库暂无卡片'
    : noSources ? '尚未选择搜索来源'
    : '没有匹配的卡片';
  const description = failed ? '请重新搜索；如果仍未完成，可刷新列表后重试。'
    : waiting ? '数据载入后会自动显示。也可以刷新列表重新获取。'
    : !hasCards ? '添加知识库卡片后，刷新列表即可搜索。'
    : noSources ? '从上方选择主知识库或其他来源后，即可显示结果。'
    : local ? '当前仅搜索所选卡片的子孙卡片。可调整条件，或从上方退出局部搜索。'
    : sourceLimited ? '当前仅搜索已选来源。可从上方加入其他来源，或调整关键词和筛选条件。'
    : hasFilters ? '试着减少筛选条件，或使用更短的关键词。清除筛选会保留关键词。'
    : '试着使用更短的关键词，或检查输入的词组。';
  document.getElementById('searchEmptyTitle').textContent = title;
  document.getElementById('searchEmptyDescription').textContent = description;
  document.getElementById('searchEmptyEditBtn').hidden = failed || !hasCards || !hasQuery;
  document.getElementById('searchEmptyFiltersBtn').hidden = failed || !hasCards || !hasFilters;
  document.getElementById('searchEmptyRefreshBtn').hidden = hasCards && !failed;
  document.getElementById('searchEmptyRetryBtn').hidden = !failed;
}

// formatUpdateTime 和 updateIndexModeBadge 已移至全局作用域（window 对象）

const INSPECTOR_DATASET_LABELS = Object.freeze({
  main: '主知识库',
  knowledge: '主知识库',
  intermediate: '过程知识库',
  literatureClassifications: '文献归类',
  history: '历史卡片',
});

function resolveInspectorDatasetLabel(card) {
  if (!card || typeof card !== 'object') return '';
  const source = String(card.indexSource || card.dataset || '').trim();
  if (INSPECTOR_DATASET_LABELS[source]) return INSPECTOR_DATASET_LABELS[source];
  if (Array.isArray(card.indexSources) && card.indexSources.length > 0) {
    const first = String(card.indexSources[0] || '').trim();
    if (INSPECTOR_DATASET_LABELS[first]) return INSPECTOR_DATASET_LABELS[first];
  }
  return isUntemplatedCard(card) ? '过程知识库' : '主知识库';
}

function traceInspectorAncestors(card) {
  const chain = [];
  if (!card || typeof card !== 'object' || typeof getCardById !== 'function') return chain;
  const visited = new Set([normalizeCardId(card.id)]);
  let currentParentId = normalizeCardId(card.parentId);
  while (currentParentId && !visited.has(currentParentId) && chain.length < 4) {
    visited.add(currentParentId);
    const parentCard = getCardById(currentParentId);
    if (!parentCard) break;
    chain.unshift(parentCard);
    currentParentId = normalizeCardId(parentCard.parentId);
  }
  return chain;
}

function collectInspectorDirectChildren(card) {
  const targetId = normalizeCardId(card && card.id);
  if (!targetId || !Array.isArray(state.cards) || state.cards.length === 0) return [];
  const children = [];
  for (let i = 0; i < state.cards.length; i += 1) {
    const candidate = state.cards[i];
    if (candidate && normalizeCardId(candidate.parentId) === targetId) {
      children.push(candidate);
      if (children.length >= 16) break;
    }
  }
  return children;
}

function createInspectorSection(titleText, modifierClass = '') {
  const section = document.createElement('div');
  section.className = `inspector-section${modifierClass ? ` ${modifierClass}` : ''}`;
  const label = document.createElement('div');
  label.className = 'inspector-section__label';
  label.textContent = titleText;
  section.appendChild(label);
  return section;
}

const INSPECTOR_SVG_ICONS = Object.freeze({
  locateMindMap: '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="10" r="3"/><path d="M12 21c4.5-4.2 7-7.5 7-11a7 7 0 1 0-14 0c0 3.5 2.5 6.8 7 11Z"/></svg>',
  locateDoc: '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>',
  pinCard: '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 4 5 5-3.5 3.5 1 4.5-4.5-4.5-4.5 4.5 1-4.5L6 9l5-5 2.5 2.5Z"/><path d="M12 16v5"/></svg>',
  copyLink: '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
  refreshIndex: '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 7a7 7 0 0 1 12-1l2 2M4 16l2 2a7 7 0 0 0 12-1"/></svg>',
});

const INSPECTOR_QUICK_ACTIONS = Object.freeze([
  { action: 'focus-mindmap', label: '主脑图定位', icon: INSPECTOR_SVG_ICONS.locateMindMap },
  { action: 'focus-float-mindmap', label: '浮窗定位', icon: INSPECTOR_SVG_ICONS.locateMindMap },
  { action: 'focus-doc', label: '文档定位', icon: INSPECTOR_SVG_ICONS.locateDoc },
  { action: 'pin-card', label: 'Pin 卡片', icon: INSPECTOR_SVG_ICONS.pinCard },
  { action: 'copy-link', label: '复制行内链接', icon: INSPECTOR_SVG_ICONS.copyLink },
  { action: 'refresh-search-index', label: '更新索引', icon: INSPECTOR_SVG_ICONS.refreshIndex },
]);

function renderSelectedCardInfo(title, subtitle, color = '', card = null) {
  dom.selectedCardInfo.innerHTML = '';
  if (color) {
    dom.selectedCardInfo.style.setProperty('--selected-card-color', color);
  } else {
    dom.selectedCardInfo.style.removeProperty('--selected-card-color');
  }

  const resolvedCard = card || (state.selectedCardId ? getCardById(state.selectedCardId) : null);
  const children = resolvedCard ? collectInspectorDirectChildren(resolvedCard) : [];

  const header = document.createElement('div');
  header.className = 'selected-card-info__header';

  const badgesWrap = document.createElement('div');
  badgesWrap.className = 'selected-card-info__badges';

  const roleBadge = document.createElement('span');
  roleBadge.className = 'selected-card-info__role';
  roleBadge.textContent = '目标 A';
  badgesWrap.appendChild(roleBadge);

  const small = document.createElement('small');
  small.className = 'selected-card-info__badge';
  small.textContent = subtitle;
  badgesWrap.appendChild(small);

  const datasetLabel = resolveInspectorDatasetLabel(resolvedCard);
  if (datasetLabel && !String(subtitle || '').includes(datasetLabel)) {
    const sourceBadge = document.createElement('span');
    sourceBadge.className = 'selected-card-info__meta-pill';
    sourceBadge.textContent = datasetLabel;
    badgesWrap.appendChild(sourceBadge);
  }

  if (children.length > 0) {
    const childBadge = document.createElement('span');
    childBadge.className = 'selected-card-info__meta-pill selected-card-info__meta-pill--accent';
    childBadge.textContent = `${children.length >= 16 ? '16+' : children.length} 张下属子卡`;
    badgesWrap.appendChild(childBadge);
  }

  if (resolvedCard?.__mnkbAISearch?.roleLabel) {
    const aiRoleBadge = document.createElement('span');
    aiRoleBadge.className = 'selected-card-info__meta-pill selected-card-info__meta-pill--ai';
    aiRoleBadge.textContent = resolvedCard.__mnkbAISearch.roleLabel;
    badgesWrap.appendChild(aiRoleBadge);
  }

  header.appendChild(badgesWrap);

  const deselectBtn = document.createElement('button');
  deselectBtn.type = 'button';
  deselectBtn.className = 'inspector-deselect-btn';
  deselectBtn.dataset.inspectorAction = 'clear-selection';
  deselectBtn.title = '取消选定当前目标卡片 A';
  deselectBtn.textContent = '取消选定';
  header.appendChild(deselectBtn);

  const strong = document.createElement('strong');
  strong.className = 'selected-card-info__title';
  strong.textContent = title;

  dom.selectedCardInfo.appendChild(header);
  dom.selectedCardInfo.appendChild(strong);

  if (resolvedCard) {
    // 1. 所属上级脉络（可点击切换目标卡片 A）
    const ancestors = traceInspectorAncestors(resolvedCard);
    const prefixText = String(resolvedCard.prefix || '').trim();
    if (ancestors.length > 0 || prefixText) {
      const hierarchySection = createInspectorSection('所属上级脉络', 'inspector-section--hierarchy');
      const trail = document.createElement('div');
      trail.className = 'inspector-breadcrumb-trail';

      if (ancestors.length > 0) {
        ancestors.forEach((anc, idx) => {
          if (idx > 0) {
            const sep = document.createElement('span');
            sep.className = 'inspector-breadcrumb-sep';
            sep.setAttribute('aria-hidden', 'true');
            sep.textContent = '›';
            trail.appendChild(sep);
          }
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'inspector-breadcrumb-chip';
          chip.dataset.inspectorSelectId = normalizeCardId(anc.id);
          chip.title = `切换目标 A 为上级卡片：${anc.title || anc.id}`;
          const dot = document.createElement('span');
          dot.className = 'inspector-type-dot';
          dot.style.background = resolveTypeColor(anc);
          const chipLabel = document.createElement('span');
          chipLabel.textContent = anc.title || '(无标题)';
          chip.append(dot, chipLabel);
          trail.appendChild(chip);
        });
      }

      if (prefixText && (ancestors.length === 0 || !ancestors.some((a) => prefixText.includes(a.title || '')))) {
        const prefixSpan = document.createElement('span');
        prefixSpan.className = 'inspector-prefix-context';
        prefixSpan.textContent = prefixText;
        trail.appendChild(prefixSpan);
      }

      hierarchySection.appendChild(trail);
      dom.selectedCardInfo.appendChild(hierarchySection);
    }

    // 2. 关联词条与关键词
    const linkWords = Array.isArray(resolvedCard.titleLinkWords)
      ? resolvedCard.titleLinkWords.map((w) => String(w || '').trim()).filter(Boolean)
      : [];
    const keywords = Array.isArray(resolvedCard.keywords)
      ? resolvedCard.keywords.map((w) => String(w || '').trim()).filter(Boolean)
      : [];
    if (linkWords.length > 0 || keywords.length > 0) {
      const termsSection = createInspectorSection('关联词条与关键词', 'inspector-section--terms');
      const termsWrap = document.createElement('div');
      termsWrap.className = 'inspector-terms-wrap';

      linkWords.slice(0, 12).forEach((word) => {
        const pill = document.createElement('span');
        pill.className = 'inspector-term-pill inspector-term-pill--link';
        pill.textContent = `🔗 ${word}`;
        termsWrap.appendChild(pill);
      });

      keywords.slice(0, 14).forEach((word) => {
        if (linkWords.includes(word)) return;
        const pill = document.createElement('span');
        pill.className = 'inspector-term-pill inspector-term-pill--keyword';
        pill.textContent = `# ${word}`;
        termsWrap.appendChild(pill);
      });

      termsSection.appendChild(termsWrap);
      dom.selectedCardInfo.appendChild(termsSection);
    }

    // 3. 摘录正文与检索命中证据
    const evidenceList = Array.isArray(resolvedCard.searchEvidence)
      ? resolvedCard.searchEvidence.filter((item) => item && String(item.text || '').trim())
      : [];
    const aiReason = String(resolvedCard.__mnkbAISearch?.reason || '').trim();
    const rawExcerpt = String(
      resolvedCard.excerptArea
      || resolvedCard.snippet
      || resolvedCard.content
      || resolvedCard.searchText
      || '',
    ).trim();
    const cleanExcerpt = rawExcerpt && rawExcerpt !== String(resolvedCard.title || '').trim()
      ? rawExcerpt
      : '';

    if (evidenceList.length > 0 || aiReason || cleanExcerpt) {
      const contentSection = createInspectorSection('卡片摘录与检索依据', 'inspector-section--content');
      const excerptBox = document.createElement('div');
      excerptBox.className = 'inspector-excerpt-box';

      if (aiReason) {
        const reasonRow = document.createElement('div');
        reasonRow.className = 'inspector-evidence-row inspector-evidence-row--ai';
        const tag = document.createElement('span');
        tag.className = 'inspector-evidence-tag';
        tag.textContent = 'AI 判据';
        const text = document.createElement('span');
        text.className = 'inspector-evidence-text';
        text.textContent = aiReason;
        reasonRow.append(tag, text);
        excerptBox.appendChild(reasonRow);
      }

      evidenceList.slice(0, 3).forEach((ev) => {
        const row = document.createElement('div');
        row.className = 'inspector-evidence-row';
        const tag = document.createElement('span');
        tag.className = 'inspector-evidence-tag';
        tag.textContent = ev.field || '匹配';
        const text = document.createElement('span');
        text.className = 'inspector-evidence-text';
        text.textContent = String(ev.text || '').trim();
        row.append(tag, text);
        excerptBox.appendChild(row);
      });

      if (cleanExcerpt) {
        const para = document.createElement('p');
        para.className = 'inspector-excerpt-text';
        para.textContent = cleanExcerpt;
        excerptBox.appendChild(para);
      }

      contentSection.appendChild(excerptBox);
      dom.selectedCardInfo.appendChild(contentSection);
    }

    // 4. 下属直接子卡片（可点击向下钻取）
    if (children.length > 0) {
      const childrenSection = createInspectorSection(
        `下属直接子卡片 (${children.length >= 16 ? '16+' : children.length})`,
        'inspector-section--children',
      );
      const childGrid = document.createElement('div');
      childGrid.className = 'inspector-children-list';
      children.slice(0, 8).forEach((child) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'inspector-child-chip';
        chip.dataset.inspectorSelectId = normalizeCardId(child.id);
        chip.title = `切换目标 A 为子卡片：${child.title || child.id}`;
        const dot = document.createElement('span');
        dot.className = 'inspector-type-dot';
        dot.style.background = resolveTypeColor(child);
        const typeSpan = document.createElement('span');
        typeSpan.className = 'inspector-child-type';
        typeSpan.textContent = child.type || '卡片';
        const titleSpan = document.createElement('span');
        titleSpan.className = 'inspector-child-title';
        titleSpan.textContent = child.title || normalizeUntitledCardPreviewText(child) || '(无标题)';
        chip.append(dot, typeSpan, titleSpan);
        childGrid.appendChild(chip);
      });
      childrenSection.appendChild(childGrid);
      dom.selectedCardInfo.appendChild(childrenSection);
    }

    // 5. 目标卡片 A 快捷定位与操作栏
    const quickSection = createInspectorSection('目标卡片 A 快捷操作', 'inspector-section--actions');
    const actionGrid = document.createElement('div');
    actionGrid.className = 'inspector-quick-actions';
    INSPECTOR_QUICK_ACTIONS.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'inspector-action-btn';
      btn.dataset.inspectorAction = item.action;
      btn.innerHTML = `${item.icon || ''}<span>${item.label}</span>`;
      actionGrid.appendChild(btn);
    });
    quickSection.appendChild(actionGrid);
    dom.selectedCardInfo.appendChild(quickSection);
  }

  dom.selectedCardInfo.classList.remove('empty');
}

function updateSelectionInfo() {
  if (window.MNKBOrganizationUI) window.MNKBOrganizationUI.updateSelection();
  if (!state.selectedCardId) {
    dom.selectedCardInfo.textContent = '未选中目标卡片 · 点击搜索结果卡片作为目标 A';
    dom.selectedCardInfo.style.removeProperty('--selected-card-color');
    dom.selectedCardInfo.classList.add('empty');
    updateLocalSearchSidebarState();
    return;
  }

  const selected = getCardById(state.selectedCardId);

  if (selected) {
    const title = selected.title || normalizeUntitledCardPreviewText(selected) || '(无标题)';
    const type = selected.type || '未分类';
    const color = typeof resolveTypeColor === 'function' ? resolveTypeColor(selected) : '';

    // 构建类型显示文本
    let typeDisplay = type;
    if (type === '归类' && selected.classificationSubtype) {
      typeDisplay = `${type} · ${selected.classificationSubtype}`;
    }

    renderSelectedCardInfo(title, typeDisplay, color, selected);
  } else {
    const aiSelected = getAIRecommendationById(state.selectedCardId);
    if (aiSelected) {
      const title = aiSelected.title || '(无标题)';
      const type = aiSelected.type || '未分类';
      const subtype = (type === '归类' && aiSelected.classificationSubtype) ? ` · ${aiSelected.classificationSubtype}` : '';
      const datasetLabel = aiSelected.dataset === 'intermediate'
        ? '过程知识库'
        : (aiSelected.dataset === 'knowledge' ? '知识库' : aiSelected.dataset);
      const dataset = datasetLabel ? ` · ${datasetLabel}` : '';
      const color = typeof resolveTypeColor === 'function' ? resolveTypeColor(aiSelected) : '';
      renderSelectedCardInfo(title, type + subtype + dataset, color, aiSelected);
    } else {
      dom.selectedCardInfo.textContent = '已选 1 项';
      dom.selectedCardInfo.style.removeProperty('--selected-card-color');
      dom.selectedCardInfo.classList.remove('empty');
    }
  }
  updateLocalSearchSidebarState();
}

function updateLocalSearchSidebarState() {
  const lsBtn = document.getElementById('activateLocalSearchBtn');
  const lsSubtitle = document.getElementById('localSearchSidebarSubtitle');
  if (!lsBtn || !lsSubtitle) return;
  const selected = state.selectedCardId && typeof getCardById === 'function'
    ? getCardById(state.selectedCardId)
    : null;
  const hasSelection = !!state.selectedCardId;
  const sameRoot = hasSelection
    && String(state.localSearchRootId || '') === String(state.selectedCardId || '');
  lsBtn.disabled = !hasSelection || sameRoot;
  lsSubtitle.textContent = !hasSelection
    ? '选中卡片后可用'
    : (sameRoot
      ? '已是当前局部搜索根'
      : '搜索 ' + (selected ? (selected.title || '(无标题)') : '当前卡片') + ' 的子孙卡片');
}

function updateActionButtonsState() {
  const disabled = !state.selectedCardId;

  // 更新所有 Sidebar 按钮状态（已移除 focusCardInFloatMindMapBtn 和 copyMarkdownLinkBtn）
  const sidebarButtons = [
    dom.mergeDuplicateKnowledgeNoteToTargetNoteBtn,
    dom.bidirectionalLinkFromeFocusNoteToTargetNoteBtn,
    dom.moveFocusNoteToTargetNoteAsChildBtn,
    dom.addTemplateToTargetNoteAndMoveFocusNoteAsChildBtn,
  ];

  sidebarButtons.forEach((btn) => {
    if (btn) btn.disabled = disabled;
  });
  updateLocalSearchSidebarState();

  if (typeof syncSidebarWorkflowState === 'function') {
    syncSidebarWorkflowState();
  }
}
