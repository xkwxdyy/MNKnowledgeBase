/* Scoped chapter reading preparation: $slot shell creation, local cleanups, and MNPinner pinExport backfill.
 * Zero full-notebook snapshot or inventory export; inspects only explicitly referenced existing cards. */
var KnowledgeBaseChapterPrep = (function () {
  'use strict';
  const Core = KnowledgeBasePlanCore, Runtime = KnowledgeBasePlanRuntime, T = KnowledgeBaseTemplate;
  const clone = value => JSON.parse(Core.canonical(value)), same = Core.same;
  const SOURCES = ['main', 'intermediate', 'history-card', 'literature-classification'];
  const LEAF_ROLES = ['定义', '命题', '例子', '反例', '思想方法', '问题'];
  const PROOF_ROLES = ['命题', '例子', '反例', '思想方法'];
  const PROOF_STEP_COLOR_INDEX = 3;
  const SLOT_PATTERN = /^\$slot:[A-Za-z0-9_-]{1,80}$/;
  const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
  const INLINE_NOTE_LINK_RE = /marginnote\d*app:\/\/note\/(\$slot:[A-Za-z0-9_-]{1,80}|[A-Za-z0-9_-]{1,100})/g;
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
      if (!info || info.action !== 'importPinJSON' || !owner || owner.window !== MNUtil.currentWindow) return false;
      const token = text(info.requestId);
      const pending = owner._mnkbPinnerDeliveries && owner._mnkbPinnerDeliveries.get(token);
      if (pending && pending.databaseFolder !== MNUtil.dbFolder) return false;
      // A queued section can be imported after the knowledge-base panel or plugin reopens.
      const lib = token.startsWith('book-pin-') ? loadBookReadingLibrary() : null;
      let section = null;
      if (lib) {
        for (const book of lib.books) {
          section = (book.sections || []).find(sec => sec.delivery && sec.delivery.requestId === token);
          if (section) break;
        }
      }
      if (!section && !pending) return false;
      const result = typeof info.resultJSON === 'string' ? JSON.parse(info.resultJSON) : info.result;
      const packageId = section ? section.pinExportPayload.packageId : pending.packageId;
      if (!result || (result.requestId && result.requestId !== token) || (result.packageId && result.packageId !== packageId)) return false;
      if (result.code === 'INACTIVE_WINDOW') return false;
      const status = result.ok === true && result.status === 'received' ? 'received'
        : result.ok === true && result.status === 'completed' ? 'complete'
        : result.status === 'cancelled' ? 'cancelled' : 'failed';
      const expectedCount = section ? bookReadingPinCount(section.pinExportPayload) : pending.pinCount;
      const existing = result.verifiedExisting === undefined ? 0 : result.verifiedExisting;
      const hasDestination = [result.targetNodeId, result.targetGroupId].some(id => typeof id === 'string' && id.trim());
      if (status === 'complete' && (!hasDestination || result.blocked || result.errors?.length ||
          !Number.isInteger(result.imported) || result.imported < 0 || !Number.isInteger(existing) ||
          existing < 0 || result.imported + existing !== expectedCount)) return false;
      let update = { status, targetNodeId: text(result.targetNodeId), imported: Number(result.imported) || 0,
        targetGroupId: text(result.targetGroupId), targetLabel: text(result.targetLabel),
        verifiedExisting: Number(result.verifiedExisting) || 0, error: text(result.error || result.message || (result.errors && result.errors.join('; '))) };
      const terminal = delivery => ['complete', 'failed', 'cancelled'].includes(delivery.status);
      let changed = false;
      if (section) {
        if (terminal(section.delivery)) {
          // A previous attempt may have saved the section before its journal write failed.
          update = section.delivery;
        } else if (!same(section.delivery, { ...section.delivery, ...update })) {
          Object.assign(section.delivery, update);
          writeBookReadingLibrary(lib);
          changed = true;
        }
      }
      const journalPath = pending?.path || (section && ID_PATTERN.test(section.requestId || '') && basePath(section) + '.json');
      if (journalPath) {
        // A synchronous callback arrives before the caller persists its outgoing request.
        const journal = pending?.sending ? null : Runtime.readJSON(journalPath);
        const delivery = pending?.sending ? pending.delivery : journal?.pinnerDelivery;
        if (delivery?.requestId === token && !terminal(delivery) && !same(delivery, { ...delivery, ...update })) {
          Object.assign(delivery, update);
          if (journal) Runtime.writeJSON(journalPath, journal);
          changed = true;
        }
        if (pending && (delivery?.requestId !== token || terminal(update))) owner._mnkbPinnerDeliveries.delete(token);
      }
      if (!changed) return false;
      logPrep(status === 'failed' ? 'ERROR' : 'INFO', 'pinner.reply', 'Pinner 导入结果', { requestId: token, status });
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
  function titleParts(value) {
    if (/^“.+”相关(?:定义|命题|例子|反例|思想方法|问题)$/.test(value.trim())) return [value];
    const headEnd = value.trimStart().startsWith('【') ? value.indexOf('】') + 1 : 0;
    const parts = [];
    let start = 0;
    let depth = 0;
    for (let i = headEnd; i < value.length; i += 1) {
      const char = value[i];
      if ('([{（［｛'.includes(char)) depth += 1;
      else if (depth > 0 && ')]}）］｝'.includes(char)) depth -= 1;
      else if (depth === 0 && (char === ';' || char === '；')) {
        parts.push(value.slice(start, i));
        start = i + 1;
      }
    }
    parts.push(value.slice(start));
    return parts;
  }

  function canonicalTitle(value) {
    const cleaned = cleanTitleText(value);
    if (!cleaned) return '';
    const seen = new Set();
    const parts = [];
    for (const rawSeg of titleParts(cleaned)) {
      if (!rawSeg || /^\{\{.*\}\}$/.test(rawSeg.trim())) continue;
      const norm = normalizeSpaces(rawSeg);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      parts.push(norm);
    }
    return parts.join('; ');
  }
  function canonicalConceptStem(value, role) {
    const canon = canonicalTitle(value);
    if (!canon) return '';
    if (role === '归类') return canon;
    const parts = titleParts(canon).map(normalizeSpaces).filter(Boolean);
    if (parts.length === 0) return '';
    const head = parts[0];
    const bracketCloseIdx = head.indexOf('】');
    const bodyAfterBracket = bracketCloseIdx >= 0 ? head.slice(bracketCloseIdx + 1).trim() : head.trim();
    if (!bodyAfterBracket && parts.length >= 2) {
      return head + '; ' + parts[1];
    }
    return head;
  }
  function mergeUniqueTitleAliases(existingRawTitle, incomingRawTitle) {
    const existingCanon = canonicalTitle(existingRawTitle);
    const incomingCanon = canonicalTitle(incomingRawTitle);
    if (!existingCanon || !incomingCanon) return normalizeSpaces(existingRawTitle);
    const baseSegments = titleParts(String(existingRawTitle || '')).map(s => normalizeSpaces(s)).filter(Boolean);
    const seen = new Set(titleParts(existingCanon).map(normalizeSpaces).filter(Boolean));
    let changed = false;
    for (const seg of titleParts(incomingCanon).map(normalizeSpaces).filter(Boolean)) {
      if (!seen.has(seg)) {
        seen.add(seg);
        baseSegments.push(seg);
        changed = true;
      }
    }
    return changed ? baseSegments.join('; ') : String(existingRawTitle || '');
  }
  function validateLocatorFields(loc, allowTargetRef, declaredSlots) {
    const req = allowTargetRef ? ['targetRef'] : [];
    const opt = ['bookId', 'bookTitle', 'docMd5', 'chapter', 'section', 'itemRef', 'label', 'page', 'printedPage', 'pdfPage', 'pageFraction', 'printedPages', 'pdfPages', 'hasProof', 'note'];
    allowKeys(loc, req, opt);
    if (allowTargetRef) {
      checkRef(loc.targetRef);
      if (isSlot(loc.targetRef) && declaredSlots) {
        need(declaredSlots.has(loc.targetRef), 'chapter-prep-occurrence-slot-missing:' + loc.targetRef);
      }
    }
    if (loc.bookId !== undefined) {
      checkText(loc.bookId, 120);
      need(/^[A-Za-z0-9_.-]{1,120}$/.test(loc.bookId), 'chapter-prep-invalid-locator-bookId:' + loc.bookId);
    }
    if (loc.bookTitle !== undefined) checkText(loc.bookTitle, 400);
    if (loc.docMd5 !== undefined && loc.docMd5 !== '') {
      checkText(loc.docMd5, 128);
      need(/^[A-Fa-f0-9]{16,128}$/.test(loc.docMd5), 'chapter-prep-invalid-locator-docMd5:' + loc.docMd5);
    }
    if (loc.chapter !== undefined) checkText(loc.chapter, 300);
    if (loc.section !== undefined) checkText(loc.section, 300);
    if (loc.itemRef !== undefined) checkText(loc.itemRef, 300);
    if (loc.label !== undefined) checkText(loc.label, 300);
    if (loc.page !== undefined) {
      need(Number.isInteger(loc.page) && loc.page >= 1 && loc.page <= 50000, 'chapter-prep-invalid-locator-page');
    }
    if (loc.printedPage !== undefined) {
      need(Number.isInteger(loc.printedPage) && loc.printedPage >= 1 && loc.printedPage <= 50000, 'chapter-prep-invalid-locator-printedPage');
    }
    if (loc.pdfPage !== undefined) {
      need(Number.isInteger(loc.pdfPage) && loc.pdfPage >= 1 && loc.pdfPage <= 50000, 'chapter-prep-invalid-locator-pdfPage');
    }
    if (loc.pageFraction !== undefined) {
      need(Number.isFinite(loc.pageFraction) && loc.pageFraction >= 0 && loc.pageFraction <= 1
        && (Number.isInteger(loc.pdfPage) || Number.isInteger(loc.page)), 'chapter-prep-invalid-locator-pageFraction');
    }
    if (loc.printedPages !== undefined) checkText(loc.printedPages, 80);
    if (loc.pdfPages !== undefined) checkText(loc.pdfPages, 80);
    if (loc.hasProof !== undefined) need(typeof loc.hasProof === 'boolean', 'chapter-prep-invalid-locator-hasProof');
    if (loc.note !== undefined) checkText(loc.note, 500);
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

  function resolveCardIdentity(owner, requestedId, roleContext, allowMissing = false) {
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
        if (allowMissing && currentId === initialId) return null;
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

  function isThoughtMethodClassificationTitle(rawTitle) {
    const norm = canonicalTitle(rawTitle);
    return /^(?:【归类】\s*)?[“"「『].+[”"」』]\s*相关\s*思想方法(?:;.*)?$/.test(norm);
  }

  function isLegacyClassificationContainerTitle(rawTitle) {
    const norm = canonicalTitle(rawTitle);
    if (/^(?:【归类】\s*)?[“"「『].+[”"」』]\s*[:：]\s*[“"「『].+[”"」』]\s*相关/.test(norm)) return true;
    if (/^(?:【归类】\s*)?[“"「『].+[”"」』]\s*相关(?:\s*(?:性质定理|问题习题|研究进展|思路|总结|定义\s*[（(]\s*总结\s*[）)]|命题\s*[（(]\s*存档\s*[）)]|思想方法\s*[（(]\s*存档\s*[）)]|undefined))?(?:;.*)?$/i.test(norm)) return true;
    if (/^(?:【归类】\s*)?[“"「『]\s*(?:\d{4}[./-]\d{1,2}(?:[./-]\d{1,2})?|(?:📥\s*)?(?:Input|Inbox|输入|上课输入|课后|粗读|待归类|内化|备考|补充|草稿|[一二三四]级标题|undefined))(?=[\s:：”"」』/｜|-]|\b)[^”"」』]*[”"」』]\s*相关/i.test(norm)) return true;
    const singleQuotedMatch = norm.match(/^(?:【归类】\s*)?[“"「『]([^”"」』]+)[”"」』]\s*相关\s*(?:定义|命题|例子|反例|思想方法|问题)(?:;.*)?$/);
    if (singleQuotedMatch && singleQuotedMatch[1].includes('：') && !/的判定：\s*(?:充分条件|等价刻画\/充要条件)$/.test(singleQuotedMatch[1].trim())) {
      return true;
    }
    return false;
  }

  function isUnderHistoryArchiveRoot(owner, rawTitle, wrapped) {
    if (!owner || typeof owner.getHistoryCardRootIds !== 'function' || !wrapped) return false;
    const norm = canonicalTitle(rawTitle);
    if (!/^(?:【归类】\s*)?[“"「『].+[”"」』]\s*相关/.test(norm)) return false;
    let roots;
    try { roots = owner.getHistoryCardRootIds(); } catch (_) { roots = null; }
    if (!Array.isArray(roots) || roots.length === 0) return false;
    const rootSet = new Set(roots.map(r => text(r).trim().toUpperCase()).filter(Boolean));
    const selfId = text(wrapped.noteId).trim().toUpperCase();
    if (!selfId || rootSet.has(selfId)) return false;
    const seen = new Set([selfId]);
    let cur = wrapped.parentNote;
    while (cur) {
      const pid = text(cur.noteId).trim().toUpperCase();
      if (!pid || seen.has(pid)) break;
      if (rootSet.has(pid)) return true;
      seen.add(pid);
      cur = cur.parentNote;
    }
    return false;
  }

  function isRemovableEmptyContainerTitle(rawTitle, wrapped, owner) {
    if (isRequiredKnowledgeContainerTitle(rawTitle)) return true;
    if (T && typeof T.isRequiredPropositionsClassification === 'function' && T.isRequiredPropositionsClassification(wrapped)) return true;
    if (isThoughtMethodClassificationTitle(rawTitle)) return true;
    if (isLegacyClassificationContainerTitle(rawTitle)) return true;
    if (isUnderHistoryArchiveRoot(owner, rawTitle, wrapped)) return true;
    return false;
  }

  function extractExplicitLeafRole(rawTitle) {
    const m = cleanTitleText(rawTitle).trim().match(/^【(定义|命题|例子|反例|思想方法|问题)\s*(?:>>|：)/);
    return m ? m[1] : '';
  }

  function isCompatibleKnowledgeMergeRoles(sourceRole, targetRole) {
    if (!sourceRole || !targetRole || sourceRole === '归类' || targetRole === '归类') return false;
    if (sourceRole === targetRole) return true;
    return (sourceRole === '思想方法' && targetRole === '命题') || (sourceRole === '命题' && targetRole === '思想方法');
  }

  function isCompatibleRoleConversion(fromRole, toRole) {
    if (!fromRole || !toRole || fromRole === toRole) return true;
    return ['命题', '例子', '反例', '思想方法'].includes(fromRole)
      && ['命题', '例子', '反例', '思想方法'].includes(toRole);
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
      const rawTxt = text(c.text || c.markdown || c.q_htext)
        .replace(/\s*<!--mnkb-belonging:\{[^\r\n]*?\}-->/g, '')
        .trim();
      if (!rawTxt) continue;
      if (/^(?:-\s+)?(?:\[.*\]\()?marginnote\d*app:\/\/note\/[A-Za-z0-9_-]+\)?$/.test(rawTxt)) continue;
      return false;
    }
    return true;
  }

  function extractInlineNoteRefs(str) {
    const refs = [];
    const s = String(str || '');
    INLINE_NOTE_LINK_RE.lastIndex = 0;
    let m;
    while ((m = INLINE_NOTE_LINK_RE.exec(s)) !== null) {
      if (m[1]) refs.push(m[1]);
    }
    return refs;
  }

  function resolveInlineNoteLinks(str, resolveRefFn) {
    return String(str || '').replace(INLINE_NOTE_LINK_RE, (_full, ref) => 'marginnote4app://note/' + resolveRefFn(ref));
  }

  function proofTitleRefs(title) {
    if (!/marginnote\d*app:\/\/note\//i.test(title)) return [];
    const refs = [];
    const matched = [];
    const tail = title.replace(/\[([^\[\]\r\n]+)\]\(marginnote[34]app:\/\/note\/(\$slot:[A-Za-z0-9_-]{1,80}|[A-Za-z0-9_-]{1,100})\)/g,
      (link, label, ref) => {
        const withoutMath = label.replace(/\$(?:\\.|[^$\\\r\n])+\$/g, '');
        need(label.trim() && !/\*/.test(label) && !/\\/.test(withoutMath), 'chapter-prep-invalid-proof-title-link-label');
        matched.push(link);
        refs.push(ref);
        return '';
      });
    need(!/marginnote\d*app:\/\/note\//i.test(tail), 'chapter-prep-invalid-proof-title-link');
    if (typeof T.parseMarkdownLinksFromText === 'function') {
      const parsed = T.parseMarkdownLinksFromText(title, { marginNoteOnly: true });
      need(parsed.length === matched.length && parsed.every((link, i) => link.fullMatch === matched[i]), 'chapter-prep-invalid-proof-title-link');
    }
    return refs;
  }

  function resolvedStepTitle(step, resolveRef) {
    const title = text(step.title).trim();
    return resolveRef ? resolveInlineNoteLinks(title, resolveRef) : title;
  }

  function escapeMarkdownLinkLabel(str) {
    return String(str || '').replace(/([\\\[\]])/g, '\\$1').replace(/\r?\n+/g, ' ').trim();
  }

  function collectStepInlineRefs(steps, out = []) {
    for (const step of steps || []) {
      out.push(...extractInlineNoteRefs(step.title));
      for (const p of step.paragraphs || []) {
        for (const ref of extractInlineNoteRefs(p)) out.push(ref);
      }
      if (Array.isArray(step.children) && step.children.length > 0) {
        collectStepInlineRefs(step.children, out);
      }
    }
    return out;
  }

  function isMediaOrDrawingComment(c, cType) {
    if (!c) return false;
    if (c.paint || c.drawing || c.q_hpic || c.image || c.audio) return true;
    return ['AudioNote', 'audioComment', 'PaintNote', 'drawingComment', 'imageComment', 'imageCommentWithDrawing', 'mergedImageComment', 'mergedImageCommentWithDrawing'].includes(String(cType || ''));
  }

  function isProtectedNoteAnnotationTitle(title) {
    const t = normalizeSpaces(text(title));
    if (!t) return false;
    return /^(?:【|反例(?:$|[:：\s])|注记(?:$|[:：\s])|注解(?:$|[:：\s])|注释(?:$|[:：\s]))/.test(t);
  }

  function normalizePinkStepFingerprintText(value, slotMap) {
    return String(value || '')
      .replace(/\r\n?/g, '\n')
      .replace(/\u00A0/g, ' ')
      .replace(/marginnote\d*app:\/\/note\/(\$slot:[A-Za-z0-9_-]+|[A-Za-z0-9_-]{4,80})/gi, (_, target) => {
        const id = slotMap && Object.prototype.hasOwnProperty.call(slotMap, target) ? slotMap[target] : target;
        return 'marginnote4app://note/' + (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? id.toUpperCase() : id);
      })
      .replace(/\s+/g, ' ')
      .trim();
  }

  function sha256Utf8(str) {
    const value = String(str || '');
    if (typeof KnowledgeBasePlanDigest !== 'undefined' && KnowledgeBasePlanDigest && typeof KnowledgeBasePlanDigest.sha256 === 'function') {
      return String(KnowledgeBasePlanDigest.sha256(value) || '').toLowerCase();
    }
    if (typeof MNUtil !== 'undefined' && MNUtil && typeof MNUtil.sha256FromBase64 === 'function' && typeof MNUtil.string2data === 'function') {
      return String(MNUtil.sha256FromBase64(MNUtil.string2data(value).base64Encoding()) || '').toLowerCase();
    }
    prepFail('chapter-prep-sha256-unavailable', 'preview', '宿主缺少 SHA-256 摘要能力，无法校验粉色证明子卡血统指纹');
  }

  function computePinkStepFingerprint(title, paragraphs, slotMap) {
    const normTitle = normalizePinkStepFingerprintText(title, slotMap);
    const normParas = (Array.isArray(paragraphs) ? paragraphs : [])
      .map(p => normalizePinkStepFingerprintText(p, slotMap))
      .filter(Boolean);
    return sha256Utf8(normTitle + '\n---\n' + normParas.join('\n\n'));
  }

  function pinkFingerprintSource(raw) {
    const rawTitle = (raw && (raw.noteTitle || raw.title)) || '';
    const rawComments = (T && typeof T.getSafeComments === 'function')
      ? T.getSafeComments(raw, true)
      : Array.from((raw && (raw.comments || (raw.note && raw.note.comments))) || []);
    const paras = rawComments.map(cm => {
      const detail = cm && (cm.detail || cm);
      return text(detail && (detail.text || detail.q_htext) || cm && cm.text);
    }).filter(Boolean);
    return { title: rawTitle, paragraphs: paras };
  }

  function computeLivePinkNoteFingerprint(raw) {
    const source = pinkFingerprintSource(raw);
    return computePinkStepFingerprint(source.title, source.paragraphs);
  }

  function isNoteInReviewProtected(raw) {
    if (!raw) return false;
    if (raw.isInReview === true || raw.inReview === true) return true;
    if (raw.note && (raw.note.isInReview === true || raw.note.inReview === true)) return true;
    const rawId = text(raw.noteId || (raw.note && raw.note.noteId)).trim();
    if (rawId && typeof MNUtil !== 'undefined' && MNUtil && typeof MNUtil.isNoteInReview === 'function') {
      try {
        if (MNUtil.isNoteInReview(rawId) === true) return true;
      } catch (_) { return true; }
    }
    return false;
  }

  function hasExternalBacklinkProtected(raw) {
    if (!raw) return false;
    if (raw.hasExternalBacklinks === true) return true;
    if (raw.note && raw.note.hasExternalBacklinks === true) return true;
    const backLinks = raw.backLinks || (raw.note && raw.note.backLinks);
    if (Array.isArray(backLinks) && backLinks.length > 0) return true;
    const linkedNotes = raw.linkedNotes || (raw.note && raw.note.linkedNotes);
    if (Array.isArray(linkedNotes) && linkedNotes.length > 0) return true;
    return false;
  }

  function isPureUnmergedPinkStepCandidate(raw) {
    if (!raw) return false;
    const colorIdx = Number(raw.colorIndex !== undefined ? raw.colorIndex : (raw.note && raw.note.colorIndex));
    if (colorIdx !== PROOF_STEP_COLOR_INDEX) return false;
    if (text(raw.excerptText).trim() || raw.excerptPic ||
        (raw.note && (text(raw.note.excerptText).trim() || raw.note.excerptPic))) return false;
    if (T && typeof T.isClassificationNote === 'function' && T.isClassificationNote(raw)) return false;
    if (T && typeof T.isKnowledgeNote === 'function' && T.isKnowledgeNote(raw)) return false;
    if (raw.sameStudySetReference) return false;
    if (isProtectedNoteAnnotationTitle(raw.noteTitle || raw.title)) return false;
    if (isNoteInReviewProtected(raw)) return false;
    if (hasExternalBacklinkProtected(raw)) return false;
    const rawComments = (T && typeof T.getSafeComments === 'function')
      ? T.getSafeComments(raw, true)
      : Array.from(raw.comments || (raw.note && raw.note.comments) || []);
    for (const cm of rawComments) {
      if (!cm) continue;
      const detail = cm.detail || cm;
      const cType = T && typeof T.getSafeCommentType === 'function' ? T.getSafeCommentType(cm) : String(cm.type || detail.type || '');
      if (detail.type === 'LinkNote' || detail.type === 'linkComment' || !['TextNote', 'textComment', 'markdownComment'].includes(cType) ||
          detail.q_htext || detail.q_hblank || isMediaOrDrawingComment(detail, cType) ||
          /^\s*<!--mnkb-proof-(?:tree|restore):/.test(text(detail.text))) return false;
    }
    return true;
  }

  function collectPurePinkStepSubtreeIds(rootRaw, out = [], seen = new Set()) {
    if (!isPureUnmergedPinkStepCandidate(rootRaw)) return null;
    const rootId = text(rootRaw.noteId || (rootRaw.note && rootRaw.note.noteId));
    if (!rootId || seen.has(rootId)) return out;
    seen.add(rootId);
    const children = Array.from((rootRaw && (rootRaw.childNotes || (rootRaw.note && rootRaw.note.childNotes))) || []);
    for (const ch of children) {
      if (!collectPurePinkStepSubtreeIds(ch, out, seen)) return null;
    }
    out.push(rootId);
    return out;
  }

  function collectDirectPurePinkChildren(parentWrappedOrRaw) {
    const children = Array.from((parentWrappedOrRaw && (parentWrappedOrRaw.childNotes || (parentWrappedOrRaw.note && parentWrappedOrRaw.note.childNotes))) || []);
    return children.filter(ch => {
      const ids = collectPurePinkStepSubtreeIds(ch, []);
      return !!(ids && ids.length > 0);
    });
  }

  function isSubtreeMatchedByFingerprints(rootRaw, legacyFingerprintSet, seen = new Set()) {
    if (!rootRaw) return false;
    const rootId = text(rootRaw.noteId || (rootRaw.note && rootRaw.note.noteId));
    if (!rootId || seen.has(rootId)) return true;
    seen.add(rootId);
    const source = pinkFingerprintSource(rootRaw);
    const matched = legacyFingerprintSet ? legacyFingerprintSet.has(computePinkStepFingerprint(source.title, source.paragraphs))
      : ![source.title, ...source.paragraphs].some(value => /marginnote\d*app:\/\/note\//i.test(value));
    if (!matched) return false;
    const children = Array.from((rootRaw && (rootRaw.childNotes || (rootRaw.note && rootRaw.note.childNotes))) || []);
    for (const ch of children) {
      if (!isSubtreeMatchedByFingerprints(ch, legacyFingerprintSet, seen)) return false;
    }
    return true;
  }

  function collectVerifiedPinkProofSubtrees(targetWrapped, options = {}) {
    const legacyFingerprintSet = options.legacyFingerprintSet instanceof Set && options.legacyFingerprintSet.size > 0
      ? options.legacyFingerprintSet
      : null;
    const children = Array.from((targetWrapped && (targetWrapped.childNotes || (targetWrapped.note && targetWrapped.note.childNotes))) || []);
    const verifiedRoots = [];
    const verifiedDeleteIds = [];
    const protectedChildIds = [];
    const unverifiedProtectedIds = [];
    for (const rawCh of children) {
      if (!rawCh) continue;
      const subIds = collectPurePinkStepSubtreeIds(rawCh, []);
      if (!subIds || subIds.length === 0) {
        const chId = text(rawCh.noteId || (rawCh.note && rawCh.note.noteId));
        if (chId) protectedChildIds.push(chId);
        continue;
      }
      if (isSubtreeMatchedByFingerprints(rawCh, legacyFingerprintSet)) {
        verifiedRoots.push(rawCh);
        verifiedDeleteIds.push(...subIds);
      } else {
        unverifiedProtectedIds.push(...subIds);
      }
    }
    // Without link lineage, a remaining unlinked sibling is not a substitute for a protected root.
    if (!legacyFingerprintSet && unverifiedProtectedIds.length) {
      return { verifiedRoots: [], verifiedDeleteIds: [], protectedChildIds,
        unverifiedProtectedIds: unverifiedProtectedIds.concat(verifiedDeleteIds) };
    }
    return { verifiedRoots, verifiedDeleteIds, protectedChildIds, unverifiedProtectedIds };
  }

  function collectReplaceablePinkProofNodes(targetWrapped) {
    const { verifiedDeleteIds, protectedChildIds } = collectVerifiedPinkProofSubtrees(targetWrapped);
    return { deleteIds: verifiedDeleteIds, protectedChildIds };
  }

  function pinkReplacementSnapshot(roots, seen = new Set()) {
    return roots.filter(Boolean).map(raw => {
      const id = text(raw.noteId || (raw.note && raw.note.noteId));
      need(id && !seen.has(id), 'chapter-prep-invalid-pink-tree:' + id);
      seen.add(id);
      return {
        id,
        content: pinkFingerprintSource(raw),
        children: pinkReplacementSnapshot(Array.from(raw.childNotes || (raw.note && raw.note.childNotes) || []), seen)
      };
    });
  }

  function pinkReplacementOptions(tree) {
    return {legacyFingerprintSet: new Set(tree.legacyStepFingerprints || [])};
  }

  function arePinkTreesIsomorphic(liveRoots, steps) {
    if (!Array.isArray(liveRoots) || !Array.isArray(steps) || liveRoots.length !== steps.length) {
      return false;
    }
    for (let i = 0; i < steps.length; i++) {
      const liveRaw = liveRoots[i];
      const step = steps[i];
      if (!liveRaw || !step) return false;
      const liveSubChildren = collectDirectPurePinkChildren(liveRaw);
      const stepChildren = Array.isArray(step.children) ? step.children : [];
      if (!arePinkTreesIsomorphic(liveSubChildren, stepChildren)) return false;
    }
    return true;
  }

  function countProofStepNodes(steps) {
    let count = 0;
    for (const step of Array.isArray(steps) ? steps : []) {
      count += 1;
      if (Array.isArray(step.children) && step.children.length > 0) {
        count += countProofStepNodes(step.children);
      }
    }
    return count;
  }

  function stepMatchesExistingPinkNode(rawCh, step, resolveRefFn) {
    if (!rawCh || !step) return false;
    const chTitle = normalizeSpaces(text(rawCh.noteTitle || rawCh.title));
    const stepTitle = normalizeSpaces(resolvedStepTitle(step, resolveRefFn));
    if (chTitle !== stepTitle) return false;
    const expectedParas = (step.paragraphs || []).map(p => {
      const trimmed = String(p || '').trim();
      return normalizeSpaces(resolveRefFn ? resolveInlineNoteLinks(trimmed, resolveRefFn) : trimmed);
    });
    const rawComments = (T && typeof T.getSafeComments === 'function')
      ? T.getSafeComments(rawCh, true)
      : Array.from(rawCh.comments || (rawCh.note && rawCh.note.comments) || []);
    const actualParas = rawComments
      .map(cm => normalizeSpaces(text(cm && cm.text)))
      .filter(Boolean);
    if (actualParas.length !== expectedParas.length) return false;
    for (let pi = 0; pi < expectedParas.length; pi++) {
      if (actualParas[pi] !== expectedParas[pi]) return false;
    }
    const subChildren = collectDirectPurePinkChildren(rawCh);
    const expectedChildren = Array.isArray(step.children) ? step.children : [];
    return stepsMatchExistingPinkRoots(subChildren, expectedChildren, resolveRefFn);
  }

  function stepsMatchExistingPinkRoots(purePinkRoots, steps, resolveRefFn) {
    if (!Array.isArray(purePinkRoots) || !Array.isArray(steps) || purePinkRoots.length !== steps.length) {
      return false;
    }
    for (let i = 0; i < steps.length; i++) {
      if (!stepMatchesExistingPinkNode(purePinkRoots[i], steps[i], resolveRefFn)) return false;
    }
    return true;
  }

  function hasExistingPinkProofSubtree(target, tree, resolveRef) {
    const roots = collectDirectPurePinkChildren(target);
    const complete = pinkRootsAlreadySatisfyPlan(roots, tree.steps, resolveRef);
    if (!complete) {
      const overlap = roots.some(root => tree.steps.some(step => {
        const title = normalizeSpaces(resolvedStepTitle(step, resolveRef));
        if (title) return normalizeSpaces(text(root.noteTitle || root.title)) === title;
        const first = (step.paragraphs || [])[0];
        return first && !text(root.noteTitle || root.title).trim() &&
          Array.from(root.comments || []).some(c => normalizeSpaces(text(c.text)) === normalizeSpaces(resolveInlineNoteLinks(first, resolveRef)));
      }));
      need(!overlap, 'chapter-prep-partial-proof-tree:' + tree.targetRef);
    }
    return complete;
  }

  function pinkRootsAlreadySatisfyPlan(purePinkRoots, steps, resolveRefFn, verifiedRoots) {
    if (!Array.isArray(purePinkRoots) || !Array.isArray(steps) || steps.length === 0 || purePinkRoots.length < steps.length) {
      return false;
    }
    const matchedIds = new Set();
    let cursor = 0;
    for (let j = 0; j < steps.length; j++) {
      let foundIdx = -1;
      for (let idx = cursor; idx < purePinkRoots.length; idx++) {
        if (stepMatchesExistingPinkNode(purePinkRoots[idx], steps[j], resolveRefFn)) {
          foundIdx = idx;
          break;
        }
      }
      if (foundIdx === -1) return false;
      const matchedId = text(
        purePinkRoots[foundIdx] && (purePinkRoots[foundIdx].noteId || (purePinkRoots[foundIdx].note && purePinkRoots[foundIdx].note.noteId))
      ).trim();
      if (matchedId) matchedIds.add(matchedId);
      cursor = foundIdx + 1;
    }
    if (Array.isArray(verifiedRoots)) {
      for (let vi = 0; vi < verifiedRoots.length; vi++) {
        const vid = text(
          verifiedRoots[vi] && (verifiedRoots[vi].noteId || (verifiedRoots[vi].note && verifiedRoots[vi].note.noteId))
        ).trim();
        if (vid && !matchedIds.has(vid)) return false;
      }
    }
    return true;
  }

  function inspectProofFieldState(wrapped) {
    const role = (T && typeof T.getNoteType === 'function' && (T.getNoteType(wrapped, true, false) || T.getNoteType(wrapped, true))) || '命题';
    const fieldName = (T && typeof T.resolveFieldName === 'function') ? T.resolveFieldName('证明', role) : '证明';
    const comments = (T && typeof T.getSafeComments === 'function')
      ? T.getSafeComments(wrapped, true)
      : (Array.isArray(wrapped && wrapped.comments) ? wrapped.comments : []);
    let indices = null;
    let headerIndex = -1;
    let fieldFound = false;
    if (T && typeof T.findFieldObjectByNormalizedName === 'function') {
      const fieldObj = T.findFieldObjectByNormalizedName(wrapped, fieldName);
      if (fieldObj) {
        headerIndex = fieldObj.index;
        fieldFound = true;
        if (Array.isArray(fieldObj.excludingFieldBlockIndexArr)) {
          indices = fieldObj.excludingFieldBlockIndexArr.slice();
        }
      }
    }
    if (indices === null) {
      indices = [];
      let inField = false;
      for (let i = 0; i < comments.length; i++) {
        const cm = comments[i];
        const cType = (T && typeof T.getSafeCommentType === 'function') ? T.getSafeCommentType(cm) : String((cm && cm.type) || '');
        const rawTxt = normalizeSpaces(cm && (cm.text || cm.q_htext || ''));
        if (['HtmlNote', 'HtmlComment', 'htmlComment'].includes(cType)) {
          if (rawTxt === fieldName) {
            headerIndex = i;
            fieldFound = true;
            inField = true;
          } else if (inField) {
            break;
          }
          continue;
        }
        if (inField) indices.push(i);
      }
    }
    let hasAnyContent = false;
    let hasMedia = false;
    let canRewrite = true;
    const snapshotItems = [];
    for (const idx of indices) {
      const cm = comments[idx];
      if (!cm) continue;
      const cType = (T && typeof T.getSafeCommentType === 'function') ? T.getSafeCommentType(cm) : String((cm && cm.type) || '');
      const detail = cm.detail || cm;
      const txt = text(detail.text || detail.q_htext).trim();
      if (!['TextNote','textComment','markdownComment','linkComment'].includes(cType) ||
          /^\s*<!--mnkb-proof-(?:tree|restore):/.test(txt)) canRewrite = false;
      const nativeLink = ['linkComment', 'LinkNote'].includes(cType) || ['linkComment', 'LinkNote'].includes(detail.type);
      snapshotItems.push(nativeLink ? { cType, txt, nativeLinkId: text(detail.noteid || detail.noteId) } : { cType, txt });
      if (isMediaOrDrawingComment(detail, cType)) {
        hasMedia = true;
        hasAnyContent = true;
        continue;
      }
      if (cType === 'linkComment' || cType === 'LinkNote' || cType === 'mergedTextComment') {
        hasAnyContent = true;
        continue;
      }
      if (txt.length > 0 || !canRewrite) hasAnyContent = true;
    }
    return { role, fieldName, fieldFound, headerIndex, indices, hasAnyContent, hasMedia, canRewrite, snapshotItems };
  }

  function classifyParentProofFieldForOverview(pState, tree, resolveRefFn) {
    const rawOv = typeof tree.parentOverviewParagraph === 'string' ? tree.parentOverviewParagraph.trim() : '';
    const desiredOverview = rawOv
      ? (resolveRefFn ? resolveInlineNoteLinks(rawOv, resolveRefFn) : rawOv)
      : '';
    const desiredFp = desiredOverview ? computePinkStepFingerprint('', [desiredOverview]) : '';
    if (!pState || !pState.fieldFound) {
      return { status: 'missing-field', desiredOverview, existingIndex: -1 };
    }
    if (!pState.hasAnyContent) {
      return { status: 'empty', desiredOverview, existingIndex: -1 };
    }
    if (pState.canRewrite && !pState.hasMedia && Array.isArray(pState.indices) && pState.indices.length === 1) {
      const item = pState.snapshotItems && pState.snapshotItems[0];
      if (item && Object.prototype.hasOwnProperty.call(item, 'nativeLinkId')) return { status: 'protected-non-empty', desiredOverview, existingIndex: -1 };
      const actualTxt = item && item.txt || '';
      const actualFp = computePinkStepFingerprint('', [actualTxt]);
      if (desiredFp && actualFp === desiredFp) {
        return { status: 'already-matches', desiredOverview, existingIndex: pState.indices[0] };
      }
      if (tree.legacyParentOverviewFingerprint && actualFp === tree.legacyParentOverviewFingerprint) {
        return { status: 'verified-legacy-overview', desiredOverview, existingIndex: pState.indices[0] };
      }
    }
    return { status: 'protected-non-empty', desiredOverview, existingIndex: -1 };
  }

  function appendMarkdownToNote(wrapped, mdText) {
    if (wrapped && typeof wrapped.appendMarkdownComment === 'function') {
      wrapped.appendMarkdownComment(mdText);
      return;
    }
    if (wrapped && wrapped.note && typeof wrapped.note.appendMarkdownComment === 'function') {
      wrapped.note.appendMarkdownComment(mdText);
      return;
    }
    if (wrapped && typeof wrapped.appendTextComment === 'function') {
      wrapped.appendTextComment(mdText);
      return;
    }
    if (wrapped && wrapped.note && typeof wrapped.note.appendTextComment === 'function') {
      wrapped.note.appendTextComment(mdText);
      return;
    }
    prepFail('chapter-prep-markdown-comment-unavailable', 'apply', '宿主不支持追加 Markdown 评论');
  }

  function replaceProofParagraphs(note, field, paragraphs, keepExisting = false) {
    // The field parser uses manager positions. Native insertion and removal
    // use raw positions and must stay within this particular header's block.
    const managerIndices = [field.headerIndex, ...field.indices];
    const rawRows = () => Array.from(note.comments || []);
    const positions = typeof T.getRawCommentIndicesForManagerIndices === 'function'
      ? T.getRawCommentIndicesForManagerIndices(note, managerIndices) : managerIndices;
    let length = rawRows().length;
    need(positions.length === managerIndices.length && positions.every((v,i) =>
      Number.isSafeInteger(v) && v >= 0 && v < length && (!i || positions[i-1] < v)),
      'chapter-prep-invalid-proof-comment-positions');
    need(typeof note.appendMarkdownComment === 'function' && typeof note.removeCommentByIndex === 'function',
      'chapter-prep-proof-comment-write-unavailable');
    let insertAt = positions[positions.length - 1] + 1;
    for (const paragraph of paragraphs) {
      note.appendMarkdownComment(paragraph, insertAt);
      const rows = rawRows(), row = rows[insertAt];
      need(rows.length === length + 1 && row && row.text === paragraph && (row.markdown || row.type === 'markdownComment'),
        'chapter-prep-proof-insert-readback-failed');
      length = rows.length;
      insertAt++;
    }
    // At this point the replacements are readable and the original indices
    // still address the same comments, even when insertion moved other rows.
    const priorText = field.snapshotItems.map(item => item.txt);
    const combined = priorText.concat(paragraphs);
    const fieldText = () => inspectProofFieldState(note).snapshotItems.map(item => item.txt);
    need(same(fieldText(),combined), 'chapter-prep-proof-insert-readback-failed');
    if (keepExisting) return;
    for (let i = positions.length - 1; i > 0; i--) {
      note.removeCommentByIndex(positions[i]);
      length--;
      need(rawRows().length === length, 'chapter-prep-proof-remove-readback-failed');
    }
    need(same(fieldText(),paragraphs), 'chapter-prep-proof-field-readback-failed');
  }

  function mergeCallerIds(dm) {
    return [...new Set([...(dm.incomingCallerIds || []), ...(dm.restoreCallerLinksAfter || []).map(a => a.callerId)])];
  }

  function commentLinksTo(cm, noteId) {
    if (!cm) return false;
    const id = noteId.toUpperCase();
    return text(cm.noteid || cm.noteId).toUpperCase() === id ||
      extractInlineNoteRefs(text(cm.text || cm.q_htext).toLowerCase()).some(ref => ref.toUpperCase() === id);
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
    for (const dm of plan.duplicateMerges || []) {
      ids.add(dm.sourceId);
      ids.add(dm.targetId);
      for (const cid of mergeCallerIds(dm)) ids.add(cid);
    }
    for (const tree of plan.proofTrees || []) {
      if (!isSlot(tree.targetRef)) ids.add(tree.targetRef);
      for (const rRef of tree.requiredRefs || []) {
        if (!isSlot(rRef)) ids.add(rRef);
      }
      for (const lRef of collectStepInlineRefs(tree.steps)) {
        if (!isSlot(lRef)) ids.add(lRef);
      }
    }
    for (const upg of plan.proofUpgrades || []) {
      ids.add(upg.noteId);
      for (const p of upg.paragraphs || []) {
        for (const lRef of extractInlineNoteRefs(p)) {
          if (!isSlot(lRef)) ids.add(lRef);
        }
      }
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
      allowKeys(plan, ['schema', 'requestId', 'indexSources', 'scopedCleanups', 'newClassifications', 'newLeafShells'], ['meta', 'pinPlan', 'proofTrees', 'proofUpgrades', 'duplicateMerges', 'sourceOccurrences']);
      need(plan.schema === 'mnkb.chapter-prep.v1', 'chapter-prep-unsupported-schema');
      checkId(plan.requestId);
      if (plan.meta !== undefined) {
        need(isPlainObject(plan.meta), 'chapter-prep-invalid-meta');
        if (plan.meta.sectionId !== undefined) checkId(plan.meta.sectionId);
        if (plan.meta.sectionIds !== undefined) {
          need(isPlainObject(plan.meta.sectionIds), 'chapter-prep-invalid-section-ids');
          for (const [folder, section] of Object.entries(plan.meta.sectionIds)) { checkId(folder); checkId(section); }
        }
      }
      need(Array.isArray(plan.indexSources) && new Set(plan.indexSources).size === plan.indexSources.length && plan.indexSources.every(s => SOURCES.includes(s)), 'chapter-prep-invalid-index-sources');
      need(Array.isArray(plan.scopedCleanups) && plan.scopedCleanups.length <= 2000, 'chapter-prep-cleanup-limit');
      need(Array.isArray(plan.newClassifications) && plan.newClassifications.length <= 1500, 'chapter-prep-classification-limit');
      need(Array.isArray(plan.newLeafShells) && plan.newLeafShells.length <= 2000, 'chapter-prep-leaf-limit');
      if (plan.proofTrees !== undefined) {
        need(Array.isArray(plan.proofTrees) && plan.proofTrees.length <= 2000, 'chapter-prep-proof-trees-limit');
      }
      if (plan.proofUpgrades !== undefined) {
        need(Array.isArray(plan.proofUpgrades) && plan.proofUpgrades.length <= 800, 'chapter-prep-proof-upgrades-limit');
      }
      const duplicateMerges = plan.duplicateMerges || [];
      if (plan.duplicateMerges !== undefined) {
        need(Array.isArray(plan.duplicateMerges) && plan.duplicateMerges.length <= 600, 'chapter-prep-duplicate-merges-limit');
      }
      if (plan.sourceOccurrences !== undefined) {
        need(Array.isArray(plan.sourceOccurrences) && plan.sourceOccurrences.length <= 5000, 'chapter-prep-source-occurrences-limit');
      }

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
        if (leaf.sourceLocator !== undefined) validateLocatorFields(leaf.sourceLocator, false, null);
        declaredSlots.set(leaf.slotId, { slotId: leaf.slotId, kind: 'leaf', role: leaf.role, parentId: leaf.parentId, title: leaf.title });
      }

      // Verify all $slot parent references exist and form a strict DAG (allowing 归类 -> 定义 -> 归类 -> 命题 interleaving)
      topologicalSlots(declaredSlots);

      const reusedSlots = plan.meta && plan.meta.reuseSlotsFrom;
      if (reusedSlots !== undefined) {
        need(isPlainObject(reusedSlots), 'chapter-prep-invalid-reuse-slots');
        const proofTargets = new Set((plan.proofTrees || []).map(tree => tree.targetRef));
        for (const [slotId, ownerId] of Object.entries(reusedSlots)) {
          checkId(ownerId);
          const leaf = plan.newLeafShells.find(spec => spec.slotId === slotId);
          need(ownerId !== plan.requestId && leaf && !proofTargets.has(slotId) && !(leaf.links || []).length,
            'chapter-prep-invalid-reuse-slot:' + slotId);
        }
      }

      for (const occ of plan.sourceOccurrences || []) {
        validateLocatorFields(occ, true, declaredSlots);
      }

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
          ? ['expectedTitle', 'expectedParentId', 'reason', 'optional']
          : ['expectedTitle', 'expectedParentId', 'expectedTargetTitle', 'reason', 'optional', 'applyTemplate'];
        allowKeys(op, req, optKeys);
        checkId(op.noteId);
        if (op.optional !== undefined) need(typeof op.optional === 'boolean', 'chapter-prep-invalid-cleanup-optional');
        if (op.applyTemplate !== undefined) need(typeof op.applyTemplate === 'boolean', 'chapter-prep-invalid-cleanup-apply-template');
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

      const seenMergeSources = new Set();
      const seenMergeTargets = new Set();
      for (const dm of duplicateMerges) {
        allowKeys(dm, ['sourceId', 'targetId'], ['expectedSourceTitle', 'expectedTargetTitle', 'incomingCallerIds', 'restoreCallerLinksAfter', 'reason', 'optional']);
        checkId(dm.sourceId);
        checkId(dm.targetId);
        need(dm.sourceId !== dm.targetId, 'chapter-prep-self-merge:' + dm.sourceId);
        need(!seenMergeSources.has(dm.sourceId), 'chapter-prep-duplicate-merge-source:' + dm.sourceId);
        need(!seenCleanup.has(dm.sourceId), 'chapter-prep-merge-source-in-cleanup:' + dm.sourceId);
        if (dm.optional !== undefined) need(typeof dm.optional === 'boolean', 'chapter-prep-invalid-merge-optional');
        if (dm.expectedSourceTitle !== undefined) checkText(dm.expectedSourceTitle);
        if (dm.expectedTargetTitle !== undefined) checkText(dm.expectedTargetTitle);
        if (dm.incomingCallerIds !== undefined) {
          need(Array.isArray(dm.incomingCallerIds) && dm.incomingCallerIds.length <= 200, 'chapter-prep-invalid-incoming-callers');
          for (const cid of dm.incomingCallerIds) checkId(cid);
        }
        if (dm.restoreCallerLinksAfter !== undefined) {
          need(Array.isArray(dm.restoreCallerLinksAfter) && dm.restoreCallerLinksAfter.length <= 50, 'chapter-prep-invalid-restore-caller-links');
          for (const item of dm.restoreCallerLinksAfter) {
            allowKeys(item, ['callerId', 'afterNoteId'], []);
            checkId(item.callerId);
            checkId(item.afterNoteId);
          }
        }
        seenMergeSources.add(dm.sourceId);
        seenMergeTargets.add(dm.targetId);
      }
      for (const srcId of seenMergeSources) {
        need(!seenMergeTargets.has(srcId), 'chapter-prep-merge-chain-forbidden:' + srcId);
      }

      if (plan.pinPlan !== undefined && plan.pinPlan !== null) {
        allowKeys(plan.pinPlan, ['packageId', 'folderDisplayName', 'groups', 'items'], ['targetNodeId', 'folderNodeId', 'placement', 'folders']);
        checkId(plan.pinPlan.packageId);
        checkText(plan.pinPlan.folderDisplayName, 400);
        need(plan.pinPlan.folderDisplayName.trim().length > 0, 'chapter-prep-empty-folder-name');
        if (plan.pinPlan.targetNodeId !== undefined && plan.pinPlan.targetNodeId !== '') checkText(plan.pinPlan.targetNodeId, 200);
        if (plan.pinPlan.folderNodeId !== undefined && plan.pinPlan.folderNodeId !== '') checkId(plan.pinPlan.folderNodeId);
        const rootFolderId = (plan.pinPlan.folderNodeId !== undefined && plan.pinPlan.folderNodeId !== '')
          ? plan.pinPlan.folderNodeId
          : ('prep_folder_' + plan.requestId.replace(/[^A-Za-z0-9_]/g, '_'));
        need(rootFolderId !== '__root__', 'chapter-prep-reserved-folder-id');
        if (plan.pinPlan.placement !== undefined && plan.pinPlan.placement !== '') {
          need(plan.pinPlan.placement === 'current' || plan.pinPlan.placement === 'new', 'chapter-prep-invalid-pin-placement');
        }
        const rawFolders = plan.pinPlan.folders === undefined ? [] : plan.pinPlan.folders;
        need(Array.isArray(rawFolders) && rawFolders.length <= 200, 'chapter-prep-invalid-folders');
        if (rawFolders.length > 0 && plan.pinPlan.placement === 'current') {
          need(false, 'chapter-prep-multi-folder-requires-new-placement');
        }
        const folderIds = new Set([rootFolderId]);
        const folderParentMap = new Map([[rootFolderId, '']]);
        for (const fld of rawFolders) {
          allowKeys(fld, ['id', 'name'], ['parentFolderId', 'order']);
          checkId(fld.id);
          need(fld.id !== '__root__' && !folderIds.has(fld.id), 'chapter-prep-duplicate-folder:' + fld.id);
          folderIds.add(fld.id);
          checkText(fld.name, 300);
          need(fld.name.trim().length > 0, 'chapter-prep-empty-subfolder-name:' + fld.id);
          if (fld.parentFolderId !== undefined && fld.parentFolderId !== '') checkId(fld.parentFolderId);
          if (fld.order !== undefined) need(Number.isFinite(fld.order), 'chapter-prep-invalid-folder-order:' + fld.id);
          folderParentMap.set(fld.id, (fld.parentFolderId !== undefined && fld.parentFolderId !== '') ? fld.parentFolderId : rootFolderId);
        }
        for (const fld of rawFolders) {
          let cur = folderParentMap.get(fld.id);
          need(folderIds.has(cur), 'chapter-prep-dangling-parent-folder:' + cur);
          const seenF = new Set([fld.id]);
          let fDepth = 1;
          while (cur) {
            need(!seenF.has(cur), 'chapter-prep-folder-cycle:' + fld.id);
            seenF.add(cur);
            fDepth++;
            need(fDepth <= 6, 'chapter-prep-folder-depth-exceeded:' + fld.id);
            cur = folderParentMap.get(cur) || '';
          }
        }
        need(Array.isArray(plan.pinPlan.groups) && plan.pinPlan.groups.length <= 500, 'chapter-prep-invalid-groups');
        const groupIds = new Set();
        const groupObjMap = new Map();
        for (const grp of plan.pinPlan.groups) {
          allowKeys(grp, ['id', 'name'], ['parentGroupId', 'order', 'folderId']);
          checkId(grp.id);
          need(!groupIds.has(grp.id), 'chapter-prep-duplicate-group:' + grp.id);
          groupIds.add(grp.id);
          groupObjMap.set(grp.id, grp);
          checkText(grp.name, 300);
          if (grp.parentGroupId !== undefined && grp.parentGroupId !== '') checkId(grp.parentGroupId);
          if (grp.folderId !== undefined && grp.folderId !== '') {
            checkId(grp.folderId);
            need(folderIds.has(grp.folderId), 'chapter-prep-unknown-group-folder:' + grp.folderId);
          }
        }
        for (const grp of plan.pinPlan.groups) {
          if (grp.parentGroupId) need(groupIds.has(grp.parentGroupId), 'chapter-prep-dangling-parent-group:' + grp.parentGroupId);
        }
        const groupFolderMap = new Map();
        function resolveGrpFolder(gid, trail) {
          if (groupFolderMap.has(gid)) return groupFolderMap.get(gid);
          need(!trail.has(gid), 'chapter-prep-group-cycle:' + gid);
          trail.add(gid);
          const gObj = groupObjMap.get(gid);
          const explicitFld = (gObj.folderId !== undefined && gObj.folderId !== '') ? gObj.folderId : '';
          if (gObj.parentGroupId) {
            const parentFld = resolveGrpFolder(gObj.parentGroupId, trail);
            if (explicitFld) need(explicitFld === parentFld, 'chapter-prep-cross-folder-parent-group:' + gid);
            groupFolderMap.set(gid, parentFld);
            return parentFld;
          }
          const resolvedFld = explicitFld || rootFolderId;
          groupFolderMap.set(gid, resolvedFld);
          return resolvedFld;
        }
        for (const grp of plan.pinPlan.groups) resolveGrpFolder(grp.id, new Set());
        need(Array.isArray(plan.pinPlan.items) && plan.pinPlan.items.length > 0 && plan.pinPlan.items.length <= 3500, 'chapter-prep-invalid-pin-items');
        const itemIds = new Set();
        for (const item of plan.pinPlan.items) {
          allowKeys(item, ['itemId', 'type'], ['cardRef', 'pinTitle', 'groupId', 'folderId', 'text', 'url', 'stripLeadingSequence', 'note', 'sourceLocator']);
          if (item.sourceLocator !== undefined) validateLocatorFields(item.sourceLocator, false, null);
          checkId(item.itemId);
          need(!itemIds.has(item.itemId), 'chapter-prep-duplicate-pin-item:' + item.itemId);
          itemIds.add(item.itemId);
          need(['card', 'text', 'link'].includes(item.type), 'chapter-prep-unsupported-pin-type:' + item.type);
          if (item.groupId !== undefined && item.groupId !== '') need(groupIds.has(item.groupId), 'chapter-prep-unknown-pin-group:' + item.groupId);
          if (item.folderId !== undefined && item.folderId !== '') {
            checkId(item.folderId);
            need(folderIds.has(item.folderId), 'chapter-prep-unknown-pin-folder:' + item.folderId);
            if (item.groupId !== undefined && item.groupId !== '') {
              need(groupFolderMap.get(item.groupId) === item.folderId, 'chapter-prep-pin-group-folder-mismatch:' + item.itemId);
            }
          }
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
      }

      const MAX_PROOF_TREE_DEPTH = 24;
      const proofTrees = plan.proofTrees || [];
      const seenProofTargets = new Set();
      function validateStepNodes(nodes, depth, counter, treeTargetRef, mode) {
        need(depth <= MAX_PROOF_TREE_DEPTH, 'chapter-prep-proof-depth-exceeded:' + treeTargetRef);
        for (const step of nodes) {
          counter.count += 1;
          need(counter.count <= 80, 'chapter-prep-proof-node-limit:' + treeTargetRef);
          allowKeys(step, [], ['title', 'paragraphs', 'children']);
          const rawTitle = step.title === undefined ? '' : step.title;
          checkText(rawTitle, 2000);
          const trimmedTitle = rawTitle.trim();
          if (step.children !== undefined) {
            need(Array.isArray(step.children), 'chapter-prep-invalid-proof-children');
          }
          const hasChildren = Array.isArray(step.children) && step.children.length > 0;
          if (mode === 'outline' || hasChildren) {
            need(trimmedTitle.length > 0, 'chapter-prep-empty-proof-step-title');
          }
          const titleRefs = proofTitleRefs(trimmedTitle);
          if (trimmedTitle.length > 0) {
            need(!/<span\b/i.test(trimmedTitle), 'chapter-prep-proof-title-html-forbidden:' + trimmedTitle.slice(0, 60));
            const looksReserved = /^【.{1,4}\s*(?:>>|：)/.test(trimmedTitle)
              || isRequiredKnowledgeContainerTitle(trimmedTitle)
              || !!(T && typeof T.isClassificationNote === 'function' && T.isClassificationNote({ noteTitle: trimmedTitle, title: trimmedTitle }));
            need(!looksReserved, 'chapter-prep-proof-title-reserved-wrapper:' + trimmedTitle.slice(0, 60));
          }
          if (step.paragraphs !== undefined) {
            need(Array.isArray(step.paragraphs) && step.paragraphs.length <= 20, 'chapter-prep-invalid-proof-paragraphs');
          }
          const paras = step.paragraphs || [];
          if (mode === 'outline') {
            need(paras.length === 0, 'chapter-prep-outline-mode-forbids-paragraphs:' + treeTargetRef);
          } else if (hasChildren) {
            need(paras.length <= 2, 'chapter-prep-grouping-step-too-many-paragraphs:' + trimmedTitle.slice(0, 60));
          } else if (trimmedTitle.length === 0) {
            need(paras.length === 1, 'chapter-prep-untitled-step-must-be-single-paragraph:' + treeTargetRef);
          } else {
            need(paras.length > 0 || titleRefs.length > 0, 'chapter-prep-leaf-step-missing-paragraphs:' + trimmedTitle.slice(0, 60));
          }
          for (const p of paras) {
            checkText(p, 8000);
            const pt = p.trim();
            need(pt.length > 0, 'chapter-prep-empty-proof-paragraph');
            need(!/^(?:[-*+]\s|\d+[.)]\s)/.test(pt), 'chapter-prep-proof-paragraph-list-prefix-forbidden:' + pt.slice(0, 60));
          }
          for (const ref of [...titleRefs, ...paras.flatMap(p => extractInlineNoteRefs(p))]) {
            checkRef(ref);
            need(ref !== treeTargetRef, 'chapter-prep-self-proof-link:' + ref);
            if (isSlot(ref)) need(declaredSlots.has(ref), 'chapter-prep-proof-link-slot-missing:' + ref);
          }
          if (hasChildren) validateStepNodes(step.children, depth + 1, counter, treeTargetRef, mode);
        }
      }

      for (const tree of proofTrees) {
        allowKeys(tree, ['targetRef', 'steps'], ['mode', 'requiredRefs', 'allowAdditionalProof', 'replaceExistingPinkSteps', 'pinkSyncMode', 'legacyStepFingerprints', 'parentOverviewParagraph', 'legacyParentOverviewFingerprint']);
        checkRef(tree.targetRef);
        need(!seenProofTargets.has(tree.targetRef), 'chapter-prep-duplicate-proof-target:' + tree.targetRef);
        seenProofTargets.add(tree.targetRef);
        if (tree.allowAdditionalProof !== undefined) {
          need(typeof tree.allowAdditionalProof === 'boolean', 'chapter-prep-invalid-allow-additional-proof:' + tree.targetRef);
        }
        if (tree.replaceExistingPinkSteps !== undefined) {
          need(typeof tree.replaceExistingPinkSteps === 'boolean', 'chapter-prep-invalid-replace-existing-pink-steps:' + tree.targetRef);
        }
        if (tree.pinkSyncMode !== undefined) {
          need(['auto', 'in-place', 'replace'].includes(tree.pinkSyncMode), 'chapter-prep-invalid-pink-sync-mode:' + tree.targetRef);
          need(tree.replaceExistingPinkSteps === true, 'chapter-prep-pink-sync-mode-requires-replace:' + tree.targetRef);
        }
        if (tree.legacyStepFingerprints !== undefined) {
          need(tree.replaceExistingPinkSteps === true, 'chapter-prep-legacy-fingerprints-requires-replace:' + tree.targetRef);
          need(
            Array.isArray(tree.legacyStepFingerprints) && tree.legacyStepFingerprints.length >= 1 && tree.legacyStepFingerprints.length <= 200,
            'chapter-prep-invalid-legacy-step-fingerprints:' + tree.targetRef
          );
          for (const fp of tree.legacyStepFingerprints) {
            need(typeof fp === 'string' && /^[0-9a-f]{64}$/.test(fp), 'chapter-prep-invalid-legacy-step-fingerprints:' + tree.targetRef);
          }
        }
        if (isSlot(tree.targetRef)) {
          const targetSpec = declaredSlots.get(tree.targetRef);
          need(targetSpec && PROOF_ROLES.includes(targetSpec.role), 'chapter-prep-proof-target-invalid-slot:' + tree.targetRef);
        }
        const mode = tree.mode === undefined ? 'full' : tree.mode;
        need(mode === 'full' || mode === 'outline', 'chapter-prep-invalid-proof-mode:' + String(mode));
        if (tree.parentOverviewParagraph !== undefined) {
          need(mode !== 'outline', 'chapter-prep-outline-forbids-parent-overview:' + tree.targetRef);
          checkText(tree.parentOverviewParagraph, 8000);
          const ovTrimmed = tree.parentOverviewParagraph.trim();
          need(ovTrimmed.length > 0, 'chapter-prep-empty-parent-overview:' + tree.targetRef);
          const isMultiStep = Array.isArray(tree.steps) && (tree.steps.length >= 2 || tree.steps.some(s => Array.isArray(s.children) && s.children.length > 0));
          need(isMultiStep, 'chapter-prep-parent-overview-requires-multistep:' + tree.targetRef);
          for (const ref of extractInlineNoteRefs(ovTrimmed)) {
            checkRef(ref);
            need(ref !== tree.targetRef, 'chapter-prep-self-proof-link:' + ref);
            if (isSlot(ref)) need(declaredSlots.has(ref), 'chapter-prep-proof-link-slot-missing:' + ref);
          }
        }
        if (tree.legacyParentOverviewFingerprint !== undefined) {
          need(tree.parentOverviewParagraph !== undefined, 'chapter-prep-legacy-overview-fp-requires-overview:' + tree.targetRef);
          need(
            typeof tree.legacyParentOverviewFingerprint === 'string' && /^[0-9a-f]{64}$/.test(tree.legacyParentOverviewFingerprint),
            'chapter-prep-invalid-legacy-overview-fp:' + tree.targetRef
          );
        }
        if (tree.requiredRefs !== undefined) {
          need(Array.isArray(tree.requiredRefs) && tree.requiredRefs.length <= 60, 'chapter-prep-invalid-required-refs');
          if (mode === 'full') need(tree.requiredRefs.length === 0, 'chapter-prep-full-mode-forbids-required-refs:' + tree.targetRef);
          for (const rRef of tree.requiredRefs) {
            checkRef(rRef);
            need(rRef !== tree.targetRef, 'chapter-prep-self-required-ref:' + rRef);
            if (isSlot(rRef)) need(declaredSlots.has(rRef), 'chapter-prep-required-slot-missing:' + rRef);
          }
        }
        need(Array.isArray(tree.steps) && tree.steps.length > 0, 'chapter-prep-empty-proof-steps:' + tree.targetRef);
        validateStepNodes(tree.steps, 1, { count: 0 }, tree.targetRef, mode);
      }

      const proofUpgrades = plan.proofUpgrades || [];
      const seenUpgradeIds = new Set();
      for (const upg of proofUpgrades) {
        allowKeys(upg, ['noteId', 'expectedCommentCount', 'paragraphs'], ['reason']);
        checkId(upg.noteId);
        need(!seenUpgradeIds.has(upg.noteId), 'chapter-prep-duplicate-proof-upgrade:' + upg.noteId);
        seenUpgradeIds.add(upg.noteId);
        need(!seenProofTargets.has(upg.noteId), 'chapter-prep-conflict-proof-tree-and-upgrade:' + upg.noteId);
        need(Number.isInteger(upg.expectedCommentCount) && upg.expectedCommentCount >= 1 && upg.expectedCommentCount <= 60, 'chapter-prep-invalid-expected-comment-count:' + upg.noteId);
        need(Array.isArray(upg.paragraphs) && upg.paragraphs.length >= 1 && upg.paragraphs.length <= 30, 'chapter-prep-invalid-upgrade-paragraphs:' + upg.noteId);
        if (upg.reason !== undefined) checkText(upg.reason, 2000);
        for (const p of upg.paragraphs) {
          checkText(p, 8000);
          const pt = p.trim();
          need(pt.length > 0, 'chapter-prep-empty-upgrade-paragraph:' + upg.noteId);
          need(!/^(?:[-*+]\s|\d+[.)]\s)/.test(pt), 'chapter-prep-upgrade-paragraph-list-prefix-forbidden:' + upg.noteId);
          for (const ref of extractInlineNoteRefs(p)) {
            checkRef(ref);
            need(ref !== upg.noteId, 'chapter-prep-self-proof-link:' + ref);
            if (isSlot(ref)) need(declaredSlots.has(ref), 'chapter-prep-upgrade-link-slot-missing:' + ref);
          }
        }
      }

      if (plan.pinPlan === undefined || plan.pinPlan === null) {
        need(plan.scopedCleanups.length + plan.newClassifications.length + plan.newLeafShells.length + proofTrees.length + proofUpgrades.length + duplicateMerges.length + (plan.sourceOccurrences || []).length > 0, 'chapter-prep-empty-plan');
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

  function proofOutcome(nodeIds, fieldIds) {
    const parents = new Set();
    const expectedIds = new Set(nodeIds);
    const nodes = nodeIds.map(id => {
      const raw = MNUtil.getNoteById(id, false);
      if (!raw || (raw.groupNoteId && text(raw.groupNoteId) !== id)) return null;
      const parentId = text(raw.parentNote && raw.parentNote.noteId);
      parents.add(parentId);
      return { id, parentId, colorIndex: Number(raw.colorIndex), fingerprint: computeLivePinkNoteFingerprint(raw),
        children: Array.from(raw.childNotes || [], child => text(child.noteId)),
        pure: isPureUnmergedPinkStepCandidate(raw) };
    });
    const orders = Array.from(parents, id => {
      const parent = MNUtil.getNoteById(id, false);
      return { id, children: Array.from((parent && parent.childNotes) || [], child => text(child.noteId)).filter(k => expectedIds.has(k)) };
    });
    const fields = fieldIds.map(id => {
      const raw = MNUtil.getNoteById(id, false);
      return raw ? { id, items: inspectProofFieldState(MNNote.new(raw, false)).snapshotItems } : null;
    });
    return { nodes, orders, fields };
  }

  function isCompletedReceiptLive(owner, plan, result) {
    const slotMap = isPlainObject(result.slotMap) ? result.slotMap : {};
    const createdList = Array.isArray(result.createdIds) ? result.createdIds.filter(Boolean) : [];
    const proofNodes = (result.createdProofNodeIds || []).concat(result.updatedProofNodeIds || []);
    const proofFields = Array.from(new Set([...(result.upgradedProofIds || []), ...(result.parentOverviewWrittenIds || []),
      ...(result.parentOverviewUpdatedIds || [])]));
    if (proofNodes.length || proofFields.length) {
      let matches;
      if (result.proofOutcome) {
        matches = same(result.proofOutcome, proofOutcome(proofNodes, proofFields));
      } else {
        // Legacy receipts have no per-node state. Check complete expected trees, each field and every original ID.
        const resolve = ref => slotMap[ref] || (result.idMap || {})[ref] || ref;
        const skipped = new Set(result.skippedProofTreeIds || []);
        matches = proofNodes.every(id => !!MNUtil.getNoteById(id, false)) && (plan.proofTrees || []).every(tree => {
          const id = resolve(tree.targetRef);
          if (skipped.has(id)) return true;
          const raw = MNUtil.getNoteById(id, false);
          if (!raw || !pinkRootsAlreadySatisfyPlan(collectDirectPurePinkChildren(raw), tree.steps, resolve)) return false;
          return !proofFields.includes(id) || classifyParentProofFieldForOverview(inspectProofFieldState(MNNote.new(raw, false)), tree, resolve).status === 'already-matches';
        }) && (plan.proofUpgrades || []).every(upg => {
          const id = resolve(upg.noteId);
          if (!(result.upgradedProofIds || []).includes(id)) return true;
          const raw = MNUtil.getNoteById(id, false);
          const field = raw && inspectProofFieldState(MNNote.new(raw, false));
          return field && same(field.snapshotItems.map(item => normalizeSpaces(item.txt)),
            upg.paragraphs.map(p => normalizeSpaces(resolveInlineNoteLinks(p, resolve))));
        });
      }
      if (!matches) return { live: false, reason: 'proof-outcome-changed', noteId: proofNodes[0] || proofFields[0] };
    }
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
    const duplicateMerges = plan.duplicateMerges || [];
    if (createdList.length === 0 && duplicateMerges.length > 0) {
      const skippedMergeSet = new Set(Array.isArray(result.skippedDuplicateMergeIds) ? result.skippedDuplicateMergeIds : []);
      for (const dm of duplicateMerges) {
        if (skippedMergeSet.has(dm.sourceId)) continue;
        const srcRaw = MNUtil.getNoteById(dm.sourceId, false);
        if (srcRaw) {
          try {
            const srcRes = resolveCardIdentity(owner, dm.sourceId, 'verifyCompletedMergeSource');
            const tgtRes = resolveCardIdentity(owner, dm.targetId, 'verifyCompletedMergeTarget');
            if (srcRes.resolvedId !== tgtRes.resolvedId) {
              return { live: false, reason: 'duplicate-merge-reverted-or-unapplied', noteId: dm.sourceId };
            }
          } catch (_) {
            return { live: false, reason: 'duplicate-merge-target-unavailable', noteId: dm.targetId };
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
      for (const proofNodeId of Array.isArray(result.createdProofNodeIds) ? result.createdProofNodeIds : []) {
        if (proofNodeId && MNUtil.getNoteById(proofNodeId, false)) return false;
      }
      const beforeRecord = Runtime.readJSON(basePath(plan) + '.before.json');
      if (!beforeRecord || !beforeRecord.prepared || !isPlainObject(beforeRecord.prepared.before)) return false;
      const beforeIds = Object.keys(beforeRecord.prepared.before);
      const currentSnapshot = captureSubset(owner, beforeIds);
      if (!same(currentSnapshot, beforeRecord.prepared.before)) return false;
      const treeFields = beforeRecord.prepared.proofTreeFieldsBefore || {};
      for (const tree of plan.proofTrees || []) {
        const id = (result.slotMap || {})[tree.targetRef] || (result.idMap || {})[tree.targetRef] || tree.targetRef;
        const raw = MNUtil.getNoteById(id, false);
        if (!raw) continue;
        const field = inspectProofFieldState(MNNote.new(raw, false));
        if (Object.prototype.hasOwnProperty.call(treeFields, id)) {
          if (!same(field.snapshotItems, treeFields[id])) return false;
        } else if (field.hasAnyContent) return false;
      }
      if (isPlainObject(beforeRecord.prepared.proofUpgradeBefore)) {
        for (const [uid, expectedProofItems] of Object.entries(beforeRecord.prepared.proofUpgradeBefore)) {
          const res = resolveCardIdentity(owner, uid, 'verifyUndoneProofUpgrade');
          const curItems = inspectProofFieldState(res.wrapped).snapshotItems;
          if (!same(curItems, expectedProofItems)) return false;
        }
      }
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
    if (result.schema === 'mnkb.chapter-prep-receipt.v1' && result.requestId === plan.requestId && result.status !== 'complete' && same(result.context, currentCtx) && isFailedReceiptUndone(owner, plan, result)) {
      try { Runtime.writeJSON(path + '.undone.json', Object.assign({}, result, { archivedReason: 'native-undo-verified' })); } catch (_) {}
      logPrep('INFO', 'previous.undoVerified', '检测到中断任务已完成原生撤销，允许重新执行', {
        requestId: plan.requestId,
        priorError: text(result.error)
      });
      return null;
    }
    if (result.status !== 'complete') {
      prepFail('chapter-prep-prior-result-requires-inspection', 'previous', '上次执行在修改卡片中途中断，请先检查或执行原生撤销', {
        requestId: plan.requestId,
        status: text(result.status),
        error: text(result.error),
        requiresUndo: !!result.requiresUndo
      });
    }
    const liveCheck = isCompletedReceiptLive(owner, plan, result);
    if (!liveCheck.live) {
      if (liveCheck.reason === 'proof-outcome-changed' && (!isFailedReceiptUndone(owner, plan, result) ||
          (result.updatedProofNodeIds || []).length || (result.replacedPinkProofNodeIds || []).length)) {
        prepFail('chapter-prep-proof-outcome-changed', 'previous', '已完成的证明步骤、顺序或正文发生变化，请核对后再导入', liveCheck);
      }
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
    const rawFolders = Array.isArray(pinPlan.folders) ? pinPlan.folders : [];
    const effectivePlacement = (pinPlan.placement && pinPlan.placement !== '')
      ? pinPlan.placement
      : (rawFolders.length > 0 ? 'new' : 'current');
    const groupObjMap = new Map();
    for (const g of pinPlan.groups) groupObjMap.set(g.id, g);
    const groupFolderMap = new Map();
    function resolveGroupFolder(gid) {
      if (groupFolderMap.has(gid)) return groupFolderMap.get(gid);
      const gObj = groupObjMap.get(gid);
      if (!gObj) return folderNodeId;
      if (gObj.folderId) {
        groupFolderMap.set(gid, gObj.folderId);
        return gObj.folderId;
      }
      const resolved = gObj.parentGroupId ? resolveGroupFolder(gObj.parentGroupId) : folderNodeId;
      groupFolderMap.set(gid, resolved);
      return resolved;
    }
    for (const g of pinPlan.groups) resolveGroupFolder(g.id);
    const groupsByFolder = new Map([[folderNodeId, []]]);
    for (const fld of rawFolders) groupsByFolder.set(fld.id, []);
    for (const g of pinPlan.groups) {
      const fid = groupFolderMap.get(g.id) || folderNodeId;
      const bucket = groupsByFolder.get(fid);
      bucket.push({
        id: g.id,
        name: g.name,
        parentGroupId: g.parentGroupId || '',
        order: Number.isFinite(g.order) ? g.order : bucket.length
      });
    }
    const sortedSubfolders = rawFolders
      .map((fld, idx) => ({ fld, idx, order: Number.isFinite(fld.order) ? fld.order : idx }))
      .sort((a, b) => (a.order !== b.order ? a.order - b.order : a.idx - b.idx))
      .map(entry => entry.fld);
    const childFolderIdsMap = new Map([[folderNodeId, []]]);
    for (const fld of sortedSubfolders) childFolderIdsMap.set(fld.id, []);
    for (const fld of sortedSubfolders) {
      const pId = (fld.parentFolderId && fld.parentFolderId !== '') ? fld.parentFolderId : folderNodeId;
      childFolderIdsMap.get(pId).push(fld.id);
    }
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
      const itemFolderId = (item.folderId && item.folderId !== '')
        ? item.folderId
        : ((item.groupId && groupFolderMap.get(item.groupId)) || folderNodeId);
      const base = {
        itemId: item.itemId,
        type: item.type,
        sourceNodeId: itemFolderId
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

    const nodeTree = {
      [folderNodeId]: {
        id: folderNodeId,
        displayName: pinPlan.folderDisplayName,
        parentId: '__root__',
        childIds: childFolderIdsMap.get(folderNodeId),
        isLeaf: false,
        panelLayoutMode: 'mixed',
        panelGroups: groupsByFolder.get(folderNodeId)
      }
    };
    for (const fld of sortedSubfolders) {
      const pId = (fld.parentFolderId && fld.parentFolderId !== '') ? fld.parentFolderId : folderNodeId;
      const kids = childFolderIdsMap.get(fld.id);
      nodeTree[fld.id] = {
        id: fld.id,
        displayName: fld.name,
        parentId: pId,
        childIds: kids,
        isLeaf: kids.length === 0,
        panelLayoutMode: 'mixed',
        panelGroups: groupsByFolder.get(fld.id)
      };
    }

    return {
      mnpinnerPayloadType: 'pinExport',
      version: '1.0',
      exportType: 'batch',
      importPlacement: effectivePlacement,
      packageId: pinPlan.packageId,
      rootNodeIds: [folderNodeId],
      nodeTree,
      pins
    };
  }

  function bookLibraryPath() {
    return Runtime.paths().directory + '/book-reading-library.json';
  }

  function bookReadingPinCount(payload) {
    if (typeof payload?.packageId !== 'string' || !payload.packageId.trim() || !Array.isArray(payload.pins) || !payload.pins.length) return null;
    return payload.pins.length;
  }

  function writeBookReadingLibrary(lib) {
    lib.updatedAt = Math.max(Date.now(), (Number(lib.updatedAt) || 0) + 1);
    Runtime.writeJSON(bookLibraryPath(), lib);
  }

  function sourceLocatorsPath() {
    return Runtime.paths().directory + '/card-source-locators.json';
  }

  function loadBookReadingLibrary() {
    const p = bookLibraryPath();
    const schema = 'mnkb.book-reading-library.v1';
    let library;
    try {
      if (!MNUtil.isfileExists(p)) return { schema, updatedAt: 0, books: [] };
      library = Runtime.readJSON(p);
    } catch (_) {
      throw Object.assign(Error('无法读取顺读归档，请核对当前数据库的归档文件。'), { code: 'book-reading-archive-unreadable' });
    }
    const valid = isPlainObject(library) && library.schema === schema && Array.isArray(library.books)
      && library.books.every(book => isPlainObject(book) && typeof book.bookKey === 'string' && book.bookKey.trim() && Array.isArray(book.sections)
        && book.sections.every(section => isPlainObject(section) && typeof section.sectionId === 'string' && section.sectionId.trim()));
    if (!valid) {
      throw Object.assign(Error('顺读归档格式异常，请核对当前数据库的归档文件。'), { code: 'book-reading-archive-invalid' });
    }
    if (new Set(library.books.map(book => book.bookKey)).size !== library.books.length ||
        library.books.some(book => new Set(book.sections.map(sec => sec.sectionId)).size !== book.sections.length)) {
      throw Object.assign(Error('顺读归档中有重复的书目标识或同书章节标识，请核对归档文件。'), { code: 'book-reading-archive-invalid' });
    }
    return library;
  }

  function saveBookReadingDelivery(bookKey, sectionId, payload, previousDelivery, delivery) {
    const lib = loadBookReadingLibrary();
    const book = lib.books.find(b => b.bookKey === bookKey);
    const sec = book && book.sections.find(s => s.sectionId === sectionId);
    need(sec && same(sec.pinExportPayload, payload) && same(sec.delivery || null, previousDelivery || null),
      '顺读章节或导入记录已更新，请重新核对。');
    sec.delivery = delivery;
    sec.lastPushedAt = delivery.sentAt;
    writeBookReadingLibrary(lib);
    return lib;
  }

  function loadCardSourceLocators() {
    const path = sourceLocatorsPath();
    const schema = 'mnkb.card-source-locators.v1';
    let store;
    try {
      if (!MNUtil.isfileExists(path)) return { schema, updatedAt: 0, byCardId: {} };
      store = Runtime.readJSON(path);
    } catch (_) {
      throw Error('无法读取 PDF 出处归档，请核对当前数据库中的来源记录。');
    }
    if (!isPlainObject(store) || store.schema !== schema || !isPlainObject(store.byCardId)
      || !Object.values(store.byCardId).every(list => Array.isArray(list) && list.every(isPlainObject))) {
      throw Error('PDF 出处归档格式异常，请核对当前数据库中的来源记录。');
    }
    return store;
  }

  function hasSourceOccurrences(plan) {
    return plan.sourceOccurrences?.length > 0 || plan.newLeafShells.some(leaf => leaf.sourceLocator)
      || !!plan.pinPlan?.items?.some(item => item.type === 'card' && item.sourceLocator);
  }

  function getCardSourceOccurrences(noteId) {
    const cleanId = text(noteId).trim();
    if (!cleanId) return [];
    const store = loadCardSourceLocators();
    const list = store.byCardId && store.byCardId[cleanId];
    return Array.isArray(list) ? clone(list) : [];
  }

  function extractBookSectionsFromPinExport(plan, pinExportPayload) {
    if (!pinExportPayload || !Array.isArray(pinExportPayload.rootNodeIds) || pinExportPayload.rootNodeIds.length === 0) {
      return [];
    }
    const rootFolderId = pinExportPayload.rootNodeIds[0];
    const fullTree = pinExportPayload.nodeTree || {};
    const rootNode = fullTree[rootFolderId];
    if (!rootNode) return [];

    const meta = isPlainObject(plan && plan.meta) ? plan.meta : {};
    const bookPrefix = text(meta.bookTitle || '').trim();
    const childFolderIds = Array.isArray(rootNode.childIds) ? rootNode.childIds : [];

    function collectSubtreeFolderIds(startId) {
      const out = [];
      const seen = new Set();
      const queue = [startId];
      while (queue.length > 0) {
        const fid = queue.shift();
        if (!fid || seen.has(fid) || !fullTree[fid]) continue;
        seen.add(fid);
        out.push(fid);
        for (const kid of fullTree[fid].childIds || []) queue.push(kid);
      }
      return out;
    }

    if (childFolderIds.length > 0) {
      const sections = [];
      const rootDirectPins = (pinExportPayload.pins || []).filter(p => p && p.sourceNodeId === rootFolderId);
      if (rootDirectPins.length > 0) {
        const overviewNode = Object.assign({}, clone(rootNode), { parentId: '__root__', childIds: [], isLeaf: true });
        sections.push({
          sectionId: rootFolderId + '__overview',
          title: rootNode.displayName + ' · 导览',
          pinCount: rootDirectPins.length,
          pinExportPayload: {
            mnpinnerPayloadType: 'pinExport',
            version: '1.0',
            exportType: 'batch',
            importPlacement: 'new',
            packageId: pinExportPayload.packageId + '__overview',
            rootNodeIds: [rootFolderId],
            nodeTree: { [rootFolderId]: overviewNode },
            pins: clone(rootDirectPins)
          }
        });
      }
      for (const secFolderId of childFolderIds) {
        const subIds = collectSubtreeFolderIds(secFolderId);
        const subSet = new Set(subIds);
        const subTree = {};
        for (const fid of subIds) {
          const copied = clone(fullTree[fid]);
          if (fid === secFolderId) {
            copied.parentId = '__root__';
            if (bookPrefix && !copied.displayName.includes(bookPrefix)) {
              copied.displayName = bookPrefix + ' · ' + copied.displayName;
            }
          }
          subTree[fid] = copied;
        }
        const subPins = clone((pinExportPayload.pins || []).filter(p => p && subSet.has(p.sourceNodeId)));
        sections.push({
          sectionId: secFolderId,
          title: fullTree[secFolderId].displayName,
          pinCount: subPins.length,
          pinExportPayload: {
            mnpinnerPayloadType: 'pinExport',
            version: '1.0',
            exportType: 'batch',
            importPlacement: 'new',
            packageId: pinExportPayload.packageId + '__' + secFolderId,
            rootNodeIds: [secFolderId],
            nodeTree: subTree,
            pins: subPins
          }
        });
      }
      return sections.filter(s => s.pinCount > 0);
    }

    const singlePayload = clone(pinExportPayload);
    singlePayload.importPlacement = 'new';
    if (singlePayload.nodeTree && singlePayload.nodeTree[rootFolderId] && bookPrefix) {
      const disp = singlePayload.nodeTree[rootFolderId].displayName || '';
      if (disp && !disp.includes(bookPrefix)) {
        singlePayload.nodeTree[rootFolderId].displayName = bookPrefix + ' · ' + disp;
      }
    }
    return [{
      sectionId: (plan && plan.pinPlan && plan.pinPlan.packageId) || rootFolderId,
      title: text(meta.section || (plan && plan.pinPlan && plan.pinPlan.folderDisplayName) || rootNode.displayName).trim(),
      pinCount: Array.isArray(singlePayload.pins) ? singlePayload.pins.length : 0,
      pinExportPayload: singlePayload
    }];
  }

  function bookHeading(value) {
    return text(value).normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  }

  function bookSectionKey(title) {
    const heading = bookHeading(title);
    if (!heading || /(?:·\s*)导览$/.test(heading)) return heading;
    const reference = /^(?:(?:ch(?:apter)?\.?\s*([ivxlcdm]+|\d+)\s*|第\s*([一二三四五六七八九十百\d]+)\s*章\s*)§\s*|§\s*)(\d+(?:\.\d+)*[a-z]?)(?=\s|[^a-z\d.]|$)/u.exec(heading);
    const dotted = !reference && /^(\d+(?:\.\d+)+[a-z]?)(?=\s|[^a-z\d.]|$)/u.exec(heading);
    if (!reference && !dotted) return heading;
    const part = /\(\s*(上|中|下|续|[a-z]|\d+\s*\/\s*\d+)\s*\)/u.exec(heading);
    const number = reference ? reference[3] : dotted[1];
    const chapter = reference && !number.includes('.') ? (reference[1] || reference[2] || '') : '';
    return 'section:' + (chapter ? chapter + '/' : '') + number + (part ? '/' + part[1].replace(/\s/g, '') : '');
  }

  function bookReadingIdentity(plan) {
    const meta = plan.meta || {};
    const id = text(meta.bookId).trim();
    const title = text(meta.bookTitle || plan.pinPlan.folderDisplayName).trim();
    const docMd5 = text(meta.docMd5).trim().toLowerCase();
    const key = id || text(meta.bookTitle || plan.pinPlan.packageId || plan.requestId).trim();
    return { id, key, title, docMd5 };
  }

  function bookReadingMatches(plan, pinExportPayload, lib, choices = {}) {
    const source = bookReadingIdentity(plan);
    const exact = lib.books.filter(book => book.bookKey === source.key || (source.id && book.sourceBookId === source.id));
    const candidates = exact.length ? exact : lib.books.filter(book => {
      if (source.id && book.sourceBookId && book.sourceBookId !== source.id) return false;
      const oldDocument = text(book.docMd5).toLowerCase();
      if (source.docMd5 && oldDocument) return source.docMd5 === oldDocument;
      const legacy = !book.sourceBookId && (book.bookKey === book.bookTitle ||
        book.sections.some(section => book.bookKey === section.pinExportPayload?.packageId));
      return (!source.id || legacy) && bookHeading(book.bookTitle) === bookHeading(source.title);
    });
    const conflicts = [];
    if (choices.book) need(candidates.some(book => book.bookKey === choices.book), '可更新的书目已变化，请重新导入。');
    if (candidates.length > 1 && !choices.book) {
      return { conflicts: [{ key: 'book', title: source.title, items: candidates.map(book =>
        ({ id: book.bookKey, label: (book.displayTitle || book.bookTitle) + ' · ' + book.bookKey })) }] };
    }
    const book = choices.book ? candidates.find(item => item.bookKey === choices.book) : candidates[0];
    const existing = book ? book.sections : [];
    const extracted = extractBookSectionsFromPinExport(plan, pinExportPayload);
    const knownIds = new Set(existing.map(section => section.sectionId));
    const claimed = new Set(), identities = new Set();
    const rows = extracted.map(section => {
      const supplied = (plan.meta?.sectionIds || {})[section.sectionId] ||
        (extracted.length === 1 ? plan.meta?.sectionId : '');
      const heading = bookSectionKey(section.title);
      const identity = supplied ? 'id:' + supplied : heading;
      if (identity.startsWith('section:') || supplied) {
        need(!identities.has(identity), '导入包内有多个章节使用同一编号，请核对章节标识。');
        identities.add(identity);
      }
      const compatible = existing.filter(old => {
        if (identity && old.archiveKey === identity) return true;
        // An explicit stable ID wins over a different explicit ID, even if headings agree.
        const aliases = Array.isArray(old.archiveAliases) ? old.archiveAliases : [];
        return (!supplied || !text(old.archiveKey).startsWith('id:')) && heading &&
          (old.archiveKey === heading || bookSectionKey(old.title) === heading || aliases.includes(heading));
      });
      const prior = compatible.filter(old => old.pinExportPayload?.packageId === section.pinExportPayload.packageId);
      const matched = prior.length ? prior : compatible;
      const choiceKey = 'section:' + section.sectionId;
      const selected = choices[choiceKey];
      const unnamed = !matched.length
        ? existing.filter(old => !text(old.archiveKey).startsWith('id:') &&
          !bookSectionKey(old.title).startsWith('section:') && !/(?:·\s*)导览$/.test(bookHeading(old.title)))
        : [];
      if (selected) need((matched.length ? matched : unnamed).some(old => old.sectionId === selected), '可更新的章节已变化，请重新导入。');
      if (selected === undefined && (matched.length > 1 || unnamed.length)) {
        const items = (matched.length ? matched : unnamed).map(old =>
          ({ id: old.sectionId, label: (old.displayTitle || old.title) + ' · ' + old.pinCount + ' 条 · ' + old.sectionId }));
        if (unnamed.length) items.push({ id: '', label: '新增章节' });
        conflicts.push({ key: choiceKey, title: section.title, items });
      }
      const previous = selected ? (matched.length ? matched : unnamed).find(old => old.sectionId === selected) : matched.length === 1 ? matched[0] : null;
      let sectionId = previous ? previous.sectionId : section.sectionId;
      if (!previous && knownIds.has(sectionId)) sectionId += '__' + digest([source.key, identity, section.pinExportPayload.packageId]).slice(0, 16);
      need(!claimed.has(sectionId) && (previous || !knownIds.has(sectionId)), '导入包内有多个章节指向同一条目，请核对章节编号。');
      claimed.add(sectionId);
      return { ...section, sectionId, identity, previous };
    });
    return { source, book, rows, conflicts };
  }

  // Package and local folder IDs can change when the same text is exported again.
  // Compare the actual Pin sequence, references, folder hierarchy and group layout.
  function bookSectionContent(payload) {
    const folders = new Map();
    const visit = id => {
      if (folders.has(id) || !payload.nodeTree?.[id]) return;
      folders.set(id, folders.size);
      for (const child of payload.nodeTree[id].childIds || []) visit(child);
    };
    for (const rootId of payload.rootNodeIds || []) visit(rootId);
    const groups = new Map();
    const nodes = [...folders.keys()].map(id => {
      const { id: _, parentId, childIds, panelGroups = [], ...content } = payload.nodeTree[id];
      for (const group of panelGroups) groups.set(id + '/' + group.id, groups.size);
      return {
        ...content, parent: folders.get(parentId) ?? null, children: (childIds || []).filter(child => folders.has(child)).map(child => folders.get(child)),
        groups: panelGroups.map(({ id: _id, parentGroupId, ...data }) =>
          ({ ...data, parent: groups.get(id + '/' + parentGroupId) ?? null }))
      };
    });
    const pins = (payload.pins || []).map(({ itemId: _, sourceNodeId, groupId, ...data }) =>
      ({ ...data, folder: folders.get(sourceNodeId) ?? null, group: groups.get(sourceNodeId + '/' + groupId) ?? null }));
    return { nodes, pins, placement: payload.importPlacement };
  }

  function sameBookSection(left, right) {
    return left && (same(left, right) || same(bookSectionContent(left), bookSectionContent(right)));
  }

  function bookSectionIdentity(previous, identity) {
    if (!previous) return { archiveKey: identity };
    const archiveKey = text(previous.archiveKey).startsWith('id:') ? previous.archiveKey : identity;
    const oldAliases = Array.isArray(previous.archiveAliases) ? previous.archiveAliases : [];
    const aliases = [...new Set([...oldAliases, previous.archiveKey, bookSectionKey(previous.title), identity])]
      .filter(alias => alias && alias !== archiveKey);
    return { archiveKey, ...(aliases.length ? { archiveAliases: aliases } : {}) };
  }

  function describeBookSectionChanges(previous, incoming) {
    if (!previous) return null;
    const before = bookSectionContent(previous), after = bookSectionContent(incoming);
    const counts = new Map();
    for (const pin of before.pins) {
      const key = Core.canonical(pin);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    let added = 0;
    for (const pin of after.pins) {
      const key = Core.canonical(pin), remaining = counts.get(key) || 0;
      if (remaining) counts.set(key, remaining - 1);
      else added++;
    }
    const removed = before.pins.length - (after.pins.length - added);
    return { added, removed, structureChanged: !same(before.nodes, after.nodes) || before.placement !== after.placement,
      unchanged: same(before, after) };
  }

  function writeBookReadingImport(plan, lib, match, replay = false) {
    need(!match.conflicts.length, '顺读库有多个匹配条目，请确认要更新的位置。');
    if (!match.rows.length) return [];
    const { source } = match;
    const now = Date.now();
    const book = match.book || { bookKey: source.key, bookTitle: source.title, sections: [] };
    if (!match.book) lib.books.push(book);
    let changed = !match.book;
    const assignBook = (key, value) => {
      if (value && book[key] !== value) { book[key] = value; changed = true; }
    };
    if (!replay || !match.book) {
      assignBook('bookTitle', source.title);
      assignBook('sourceBookId', source.id);
      assignBook('docMd5', source.docMd5);
    }
    const archived = [];
    for (const row of match.rows) {
      const previous = row.previous;
      if (previous && replay && previous.requestId !== plan.requestId) continue;
      const identity = bookSectionIdentity(previous, row.identity);
      if (previous && sameBookSection(previous.pinExportPayload, row.pinExportPayload)) {
        if (previous.archiveKey !== identity.archiveKey || !same(previous.archiveAliases || [], identity.archiveAliases || [])) {
          Object.assign(previous, identity);
          if (!identity.archiveAliases) delete previous.archiveAliases;
          changed = true;
        }
        if (!previous.removedAt && !book.removedAt) archived.push({ ...previous, bookKey: book.bookKey });
        continue;
      }
      const pinExportPayload = { ...row.pinExportPayload };
      const originalPackage = pinExportPayload.packageId;
      if (previous) {
        pinExportPayload.packageId = originalPackage + '__rev_' + digest(bookSectionContent(pinExportPayload)).slice(0, 16);
      }
      const section = {
        ...previous, sectionId: row.sectionId, title: row.title,
        ...identity,
        requestId: plan.requestId,
        pinCount: row.pinCount, updatedAt: now, lastPushedAt: 0, pinExportPayload
      };
      if (!identity.archiveAliases) delete section.archiveAliases;
      if (previous?.delivery) section.previousDelivery = previous.delivery;
      delete section.delivery;
      if (previous) book.sections[book.sections.indexOf(previous)] = section;
      else book.sections.push(section);
      changed = true;
      if (!section.removedAt && !book.removedAt) archived.push({ ...section, bookKey: book.bookKey });
    }
    if (changed) {
      book.updatedAt = now;
      writeBookReadingLibrary(lib);
    }
    return archived;
  }

  function upsertBookReadingLibrary(plan, pinExportPayload, replay = false, choices) {
    const lib = loadBookReadingLibrary();
    return writeBookReadingImport(plan, lib, bookReadingMatches(plan, pinExportPayload, lib, choices), replay);
  }

  function bookReadingOperation(owner, expected, operation, params) {
    context(owner, expected);
    const lib = loadBookReadingLibrary();
    const book = lib.books.find(item => item.bookKey === params.book);
    const target = params.section === undefined ? book : book?.sections.find(item => item.sectionId === params.section);
    need(target, '书目或章节已变化，请刷新后重试。');
    need(String(lib.updatedAt) === params.revision, '顺读库已更新，请刷新后重试。');
    if (operation === 'rename') {
      const title = text(params.title).trim();
      need(title.length > 0 && title.length <= 200 && !/[\u0000-\u001f\u007f]/u.test(title), '名称须为 1 至 200 个字符。');
      need(!book.removedAt && !target.removedAt, '请先恢复条目，再修改名称。');
      if (title === (target.displayTitle || target.bookTitle || target.title)) return lib;
      target.displayTitle = title;
    } else if (operation === 'remove') {
      if (target.removedAt) return lib;
      need(!book.removedAt, '该书目已移除。');
      target.removedAt = Date.now();
    } else if (operation === 'restore') {
      if (!target.removedAt) return lib;
      need(target === book || !book.removedAt, '请先恢复所属书目。');
      delete target.removedAt;
    } else {
      throw Error('顺读库操作无效。');
    }
    writeBookReadingLibrary(lib);
    return lib;
  }

  function previewBookReadingImport(owner, input, choices = {}) {
    const plan = validate(input);
    if (!plan.pinPlan) return null;
    const binding = context(owner);
    const lib = loadBookReadingLibrary();
    const slotNames = [...plan.newClassifications, ...plan.newLeafShells].map(item => item.slotId);
    const placeholders = Object.fromEntries(slotNames.map((slot, index) => [slot, 'archive_preview_' + index]));
    const outline = buildPinExportPayload(plan, placeholders, {});
    const match = bookReadingMatches(plan, outline, lib, choices);
    if (match.conflicts.length) return { conflicts: match.conflicts };
    const matched = match.rows.filter(row => row.previous);
    if (!matched.length) return Object.keys(choices).length ? { newEntries: true } : null;

    const planHash = digest(plan);
    const path = basePath(plan);
    const archiveReceiptPath = path + '.book-archive.json';
    const archiveReceipt = Runtime.readJSON(archiveReceiptPath);
    const ownReceipt = Runtime.readJSON(path + '.json');
    for (const receipt of [archiveReceipt, ownReceipt].filter(Boolean)) {
      need(receipt.requestId === plan.requestId && receipt.planHash === planHash && same(receipt.context, binding),
        '该导入请求已有其他计划或学习集的回执，请使用新的请求编号。');
    }
    const archiveRevision = digest(lib);
    if (archiveReceipt?.status === 'complete' || ownReceipt?.status === 'complete') {
      return { archiveOnly: true, replayed: true, binding, planHash, archiveRevision, updates: [] };
    }
    if (archiveReceipt) {
      need(archiveReceipt.archiveRevision === archiveRevision || matched.some(row => row.previous.requestId === plan.requestId),
        '上次更新尚未完成，顺读库又有变化。请先核对现有条目，再用新的请求更新。');
    }
    const previousIds = new Set(matched.map(row => row.previous.requestId).filter(id => ID_PATTERN.test(id)));
    const receipts = [archiveReceipt, ownReceipt];
    for (const id of previousIds) {
      if (id === plan.requestId) continue;
      const previousPath = Runtime.paths().directory + '/chapter-prep/' + id;
      receipts.push(Runtime.readJSON(previousPath + '.book-archive.json'), Runtime.readJSON(previousPath + '.json'));
    }
    const liveReceipts = receipts.filter(receipt => receipt?.slotMap && receipt.context && same(receipt.context, binding));
    const slotLookup = {};
    for (const spec of buildSlotSpecs(plan)) {
      const currentReq = [archiveReceipt, ownReceipt].find(receipt => receipt?.slotMap?.[spec.slotId]);
      const possibleIds = currentReq ? [currentReq.slotMap[spec.slotId]] : liveReceipts.map(receipt => receipt.slotMap[spec.slotId]).filter(Boolean);
      const uniqueIds = [...new Set(possibleIds)];
      let candidateId = uniqueIds.length === 1 ? uniqueIds[0] : '';
      if (!candidateId) {
        const pRes = isSlot(spec.parentId) ? null : resolveCardIdentity(owner, spec.parentId, 'bookReadingSlotParent', true);
        const pId = isSlot(spec.parentId) ? slotLookup[spec.parentId] : (pRes ? pRes.resolvedId : '');
        const pRaw = pId ? MNUtil.getNoteById(pId, false) : null;
        if (pRaw) {
          const targetNorm = normalizeSpaces(text(spec.title));
          const exactMatches = Array.from(pRaw.childNotes || []).filter(ch => ch && normalizeSpaces(text(ch.noteTitle || ch.title)) === targetNorm);
          if (exactMatches.length === 1) candidateId = text(exactMatches[0].noteId).trim();
        }
      }
      if (!candidateId) return Object.keys(choices).length ? { newEntries: true } : null;
      const slotRes = resolveCardIdentity(owner, candidateId, 'bookReadingSlotCheck', true);
      if (!slotRes) return Object.keys(choices).length ? { newEntries: true } : null;
      slotLookup[spec.slotId] = slotRes.resolvedId;
    }
    if ((plan.scopedCleanups || []).length > 0 || (plan.duplicateMerges || []).length > 0 || (plan.proofTrees || []).length > 0 || (plan.proofUpgrades || []).length > 0) {
      const resolveLiveRef = r => {
        if (isSlot(r)) return slotLookup[r] || '';
        const res = resolveCardIdentity(owner, r, 'bookReadingLiveRef', true);
        return res ? res.resolvedId : '';
      };
      const hasPendingCleanup = (plan.scopedCleanups || []).some(op => {
        const res = resolveCardIdentity(owner, op.noteId, 'bookReadingCleanupCheck', true);
        if (!res) return op.op !== 'remove_empty_container' && op.optional !== true;
        const actualTitle = normalizeSpaces(text(res.wrapped.title || res.wrapped.noteTitle));
        const actualParentId = text((res.wrapped.parentNote && res.wrapped.parentNote.noteId) || (res.raw && res.raw.parentNote && res.raw.parentNote.noteId));
        if (op.op === 'rename' || op.op === 'move_and_rename') {
          if (actualTitle !== normalizeSpaces(text(op.newTitle))) return true;
          if (op.applyTemplate === true && T && typeof T.hasHtmlCommentSafe === 'function' && !T.hasHtmlCommentSafe(res.wrapped)) return true;
        }
        if (op.op === 'move' || op.op === 'move_and_rename') {
          const desiredParentId = resolveLiveRef(op.targetParentId);
          if (!desiredParentId || actualParentId !== desiredParentId) return true;
        }
        if (op.op === 'remove_empty_container') {
          if (!actualParentId) return false;
          if (op.optional === true) {
            const kids = Array.from((res.raw && res.raw.childNotes) || []).filter(ch => {
              const cid = ch && text(ch.noteId).trim();
              if (!cid) return false;
              const gId = text(ch.groupNoteId).trim();
              return !(gId && gId !== cid);
            });
            if (kids.length > 0 || !hasOnlyStructuralContainerComments(res.raw, res.wrapped)) return false;
          }
          return true;
        }
        return false;
      });
      const hasPendingMerge = (plan.duplicateMerges || []).some(dm => {
        const tgt = resolveCardIdentity(owner, dm.targetId, 'bookReadingMergeTarget', true);
        if (!tgt) return true;
        const src = resolveCardIdentity(owner, dm.sourceId, 'bookReadingMergeSource', true);
        if (!src) return dm.optional !== true;
        return src.resolvedId !== tgt.resolvedId;
      });
      const hasPendingUpgrade = (plan.proofUpgrades || []).some(upg => {
        const tid = resolveLiveRef(upg.noteId);
        const raw = tid ? MNUtil.getNoteById(tid, false) : null;
        if (!raw) return true;
        const w = MNNote.new(raw, false);
        const pState = inspectProofFieldState(w);
        if (!pState.fieldFound || !pState.canRewrite || pState.hasMedia) return false;
        const desired = (upg.paragraphs || []).map(p => normalizeSpaces(resolveInlineNoteLinks(String(p || '').trim(), resolveLiveRef)));
        const actual = pState.snapshotItems.map(item => normalizeSpaces(item.txt));
        if (same(actual, desired)) return false;
        return pState.indices.length === upg.expectedCommentCount;
      });
      const hasPendingProofTree = (plan.proofTrees || []).some(tree => {
        const tid = resolveLiveRef(tree.targetRef);
        const raw = tid ? MNUtil.getNoteById(tid, false) : null;
        if (!raw) return true;
        const w = MNNote.new(raw, false);
        const pState = inspectProofFieldState(w);
        const ovState = classifyParentProofFieldForOverview(pState, tree, resolveLiveRef);
        const proofFieldBlocked = pState.hasAnyContent && !['already-matches', 'verified-legacy-overview'].includes(ovState.status);
        const needsOverviewWrite = !!ovState.desiredOverview && ['empty', 'verified-legacy-overview'].includes(ovState.status);
        if (tree.allowAdditionalProof !== true && proofFieldBlocked) return false;
        if (needsOverviewWrite) return true;
        if (tree.replaceExistingPinkSteps === true) {
          const pureRoots = collectDirectPurePinkChildren(w);
          const legacyFingerprintSet = Array.isArray(tree.legacyStepFingerprints) && tree.legacyStepFingerprints.length > 0
            ? new Set(tree.legacyStepFingerprints)
            : null;
          const { verifiedRoots } = collectVerifiedPinkProofSubtrees(w, { legacyFingerprintSet });
          const mode = tree.mode === undefined ? 'full' : tree.mode;
          const isExact = (mode !== 'outline' || !(Array.isArray(tree.requiredRefs) && tree.requiredRefs.length > 0))
            && pureRoots.length > 0
            && pinkRootsAlreadySatisfyPlan(pureRoots, tree.steps, resolveLiveRef, verifiedRoots);
          if (isExact) return false;
          if (tree.pinkSyncMode === 'in-place') {
            const canInPlace = (mode !== 'outline' || !(Array.isArray(tree.requiredRefs) && tree.requiredRefs.length > 0))
              && verifiedRoots.length > 0
              && arePinkTreesIsomorphic(verifiedRoots, tree.steps);
            return canInPlace;
          }
          return true;
        }
        return !hasExistingPinkProofSubtree(w, tree, resolveLiveRef);
      });
      if (hasPendingCleanup || hasPendingMerge || hasPendingUpgrade || hasPendingProofTree) {
        return Object.keys(choices).length ? { newEntries: true } : null;
      }
    }
    const slots = {}, idMap = {}, existing = {};
    for (const item of plan.pinPlan.items) {
      if (item.type !== 'card') continue;
      const ref = item.cardRef;
      if (Object.prototype.hasOwnProperty.call(idMap, ref) || Object.prototype.hasOwnProperty.call(slots, ref)) continue;
      const currentRequest = [archiveReceipt, ownReceipt].find(receipt => receipt?.slotMap?.[ref]);
      const possibleIds = currentRequest
        ? [currentRequest.slotMap[ref]]
        : (slotLookup[ref] ? [slotLookup[ref]] : liveReceipts.map(receipt => receipt.slotMap[ref]).filter(Boolean));
      const candidates = isSlot(ref) ? [...new Set(possibleIds)] : [ref];
      need(candidates.length === 1, '更新顺读库需要引用已有卡片。请为未能定位的条目提供现有卡片编号。');
      const resolution = resolveCardIdentity(owner, candidates[0], 'bookReadingUpdate');
      existing[resolution.resolvedId] = { title: text(resolution.wrapped.title || resolution.wrapped.noteTitle) };
      if (isSlot(ref)) slots[ref] = resolution.resolvedId;
      else idMap[ref] = resolution.resolvedId;
    }
    const payload = buildPinExportPayload(plan, slots, existing, idMap, []);
    const prepared = bookReadingMatches(plan, payload, lib, choices);
    const updates = prepared.rows.map(row => ({
      title: row.previous?.displayTitle || row.title, to: row.pinCount,
      changes: describeBookSectionChanges(row.previous?.pinExportPayload, row.pinExportPayload),
      hidden: Boolean(prepared.book?.removedAt || row.previous?.removedAt)
    }));
    return { archiveOnly: true, binding, planHash, choices, archiveRevision, payload, slots: Object.assign({}, slotLookup, slots), updates };
  }

  function applyBookReadingImport(owner, plan, prepared) {
    context(owner, prepared.binding);
    need(prepared.planHash === digest(plan), '导入计划已变化，请重新预览。');
    const lib = loadBookReadingLibrary();
    need(prepared.archiveRevision === digest(lib), '顺读库在预览后已变化，请重新导入。');
    if (prepared.payload) {
      for (const noteId of new Set(prepared.payload.pins.filter(pin => pin.type === 'card').map(pin => pin.noteId))) {
        need(resolveCardIdentity(owner, noteId, 'bookReadingUpdate').resolvedId === noteId,
          '章节引用的卡片已变化，请重新导入。');
      }
      const match = bookReadingMatches(plan, prepared.payload, lib, prepared.choices);
      need(!match.conflicts.length, '顺读条目已变化，请重新导入。');
      const receiptPath = basePath(plan) + '.book-archive.json';
      const receipt = { requestId: plan.requestId, planHash: prepared.planHash, context: prepared.binding,
        slotMap: prepared.slots, archiveRevision: prepared.archiveRevision, status: 'prepared' };
      Runtime.writeJSON(receiptPath, receipt);
      writeBookReadingImport(plan, lib, match);
      receipt.status = 'complete';
      Runtime.writeJSON(receiptPath, receipt);
    }
    return { status: 'complete', archiveOnly: true, replayed: Boolean(prepared.replayed) };
  }

  function collectAndSaveSourceOccurrences(plan, slotMap, idMap, replay = false) {
    const meta = isPlainObject(plan && plan.meta) ? plan.meta : {};
    const rawEntries = [];
    for (const leaf of plan.newLeafShells || []) {
      if (isPlainObject(leaf.sourceLocator)) {
        rawEntries.push({ targetRef: leaf.slotId, loc: leaf.sourceLocator });
      }
    }
    if (plan.pinPlan && Array.isArray(plan.pinPlan.items)) {
      for (const item of plan.pinPlan.items) {
        if (item.type === 'card' && isPlainObject(item.sourceLocator)) {
          rawEntries.push({ targetRef: item.cardRef, loc: item.sourceLocator });
        }
      }
    }
    for (const occ of plan.sourceOccurrences || []) {
      const rest = Object.assign({}, occ);
      delete rest.targetRef;
      rawEntries.push({ targetRef: occ.targetRef, loc: rest });
    }
    if (rawEntries.length === 0) return 0;

    const store = loadCardSourceLocators();
    const now = Date.now();
    let savedCount = 0;
    for (const entry of rawEntries) {
      const cardId = isSlot(entry.targetRef)
        ? slotMap[entry.targetRef]
        : ((idMap && idMap[entry.targetRef]) || entry.targetRef);
      if (!cardId || isSlot(cardId)) continue;
      const loc = entry.loc || {};
      const resolvedItemRef = text(loc.itemRef || loc.label).trim();
      const resolvedPdfPage = Number.isInteger(loc.pdfPage)
        ? loc.pdfPage
        : (Number.isInteger(loc.page) ? loc.page : undefined);
      const normalized = {
        ...(text(loc.bookId || meta.bookId).trim() ? { bookId: text(loc.bookId || meta.bookId).trim() } : {}),
        ...(text(loc.bookTitle || meta.bookTitle).trim() ? { bookTitle: text(loc.bookTitle || meta.bookTitle).trim() } : {}),
        ...(text(loc.docMd5 || meta.docMd5).trim() ? { docMd5: text(loc.docMd5 || meta.docMd5).trim() } : {}),
        ...(text(loc.chapter || meta.chapter).trim() ? { chapter: text(loc.chapter || meta.chapter).trim() } : {}),
        ...(text(loc.section || meta.section).trim() ? { section: text(loc.section || meta.section).trim() } : {}),
        ...(resolvedItemRef ? { itemRef: resolvedItemRef } : {}),
        ...(Number.isInteger(loc.printedPage) ? { printedPage: loc.printedPage } : {}),
        ...(resolvedPdfPage !== undefined ? { pdfPage: resolvedPdfPage } : {}),
        ...(Number.isFinite(loc.pageFraction) ? { pageFraction: loc.pageFraction } : {}),
        ...(text(loc.printedPages).trim() ? { printedPages: text(loc.printedPages).trim() } : {}),
        ...(text(loc.pdfPages).trim() ? { pdfPages: text(loc.pdfPages).trim() } : {}),
        ...(typeof loc.hasProof === 'boolean' ? { hasProof: loc.hasProof } : {}),
        ...(text(loc.note).trim() ? { note: text(loc.note).trim() } : {}),
        requestId: plan.requestId,
        updatedAt: now
      };
      if (!normalized.bookId && !normalized.bookTitle && !normalized.docMd5 && !normalized.itemRef && !normalized.pdfPage && !normalized.printedPage) {
        continue;
      }
      if (!Array.isArray(store.byCardId[cardId])) store.byCardId[cardId] = [];
      const bucket = store.byCardId[cardId];
      const matches = bucket.filter(old => old &&
        (old.bookId || old.bookTitle || '') === (normalized.bookId || normalized.bookTitle || '') &&
        (old.section || '') === (normalized.section || '') && (old.itemRef || '') === (normalized.itemRef || '') &&
        (old.pdfPage || 0) === (normalized.pdfPage || 0) && (old.printedPage || 0) === (normalized.printedPage || 0));
      // Redelivery can fill a remapped card, but must not revive an obsolete edition.
      if (replay && matches.length) continue;
      const documentId = value => String(value || '').toLowerCase();
      const newId = documentId(normalized.docMd5);
      let same = matches.find(old => documentId(old.docMd5) === newId);
      if (!same && normalized.bookId && matches.length === 1) {
        const oldId = documentId(matches[0].docMd5);
        // Upgrade a page registered under a legacy whole-file MD5 without merging different editions.
        if (!oldId || !newId || (oldId.length === 32 && newId.length === 64) || (oldId.length === 64 && newId.length === 32)) same = matches[0];
      }
      if (same) {
        const oldId = documentId(same.docMd5);
        if (oldId.length === 64 && newId.length === 32) continue;
        const merged = Object.assign({}, same, normalized);
        if (oldId && newId && oldId !== newId && normalized.pageFraction === undefined) delete merged.pageFraction;
        bucket[bucket.indexOf(same)] = merged;
      } else {
        bucket.push(normalized);
      }
      savedCount += 1;
    }
    if (savedCount > 0) {
      store.updatedAt = Math.max(now, (Number(store.updatedAt) || 0) + 1);
      Runtime.writeJSON(sourceLocatorsPath(), store);
    }
    return savedCount;
  }

  function pushArchivedSectionToPinner(owner, bookKey, sectionId, record) {
    context(owner);
    const lib = loadBookReadingLibrary();
    const book = lib.books.find(b => b && b.bookKey === bookKey);
    need(book, 'chapter-prep-book-not-found:' + String(bookKey));
    const sec = (book.sections || []).find(s => s && s.sectionId === sectionId);
    need(sec && isPlainObject(sec.pinExportPayload), 'chapter-prep-section-not-found:' + String(sectionId));
    need(!book.removedAt && !sec.removedAt, '请先恢复顺读条目。');
    const pinCount = bookReadingPinCount(sec.pinExportPayload);
    need(pinCount !== null, '章节清单不完整，请重新归档后再导入。');
    const syntheticPlan = {
      requestId: sec.requestId || 'book-push',
      pinPlan: {
        packageId: sec.pinExportPayload.packageId
      }
    };
    const delivery = deliverToPinner(syntheticPlan, sec.pinExportPayload, owner, record, { book, sec, lib });
    return { ok: !!(delivery && delivery.copied && delivery.broadcasted), sectionTitle: sec.title, pinCount, delivery };
  }

  function deliverToPinner(plan, pinExportPayload, owner, record, archive) {
    const jsonText = JSON.stringify(pinExportPayload, null, 2);
    let copied = false, broadcasted = false, copyError = '', broadcastError = '';
    const token = (archive ? 'book-pin-' : 'chapter-pin-') + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
    const delivery = { requestId: token, copied: false, broadcasted: false, status: 'not-sent' };
    if (archive) {
      delivery.sentAt = Date.now();
      archive.sec.delivery = delivery;
      writeBookReadingLibrary(archive.lib);
    }
    let pending;
    if (owner && record) {
      if (!(owner._mnkbPinnerDeliveries instanceof Map)) owner._mnkbPinnerDeliveries = new Map();
      while (owner._mnkbPinnerDeliveries.size >= 8) owner._mnkbPinnerDeliveries.delete(owner._mnkbPinnerDeliveries.keys().next().value);
      record.pinnerDelivery = delivery;
      pending = { delivery, sending: true, databaseFolder: MNUtil.dbFolder, packageId: plan.pinPlan.packageId,
        pinCount: pinExportPayload.pins.length, path: basePath(record) + '.json' };
      owner._mnkbPinnerDeliveries.set(token, pending);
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
        const placement = pinExportPayload && pinExportPayload.importPlacement === 'new' ? 'new' : 'current';
        let msg = 'mnpinner?action=importPinJSON&source=clipboard&packageId=' + encodeURIComponent(plan.pinPlan.packageId);
        msg += '&placement=' + encodeURIComponent(placement) + '&requestId=' + encodeURIComponent(token) + '&replyNotificationName=MNKBChapterPinnerReply';
        if (archive) msg += '&reportReceipt=1&library=1&bookTitle=' + encodeURIComponent(archive.book.bookTitle) + '&sectionTitle=' + encodeURIComponent(archive.sec.title);
        if (plan.pinPlan.targetNodeId) msg += '&targetNodeId=' + encodeURIComponent(plan.pinPlan.targetNodeId);
        MNUtil.postNotification('AddonBroadcast', { message: msg });
        broadcasted = true;
      }
    } catch (err) {
      broadcastError = text(err && err.message || err);
    } finally {
      if (pending) pending.sending = false;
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
    if (archive) {
      // A synchronous reply may have advanced the persisted state before postNotification returned.
      const lib = loadBookReadingLibrary();
      const book = lib.books.find(entry => entry.bookKey === archive.book.bookKey);
      const sec = book && book.sections.find(entry => entry.sectionId === archive.sec.sectionId);
      if (sec && sec.delivery && sec.delivery.requestId === token) {
        if (['received', 'complete', 'cancelled', 'failed'].includes(sec.delivery.status)) Object.assign(delivery, sec.delivery, { copied, broadcasted });
        if (!broadcasted) delivery.error = copyError || broadcastError || (copied ? '未发送通知，可在 MNPinner 中粘贴导入' : '无法复制顺读清单');
        sec.delivery = delivery;
        if (broadcasted) sec.lastPushedAt = delivery.sentAt;
        writeBookReadingLibrary(lib);
      }
    }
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
    if ((!old || hasPinPlan) && hasSourceOccurrences(plan)) loadCardSourceLocators();
    if (old) {
      logPrep('INFO', 'preview.replayed', '命中已完成回执，进入幂等重放预览', {
        requestId: plan.requestId,
        studySetId: binding.studySetId
      });
      return { replayed: true, context: binding, epoch: epoch(owner), receipt: clone(old) };
    }
    if (busy || owner._searchMutationInFlight) {
      prepFail('chapter-prep-busy', 'preview', '当前有其他整理或索引写入任务正在执行', {
        requestId: plan.requestId,
        busy,
        searchMutationInFlight: !!owner._searchMutationInFlight
      });
    }
    const proofTrees = plan.proofTrees || [];
    const proofUpgrades = plan.proofUpgrades || [];
    const duplicateMerges = plan.duplicateMerges || [];
    shellCreationContext(plan, binding.studySetId, 'preview');

    const cache = new Map();
    const idMap = Object.create(null);
    const canonicalRefMap = new Map();
    const ghostParentBefore = Object.create(null);
    const groupResolutions = [];
    const seenGroupPair = new Set();
    const missingOptionalIds = [];

    function resolveExisting(requestedId, roleContext, countPlanReference = true, allowMissing = false) {
      const res = resolveCardIdentity(owner, requestedId, roleContext, allowMissing);
      if (!res) return null;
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
        if (cache.size >= 5000) {
          prepFail('chapter-prep-existing-card-budget', 'preview', '单次章节预备计划引用的既有卡片超过上限 5000 张', {
            requestId: plan.requestId,
            limit: 5000,
            overflowNoteId: res.resolvedId
          });
        }
        cache.set(res.resolvedId, buildCardSnapshot(res));
      }
      return { card: cache.get(res.resolvedId), resolution: res };
    }

    // First pass: resolve all explicit non-$slot plan references to canonical Group IDs
    const resolvedCleanups = plan.scopedCleanups.map((op) => {
      const targetResolved = (op.op === 'move' || op.op === 'move_and_rename') && !isSlot(op.targetParentId)
        ? resolveExisting(op.targetParentId, 'scopedCleanup.target:' + op.noteId, true)
        : null;
      const resolved = resolveExisting(op.noteId, 'scopedCleanup:' + op.op, true, op.optional === true);
      if (!resolved) {
        missingOptionalIds.push(op.noteId);
        return { op, card: null, resolution: null, targetCard: targetResolved ? targetResolved.card : null, missingOptional: true };
      }
      return { op, card: resolved.card, resolution: resolved.resolution, targetCard: targetResolved ? targetResolved.card : null, missingOptional: false };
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
    for (const occ of plan.sourceOccurrences || []) {
      if (!isSlot(occ.targetRef)) resolveExisting(occ.targetRef, 'sourceOccurrence:' + occ.targetRef, true);
    }
    const resolvedProofTreeTargets = new Map();
    const proofTreeFieldsBefore = Object.create(null);
    const pinkReplacementBefore = Object.create(null);
    let pinkInPlaceTreeCount = 0;
    let pinkInPlaceNodeCount = 0;
    let pinkVerifiedReplaceTreeCount = 0;
    let pinkVerifiedReplaceDeleteCount = 0;
    let pinkProtectedSkippedCount = 0;
    let parentOverviewWriteCount = 0;
    let parentOverviewUpdateCount = 0;
    let parentOverviewSkippedCount = 0;
    for (const tree of proofTrees) {
      if (!isSlot(tree.targetRef)) {
        const resolvedTarget = resolveExisting(tree.targetRef, 'proofTree.target:' + tree.targetRef, true);
        resolvedProofTreeTargets.set(tree.targetRef, resolvedTarget);
        const targetWrapped = resolvedTarget.resolution.wrapped;
        const pState = inspectProofFieldState(targetWrapped);
        proofTreeFieldsBefore[resolvedTarget.card.id] = pState.snapshotItems;
        const ovState = classifyParentProofFieldForOverview(pState, tree, id => id);
        const proofFieldBlocked = pState.hasAnyContent && !['already-matches', 'verified-legacy-overview'].includes(ovState.status);
        const skipByNonEmpty = tree.allowAdditionalProof !== true && proofFieldBlocked;
        if (ovState.desiredOverview) {
          if (ovState.status === 'empty') parentOverviewWriteCount += 1;
          else if (ovState.status === 'verified-legacy-overview') parentOverviewUpdateCount += 1;
          else if (ovState.status === 'protected-non-empty' || ovState.status === 'missing-field') parentOverviewSkippedCount += 1;
        }
        if (tree.replaceExistingPinkSteps === true) {
          const {
            verifiedRoots,
            verifiedDeleteIds,
            protectedChildIds,
            unverifiedProtectedIds
          } = collectVerifiedPinkProofSubtrees(targetWrapped, pinkReplacementOptions(tree));
          pinkReplacementBefore[tree.targetRef] = pinkReplacementSnapshot(verifiedRoots);
          const mode = tree.mode === undefined ? 'full' : tree.mode;
          const pureRoots = collectDirectPurePinkChildren(targetWrapped);
          const isExactMatch = !skipByNonEmpty
            && (mode !== 'outline' || !(Array.isArray(tree.requiredRefs) && tree.requiredRefs.length > 0))
            && pureRoots.length > 0
            && pinkRootsAlreadySatisfyPlan(pureRoots, tree.steps, id => id, verifiedRoots);
          if (!skipByNonEmpty && !isExactMatch) {
            const syncMode = tree.pinkSyncMode || 'auto';
            const canInPlace = (mode !== 'outline' || !(Array.isArray(tree.requiredRefs) && tree.requiredRefs.length > 0))
              && verifiedRoots.length > 0
              && arePinkTreesIsomorphic(verifiedRoots, tree.steps);
            const protectedPinkOnlyCount = unverifiedProtectedIds.length + protectedChildIds.filter(cid => {
              const rawCh = MNUtil.getNoteById(cid, false);
              if (!rawCh) return false;
              const chColor = Number(rawCh.colorIndex !== undefined ? rawCh.colorIndex : (rawCh.note && rawCh.note.colorIndex));
              return chColor === PROOF_STEP_COLOR_INDEX;
            }).length;
            pinkProtectedSkippedCount += protectedPinkOnlyCount;
            if (syncMode === 'in-place') {
              if (canInPlace) {
                pinkInPlaceTreeCount += 1;
                pinkInPlaceNodeCount += countProofStepNodes(tree.steps);
              }
            } else if (syncMode === 'auto' && canInPlace) {
              pinkInPlaceTreeCount += 1;
              pinkInPlaceNodeCount += countProofStepNodes(tree.steps);
            } else if (verifiedDeleteIds.length > 0) {
              pinkVerifiedReplaceTreeCount += 1;
              pinkVerifiedReplaceDeleteCount += verifiedDeleteIds.length;
            }
          }
          for (const oldPinkId of verifiedDeleteIds) {
            const pinkRes = resolveExisting(oldPinkId, 'proofTree.replacePink:' + tree.targetRef, false);
            if (pinkRes.card.sameStudySetReference || !pinkRes.card.canMove) {
              prepFail('chapter-prep-protected-card:' + pinkRes.card.id, 'preview', '待替换的粉色证明步骤子卡受保护，不允许移除', {
                targetRef: tree.targetRef,
                pinkNodeId: pinkRes.card.id
              });
            }
          }
        }
      }
      for (const rRef of tree.requiredRefs || []) {
        if (!isSlot(rRef)) resolveExisting(rRef, 'proofTree.required:' + tree.targetRef, true);
      }
      for (const lRef of collectStepInlineRefs(tree.steps)) {
        if (!isSlot(lRef)) {
          const linked = resolveExisting(lRef, 'proofTree.link:' + tree.targetRef, true);
          const target = resolvedProofTreeTargets.get(tree.targetRef);
          need(!target || linked.card.id !== target.card.id, 'chapter-prep-self-proof-link:' + lRef);
        }
      }
      if (typeof tree.parentOverviewParagraph === 'string' && tree.parentOverviewParagraph.trim()) {
        for (const lRef of extractInlineNoteRefs(tree.parentOverviewParagraph)) {
          if (!isSlot(lRef)) resolveExisting(lRef, 'proofTree.parentOverviewLink:' + tree.targetRef, true);
        }
      }
    }
    const proofUpgradeBefore = Object.create(null);
    for (const upg of proofUpgrades) {
      const upgResolved = resolveExisting(upg.noteId, 'proofUpgrade.target:' + upg.noteId, true);
      if (upgResolved.card.sameStudySetReference) {
        prepFail('chapter-prep-protected-card:' + upgResolved.card.id, 'preview', '同学习集同步引用卡不允许原地替换证明评论', {
          noteId: upg.noteId,
          resolvedId: upgResolved.card.id
        });
      }
      proofUpgradeBefore[upgResolved.card.id] = inspectProofFieldState(upgResolved.resolution.wrapped).snapshotItems;
      for (const p of upg.paragraphs || []) {
        for (const lRef of extractInlineNoteRefs(p)) {
          if (!isSlot(lRef)) resolveExisting(lRef, 'proofUpgrade.link:' + upg.noteId, true);
        }
      }
    }

    const scheduledMovedOutIds = new Map();
    for (const item of resolvedCleanups) {
      if (item.missingOptional) continue;
      if (item.op.op === 'move' || item.op.op === 'move_and_rename') {
        const tgt = item.targetCard ? item.targetCard.id : item.op.targetParentId;
        scheduledMovedOutIds.set(item.card.id, tgt);
      }
    }

    const resolvedDuplicateMerges = duplicateMerges.map((dm) => {
      const targetResolved = resolveExisting(dm.targetId, 'duplicateMerge.target:' + dm.sourceId, true);
      const sourceResolved = resolveExisting(dm.sourceId, 'duplicateMerge.source:' + dm.sourceId, true, dm.optional === true);
      const anchoredCallers = new Set((dm.restoreCallerLinksAfter || []).map(a => a.callerId));
      const repairing = !sourceResolved || sourceResolved.card.id === targetResolved.card.id;
      const callerMap = new Map();
      for (const cid of mergeCallerIds(dm)) {
        const caller = resolveExisting(cid, 'duplicateMerge.caller:' + dm.sourceId, false, !anchoredCallers.has(cid));
        if (caller) callerMap.set(cid, caller.card.id);
        if (!caller || !repairing || !anchoredCallers.has(cid)) continue;
        const comments = Array.from(caller.resolution.wrapped.comments || caller.resolution.raw.comments || []);
        for (const anchor of dm.restoreCallerLinksAfter.filter(a => a.callerId === cid)) {
          need(comments.some(cm => commentLinksTo(cm, anchor.afterNoteId)), 'chapter-prep-restore-caller-anchor-not-found:' + cid + ':' + anchor.afterNoteId);
        }
      }
      dm = { ...dm, incomingCallerIds: [...new Set(callerMap.values())],
        restoreCallerLinksAfter: (dm.restoreCallerLinksAfter || []).map(a => ({ ...a, callerId: callerMap.get(a.callerId) })) };
      if (!sourceResolved) {
        missingOptionalIds.push(dm.sourceId);
        return { dm, sourceCard: null, sourceResolution: null, targetCard: targetResolved.card, targetResolution: targetResolved.resolution, missingOptional: true };
      }
      if (sourceResolved.card.id !== targetResolved.card.id) {
        scheduledMovedOutIds.set(sourceResolved.card.id, targetResolved.card.id);
      }
      return { dm, sourceCard: sourceResolved.card, sourceResolution: sourceResolved.resolution, targetCard: targetResolved.card, targetResolution: targetResolved.resolution, missingOptional: false };
    });

    const candidateEmptyContainers = new Map();
    for (const item of resolvedCleanups) {
      if (item.missingOptional || item.op.op !== 'remove_empty_container') continue;
      const c = item.card, res = item.resolution;
      const isRemovableCls = isRemovableEmptyContainerTitle(c.title, res.wrapped, owner);
      if (!c.sameStudySetReference && c.canMove && isRemovableCls && hasOnlyStructuralContainerComments(res.raw, res.wrapped)) {
        const resolvedChildren = (c.children || []).map(childId => {
          let rId = childId;
          try { rId = resolveCardIdentity(owner, childId, 'containerChild:' + c.id).resolvedId; } catch (_) {}
          return rId;
        });
        candidateEmptyContainers.set(c.id, resolvedChildren);
      }
    }
    let containerFixedPointChanged = true;
    while (containerFixedPointChanged) {
      containerFixedPointChanged = false;
      for (const [cid, childIds] of candidateEmptyContainers.entries()) {
        const allVacated = childIds.every(rcid => {
          if (rcid === cid) return true;
          const plannedTarget = scheduledMovedOutIds.get(rcid);
          if (plannedTarget && plannedTarget !== cid) return true;
          return candidateEmptyContainers.has(rcid);
        });
        if (!allVacated) {
          candidateEmptyContainers.delete(cid);
          containerFixedPointChanged = true;
        }
      }
    }

    const drifts = [];
    const cleanupNewTitleMap = new Map();
    const seenCanonicalRename = new Set();
    const seenCanonicalMove = new Set();
    const effectiveCleanups = [];

    for (const item of resolvedCleanups) {
      if (item.missingOptional) {
        effectiveCleanups.push({
          requestedId: item.op.noteId,
          cardId: item.op.noteId,
          op: item.op.op,
          applyRename: false,
          applyMove: false,
          detachGhostSource: false,
          skipReason: 'optional-card-not-found'
        });
        continue;
      }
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
      let convertToRole = '';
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
        const hasExplicitOldRole = !!extractExplicitLeafRole(card.title);
        const hasTemplateFields = !!(T && typeof T.hasHtmlCommentSafe === 'function' && T.hasHtmlCommentSafe(resolution.wrapped));
        const oldRole = extractExplicitLeafRole(card.title)
          || (T && typeof T.getNoteType === 'function' && T.getNoteType(resolution.wrapped, true, false))
          || (T && typeof T.getNoteTypeByColor === 'function' && T.getNoteTypeByColor(resolution.raw && resolution.raw.colorIndex))
          || '';
        const newRole = extractExplicitLeafRole(op.newTitle);
        if (newRole && (!hasExplicitOldRole && !hasTemplateFields ? oldRole !== newRole : (oldRole && oldRole !== '归类' && oldRole !== newRole))) {
          if ((hasExplicitOldRole || hasTemplateFields) && !isCompatibleRoleConversion(oldRole, newRole)) {
            prepFail('chapter-prep-unsupported-role-conversion:' + cardId, 'preview', '不支持跨该卡片角色直接原地转换：' + oldRole + ' -> ' + newRole, {
              noteId: op.noteId,
              resolvedId: cardId,
              fromRole: oldRole,
              toRole: newRole
            });
          }
          const roleFirstFieldMap = { '命题': '证明', '例子': '证明', '反例': '反例', '思想方法': '原理' };
          const neededField = roleFirstFieldMap[newRole];
          const isLegacySource = !!(T && typeof T.isOldTemplateCard === 'function' && T.isOldTemplateCard(resolution.wrapped));
          if (!isLegacySource && hasTemplateFields && neededField && roleFirstFieldMap[oldRole] && roleFirstFieldMap[oldRole] !== neededField && T && T.singleHtmlCommentTemplateNoteIds) {
            const tplId = T.singleHtmlCommentTemplateNoteIds[neededField];
            if (!tplId) {
              prepFail('chapter-prep-missing-field-template:' + neededField, 'preview', '缺少跨角色转换所需的单字段模板卡片 ID：' + neededField, {
                noteId: op.noteId,
                resolvedId: cardId,
                fromRole: oldRole,
                toRole: newRole
              });
            }
          }
          convertToRole = newRole;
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
      let containerSkipReason = '';
      if (applyRemoveEmptyContainer) {
        if (card.sameStudySetReference || !card.canMove) {
          prepFail('chapter-prep-protected-card:' + cardId, 'preview', '该归类容器受保护，不能移除', {
            noteId: op.noteId,
            resolvedId: cardId
          });
        }
        if (!isRemovableEmptyContainerTitle(card.title, resolution.wrapped, owner)) {
          prepFail('chapter-prep-remove-non-workflow-container:' + cardId, 'preview', 'remove_empty_container 仅允许清理空的“所需知识”、“相关思想方法”、历史存档分库归类或历史旧格式归类卡', {
            noteId: op.noteId,
            resolvedId: cardId,
            title: card.title
          });
        }
        if (!hasOnlyStructuralContainerComments(resolution.raw, resolution.wrapped)) {
          if (op.optional === true) {
            applyRemoveEmptyContainer = false;
            containerSkipReason = 'optional-container-has-user-content';
          } else {
            prepFail('chapter-prep-container-has-user-content:' + cardId, 'preview', '归类卡内含非结构性摘录或思考评论，拒绝自动移除', {
              noteId: op.noteId,
              resolvedId: cardId
            });
          }
        } else if (!candidateEmptyContainers.has(cardId)) {
          if (op.optional === true) {
            applyRemoveEmptyContainer = false;
            containerSkipReason = 'optional-container-not-empty';
          } else {
            let blockingChildId = '';
            for (const childId of card.children || []) {
              let resolvedChildId = childId;
              try { resolvedChildId = resolveCardIdentity(owner, childId, 'containerChild:' + cardId).resolvedId; } catch (_) {}
              const plannedTarget = scheduledMovedOutIds.get(resolvedChildId);
              if ((!plannedTarget || plannedTarget === cardId) && !candidateEmptyContainers.has(resolvedChildId)) {
                blockingChildId = resolvedChildId;
                break;
              }
            }
            prepFail('chapter-prep-container-not-empty:' + cardId, 'preview', '归类卡下仍有未迁出的子卡片，不能执行 remove_empty_container', {
              noteId: op.noteId,
              resolvedId: cardId,
              remainingChildId: blockingChildId
            });
          }
        }
        if (applyRemoveEmptyContainer && card.parentId) resolveExisting(card.parentId, 'removeEmptyContainer.parent:' + cardId, false);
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
        ...(op.optional === true ? { optional: true } : {}),
        ...(op.applyTemplate === true ? { applyTemplate: true } : {}),
        applyRename,
        ...(applyRename ? { newTitle: op.newTitle } : {}),
        ...(convertToRole ? { convertToRole } : {}),
        applyMove,
        ...(applyMove ? { targetParentRef: resolvedTargetRef } : {}),
        ...(applyRemoveEmptyContainer ? { applyRemoveEmptyContainer: true } : {}),
        ...(containerSkipReason ? { skipReason: containerSkipReason } : {}),
        detachGhostSource: resolution.hasStaleGhostParent
      });
    }

    const effectiveDuplicateMerges = [];
    for (const item of resolvedDuplicateMerges) {
      const { dm, sourceCard, sourceResolution, targetCard, targetResolution, missingOptional } = item;
      if (missingOptional) {
        effectiveDuplicateMerges.push({
          requestedSourceId: dm.sourceId,
          sourceCardId: dm.sourceId,
          targetCardId: targetCard.id,
          applyMerge: false,
          repairIncomingOnly: Array.isArray(dm.incomingCallerIds) && dm.incomingCallerIds.length > 0,
          ...(Array.isArray(dm.incomingCallerIds) && dm.incomingCallerIds.length > 0 ? { incomingCallerIds: dm.incomingCallerIds.slice() } : {}),
          ...(Array.isArray(dm.restoreCallerLinksAfter) && dm.restoreCallerLinksAfter.length > 0 ? { restoreCallerLinksAfter: dm.restoreCallerLinksAfter.slice() } : {}),
          skipReason: 'optional-source-not-found'
        });
        continue;
      }
      if (sourceCard.id === targetCard.id) {
        if (sourceResolution.wasGroupResolved) {
          effectiveDuplicateMerges.push({
            requestedSourceId: dm.sourceId,
            sourceCardId: sourceCard.id,
            targetCardId: targetCard.id,
            applyMerge: false,
            repairIncomingOnly: Array.isArray(dm.incomingCallerIds) && dm.incomingCallerIds.length > 0,
            ...(Array.isArray(dm.incomingCallerIds) && dm.incomingCallerIds.length > 0 ? { incomingCallerIds: dm.incomingCallerIds.slice() } : {}),
            ...(Array.isArray(dm.restoreCallerLinksAfter) && dm.restoreCallerLinksAfter.length > 0 ? { restoreCallerLinksAfter: dm.restoreCallerLinksAfter.slice() } : {}),
            skipReason: 'already-merged-into-target'
          });
          continue;
        }
        prepFail('chapter-prep-self-merge:' + sourceCard.id, 'preview', '不能将卡片合并到自身', {
          sourceId: dm.sourceId,
          targetId: dm.targetId
        });
      }
      if (sourceCard.sameStudySetReference || targetCard.sameStudySetReference || !sourceCard.canMove) {
        prepFail('chapter-prep-protected-card:' + sourceCard.id, 'preview', '受保护卡片或学习集内同步引用卡不允许执行重复知识点归并', {
          sourceId: dm.sourceId,
          targetId: dm.targetId
        });
      }
      const srcRole = extractExplicitLeafRole(sourceCard.title)
        || (T && typeof T.getNoteType === 'function' && T.getNoteType(sourceResolution.wrapped, true, false))
        || (T && typeof T.getNoteTypeByColor === 'function' && T.getNoteTypeByColor(sourceResolution.raw && sourceResolution.raw.colorIndex))
        || '';
      const tgtEffectiveTitle = cleanupNewTitleMap.get(targetCard.id) || targetCard.title;
      const tgtRole = extractExplicitLeafRole(tgtEffectiveTitle)
        || (T && typeof T.getNoteType === 'function' && T.getNoteType(targetResolution.wrapped, true, false))
        || (T && typeof T.getNoteTypeByColor === 'function' && T.getNoteTypeByColor(targetResolution.raw && targetResolution.raw.colorIndex))
        || '';
      if (!isCompatibleKnowledgeMergeRoles(srcRole, tgtRole)) {
        prepFail('chapter-prep-incompatible-merge-roles:' + sourceCard.id, 'preview', '重复知识点合并要求相同类型或思想方法与命题互转合并', {
          sourceId: dm.sourceId,
          targetId: dm.targetId,
          sourceRole: srcRole,
          targetRole: tgtRole
        });
      }
      let cursor = targetCard.parentId;
      const visitedAnc = new Set([targetCard.id]);
      while (cursor) {
        if (cursor === sourceCard.id) {
          prepFail('chapter-prep-merge-into-descendant:' + sourceCard.id, 'preview', '目标卡片位于待合并来源卡片的子树中，无法合并', {
            sourceId: dm.sourceId,
            targetId: dm.targetId
          });
        }
        if (visitedAnc.has(cursor)) break;
        visitedAnc.add(cursor);
        cursor = resolveExisting(cursor, 'duplicateMerge.ancestor:' + dm.sourceId, false).card.parentId;
      }
      if (dm.expectedSourceTitle !== undefined && !matchesTitle(sourceCard, dm.expectedSourceTitle)) {
        drifts.push({ kind: 'merge-source-title', sourceId: sourceCard.id, expectedTitle: dm.expectedSourceTitle, actualTitle: sourceCard.title });
      }
      if (dm.expectedTargetTitle !== undefined && !matchesTitle(targetCard, dm.expectedTargetTitle, tgtEffectiveTitle)) {
        drifts.push({ kind: 'merge-target-title', targetId: targetCard.id, expectedTitle: dm.expectedTargetTitle, actualTitle: targetCard.title });
      }
      if (sourceCard.parentId) resolveExisting(sourceCard.parentId, 'duplicateMerge.sourceParent:' + sourceCard.id, false);
      effectiveDuplicateMerges.push({
        requestedSourceId: dm.sourceId,
        sourceCardId: sourceCard.id,
        targetCardId: targetCard.id,
        sourceRole: srcRole,
        targetRole: tgtRole,
        applyMerge: true,
        ...(Array.isArray(dm.incomingCallerIds) && dm.incomingCallerIds.length > 0 ? { incomingCallerIds: dm.incomingCallerIds.slice() } : {})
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

    if (missingOptionalIds.length > 0) {
      logPrep('INFO', 'preview.optionalCleanupMissing', '可选局部整理卡片在实时库中已不存在（已合并消亡或删除），安全跳过', {
        requestId: plan.requestId,
        skippedCount: missingOptionalIds.length,
        noteIds: missingOptionalIds
      });
    }

    if (drifts.length > 0) {
      logPrep('INFO', 'preview.metadataDrift', '既有卡片 ID 匹配通过（忽略预期标题/旧父节点文本差异）', {
        requestId: plan.requestId,
        driftCount: drifts.length,
        drifts: drifts.slice(0, 30)
      });
    }

    const slotSpecs = buildSlotSpecs(plan);
    const reuseMatches = {};
    if (plan.meta && plan.meta.reuseSlotsFrom) {
      const byId = new Map(slotSpecs.map(spec => [spec.slotId, spec]));
      const matched = new Map();
      function findLiveSlot(slotId) {
        if (matched.has(slotId)) return matched.get(slotId);
        const spec = byId.get(slotId);
        const parent = isSlot(spec.parentId)
          ? findLiveSlot(spec.parentId)
          : resolveExisting(spec.parentId, 'reuseSlot.parent:' + slotId, false).resolution.wrapped;
        const id = parent && findReusableChild(parent, spec.title, spec.role, binding.studySetId);
        const card = id && resolveExisting(id, 'reuseSlot:' + slotId, false).resolution.wrapped;
        matched.set(slotId, card);
        return card;
      }
      for (const [slotId, ownerId] of Object.entries(plan.meta.reuseSlotsFrom)) {
        const card = findLiveSlot(slotId);
        if (!card) prepFail('chapter-prep-shared-card-missing:' + slotId, 'preview', '本批沿用的卡片尚未找到，请先导入它所属的预备包', {slotId, ownerId});
        reuseMatches[slotId] = text(card.noteId);
      }
    }
    const templateRoles = new Set(slotSpecs.map(spec => spec.role));
    for (const dm of effectiveDuplicateMerges) {
      if (dm.applyMerge && dm.targetRole && T && T.types && T.types[dm.targetRole]) {
        templateRoles.add(dm.targetRole);
      }
    }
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

    for (const [targetRef, resolved] of resolvedProofTreeTargets.entries()) {
      const targetCard = resolved.card;
      if (!targetCard.canParent) {
        prepFail('chapter-prep-protected-parent:' + targetCard.id, 'preview', '目标命题卡片不可挂载证明子节点', {
          targetRef,
          resolvedTargetId: targetCard.id,
          originKind: targetCard.originKind
        });
      }
      const effectiveTitle = cleanupNewTitleMap.get(targetCard.id) || targetCard.title;
      const prospectiveTarget = Object.create(resolved.resolution.wrapped);
      Object.defineProperties(prospectiveTarget, { title: { value: effectiveTitle }, noteTitle: { value: effectiveTitle } });
      const targetRole = T && typeof T.getNoteType === 'function'
        ? (T.getNoteType(prospectiveTarget, true, false) || T.getNoteType(prospectiveTarget, true) || '')
        : '';
      if (targetRole && !PROOF_ROLES.includes(targetRole)) {
        prepFail('chapter-prep-proof-target-invalid-role:' + targetCard.id, 'preview', '目标卡片角色不支持挂载证明子卡片树', {
          targetRef,
          resolvedTargetId: targetCard.id,
          role: targetRole
        });
      }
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
      duplicateMergeCount: duplicateMerges.length,
      roleConversionCount: effectiveCleanups.filter(c => !!c.convertToRole).length,
      newClassificationCount: plan.newClassifications.length,
      newLeafShellCount: plan.newLeafShells.length,
      proofTreeCount: proofTrees.length,
      pinkInPlaceTreeCount,
      pinkInPlaceNodeCount,
      pinkVerifiedReplaceTreeCount,
      pinkVerifiedReplaceDeleteCount,
      pinkProtectedSkippedCount,
      parentOverviewWriteCount,
      parentOverviewUpdateCount,
      parentOverviewSkippedCount,
      proofUpgradeCount: proofUpgrades.length,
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
      ...(Object.keys(reuseMatches).length ? { reuseMatches } : {}),
      ghostParentBefore,
      ...(missingOptionalIds.length > 0 ? { missingOptionalIds } : {}),
      ...(Object.keys(proofTreeFieldsBefore).length > 0 ? { proofTreeFieldsBefore } : {}),
      ...(Object.keys(pinkReplacementBefore).length > 0 ? { pinkReplacementBefore } : {}),
      ...(Object.keys(proofUpgradeBefore).length > 0 ? { proofUpgradeBefore } : {}),
      effectiveCleanups,
      ...(effectiveDuplicateMerges.length > 0 ? { effectiveDuplicateMerges } : {}),
      templateSpecs: Object.fromEntries([...templateRoles].map(role => [role, T.getEmptyCardTemplateSpec(role)])),
      stats
    });
    logPrep('INFO', 'preview.ok', hasPinPlan ? '章节预备计划预检通过' : '局部整理与归类计划预检通过', Object.assign({ requestId: plan.requestId, studySetId: binding.studySetId }, stats));
    return prepared;
  }

  function describe(prepared) {
    if (prepared.archiveOnly) {
      return ['仅更新顺读库。', ...prepared.updates.map(item => {
        const change = item.changes;
        const action = !change ? '新增章节 · ' + item.to + ' 条' : change.unchanged ? '内容相同' : [
          change.added ? '加入 ' + change.added + ' 条' : '',
          change.removed ? '移出或改写 ' + change.removed + ' 条' : '',
          change.structureChanged ? '目录或分组调整' : ''
        ].filter(Boolean).join('，') || '顺序调整';
        return item.title + ' · ' + action + (item.hidden ? ' · 保持移出' : '');
      }), ...(prepared.updates.length ? [] : ['已有更新的版本，保留当前条目。'])].join('\n');
    }
    if (prepared.replayed) {
      return prepared.receipt && prepared.receipt.pinExportPayload
        ? '该章节预备计划已完成，再次确认可更新书目库归档，再到书目顺读库选择章节和位置（不会重复建卡）。'
        : '该局部整理与归类计划已完成，本次不会重复修改卡片。';
    }
    const s = prepared.stats;
    const groupNoteSuffix = s.groupResolvedCount > 0 ? `（含 ${s.groupResolvedCount} 处摘录 Note ID 自动归一至宿主卡片 Group ID）` : '';
    const pinkReconcileLine = (
      (s.pinkInPlaceTreeCount || 0) + (s.pinkVerifiedReplaceTreeCount || 0) + (s.pinkProtectedSkippedCount || 0) > 0
    )
      ? [`粉色证明调和：原地更新 ${s.pinkInPlaceTreeCount || 0} 棵（${s.pinkInPlaceNodeCount || 0} 张卡，保留 ID）、安全替旧 ${s.pinkVerifiedReplaceTreeCount || 0} 棵（删 ${s.pinkVerifiedReplaceDeleteCount || 0} 张血统命中旧粉卡）、自动保护跳过 ${s.pinkProtectedSkippedCount || 0} 张（未命中指纹/含手写摘录/已入复习）`]
      : [];
    const parentOverviewLine = (
      (s.parentOverviewWriteCount || 0) + (s.parentOverviewUpdateCount || 0) > 0
    )
      ? [`母命题证明总纲：新写 ${s.parentOverviewWriteCount || 0} 张、血统原地更新 ${s.parentOverviewUpdateCount || 0} 张${s.parentOverviewSkippedCount ? `（保护跳过 ${s.parentOverviewSkippedCount} 张）` : ''}`]
      : [];
    const proofExtra = [
      ...(s.duplicateMergeCount > 0 ? [`重复知识点归并（B → A）：${s.duplicateMergeCount} 组（自动映射字段并迁移入向引用与 Pin）`] : []),
      ...(s.roleConversionCount > 0 ? [`跨角色原地转换：${s.roleConversionCount} 张（同步更新颜色与首字段）`] : []),
      ...(s.proofTreeCount > 0 ? [`证明步骤子卡片树：${s.proofTreeCount} 棵（粉色 colorIndex=3，保留未合并状态供消化审校）`] : []),
      ...pinkReconcileLine,
      ...parentOverviewLine,
      ...(s.proofUpgradeCount > 0 ? [`既有割裂证明行内整合：${s.proofUpgradeCount} 处（含媒体零损守卫）`] : [])
    ];
    if (!s.hasPinPlan) {
      return [
        `整理批次：${s.folderDisplayName}`,
        `1. 局部卡片整理与归位：${s.cleanupCount} 项（同步所属关系与搜索索引，清理空所需知识壳）`,
        ...(s.newClassificationCount > 0 ? [`2. 新建主库归类分支：${s.newClassificationCount} 个（同名自动幂等复用）`] : []),
        ...(s.newLeafShellCount > 0 ? [`3. 新建空壳卡片：${s.newLeafShellCount} 张`] : []),
        ...proofExtra,
        `已按卡片 Group ID 核验 ${s.existingChecked} 张既有卡片${groupNoteSuffix}；整批支持原生撤销。`
      ].join('\n');
    }
    return [
      `目标章节：${s.folderDisplayName}`,
      `1. 新建归类分支：${s.newClassificationCount} 个（同名自动幂等复用）`,
      `2. 新建空壳卡片：${s.newLeafShellCount} 张（预设标准颜色、字段头与所属关系，正文留空待阅读 Merge）`,
      `3. 局部卡片整理：${s.cleanupCount} 项（补齐记号或就近归位历史粗卡）`,
      `4. 顺读清单归档：${s.pinCount} 条（默认静默归档至书目顺读库，可在书目顺读库中选择章节和导入位置）`,
      ...proofExtra,
      `已按卡片 Group ID 核验 ${s.existingChecked} 张既有卡片${groupNoteSuffix}；整批支持原生撤销。`
    ].join('\n');
  }

  function findReusableChild(parentNote, targetTitle, expectedRole, studySetId) {
    const normalizedTarget = normalizeSpaces(targetTitle);
    const canonicalTarget = canonicalTitle(targetTitle);
    const targetStem = canonicalConceptStem(targetTitle, expectedRole);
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
      const childDisp = extractDisplayTitle(child, rawChildTitle);
      const childCanon = canonicalTitle(childDisp);
      const childStem = canonicalConceptStem(childDisp, expectedRole);
      const matchedExactOrCanon = childNorm === normalizedTarget || (!!canonicalTarget && childCanon === canonicalTarget);
      const matchedConceptStem = expectedRole !== '归类' && !!targetStem && childStem === targetStem;
      if (!matchedExactOrCanon && !matchedConceptStem) continue;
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
    if (role !== '归类' && typeof T.isOldTemplateCard === 'function' && T.isOldTemplateCard(parentNote)) return null;
    const field = role === '归类' ? '包含' : '相关链接';
    if (T.findFieldObjectByNormalizedName(parentNote, field)) return null;
    need(T.types[role] && T.types[role].fields.includes(field), 'chapter-prep-parent-type-unresolved:' + parentNote.noteId);
    return { role, field };
  }

  function prepareShellParent(parentNote, childRole, resolveConversion) {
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
    let expectedId = noteId;
    if (hadFields) T.ensureLegacyCardTemplate(parentNote, role, { preserveLinks: true });
    if (matches) {
      const maker = Object.create(T);
      maker.getQuickReadingMakeCardPolicy = () => ({ mode: 'normal', noteType: role, colorIndex: parentNote.colorIndex });
      const made = maker.makeCard(parentNote, false, false, {
        noteType: role, undoGrouping: false, requireSynchronous: true, deferFinalIndexSync: true, silent: true,
        preserveExistingFieldContent: hadFields
      });
      need(made && typeof made.then !== 'function' && made.noteId, 'chapter-prep-parent-card-identity-changed:' + noteId);
      if (text(made.noteId) !== noteId) {
        parentNote = resolveConversion(noteId, made, parentId);
        expectedId = text(made.noteId);
      }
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
    need(text(parentNote.noteId) === expectedId && text(parentNote.parentNote && parentNote.parentNote.noteId) === parentId,
      'chapter-prep-parent-location-changed:' + noteId);
    need(T.findFieldObjectByNormalizedName(parentNote, field), 'chapter-prep-parent-field-missing:' + noteId + ':' + field);
    return true;
  }

  function shellCreationContext(plan, studySetId, stage) {
    if (!plan.newClassifications.length && !plan.newLeafShells.length && !(plan.proofTrees || []).length) return null;
    const db = typeof Database !== 'undefined' && Database && typeof Database.sharedInstance === 'function' && Database.sharedInstance();
    const notebook = db && typeof db.getNotebookById === 'function' && db.getNotebookById(studySetId);
    const document = notebook && notebook.mainDocMd5 && typeof MNUtil.getDocById === 'function' && MNUtil.getDocById(notebook.mainDocMd5);
    if (!document || typeof Note === 'undefined' || !Note || typeof Note.createWithTitleNotebookDocument !== 'function') {
      prepFail('chapter-prep-native-create-unavailable', stage, '无法创建没有页码的空白卡。请确认学习集已打开并已添加 PDF。', {
        requestId: plan.requestId, studySetId
      });
    }
    return { notebook, document };
  }

  function createUnanchoredNote(title, context) {
    // Topic-only creation sets page zero. The document-aware constructor leaves both pages unset.
    return Note.createWithTitleNotebookDocument(title, context.notebook, context.document);
  }

  function createEmptyShell(createContext, parentNote, role, title) {
    const spec = T.types[role];
    need(spec && Number.isInteger(spec.colorIndex) && Array.isArray(spec.fields), 'chapter-prep-missing-role-spec:' + role);
    const raw = createUnanchoredNote(title, createContext);
    const noteId = checkId(String(raw && raw.noteId || '').trim());
    const wrapped = MNNote.new(MNUtil.getNoteById(noteId, false) || raw, false);
    need(wrapped, 'chapter-prep-created-note-missing:' + noteId);
    if (!wrapped.note) wrapped.note = raw;
    wrapped.note.colorIndex = spec.colorIndex;
    parentNote.addChild(wrapped);
    const maker = Object.create(T);
    maker.getQuickReadingMakeCardPolicy = () => ({ mode: 'normal', noteType: role, colorIndex: wrapped.colorIndex });
    maker.linkParentNote = function(n, force = true, accumulate = false, lockedNoteType = null, opts = {}) {
      return T.linkParentNote.call(this, n, force, accumulate, lockedNoteType, Object.assign({}, opts, {
        deferLegacyParentReverseLink: true
      }));
    };
    maker.handleDefinitionPropositionLinks = function(n, lockedNoteType = null) {
      const p = n && n.parentNote;
      if (p && !T.findFieldObjectByNormalizedName(p, '相关链接')) {
        return;
      }
      return T.handleDefinitionPropositionLinks.call(this, n, lockedNoteType);
    };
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

  async function apply(owner, input, prepared, applyOptions) {
    const plan = validate(input);
    if (prepared?.archiveOnly) return applyBookReadingImport(owner, plan, prepared);
    let old = previous(owner, plan);
    const hasPinPlan = !!(plan.pinPlan && Array.isArray(plan.pinPlan.items));
    if ((!old || hasPinPlan) && hasSourceOccurrences(plan)) loadCardSourceLocators();
    if (hasPinPlan) loadBookReadingLibrary();
    const requestedDelivery = (applyOptions && text(applyOptions.deliveryMode).trim())
      || (isPlainObject(plan.meta) && text(plan.meta.pinnerDelivery).trim())
      || 'immediate';
    if (old) {
      if (prepared?.context) {
        context(owner, prepared.context);
        need(prepared.epoch === epoch(owner), 'chapter-prep-scene-changed');
      }
      if (!hasPinPlan) {
        logPrep('INFO', 'apply.replayed', '命中已完成局部整理回执，跳过重复执行', { requestId: plan.requestId });
        return { ...clone(old), replayed: true };
      }
      logPrep('INFO', 'apply.replayed', '重放已完成回执并处理顺读流归档或推送', {
        requestId: plan.requestId,
        deliveryMode: requestedDelivery
      });
      const replayEpoch = epoch(owner);
      let replayPayload = old.pinExportPayload;
      let locatorTargets;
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
          locatorTargets = { liveSlotMap, liveIdMap };
        } catch (_) {}
      }
      if (locatorTargets) collectAndSaveSourceOccurrences(plan, locatorTargets.liveSlotMap, locatorTargets.liveIdMap, true);
      const archivedSections = replayPayload ? upsertBookReadingLibrary(plan, replayPayload, true, prepared?.bookReadingChoices) : [];
      let pinnerDelivery = old.pinnerDelivery || null;
      if (replayPayload && requestedDelivery !== 'archive-only') {
        await MNUtil.delay(0.12);
        context(owner, old.context);
        need(epoch(owner) === replayEpoch, 'chapter-prep-scene-changed');
        old = previous(owner, plan);
        need(old, 'chapter-prep-receipt-conflict');
        pinnerDelivery = old.pinnerDelivery || null;
      }
      if (replayPayload && requestedDelivery === 'archive-only') {
        pinnerDelivery = { copied: false, broadcasted: false, status: 'archived', sectionCount: archivedSections.length };
        old.pinnerDelivery = pinnerDelivery;
        Runtime.writeJSON(basePath(plan) + '.json', old);
      } else if (replayPayload && requestedDelivery === 'push-first-section') {
        const firstSec = archivedSections[0];
        if (firstSec) pinnerDelivery = pushArchivedSectionToPinner(owner, firstSec.bookKey, firstSec.sectionId, old).delivery;
        Runtime.writeJSON(basePath(plan) + '.json', old);
      } else if (replayPayload) {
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
    for (const [id, expected] of Object.entries(Object.assign({}, prepared.proofTreeFieldsBefore, prepared.proofUpgradeBefore))) {
      const current = resolveCardIdentity(owner, id, 'verifyProofUpgradePreview');
      need(same(inspectProofFieldState(current.wrapped).snapshotItems, expected),
        'chapter-prep-proof-changed-after-preview:' + id);
    }
    function verifyPinkReplacement(tree, roots) {
      const expected = isSlot(tree.targetRef) ? [] : prepared.pinkReplacementBefore?.[tree.targetRef];
      need(Array.isArray(expected) && same(pinkReplacementSnapshot(roots), expected),
        'chapter-prep-pink-changed-after-preview:' + tree.targetRef);
    }
    for (const tree of plan.proofTrees || []) {
      if (tree.replaceExistingPinkSteps !== true || isSlot(tree.targetRef)) continue;
      const live = resolveCardIdentity(owner, tree.targetRef, 'verifyPinkReplacementPreview');
      verifyPinkReplacement(tree, collectVerifiedPinkProofSubtrees(live.wrapped, pinkReplacementOptions(tree)).verifiedRoots);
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

    if (Array.isArray(prepared.missingOptionalIds)) {
      for (const mid of prepared.missingOptionalIds) {
        if (MNUtil.getNoteById(mid, false)) {
          prepFail('chapter-prep-state-changed-after-preview', 'apply', '预检确认期间可选整理卡片状态发生变化，请重新导入', {
            requestId: plan.requestId,
            noteId: mid
          });
        }
      }
    }

    const createContext = shellCreationContext(plan, prepared.context.studySetId, 'apply');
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
      const skippedOptionalContainerIds = [];
      const mergedSourceIds = [];
      const skippedDuplicateMergeIds = [];
      const pendingMergeVerifications = [];
      const movedFormalIds = [];
      const createdProofNodeIds = [];
      const updatedProofNodeIds = [];
      const replacedPinkProofNodeIds = [];
      const protectedPinkProofNodeIds = [];
      const skippedProofTreeIds = [];
      const parentOverviewWrittenIds = [];
      const parentOverviewUpdatedIds = [];
      const parentOverviewSkippedIds = [];
      const upgradedProofIds = [];
      const skippedProofUpgradeIds = [];
      let ran = false, finished = false, failure = null;

      const resolveRef = (ref) => {
        const resolved = isSlot(ref)
          ? slotMap[ref]
          : (record.idMap[ref] || ref);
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
        ? clone(prepared.effectiveCleanups)
        : plan.scopedCleanups.map(op => ({
            requestedId: op.noteId,
            cardId: resolveRef(op.noteId),
            op: op.op,
            ...(op.optional === true ? { optional: true } : {}),
            applyRename: op.op === 'rename' || op.op === 'move_and_rename',
            ...(op.op === 'rename' || op.op === 'move_and_rename' ? { newTitle: op.newTitle } : {}),
            applyMove: op.op === 'move' || op.op === 'move_and_rename',
            ...(op.op === 'move' || op.op === 'move_and_rename' ? { targetParentRef: op.targetParentId } : {}),
            detachGhostSource: false
          }));
      const effectiveDuplicateMerges = Array.isArray(prepared.effectiveDuplicateMerges)
        ? clone(prepared.effectiveDuplicateMerges)
        : (plan.duplicateMerges || []).map(dm => ({
            requestedSourceId: dm.sourceId,
            sourceCardId: resolveRef(dm.sourceId),
            targetCardId: resolveRef(dm.targetId),
            applyMerge: true,
            ...(Array.isArray(dm.incomingCallerIds) && dm.incomingCallerIds.length > 0 ? { incomingCallerIds: dm.incomingCallerIds.slice() } : {})
          }));

      await progress.stage('阶段 2/4：创建和整理卡片（保留整批撤销）', 25);
      for (const [role, spec] of Object.entries(prepared.templateSpecs || {})) need(same(T.getEmptyCardTemplateSpec(role), spec), 'chapter-prep-template-changed-after-preview:' + role);
      context(owner, prepared.context);
      need(prepared.epoch === epoch(owner), 'chapter-prep-scene-changed');
      need(same(captureSubset(owner, Object.keys(prepared.before)), prepared.before), 'chapter-prep-state-changed-after-preview');
      const cleanedSet = new Set();
      const convertedParents = new Map();
      const allSlotSpecs = buildSlotSpecs(plan);
      const allProofTrees = plan.proofTrees || [];
      function countStepNodesTotal(trees) {
        let count = 0;
        function walk(nodes) {
          for (const st of nodes || []) {
            count += 1;
            if (Array.isArray(st.children) && st.children.length > 0) walk(st.children);
          }
        }
        for (const t of trees) walk(t.steps);
        return count;
      }
      const totalProofStepNodes = countStepNodesTotal(allProofTrees);
      const useChunkedUndo = !!(
        (isPlainObject(plan.meta) && plan.meta.chunkedUndo === true)
        || allSlotSpecs.length > 400
        || allProofTrees.length > 320
        || totalProofStepNodes > 900
      );

      function runSyncUndoChunk(chunkFn) {
        let chunkRan = false, chunkFinished = false, chunkFailure = null;
        MNUtil.undoGrouping(() => {
          chunkRan = true;
          try {
            context(owner, prepared.context);
            need(prepared.epoch === epoch(owner), 'chapter-prep-scene-changed');
            record.nativeAttempted = true;
            chunkFn();
            chunkFinished = true;
          } catch (error) {
            // A failed chunk can already contain native writes. Keep their IDs for Undo verification.
            record.createdIds = createdIds.slice();
            record.createdProofNodeIds = createdProofNodeIds.slice();
            record.replacedPinkProofNodeIds = replacedPinkProofNodeIds.slice();
            record.slotMap = Object.assign({}, slotMap);
            chunkFailure = error;
          }
        }, prepared.context.studySetId);
        need(chunkRan && chunkFinished && !chunkFailure, chunkFailure ? String(chunkFailure.message || chunkFailure) : 'chapter-prep-undo-group-not-synchronous');
      }

      function runRenamesPhase() {
          // 1. Apply renames (and in-place cross-role conversions) on canonical group cards first
          for (const c of effectiveCleanups) {
            if (!c.applyRename) continue;
            activeStep = 'rename:' + c.cardId;
            const rawSource = MNUtil.getNoteById(c.cardId, false);
            need(rawSource, 'chapter-prep-cleanup-missing:' + c.cardId);
            const wrappedSource = getWrapped(c.cardId);
            if (text(rawSource.noteTitle) !== c.newTitle) {
              rawSource.noteTitle = c.newTitle;
              need(text(rawSource.noteTitle) === c.newTitle || canonicalTitle(rawSource.noteTitle) === canonicalTitle(c.newTitle), 'chapter-prep-rename-readback-failed:' + c.cardId);
              cleanedSet.add(c.cardId);
            }
            if (c.convertToRole && T && T.types && T.types[c.convertToRole]) {
              activeStep = 'convertRole:' + c.cardId;
              const nextColor = T.types[c.convertToRole].colorIndex;
              if (Number.isInteger(nextColor) && rawSource.colorIndex !== nextColor) {
                rawSource.colorIndex = nextColor;
                if (wrappedSource && wrappedSource !== rawSource) {
                  try { wrappedSource.colorIndex = nextColor; } catch (_) {}
                }
                cleanedSet.add(c.cardId);
              }
              const isLegacySource = !!(typeof T.isOldTemplateCard === 'function' && T.isOldTemplateCard(wrappedSource));
              if (!isLegacySource) {
                if (typeof T.replaceRoleFirstFieldInTransaction === 'function' && T.singleHtmlCommentTemplateNoteIds) {
                  if (T.replaceRoleFirstFieldInTransaction(wrappedSource, c.convertToRole)) {
                    cleanedSet.add(c.cardId);
                  }
                } else {
                  const fallbackMap = { '命题': '证明', '例子': '证明', '反例': '反例', '思想方法': '原理' };
                  const nextField = fallbackMap[c.convertToRole];
                  const rawComments = Array.isArray(rawSource.comments) ? rawSource.comments : [];
                  const firstHeader = rawComments.find(cm => cm && ['HtmlNote', 'htmlComment', 'HtmlComment'].includes(String(cm.type || ''))
                    && ['证明', '原理', '反例', '核心思路'].includes(String(cm.text || '').trim()));
                  if (firstHeader && nextField && firstHeader.text !== nextField) {
                    firstHeader.text = nextField;
                    cleanedSet.add(c.cardId);
                  }
                }
              }
            }
            if (c.applyTemplate === true && T && typeof T.hasHtmlCommentSafe === 'function' && typeof T.mergeTemplate === 'function') {
              const isLegacySource = !!(typeof T.isOldTemplateCard === 'function' && T.isOldTemplateCard(wrappedSource));
              const targetRole = c.convertToRole
                || extractExplicitLeafRole(c.newTitle || text(rawSource.noteTitle))
                || (typeof T.getNoteType === 'function' ? (T.getNoteType(wrappedSource, true, false) || '') : '');
              if (!isLegacySource && targetRole && targetRole !== '归类' && T.types && T.types[targetRole] && !T.hasHtmlCommentSafe(wrappedSource)) {
                activeStep = 'applyTemplate:' + c.cardId;
                const comments = typeof T.getSafeComments === 'function' ? T.getSafeComments(wrappedSource, true) : [];
                const singleDrawing = comments.length === 1
                  && typeof T.getSafeCommentType === 'function'
                  && ['drawingComment', 'imageCommentWithDrawing', 'mergedImageCommentWithDrawing'].includes(T.getSafeCommentType(comments[0]));
                const indices = singleDrawing
                  ? [0]
                  : (typeof T.autoGetNewContentToMoveIndexArr === 'function' ? T.autoGetNewContentToMoveIndexArr(wrappedSource, targetRole) : []);
                const savedTitle = text(rawSource.noteTitle);
                T.mergeTemplate(wrappedSource, targetRole);
                if (typeof T.changeNoteColor === 'function') T.changeNoteColor(wrappedSource, targetRole);
                const targetField = typeof T.getDefaultFieldForType === 'function' ? T.getDefaultFieldForType(targetRole) : '';
                if (targetField && indices.length && typeof T.moveCommentsArrToField === 'function') {
                  T.moveCommentsArrToField(wrappedSource, indices, targetField, true, targetRole);
                }
                if (text(rawSource.noteTitle) !== savedTitle) rawSource.noteTitle = savedTitle;
                if (!c.applyMove && wrappedSource.parentNote && typeof T.linkParentNote === 'function') {
                  const pWrap = MNNote.new(wrappedSource.parentNote, false);
                  if (pWrap && typeof T.getNoteType === 'function' && T.getNoteType(pWrap, true, false) === '归类') {
                    T.linkParentNote(wrappedSource, true, false, targetRole, { deferLegacyParentReverseLink: true });
                  }
                }
                cleanedSet.add(c.cardId);
              }
            }
            for (const cache of [T && T.noteTypeCache, T && T.classificationParentCache]) {
              if (cache && typeof cache.delete === 'function') {
                try { cache.delete(rawSource); } catch (_) {}
                if (wrappedSource) try { cache.delete(wrappedSource); } catch (_) {}
              }
            }
          }
      }

      function followParentConversion(oldId, made, parentId) {
        const host = resolveCardIdentity(owner, oldId, 'prepareConvertedParent');
        const newId = text(made.noteId);
        need(host.wasGroupResolved && host.resolvedId === newId
          && text(host.wrapped.parentNote && host.wrapped.parentNote.noteId) === parentId
          && T.hasConvertedExcerptSource(host.wrapped, oldId),
          'chapter-prep-parent-conversion-unverified:' + oldId);
        for (const table of [record.idMap, slotMap]) {
          for (const key of Object.keys(table)) if (table[key] === oldId) table[key] = newId;
        }
        record.idMap[oldId] = newId;
        convertedParents.set(oldId, newId);
        for (const op of effectiveCleanups) if (op.cardId === oldId) op.cardId = newId;
        for (const merge of effectiveDuplicateMerges) {
          if (merge.sourceCardId === oldId) merge.sourceCardId = newId;
          if (merge.targetCardId === oldId) merge.targetCardId = newId;
          if (merge.incomingCallerIds) merge.incomingCallerIds = merge.incomingCallerIds.map(id => id === oldId ? newId : id);
        }
        cleanedSet.delete(oldId);
        cleanedSet.add(newId);
        return host.wrapped;
      }

      function runSlotSlice(slotSlice) {
          // 2. Create or idempotently reuse $slot nodes in topological parent-before-child order
          for (const spec of slotSlice) {
            activeStep = 'slot:' + spec.slotId;
            let parentNote = getWrapped(resolveRef(spec.parentId));
            const existingId = findReusableChild(parentNote, spec.title, spec.role, prepared.context.studySetId);
            const expectedReuse = (prepared.reuseMatches || {})[spec.slotId];
            if (expectedReuse) need(existingId === resolveRef(expectedReuse), 'chapter-prep-shared-card-changed:' + spec.slotId);
            if (existingId) {
              slotMap[spec.slotId] = existingId;
              reusedSlots.push(spec.slotId);
              if (spec.role !== '归类' && !expectedReuse) {
                const rawExisting = MNUtil.getNoteById(existingId, false);
                if (rawExisting) {
                  const prevRawTitle = text(rawExisting.noteTitle);
                  const mergedTitle = mergeUniqueTitleAliases(prevRawTitle, spec.title);
                  if (mergedTitle && mergedTitle !== prevRawTitle) {
                    rawExisting.noteTitle = mergedTitle;
                    cleanedSet.add(existingId);
                  }
                }
              }
              if (spec.role === '归类' && T && typeof T.linkParentNote === 'function'
                  && typeof T.findFieldObjectByNormalizedName === 'function'
                  && typeof T.extractNoteLinkUrlsFromField === 'function') {
                const reusedWrapped = getWrapped(existingId);
                if (T.findFieldObjectByNormalizedName(reusedWrapped, '所属')
                    && T.extractNoteLinkUrlsFromField(reusedWrapped, '所属').length === 0) {
                  T.linkParentNote(reusedWrapped, true, false, '归类', { deferLegacyParentReverseLink: true });
                  cleanedSet.add(existingId);
                }
              }
            } else {
              activeStep = 'prepareParent:' + parentNote.noteId;
              if (prepareShellParent(parentNote, spec.role, followParentConversion)) {
                parentNote = getWrapped(resolveRef(spec.parentId));
                cleanedSet.add(parentNote.noteId);
              }
              activeStep = 'slot:' + spec.slotId;
              const newId = createEmptyShell(createContext, parentNote, spec.role, spec.title);
              slotMap[spec.slotId] = newId;
              createdIds.push(newId);
            }
          }
      }

      function runMovesMergesContainersLinksUpgradesPhase() {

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
            const sourceRole = (T && typeof T.getNoteType === 'function' && (T.getNoteType(sourceWrapped, true, false) || ''))
              || extractExplicitLeafRole(text(sourceWrapped.noteTitle || sourceWrapped.title))
              || '';
            if (currentParentId !== targetParentId) {
              let targetWrapped = getWrapped(targetParentId);
              if (sourceRole && oldParentWrapped && T.getNoteType(oldParentWrapped, true, false) === '归类' && typeof T.cleanupClassificationContainLink === 'function') {
                T.cleanupClassificationContainLink(oldParentWrapped, sourceWrapped);
                cleanedSet.add(String(oldParentWrapped.noteId));
              }
              if (sourceRole && prepareShellParent(targetWrapped, sourceRole, followParentConversion)) {
                targetWrapped = getWrapped(resolveRef(c.targetParentRef));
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
                const deferChildParentLink = sourceRole !== '归类' && (
                  (typeof T.isOldTemplateCard === 'function' && T.isOldTemplateCard(sourceWrapped))
                  || (typeof T.hasHtmlCommentSafe === 'function' && !T.hasHtmlCommentSafe(sourceWrapped))
                  || (!c.applyTemplate && typeof T.findFieldObjectByNormalizedName === 'function' && !T.findFieldObjectByNormalizedName(sourceWrapped, '相关链接'))
                );
                const deferLegacyClsWithoutBelonging = sourceRole === '归类'
                  && typeof T.findFieldObjectByNormalizedName === 'function'
                  && !T.findFieldObjectByNormalizedName(sourceWrapped, '所属');
                if (deferChildParentLink) {
                  if (typeof T.cleanupOldParentLinks === 'function') {
                    T.cleanupOldParentLinks(sourceWrapped, targetWrapped);
                  }
                  if (T.getNoteType(targetWrapped, true, false) === '归类'
                      && (!T.findFieldObjectByNormalizedName || T.findFieldObjectByNormalizedName(targetWrapped, '包含'))
                      && typeof T.syncClassificationContainInlineLinksForNote === 'function') {
                    T.syncClassificationContainInlineLinksForNote(sourceWrapped, targetWrapped);
                  }
                } else if (deferLegacyClsWithoutBelonging) {
                  if (T.getNoteType(targetWrapped, true, false) === '归类'
                      && T.findFieldObjectByNormalizedName(targetWrapped, '包含')
                      && typeof T.upsertParentChildInlineLink === 'function') {
                    T.upsertParentChildInlineLink(targetWrapped, sourceWrapped, '包含');
                  }
                } else if (typeof T.linkParentNote === 'function') {
                  T.linkParentNote(sourceWrapped, true, false, sourceRole, { deferLegacyParentReverseLink: true });
                }
              }
              movedFormalIds.push(c.cardId);
              cleanedSet.add(c.cardId);
            } else {
              movedFormalIds.push(c.cardId);
            }
          }

          // 3a. Execute B -> A duplicate knowledge merges before retiring empty containers
          for (const dm of effectiveDuplicateMerges) {
            if (!dm.applyMerge) {
              skippedDuplicateMergeIds.push(dm.requestedSourceId);
              if (dm.repairIncomingOnly && Array.isArray(dm.incomingCallerIds)) {
                activeStep = 'repairMergedIncoming:' + dm.requestedSourceId + '->' + dm.targetCardId;
                const targetWrapped = getWrapped(dm.targetCardId);
                const targetUrl = text(targetWrapped.noteURL || ('marginnote4app://note/' + dm.targetCardId));
                mergedSourceIds.push(dm.requestedSourceId);
                cleanedSet.add(dm.targetCardId);
                for (const callerId of dm.incomingCallerIds) {
                  const callerRaw = MNUtil.getNoteById(callerId, false);
                  if (!callerRaw) continue;
                  const callerWrapped = getWrapped(callerId);
                  let callerMutated = false;
                  const rawComments = Array.from(callerWrapped.comments || callerRaw.comments || []);
                  for (let ci = 0; ci < rawComments.length; ci++) {
                    const cm = rawComments[ci];
                    if (!cm || cm.q_htext || cm.q_hpic || cm.q_hblank || cm.paint || cm.drawing) continue;
                    const rawType = text(cm.type);
                    if (rawType !== 'TextNote' && rawType !== 'MarkdownNote') continue;
                    const oldText = text(cm.text);
                    if (!oldText) continue;
                    const nextText = T && typeof T.replaceMarginNoteLinksByNoteId === 'function'
                      ? T.replaceMarginNoteLinksByNoteId(oldText, dm.requestedSourceId, targetUrl)
                      : oldText.replace(new RegExp('marginnote[34]app://note/' + dm.requestedSourceId, 'gi'), targetUrl);
                    if (nextText !== oldText) {
                      if (/^marginnote[34]app:\/\/note\/[A-Za-z0-9-]+$/i.test(nextText.trim()) && typeof callerWrapped.replaceWithTextComment === 'function' && !cm.markdown) {
                        callerWrapped.replaceWithTextComment(nextText, ci);
                      } else if (typeof callerWrapped.replaceWithMarkdownComment === 'function') {
                        callerWrapped.replaceWithMarkdownComment(nextText, ci);
                      } else if (callerRaw && typeof callerRaw.replaceWithMarkdownComment === 'function') {
                        callerRaw.replaceWithMarkdownComment(nextText, ci);
                      } else {
                        cm.text = nextText;
                      }
                      callerMutated = true;
                    }
                  }
                  const anchors = (dm.restoreCallerLinksAfter || []).filter(a => a.callerId === callerId);
                  const checkHasTarget = () => Array.from(callerWrapped.comments || callerRaw.comments || []).some(cm => commentLinksTo(cm, dm.targetCardId));
                  if (!anchors.length && !checkHasTarget()) {
                    if (T && typeof T.hasHtmlCommentSafe === 'function' && T.hasHtmlCommentSafe(callerWrapped) && typeof T.upsertNoteNativeLinkInField === 'function') {
                      const role = T.getNoteType(callerWrapped, true, false);
                      const defField = (role && typeof T.getDefaultFieldForType === 'function' && T.getDefaultFieldForType(role)) || '证明';
                      T.upsertNoteNativeLinkInField(callerWrapped, targetWrapped, defField);
                    }
                    if (!checkHasTarget()) {
                      if (typeof callerWrapped.appendNoteLink === 'function') {
                        callerWrapped.appendNoteLink(targetWrapped, 'To');
                      } else {
                        appendMarkdownToNote(callerWrapped, targetUrl);
                      }
                    }
                    callerMutated = true;
                  }
                  for (const anchor of anchors) {
                    const curComments = Array.from(callerWrapped.comments || callerRaw.comments || []);
                    const anchorIdx = curComments.findIndex(cm => commentLinksTo(cm, anchor.afterNoteId));
                    need(anchorIdx >= 0, 'chapter-prep-restore-caller-anchor-not-found:' + callerId + ':' + anchor.afterNoteId);

                    let nextBoundary = curComments.length;
                    for (let bi = anchorIdx + 1; bi < curComments.length; bi++) {
                      const bt = text(curComments[bi] && curComments[bi].text);
                      const bType = text(curComments[bi] && curComments[bi].type);
                      if (bType === 'HtmlNote' || bType === 'HtmlComment' || bt.includes('🚩')) {
                        nextBoundary = bi;
                        break;
                      }
                    }
                    const alreadyInStep = curComments.slice(anchorIdx + 1, nextBoundary).some(cm => commentLinksTo(cm, dm.targetCardId));
                    if (!alreadyInStep) {
                      if (typeof callerWrapped.appendNoteLink === 'function' && typeof callerWrapped.moveComment === 'function') {
                        const prevLen = curComments.length;
                        callerWrapped.appendNoteLink(targetWrapped, 'To');
                        const nowLen = Array.from(callerWrapped.comments || callerRaw.comments || []).length;
                        if (nowLen === prevLen + 1) {
                          callerWrapped.moveComment(nowLen - 1, anchorIdx + 1, false);
                        }
                      } else if (Array.isArray(callerWrapped.comments)) {
                        callerWrapped.comments.splice(anchorIdx + 1, 0, { type: 'TextNote', text: targetUrl });
                      }
                      const applied = Array.from(callerWrapped.comments || callerRaw.comments || []);
                      need(commentLinksTo(applied[anchorIdx + 1], dm.targetCardId), 'chapter-prep-restore-caller-link-readback-failed:' + callerId);
                      callerMutated = true;
                    }
                  }
                  if (callerMutated && T && typeof T.ensureProofLinkedNotesApplicationLinks === 'function') {
                    try { T.ensureProofLinkedNotesApplicationLinks(callerWrapped); } catch (_) {}
                  }
                  if (callerMutated) cleanedSet.add(callerId);
                }
              }
              continue;
            }
            activeStep = 'duplicateMerge:' + dm.sourceCardId + '->' + dm.targetCardId;
            const sourceWrapped = getWrapped(dm.sourceCardId);
            const targetWrapped = getWrapped(dm.targetCardId);
            const effectiveTargetRole = dm.targetRole
              || extractExplicitLeafRole(text(targetWrapped.noteTitle || targetWrapped.title))
              || (T && typeof T.getNoteType === 'function' && T.getNoteType(targetWrapped, true, false))
              || '';
            if (effectiveTargetRole && T && T.types && T.types[effectiveTargetRole]) {
              const hasFields = typeof T.hasHtmlCommentSafe === 'function' ? T.hasHtmlCommentSafe(targetWrapped) : false;
              if (hasFields && typeof T.ensureLegacyCardTemplate === 'function' && typeof T.requireMakeCardTemplate === 'function') {
                T.ensureLegacyCardTemplate(targetWrapped, effectiveTargetRole, { preserveLinks: true });
              } else if (!hasFields && typeof T.mergeTemplate === 'function' && typeof T.getDefaultFieldForType === 'function' && typeof T.requireMakeCardTemplate === 'function') {
                const indices = typeof T.autoGetNewContentToMoveIndexArr === 'function'
                  ? T.autoGetNewContentToMoveIndexArr(targetWrapped, effectiveTargetRole)
                  : [];
                const keepTitle = text(targetWrapped.title || targetWrapped.noteTitle);
                T.mergeTemplate(targetWrapped, effectiveTargetRole);
                if (typeof T.changeNoteColor === 'function') T.changeNoteColor(targetWrapped, effectiveTargetRole);
                const defField = T.getDefaultFieldForType(effectiveTargetRole);
                if (defField && indices.length > 0 && typeof T.moveCommentsArrToField === 'function') {
                  T.moveCommentsArrToField(targetWrapped, indices, defField, true, effectiveTargetRole);
                }
                if (text(targetWrapped.title || targetWrapped.noteTitle) !== keepTitle) {
                  targetWrapped.noteTitle = keepTitle;
                }
              }
            }
            const oldParentWrapped = sourceWrapped.parentNote ? MNNote.new(sourceWrapped.parentNote, false) : null;
            if (oldParentWrapped && T && typeof T.getNoteType === 'function'
                && T.getNoteType(oldParentWrapped, true, false) === '归类'
                && typeof T.cleanupClassificationContainLink === 'function') {
              T.cleanupClassificationContainLink(oldParentWrapped, sourceWrapped);
              cleanedSet.add(String(oldParentWrapped.noteId || ''));
            }
            need(T && typeof T.renewKnowledgeNotesInTransaction === 'function', 'chapter-prep-merge-api-unavailable');
            const mergeRes = T.renewKnowledgeNotesInTransaction(targetWrapped, sourceWrapped, {
              undoGrouping: false,
              refreshTarget: false,
              refreshIncoming: false,
              focusAfterMerge: false,
              deferIndexSync: true,
              removeTitle: true,
              extraIncomingIds: dm.incomingCallerIds || []
            });
            need(mergeRes && (mergeRes.success === true || mergeRes.committed === true) && !mergeRes.requiresUndo,
              (mergeRes && mergeRes.error) || ('chapter-prep-duplicate-merge-failed:' + dm.sourceCardId));
            if (mergeRes.pendingVerification) pendingMergeVerifications.push(mergeRes);
            mergedSourceIds.push(dm.sourceCardId);
            cleanedSet.delete(dm.sourceCardId);
            cleanedSet.add(dm.targetCardId);
            for (const callerId of mergeRes.changedIncomingIds || []) {
              if (callerId && callerId !== dm.sourceCardId) cleanedSet.add(String(callerId));
            }
          }

          // 3b. Retire emptied “所需知识” and “相关思想方法” containers in bottom-up topological order
          const mergedRetiredSet = new Set(mergedSourceIds);
          const containerItems = effectiveCleanups.filter(c => c.applyRemoveEmptyContainer);
          const containerById = new Map(containerItems.map(c => [c.cardId, c]));
          const orderedContainers = [];
          const visitedContainers = new Set();
          function visitContainerBottomUp(item) {
            if (visitedContainers.has(item.cardId)) return;
            visitedContainers.add(item.cardId);
            const rawNode = MNUtil.getNoteById(item.cardId, false);
            for (const ch of Array.from((rawNode && rawNode.childNotes) || [])) {
              const chId = ch && text(ch.noteId).trim();
              if (chId && containerById.has(chId)) visitContainerBottomUp(containerById.get(chId));
            }
            orderedContainers.push(item);
          }
          for (const item of containerItems) visitContainerBottomUp(item);

          for (const c of orderedContainers) {
            activeStep = 'removeEmptyContainer:' + c.cardId;
            const rawContainer = MNUtil.getNoteById(c.cardId, false);
            if (!rawContainer) continue;
            const wrappedContainer = getWrapped(c.cardId);
            for (const ch of Array.from(rawContainer.childNotes || [])) {
              const cid = ch && text(ch.noteId).trim();
              if (cid && mergedRetiredSet.has(cid) && ch.parentNote) {
                const chWrapped = MNNote.new(ch, false);
                if (chWrapped && typeof chWrapped.removeFromParent === 'function') chWrapped.removeFromParent();
                else if (typeof ch.removeFromParent === 'function') ch.removeFromParent();
              }
            }
            const remainingChildren = Array.from(rawContainer.childNotes || []).filter(ch => {
              const cid = ch && text(ch.noteId).trim();
              if (!cid || mergedRetiredSet.has(cid)) return false;
              const gId = text(ch.groupNoteId).trim();
              if (gId && gId !== cid) return false;
              return true;
            });
            if (c.optional === true && (remainingChildren.length > 0 || !hasOnlyStructuralContainerComments(rawContainer, wrappedContainer))) {
              skippedOptionalContainerIds.push(c.requestedId);
              continue;
            }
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

          // 5. Consolidate legacy fragmented text+linkComment proofs in-place (with 0-media & count guard)
          for (const upg of plan.proofUpgrades || []) {
            activeStep = 'proofUpgrade:' + upg.noteId;
            const cardId = resolveRef(upg.noteId);
            const targetWrapped = getWrapped(cardId);
            const pState = inspectProofFieldState(targetWrapped);
            if (!pState.fieldFound || !pState.canRewrite || pState.hasMedia || pState.indices.length !== upg.expectedCommentCount) {
              skippedProofUpgradeIds.push(cardId);
              logPrep('WARN', 'apply.proofUpgradeSkip', '目标卡片证明字段评论条数不匹配或含媒体评论，安全跳过原地整合', {
                requestId: plan.requestId,
                noteId: cardId,
                fieldFound: pState.fieldFound,
                hasMedia: pState.hasMedia,
                actualCount: pState.indices.length,
                expectedCount: upg.expectedCommentCount
              });
              continue;
            }
            need(prepared.proofUpgradeBefore && same(prepared.proofUpgradeBefore[cardId], pState.snapshotItems),
              'chapter-prep-proof-changed-after-preview:' + cardId);
            const resolvedParas = upg.paragraphs.map(p => resolveInlineNoteLinks(p.trim(), resolveRef));
            replaceProofParagraphs(targetWrapped, pState, resolvedParas);
            if (T && typeof T.ensureProofLinkedNotesApplicationLinks === 'function') {
              T.ensureProofLinkedNotesApplicationLinks(targetWrapped);
            }
            upgradedProofIds.push(cardId);
            cleanedSet.add(cardId);
          }
      }

      // 6. Attach unmerged pink (colorIndex = 3) proof child card trees (with real-time non-empty proof guard & pink-subtree idempotency guard)
      function createProofStepSubtree(parentWrapped, steps) {
        for (const step of steps) {
          const stepTitle = resolvedStepTitle(step, resolveRef);
          const rawStep = createUnanchoredNote(stepTitle, createContext);
          const stepId = checkId(String(rawStep && rawStep.noteId || '').trim());
          createdProofNodeIds.push(stepId);
          const stepWrapped = getWrapped(stepId);
          stepWrapped.note.colorIndex = PROOF_STEP_COLOR_INDEX;
          if (stepWrapped !== stepWrapped.note) {
            try { stepWrapped.colorIndex = PROOF_STEP_COLOR_INDEX; } catch (_) {}
          }
          parentWrapped.addChild(stepWrapped);
          if (T && typeof T.setNewImportedCardWidth === 'function') T.setNewImportedCardWidth(stepWrapped);
          for (const para of step.paragraphs || []) {
            appendMarkdownToNote(stepWrapped, resolveInlineNoteLinks(para.trim(), resolveRef));
          }
          if (Array.isArray(step.children) && step.children.length > 0) {
            createProofStepSubtree(stepWrapped, step.children);
          }
        }
      }

      function updateProofStepSubtreeInPlace(liveRoots, steps, resolveRefFn) {
        for (let i = 0; i < steps.length; i++) {
          const liveRaw = liveRoots[i];
          const step = steps[i];
          const liveId = checkId(text(liveRaw && (liveRaw.noteId || (liveRaw.note && liveRaw.note.noteId))).trim());
          const liveWrapped = getWrapped(liveId);
          const stepTitle = resolvedStepTitle(step, resolveRefFn);
          liveWrapped.noteTitle = stepTitle;
          if (liveWrapped.note && liveWrapped.note !== liveWrapped) {
            try { liveWrapped.note.noteTitle = stepTitle; } catch (_) {}
          }
          const existingComments = (T && typeof T.getSafeComments === 'function')
            ? T.getSafeComments(liveWrapped, false)
            : (Array.isArray(liveWrapped.comments) ? liveWrapped.comments : []);
          const removeIndices = [];
          for (let ci = 0; ci < existingComments.length; ci++) {
            if (existingComments[ci]) removeIndices.push(ci);
          }
          const sortedDesc = removeIndices.sort((a, b) => b - a);
          if (sortedDesc.length > 0) {
            if (typeof liveWrapped.removeCommentsByIndexArr === 'function') {
              liveWrapped.removeCommentsByIndexArr(sortedDesc);
            } else if (typeof liveWrapped.removeCommentByIndex === 'function') {
              for (const idx of sortedDesc) liveWrapped.removeCommentByIndex(idx);
            } else if (liveWrapped.note && typeof liveWrapped.note.removeCommentByIndex === 'function') {
              for (const idx of sortedDesc) liveWrapped.note.removeCommentByIndex(idx);
            } else if (Array.isArray(liveWrapped.comments)) {
              for (const idx of sortedDesc) liveWrapped.comments.splice(idx, 1);
            }
          }
          for (const para of step.paragraphs || []) {
            appendMarkdownToNote(liveWrapped, resolveInlineNoteLinks(para.trim(), resolveRefFn));
          }
          liveWrapped.note.colorIndex = PROOF_STEP_COLOR_INDEX;
          if (liveWrapped !== liveWrapped.note) {
            try { liveWrapped.colorIndex = PROOF_STEP_COLOR_INDEX; } catch (_) {}
          }
          updatedProofNodeIds.push(liveId);
          const liveChildren = collectDirectPurePinkChildren(liveRaw);
          if (Array.isArray(step.children) && step.children.length > 0) {
            updateProofStepSubtreeInPlace(liveChildren, step.children, resolveRefFn);
          }
        }
      }

      function applyParentOverviewIfNeeded(targetId, targetWrapped, pState, ovState) {
        if (!ovState || !ovState.desiredOverview) return false;
        if (ovState.status === 'already-matches') return false;
        if (ovState.status !== 'empty' && ovState.status !== 'verified-legacy-overview') {
          parentOverviewSkippedIds.push(targetId);
          return false;
        }
        replaceProofParagraphs(targetWrapped, pState, [ovState.desiredOverview], ovState.status === 'empty');
        if (T && typeof T.ensureProofLinkedNotesApplicationLinks === 'function') {
          T.ensureProofLinkedNotesApplicationLinks(targetWrapped);
        }
        if (ovState.status === 'empty') parentOverviewWrittenIds.push(targetId);
        else parentOverviewUpdatedIds.push(targetId);
        cleanedSet.add(targetId);
        return true;
      }

      function runProofTreesSlice(treesSlice) {
          for (const tree of treesSlice) {
            activeStep = 'proofTree:' + tree.targetRef;
            const targetId = resolveRef(tree.targetRef);
            for (const linked of collectStepInlineRefs(tree.steps)) {
              need(resolveRef(linked) !== targetId, 'chapter-prep-self-proof-link:' + linked);
            }
            const targetWrapped = getWrapped(targetId);
            const pState = inspectProofFieldState(targetWrapped);
            const ovState = classifyParentProofFieldForOverview(pState, tree, resolveRef);
            const allowAdditional = tree.allowAdditionalProof === true;
            const replacePink = tree.replaceExistingPinkSteps === true;
            const mode = tree.mode === undefined ? 'full' : tree.mode;
            const proofFieldBlocked = pState.hasAnyContent && !['already-matches', 'verified-legacy-overview'].includes(ovState.status);
            const needsOverviewWrite = !!ovState.desiredOverview && ['empty', 'verified-legacy-overview'].includes(ovState.status);
            const skipByNonEmpty = !allowAdditional && proofFieldBlocked;
            if (skipByNonEmpty) {
              if (ovState.desiredOverview && (ovState.status === 'protected-non-empty' || ovState.status === 'missing-field')) {
                parentOverviewSkippedIds.push(targetId);
              }
              skippedProofTreeIds.push(targetId);
              logPrep('INFO', 'apply.proofTreeSkip', '目标卡片已有证明内容，跳过挂载证明子卡片树', {
                requestId: plan.requestId,
                noteId: targetId,
                hasProofContent: pState.hasAnyContent,
                allowAdditionalProof: allowAdditional
              });
              continue;
            }
            const overviewChanged = applyParentOverviewIfNeeded(targetId, targetWrapped, pState, ovState);
            if (replacePink) {
              const pureRoots = collectDirectPurePinkChildren(targetWrapped);
              const {
                verifiedRoots,
                verifiedDeleteIds,
                unverifiedProtectedIds
              } = collectVerifiedPinkProofSubtrees(targetWrapped, pinkReplacementOptions(tree));
              verifyPinkReplacement(tree, verifiedRoots);
              const isExactMatch = (mode !== 'outline' || !(Array.isArray(tree.requiredRefs) && tree.requiredRefs.length > 0))
                && pureRoots.length > 0
                && pinkRootsAlreadySatisfyPlan(pureRoots, tree.steps, resolveRef, verifiedRoots);
              if (isExactMatch) {
                if (!overviewChanged) {
                  skippedProofTreeIds.push(targetId);
                  logPrep('INFO', 'apply.proofTreeSkip', '目标卡片已挂有同源粉色证明步骤子卡，幂等跳过重复挂载', {
                    requestId: plan.requestId,
                    noteId: targetId,
                    hasProofContent: pState.hasAnyContent,
                    allowAdditionalProof: allowAdditional
                  });
                }
                continue;
              }
              for (const protId of unverifiedProtectedIds) {
                if (!protectedPinkProofNodeIds.includes(protId)) protectedPinkProofNodeIds.push(protId);
              }
              const syncMode = tree.pinkSyncMode || 'auto';
              const canInPlace = (mode !== 'outline' || !(Array.isArray(tree.requiredRefs) && tree.requiredRefs.length > 0))
                && verifiedRoots.length > 0
                && arePinkTreesIsomorphic(verifiedRoots, tree.steps);
              if (syncMode === 'in-place') {
                if (canInPlace) {
                  updateProofStepSubtreeInPlace(verifiedRoots, tree.steps, resolveRef);
                  cleanedSet.add(targetId);
                } else if (!overviewChanged) {
                  skippedProofTreeIds.push(targetId);
                  logPrep('INFO', 'apply.proofTreeSkipInPlace', '目标卡片未命中同构且通过血统校验的旧粉色证明树，按 in-place 模式安全跳过', {
                    requestId: plan.requestId,
                    noteId: targetId,
                    verifiedRootCount: verifiedRoots.length,
                    protectedCount: unverifiedProtectedIds.length
                  });
                }
                continue;
              }
              if (syncMode === 'auto' && canInPlace) {
                updateProofStepSubtreeInPlace(verifiedRoots, tree.steps, resolveRef);
                cleanedSet.add(targetId);
                continue;
              }
              for (const oldPinkId of verifiedDeleteIds) {
                const oldRaw = MNUtil.getNoteById(oldPinkId, false);
                if (!oldRaw) continue;
                activeStep = 'deletePink:' + oldPinkId;
                const liveDb = Database.sharedInstance();
                need(liveDb && typeof liveDb.deleteBookNote === 'function', 'chapter-prep-delete-unavailable:' + oldPinkId);
                liveDb.deleteBookNote(oldPinkId);
                need(!MNUtil.getNoteById(oldPinkId, false), 'chapter-prep-delete-unconfirmed:' + oldPinkId);
                replacedPinkProofNodeIds.push(oldPinkId);
              }
              if (verifiedRoots.length === 0 && unverifiedProtectedIds.length > 0) {
                const protectedRoots = pureRoots.filter(ch => {
                  const chId = text(ch && (ch.noteId || (ch.note && ch.note.noteId))).trim();
                  return unverifiedProtectedIds.includes(chId);
                });
                if (protectedRoots.length > 0 && stepsMatchExistingPinkRoots(protectedRoots, tree.steps, resolveRef)) {
                  if (!overviewChanged) skippedProofTreeIds.push(targetId);
                  continue;
                }
              }
            } else {
              const skipByDuplicateSubtree = hasExistingPinkProofSubtree(targetWrapped, tree, resolveRef);
              if (skipByDuplicateSubtree) {
                if (!overviewChanged) {
                  skippedProofTreeIds.push(targetId);
                  logPrep('INFO', 'apply.proofTreeSkip', '目标卡片已挂有同源粉色证明步骤子卡，幂等跳过重复挂载', {
                    requestId: plan.requestId,
                    noteId: targetId,
                    hasProofContent: pState.hasAnyContent,
                    allowAdditionalProof: allowAdditional
                  });
                }
                continue;
              }
            }
            if (mode === 'outline' && Array.isArray(tree.requiredRefs) && tree.requiredRefs.length > 0) {
              const rawReq = createUnanchoredNote('“所需知识”相关命题', createContext);
              const reqId = checkId(String(rawReq && rawReq.noteId || '').trim());
              createdProofNodeIds.push(reqId);
              const reqWrapped = getWrapped(reqId);
              const clsColor = (T && T.types && T.types['归类'] && Number.isInteger(T.types['归类'].colorIndex))
                ? T.types['归类'].colorIndex
                : 0;
              reqWrapped.note.colorIndex = clsColor;
              if (reqWrapped !== reqWrapped.note) {
                try { reqWrapped.colorIndex = clsColor; } catch (_) {}
              }
              targetWrapped.addChild(reqWrapped);
              if (T && typeof T.setNewImportedCardWidth === 'function') T.setNewImportedCardWidth(reqWrapped);
              const seenReqIds = new Set();
              for (const rRef of tree.requiredRefs) {
                const rId = resolveRef(rRef);
                if (seenReqIds.has(rId)) continue;
                seenReqIds.add(rId);
                const rWrapped = getWrapped(rId);
                const rTitle = extractDisplayTitle(rWrapped, text(rWrapped.noteTitle || rWrapped.title)) || rId;
                appendMarkdownToNote(reqWrapped, '- [' + escapeMarkdownLinkLabel(rTitle) + '](marginnote4app://note/' + rId + ')');
              }
            }
            createProofStepSubtree(targetWrapped, tree.steps);
            cleanedSet.add(targetId);
          }
      }

      if (!useChunkedUndo) {
        runSyncUndoChunk(() => {
          runRenamesPhase();
          runSlotSlice(allSlotSpecs);
          runMovesMergesContainersLinksUpgradesPhase();
          runProofTreesSlice(allProofTrees);
        });
      } else {
        const SLOT_CHUNK_SIZE = 120;
        const PROOF_TREE_CHUNK_SIZE = 60;
        if (effectiveCleanups.some(c => c.applyRename)) {
          runSyncUndoChunk(() => { runRenamesPhase(); });
          await MNUtil.delay(0.01);
        }
        for (let si = 0; si < allSlotSpecs.length; si += SLOT_CHUNK_SIZE) {
          await progress.stage('阶段 2/4：创建章节归类与空壳 (' + si + '/' + allSlotSpecs.length + ')', 25 + Math.floor(15 * si / Math.max(1, allSlotSpecs.length)));
          const slice = allSlotSpecs.slice(si, si + SLOT_CHUNK_SIZE);
          runSyncUndoChunk(() => { runSlotSlice(slice); });
          record.slotMap = Object.assign({}, slotMap);
          record.createdIds = createdIds.slice();
          record.reusedSlots = reusedSlots.slice();
          persist();
          await MNUtil.delay(0.01);
        }
        await progress.stage('阶段 2/4：同步卡片归位与旧证明整合', 42);
        runSyncUndoChunk(() => { runMovesMergesContainersLinksUpgradesPhase(); });
        await MNUtil.delay(0.01);
        for (let ti = 0; ti < allProofTrees.length; ti += PROOF_TREE_CHUNK_SIZE) {
          await progress.stage('阶段 2/4：挂载粉色证明步骤树 (' + ti + '/' + allProofTrees.length + ')', 45 + Math.floor(18 * ti / Math.max(1, allProofTrees.length)));
          const tSlice = allProofTrees.slice(ti, ti + PROOF_TREE_CHUNK_SIZE);
          runSyncUndoChunk(() => { runProofTreesSlice(tSlice); });
          if (createdProofNodeIds.length > 0) record.createdProofNodeIds = createdProofNodeIds.slice();
          if (updatedProofNodeIds.length > 0) record.updatedProofNodeIds = updatedProofNodeIds.slice();
          if (replacedPinkProofNodeIds.length > 0) record.replacedPinkProofNodeIds = replacedPinkProofNodeIds.slice();
          if (protectedPinkProofNodeIds.length > 0) record.protectedPinkProofNodeIds = protectedPinkProofNodeIds.slice();
          if (parentOverviewWrittenIds.length > 0) record.parentOverviewWrittenIds = parentOverviewWrittenIds.slice();
          if (parentOverviewUpdatedIds.length > 0) record.parentOverviewUpdatedIds = parentOverviewUpdatedIds.slice();
          if (parentOverviewSkippedIds.length > 0) record.parentOverviewSkippedIds = parentOverviewSkippedIds.slice();
          persist();
          await MNUtil.delay(0.01);
        }
      }

      cleanedSet.delete('');
      cleanedIds.push(...cleanedSet);

      if (pendingMergeVerifications.length > 0 && T && typeof T.finalizeKnowledgeMergeResult === 'function') {
        activeStep = 'verifyDuplicateMerges';
        for (const mr of pendingMergeVerifications) {
          await T.finalizeKnowledgeMergeResult(mr);
          need(!mr.requiresUndo, mr.error || ('chapter-prep-merge-verification-failed:' + text(mr.sourceNoteId)));
        }
      }

      let pinExportPayload = null;
      let archivedSections = [];
      if (hasPinPlan) {
        activeStep = 'buildPinExport';
        pinExportPayload = buildPinExportPayload(plan, slotMap, prepared.before, record.idMap, effectiveCleanups);
        record.pinExportPayload = pinExportPayload;
        Runtime.writeJSON(path + '.pinner.json', pinExportPayload);
        archivedSections = upsertBookReadingLibrary(plan, pinExportPayload, false, prepared.bookReadingChoices);
        if (archivedSections.length > 0) {
          record.archivedSectionIds = archivedSections.map(s => s.sectionId);
        }
      }
      const savedLocatorCount = collectAndSaveSourceOccurrences(plan, slotMap, record.idMap);
      if (savedLocatorCount > 0) record.savedLocatorCount = savedLocatorCount;
      record.slotMap = Object.assign({}, slotMap);
      record.reusedSlots = reusedSlots;
      record.createdIds = createdIds;
      record.cleanedIds = cleanedIds;
      if (removedContainerIds.length > 0) record.removedContainerIds = removedContainerIds;
      if (mergedSourceIds.length > 0) record.mergedSourceIds = mergedSourceIds;
      if (skippedDuplicateMergeIds.length > 0) record.skippedDuplicateMergeIds = skippedDuplicateMergeIds;
      if (createdProofNodeIds.length > 0) record.createdProofNodeIds = createdProofNodeIds;
      if (updatedProofNodeIds.length > 0) record.updatedProofNodeIds = updatedProofNodeIds;
      if (replacedPinkProofNodeIds.length > 0) record.replacedPinkProofNodeIds = replacedPinkProofNodeIds;
      if (protectedPinkProofNodeIds.length > 0) record.protectedPinkProofNodeIds = protectedPinkProofNodeIds;
      if (parentOverviewWrittenIds.length > 0) record.parentOverviewWrittenIds = parentOverviewWrittenIds;
      if (parentOverviewUpdatedIds.length > 0) record.parentOverviewUpdatedIds = parentOverviewUpdatedIds;
      if (parentOverviewSkippedIds.length > 0) record.parentOverviewSkippedIds = parentOverviewSkippedIds;
      const proofNodes = createdProofNodeIds.concat(updatedProofNodeIds);
      const proofFields = Array.from(new Set(upgradedProofIds.concat(parentOverviewWrittenIds, parentOverviewUpdatedIds)));
      if (proofNodes.length || proofFields.length) {
        const outcome = proofOutcome(proofNodes, proofFields);
        need(outcome.nodes.every(node => node && node.parentId) && outcome.fields.every(Boolean), 'chapter-prep-proof-output-unreadable');
        record.proofOutcome = outcome;
      }
      if (skippedProofTreeIds.length > 0) record.skippedProofTreeIds = skippedProofTreeIds;
      if (upgradedProofIds.length > 0) record.upgradedProofIds = upgradedProofIds;
      if (skippedProofUpgradeIds.length > 0) record.skippedProofUpgradeIds = skippedProofUpgradeIds;
      record.skippedCleanupIds = [
        ...effectiveCleanups.filter(c => !c.applyRename && !c.applyMove && !c.applyRemoveEmptyContainer).map(c => c.requestedId),
        ...skippedOptionalContainerIds
      ];
      record.status = 'complete';
      persist();

      logPrep('INFO', 'apply.nativeDone', '原生建壳与局部整理写入完成', {
        requestId: plan.requestId,
        createdCount: createdIds.length,
        reusedCount: reusedSlots.length,
        cleanedCount: cleanedIds.length,
        mergedCount: mergedSourceIds.length,
        removedContainerCount: removedContainerIds.length,
        slotMap
      });

      Application.sharedInstance().refreshAfterDBChanged(prepared.context.studySetId);

      await progress.stage(hasPinPlan ? '阶段 3/4：已保存 Pin JSON，正在更新搜索索引' : '阶段 3/3：正在更新搜索索引', 65);
      activeStep = 'indexRefresh';
      const jobs = [];
      const retireIntermediateIds = [];
      const retireHistoryCardIds = [];
      const createdSources = plan.indexSources.includes('main') ? ['main'] : plan.indexSources;
      const slotIndexIds = Array.from(new Set([...createdIds, ...reusedSlots.map(s => slotMap[s]).filter(Boolean)]));
      for (const id of slotIndexIds) {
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
      const createdSet = new Set(slotIndexIds);
      const removedSet = new Set([...removedContainerIds, ...mergedSourceIds, ...replacedPinkProofNodeIds]);
      const movedTreeSet = new Set(movedFormalIds);
      for (const rootMovedId of movedFormalIds) {
        const queue = [rootMovedId];
        let descVisited = 0;
        while (queue.length > 0 && descVisited < 128 && movedTreeSet.size < 8000) {
          const curId = queue.shift();
          const curRaw = MNUtil.getNoteById(curId, false);
          if (!curRaw) continue;
          for (const ch of Array.from(curRaw.childNotes || [])) {
            const cid = ch && text(ch.noteId).trim();
            if (!cid || removedSet.has(cid) || movedTreeSet.has(cid)) continue;
            movedTreeSet.add(cid);
            descVisited += 1;
            queue.push(cid);
            if (descVisited >= 128 || movedTreeSet.size >= 8000) break;
          }
        }
      }
      const survivingCleanupIds = effectiveCleanups
        .filter(c => !c.applyRemoveEmptyContainer && !c.skipReason && c.cardId && MNUtil.getNoteById(c.cardId, false))
        .map(c => c.cardId);
      const indexCandidateIds = new Set([...cleanedIds, ...movedTreeSet, ...survivingCleanupIds]);
      for (const id of indexCandidateIds) {
        if (createdSet.has(id) || removedSet.has(id)) continue;
        const prior = new Set(membership ? membership.get(id) || [] : []);
        for (const [sourceId, hostId] of convertedParents) {
          if (hostId === id && membership) for (const source of membership.get(sourceId) || []) prior.add(source);
        }
        const priorSources = Array.from(prior);
        let targetSourcesForId;
        if (movedTreeSet.has(id) && plan.indexSources.includes('main')) {
          targetSourcesForId = ['main', ...priorSources.filter(s => s !== 'main' && plan.indexSources.includes(s))];
          if (prior.has('intermediate') && !plan.indexSources.includes('intermediate')) {
            retireIntermediateIds.push(id);
          }
          if (prior.has('history-card') && !plan.indexSources.includes('history-card')) {
            retireHistoryCardIds.push(id);
          }
        } else {
          targetSourcesForId = membership
            ? priorSources.filter(s => plan.indexSources.includes(s))
            : plan.indexSources;
          if (plan.indexSources.includes('main') && !targetSourcesForId.includes('main')) {
            targetSourcesForId = ['main', ...targetSourcesForId];
          }
          if (plan.indexSources.includes('main') && prior.has('intermediate') && !plan.indexSources.includes('intermediate')) {
            retireIntermediateIds.push(id);
          }
          if (plan.indexSources.includes('main') && prior.has('history-card') && !plan.indexSources.includes('history-card')) {
            retireHistoryCardIds.push(id);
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
          for (const [sourceId, hostId] of convertedParents) {
            if (hostId !== job.id) continue;
            context(owner, prepared.context);
            const removed = await owner.removeSearchCardIndex(sourceId, { indexSource: job.source, showHUD: false, reason: 'organization.chapterPrep.convertedParent' });
            need(removed && removed.success, 'chapter-prep-converted-index-retire-failed:' + sourceId);
          }
          record.index.completed.push(job);
          persist();
        }
        if (owner && typeof owner.removeSearchCardIndex === 'function') {
          for (const rid of retireIntermediateIds) {
            try {
              await owner.removeSearchCardIndex(rid, {
                showHUD: false,
                indexSource: 'intermediate',
                reason: 'organization.chapterPrep.graduated'
              });
            } catch (_) {}
          }
          for (const rid of retireHistoryCardIds) {
            try {
              await owner.removeSearchCardIndex(rid, {
                showHUD: false,
                indexSource: 'history-card',
                reason: 'organization.chapterPrep.graduated'
              });
            } catch (_) {}
          }
          for (const retiredId of removedSet) {
            const priorSources = membership ? (membership.get(retiredId) || []) : [];
            const removalSources = new Set([...priorSources, ...plan.indexSources]);
            for (const srcName of removalSources) {
              try {
                await owner.removeSearchCardIndex(retiredId, {
                  showHUD: false,
                  indexSource: srcName,
                  reason: 'organization.chapterPrep.retired'
                });
              } catch (_) {}
            }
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
        if (requestedDelivery === 'archive-only') {
          record.pinnerDelivery = {
            copied: false,
            broadcasted: false,
            status: 'archived',
            sectionCount: archivedSections.length
          };
          logPrep('INFO', 'apply.archivedOnly', '已将顺读清单静默归档至本地书目库（未覆盖剪贴板、未自动推送 MNPinner）', {
            requestId: plan.requestId,
            sectionCount: archivedSections.length
          });
        } else if (requestedDelivery === 'push-first-section') {
          activeStep = 'deliverToPinner';
          await progress.stage('阶段 4/4：已归档全书顺读库，正在推送首节至 Pinner', 90);
          context(owner, prepared.context);
          const firstSec = archivedSections[0];
          if (firstSec) record.pinnerDelivery = pushArchivedSectionToPinner(owner, firstSec.bookKey, firstSec.sectionId, record).delivery;
        } else {
          activeStep = 'deliverToPinner';
          await progress.stage('阶段 4/4：发送至 Pinner，等待导入确认', 90);
          context(owner, prepared.context);
          record.pinnerDelivery = deliverToPinner(plan, pinExportPayload, owner, record);
        }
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

  return { validate, preview, describe, apply, invalidate, handlePinnerReply, formatPinDisplayTitle, buildPinExportPayload, canonicalConceptStem, extractBookSectionsFromPinExport, loadBookReadingLibrary, bookReadingPinCount, bookReadingOperation, previewBookReadingImport, saveBookReadingDelivery, pushArchivedSectionToPinner, loadCardSourceLocators, getCardSourceOccurrences, normalizePinkStepFingerprintText, computePinkStepFingerprint };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseChapterPrep;
