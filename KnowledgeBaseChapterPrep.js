/* Scoped chapter reading preparation: $slot shell creation, local cleanups, and MNPinner pinExport backfill.
 * Zero full-notebook snapshot or inventory export; inspects only explicitly referenced existing cards. */
var KnowledgeBaseChapterPrep = (function () {
  'use strict';
  const Core = KnowledgeBasePlanCore, Runtime = KnowledgeBasePlanRuntime, T = KnowledgeBaseTemplate;
  const clone = value => JSON.parse(Core.canonical(value)), same = Core.same;
  const SOURCES = ['main', 'intermediate', 'history-card', 'literature-classification'];
  const LEAF_ROLES = ['定义', '命题', '例子', '反例', '思想方法', '问题'];
  const SLOT_PATTERN = /^\$slot:[A-Za-z0-9_-]{1,80}$/;
  const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
  let busy = false;

  // Notification calls stay outside the synchronous native undo transaction.
  function progressReporter() {
    let notificationId = '', closed = false;
    const invoke = async fn => {
      try { return await Promise.race([Promise.resolve().then(fn), MNUtil.delay(2).then(() => null)]); }
      catch (_) { return null; }
    };
    return {
      async stage(title, percent) {
        if (closed || typeof MNNotification === 'undefined') return;
        if (!notificationId && typeof MNNotification.progress === 'function') {
          const result = await invoke(() => MNNotification.progress('章节预备', title, percent, {
            autoCloseSeconds: 0, onManualClose() { closed = true; }
          }).then(value => {
            if (closed && value && value.id) MNNotification.removeNotification(value.id);
            return value;
          }));
          if (result && result.success && result.id) notificationId = result.id;
          else { closed = true; return; }
        } else if (notificationId && typeof MNNotification.setProgress === 'function') {
          await invoke(() => MNNotification.setProgress(notificationId, percent, { title: '章节预备', desc: title, forceUpdate: true }));
        }
        await MNUtil.delay(0.02);
      },
      async close() {
        closed = true;
        if (notificationId && typeof MNNotification !== 'undefined' && typeof MNNotification.removeNotification === 'function') {
          await invoke(() => MNNotification.removeNotification(notificationId));
        }
      }
    };
  }

  function handlePinnerReply(owner, sender) {
    try {
      const info = sender && sender.userInfo;
      if (!info || info.action !== 'importPinJSON' || !(owner._mnkbPinnerDeliveries instanceof Map)) return false;
      const token = text(info.requestId), pending = owner._mnkbPinnerDeliveries.get(token);
      if (!pending || pending.databaseFolder !== MNUtil.dbFolder || owner.window !== MNUtil.currentWindow) return false;
      const result = typeof info.resultJSON === 'string' ? JSON.parse(info.resultJSON) : info.result;
      if (!result || (result.requestId && result.requestId !== token) || (result.packageId && result.packageId !== pending.packageId)) return false;
      if (result.code === 'INACTIVE_WINDOW') return false;
      const status = result.ok === true && result.status === 'completed' ? 'complete'
        : result.status === 'cancelled' ? 'cancelled' : 'failed';
      pending.record.pinnerDelivery.status = status;
      pending.record.pinnerDelivery.targetNodeId = text(result.targetNodeId);
      pending.record.pinnerDelivery.imported = Number(result.imported) || 0;
      pending.record.pinnerDelivery.error = text(result.error || result.message || (result.errors && result.errors.join('; ')));
      Runtime.writeJSON(pending.path, pending.record);
      owner._mnkbPinnerDeliveries.delete(token);
      logPrep(status === 'failed' ? 'ERROR' : 'INFO', 'pinner.reply', 'Pinner 导入结果', { requestId: pending.record.requestId, status });
      return true;
    } catch (error) { logPrep('ERROR', 'pinner.reply', text(error.message || error)); return false; }
  }

  function need(value, message) { if (!value) throw Error(message); }
  function text(value) { return value === undefined || value === null ? '' : String(value); }
  function isPlainObject(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }

  function logPrep(level, stage, message, detail) {
    try {
      const normalizedLevel = String(level || 'INFO').trim().toUpperCase();
      const fullMessage = '[chapterPrep.' + stage + '] ' + String(message || '');
      if (typeof KnowledgeBaseUtils !== 'undefined' && KnowledgeBaseUtils && typeof KnowledgeBaseUtils.emitRuntimeLog === 'function') {
        KnowledgeBaseUtils.emitRuntimeLog(normalizedLevel, fullMessage, 'chapterPrep', detail);
        return;
      }
      if (typeof MNUtil !== 'undefined' && MNUtil && typeof MNUtil.log === 'function') {
        MNUtil.log({
          source: 'MN KnowledgeBase:chapterPrep',
          level: normalizedLevel,
          message: fullMessage,
          detail
        });
      }
    } catch (_) {}
  }

  function prepFail(code, stage, userHint, detail) {
    const err = new Error(code);
    err.code = code;
    err.stage = stage;
    err.userHint = userHint || '';
    err.detail = detail || {};
    err._mnkbLogged = true;
    logPrep('ERROR', stage, code + (userHint ? ' — ' + userHint : ''), err.detail);
    throw err;
  }

  function allowKeys(value, required, optional = []) {
    need(isPlainObject(value), 'chapter-prep-invalid-object');
    const allowed = new Set(required.concat(optional));
    for (const k of required) need(Object.prototype.hasOwnProperty.call(value, k), 'chapter-prep-missing-field:' + k);
    for (const k of Object.keys(value)) need(allowed.has(k), 'chapter-prep-unknown-field:' + k);
  }
  function checkId(value) { need(typeof value === 'string' && ID_PATTERN.test(value), 'chapter-prep-invalid-id:' + String(value)); return value; }
  function checkSlot(value) { need(typeof value === 'string' && SLOT_PATTERN.test(value), 'chapter-prep-invalid-slot:' + String(value)); return value; }
  function isSlot(value) { return typeof value === 'string' && value.startsWith('$slot:'); }
  function checkRef(value) { return isSlot(value) ? checkSlot(value) : checkId(value); }
  function checkText(value, maxLen = 10000) {
    need(typeof value === 'string' && value.length <= maxLen && !/[\uD800-\uDFFF]/u.test(value) && !value.includes('\u0000'), 'chapter-prep-invalid-text');
    return value;
  }
  function normalizeSpaces(value) {
    const raw = String(value || '').replace(/\u00A0/g, ' ').trim();
    return T && typeof T.normalizeTitleSpaces === 'function' ? T.normalizeTitleSpaces(raw) : raw.replace(/\s+/g, ' ');
  }
  function cleanTitleText(value) {
    let str = String(value || '');
    if (!str) return '';
    if (typeof KnowledgeBaseIndexer !== 'undefined' && KnowledgeBaseIndexer) {
      try {
        if (typeof KnowledgeBaseIndexer.cleanHighlightMarkers === 'function') str = KnowledgeBaseIndexer.cleanHighlightMarkers(str);
        if (typeof KnowledgeBaseIndexer.decodeHtmlEntities === 'function') str = KnowledgeBaseIndexer.decodeHtmlEntities(str);
        return str;
      } catch (_) {}
    }
    return str
      .replace(/__HL_\d+_\d+__/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&amp;/gi, '&');
  }
  function canonicalTitle(value) {
    const cleaned = cleanTitleText(value);
    if (!cleaned) return '';
    const seen = new Set();
    const parts = [];
    for (const rawSeg of cleaned.split(/\s*[;；]\s*/)) {
      if (!rawSeg || /^\{\{.*\}\}$/.test(rawSeg.trim())) continue;
      const norm = normalizeSpaces(rawSeg);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      parts.push(norm);
    }
    return parts.join('; ');
  }
  function extractDisplayTitle(wrapped, rawTitle) {
    let candidate = '';
    try { candidate = text(wrapped && wrapped.title); } catch (_) { candidate = ''; }
    if (!candidate) candidate = text(rawTitle);
    return cleanTitleText(candidate);
  }
  function matchesTitle(card, expected, alternateExpected) {
    const checkOne = (expVal) => {
      if (expVal === undefined || expVal === null) return false;
      const exp = String(expVal);
      if (exp.trim() === '') {
        return card.rawTitle.trim() === '' || card.displayTitle.trim() === '' || card.canonicalTitle === '';
      }
      return card.rawTitle === exp || card.displayTitle === exp || card.canonicalTitle === canonicalTitle(exp);
    };
    return checkOne(expected) || (alternateExpected !== undefined && checkOne(alternateExpected));
  }
  function digest(value) {
    const serialized = Core.canonical(value);
    return typeof KnowledgeBasePlanDigest !== 'undefined' && KnowledgeBasePlanDigest && typeof KnowledgeBasePlanDigest.sha256 === 'function'
      ? KnowledgeBasePlanDigest.sha256(serialized)
      : MNUtil.sha256FromBase64(MNUtil.string2data(serialized).base64Encoding());
  }
  function epoch(owner) { return Number(owner._mnkbChapterPrepEpoch) || 0; }
  function invalidate(owner) { owner._mnkbChapterPrepEpoch = epoch(owner) + 1; }
  function context(owner, expected) {
    if (!owner || owner.window !== MNUtil.currentWindow || !MNUtil.currentNotebookId || !MNUtil.dbFolder) {
      prepFail('chapter-prep-context-unavailable', 'context', '当前窗口、学习集或数据库目录不可用', {
        hasOwner: !!owner,
        sameWindow: !!(owner && MNUtil && owner.window === MNUtil.currentWindow),
        currentNotebookId: text(MNUtil && MNUtil.currentNotebookId),
        hasDbFolder: !!(MNUtil && MNUtil.dbFolder)
      });
    }
    const value = { studySetId: String(MNUtil.currentNotebookId), databaseFolder: MNUtil.dbFolder };
    if (expected && !same(value, expected)) {
      prepFail('chapter-prep-context-changed', 'context', '学习集或数据库上下文已切换', { expected, actual: value });
    }
    return value;
  }
  function basePath(plan) { return Runtime.paths().directory + '/chapter-prep/' + plan.requestId; }

  function resolveCardIdentity(owner, requestedId, roleContext) {
    const binding = context(owner);
    const studySetId = binding.studySetId;
    const initialId = checkId(String(requestedId || '').trim());
    let currentId = initialId;
    const visited = new Set();
    const chain = [currentId];
    let raw = null;
    let wrapped = null;
    let initialRaw = null;

    while (true) {
      if (visited.has(currentId)) {
        prepFail('chapter-prep-group-cycle:' + initialId, 'resolveCard', '卡片合并组引用存在环路', {
          requestedId: initialId,
          cycleAt: currentId,
          chain,
          roleContext: roleContext || '',
          studySetId
        });
      }
      if (visited.size >= 16) {
        prepFail('chapter-prep-group-depth-exceeded:' + initialId, 'resolveCard', '卡片合并组嵌套层数超出上限', {
          requestedId: initialId,
          chain,
          roleContext: roleContext || '',
          studySetId
        });
      }
      visited.add(currentId);

      raw = MNUtil.getNoteById(currentId, false);
      wrapped = raw ? MNNote.new(raw, false) : null;
      if (!raw || !wrapped) {
        if (currentId === initialId) {
          prepFail('chapter-prep-card-not-found:' + initialId, 'inspectCard', '数据库中未找到该卡片，请确认是否在正确的知识库学习集中打开', {
            noteId: initialId,
            roleContext: roleContext || '',
            studySetId
          });
        }
        prepFail('chapter-prep-group-host-not-found:' + initialId, 'inspectCard', '该摘录指向的宿主卡片（Group ID）在数据库中不存在', {
          requestedId: initialId,
          missingGroupNoteId: currentId,
          chain,
          roleContext: roleContext || '',
          studySetId
        });
      }
      if (currentId === initialId) initialRaw = raw;

      const realGroupOwner = typeof wrapped.realGroupNoteIdForTopicId === 'function'
        ? wrapped
        : (raw && typeof raw.realGroupNoteIdForTopicId === 'function' ? raw : null);
      let realGroupId = '';
      if (realGroupOwner) {
        try {
          realGroupId = text(realGroupOwner.realGroupNoteIdForTopicId(studySetId)).trim();
        } catch (_) {
          realGroupId = '';
        }
      }
      const groupId = text(wrapped.groupNoteId !== undefined ? wrapped.groupNoteId : raw.groupNoteId).trim();

      let nextId = '';
      if (realGroupId && realGroupId !== currentId) nextId = realGroupId;
      else if (groupId && groupId !== currentId) nextId = groupId;

      if (!nextId) break;
      currentId = checkId(nextId);
      chain.push(currentId);
    }

    const actualNotebookId = text(wrapped.notebookId !== undefined ? wrapped.notebookId : raw.notebookId).trim();
    const rawTitle = text(raw.noteTitle !== undefined ? raw.noteTitle : wrapped.noteTitle);
    const displayTitle = extractDisplayTitle(wrapped, rawTitle);
    if (actualNotebookId !== studySetId) {
      prepFail('chapter-prep-card-outside-study-set:' + initialId, 'inspectCard', '目标卡片及其所属宿主卡片均不属于当前打开的学习集', {
        noteId: initialId,
        resolvedId: currentId,
        roleContext: roleContext || '',
        actualNotebookId,
        expectedStudySetId: studySetId,
        title: displayTitle || rawTitle
      });
    }

    let hasStaleGhostParent = false;
    let staleGhostParentId = null;
    if (currentId !== initialId && initialRaw) {
      const reqNotebook = text(initialRaw.notebookId).trim();
      const reqGroup = text(initialRaw.groupNoteId).trim();
      const reqParent = initialRaw.parentNote && text(initialRaw.parentNote.noteId).trim();
      if (reqNotebook === studySetId && reqGroup && reqParent) {
        hasStaleGhostParent = true;
        staleGhostParentId = reqParent;
      }
    }

    return {
      requestedId: initialId,
      resolvedId: currentId,
      wasGroupResolved: currentId !== initialId,
      chain,
      hasStaleGhostParent,
      staleGhostParentId,
      studySetId,
      raw,
      wrapped,
      rawTitle,
      displayTitle
    };
  }

  function buildCardSnapshot(res) {
    const { resolvedId, studySetId, raw, wrapped, rawTitle, displayTitle } = res;
    const originNoteId = text((wrapped.note && wrapped.note.originNoteId) || wrapped.originNoteId || raw.originNoteId);
    let originNotebookId = '';
    let originKind = 'none';
    let sameStudySetReference = false;
    if (originNoteId && originNoteId !== resolvedId) {
      const originRaw = MNUtil.getNoteById(originNoteId, false);
      originNotebookId = originRaw ? text(originRaw.notebookId) : '';
      if (originRaw && originNotebookId === studySetId) {
        originKind = 'same-study-set-reference';
        sameStudySetReference = true;
      } else if (originRaw) {
        originKind = 'document-excerpt';
      } else {
        originKind = 'external-unloaded-origin';
      }
    }
    const parentNode = wrapped.parentNote || raw.parentNote || null;
    const parentId = parentNode && text(parentNode.noteId) ? text(parentNode.noteId) : null;
    const parentTitle = parentNode ? text(parentNode.noteTitle || parentNode.title) : '';
    const children = Array.from(wrapped.childNotes || raw.childNotes || []).map(c => text(c && c.noteId)).filter(Boolean);
    return {
      id: resolvedId,
      parentId,
      parentTitle,
      children,
      title: displayTitle || rawTitle,
      rawTitle,
      displayTitle,
      canonicalTitle: canonicalTitle(displayTitle || rawTitle),
      originNoteId: originNoteId || null,
      originNotebookId: originNotebookId || null,
      originKind,
      sameStudySetReference,
      canParent: true,
      canMove: true,
      canRename: !sameStudySetReference
    };
  }

  function inspectCard(owner, noteId, roleContext) {
    return buildCardSnapshot(resolveCardIdentity(owner, noteId, roleContext));
  }

  function isRequiredKnowledgeContainerTitle(rawTitle) {
    const norm = canonicalTitle(rawTitle);
    return /^(?:【归类】\s*)?所需(?:知识|命题)$/.test(norm)
      || /^[“「『]所需(?:知识|命题)[”」』]\s*相关\s*(?:定义|命题|例子|反例|思想方法|问题)$/.test(norm);
  }

  function hasOnlyStructuralContainerComments(raw, wrapped) {
    if (raw && (text(raw.excerptText).trim() || raw.excerptPic)) return false;
    const comments = T && typeof T.getSafeComments === 'function'
      ? T.getSafeComments(wrapped, false)
      : (Array.isArray(raw && raw.comments) ? raw.comments : []);
    for (const c of comments) {
      if (!c) continue;
      if (c.paint || c.drawing || c.q_hpic) return false;
      const cType = String(c.type || '');
      if (cType === 'HtmlNote' || cType === 'htmlComment') continue;
      if (T && typeof T.getStandaloneNoteLinkInfoFromComment === 'function') {
        try { if (T.getStandaloneNoteLinkInfoFromComment(c)) continue; } catch (_) {}
      }
      const rawTxt = text(c.text || c.q_htext).trim();
      if (!rawTxt) continue;
      if (/^(?:\[[^\]]*\]\()?marginnote\d*app:\/\/note\/[A-Za-z0-9_-]+\)?$/.test(rawTxt)) continue;
      return false;
    }
    return true;
  }

  function collectExplicitPlanIds(plan) {
    const ids = new Set();
    for (const cls of plan.newClassifications) {
      if (!isSlot(cls.parentId)) ids.add(cls.parentId);
    }
    for (const leaf of plan.newLeafShells) {
      if (!isSlot(leaf.parentId)) ids.add(leaf.parentId);
      for (const link of leaf.links || []) {
        if (!isSlot(link.targetId)) ids.add(link.targetId);
      }
    }
    for (const op of plan.scopedCleanups) {
      ids.add(op.noteId);
      if (op.targetParentId !== undefined && !isSlot(op.targetParentId)) ids.add(op.targetParentId);
    }
    if (plan.pinPlan) {
      for (const item of plan.pinPlan.items) {
        if (item.type === 'card' && !isSlot(item.cardRef)) ids.add(item.cardRef);
      }
    }
    return ids;
  }

  function formatPinDisplayTitle(pinItem, resolvedCardTitle, role) {
    let custom = pinItem && typeof pinItem.pinTitle === 'string' ? pinItem.pinTitle.trim() : '';
    if (pinItem && pinItem.stripLeadingSequence !== false && custom) {
      custom = custom.replace(/^\s*\d{1,3}\s*(?:[、.．)）｜|]|-\s+)/, '').trim();
    }
    if (custom) return custom;
    const full = String(resolvedCardTitle || '').trim();
    if (!full) return '未命名卡片';
    const leafMatch = full.match(/^【([^】]+?)(?:\s*>>\s*[^】]*)?】(.*)$/);
    if (leafMatch) {
      const detectedRole = role || leafMatch[1].trim();
      let body = String(leafMatch[2] || '').trim();
      if (detectedRole === '定义' || body.startsWith(';')) {
        const aliases = body.replace(/^;\s*/, '').split(/\s*;\s*/).filter(Boolean);
        const primary = aliases[0] || body;
        const symbol = aliases[1] && aliases[1].length <= 18 && !/[A-Za-z]{4,}/.test(aliases[1]) && !primary.includes(aliases[1])
          ? ' ' + aliases[1]
          : '';
        return `【${detectedRole}】${primary}${symbol}`;
      }
      const semiParts = body.split(/\s*;\s*/);
      body = semiParts[0].trim();
      if (body.length > 84) body = body.slice(0, 83).trim() + '…';
      return `【${detectedRole}】${body}`;
    }
    return full.length > 88 ? full.slice(0, 87).trim() + '…' : full;
  }

  function topologicalSlots(declaredSlots) {
    const state = new Map();
    const ordered = [];
    function visit(slotId) {
      const st = state.get(slotId);
      if (st === 2) return;
      need(st !== 1, 'chapter-prep-slot-cycle:' + slotId);
      const spec = declaredSlots.get(slotId);
      need(spec, 'chapter-prep-parent-slot-missing:' + slotId);
      state.set(slotId, 1);
      if (isSlot(spec.parentId)) {
        need(declaredSlots.has(spec.parentId), 'chapter-prep-parent-slot-missing:' + spec.parentId);
        visit(spec.parentId);
      }
      state.set(slotId, 2);
      ordered.push(spec);
    }
    for (const slotId of declaredSlots.keys()) visit(slotId);
    return ordered;
  }

  function buildSlotSpecs(plan) {
    const map = new Map();
    for (const cls of plan.newClassifications) {
      map.set(cls.slotId, { slotId: cls.slotId, kind: '归类', role: '归类', parentId: cls.parentId, title: cls.title });
    }
    for (const leaf of plan.newLeafShells) {
      map.set(leaf.slotId, { slotId: leaf.slotId, kind: 'leaf', role: leaf.role, parentId: leaf.parentId, title: leaf.title });
    }
    return topologicalSlots(map);
  }

  function validate(plan) {
    try {
      Core.canonical(plan);
      allowKeys(plan, ['schema', 'requestId', 'indexSources', 'scopedCleanups', 'newClassifications', 'newLeafShells'], ['meta', 'pinPlan']);
      need(plan.schema === 'mnkb.chapter-prep.v1', 'chapter-prep-unsupported-schema');
      checkId(plan.requestId);
      if (plan.meta !== undefined) need(isPlainObject(plan.meta), 'chapter-prep-invalid-meta');
      need(Array.isArray(plan.indexSources) && new Set(plan.indexSources).size === plan.indexSources.length && plan.indexSources.every(s => SOURCES.includes(s)), 'chapter-prep-invalid-index-sources');
      need(Array.isArray(plan.scopedCleanups) && plan.scopedCleanups.length <= 80, 'chapter-prep-cleanup-limit');
      need(Array.isArray(plan.newClassifications) && plan.newClassifications.length <= 120, 'chapter-prep-classification-limit');
      need(Array.isArray(plan.newLeafShells) && plan.newLeafShells.length <= 200, 'chapter-prep-leaf-limit');

      const declaredSlots = new Map();
      const clsSlots = new Set();

      for (const cls of plan.newClassifications) {
        allowKeys(cls, ['slotId', 'parentId', 'title', 'classificationSubtype'], ['expectedParentTitle', 'reason']);
        checkSlot(cls.slotId);
        need(!declaredSlots.has(cls.slotId), 'chapter-prep-duplicate-slot:' + cls.slotId);
        need(LEAF_ROLES.includes(cls.classificationSubtype), 'chapter-prep-invalid-subtype:' + cls.classificationSubtype);
        checkText(cls.title);
        need(cls.title.trim().length > 0, 'chapter-prep-empty-title');
        if (T && typeof T.getNoteType === 'function' && T.types && T.types['归类']) {
          need(T.getNoteType({ noteTitle: cls.title, title: cls.title, colorIndex: T.types['归类'].colorIndex }, true, false) === '归类', 'chapter-prep-invalid-classification-title:' + cls.slotId);
        }
        checkRef(cls.parentId);
        if (!isSlot(cls.parentId) && cls.expectedParentTitle !== undefined) {
          checkText(cls.expectedParentTitle);
        }
        declaredSlots.set(cls.slotId, { slotId: cls.slotId, kind: '归类', role: '归类', parentId: cls.parentId, title: cls.title });
        clsSlots.add(cls.slotId);
      }

      for (const leaf of plan.newLeafShells) {
        allowKeys(leaf, ['slotId', 'role', 'parentId', 'title'], ['expectedParentTitle', 'links', 'sourceLocator', 'reason']);
        checkSlot(leaf.slotId);
        need(!declaredSlots.has(leaf.slotId), 'chapter-prep-duplicate-slot:' + leaf.slotId);
        need(LEAF_ROLES.includes(leaf.role), 'chapter-prep-invalid-leaf-role:' + leaf.role);
        checkText(leaf.title);
        need(leaf.title.trim().length > 0, 'chapter-prep-empty-title');
        if (T && typeof T.getNoteType === 'function' && T.types && T.types[leaf.role]) {
          need(T.getNoteType({ noteTitle: leaf.title, title: leaf.title, colorIndex: T.types[leaf.role].colorIndex }, true, false) === leaf.role, 'chapter-prep-invalid-leaf-title:' + leaf.slotId);
        }
        checkRef(leaf.parentId);
        if (!isSlot(leaf.parentId) && leaf.expectedParentTitle !== undefined) {
          checkText(leaf.expectedParentTitle);
        }
        if (leaf.links !== undefined) {
          need(Array.isArray(leaf.links) && leaf.links.length <= 40, 'chapter-prep-invalid-links');
          for (const link of leaf.links) {
            allowKeys(link, ['field', 'targetId'], ['label']);
            checkText(link.field, 200);
            checkRef(link.targetId);
            if (link.label !== undefined) checkText(link.label, 300);
          }
        }
        if (leaf.sourceLocator !== undefined) need(isPlainObject(leaf.sourceLocator), 'chapter-prep-invalid-locator');
        declaredSlots.set(leaf.slotId, { slotId: leaf.slotId, kind: 'leaf', role: leaf.role, parentId: leaf.parentId, title: leaf.title });
      }

      // Verify all $slot parent references exist and form a strict DAG (allowing 归类 -> 定义 -> 归类 -> 命题 interleaving)
      topologicalSlots(declaredSlots);

      for (const leaf of plan.newLeafShells) {
        for (const link of leaf.links || []) {
          if (isSlot(link.targetId)) need(declaredSlots.has(link.targetId), 'chapter-prep-link-slot-missing:' + link.targetId);
        }
      }

      const seenCleanup = new Set();
      for (const op of plan.scopedCleanups) {
        need(isPlainObject(op) && ['rename', 'move', 'move_and_rename', 'remove_empty_container'].includes(op.op), 'chapter-prep-invalid-cleanup-op');
        const req = ['op', 'noteId'];
        if (op.op === 'rename' || op.op === 'move_and_rename') req.push('newTitle');
        if (op.op === 'move' || op.op === 'move_and_rename') req.push('targetParentId');
        const optKeys = op.op === 'remove_empty_container'
          ? ['expectedTitle', 'expectedParentId', 'reason']
          : ['expectedTitle', 'expectedParentId', 'expectedTargetTitle', 'reason'];
        allowKeys(op, req, optKeys);
        checkId(op.noteId);
        if (op.expectedTitle !== undefined) checkText(op.expectedTitle);
        need(!seenCleanup.has(op.noteId), 'chapter-prep-duplicate-cleanup-card:' + op.noteId);
        seenCleanup.add(op.noteId);
        if (op.expectedParentId !== undefined && op.expectedParentId !== null) checkId(op.expectedParentId);
        if (op.newTitle !== undefined) { checkText(op.newTitle); need(op.newTitle.trim().length > 0, 'chapter-prep-empty-new-title'); }
        if (op.targetParentId !== undefined) {
          checkRef(op.targetParentId);
          if (isSlot(op.targetParentId)) {
            need(declaredSlots.has(op.targetParentId), 'chapter-prep-cleanup-target-slot-missing:' + op.targetParentId);
          } else {
            need(op.targetParentId !== op.noteId, 'chapter-prep-self-parent');
            if (op.expectedTargetTitle !== undefined) checkText(op.expectedTargetTitle);
          }
        }
      }

      if (plan.pinPlan !== undefined && plan.pinPlan !== null) {
        allowKeys(plan.pinPlan, ['packageId', 'folderDisplayName', 'groups', 'items'], ['targetNodeId', 'folderNodeId']);
        checkId(plan.pinPlan.packageId);
        checkText(plan.pinPlan.folderDisplayName, 400);
        need(plan.pinPlan.folderDisplayName.trim().length > 0, 'chapter-prep-empty-folder-name');
        if (plan.pinPlan.targetNodeId !== undefined && plan.pinPlan.targetNodeId !== '') checkText(plan.pinPlan.targetNodeId, 200);
        if (plan.pinPlan.folderNodeId !== undefined && plan.pinPlan.folderNodeId !== '') checkId(plan.pinPlan.folderNodeId);
        need(Array.isArray(plan.pinPlan.groups) && plan.pinPlan.groups.length <= 40, 'chapter-prep-invalid-groups');
        const groupIds = new Set();
        for (const grp of plan.pinPlan.groups) {
          allowKeys(grp, ['id', 'name'], ['parentGroupId', 'order']);
          checkId(grp.id);
          need(!groupIds.has(grp.id), 'chapter-prep-duplicate-group:' + grp.id);
          groupIds.add(grp.id);
          checkText(grp.name, 300);
          if (grp.parentGroupId !== undefined && grp.parentGroupId !== '') checkId(grp.parentGroupId);
        }
        for (const grp of plan.pinPlan.groups) {
          if (grp.parentGroupId) need(groupIds.has(grp.parentGroupId), 'chapter-prep-dangling-parent-group:' + grp.parentGroupId);
        }
        need(Array.isArray(plan.pinPlan.items) && plan.pinPlan.items.length > 0 && plan.pinPlan.items.length <= 300, 'chapter-prep-invalid-pin-items');
        const itemIds = new Set();
        for (const item of plan.pinPlan.items) {
          allowKeys(item, ['itemId', 'type'], ['cardRef', 'pinTitle', 'groupId', 'text', 'url', 'stripLeadingSequence', 'note']);
          checkId(item.itemId);
          need(!itemIds.has(item.itemId), 'chapter-prep-duplicate-pin-item:' + item.itemId);
          itemIds.add(item.itemId);
          need(['card', 'text', 'link'].includes(item.type), 'chapter-prep-unsupported-pin-type:' + item.type);
          if (item.groupId !== undefined && item.groupId !== '') need(groupIds.has(item.groupId), 'chapter-prep-unknown-pin-group:' + item.groupId);
          if (item.pinTitle !== undefined) checkText(item.pinTitle, 500);
          if (item.type === 'card') {
            need(item.cardRef !== undefined, 'chapter-prep-missing-cardRef:' + item.itemId);
            checkRef(item.cardRef);
            if (isSlot(item.cardRef)) need(declaredSlots.has(item.cardRef), 'chapter-prep-pin-slot-missing:' + item.cardRef);
          } else if (item.type === 'text') {
            checkText(item.text || '', 20000);
            need(String(item.text || '').trim().length > 0, 'chapter-prep-empty-text-pin:' + item.itemId);
          } else if (item.type === 'link') {
            checkText(item.url || '', 4000);
            need(String(item.url || '').trim().length > 0, 'chapter-prep-empty-link-pin:' + item.itemId);
          }
        }
      } else {
        need(plan.scopedCleanups.length + plan.newClassifications.length + plan.newLeafShells.length > 0, 'chapter-prep-empty-plan');
      }
      return plan;
    } catch (error) {
      if (error && !error._mnkbLogged) {
        error.code = String(error.message || error);
        error.stage = 'validate';
        error.detail = {
          requestId: isPlainObject(plan) ? text(plan.requestId) : '',
          schema: isPlainObject(plan) ? text(plan.schema) : ''
        };
        error._mnkbLogged = true;
        logPrep('ERROR', 'validate', error.code, error.detail);
      }
      throw error;
    }
  }

  function isCompletedReceiptLive(owner, plan, result) {
    const slotMap = isPlainObject(result.slotMap) ? result.slotMap : {};
    const createdList = Array.isArray(result.createdIds) ? result.createdIds.filter(Boolean) : [];
    const requiredIds = new Set([
      ...Object.values(slotMap).filter(Boolean),
      ...createdList
    ]);
    for (const noteId of requiredIds) {
      try {
        resolveCardIdentity(owner, noteId, 'verifyCompletedSlot');
      } catch (_) {
        return { live: false, reason: 'missing-slot-or-created-card', noteId };
      }
    }
    if (createdList.length === 0 && plan.scopedCleanups.length > 0) {
      const skippedSet = new Set(Array.isArray(result.skippedCleanupIds) ? result.skippedCleanupIds : []);
      const explicitPlanIds = collectExplicitPlanIds(plan);
      for (const op of plan.scopedCleanups) {
        if (skippedSet.has(op.noteId)) continue;
        if (op.op === 'remove_empty_container') {
          const remRaw = MNUtil.getNoteById(op.noteId, false);
          if (remRaw && remRaw.parentNote) return { live: false, reason: 'cleanup-container-still-attached', noteId: op.noteId };
          continue;
        }
        let res, card;
        try {
          res = resolveCardIdentity(owner, op.noteId, 'verifyCompletedReceipt');
          card = buildCardSnapshot(res);
        } catch (_) {
          return { live: false, reason: 'cleanup-card-unavailable', noteId: op.noteId };
        }
        if (res.wasGroupResolved && explicitPlanIds.has(card.id)) continue;
        if ((op.op === 'rename' || op.op === 'move_and_rename') && op.newTitle !== undefined && !matchesTitle(card, op.newTitle)) {
          return { live: false, reason: 'cleanup-rename-reverted-or-changed', noteId: card.id };
        }
        if ((op.op === 'move' || op.op === 'move_and_rename') && op.targetParentId !== undefined) {
          const rawExpectedParent = isSlot(op.targetParentId) ? slotMap[op.targetParentId] : op.targetParentId;
          if (!rawExpectedParent) return { live: false, reason: 'cleanup-move-reverted-or-changed', noteId: card.id };
          let expectedParentId = rawExpectedParent;
          try {
            expectedParentId = resolveCardIdentity(owner, rawExpectedParent, 'verifyCompletedTarget').resolvedId;
          } catch (_) {
            return { live: false, reason: 'cleanup-target-unavailable', noteId: rawExpectedParent };
          }
          if (res.wasGroupResolved && card.id === expectedParentId) continue;
          let actualParentId = card.parentId;
          if (actualParentId) {
            try { actualParentId = resolveCardIdentity(owner, actualParentId, 'verifyCompletedParent').resolvedId; } catch (_) {}
          }
          if (actualParentId !== expectedParentId) {
            return { live: false, reason: 'cleanup-move-reverted-or-changed', noteId: card.id };
          }
        }
      }
    }
    return { live: true };
  }

  function isFailedReceiptUndone(owner, plan, result) {
    try {
      for (const createdId of Array.isArray(result.createdIds) ? result.createdIds : []) {
        if (createdId && MNUtil.getNoteById(createdId, false)) return false;
      }
      const beforeRecord = Runtime.readJSON(basePath(plan) + '.before.json');
      if (!beforeRecord || !beforeRecord.prepared || !isPlainObject(beforeRecord.prepared.before)) return false;
      const beforeIds = Object.keys(beforeRecord.prepared.before);
      const currentSnapshot = captureSubset(owner, beforeIds);
      if (!same(currentSnapshot, beforeRecord.prepared.before)) return false;
      if (isPlainObject(beforeRecord.prepared.ghostParentBefore)) {
        for (const [ghostId, expectedParentId] of Object.entries(beforeRecord.prepared.ghostParentBefore)) {
          const gRaw = MNUtil.getNoteById(ghostId, false);
          const actualParentId = gRaw && gRaw.parentNote ? (text(gRaw.parentNote.noteId) || null) : null;
          if (actualParentId !== expectedParentId) return false;
        }
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function previous(owner, plan) {
    const path = basePath(plan);
    const result = Runtime.readJSON(path + '.json');
    if (!result) return null;
    if (result.schema === 'mnkb.chapter-prep-receipt.v1' && result.requestId === plan.requestId && result.status === 'failed' && !result.nativeAttempted) {
      logPrep('WARN', 'previous.retryAllowed', '上次执行未修改原生卡片即失败，允许重新执行', {
        requestId: plan.requestId,
        priorError: text(result.error)
      });
      return null;
    }
    const currentCtx = context(owner);
    if (result.schema !== 'mnkb.chapter-prep-receipt.v1' || result.requestId !== plan.requestId || result.planHash !== digest(plan) || !same(result.context, currentCtx)) {
      prepFail('chapter-prep-receipt-conflict', 'previous', '同 requestId 已存在不同计划哈希或不同学习集的回执', {
        requestId: plan.requestId,
        receiptStatus: text(result.status),
        samePlanHash: result.planHash === digest(plan),
        receiptContext: result.context || null,
        currentContext: currentCtx
      });
    }
    if (result.status !== 'complete') {
      if (isFailedReceiptUndone(owner, plan, result)) {
        try { Runtime.writeJSON(path + '.undone.json', Object.assign({}, result, { archivedReason: 'native-undo-verified' })); } catch (_) {}
        logPrep('INFO', 'previous.undoVerified', '检测到中断任务已完成原生撤销，允许重新执行', {
          requestId: plan.requestId,
          priorError: text(result.error)
        });
        return null;
      }
      prepFail('chapter-prep-prior-result-requires-inspection', 'previous', '上次执行在修改卡片中途中断，请先检查或执行原生撤销', {
        requestId: plan.requestId,
        status: text(result.status),
        error: text(result.error),
        requiresUndo: !!result.requiresUndo
      });
    }
    const liveCheck = isCompletedReceiptLive(owner, plan, result);
    if (!liveCheck.live) {
      try {
        Runtime.writeJSON(path + '.reverted.json', Object.assign({}, result, {
          archivedReason: liveCheck.reason,
          archivedNoteId: liveCheck.noteId || ''
        }));
      } catch (_) {}
      logPrep('WARN', 'previous.revertedOrDeleted', '已完成回执对应的卡片已被撤销或删除，自动转为幂等补建模式', {
        requestId: plan.requestId,
        reason: liveCheck.reason,
        noteId: liveCheck.noteId || ''
      });
      return null;
    }
    return result;
  }

  function buildPinExportPayload(plan, slotMap, existingCards, idMap, effectiveCleanups) {
    const pinPlan = plan.pinPlan;
    const folderNodeId = pinPlan.folderNodeId || ('prep_folder_' + plan.requestId.replace(/[^A-Za-z0-9_]/g, '_'));
    const panelGroups = pinPlan.groups.map((g, idx) => ({
      id: g.id,
      name: g.name,
      parentGroupId: g.parentGroupId || '',
      order: Number.isFinite(g.order) ? g.order : idx
    }));
    const cleanupTitles = new Map();
    if (Array.isArray(effectiveCleanups)) {
      for (const c of effectiveCleanups) {
        if (c && c.applyRename && c.newTitle) {
          cleanupTitles.set(c.cardId, c.newTitle);
          cleanupTitles.set(c.requestedId, c.newTitle);
        }
      }
    } else {
      for (const op of plan.scopedCleanups) {
        if (op.newTitle) {
          const canonId = idMap && idMap[op.noteId] ? idMap[op.noteId] : op.noteId;
          cleanupTitles.set(canonId, op.newTitle);
          cleanupTitles.set(op.noteId, op.newTitle);
        }
      }
    }
    const slotSpecs = new Map();
    for (const cls of plan.newClassifications) slotSpecs.set(cls.slotId, { role: '归类', title: cls.title });
    for (const leaf of plan.newLeafShells) slotSpecs.set(leaf.slotId, { role: leaf.role, title: leaf.title });

    const pins = pinPlan.items.map((item) => {
      const base = {
        itemId: item.itemId,
        type: item.type,
        sourceNodeId: folderNodeId
      };
      if (item.groupId) base.groupId = item.groupId;
      if (item.type === 'card') {
        const resolvedId = isSlot(item.cardRef)
          ? slotMap[item.cardRef]
          : ((idMap && idMap[item.cardRef]) || item.cardRef);
        need(resolvedId && !isSlot(resolvedId), 'chapter-prep-unresolved-slot:' + item.cardRef);
        const spec = isSlot(item.cardRef) ? slotSpecs.get(item.cardRef) : null;
        const cardObj = existingCards && (existingCards[resolvedId] || existingCards[item.cardRef]);
        const cardTitle = spec
          ? spec.title
          : (cleanupTitles.get(resolvedId) || cleanupTitles.get(item.cardRef) || (cardObj && cardObj.title) || '');
        base.noteId = resolvedId;
        base.title = formatPinDisplayTitle(item, cardTitle, spec ? spec.role : '');
      } else if (item.type === 'text') {
        base.title = item.pinTitle ? String(item.pinTitle).trim() : '阅读提示';
        base.text = item.text;
      } else if (item.type === 'link') {
        base.title = item.pinTitle ? String(item.pinTitle).trim() : item.url;
        base.url = item.url;
      }
      return base;
    });

    return {
      mnpinnerPayloadType: 'pinExport',
      version: '1.0',
      exportType: 'batch',
      importPlacement: 'current',
      packageId: pinPlan.packageId,
      rootNodeIds: [folderNodeId],
      nodeTree: {
        [folderNodeId]: {
          id: folderNodeId,
          displayName: pinPlan.folderDisplayName,
          parentId: '__root__',
          childIds: [],
          isLeaf: false,
          panelLayoutMode: 'mixed',
          panelGroups
        }
      },
      pins
    };
  }

  function deliverToPinner(plan, pinExportPayload, owner, record) {
    const jsonText = JSON.stringify(pinExportPayload, null, 2);
    let copied = false, broadcasted = false, copyError = '', broadcastError = '';
    const delivery = { copied: false, broadcasted: false, status: 'not-sent' };
    const token = 'chapter-pin-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
    if (owner && record) {
      if (!(owner._mnkbPinnerDeliveries instanceof Map)) owner._mnkbPinnerDeliveries = new Map();
      while (owner._mnkbPinnerDeliveries.size >= 8) owner._mnkbPinnerDeliveries.delete(owner._mnkbPinnerDeliveries.keys().next().value);
      record.pinnerDelivery = delivery;
      owner._mnkbPinnerDeliveries.set(token, { record, databaseFolder: MNUtil.dbFolder, packageId: plan.pinPlan.packageId, path: basePath(plan) + '.json' });
    }
    try {
      if (typeof MNUtil !== 'undefined' && MNUtil && typeof MNUtil.copy === 'function') {
        MNUtil.copy(jsonText);
        copied = true;
      }
    } catch (err) {
      copyError = text(err && err.message || err);
    }
    try {
      if (copied && typeof MNUtil !== 'undefined' && MNUtil && typeof MNUtil.postNotification === 'function') {
        delivery.status = 'unconfirmed';
        let msg = 'mnpinner?action=importPinJSON&source=clipboard&packageId=' + encodeURIComponent(plan.pinPlan.packageId);
        msg += '&placement=current&requestId=' + encodeURIComponent(token) + '&replyNotificationName=MNKBChapterPinnerReply';
        if (plan.pinPlan.targetNodeId) msg += '&targetNodeId=' + encodeURIComponent(plan.pinPlan.targetNodeId);
        MNUtil.postNotification('AddonBroadcast', { message: msg });
        broadcasted = true;
      }
    } catch (err) {
      broadcastError = text(err && err.message || err);
    }
    logPrep(copied && broadcasted ? 'INFO' : 'WARN', 'deliverToPinner', '已生成并推送 MNPinner 阅读流', {
      requestId: plan.requestId,
      packageId: plan.pinPlan.packageId,
      pinCount: Array.isArray(pinExportPayload.pins) ? pinExportPayload.pins.length : 0,
      payloadBytes: jsonText.length,
      copied,
      broadcasted,
      copyError: copyError || undefined,
      broadcastError: broadcastError || undefined
    });
    delivery.copied = copied; delivery.broadcasted = broadcasted;
    if (!broadcasted) { delivery.status = 'not-sent'; if (owner && owner._mnkbPinnerDeliveries) owner._mnkbPinnerDeliveries.delete(token); }
    return delivery;
  }

  function preview(owner, input) {
    const plan = validate(input);
    const binding = context(owner);
    const hasPinPlan = !!(plan.pinPlan && Array.isArray(plan.pinPlan.items));
    logPrep('INFO', 'preview.start', hasPinPlan ? '开始核验章节预备计划' : '开始核验局部整理与归类计划', {
      requestId: plan.requestId,
      studySetId: binding.studySetId,
      cleanupCount: plan.scopedCleanups.length,
      newClassificationCount: plan.newClassifications.length,
      newLeafShellCount: plan.newLeafShells.length,
      pinCount: hasPinPlan ? plan.pinPlan.items.length : 0
    });
    const old = previous(owner, plan);
    if (old) {
      logPrep('INFO', 'preview.replayed', '命中已完成回执，进入幂等重放预览', {
        requestId: plan.requestId,
        studySetId: binding.studySetId
      });
      return { replayed: true, receipt: clone(old) };
    }
    if (busy || owner._searchMutationInFlight) {
      prepFail('chapter-prep-busy', 'preview', '当前有其他整理或索引写入任务正在执行', {
        requestId: plan.requestId,
        busy,
        searchMutationInFlight: !!owner._searchMutationInFlight
      });
    }
    const db = typeof Database !== 'undefined' && Database && typeof Database.sharedInstance === 'function' ? Database.sharedInstance() : null;
    if (plan.newClassifications.length > 0 || plan.newLeafShells.length > 0) {
      if (!db || typeof db.createNoteWithTitleTopicid !== 'function') {
        prepFail('chapter-prep-native-create-unavailable', 'preview', '当前宿主不支持原生空白建卡接口 createNoteWithTitleTopicid', {
          requestId: plan.requestId,
          hasDb: !!db
        });
      }
    }

    const cache = new Map();
    const idMap = Object.create(null);
    const canonicalRefMap = new Map();
    const ghostParentBefore = Object.create(null);
    const groupResolutions = [];
    const seenGroupPair = new Set();

    function resolveExisting(requestedId, roleContext, countPlanReference = true) {
      const res = resolveCardIdentity(owner, requestedId, roleContext);
      idMap[requestedId] = res.resolvedId;
      if (countPlanReference) {
        let refSet = canonicalRefMap.get(res.resolvedId);
        if (!refSet) {
          refSet = new Set();
          canonicalRefMap.set(res.resolvedId, refSet);
        }
        refSet.add(requestedId);
      }
      if (res.wasGroupResolved) {
        const pairKey = requestedId + '->' + res.resolvedId;
        if (!seenGroupPair.has(pairKey)) {
          seenGroupPair.add(pairKey);
          groupResolutions.push({
            requestedId,
            resolvedId: res.resolvedId,
            chain: res.chain,
            roleContext: roleContext || '',
            hasStaleGhostParent: res.hasStaleGhostParent,
            staleGhostParentId: res.staleGhostParentId
          });
        }
        if (res.hasStaleGhostParent) {
          ghostParentBefore[requestedId] = res.staleGhostParentId;
        }
      }
      if (!cache.has(res.resolvedId)) {
        if (cache.size >= 240) {
          prepFail('chapter-prep-existing-card-budget', 'preview', '单次章节预备计划引用的既有卡片超过上限 240 张', {
            requestId: plan.requestId,
            limit: 240,
            overflowNoteId: res.resolvedId
          });
        }
        cache.set(res.resolvedId, buildCardSnapshot(res));
      }
      return { card: cache.get(res.resolvedId), resolution: res };
    }

    // First pass: resolve all explicit non-$slot plan references to canonical Group IDs
    const resolvedCleanups = plan.scopedCleanups.map((op) => {
      const resolved = resolveExisting(op.noteId, 'scopedCleanup:' + op.op, true);
      const targetResolved = (op.op === 'move' || op.op === 'move_and_rename') && !isSlot(op.targetParentId)
        ? resolveExisting(op.targetParentId, 'scopedCleanup.target:' + op.noteId, true)
        : null;
      return { op, card: resolved.card, resolution: resolved.resolution, targetCard: targetResolved ? targetResolved.card : null };
    });
    const resolvedClsParents = new Map();
    for (const cls of plan.newClassifications) {
      if (!isSlot(cls.parentId)) {
        resolvedClsParents.set(cls.slotId, resolveExisting(cls.parentId, 'newClassification.parent:' + cls.slotId, true).card);
      }
    }
    const resolvedLeafParents = new Map();
    for (const leaf of plan.newLeafShells) {
      if (!isSlot(leaf.parentId)) {
        resolvedLeafParents.set(leaf.slotId, resolveExisting(leaf.parentId, 'newLeafShell.parent:' + leaf.slotId, true).card);
      }
      for (const link of leaf.links || []) {
        if (!isSlot(link.targetId)) resolveExisting(link.targetId, 'newLeafShell.link:' + leaf.slotId, true);
      }
    }
    if (hasPinPlan) {
      for (const item of plan.pinPlan.items) {
        if (item.type === 'card' && !isSlot(item.cardRef)) resolveExisting(item.cardRef, 'pinPlan.item:' + item.itemId, true);
      }
    }

    const scheduledMovedOutIds = new Map();
    for (const item of resolvedCleanups) {
      if (item.op.op === 'move' || item.op.op === 'move_and_rename') {
        const tgt = item.targetCard ? item.targetCard.id : item.op.targetParentId;
        scheduledMovedOutIds.set(item.card.id, tgt);
      }
    }

    const drifts = [];
    const cleanupNewTitleMap = new Map();
    const seenCanonicalRename = new Set();
    const seenCanonicalMove = new Set();
    const effectiveCleanups = [];

    for (const item of resolvedCleanups) {
      const { op, card, resolution, targetCard } = item;
      const cardId = card.id;
      const isIndirect = resolution.wasGroupResolved;
      const resolvedTargetRef = targetCard ? targetCard.id : op.targetParentId;
      const distinctRefsToCard = canonicalRefMap.get(cardId);
      const sharedWithAnotherPlanRef = !!(distinctRefsToCard && distinctRefsToCard.size > 1);
      const divergedGhostSubnote = resolution.hasStaleGhostParent && !!card.parentId && card.parentId !== resolution.staleGhostParentId;

      if (isIndirect && (sharedWithAnotherPlanRef || divergedGhostSubnote)) {
        effectiveCleanups.push({
          requestedId: op.noteId,
          cardId,
          op: op.op,
          applyRename: false,
          applyMove: false,
          detachGhostSource: resolution.hasStaleGhostParent,
          skipReason: sharedWithAnotherPlanRef ? 'merged-into-explicit-plan-card' : 'merged-ghost-diverged-from-host'
        });
        continue;
      }

      let applyRename = op.op === 'rename' || op.op === 'move_and_rename';
      if (applyRename && seenCanonicalRename.has(cardId)) applyRename = false;
      if (applyRename) {
        if (!card.canRename) {
          prepFail('chapter-prep-reference-card-rename-blocked:' + cardId, 'preview', '学习集内复制引用卡与源卡共享标题，请改为重命名源卡片', {
            noteId: op.noteId,
            resolvedId: cardId,
            op: op.op,
            originNoteId: card.originNoteId,
            originKind: card.originKind,
            actualTitle: card.title
          });
        }
        seenCanonicalRename.add(cardId);
        cleanupNewTitleMap.set(cardId, op.newTitle);
        cleanupNewTitleMap.set(op.noteId, op.newTitle);
      }

      let applyMove = op.op === 'move' || op.op === 'move_and_rename';
      if (applyMove && !isSlot(resolvedTargetRef) && resolvedTargetRef === cardId) {
        if (isIndirect) {
          applyMove = false;
        } else {
          prepFail('chapter-prep-self-parent', 'preview', '不能将卡片移动到自身下方', {
            noteId: op.noteId,
            resolvedId: cardId
          });
        }
      }
      if (applyMove && seenCanonicalMove.has(cardId)) applyMove = false;
      if (applyMove) {
        if (!card.canMove) {
          prepFail('chapter-prep-protected-card:' + cardId, 'preview', '该卡片受保护不可移动', {
            noteId: op.noteId,
            resolvedId: cardId,
            op: op.op,
            originKind: card.originKind
          });
        }
        if (targetCard) {
          if (!targetCard.canParent) {
            prepFail('chapter-prep-protected-target:' + targetCard.id, 'preview', '移动目标父卡片受保护不可挂载子节点', {
              noteId: op.noteId,
              resolvedId: cardId,
              targetParentId: op.targetParentId,
              resolvedTargetId: targetCard.id,
              originKind: targetCard.originKind
            });
          }
          if (op.expectedTargetTitle !== undefined && !matchesTitle(targetCard, op.expectedTargetTitle, cleanupNewTitleMap.get(targetCard.id))) {
            drifts.push({
              kind: 'target-title',
              op: op.op,
              noteId: cardId,
              targetParentId: targetCard.id,
              expectedTitle: op.expectedTargetTitle,
              actualTitle: targetCard.title
            });
          }
          const visited = new Set([cardId]);
          let ancestor = targetCard.id;
          while (ancestor) {
            if (visited.has(ancestor)) {
              prepFail('chapter-prep-cycle', 'preview', '移动操作将形成脑图父子环路', {
                noteId: op.noteId,
                resolvedId: cardId,
                targetParentId: targetCard.id,
                cycleAt: ancestor
              });
            }
            visited.add(ancestor);
            ancestor = resolveExisting(ancestor, 'scopedCleanup.ancestor:' + op.noteId, false).card.parentId;
          }
        }
        seenCanonicalMove.add(cardId);
      }

      let applyRemoveEmptyContainer = op.op === 'remove_empty_container';
      if (applyRemoveEmptyContainer) {
        if (card.sameStudySetReference || !card.canMove) {
          prepFail('chapter-prep-protected-card:' + cardId, 'preview', '该归类容器受保护，不能移除', {
            noteId: op.noteId,
            resolvedId: cardId
          });
        }
        const isReqContainer = isRequiredKnowledgeContainerTitle(card.title)
          || !!(T && typeof T.isRequiredPropositionsClassification === 'function' && T.isRequiredPropositionsClassification(resolution.wrapped));
        if (!isReqContainer) {
          prepFail('chapter-prep-remove-non-workflow-container:' + cardId, 'preview', 'remove_empty_container 仅允许清理“所需知识”临时工作态归类卡', {
            noteId: op.noteId,
            resolvedId: cardId,
            title: card.title
          });
        }
        if (!hasOnlyStructuralContainerComments(resolution.raw, resolution.wrapped)) {
          prepFail('chapter-prep-container-has-user-content:' + cardId, 'preview', '“所需知识”归类卡内含非结构性摘录或思考评论，拒绝自动移除', {
            noteId: op.noteId,
            resolvedId: cardId
          });
        }
        for (const childId of card.children || []) {
          let resolvedChildId = childId;
          try { resolvedChildId = resolveCardIdentity(owner, childId, 'containerChild:' + cardId).resolvedId; } catch (_) {}
          const plannedTarget = scheduledMovedOutIds.get(resolvedChildId);
          if (!plannedTarget || plannedTarget === cardId) {
            prepFail('chapter-prep-container-not-empty:' + cardId, 'preview', '“所需知识”归类卡下仍有未迁出的子卡片，不能执行 remove_empty_container', {
              noteId: op.noteId,
              resolvedId: cardId,
              remainingChildId: resolvedChildId
            });
          }
        }
        if (card.parentId) resolveExisting(card.parentId, 'removeEmptyContainer.parent:' + cardId, false);
      }

      if (op.expectedTitle !== undefined && !matchesTitle(card, op.expectedTitle, op.newTitle)) {
        drifts.push({
          kind: 'cleanup-title',
          op: op.op,
          noteId: cardId,
          expectedTitle: op.expectedTitle,
          actualTitle: card.title
        });
      }
      if (op.expectedParentId !== undefined && op.expectedParentId !== null) {
        const alreadyAtTarget = applyMove && targetCard && card.parentId === targetCard.id;
        if (card.parentId !== op.expectedParentId && !alreadyAtTarget) {
          drifts.push({
            kind: 'cleanup-parent',
            op: op.op,
            noteId: cardId,
            expectedParentId: op.expectedParentId,
            actualParentId: card.parentId
          });
        }
      }

      effectiveCleanups.push({
        requestedId: op.noteId,
        cardId,
        op: op.op,
        applyRename,
        ...(applyRename ? { newTitle: op.newTitle } : {}),
        applyMove,
        ...(applyMove ? { targetParentRef: resolvedTargetRef } : {}),
        ...(applyRemoveEmptyContainer ? { applyRemoveEmptyContainer: true } : {}),
        detachGhostSource: resolution.hasStaleGhostParent
      });
    }

    for (const cls of plan.newClassifications) {
      if (!isSlot(cls.parentId)) {
        const parent = resolvedClsParents.get(cls.slotId);
        if (!parent.canParent) {
          prepFail('chapter-prep-protected-parent:' + parent.id, 'preview', '目标父卡片不可挂载子节点', {
            slotId: cls.slotId,
            parentId: cls.parentId,
            resolvedParentId: parent.id,
            originKind: parent.originKind
          });
        }
        if (cls.expectedParentTitle !== undefined && !matchesTitle(parent, cls.expectedParentTitle, cleanupNewTitleMap.get(parent.id))) {
          drifts.push({
            kind: 'parent-title',
            slotId: cls.slotId,
            noteId: parent.id,
            expectedTitle: cls.expectedParentTitle,
            actualTitle: parent.title
          });
        }
      }
    }
    for (const leaf of plan.newLeafShells) {
      if (!isSlot(leaf.parentId)) {
        const parent = resolvedLeafParents.get(leaf.slotId);
        if (!parent.canParent) {
          prepFail('chapter-prep-protected-parent:' + parent.id, 'preview', '目标父卡片不可挂载子节点', {
            slotId: leaf.slotId,
            parentId: leaf.parentId,
            resolvedParentId: parent.id,
            originKind: parent.originKind
          });
        }
        if (leaf.expectedParentTitle !== undefined && !matchesTitle(parent, leaf.expectedParentTitle, cleanupNewTitleMap.get(parent.id))) {
          drifts.push({
            kind: 'parent-title',
            slotId: leaf.slotId,
            noteId: parent.id,
            expectedTitle: leaf.expectedParentTitle,
            actualTitle: parent.title
          });
        }
      }
    }

    if (groupResolutions.length > 0) {
      logPrep('INFO', 'preview.groupResolved', '已将输入 Note ID 自动归一为所属脑图宿主卡片（Group ID）', {
        requestId: plan.requestId,
        resolvedCount: groupResolutions.length,
        resolutions: groupResolutions.slice(0, 40)
      });
    }

    if (drifts.length > 0) {
      logPrep('INFO', 'preview.metadataDrift', '既有卡片 ID 匹配通过（忽略预期标题/旧父节点文本差异）', {
        requestId: plan.requestId,
        driftCount: drifts.length,
        drifts: drifts.slice(0, 30)
      });
    }

    const templateRoles = new Set(buildSlotSpecs(plan).map(spec => spec.role));
    for (const spec of buildSlotSpecs(plan)) {
      if (isSlot(spec.parentId)) continue;
      const rawParent = MNUtil.getNoteById(idMap[spec.parentId] || spec.parentId, false);
      const parent = MNNote.new(rawParent, false);
      const prospective = Object.create(parent);
      const parentTitle = cleanupNewTitleMap.get(String(parent.noteId)) || text(parent.title || parent.noteTitle);
      Object.defineProperties(prospective, { title: { value: parentTitle }, noteTitle: { value: parentTitle } });
      const repair = shellParentRepair(prospective, spec.role);
      if (repair) templateRoles.add(repair.role);
    }
    for (const c of effectiveCleanups) {
      if (!c.applyMove || isSlot(c.targetParentRef)) continue;
      const rawSource = MNUtil.getNoteById(c.cardId, false);
      const wrappedSource = rawSource ? MNNote.new(rawSource, false) : null;
      const prospectiveSource = wrappedSource ? Object.create(wrappedSource) : null;
      if (prospectiveSource && c.applyRename && c.newTitle) {
        Object.defineProperties(prospectiveSource, { title: { value: c.newTitle }, noteTitle: { value: c.newTitle } });
      }
      const sourceRole = prospectiveSource && T && typeof T.getNoteType === 'function'
        ? (T.getNoteType(prospectiveSource, true, false) || '')
        : '';
      if (!sourceRole) continue;
      const rawParent = MNUtil.getNoteById(idMap[c.targetParentRef] || c.targetParentRef, false);
      if (!rawParent) continue;
      const parent = MNNote.new(rawParent, false);
      const prospective = Object.create(parent);
      const parentTitle = cleanupNewTitleMap.get(String(parent.noteId)) || text(parent.title || parent.noteTitle);
      Object.defineProperties(prospective, { title: { value: parentTitle }, noteTitle: { value: parentTitle } });
      const repair = shellParentRepair(prospective, sourceRole);
      if (repair) templateRoles.add(repair.role);
    }

    const before = {};
    let documentExcerptCount = 0, sameStudySetReferenceCount = 0;
    for (const id of [...cache.keys()].sort()) {
      const snapshot = cache.get(id);
      if (snapshot.originKind === 'document-excerpt') documentExcerptCount++;
      if (snapshot.sameStudySetReference) sameStudySetReferenceCount++;
      before[id] = clone(snapshot);
    }
    context(owner, binding);
    const planLabel = hasPinPlan
      ? plan.pinPlan.folderDisplayName
      : (isPlainObject(plan.meta) && text(plan.meta.title || plan.meta.section || plan.meta.purpose).trim()) || plan.requestId;
    const stats = {
      hasPinPlan,
      existingChecked: Object.keys(before).length,
      groupResolvedCount: groupResolutions.length,
      metadataDriftCount: drifts.length,
      documentExcerptCount,
      sameStudySetReferenceCount,
      cleanupCount: plan.scopedCleanups.length,
      newClassificationCount: plan.newClassifications.length,
      newLeafShellCount: plan.newLeafShells.length,
      pinCount: hasPinPlan ? plan.pinPlan.items.length : 0,
      folderDisplayName: planLabel
    };
    // A successful preview must also be persistable as the recovery record.
    const prepared = clone({
      schema: 'mnkb.chapter-prep-preview.v1',
      planHash: digest(plan),
      context: binding,
      epoch: epoch(owner),
      before,
      idMap,
      ghostParentBefore,
      effectiveCleanups,
      templateSpecs: Object.fromEntries([...templateRoles].map(role => [role, T.getEmptyCardTemplateSpec(role)])),
      stats
    });
    logPrep('INFO', 'preview.ok', hasPinPlan ? '章节预备计划预检通过' : '局部整理与归类计划预检通过', Object.assign({ requestId: plan.requestId, studySetId: binding.studySetId }, stats));
    return prepared;
  }

  function describe(prepared) {
    if (prepared.replayed) {
      return prepared.receipt && prepared.receipt.pinExportPayload
        ? '该章节预备计划已完成，再次确认将直接重发已回填的 MNPinner 阅读流（不会重复建卡）。'
        : '该局部整理与归类计划已完成，本次不会重复修改卡片。';
    }
    const s = prepared.stats;
    const groupNoteSuffix = s.groupResolvedCount > 0 ? `（含 ${s.groupResolvedCount} 处摘录 Note ID 自动归一至宿主卡片 Group ID）` : '';
    if (!s.hasPinPlan) {
      return [
        `整理批次：${s.folderDisplayName}`,
        `1. 局部卡片整理与归位：${s.cleanupCount} 项（同步所属关系与搜索索引，清理空所需知识壳）`,
        ...(s.newClassificationCount > 0 ? [`2. 新建主库归类分支：${s.newClassificationCount} 个（同名自动幂等复用）`] : []),
        ...(s.newLeafShellCount > 0 ? [`3. 新建空壳卡片：${s.newLeafShellCount} 张`] : []),
        `已按卡片 Group ID 核验 ${s.existingChecked} 张既有卡片${groupNoteSuffix}；整批支持原生撤销。`
      ].join('\n');
    }
    return [
      `目标章节：${s.folderDisplayName}`,
      `1. 新建归类分支：${s.newClassificationCount} 个（同名自动幂等复用）`,
      `2. 新建空壳卡片：${s.newLeafShellCount} 张（预设标准颜色、字段头与所属关系，正文留空待阅读 Merge）`,
      `3. 局部卡片整理：${s.cleanupCount} 项（补齐记号或就近归位历史粗卡）`,
      `4. 回填阅读流 Pin：${s.pinCount} 条（自动复制剪贴板并推送 MNPinner 预览导入）`,
      `已按卡片 Group ID 核验 ${s.existingChecked} 张既有卡片${groupNoteSuffix}；整批支持原生撤销。`
    ].join('\n');
  }

  function findReusableChild(parentNote, targetTitle, expectedRole, studySetId) {
    const normalizedTarget = normalizeSpaces(targetTitle);
    const canonicalTarget = canonicalTitle(targetTitle);
    const children = Array.from((parentNote && parentNote.childNotes) || []);
    for (const rawChild of children) {
      const child = MNNote.new(rawChild, false);
      if (!child) continue;
      const childId = String(child.noteId || '').trim();
      if (!childId) continue;
      const groupId = text(child.groupNoteId !== undefined ? child.groupNoteId : (rawChild && rawChild.groupNoteId)).trim();
      const realGroupId = studySetId && typeof child.realGroupNoteIdForTopicId === 'function'
        ? text(child.realGroupNoteIdForTopicId(studySetId)).trim()
        : '';
      if ((groupId && groupId !== childId) || (realGroupId && realGroupId !== childId)) continue;
      const rawChildTitle = text(child.noteTitle || child.title);
      const childNorm = normalizeSpaces(rawChildTitle);
      const childCanon = canonicalTitle(extractDisplayTitle(child, rawChildTitle));
      if (childNorm !== normalizedTarget && (!canonicalTarget || childCanon !== canonicalTarget)) continue;
      if (T && typeof T.getNoteType === 'function') {
        const childRole = T.getNoteType(child, true, false);
        if (childRole && childRole !== expectedRole) continue;
      }
      return childId;
    }
    return '';
  }

  function shellParentRepair(parentNote, childRole) {
    // Resolve the parent's own type, never inherit a proposition's type for a
    // definition nested beneath it. Renames have already run at this point.
    const role = T.getNoteType(parentNote, true, false) || T.getNoteType(parentNote, true);
    if (childRole !== '归类' && role !== '归类') return null;
    const field = role === '归类' ? '包含' : '相关链接';
    if (T.findFieldObjectByNormalizedName(parentNote, field)) return null;
    need(T.types[role] && T.types[role].fields.includes(field), 'chapter-prep-parent-type-unresolved:' + parentNote.noteId);
    return { role, field };
  }

  function prepareShellParent(parentNote, childRole) {
    const repair = shellParentRepair(parentNote, childRole);
    if (!repair) return false;
    const { role, field } = repair;
    T.getEmptyCardTemplateSpec(role);
    T.assertSynchronousMakeAvailable(parentNote);
    T.checkExcerptShellLocation(parentNote, 'chapterPrep.prepareParent');

    const parent = parentNote.parentNote;
    const matches = role !== '归类' && parent && T.getNoteType(parent, true, false) === '归类'
      && T.parseNoteTitle(parent).type === role;
    const noteId = text(parentNote.noteId), parentId = text(parent && parent.noteId);
    const hadFields = T.hasHtmlCommentSafe(parentNote);
    if (hadFields) T.ensureLegacyCardTemplate(parentNote, role, { preserveLinks: true });
    if (matches) {
      const maker = Object.create(T);
      maker.getQuickReadingMakeCardPolicy = () => ({ mode: 'normal', noteType: role, colorIndex: parentNote.colorIndex });
      const made = maker.makeCard(parentNote, false, false, {
        noteType: role, undoGrouping: false, requireSynchronous: true, deferFinalIndexSync: true, silent: true,
        preserveExistingFieldContent: hadFields
      });
      need(made && typeof made.then !== 'function' && text(made.noteId) === noteId, 'chapter-prep-parent-card-identity-changed:' + noteId);
    } else {
      // Same native merge/content-placement path as Toolbar's in-place make.
      // Do not renew/convert the note or run parent/backlink finalization.
      const comments = T.getSafeComments(parentNote, true);
      const singleDrawing = comments.length === 1 && ['drawingComment', 'imageCommentWithDrawing', 'mergedImageCommentWithDrawing'].includes(T.getSafeCommentType(comments[0]));
      const indices = hadFields ? [] : singleDrawing ? [0] : T.autoGetNewContentToMoveIndexArr(parentNote, role);
      const title = text(parentNote.title || parentNote.noteTitle);
      T.mergeTemplate(parentNote, role);
      T.changeNoteColor(parentNote, role);
      const targetField = T.getDefaultFieldForType(role);
      if (targetField && indices.length) T.moveCommentsArrToField(parentNote, indices, targetField, true, role);
      need(text(parentNote.title || parentNote.noteTitle) === title, 'chapter-prep-parent-title-changed:' + noteId);
    }
    for (const cache of [T.noteTypeCache, T.classificationParentCache]) {
      if (cache && typeof cache.delete === 'function') {
        cache.delete(parentNote);
        if (parentNote.note) cache.delete(parentNote.note);
      }
    }
    need(text(parentNote.noteId) === noteId && text(parentNote.parentNote && parentNote.parentNote.noteId) === parentId,
      'chapter-prep-parent-location-changed:' + noteId);
    need(T.findFieldObjectByNormalizedName(parentNote, field), 'chapter-prep-parent-field-missing:' + noteId + ':' + field);
    return true;
  }

  function createEmptyShell(studySetId, parentNote, role, title) {
    const spec = T.types[role];
    need(spec && Number.isInteger(spec.colorIndex) && Array.isArray(spec.fields), 'chapter-prep-missing-role-spec:' + role);
    const raw = Database.sharedInstance().createNoteWithTitleTopicid(title, studySetId);
    const noteId = checkId(String(raw && raw.noteId || '').trim());
    const wrapped = MNNote.new(MNUtil.getNoteById(noteId, false) || raw, false);
    need(wrapped, 'chapter-prep-created-note-missing:' + noteId);
    if (!wrapped.note) wrapped.note = raw;
    wrapped.note.colorIndex = spec.colorIndex;
    parentNote.addChild(wrapped);
    const maker = Object.create(T);
    maker.getQuickReadingMakeCardPolicy = () => ({ mode: 'normal', noteType: role, colorIndex: wrapped.colorIndex });
    // Import never enrolls cards in review, even in the intensive learning scene.
    const made = maker.makeCard(wrapped, false, false, { noteType: role, undoGrouping: false, requireSynchronous: true, deferFinalIndexSync: true, silent: true });
    need(made && typeof made.then !== 'function' && text(made.noteId) === noteId, 'chapter-prep-template-card-identity-changed');
    T.setNewImportedCardWidth(wrapped);
    return noteId;
  }

  function captureSubset(owner, ids) {
    const out = {};
    for (const id of [...ids].sort()) out[id] = inspectCard(owner, id, 'verifyBeforeApply');
    return out;
  }

  function qualifyIndexJob(wrapped, source) {
    if (!wrapped) return { skipped: true, reason: 'note-missing' };
    const titleStr = text(wrapped.noteTitle || wrapped.title).trim();
    const commentsLen = T && typeof T.getSafeComments === 'function'
      ? T.getSafeComments(wrapped, false).length
      : (Array.isArray(wrapped.comments) ? wrapped.comments.length : -1);
    if (!titleStr && commentsLen === 0) return { skipped: true, reason: 'empty-content' };
    const diagnostic = { steps: [], reasons: [] };
    const mode = typeof KnowledgeBaseConfig !== 'undefined' && KnowledgeBaseConfig && typeof KnowledgeBaseConfig.getSearchIndexMode === 'function'
      ? KnowledgeBaseConfig.getSearchIndexMode()
      : 'light';
    try {
      if (source === 'main') {
        if (typeof KnowledgeBaseIndexer !== 'undefined' && KnowledgeBaseIndexer && typeof KnowledgeBaseIndexer.buildIndexEntry === 'function') {
          const entry = KnowledgeBaseIndexer.buildIndexEntry(wrapped, mode, { diagnostic });
          if (!entry) return { skipped: true, reason: diagnostic.reason || 'unqualified-main' };
        }
      } else if (typeof IntermediateKnowledgeIndexer !== 'undefined' && IntermediateKnowledgeIndexer && typeof IntermediateKnowledgeIndexer.buildIndexEntry === 'function') {
        const entry = IntermediateKnowledgeIndexer.buildIndexEntry(wrapped, 'light', { skipRenewLinks: true, diagnostic });
        if (!entry) return { skipped: true, reason: diagnostic.reason || 'unqualified-intermediate' };
      }
    } catch (err) {
      return { skipped: true, reason: 'qualification-exception:' + text(err && err.message || err) };
    }
    return { skipped: false };
  }

  async function apply(owner, input, prepared) {
    const plan = validate(input), old = previous(owner, plan);
    const hasPinPlan = !!(plan.pinPlan && Array.isArray(plan.pinPlan.items));
    if (old) {
      if (!hasPinPlan) {
        logPrep('INFO', 'apply.replayed', '命中已完成局部整理回执，跳过重复执行', { requestId: plan.requestId });
        return { ...clone(old), replayed: true };
      }
      logPrep('INFO', 'apply.replayed', '重放已完成回执并重新推送 MNPinner 阅读流', {
        requestId: plan.requestId
      });
      let replayPayload = old.pinExportPayload;
      if (isPlainObject(old.slotMap)) {
        try {
          const liveSlotMap = Object.create(null);
          for (const [slotKey, slotCardId] of Object.entries(old.slotMap)) {
            liveSlotMap[slotKey] = slotCardId ? resolveCardIdentity(owner, slotCardId, 'replaySlot').resolvedId : slotCardId;
          }
          const liveExisting = {};
          const liveIdMap = Object.assign({}, isPlainObject(old.idMap) ? old.idMap : {});
          for (const item of plan.pinPlan.items) {
            if (item.type === 'card' && !isSlot(item.cardRef)) {
              const res = resolveCardIdentity(owner, item.cardRef, 'replayPinItem');
              liveIdMap[item.cardRef] = res.resolvedId;
              liveExisting[res.resolvedId] = buildCardSnapshot(res);
            }
          }
          replayPayload = buildPinExportPayload(plan, liveSlotMap, liveExisting, liveIdMap);
          Runtime.writeJSON(basePath(plan) + '.pinner.json', replayPayload);
        } catch (_) {}
      }
      let pinnerDelivery = old.pinnerDelivery || null;
      if (replayPayload) {
        await MNUtil.delay(0.12);
        // A completed request keeps its acknowledged destination on replay.
        // Otherwise reopening Pinner or navigating between retries can duplicate
        // the same package in another folder. New requests still use current.
        const acknowledgedTarget = pinnerDelivery && pinnerDelivery.status === 'complete'
          ? text(pinnerDelivery.targetNodeId).trim() : '';
        const deliveryPlan = !plan.pinPlan.targetNodeId && acknowledgedTarget
          ? { ...plan, pinPlan: { ...plan.pinPlan, targetNodeId: acknowledgedTarget } } : plan;
        pinnerDelivery = deliverToPinner(deliveryPlan, replayPayload, owner, old);
        Runtime.writeJSON(basePath(plan) + '.json', old);
      }
      return { ...clone(old), pinExportPayload: replayPayload || old.pinExportPayload, pinnerDelivery, replayed: true };
    }
    if (!prepared || prepared.replayed || prepared.planHash !== digest(plan)) {
      prepFail('chapter-prep-preview-required', 'apply', '缺少有效预检结果，请重新导入整理计划', {
        requestId: plan.requestId
      });
    }
    context(owner, prepared.context);
    if (prepared.epoch !== epoch(owner)) {
      prepFail('chapter-prep-scene-changed', 'apply', '预检后窗口或导入会话已变化，请重新导入', {
        requestId: plan.requestId,
        expectedEpoch: prepared.epoch,
        actualEpoch: epoch(owner)
      });
    }
    if (busy || owner._searchMutationInFlight) {
      prepFail('chapter-prep-busy', 'apply', '当前有其他整理或索引写入任务正在执行', {
        requestId: plan.requestId,
        busy,
        searchMutationInFlight: !!owner._searchMutationInFlight
      });
    }
    const currentBefore = captureSubset(owner, Object.keys(prepared.before));
    if (!same(currentBefore, prepared.before)) {
      const changedIds = Object.keys(prepared.before).filter(id => !same(currentBefore[id], prepared.before[id]));
      prepFail('chapter-prep-state-changed-after-preview', 'apply', '预检确认期间目标卡片状态发生变化，请重新导入', {
        requestId: plan.requestId,
        changedIds
      });
    }
    if (isPlainObject(prepared.idMap)) {
      for (const [reqId, expectedCardId] of Object.entries(prepared.idMap)) {
        const liveRes = resolveCardIdentity(owner, reqId, 'verifyIdMapBeforeApply');
        if (liveRes.resolvedId !== expectedCardId) {
          prepFail('chapter-prep-state-changed-after-preview', 'apply', '预检确认期间卡片合并组归属发生变化，请重新导入', {
            requestId: plan.requestId,
            requestedId: reqId,
            expectedCardId,
            actualCardId: liveRes.resolvedId
          });
        }
      }
    }

    const path = basePath(plan);
    const record = {
      schema: 'mnkb.chapter-prep-receipt.v1',
      requestId: plan.requestId,
      planHash: prepared.planHash,
      context: prepared.context,
      status: 'running',
      nativeAttempted: false,
      requiresUndo: false,
      idMap: Object.assign({}, isPlainObject(prepared.idMap) ? prepared.idMap : {}),
      slotMap: {},
      reusedSlots: [],
      createdIds: [],
      cleanedIds: [],
      skippedCleanupIds: [],
      index: { status: 'pending', completed: [], skipped: [] }
    };
    const persist = () => Runtime.writeJSON(path + '.json', record);
    busy = true;
    owner._searchMutationInFlight = true;
    let activeStep = 'init';
    const progress = progressReporter();
    try {
      await progress.stage('阶段 1/4：核验并保存恢复记录', 1);
      context(owner, prepared.context);
      need(prepared.epoch === epoch(owner), 'chapter-prep-scene-changed');
      logPrep('INFO', 'apply.start', '开始执行章节建壳与局部整理', {
        requestId: plan.requestId,
        studySetId: prepared.context.studySetId
      });
      Runtime.writeJSON(path + '.before.json', { plan, prepared });
      persist();
      const slotMap = Object.create(null);
      const createdIds = [];
      const reusedSlots = [];
      const cleanedIds = [];
      const removedContainerIds = [];
      const movedFormalIds = [];
      let ran = false, finished = false, failure = null;

      const resolveRef = (ref) => {
        const resolved = isSlot(ref)
          ? slotMap[ref]
          : ((prepared.idMap && prepared.idMap[ref]) || ref);
        need(resolved && !isSlot(resolved), 'chapter-prep-unresolved-ref:' + String(ref));
        return resolved;
      };
      const getWrapped = (noteId) => {
        const raw = MNUtil.getNoteById(noteId, false);
        need(raw, 'chapter-prep-note-not-found:' + noteId);
        const w = MNNote.new(raw, false);
        need(w, 'chapter-prep-wrap-failed:' + noteId);
        if (!w.note) w.note = raw;
        return w;
      };
      const effectiveCleanups = Array.isArray(prepared.effectiveCleanups)
        ? prepared.effectiveCleanups
        : plan.scopedCleanups.map(op => ({
            requestedId: op.noteId,
            cardId: resolveRef(op.noteId),
            op: op.op,
            applyRename: op.op === 'rename' || op.op === 'move_and_rename',
            ...(op.op === 'rename' || op.op === 'move_and_rename' ? { newTitle: op.newTitle } : {}),
            applyMove: op.op === 'move' || op.op === 'move_and_rename',
            ...(op.op === 'move' || op.op === 'move_and_rename' ? { targetParentRef: op.targetParentId } : {}),
            detachGhostSource: false
          }));

      await progress.stage('阶段 2/4：创建和整理卡片（保留整批撤销）', 25);
      for (const [role, spec] of Object.entries(prepared.templateSpecs || {})) need(same(T.getEmptyCardTemplateSpec(role), spec), 'chapter-prep-template-changed-after-preview:' + role);
      context(owner, prepared.context);
      need(prepared.epoch === epoch(owner), 'chapter-prep-scene-changed');
      need(same(captureSubset(owner, Object.keys(prepared.before)), prepared.before), 'chapter-prep-state-changed-after-preview');
      MNUtil.undoGrouping(() => {
        ran = true;
        try {
          context(owner, prepared.context);
          need(prepared.epoch === epoch(owner), 'chapter-prep-scene-changed');
          record.nativeAttempted = true;

          const cleanedSet = new Set();

          // 1. Apply renames on canonical group cards first so upgraded parent titles are live
          for (const c of effectiveCleanups) {
            if (!c.applyRename) continue;
            activeStep = 'rename:' + c.cardId;
            const rawSource = MNUtil.getNoteById(c.cardId, false);
            need(rawSource, 'chapter-prep-cleanup-missing:' + c.cardId);
            const wrappedSource = MNNote.new(rawSource, false);
            if (text(rawSource.noteTitle) !== c.newTitle) {
              rawSource.noteTitle = c.newTitle;
              need(text(rawSource.noteTitle) === c.newTitle || canonicalTitle(rawSource.noteTitle) === canonicalTitle(c.newTitle), 'chapter-prep-rename-readback-failed:' + c.cardId);
              if (T && T.noteTypeCache && typeof T.noteTypeCache.delete === 'function') {
                try { T.noteTypeCache.delete(rawSource); } catch (_) {}
                if (wrappedSource) try { T.noteTypeCache.delete(wrappedSource); } catch (_) {}
              }
              cleanedSet.add(c.cardId);
            }
          }

          // 2. Create or idempotently reuse $slot nodes in topological parent-before-child order
          for (const spec of buildSlotSpecs(plan)) {
            activeStep = 'slot:' + spec.slotId;
            const parentNote = getWrapped(resolveRef(spec.parentId));
            const existingId = findReusableChild(parentNote, spec.title, spec.role, prepared.context.studySetId);
            if (existingId) {
              slotMap[spec.slotId] = existingId;
              reusedSlots.push(spec.slotId);
            } else {
              activeStep = 'prepareParent:' + parentNote.noteId;
              if (prepareShellParent(parentNote, spec.role)) cleanedSet.add(parentNote.noteId);
              activeStep = 'slot:' + spec.slotId;
              const newId = createEmptyShell(prepared.context.studySetId, parentNote, spec.role, spec.title);
              slotMap[spec.slotId] = newId;
              createdIds.push(newId);
            }
          }

          // 3. Clean stale ghost parents on merged sub-notes and apply moves on canonical group cards
          for (const c of effectiveCleanups) {
            if (c.detachGhostSource && c.requestedId !== c.cardId) {
              activeStep = 'detachGhost:' + c.requestedId;
              const ghostRaw = MNUtil.getNoteById(c.requestedId, false);
              const directGroupId = ghostRaw ? text(ghostRaw.groupNoteId).trim() : '';
              if (ghostRaw && ghostRaw.parentNote && directGroupId && directGroupId !== c.requestedId) {
                const ghostWrapped = MNNote.new(ghostRaw, false);
                const directGroupRaw = MNUtil.getNoteById(directGroupId, false);
                const directGroupWrapped = directGroupRaw ? MNNote.new(directGroupRaw, false) : null;
                let detached = false;
                if (typeof MNNote !== 'undefined' && MNNote && typeof MNNote.detachMergedSourceFromParent === 'function') {
                  detached = !!MNNote.detachMergedSourceFromParent(ghostWrapped || ghostRaw, directGroupWrapped || directGroupId);
                }
                if (!detached && ghostRaw.parentNote) {
                  if (ghostWrapped && typeof ghostWrapped.removeFromParent === 'function') {
                    ghostWrapped.removeFromParent();
                  } else if (typeof ghostRaw.removeFromParent === 'function') {
                    ghostRaw.removeFromParent();
                  }
                }
              }
            }
            if (!c.applyMove) continue;
            activeStep = 'move:' + c.cardId;
            const targetParentId = resolveRef(c.targetParentRef);
            const sourceWrapped = getWrapped(c.cardId);
            const oldParentWrapped = sourceWrapped.parentNote ? MNNote.new(sourceWrapped.parentNote, false) : null;
            const currentParentId = oldParentWrapped ? String(oldParentWrapped.noteId || '') : '';
            const sourceRole = T && typeof T.getNoteType === 'function'
              ? (T.getNoteType(sourceWrapped, true, false) || '')
              : '';
            if (currentParentId !== targetParentId) {
              const targetWrapped = getWrapped(targetParentId);
              if (sourceRole && oldParentWrapped && T.getNoteType(oldParentWrapped, true, false) === '归类' && typeof T.cleanupClassificationContainLink === 'function') {
                T.cleanupClassificationContainLink(oldParentWrapped, sourceWrapped);
                cleanedSet.add(String(oldParentWrapped.noteId));
              }
              if (sourceRole && prepareShellParent(targetWrapped, sourceRole)) {
                cleanedSet.add(String(targetWrapped.noteId));
              }
              targetWrapped.addChild(sourceWrapped);
              if (sourceRole) {
                for (const cache of [T.noteTypeCache, T.classificationParentCache]) {
                  if (cache && typeof cache.delete === 'function') {
                    cache.delete(sourceWrapped);
                    if (sourceWrapped.note) cache.delete(sourceWrapped.note);
                  }
                }
                if (typeof T.linkParentNote === 'function') {
                  T.linkParentNote(sourceWrapped, true, false, sourceRole);
                }
                movedFormalIds.push(c.cardId);
              }
              cleanedSet.add(c.cardId);
            } else if (sourceRole) {
              movedFormalIds.push(c.cardId);
            }
          }

          // 3b. Retire emptied “所需知识” workflow containers after child moves complete
          for (const c of effectiveCleanups) {
            if (!c.applyRemoveEmptyContainer) continue;
            activeStep = 'removeEmptyContainer:' + c.cardId;
            const rawContainer = MNUtil.getNoteById(c.cardId, false);
            if (!rawContainer) continue;
            const wrappedContainer = getWrapped(c.cardId);
            const remainingChildren = Array.from(rawContainer.childNotes || []).filter(ch => ch && ch.noteId);
            need(remainingChildren.length === 0, 'chapter-prep-container-not-empty:' + c.cardId);
            need(hasOnlyStructuralContainerComments(rawContainer, wrappedContainer), 'chapter-prep-container-has-user-content:' + c.cardId);
            const parentRaw = rawContainer.parentNote;
            if (parentRaw) {
              const parentWrapped = MNNote.new(parentRaw, false);
              if (parentWrapped && T && typeof T.cleanupClassificationContainLink === 'function') {
                try { T.cleanupClassificationContainLink(parentWrapped, wrappedContainer); } catch (_) {}
              }
              const pComments = Array.from((parentWrapped && parentWrapped.comments) || parentRaw.comments || []);
              for (let ci = pComments.length - 1; ci >= 0; ci--) {
                const cm = pComments[ci];
                if (!cm || cm.type === 'HtmlNote' || cm.type === 'htmlComment' || cm.paint || cm.drawing) continue;
                const txt = text(cm.text || cm.q_htext).trim();
                const nativeLink = T && typeof T.getStandaloneNoteLinkInfoFromComment === 'function'
                  ? T.getStandaloneNoteLinkInfoFromComment(cm) : null;
                const textLink = txt.match(/^marginnote\d*app:\/\/note\/([A-Za-z0-9_-]+)$/)
                  || txt.match(/^\[[^\]\r\n]*\]\(marginnote\d*app:\/\/note\/([A-Za-z0-9_-]+)\)$/);
                const linkedId = text(nativeLink && nativeLink.noteId || textLink && textLink[1]);
                if (linkedId && linkedId.toUpperCase() === text(c.cardId).toUpperCase()) {
                  if (parentWrapped && typeof parentWrapped.removeCommentByIndex === 'function') parentWrapped.removeCommentByIndex(ci);
                  else if (typeof parentRaw.removeCommentByIndex === 'function') parentRaw.removeCommentByIndex(ci);
                }
              }
              cleanedSet.add(String(parentRaw.noteId || ''));
            }
            if (typeof wrappedContainer.removeFromParent === 'function') wrappedContainer.removeFromParent();
            else if (typeof rawContainer.removeFromParent === 'function') rawContainer.removeFromParent();
            const liveDb = typeof Database !== 'undefined' && Database && typeof Database.sharedInstance === 'function' ? Database.sharedInstance() : null;
            if (liveDb && typeof liveDb.deleteBookNote === 'function') {
              try { liveDb.deleteBookNote(c.cardId); } catch (_) {}
            }
            cleanedSet.delete(c.cardId);
            removedContainerIds.push(c.cardId);
          }
          cleanedSet.delete('');
          cleanedIds.push(...cleanedSet);

          // 4. Attach native field links on newly created/reused leaf shells (resolved to canonical Group IDs)
          const reusedSlotSet = new Set(reusedSlots);
          for (const leaf of plan.newLeafShells) {
            if (!Array.isArray(leaf.links) || leaf.links.length === 0) continue;
            activeStep = 'link:' + leaf.slotId;
            const leafNote = getWrapped(slotMap[leaf.slotId]);
            const existingComments = reusedSlotSet.has(leaf.slotId)
              ? Array.from((leafNote.note && leafNote.note.comments) || leafNote.comments || [])
              : [];
            for (const link of leaf.links) {
              const targetId = resolveRef(link.targetId);
              const targetUrl = 'marginnote4app://note/' + targetId;
              if (T && typeof T.upsertNoteNativeLinkInField === 'function') {
                const targetWrapped = getWrapped(targetId);
                const res = T.upsertNoteNativeLinkInField(leafNote, targetWrapped, link.field);
                if (res && res.reason === 'missingField' && link.field !== '相关链接') {
                  T.upsertNoteNativeLinkInField(leafNote, targetWrapped, '相关链接');
                }
              } else {
                const alreadyLinked = existingComments.some(c => text(c && (c.text || c.html || '')).includes(targetUrl));
                if (alreadyLinked) continue;
                if (T && typeof T.appendLinkUnderField === 'function') {
                  T.appendLinkUnderField(leafNote, link.field, targetUrl);
                } else if (leafNote.note && typeof leafNote.note.appendTextComment === 'function') {
                  leafNote.note.appendTextComment(targetUrl);
                }
              }
            }
          }

          finished = true;
        } catch (error) {
          failure = error;
        }
      }, prepared.context.studySetId);

      need(ran && finished && !failure, failure ? String(failure.message || failure) : 'chapter-prep-undo-group-not-synchronous');

      let pinExportPayload = null;
      if (hasPinPlan) {
        activeStep = 'buildPinExport';
        pinExportPayload = buildPinExportPayload(plan, slotMap, prepared.before, prepared.idMap, effectiveCleanups);
        record.pinExportPayload = pinExportPayload;
        Runtime.writeJSON(path + '.pinner.json', pinExportPayload);
      }
      record.slotMap = Object.assign({}, slotMap);
      record.reusedSlots = reusedSlots;
      record.createdIds = createdIds;
      record.cleanedIds = cleanedIds;
      if (removedContainerIds.length > 0) record.removedContainerIds = removedContainerIds;
      record.skippedCleanupIds = effectiveCleanups.filter(c => !c.applyRename && !c.applyMove && !c.applyRemoveEmptyContainer).map(c => c.requestedId);
      record.status = 'complete';
      persist();

      logPrep('INFO', 'apply.nativeDone', '原生建壳与局部整理写入完成', {
        requestId: plan.requestId,
        createdCount: createdIds.length,
        reusedCount: reusedSlots.length,
        cleanedCount: cleanedIds.length,
        removedContainerCount: removedContainerIds.length,
        slotMap
      });

      Application.sharedInstance().refreshAfterDBChanged(prepared.context.studySetId);

      await progress.stage(hasPinPlan ? '阶段 3/4：已保存 Pin JSON，正在更新搜索索引' : '阶段 3/3：正在更新搜索索引', 65);
      activeStep = 'indexRefresh';
      const jobs = [];
      const retireIntermediateIds = [];
      const createdSources = plan.indexSources.includes('main') ? ['main'] : plan.indexSources;
      for (const id of createdIds) {
        for (const source of createdSources) jobs.push({ id, source });
      }
      let membership = null;
      if (plan.indexSources.length > 0 && typeof Runtime.sourceMembership === 'function') {
        try {
          membership = Runtime.sourceMembership(owner);
        } catch (memError) {
          logPrep('WARN', 'apply.membershipFallback', '读取既有索引分库归属失败，改用单卡资格检查回退', {
            requestId: plan.requestId,
            error: text(memError && memError.message || memError)
          });
          membership = null;
        }
      }
      const createdSet = new Set(createdIds);
      const removedSet = new Set(removedContainerIds);
      const movedTreeSet = new Set(movedFormalIds);
      for (const rootMovedId of movedFormalIds) {
        const queue = [rootMovedId];
        while (queue.length > 0 && movedTreeSet.size < 64) {
          const curId = queue.shift();
          const curRaw = MNUtil.getNoteById(curId, false);
          if (!curRaw) continue;
          for (const ch of Array.from(curRaw.childNotes || [])) {
            const cid = ch && text(ch.noteId).trim();
            if (!cid || removedSet.has(cid) || movedTreeSet.has(cid)) continue;
            movedTreeSet.add(cid);
            queue.push(cid);
            if (movedTreeSet.size >= 64) break;
          }
        }
      }
      const indexCandidateIds = new Set([...cleanedIds, ...movedTreeSet]);
      for (const id of indexCandidateIds) {
        if (createdSet.has(id) || removedSet.has(id)) continue;
        let targetSourcesForId;
        if (movedTreeSet.has(id) && plan.indexSources.includes('main')) {
          const prior = membership ? (membership.get(id) || []) : [];
          targetSourcesForId = ['main', ...prior.filter(s => s !== 'main' && plan.indexSources.includes(s))];
          if (prior.includes('intermediate') && !plan.indexSources.includes('intermediate')) {
            retireIntermediateIds.push(id);
          }
        } else {
          targetSourcesForId = membership
            ? (membership.get(id) || []).filter(s => plan.indexSources.includes(s))
            : plan.indexSources;
          if (plan.indexSources.includes('main') && !targetSourcesForId.includes('main')) {
            targetSourcesForId = ['main', ...targetSourcesForId];
          }
        }
        for (const source of targetSourcesForId) jobs.push({ id, source });
      }
      record.index.jobs = jobs;
      persist();
      try {
        for (const job of jobs) {
          await MNUtil.delay(0.01);
          context(owner, prepared.context);
          need(prepared.epoch === epoch(owner), 'chapter-prep-scene-changed');
          const wrappedForIndex = getWrapped(job.id);
          const qualification = qualifyIndexJob(wrappedForIndex, job.source);
          if (qualification.skipped) {
            record.index.skipped.push({ id: job.id, source: job.source, reason: qualification.reason });
            logPrep('INFO', 'apply.indexSkip', '跳过不符合索引建条条件的卡片', {
              requestId: plan.requestId,
              noteId: job.id,
              source: job.source,
              reason: qualification.reason
            });
            persist();
            continue;
          }
          const res = await owner.refreshSearchCardIndex(job.id, {
            indexSource: job.source,
            allowCardMutation: false,
            showErrorHUD: false,
            showSuccessHUD: false,
            expectedDbFolder: prepared.context.databaseFolder,
            expectedNotebookId: prepared.context.studySetId,
            reason: 'organization.chapterPrep'
          });
          if (res && (res.skipped === true || res.error === '无法为该卡片构建索引条目')) {
            const skipReason = text(res.reason || 'unindexable-card');
            record.index.skipped.push({ id: job.id, source: job.source, reason: skipReason });
            logPrep('INFO', 'apply.indexSkip', '索引器返回跳过该卡片', {
              requestId: plan.requestId,
              noteId: job.id,
              source: job.source,
              reason: skipReason
            });
            persist();
            continue;
          }
          need(res && res.success === true, 'chapter-prep-index-refresh-failed:' + job.id + (res && res.error ? ':' + res.error : ''));
          record.index.completed.push(job);
          persist();
        }
        if (retireIntermediateIds.length > 0 && owner && typeof owner.removeSearchCardIndex === 'function') {
          for (const rid of retireIntermediateIds) {
            try {
              await owner.removeSearchCardIndex(rid, {
                showHUD: false,
                indexSource: 'intermediate',
                reason: 'organization.chapterPrep.graduated'
              });
            } catch (_) {}
          }
        }
        record.index.status = 'complete';
        logPrep('INFO', 'apply.indexDone', '增量搜索索引刷新完成', {
          requestId: plan.requestId,
          completedCount: record.index.completed.length,
          skippedCount: record.index.skipped.length
        });
      } catch (indexError) {
        record.index.status = 'failed';
        record.index.error = String(indexError.message || indexError);
        logPrep('ERROR', 'apply.indexError', '增量搜索索引刷新异常（原生卡片与 Pin 导出不受影响）', {
          requestId: plan.requestId,
          error: record.index.error
        });
      }

      if (hasPinPlan) {
        activeStep = 'deliverToPinner';
        await progress.stage('阶段 4/4：发送至 Pinner，等待导入确认', 90);
        context(owner, prepared.context);
        record.pinnerDelivery = deliverToPinner(plan, pinExportPayload, owner, record);
      }
      persist();
      logPrep('INFO', 'apply.complete', hasPinPlan ? '章节预备计划全部完成' : '局部整理与归类计划全部完成', {
        requestId: plan.requestId,
        createdCount: createdIds.length,
        reusedCount: reusedSlots.length,
        cleanedCount: cleanedIds.length,
        removedContainerCount: removedContainerIds.length,
        indexStatus: record.index.status,
        ...(hasPinPlan ? { pinnerDelivery: record.pinnerDelivery } : {})
      });
      return clone(record);
    } catch (error) {
      record.status = 'failed';
      record.error = String(error && error.message || error);
      record.requiresUndo = record.nativeAttempted;
      try { persist(); } catch (_) {}
      const detail = Object.assign({
        requestId: plan.requestId,
        activeStep,
        nativeAttempted: record.nativeAttempted,
        requiresUndo: record.requiresUndo,
        error: record.error,
        stack: text(error && error.stack)
      }, error && isPlainObject(error.detail) ? error.detail : {});
      logPrep('ERROR', 'apply.error', record.error, detail);
      const outErr = new Error(record.error + (record.requiresUndo ? '；请执行原生撤销，不要重复导入。' : ''));
      outErr.code = text(error && error.code) || record.error;
      outErr.detail = detail;
      outErr._mnkbLogged = true;
      throw outErr;
    } finally {
      busy = false;
      owner._searchMutationInFlight = false;
      await progress.close();
    }
  }

  return { validate, preview, describe, apply, invalidate, handlePinnerReply, formatPinDisplayTitle, buildPinExportPayload };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseChapterPrep;
