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

// 统一线性图标：替代彩色 emoji，保证明暗主题与不同系统下的识别一致。
const CARD_ACTION_SVG_ICONS = Object.freeze({
  addTemplate: '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M12 12v6M9 15h6"/></svg>',
  locate: '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="10" r="3"/><path d="M12 21c4.5-4.2 7-7.5 7-11a7 7 0 1 0-14 0c0 3.5 2.5 6.8 7 11Z"/></svg>',
  doc: '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>',
  refresh: '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 7a7 7 0 0 1 12-1l2 2M4 16l2 2a7 7 0 0 0 12-1"/></svg>',
  biLink: '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
  pin: '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 4 5 5-3.5 3.5 1 4.5-4.5-4.5-4.5 4.5 1-4.5L6 9l5-5 2.5 2.5Z"/><path d="M12 16v5"/></svg>',
  localSearch: '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4.5 4.5"/><path d="M10.5 7.5v6M7.5 10.5h6"/></svg>',
});

const CARD_ACTIONS_BASE = Object.freeze([
  { icon: '📍', svg: CARD_ACTION_SVG_ICONS.locate, title: '在主脑图定位（长按：浮窗定位）', action: 'focus-mindmap' },
  { icon: '📄', svg: CARD_ACTION_SVG_ICONS.doc, title: '在文档中定位第一条摘录', action: 'focus-doc' },
  { icon: '🔄', svg: CARD_ACTION_SVG_ICONS.refresh, title: '重新解析并更新索引', action: 'refresh-search-index' },
  { icon: '🔗', svg: CARD_ACTION_SVG_ICONS.biLink, title: '双向链接（二次点击确认）；长按：HTML 卡片 → 脑图选中卡片', action: 'bi-link' },
  { label: '行内链接', title: '复制行内链接', action: 'copy-link', isText: true },
  { label: '复制 URL', title: '复制卡片 URL', action: 'copy-url', isText: true },
  { icon: '📌', svg: CARD_ACTION_SVG_ICONS.pin, title: 'Pin 住卡片（长按：Pin 到 Focus）', action: 'pin-card' },
  { icon: '🌐', svg: CARD_ACTION_SVG_ICONS.localSearch, title: '以此卡为根，局部搜索子孙卡片', action: 'local-search' },
]);

const CARD_ACTIONS_WITH_TEMPLATE = Object.freeze([
  { label: '增加模板', svg: CARD_ACTION_SVG_ICONS.addTemplate, title: '增加模板', action: 'add-template', isText: true },
  ...CARD_ACTIONS_BASE,
]);

function getCardActions(card) {
  if (card && card.type === '归类') {
    return CARD_ACTIONS_WITH_TEMPLATE;
  }
  return CARD_ACTIONS_BASE;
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

function splitHierarchySegments(raw) {
  return String(raw || '')
    .split(/\s*(?:｜|>>|≫|›)\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function shortInspectorCrumbLabel(node) {
  if (!node || typeof node !== 'object') return '';
  if (node.type === '归类' && node.content) {
    const parts = String(node.content).split(/\s*｜\s*/).map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  const raw = String(node.title || '').trim();
  if (!raw) return normalizeUntitledCardPreviewText(node) || '';
  const stripped = raw.replace(/^【[^】>≫：:]{1,10}】\s*/, '').trim();
  let m = stripped.match(/^“([^”]+)”：“([^”]+)”\s*相关\s*(.+)$/);
  if (m) return m[2].trim();
  m = stripped.match(/^“([^”]+)”\s*相关\s*(.+)$/);
  if (m) {
    const segs = m[1].split(/\s*｜\s*/).map((s) => s.trim()).filter(Boolean);
    return segs[segs.length - 1] || m[1].trim();
  }
  m = raw.match(/^【[^】]+】\s*(?:;\s*)?(.+)$/s);
  if (m) {
    const first = m[1].split(/\s*;\s*/)[0].trim();
    if (first) return first;
  }
  return raw.replace(/^【|】$/g, '').split(/\s*;\s*/)[0].trim();
}

function parseCardDisplay(card) {
  const sourceCard = (typeof getCardRenderSource === 'function' ? getCardRenderSource(card) : null) || card || {};
  const fullTitle = String(sourceCard.title || card?.title || '').trim();
  const explicitPrefixSegs = splitHierarchySegments(sourceCard.prefix || card?.prefix || '');

  let primaryTitle = '';
  let aliases = [];
  let liftedSegments = [];

  // 1. 双段归类格式：（可选【归类】）“上级”：“当前主题”相关 子类型（仅按全角 ｜ / >> / › 切分，绝不误切 |μ|）
  let match = fullTitle.match(/^(?:【[^】>≫：:]{1,10}】\s*)?“([^”]+)”：“([^”]+)”\s*相关\s*(.+)$/);
  if (match) {
    liftedSegments = splitHierarchySegments(match[1]);
    primaryTitle = `“${match[2].trim()}”相关${match[3].trim()}`;
  } else if ((match = fullTitle.match(/^(?:【[^】>≫：:]{1,10}】\s*)?“([^”]+)”\s*相关\s*(.+)$/))) {
    // 2. 单段归类格式：（可选【归类】）“前段｜当前主题”相关 子类型
    const innerSegs = match[1].split(/\s*｜\s*/).map((s) => s.trim()).filter(Boolean);
    if (innerSegs.length > 1) {
      liftedSegments = innerSegs.slice(0, -1);
      primaryTitle = `“${innerSegs[innerSegs.length - 1]}”相关${match[2].trim()}`;
    } else {
      primaryTitle = `“${match[1].trim()}”相关${match[2].trim()}`;
    }
  } else if ((match = fullTitle.match(/^【([^】>≫：:]{1,10}?)\s*(?:>>|≫|：|:)\s*([^】]+)】(.*)$/s))) {
    // 3. 标准带前缀格式：【类型 >> 前缀1｜前缀2】主内容; 词条1; 词条2
    const innerPrefix = match[2].trim();
    const afterBracket = match[3].trim();
    if (afterBracket) {
      liftedSegments = splitHierarchySegments(innerPrefix);
      const cleanBody = afterBracket.replace(/^;\s*/, '').trim();
      const semiParts = cleanBody.split(/\s*;\s*/).map((s) => s.trim()).filter(Boolean);
      primaryTitle = semiParts[0] || cleanBody;
      aliases = semiParts.slice(1);
    } else {
      // 真实边界：】后为空（如【命题：复测度 μ 关于测度 ν 绝对连续…】），保留括号内主文作标题
      const innerSegs = innerPrefix.split(/\s*｜\s*/).map((s) => s.trim()).filter(Boolean);
      if (innerSegs.length > 1) {
        liftedSegments = innerSegs.slice(0, -1);
        primaryTitle = innerSegs[innerSegs.length - 1];
      } else {
        primaryTitle = innerPrefix;
      }
    }
  } else if ((match = fullTitle.match(/^【([^】]+)】(.*)$/s))) {
    // 4. 无前缀方括号格式：【参考文献】; 标题正文
    const cleanBody = match[2].trim().replace(/^;\s*/, '').trim();
    if (cleanBody) {
      const semiParts = cleanBody.split(/\s*;\s*/).map((s) => s.trim()).filter(Boolean);
      primaryTitle = semiParts[0] || cleanBody;
      aliases = semiParts.slice(1);
    } else {
      primaryTitle = match[1].trim() || fullTitle;
    }
  } else if (fullTitle) {
    // 5. 普通标题（支持分号词条拆分）
    const semiParts = fullTitle.split(/\s*;\s*/).map((s) => s.trim()).filter(Boolean);
    primaryTitle = semiParts[0] || fullTitle;
    aliases = semiParts.slice(1);
  }

  let pathSegments = [];
  if (liftedSegments.length > 0) {
    pathSegments = liftedSegments;
  } else if (explicitPrefixSegs.length > 0) {
    pathSegments = explicitPrefixSegs;
  } else if (typeof traceInspectorAncestors === 'function') {
    const ancestors = traceInspectorAncestors(sourceCard);
    if (ancestors.length > 0) {
      pathSegments = ancestors.map(shortInspectorCrumbLabel).filter(Boolean);
    }
  }

  return {
    fullTitle,
    primaryTitle: primaryTitle || fullTitle,
    aliases,
    pathSegments,
    excerptArea: String(sourceCard.excerptArea || '').trim(),
  };
}

function createCardPathElement(pathSegments) {
  if (!Array.isArray(pathSegments) || pathSegments.length === 0) return null;
  const pathEl = document.createElement('span');
  pathEl.className = 'card-path';
  pathEl.title = pathSegments.join(' › ');

  if (pathSegments.length === 1) {
    const leaf = document.createElement('strong');
    leaf.className = 'card-path__leaf';
    leaf.textContent = pathSegments[0];
    pathEl.appendChild(leaf);
    return pathEl;
  }

  const head = document.createElement('span');
  head.className = 'card-path__head';
  head.textContent = pathSegments.length === 2 ? pathSegments[0] : `${pathSegments[0]} › …`;
  const sep = document.createElement('span');
  sep.className = 'card-path__sep';
  sep.setAttribute('aria-hidden', 'true');
  sep.textContent = '›';
  const leaf = document.createElement('strong');
  leaf.className = 'card-path__leaf';
  leaf.textContent = pathSegments[pathSegments.length - 1];
  pathEl.append(head, sep, leaf);
  return pathEl;
}

function createCardAliasesElement(aliases, highlightTokens) {
  if (!Array.isArray(aliases) || aliases.length === 0) return null;
  const wrap = document.createElement('div');
  wrap.className = 'card-aliases';
  aliases.slice(0, 4).forEach((alias) => {
    const chip = document.createElement('span');
    chip.className = 'card-alias-chip';
    if (Array.isArray(highlightTokens) && highlightTokens.length > 0) {
      const html = highlightTextWithTokens(alias, highlightTokens);
      applyTrustedMarkedText(chip, html, alias);
    } else {
      chip.textContent = alias;
    }
    wrap.appendChild(chip);
  });
  return wrap;
}

function createCardExcerptElement(card, parsed, highlightTokens) {
  const aiReason = String(card?.__mnkbAISearch?.reason || '').trim();
  const text = aiReason || parsed.excerptArea;
  if (!text || text === parsed.primaryTitle || text === parsed.fullTitle) return null;
  const box = document.createElement('div');
  box.className = aiReason ? 'card-excerpt card-excerpt--ai' : 'card-excerpt';
  if (aiReason) {
    box.textContent = aiReason;
    box.title = aiReason;
    return box;
  }
  const snippetTokens = Array.isArray(highlightTokens)
    ? highlightTokens.map((t) => String(t || '').toLowerCase())
    : [];
  const displayText = typeof extractSnippet === 'function' && snippetTokens.length > 0
    ? extractSnippet(text, snippetTokens)
    : (text.length > 120 ? `${text.slice(0, 120)}…` : text);
  const trustedHtml = Array.isArray(highlightTokens) && highlightTokens.length > 0
    ? highlightTextWithTokens(displayText, highlightTokens)
    : '';
  applyTrustedMarkedText(box, trustedHtml, displayText);
  return box;
}

function setCardTitleContent(element, card, parsedInput = null) {
  if (!element) return;
  const parsed = parsedInput || parseCardDisplay(card);
  const rawTitle = parsed.primaryTitle || (card && card.title ? String(card.title) : '');
  const highlightTokens = Array.isArray(card?.__mnkbHighlightTokens)
    ? card.__mnkbHighlightTokens
    : [];
  const canReuseTitleHtml = !highlightTokens.length
    && card
    && typeof card.titleHtml === 'string'
    && rawTitle === String(card.title || '');
  const trustedHtml = highlightTokens.length > 0
    ? highlightTextWithTokens(rawTitle, highlightTokens)
    : (canReuseTitleHtml ? card.titleHtml : '');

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
  if (actionConfig.label) {
    // 文字按钮单行显示；空间不足时由浏览器自然折行，不再强制拆成两行。
    // 带图标的文字按钮（增加模板）在宽格中显示图标，窄格只保留文字。
    if (actionConfig.svg) btn.innerHTML = actionConfig.svg;
    const label = document.createElement('span');
    label.className = 'card-action-label';
    label.textContent = actionConfig.label;
    btn.appendChild(label);
  } else if (actionConfig.svg) {
    // 静态常量 SVG，不包含任何卡片数据。
    btn.innerHTML = actionConfig.svg;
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
  const actions = getCardActions(card);
  actionsContainer.dataset.count = String(actions.length);
  actions.forEach((act) => {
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
  if (typeof clearLinkLongPress === 'function') {
    clearLinkLongPress();
  }
}

function createCardWorkbenchTrigger() {
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'card-workbench-trigger';
  trigger.dataset.action = 'open-workbench';
  trigger.title = '打开卡片详情与整理（也可再次点击或双击已选卡片）';
  trigger.setAttribute('aria-label', '打开卡片详情与整理');
  trigger.innerHTML = [
    '<svg class="ui-icon card-workbench-trigger__icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16M15.5 9h2.5M15.5 13h2.5"/></svg>',
    '<span class="card-workbench-trigger__label">详情与整理</span>',
    '<span class="card-workbench-trigger__hint">再次点击卡片</span>',
    '<svg class="ui-icon card-workbench-trigger__arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg>',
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

function createCardTitleElement(card, parsedInput = null) {
  const parsed = parsedInput || parseCardDisplay(card);
  const title = document.createElement('button');
  title.type = 'button';
  title.className = 'card-title card-select-btn';
  title.disabled = !normalizeCardId(card && card.id);
  setCardTitleContent(title, card, parsed);
  if (!title.textContent.trim()) title.textContent = '未命名卡片';
  const fullLabel = parsed.fullTitle || title.textContent;
  if (parsed.fullTitle && parsed.fullTitle !== title.textContent) {
    title.title = parsed.fullTitle;
  }
  title.setAttribute('aria-label', `选择卡片：${fullLabel}`);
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
  const parsed = arguments[2] || parseCardDisplay(card);

  const meta = document.createElement('div');
  meta.className = 'card-meta';

  const typeBadge = document.createElement('span');
  typeBadge.className = 'card-type';
  typeBadge.style.setProperty('--card-type-color', color);
  typeBadge.textContent = card.type || '未知类型';
  meta.appendChild(typeBadge);

  if (card.type === '归类' && card.classificationSubtype) {
    const subBadge = document.createElement('span');
    subBadge.className = 'classification-subtype';
    subBadge.textContent = card.classificationSubtype;
    meta.appendChild(subBadge);
  }

  if (intermediate) {
    const stateBadge = document.createElement('span');
    stateBadge.className = 'intermediate-badge';
    stateBadge.textContent = '中间卡片';
    meta.appendChild(stateBadge);
  }

  if (card.__mnkbAISearch?.roleLabel) {
    const roleBadge = document.createElement('span');
    roleBadge.className = 'ai-card-role';
    roleBadge.textContent = card.__mnkbAISearch.roleLabel;
    meta.appendChild(roleBadge);
  }

  const pathEl = createCardPathElement(parsed.pathSegments);
  if (pathEl) {
    meta.appendChild(pathEl);
  }

  return meta;
}

// 创建单个卡片元素（优化版：无事件监听，使用事件委托）
function createCardElement(card) {
  try {
    const element = document.createElement('div');
    element.className = 'card';

    const color = initializeCardElement(element, card);
    const parsed = parseCardDisplay(card);
    const highlightTokens = Array.isArray(card?.__mnkbHighlightTokens)
      ? card.__mnkbHighlightTokens
      : [];

    const meta = createCardMetaElement(card, color, parsed);
    if (meta) {
      element.appendChild(meta);
    }

    if (shouldShowUntitledCardPreview(card)) {
      element.appendChild(createUntitledCardPreviewElement(card));
    } else {
      element.appendChild(createCardTitleElement(card, parsed));
      const aliasesEl = createCardAliasesElement(parsed.aliases, highlightTokens);
      if (aliasesEl) {
        element.appendChild(aliasesEl);
      }
      const excerptEl = createCardExcerptElement(card, parsed, highlightTokens);
      if (excerptEl) {
        element.appendChild(excerptEl);
      }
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
  if (typeof resetWorkbenchHistory === 'function') resetWorkbenchHistory();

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
  const waiting = !state.hasRealData && state.cards.length === 0 && total === 0;
  dom.searchCount.textContent = pending ? '正在搜索…'
    : failed ? '搜索未完成'
    : waiting ? '正在等待搜索数据…'
    : state.aiCardSearch?.active ? `${total} 张相关卡片` : `${total} 条结果`;
  dom.searchCount.title = pending || failed || waiting ? '' : `共 ${total} 条结果，已加载 ${Math.min(count, total)} 条`;
  if (dom.filtersLiveCount) {
    dom.filtersLiveCount.textContent = pending ? '正在筛选…'
      : failed ? '搜索未完成'
      : waiting ? '正在等待搜索数据…'
      : `匹配 ${total} 条结果`;
  }
  dom.results?.setAttribute('aria-busy', pending ? 'true' : 'false');
  if (dom.loadMoreBtn) dom.loadMoreBtn.disabled = pending || !!state.isLoadingMore;
  updateSearchEmptyState({ pending, failed, waiting, total });
  if (!pending) syncWorkbenchNav();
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
  const title = failed ? '搜索未完成'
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
  locateMindMap: CARD_ACTION_SVG_ICONS.locate,
  locateFloat: '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><rect x="11" y="10" width="7" height="6" rx="1"/></svg>',
  locateDoc: CARD_ACTION_SVG_ICONS.doc,
  pinCard: CARD_ACTION_SVG_ICONS.pin,
  copyLink: '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 7H6a5 5 0 0 0 0 10h2M16 7h2a5 5 0 0 1 0 10h-2M8 12h8"/></svg>',
  copyUrl: '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
  localSearch: CARD_ACTION_SVG_ICONS.localSearch,
  refreshIndex: CARD_ACTION_SVG_ICONS.refresh,
});

const INSPECTOR_QUICK_ACTIONS = Object.freeze([
  { action: 'focus-mindmap', label: '主脑图定位', title: '在主脑图中定位此卡', icon: INSPECTOR_SVG_ICONS.locateMindMap },
  { action: 'focus-float-mindmap', label: '浮窗定位', title: '在浮窗脑图中定位此卡', icon: INSPECTOR_SVG_ICONS.locateFloat },
  { action: 'focus-doc', label: '文档定位', title: '在文档中定位第一条摘录', icon: INSPECTOR_SVG_ICONS.locateDoc },
  { action: 'pin-card', label: 'Pin 卡片', title: 'Pin 住此卡', icon: INSPECTOR_SVG_ICONS.pinCard },
  { action: 'copy-link', label: '行内链接', title: '复制行内链接', icon: INSPECTOR_SVG_ICONS.copyLink },
  { action: 'copy-url', label: '卡片 URL', title: '复制卡片 URL', icon: INSPECTOR_SVG_ICONS.copyUrl },
  { action: 'local-search', label: '局部搜索', title: '以此卡为根，只搜索它的子孙卡片', icon: INSPECTOR_SVG_ICONS.localSearch },
  { action: 'refresh-search-index', label: '更新索引', title: '重新解析此卡并更新搜索索引', icon: INSPECTOR_SVG_ICONS.refreshIndex },
]);

let inspectorChildrenOwnerId = null;
let inspectorChildrenVisibleCount = 8;

function createInspectorBadge(className, text) {
  const badge = document.createElement('span');
  badge.className = className;
  badge.textContent = text;
  return badge;
}

function getWorkbenchElement(id) {
  return typeof document !== 'undefined' && typeof document.getElementById === 'function'
    ? document.getElementById(id)
    : null;
}

// 悬浮窗标题区承载卡片身份（类型、来源、标题），正文只放脉络与操作。
function renderWorkbenchHeader(title, subtitle, color, card, childCount) {
  const titleEl = getWorkbenchElement('workbenchCardTitle');
  const badgesEl = getWorkbenchElement('workbenchCardBadges');
  const header = dom.sidebar?.querySelector?.('.sidebar-header');
  const parsed = card ? parseCardDisplay(card) : null;
  if (color) {
    header?.style.setProperty('--selected-card-color', color);
  } else {
    header?.style.removeProperty('--selected-card-color');
  }
  if (titleEl) {
    const cleanTitle = (parsed && parsed.primaryTitle) || title || '卡片详情与知识整理';
    titleEl.textContent = cleanTitle;
    titleEl.title = (parsed && parsed.fullTitle) || title || '';
  }
  if (badgesEl) {
    badgesEl.textContent = '';
    if (!card && !subtitle) return;
    if (subtitle) badgesEl.appendChild(createInspectorBadge('workbench-card-badge workbench-card-badge--type', subtitle));
    const datasetLabel = resolveInspectorDatasetLabel(card);
    if (datasetLabel && !String(subtitle || '').includes(datasetLabel)) {
      badgesEl.appendChild(createInspectorBadge('workbench-card-badge', datasetLabel));
    }
    if (childCount > 0) {
      badgesEl.appendChild(createInspectorBadge('workbench-card-badge workbench-card-badge--accent', `${childCount} 张子卡`));
    }
    if (card?.__mnkbAISearch?.roleLabel) {
      badgesEl.appendChild(createInspectorBadge('workbench-card-badge workbench-card-badge--ai', card.__mnkbAISearch.roleLabel));
    }
  }
}

function resetWorkbenchHeader() {
  renderWorkbenchHeader('', '', '', null, 0);
}

function createInspectorQuickActions(card) {
  const actionGrid = document.createElement('div');
  actionGrid.className = 'inspector-quick-actions';
  actionGrid.setAttribute('role', 'group');
  actionGrid.setAttribute('aria-label', '目标卡片 A 的快捷操作');
  const cardId = normalizeCardId(card && card.id);
  const isLocalRoot = !!cardId && String(state.localSearchRootId || '') === cardId;
  INSPECTOR_QUICK_ACTIONS.forEach((item) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'inspector-action-btn';
    btn.dataset.inspectorAction = item.action;
    const disabled = item.action === 'local-search' && isLocalRoot;
    btn.disabled = disabled;
    btn.title = disabled ? '当前已在以此卡为根的局部搜索中' : item.title;
    // 图标与文案都来自静态常量。
    btn.innerHTML = `${item.icon || ''}<span>${disabled ? '已是搜索根' : item.label}</span>`;
    actionGrid.appendChild(btn);
  });
  return actionGrid;
}

function formatSearchTermQuery(word) {
  const text = String(word || '').trim();
  return /\s/.test(text) ? `"${text.replace(/"/g, '')}"` : text;
}

function renderSelectedCardInfo(title, subtitle, color = '', card = null) {
  dom.selectedCardInfo.innerHTML = '';
  if (color) {
    dom.selectedCardInfo.style.setProperty('--selected-card-color', color);
  } else {
    dom.selectedCardInfo.style.removeProperty('--selected-card-color');
  }

  const resolvedCard = card || (state.selectedCardId ? getCardById(state.selectedCardId) : null);
  const parsed = resolvedCard ? parseCardDisplay(resolvedCard) : null;
  if (inspectorChildrenOwnerId !== resolvedCard?.id) {
    inspectorChildrenOwnerId = resolvedCard?.id;
    inspectorChildrenVisibleCount = 8;
  }
  const children = resolvedCard ? collectInspectorDirectChildren(resolvedCard) : [];
  renderWorkbenchHeader(title, subtitle, color, resolvedCard, children.length);
  dom.selectedCardInfo.setAttribute('aria-label', `目标卡片 A：${parsed?.primaryTitle || title}`);

  if (resolvedCard) {
    // 1. 最常用的定位、链接与局部搜索放在最上方，打开即可操作。
    dom.selectedCardInfo.appendChild(createInspectorQuickActions(resolvedCard));

    // 1b. 若卡片标题经过解构，提供完整原始标题以便精确核对/复制。
    if (parsed && parsed.fullTitle && parsed.fullTitle !== parsed.primaryTitle) {
      const rawBox = document.createElement('div');
      rawBox.className = 'inspector-raw-title';
      const rawLabel = document.createElement('span');
      rawLabel.className = 'inspector-raw-title__label';
      rawLabel.textContent = '原始标题';
      const rawText = document.createElement('span');
      rawText.className = 'inspector-raw-title__text';
      rawText.textContent = parsed.fullTitle;
      rawBox.append(rawLabel, rawText);
      dom.selectedCardInfo.appendChild(rawBox);
    }

    // 2. 所属上级脉络（可点击切换目标卡片 A）
    const ancestors = traceInspectorAncestors(resolvedCard);
    const pathSegments = parsed ? parsed.pathSegments : splitHierarchySegments(resolvedCard.prefix || '');
    if (ancestors.length > 0 || pathSegments.length > 0) {
      const hierarchySection = createInspectorSection('所属上级脉络', 'inspector-section--hierarchy');
      const trail = document.createElement('div');
      trail.className = 'inspector-breadcrumb-trail';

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
        chip.title = `查看上级卡片：${anc.title || anc.id}`;
        const dot = document.createElement('span');
        dot.className = 'inspector-type-dot';
        dot.style.background = resolveTypeColor(anc);
        const chipLabel = document.createElement('span');
        chipLabel.className = 'inspector-breadcrumb-chip__label';
        chipLabel.textContent = shortInspectorCrumbLabel(anc) || anc.title || '(无标题)';
        chip.append(dot, chipLabel);
        trail.appendChild(chip);
      });

      if (ancestors.length === 0 && pathSegments.length > 0) {
        const prefixSpan = document.createElement('span');
        prefixSpan.className = 'inspector-prefix-context';
        prefixSpan.textContent = pathSegments.join(' › ');
        trail.appendChild(prefixSpan);
      }

      hierarchySection.appendChild(trail);
      dom.selectedCardInfo.appendChild(hierarchySection);
    }

    // 2b. 外部专著与教材出处（支持无 PDF 摘录块时反向查书与按 docMd5+页码直跳）
    const sourceOccurrences = Array.isArray(resolvedCard.sourceOccurrences)
      ? resolvedCard.sourceOccurrences.filter((occ) => occ && (occ.bookTitle || occ.bookId || occ.itemRef || occ.pdfPage || occ.printedPage))
      : [];
    if (sourceOccurrences.length > 0) {
      const sourcesSection = createInspectorSection(
        `专著与教材出处 (${sourceOccurrences.length})`,
        'inspector-section--sources',
      );
      const sourcesBox = document.createElement('div');
      sourcesBox.className = 'inspector-sources-list';
      sourceOccurrences.forEach((occ) => {
        const row = document.createElement('div');
        row.className = 'inspector-source-row';
        const info = document.createElement('div');
        info.className = 'inspector-source-info';
        const bookLine = document.createElement('div');
        bookLine.className = 'inspector-source-book';
        bookLine.textContent = String(occ.bookTitle || occ.bookId || '未命名专著').trim();
        const metaParts = [];
        if (occ.section) metaParts.push(String(occ.section).trim());
        if (occ.itemRef) metaParts.push(String(occ.itemRef).trim());
        if (Number.isInteger(occ.printedPage)) metaParts.push(`书 p.${occ.printedPage}`);
        else if (occ.printedPages) metaParts.push(`书 pp.${occ.printedPages}`);
        if (Number.isInteger(occ.pdfPage)) metaParts.push(`PDF p.${occ.pdfPage}`);
        else if (occ.pdfPages) metaParts.push(`PDF pp.${occ.pdfPages}`);
        if (typeof occ.hasProof === 'boolean') metaParts.push(occ.hasProof ? '含原书证明' : '仅引述结论');
        const metaLine = document.createElement('div');
        metaLine.className = 'inspector-source-meta';
        metaLine.textContent = metaParts.join(' · ');
        info.append(bookLine, metaLine);
        row.appendChild(info);

        const targetDocMd5 = String(occ.docMd5 || '').trim();
        const targetPdfPage = Number.isInteger(occ.pdfPage) ? occ.pdfPage : 0;
        if (targetDocMd5 && targetPdfPage >= 1) {
          const jumpBtn = document.createElement('button');
          jumpBtn.type = 'button';
          jumpBtn.className = 'inspector-source-jump-btn';
          jumpBtn.dataset.inspectorOpenDocMd5 = targetDocMd5;
          jumpBtn.dataset.inspectorOpenPdfPage = String(targetPdfPage);
          const hasParagraph = Number.isFinite(occ.pageFraction) && occ.pageFraction >= 0 && occ.pageFraction <= 1;
          if (hasParagraph) jumpBtn.dataset.inspectorPageFraction = String(occ.pageFraction);
          jumpBtn.title = `打开 PDF 第 ${targetPdfPage} 页${hasParagraph ? '的原文段落' : ''}`;
          jumpBtn.textContent = `PDF p.${targetPdfPage}${hasParagraph ? ' · 段落' : ''}`;
          row.appendChild(jumpBtn);
        }
        sourcesBox.appendChild(row);
      });
      sourcesSection.appendChild(sourcesBox);
      dom.selectedCardInfo.appendChild(sourcesSection);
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
    const cleanExcerpt = rawExcerpt
      && rawExcerpt !== String(resolvedCard.title || '').trim()
      && rawExcerpt !== String(parsed?.primaryTitle || '').trim()
      ? rawExcerpt
      : '';

    if (evidenceList.length > 0 || aiReason || cleanExcerpt) {
      const contentSection = createInspectorSection('摘录与检索依据', 'inspector-section--content');
      const excerptBox = document.createElement('div');
      excerptBox.className = 'inspector-excerpt-box';

      if (cleanExcerpt) {
        const para = document.createElement('p');
        para.className = 'inspector-excerpt-text';
        para.textContent = cleanExcerpt;
        excerptBox.appendChild(para);
      }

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
        tag.textContent = ev.field ? `命中 · ${ev.field}` : '命中';
        const text = document.createElement('span');
        text.className = 'inspector-evidence-text';
        text.textContent = String(ev.text || '').trim();
        row.append(tag, text);
        excerptBox.appendChild(row);
      });

      contentSection.appendChild(excerptBox);
      dom.selectedCardInfo.appendChild(contentSection);
    }

    // 4. 关联词条、定理别名与关键词：点击即以该词重新搜索。
    const aliasWords = Array.isArray(parsed?.aliases) ? parsed.aliases : [];
    const linkWords = Array.isArray(resolvedCard.titleLinkWords)
      ? resolvedCard.titleLinkWords.map((w) => String(w || '').trim()).filter(Boolean)
      : [];
    const keywords = Array.isArray(resolvedCard.keywords)
      ? resolvedCard.keywords.map((w) => String(w || '').trim()).filter(Boolean)
      : [];
    if (aliasWords.length > 0 || linkWords.length > 0 || keywords.length > 0) {
      const termsSection = createInspectorSection('关联词条与关键词 · 点击搜索', 'inspector-section--terms');
      const termsWrap = document.createElement('div');
      termsWrap.className = 'inspector-terms-wrap';
      const seenTerms = new Set();
      const appendTerm = (word, kind) => {
        const normalizedWord = String(word || '').trim();
        if (!normalizedWord || seenTerms.has(normalizedWord)) return;
        seenTerms.add(normalizedWord);
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = `inspector-term-pill inspector-term-pill--${kind}`;
        pill.dataset.inspectorSearchTerm = normalizedWord;
        pill.title = `搜索“${normalizedWord}”`;
        const mark = document.createElement('span');
        mark.className = 'inspector-term-pill__mark';
        mark.setAttribute('aria-hidden', 'true');
        mark.textContent = kind === 'link' ? '词条' : '#';
        const label = document.createElement('span');
        label.textContent = normalizedWord;
        pill.append(mark, label);
        termsWrap.appendChild(pill);
      };
      aliasWords.slice(0, 8).forEach((word) => appendTerm(word, 'link'));
      linkWords.slice(0, 12).forEach((word) => appendTerm(word, 'link'));
      keywords.slice(0, 14).forEach((word) => appendTerm(word, 'keyword'));

      termsSection.appendChild(termsWrap);
      dom.selectedCardInfo.appendChild(termsSection);
    }

    // 5. 下属直接子卡片（可点击向下钻取）
    if (children.length > 0) {
      const childrenSection = createInspectorSection(
        `下属直接子卡片 (${children.length})`,
        'inspector-section--children',
      );
      const childGrid = document.createElement('div');
      childGrid.className = 'inspector-children-list';
      children.slice(0, inspectorChildrenVisibleCount).forEach((child) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'inspector-child-chip';
        chip.dataset.inspectorSelectId = normalizeCardId(child.id);
        const childParsed = parseCardDisplay(child);
        const childFullTitle = child.title || normalizeUntitledCardPreviewText(child) || '(无标题)';
        const childCleanTitle = childParsed.primaryTitle || normalizeUntitledCardPreviewText(child) || '(无标题)';
        chip.title = `查看子卡片：${childFullTitle}`;
        const dot = document.createElement('span');
        dot.className = 'inspector-type-dot';
        dot.style.background = resolveTypeColor(child);
        const typeSpan = document.createElement('span');
        typeSpan.className = 'inspector-child-type';
        typeSpan.textContent = child.type || '卡片';
        const titleSpan = document.createElement('span');
        titleSpan.className = 'inspector-child-title';
        titleSpan.textContent = childCleanTitle;
        chip.append(dot, typeSpan, titleSpan);
        childGrid.appendChild(chip);
      });
      childrenSection.appendChild(childGrid);
      if (children.length > inspectorChildrenVisibleCount) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'inspector-child-chip inspector-child-chip--more';
        more.dataset.inspectorAction = 'more-children';
        more.textContent = `继续显示子卡片（还有 ${children.length - inspectorChildrenVisibleCount} 张）`;
        childrenSection.appendChild(more);
      }
      dom.selectedCardInfo.appendChild(childrenSection);
    }

    const footer = document.createElement('div');
    footer.className = 'inspector-footer';
    const deselectBtn = document.createElement('button');
    deselectBtn.type = 'button';
    deselectBtn.className = 'inspector-deselect-btn';
    deselectBtn.dataset.inspectorAction = 'clear-selection';
    deselectBtn.title = '取消选定当前目标卡片 A';
    deselectBtn.textContent = '取消选定此卡';
    footer.appendChild(deselectBtn);
    dom.selectedCardInfo.appendChild(footer);
  }

  dom.selectedCardInfo.classList.remove('empty');
}

function updateSelectionInfo() {
  if (window.MNKBOrganizationUI) window.MNKBOrganizationUI.updateSelection();
  if (!state.selectedCardId) {
    dom.selectedCardInfo.textContent = '未选中目标卡片 · 点击搜索结果卡片作为目标 A';
    dom.selectedCardInfo.style.removeProperty('--selected-card-color');
    dom.selectedCardInfo.removeAttribute('aria-label');
    dom.selectedCardInfo.classList.add('empty');
    resetWorkbenchHeader();
    updateLocalSearchSidebarState();
    syncWorkbenchNav();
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
      renderWorkbenchHeader('已选 1 项', '', '', null, 0);
    }
  }
  updateLocalSearchSidebarState();
  syncWorkbenchNav();
}

function updateLocalSearchSidebarState() {
  const cardId = normalizeCardId(state.selectedCardId);
  const isRoot = !!cardId && String(state.localSearchRootId || '') === cardId;
  const button = dom.selectedCardInfo?.querySelector?.('[data-inspector-action="local-search"]');
  if (button && button.disabled !== isRoot) {
    button.disabled = isRoot;
    button.title = isRoot ? '当前已在以此卡为根的局部搜索中' : '以此卡为根，只搜索它的子孙卡片';
    const label = button.querySelector('span');
    if (label) label.textContent = isRoot ? '已是搜索根' : '局部搜索';
  }
  syncBottomDock();
}

// 上一张 / 下一张沿当前搜索结果顺序切换；钻取到结果外的卡片时，以最近一次结果位置为锚点。
let workbenchResultAnchor = -1;

function getWorkbenchResultIndex(cardId) {
  const id = normalizeCardId(cardId);
  const list = Array.isArray(state.filteredCards) ? state.filteredCards : [];
  if (!id || !list.length) return -1;
  return list.findIndex((item) => normalizeCardId(item && item.id) === id);
}

function getWorkbenchStepTarget(delta) {
  const list = Array.isArray(state.filteredCards) ? state.filteredCards : [];
  if (!list.length) return null;
  const index = getWorkbenchResultIndex(state.selectedCardId);
  let nextIndex;
  if (index >= 0) {
    nextIndex = index + delta;
  } else if (workbenchResultAnchor >= 0) {
    nextIndex = delta > 0 ? workbenchResultAnchor + 1 : workbenchResultAnchor;
  } else {
    nextIndex = delta > 0 ? 0 : list.length - 1;
  }
  nextIndex = Math.max(0, Math.min(list.length - 1, nextIndex));
  if (index >= 0 && nextIndex === index) return null;
  const nextId = normalizeCardId(list[nextIndex] && list[nextIndex].id);
  return nextId && nextId !== state.selectedCardId ? nextId : null;
}

function syncBottomDock() {
  const dock = dom.bottomDock || getWorkbenchElement('bottomDock');
  if (!dock) return;
  const cardId = normalizeCardId(state.selectedCardId);
  if (!cardId) {
    dock.hidden = true;
    dock.style?.removeProperty?.('--selected-card-color');
    return;
  }
  dock.hidden = false;
  const selected = (typeof getCardById === 'function' ? getCardById(cardId) : null)
    || (typeof getAIRecommendationById === 'function' ? getAIRecommendationById(cardId) : null);
  const color = selected && typeof resolveTypeColor === 'function' ? resolveTypeColor(selected) : '';
  if (color) {
    dock.style?.setProperty?.('--selected-card-color', color);
  } else {
    dock.style?.removeProperty?.('--selected-card-color');
  }
  const parsed = selected ? parseCardDisplay(selected) : null;
  const displayTitle = selected
    ? (parsed?.primaryTitle || normalizeUntitledCardPreviewText(selected) || selected.title || '(无标题)')
    : '已选 1 项';
  const typeText = selected
    ? (selected.type === '归类' && selected.classificationSubtype
      ? `${selected.type}·${selected.classificationSubtype}`
      : (selected.type || '卡片'))
    : '';

  const typeEl = dom.dockCardType || getWorkbenchElement('dockCardType');
  if (typeEl) {
    typeEl.textContent = typeText;
    typeEl.hidden = !typeText;
  }
  const titleEl = dom.dockCardTitle || getWorkbenchElement('dockCardTitle');
  if (titleEl) {
    titleEl.textContent = displayTitle;
  }
  const titleBtn = getWorkbenchElement('dockTitleBtn');
  if (titleBtn) {
    titleBtn.title = parsed?.fullTitle
      ? `展开目标卡片脉络详情：${parsed.fullTitle}`
      : `展开目标卡片脉络详情：${displayTitle}`;
  }

  const total = Array.isArray(state.filteredCards) ? state.filteredCards.length : 0;
  const index = getWorkbenchResultIndex(cardId);
  const stepper = getWorkbenchElement('dockStepper');
  if (stepper) stepper.hidden = total === 0;
  const posEl = dom.dockPosition || getWorkbenchElement('dockPosition');
  if (posEl) {
    posEl.textContent = !total ? '0/0' : (index >= 0 ? `${index + 1}/${total}` : `—/${total}`);
  }
  const prevBtn = dom.dockPrevBtn || getWorkbenchElement('dockPrevBtn');
  if (prevBtn) prevBtn.disabled = !getWorkbenchStepTarget(-1);
  const nextBtn = dom.dockNextBtn || getWorkbenchElement('dockNextBtn');
  if (nextBtn) nextBtn.disabled = !getWorkbenchStepTarget(1);

  const localBtn = dock.querySelector?.('[data-dock-action="local-search"]');
  if (localBtn) {
    const isRoot = String(state.localSearchRootId || '') === cardId;
    const existsInIndex = !!(typeof getCardById === 'function' && getCardById(cardId));
    localBtn.disabled = isRoot || !existsInIndex;
    localBtn.classList?.toggle?.('is-active', isRoot);
    localBtn.title = isRoot ? '当前已在以此卡为根的局部搜索中' : '以此卡为根局部搜索子孙卡片';
    const span = localBtn.querySelector?.('span');
    if (span) span.textContent = isRoot ? '已限定' : '子树';
  }
}

function syncWorkbenchNav() {
  const position = getWorkbenchElement('workbenchPosition');
  const prev = getWorkbenchElement('workbenchPrevBtn');
  const next = getWorkbenchElement('workbenchNextBtn');
  const total = Array.isArray(state.filteredCards) ? state.filteredCards.length : 0;
  const index = getWorkbenchResultIndex(state.selectedCardId);
  if (index >= 0) workbenchResultAnchor = index;
  if (workbenchResultAnchor >= total) workbenchResultAnchor = total - 1;
  if (position && prev && next) {
    position.textContent = !state.selectedCardId || !total
      ? `${total ? '—' : 0}/${total}`
      : index >= 0 ? `${index + 1}/${total}` : `外·${total}`;
    position.title = index >= 0 || !state.selectedCardId ? '' : '当前卡片不在搜索结果中；上一张返回原结果位置';
    prev.disabled = !getWorkbenchStepTarget(-1);
    next.disabled = !getWorkbenchStepTarget(1);
    getWorkbenchElement('workbenchNav')?.toggleAttribute('hidden', total === 0);
  }
  syncBottomDock();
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
