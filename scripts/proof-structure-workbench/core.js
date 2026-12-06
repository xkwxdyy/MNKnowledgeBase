(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ProofStructureCore = api;
})(typeof window !== 'undefined' ? window : globalThis, function() {
  'use strict';

  const hierarchyTypes = ['goal', 'level1', 'level2', 'level3', 'level4', 'level5'];
  const semanticTypes = ['method', 'idea', 'key', 'question', 'alert', 'danger', 'case', 'step', 'check', 'sketch', 'remark'];
  const knownHtmlMDTypes = new Set(hierarchyTypes.concat(semanticTypes));
  const structuralTypes = new Set(hierarchyTypes.concat(['step']));
  function parseLevelNumber(type) {
    const match = text(type).trim().match(/^level([1-9]\d*)$/);
    const rank = match ? Number(match[1]) : NaN;
    return Number.isSafeInteger(rank) ? rank : null;
  }
  function isHierarchyType(type) {
    return type === 'goal' || parseLevelNumber(type) !== null;
  }
  function isStructuralType(type) {
    return isHierarchyType(type) || type === 'step';
  }
  function isKnownHtmlMDType(type) {
    return knownHtmlMDTypes.has(type) || parseLevelNumber(type) !== null;
  }
  const typeIcons = {
    root: '▣', goal: '◎', level1: '1', level2: '2', level3: '3', level4: '4', level5: '5',
    method: 'M', idea: 'I', key: 'K', question: '?', alert: '!', danger: '!!', case: 'C', step: 'S',
    check: '✓', sketch: 'P', remark: 'R', textComment: 'T', markdownComment: 'T',
    mergedTextComment: '▤', mergedMarkdownComment: '▤', mergedImageComment: '▧', mergedImageCommentWithDrawing: '▧',
    linkComment: '↗', drawingComment: '✎', imageComment: '▧',
    imageCommentWithDrawing: '▧', audioComment: '▶', blankTextComment: '∅', unknown: '?',
  };

  function text(value) {
    return value === undefined || value === null ? '' : String(value);
  }

  function stripHtml(value) {
    return text(value)
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&(?:nbsp|#160);/gi, ' ')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&amp;/gi, '&')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function cleanHtmlMDContent(value) {
    // Preserve paragraphs, Markdown and TeX in the reading body. Only the
    // navigation title is flattened; flattening here used to destroy proofs.
    let content = text(value).trim();
    ['❗❗❗', '🚩', '▸', '▪', '•', '·', '🔑', '⚠️', '📝', '🎯', '❓', '💡', '✨', '🔍', '✏️', '📋', '👣']
      .forEach((prefix) => {
        if (content.startsWith(prefix)) content = content.slice(prefix.length).trim();
      });
    ['思路：', '方法：', 'CHECK: ', 'CHECK', 'SKETCH: ', 'SKETCH'].forEach((prefix) => {
      if (content.startsWith(prefix)) content = content.slice(prefix.length).trim();
    });
    return content;
  }

  function parseHtmlMD(comment) {
    if (!comment) return null;
    // A quoted span in a plain text comment or a PDF excerpt is proof content.
    // Only a native Markdown text comment can encode a historical card heading.
    if ((comment.originalType && comment.originalType !== 'TextNote') ||
        comment.markdown === false ||
        (comment.detailedType === 'textComment' && !comment.markdown)) return null;
    const raw = text(comment.text).trim().replace(/^-\s+/, '');
    const match = raw.match(/^<span\s+[^>]*id=["']([^"']*)["'][^>]*>([\s\S]*?)<\/span>$/i);
    if (/^<span\b/i.test(raw) && !match) return null;
    const explicitType = text(comment.htmlMarkdownType).trim();
    if (explicitType) {
      return {
        type: explicitType,
        content: cleanHtmlMDContent(match && match[1].trim() === explicitType
          ? match[2] : (comment.htmlMarkdownContent || comment.text)),
        known: isKnownHtmlMDType(explicitType),
      };
    }
    if (!match) return null;
    const type = text(match[1]).trim();
    return { type, content: cleanHtmlMDContent(match[2]), known: isKnownHtmlMDType(type) };
  }

  function describeComment(comment) {
    const source = comment || {};
    const htmlMD = parseHtmlMD(source);
    const detailedType = text(source.detailedType || source.type || 'unknownComment');
    const htmlMDLevelNum = htmlMD ? parseLevelNumber(htmlMD.type) : null;
    const item = {
      id: `comment-${Number(source.index)}`,
      sourceIndex: Number(source.index),
      originalType: text(source.originalType),
      detailedType,
      htmlMDType: htmlMD ? htmlMD.type : '',
      rawText: text(source.text || source.htmlText),
      body: htmlMD ? htmlMD.content : text(source.htmlText || source.text),
      markdown: !!source.markdown || /[Mm]arkdownComment/.test(detailedType) || !!htmlMD,
      imageBase64: text(source.imageBase64),
      imageMimeType: text(source.imageMimeType || 'image/jpeg'),
      drawingPreviewDataURI: text(source.drawingPreviewDataURI),
      drawingPreviewPending: source.drawingPreviewPending === true,
      drawingPreviewError: text(source.drawingPreviewError),
      linkedNoteId: text(source.linkedNoteId),
      linkedNoteTitle: text(source.linkedNoteTitle),
      title: '',
      preview: '',
      icon: (htmlMD && typeIcons[htmlMD.type]) || (htmlMDLevelNum !== null ? String(htmlMDLevelNum) : '') || typeIcons[detailedType] || typeIcons.unknown,
      role: 'content',
      decision: 'content',
      reason: '按原始顺序归入最近的 step；没有 step 时归入最近的 level。',
      diagnostics: [],
    };

    if (htmlMD && htmlMD.known) {
      item.title = stripHtml(htmlMD.content) || `${htmlMD.type}（空内容）`;
      item.preview = `HtmlMD · ${htmlMD.type}`;
      if (isHierarchyType(htmlMD.type)) {
        item.role = htmlMD.type === 'goal' ? 'goal' : 'level';
        item.decision = 'structured';
        item.reason = htmlMD.type === 'goal'
          ? 'goal 位于 level1 之上，作为当前字段的总目标。'
          : `${htmlMD.type} 的数字决定树深度；父节点取最近的更浅 level。`;
      } else if (htmlMD.type === 'step') {
        item.role = 'step';
        item.decision = 'structured';
        item.reason = 'step 是当前 level 的直接子节点；连续 step 互为同级。';
      } else {
        item.role = 'semantic';
        item.reason = '该 HtmlMD 类型提供内容语义，但不改变 level / step 树结构。';
      }
      return item;
    }

    if (htmlMD && !htmlMD.known) {
      item.title = stripHtml(htmlMD.content) || '未识别 HtmlMD';
      item.preview = `未知 span id="${htmlMD.type || '(空)'}"`;
      item.role = 'unknown-htmlmd';
      item.decision = 'degraded';
      item.reason = '形态像 HtmlMD，但类型未注册；只作为最近结构节点的内容。';
      item.diagnostics.push('UNKNOWN_HTMLMD_TYPE');
      return item;
    }

    const titles = {
      textComment: stripHtml(source.text) || '普通文本',
      markdownComment: stripHtml(source.text) || 'Markdown 文本',
      mergedTextComment: stripHtml(source.text) || '合并文本摘录',
      mergedMarkdownComment: stripHtml(source.text) || '合并 Markdown 摘录',
      mergedImageComment: '图片摘录',
      mergedImageCommentWithDrawing: '图片摘录与手写',
      linkComment: source.linkedNoteTitle || '卡片链接',
      drawingComment: '纯手写评论',
      imageComment: '图片评论',
      imageCommentWithDrawing: '图片 + 手写评论',
      audioComment: '音频评论',
      blankTextComment: '空白评论',
    };
    item.title = text(titles[detailedType] || stripHtml(source.text) || detailedType || '未知评论');
    item.preview = detailedType;
    if (detailedType === 'linkComment') {
      item.role = 'reference';
      item.reason = '链接保留目标卡与回源能力，并归入最近结构节点。';
    } else if (source.imageBase64 || source.drawingHash || source.drawingPreviewDataURI ||
      ['drawingComment', 'imageComment', 'imageCommentWithDrawing', 'mergedImageComment', 'mergedImageCommentWithDrawing'].includes(detailedType)) {
      item.role = 'media';
      item.reason = '手写或图片保持媒体身份，并归入最近结构节点。';
    } else if (detailedType === 'audioComment') {
      item.role = 'media';
      item.decision = 'degraded';
      item.reason = '只保留音频身份，不伪造转写或结构。';
      item.diagnostics.push('AUDIO_TEXT_UNAVAILABLE');
    } else if (!stripHtml(source.text || source.htmlText)) {
      item.role = 'blank';
      item.decision = 'ignored';
      item.reason = '空白评论保留索引用于审计，但不产生结构节点。';
      item.diagnostics.push('BLANK_COMMENT');
    }
    return item;
  }

  function makeRoot(payload, items) {
    const field = payload.field || {};
    return {
      id: 'proof-root',
      sourceIndex: Number(field.index),
      originalType: 'HtmlNote',
      detailedType: 'HtmlComment',
      htmlMDType: '',
      rawText: text(field.text),
      title: text(field.name || '证明'),
      preview: `${items.length} 条字段内容`,
      icon: typeIcons.root,
      role: 'root',
      decision: 'boundary',
      reason: '字段头只划定范围；树结构来自字段内的 goal、level 与 step。',
      diagnostics: [],
      evidence: [],
      children: [],
    };
  }

  function buildProofTree(payload, items) {
    const root = makeRoot(payload, items);
    const levelStack = [];
    let currentGoal = null;
    let currentLevel = null;
    let currentStep = null;

    items.forEach((item) => {
      if (item.htmlMDType === 'goal') {
        const node = Object.assign({}, item, { evidence: [], children: [] });
        root.children.push(node);
        currentGoal = node;
        currentLevel = null;
        currentStep = null;
        levelStack.length = 0;
        return;
      }
      const levelRank = parseLevelNumber(item.htmlMDType);
      if (levelRank !== null) {
        const rank = levelRank;
        while (levelStack.length && levelStack[levelStack.length - 1].rank >= rank) levelStack.pop();
        const parent = levelStack[levelStack.length - 1] || currentGoal || root;
        const node = Object.assign({}, item, { rank, evidence: [], children: [] });
        if (rank > 1 && parent.rank !== rank - 1) {
          node.diagnostics.push('LEVEL_GAP');
          node.reason += ' 检测到跳级，已挂到最近可用祖先。';
        }
        parent.children.push(node);
        levelStack.push(node);
        currentLevel = node;
        currentStep = null;
        return;
      }
      if (item.htmlMDType === 'step') {
        const parent = currentLevel || currentGoal || root;
        const node = Object.assign({}, item, { evidence: [], children: [] });
        if (!currentLevel) {
          node.diagnostics.push('STEP_WITHOUT_LEVEL');
          node.reason += ' 当前没有 level，因此降级挂在字段根节点。';
        }
        parent.children.push(node);
        currentStep = node;
        return;
      }
      (currentStep || currentLevel || currentGoal || root).evidence.push(item);
    });
    return root;
  }

  function flatten(tree, parent, depth, result) {
    const output = result || [];
    const level = Number(depth || 0);
    if (!tree) return output;
    output.push({ node: tree, parent: parent || null, depth: level });
    (tree.children || []).forEach((child) => flatten(child, tree, level + 1, output));
    return output;
  }

  // Both the native restore command and the WebView consume this projection.
  // Only the native reader can verify a stored record against current comments.
  function project(payload = {}) {
    const raw = new Map((payload.comments || []).map(c => [c.index, c]));
    const groups = payload.proofGroups || [];
    const markers = new Set(payload.proofMarkerIndices || []);
    const blocked = new Set(payload.proofBlockedIndices || []);
    const claimed = new Set();
    const warnings = Array.from(payload.proofWarnings || []);
    const nodes = [];
    const consume = new Set();
    const items = [];
    const positions = new Map();
    const rootOrder = new Map();
    const groupKeys = new Map();
    const tree = makeRoot(payload, Array.from(raw.values()));
    function emit(item, position) {
      items.push(item);
      positions.set(item.id, position);
    }
    // Encode only field-local identifiers for DOM attributes. Keep them stable
    // when an earlier batch is removed during an open reading session.
    function safeId(value) {
      return encodeURIComponent(String(value)).replace(/[!'()*~.-]/g, c => '%' + c.charCodeAt(0).toString(16));
    }
    groups.forEach(group => {
      if (Number.isInteger(group.markerIndex) && group.markerIndex >= 0) markers.add(group.markerIndex);
      group.consumeIndices.forEach(index => claimed.add(index));
      const records = new Map();
      const first = group.consumeIndices.reduce((min, value) => Math.min(min, value), Infinity);
      group.nodes.forEach(node => {
        const hasHeading = Number.isInteger(node.headingIndex) && raw.has(node.headingIndex);
        const title = text(node.title);
        const heading = describeComment(hasHeading ? raw.get(node.headingIndex) : {});
        Object.assign(heading, {
          id: 'card-' + safeId(group.key) + '-' + safeId(node.id), sourceIndex: hasHeading ? node.headingIndex : -1,
          body: title, title: title || '无标题步骤', role: 'level', icon: '▸',
          markdown: true, decision: 'structured', diagnostics: [], evidence: [], children: [],
        });
        records.set(node.id, { node, heading, position: hasHeading ? node.headingIndex : Infinity });
      });
      // Explicit sibling order is authoritative, even if content has been moved.
      const ordered = Array.from(records.values()).sort((a, b) => a.node.order - b.node.order);
      const roots = [];
      for (const record of ordered) {
        const parent = records.get(record.node.parentId);
        (parent ? parent.heading.children : roots).push(record.heading);
      }
      const byHeading = new Map(Array.from(records.values(), r => [r.heading, r]));
      function visit(heading, parentId) {
        const record = byHeading.get(heading);
        const node = record.node;
        nodes.push(Object.assign({}, node, { id: heading.id, parentId }));
        groupKeys.set(heading.id,group.key);
        const children = [];
        node.contents.forEach((part, i) => {
          const item = describeComment(raw.get(part.index));
          if (typeof part.text === 'string') {
            Object.assign(item, { body: part.text, rawText: part.text, title: stripHtml(part.text),
              markdown: !!part.markdown, htmlMDType: '', role: 'content' });
          }
          item.id = heading.id + '-body-' + i;
          heading.evidence.push(item);
          children.push([item, part.index]);
          record.position = Math.min(record.position, part.index);
        });
        // Put a synthetic heading before its first paragraph in full-text reading order.
        emit(heading, record.position);
        for (const [item, position] of children) emit(item, position);
        for (const child of heading.children) record.position = Math.min(record.position, visit(child, heading.id));
        if (!Number.isFinite(record.position)) record.position = Number.isFinite(first) ? first : group.markerIndex;
        positions.set(heading.id, record.position);
        return record.position;
      }
      for (const root of roots) {
        tree.children.push(root);
        rootOrder.set(root.id, Number.isFinite(first) ? first : group.markerIndex);
        visit(root, null);
      }
      group.consumeIndices.forEach(i => consume.add(i));
      if (group.markerIndex >= 0) consume.add(group.markerIndex);
    });

    if (nodes.length) {
      const entries = flatten(tree);
      try {
        const order = typeof KnowledgeBaseProofOrder !== 'undefined' ? KnowledgeBaseProofOrder : require('../../KnowledgeBaseProofOrder');
        const resolved = order.resolve(nodes, groupKeys, payload.proofRootChildIds);
        const ordered = resolved.nodes;
        warnings.push(...resolved.warnings);
        const isBlocked = n => resolved.blocked.has(groupKeys.get(n.id));
        for (const group of groups) if (resolved.blocked.has(group.key)) {
          consume.delete(group.markerIndex);
          group.consumeIndices.forEach(i=>consume.delete(i));
        }
        const headings = new Map(entries.map(entry => [entry.node.id,entry.node]));
        const blockedRoots = tree.children.filter(isBlocked);
        const slots = tree.children.filter(n=>!isBlocked(n)).map(n=>rootOrder.get(n.id)).sort((a,b)=>a-b);
        entries.forEach(entry=>{
          if (!isBlocked(entry.node)) entry.node.children = [];
          else {
            entry.node.diagnostics.push('CONFLICTING_PROOF_ORDER');
            entry.node.reason = '证明的多次合并记录之间存在冲突，该分支仅供阅读。';
          }
        });
        tree.children.push(...blockedRoots);
        let rootIndex=0;
        for (const node of ordered) {
          const heading = headings.get(node.id);
          const parent = node.parentId === null ? tree : headings.get(node.parentId);
          parent.children.push(heading);
          if (parent === tree) rootOrder.set(node.id,slots[rootIndex++]);
        }
        nodes.length=0;
        for (const node of ordered) nodes.push(node);
      } catch (error) {
        warnings.push(String(error.message || error) + '。请核对原字段。');
        for (const entry of entries) if (entry.parent) {
          entry.node.diagnostics.push('CONFLICTING_PROOF_ORDER');
          entry.node.reason = warnings[warnings.length - 1];
        }
        nodes.length=0;
        consume.clear();
      }
    }

    // A recorded batch forms a hard boundary for any older, hand-authored spans.
    // Root text adjacent to a recorded batch stays in the source note on restore.
    let run = [];
    function flushLegacy() {
      if (!run.length) return;
      const legacy = buildProofTree(payload, run);
      for (const item of run) emit(item, item.sourceIndex);
      tree.evidence.push(...legacy.evidence);
      tree.children.push(...legacy.children);
      if (!groups.length && !markers.size && !blocked.size) {
        function addLegacy(node, parentId, order) {
          if (node.diagnostics.includes('LEVEL_GAP')) {
            warnings.push('第 ' + node.sourceIndex + ' 条评论的层级有跳跃，该分支将保留在字段。');
            return;
          }
          // An unrecognised heading may start another historical card. Its
          // following paragraphs have no verified owner until the next heading.
          const boundary = node.evidence.findIndex(item => item.role === 'unknown-htmlmd');
          const evidence = boundary < 0 ? node.evidence : node.evidence.slice(0, boundary);
          if (boundary >= 0) warnings.push('第 ' + node.evidence[boundary].sourceIndex + ' 条评论的标记无法识别，该标记及其后归属不明的内容将保留在字段。');
          const contents = evidence.map(item => ({ index: item.sourceIndex }));
          nodes.push({ id: node.id, parentId, title: node.body, order, contents });
          consume.add(node.sourceIndex);
          contents.forEach(part => consume.add(part.index));
          node.children.forEach((child, i) => addLegacy(child, node.id, i));
        }
        legacy.children.forEach((node, i) => addLegacy(node, null, i));
      }
      run = [];
    }
    for (const [index, comment] of raw) {
      if (markers.has(index) || claimed.has(index)) { flushLegacy(); continue; }
      const item = describeComment(comment);
      if (blocked.has(index)) {
        flushLegacy();
        item.decision = 'degraded';
        item.reason = '结构记录与当前字段无法对应，此段保留原文。';
        item.diagnostics.push('STALE_PROOF_RECORD');
        tree.evidence.push(item);
        emit(item, index);
      } else run.push(item);
    }
    flushLegacy();
    const positionAtRoot = node => rootOrder.has(node.id) ? rootOrder.get(node.id) : positions.get(node.id);
    tree.children.sort((a, b) => positionAtRoot(a) - positionAtRoot(b));
    items.sort((a,b) => positions.get(a.id) - positions.get(b.id));
    const itemById = new Map(items.map(item => [item.id, item]));
    const entries = flatten(tree);
    entries.forEach(({ node, parent, depth }) => {
      if (parent) Object.assign(itemById.get(node.id), { parentId: parent.id, depth, diagnostics: node.diagnostics });
      node.evidence.forEach(item => Object.assign(item, { parentId: node.id, depth: depth + 1 }));
    });
    return {
      parsed: { items, tree, structuralCount: entries.length - 1,
        contentCount: items.filter(item => item.decision !== 'ignored').length - entries.length + 1,
        diagnosticCount: items.reduce((sum, item) => sum + item.diagnostics.length, 0) },
      plan: { nodes, consumeIndices: Array.from(consume).sort((a,b) => a-b), warnings },
    };
  }

  function parsePayload(payload) { return project(payload).parsed; }
  function restorePlan(payload) { return project(payload).plan; }

  return {
    hierarchyTypes,
    structuralTypes,
    typeIcons,
    stripHtml,
    parseHtmlMD,
    describeComment,
    buildProofTree,
    flatten,
    parsePayload,
    isStructuralType,
    restorePlan,
  };
});
