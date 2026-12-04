/* Research Atomic Card JSON Import (mnkb.research-atoms.v1):
 * Creates or idempotently reuses pure-Unicode atomic cards together with their
 * “{prefix}”相关{role} classification cards under either a selected card or the
 * active research project anchor in one synchronous undo group. */
var KnowledgeBaseResearchAtoms = (function () {
  'use strict';
  const Core = KnowledgeBasePlanCore, Runtime = KnowledgeBasePlanRuntime, T = KnowledgeBaseTemplate;
  const LEAF_ROLES = new Set(['定义', '命题', '例子', '反例', '思想方法', '问题']);
  const INDEX_SOURCES = new Set(['intermediate', 'main']);
  const ROLE_ORDER = ['定义', '命题', '例子', '反例', '思想方法', '问题'];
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
          const result = await invoke(() => MNNotification.progress('导入原子卡片', title, percent, {
            autoCloseSeconds: 0, onManualClose() { closed = true; }
          }).then(value => {
            if (closed && value && value.id) MNNotification.removeNotification(value.id);
            return value;
          }));
          if (result && result.success && result.id) notificationId = result.id;
          else { closed = true; return; }
        } else if (notificationId && typeof MNNotification.setProgress === 'function') {
          await invoke(() => MNNotification.setProgress(notificationId, percent, { title: '导入原子卡片', desc: title, forceUpdate: true }));
        }
        await MNUtil.delay(0.02);
      },
      async close() {
        closed = true;
        if (notificationId && typeof MNNotification !== 'undefined' && typeof MNNotification.removeNotification === 'function') {
          const idToClose = notificationId;
          notificationId = '';
          await invoke(() => MNNotification.removeNotification(idToClose));
        }
      }
    };
  }

  function logAtoms(level, stage, message, detail) {
    try {
      const normalizedLevel = String(level || 'INFO').trim().toUpperCase();
      const fullMessage = '[researchAtoms.' + stage + '] ' + String(message || '');
      if (typeof KnowledgeBaseUtils !== 'undefined' && KnowledgeBaseUtils && typeof KnowledgeBaseUtils.emitRuntimeLog === 'function') {
        KnowledgeBaseUtils.emitRuntimeLog(normalizedLevel, fullMessage, 'researchAtoms', detail);
        return;
      }
      if (typeof MNUtil !== 'undefined' && MNUtil && typeof MNUtil.log === 'function') {
        MNUtil.log({
          source: 'MN KnowledgeBase:researchAtoms',
          level: normalizedLevel,
          message: fullMessage,
          detail
        });
      }
    } catch (_) {}
  }

  function atomsFail(code, stage, reason, detail) {
    const err = new Error(code);
    err.code = code;
    err.stage = stage;
    err.detail = Object.assign({ reason }, detail || {});
    err._mnkbLogged = true;
    logAtoms('ERROR', stage, code + (reason ? ' — ' + reason : ''), err.detail);
    throw err;
  }

  function need(ok, message) { if (!ok) throw Error(message); }
  function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function text(v) { return typeof v === 'string' ? v : (v === null || v === undefined ? '' : String(v)); }
  function same(a, b) { return Core.same(a, b); }
  function clone(v) { return JSON.parse(JSON.stringify(v)); }

  function digest(value) {
    const serialized = Core.canonical(value);
    if (typeof KnowledgeBasePlanDigest !== 'undefined' && KnowledgeBasePlanDigest && typeof KnowledgeBasePlanDigest.sha256 === 'function') {
      return KnowledgeBasePlanDigest.sha256(serialized);
    }
    return MNUtil.sha256FromBase64(MNUtil.string2data(serialized).base64Encoding());
  }

  function hasLoneSurrogate(v) {
    for (let i = 0; i < v.length; i++) {
      const code = v.charCodeAt(i);
      if (code >= 0xD800 && code <= 0xDBFF) {
        const next = i + 1 < v.length ? v.charCodeAt(i + 1) : 0;
        if (next < 0xDC00 || next > 0xDFFF) return true;
        i += 1;
      } else if (code >= 0xDC00 && code <= 0xDFFF) {
        return true;
      }
    }
    return false;
  }

  function checkText(v, maxLen = 4000) {
    need(typeof v === 'string' && !v.includes('\u0000') && !hasLoneSurrogate(v) && v.length <= maxLen, 'research-atoms-invalid-text');
  }

  function checkNoLatexDollar(v, fieldLabel) {
    need(!String(v || '').includes('$'), 'research-atoms-latex-dollar-forbidden:' + fieldLabel);
  }

  function checkPrefixDelimiters(prefix) {
    need(!prefix.includes('【') && !prefix.includes('】'), 'research-atoms-bracket-in-prefix');
    need(!prefix.includes('“') && !prefix.includes('”'), 'research-atoms-curly-quote-in-prefix');
  }

  function checkId(id) {
    need(typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id), 'research-atoms-invalid-id');
  }

  function checkSlot(id) {
    need(typeof id === 'string' && /^\$slot:[A-Za-z0-9_-]{1,80}$/.test(id), 'research-atoms-invalid-slot-id');
  }

  function allowKeys(obj, required, optional = []) {
    need(isPlainObject(obj), 'research-atoms-expected-object');
    const allowed = new Set([...required, ...optional]);
    for (const k of required) need(Object.prototype.hasOwnProperty.call(obj, k) && obj[k] !== undefined, 'research-atoms-missing-field:' + k);
    for (const k of Object.keys(obj)) need(allowed.has(k), 'research-atoms-unsupported-field:' + k);
  }

  function normalizeSpaces(s) {
    const raw = text(s);
    if (T && typeof T.normalizeTitleSpaces === 'function') return T.normalizeTitleSpaces(raw);
    return raw.replace(/\s+/g, ' ').trim();
  }

  function canonicalTitle(raw) {
    let s = text(raw);
    if (typeof KnowledgeBaseIndexer !== 'undefined' && KnowledgeBaseIndexer) {
      if (typeof KnowledgeBaseIndexer.cleanHighlightMarkers === 'function') s = KnowledgeBaseIndexer.cleanHighlightMarkers(s);
      if (typeof KnowledgeBaseIndexer.decodeHtmlEntities === 'function') s = KnowledgeBaseIndexer.decodeHtmlEntities(s);
    }
    return normalizeSpaces(s);
  }

  function extractLeafPrefix(renderedTitle, role) {
    const norm = canonicalTitle(renderedTitle);
    if (T && typeof T.parseNoteTitle === 'function') {
      try {
        const parsed = T.parseNoteTitle({ noteTitle: norm, title: norm }, role) || {};
        const p = normalizeSpaces(parsed.prefixContent || '');
        if (p) return p;
      } catch (_) {}
    }
    const m = norm.match(/^【[^】]+?\s*(?:>>|：)\s*([^】]+)】/);
    return m ? normalizeSpaces(m[1]) : '';
  }

  function buildRenderedTitle(item) {
    const role = item.role;
    const hasTitle = item.title !== undefined && text(item.title).trim().length > 0;
    const hasPrefixBody = item.prefix !== undefined || item.body !== undefined;
    need(hasTitle || (item.prefix !== undefined && item.body !== undefined), 'research-atoms-missing-title-or-parts');
    let constructed = '';
    if (hasPrefixBody) {
      need(item.prefix !== undefined && item.body !== undefined, 'research-atoms-incomplete-prefix-body');
      checkText(item.prefix, 1500);
      checkText(item.body, 2500);
      checkNoLatexDollar(item.prefix, 'prefix');
      checkNoLatexDollar(item.body, 'body');
      const prefix = normalizeSpaces(item.prefix);
      let body = normalizeSpaces(item.body);
      need(prefix.length > 0 && body.length > 0, 'research-atoms-empty-prefix-or-body');
      checkPrefixDelimiters(prefix);
      const useSemicolon = role === '定义' || item.namedOnly === true;
      if (useSemicolon) {
        body = body.replace(/^;\s*/, '').trim();
        need(body.length > 0, 'research-atoms-empty-body-after-semicolon');
        constructed = normalizeSpaces('【' + role + ' >> ' + prefix + '】; ' + body);
      } else {
        constructed = normalizeSpaces('【' + role + ' >> ' + prefix + '】' + body);
      }
    }
    if (hasTitle) {
      checkText(item.title, 4000);
      checkNoLatexDollar(item.title, 'title');
      const explicit = normalizeSpaces(item.title);
      need(explicit.length > 0, 'research-atoms-empty-title');
      if (constructed) {
        need(canonicalTitle(explicit) === canonicalTitle(constructed), 'research-atoms-title-parts-mismatch');
      }
      return explicit;
    }
    return constructed;
  }

  function validateLeafTitle(title, role) {
    need(LEAF_ROLES.has(role), 'research-atoms-invalid-leaf-role:' + role);
    checkText(title, 4000);
    checkNoLatexDollar(title, 'title');
    need(title.trim().length > 0, 'research-atoms-empty-leaf-title');
    const spec = T && T.types && T.types[role];
    need(spec && Number.isInteger(spec.colorIndex), 'research-atoms-unknown-role-spec:' + role);
    const detected = T.getNoteType({ noteTitle: title, title, colorIndex: spec.colorIndex }, true, false);
    need(detected === role, 'research-atoms-leaf-title-role-mismatch:' + role + ':' + title);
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
        return '【' + detectedRole + '】' + primary + symbol;
      }
      const semiParts = body.split(/\s*;\s*/);
      body = semiParts[0].trim();
      if (body.length > 84) body = body.slice(0, 83).trim() + '…';
      return '【' + detectedRole + '】' + body;
    }
    return full.length > 88 ? full.slice(0, 87).trim() + '…' : full;
  }

  function validatePinPlan(pinPlan, seenSlots) {
    allowKeys(pinPlan, ['packageId', 'folderDisplayName', 'groups', 'items'], ['targetNodeId', 'folderNodeId']);
    checkId(pinPlan.packageId);
    checkText(pinPlan.folderDisplayName, 400);
    need(pinPlan.folderDisplayName.trim().length > 0, 'research-atoms-empty-pin-folder-name');
    if (pinPlan.targetNodeId !== undefined && pinPlan.targetNodeId !== '') checkText(pinPlan.targetNodeId, 200);
    if (pinPlan.folderNodeId !== undefined && pinPlan.folderNodeId !== '') checkId(pinPlan.folderNodeId);
    need(Array.isArray(pinPlan.groups) && pinPlan.groups.length <= 40, 'research-atoms-invalid-pin-groups');
    const groupIds = new Set();
    for (const grp of pinPlan.groups) {
      allowKeys(grp, ['id', 'name'], ['parentGroupId', 'order']);
      checkId(grp.id);
      need(!groupIds.has(grp.id), 'research-atoms-duplicate-pin-group:' + grp.id);
      groupIds.add(grp.id);
      checkText(grp.name, 300);
      if (grp.parentGroupId !== undefined && grp.parentGroupId !== '') checkId(grp.parentGroupId);
    }
    for (const grp of pinPlan.groups) {
      if (grp.parentGroupId) need(groupIds.has(grp.parentGroupId), 'research-atoms-dangling-parent-pin-group:' + grp.parentGroupId);
    }
    need(Array.isArray(pinPlan.items) && pinPlan.items.length > 0 && pinPlan.items.length <= 300, 'research-atoms-invalid-pin-items');
    const itemIds = new Set();
    for (const item of pinPlan.items) {
      allowKeys(item, ['itemId', 'type'], ['cardRef', 'pinTitle', 'groupId', 'text', 'url', 'stripLeadingSequence', 'note']);
      checkId(item.itemId);
      need(!itemIds.has(item.itemId), 'research-atoms-duplicate-pin-item:' + item.itemId);
      itemIds.add(item.itemId);
      need(['card', 'text', 'link'].includes(item.type), 'research-atoms-unsupported-pin-type:' + item.type);
      if (item.groupId !== undefined && item.groupId !== '') need(groupIds.has(item.groupId), 'research-atoms-unknown-pin-group:' + item.groupId);
      if (item.pinTitle !== undefined) checkText(item.pinTitle, 500);
      if (item.type === 'card') {
        need(item.cardRef !== undefined, 'research-atoms-missing-pin-cardRef:' + item.itemId);
        if (typeof item.cardRef === 'string' && item.cardRef.startsWith('$slot:')) {
          checkSlot(item.cardRef);
          need(seenSlots.has(item.cardRef), 'research-atoms-pin-slot-missing:' + item.cardRef);
        } else {
          checkId(item.cardRef);
        }
      } else if (item.type === 'text') {
        checkText(item.text || '', 20000);
        need(String(item.text || '').trim().length > 0, 'research-atoms-empty-text-pin:' + item.itemId);
      } else if (item.type === 'link') {
        checkText(item.url || '', 4000);
        need(String(item.url || '').trim().length > 0, 'research-atoms-empty-link-pin:' + item.itemId);
      }
    }
    return clone(pinPlan);
  }

  function validate(rawPlan) {
    let plan = rawPlan;
    try {
      allowKeys(rawPlan, ['schema', 'requestId', 'items'], ['meta', 'targetNoteId', 'indexSources', 'pinPlan']);
      need(rawPlan.schema === 'mnkb.research-atoms.v1', 'unsupported-research-atoms-schema');
      checkId(rawPlan.requestId);
      if (rawPlan.meta !== undefined) need(isPlainObject(rawPlan.meta), 'research-atoms-invalid-meta');
      if (rawPlan.targetNoteId !== undefined && rawPlan.targetNoteId !== '') checkId(rawPlan.targetNoteId);
      const rawSources = rawPlan.indexSources === undefined ? ['intermediate'] : rawPlan.indexSources;
      need(Array.isArray(rawSources) && rawSources.length <= 2 && new Set(rawSources).size === rawSources.length, 'research-atoms-invalid-index-sources');
      for (const s of rawSources) need(INDEX_SOURCES.has(s), 'research-atoms-unsupported-index-source:' + s);
      need(Array.isArray(rawPlan.items) && rawPlan.items.length >= 1 && rawPlan.items.length <= 200, 'research-atoms-invalid-items-count');

      const seenSlots = new Set();
      const topicParentPathByRole = new Map();
      const normalizedItems = rawPlan.items.map((item, idx) => {
        allowKeys(item, ['role'], ['slotId', 'prefix', 'body', 'title', 'namedOnly', 'note', 'parentPrefix', 'parentPrefixes', 'targetNoteId']);
        need(LEAF_ROLES.has(item.role), 'research-atoms-invalid-item-role:' + item.role);
        if (item.namedOnly !== undefined) need(typeof item.namedOnly === 'boolean', 'research-atoms-invalid-namedOnly');
        if (item.note !== undefined) checkText(item.note, 2000);
        let itemTarget = '';
        if (item.targetNoteId !== undefined && item.targetNoteId !== '') {
          itemTarget = String(item.targetNoteId).trim();
          checkId(itemTarget);
        }
        const slotId = item.slotId !== undefined
          ? item.slotId
          : ('$slot:atom_' + String(idx + 1).padStart(3, '0'));
        checkSlot(slotId);
        need(!seenSlots.has(slotId), 'research-atoms-duplicate-slot:' + slotId);
        seenSlots.add(slotId);
        const renderedTitle = buildRenderedTitle(item);
        validateLeafTitle(renderedTitle, item.role);
        const resolvedPrefix = item.prefix !== undefined
          ? normalizeSpaces(item.prefix)
          : extractLeafPrefix(renderedTitle, item.role);
        need(resolvedPrefix.length > 0, 'research-atoms-missing-leaf-prefix:' + renderedTitle);
        checkPrefixDelimiters(resolvedPrefix);

        let singleParent = '';
        if (item.parentPrefix !== undefined) {
          checkText(item.parentPrefix, 1500);
          checkNoLatexDollar(item.parentPrefix, 'parentPrefix');
          singleParent = normalizeSpaces(item.parentPrefix);
          need(singleParent.length > 0, 'research-atoms-empty-parent-prefix:' + slotId);
          checkPrefixDelimiters(singleParent);
          need(!isRequiredKnowledgeTopic(singleParent), 'research-atoms-reserved-parent-prefix:' + singleParent);
        }
        let multiParents = null;
        if (item.parentPrefixes !== undefined) {
          need(Array.isArray(item.parentPrefixes) && item.parentPrefixes.length <= 5, 'research-atoms-invalid-parent-prefixes:' + slotId);
          multiParents = item.parentPrefixes.map(rawParent => {
            checkText(rawParent, 1500);
            checkNoLatexDollar(rawParent, 'parentPrefixes');
            const normP = normalizeSpaces(rawParent);
            need(normP.length > 0, 'research-atoms-empty-parent-prefix:' + slotId);
            checkPrefixDelimiters(normP);
            need(!isRequiredKnowledgeTopic(normP), 'research-atoms-reserved-parent-prefix:' + normP);
            return normP;
          });
        }
        if (item.parentPrefix !== undefined && multiParents !== null) {
          need(
            multiParents.length === 1 && canonicalTitle(multiParents[0]) === canonicalTitle(singleParent),
            'research-atoms-conflicting-parent-prefix:' + slotId
          );
        }
        const ancestors = multiParents !== null
          ? multiParents
          : (singleParent ? [singleParent] : []);
        const fullChain = [...ancestors, resolvedPrefix];
        const normChain = fullChain.map(canonicalTitle);
        need(new Set(normChain).size === normChain.length, 'research-atoms-cyclic-prefix-chain:' + slotId);

        const scopeBucketKey = (itemTarget || text(rawPlan.targetNoteId).trim() || '__DEFAULT__') + '\u0000' + item.role;
        let rolePathMap = topicParentPathByRole.get(scopeBucketKey);
        if (!rolePathMap) {
          rolePathMap = new Map();
          topicParentPathByRole.set(scopeBucketKey, rolePathMap);
        }
        for (let d = 0; d < normChain.length; d += 1) {
          const topicNorm = normChain[d];
          const expectedPath = normChain.slice(0, d);
          if (rolePathMap.has(topicNorm)) {
            need(
              same(rolePathMap.get(topicNorm), expectedPath),
              'research-atoms-inconsistent-parent-prefix:' + fullChain[d]
            );
          } else {
            rolePathMap.set(topicNorm, expectedPath);
          }
        }

        const out = {
          slotId,
          role: item.role,
          prefix: resolvedPrefix,
          renderedTitle
        };
        if (itemTarget) out.targetNoteId = itemTarget;
        if (ancestors.length > 0) out.parentPrefixes = ancestors;
        if (item.body !== undefined) out.body = normalizeSpaces(item.body);
        if (item.namedOnly !== undefined) out.namedOnly = item.namedOnly;
        if (item.note !== undefined) out.note = item.note;
        return out;
      });

      const validatedPinPlan = rawPlan.pinPlan !== undefined && rawPlan.pinPlan !== null
        ? validatePinPlan(rawPlan.pinPlan, seenSlots)
        : null;

      plan = {
        schema: 'mnkb.research-atoms.v1',
        requestId: rawPlan.requestId,
        ...(rawPlan.meta !== undefined ? { meta: rawPlan.meta } : {}),
        ...(rawPlan.targetNoteId ? { targetNoteId: rawPlan.targetNoteId } : {}),
        indexSources: [...rawSources],
        items: normalizedItems,
        ...(validatedPinPlan ? { pinPlan: validatedPinPlan } : {})
      };
      return plan;
    } catch (error) {
      if (error && !error._mnkbLogged) {
        error.code = String(error.message || error);
        error.stage = 'validate';
        error.detail = {
          requestId: isPlainObject(rawPlan) ? text(rawPlan.requestId) : '',
          schema: isPlainObject(rawPlan) ? text(rawPlan.schema) : ''
        };
        error._mnkbLogged = true;
        logAtoms('ERROR', 'validate', error.code, error.detail);
      }
      throw error;
    }
  }

  function context(owner, expected) {
    need(owner && owner.window === MNUtil.currentWindow && MNUtil.currentNotebookId, 'wrong-window-or-study-set');
    const now = {
      databaseFolder: String(MNUtil.dbFolder || ''),
      studySetId: String(MNUtil.currentNotebookId)
    };
    need(now.databaseFolder.startsWith('/') && !now.databaseFolder.includes('\u0000') && /^[A-Za-z0-9_-]{1,100}$/.test(now.studySetId), 'invalid-study-context');
    if (expected) need(same(now, expected), 'research-atoms-context-changed');
    return now;
  }

  function epoch(owner) {
    return Number(owner && owner._mnkbResearchAtomsEpoch) || 0;
  }

  function invalidate(owner) {
    if (owner) owner._mnkbResearchAtomsEpoch = epoch(owner) + 1;
  }

  function receiptBasePath(plan, anchorId) {
    const safeAnchor = String(anchorId || 'anchor').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
    return Runtime.paths().directory + '/research-atoms/' + plan.requestId + '__' + safeAnchor;
  }

  function getWrapped(noteId) {
    const raw = MNUtil.getNoteById(noteId, false);
    need(raw, 'research-atoms-note-not-found:' + noteId);
    const wrapped = MNNote.new(raw, false);
    need(wrapped, 'research-atoms-wrap-failed:' + noteId);
    if (!wrapped.note) wrapped.note = raw;
    return wrapped;
  }

  function resolveCardIdentity(owner, requestedId, stage = 'resolveCard', options = {}) {
    const studySetId = String(MNUtil.currentNotebookId || '');
    checkId(requestedId);
    let raw = MNUtil.getNoteById(requestedId, false);
    if (!raw) {
      atomsFail('research-atoms-card-missing:' + requestedId, stage, '当前学习集中找不到目标卡片', {
        requestedId,
        studySetId
      });
    }
    let resolvedId = text(raw.noteId || requestedId).trim() || requestedId;
    if (typeof raw.realGroupNoteIdForTopicId === 'function' && studySetId) {
      try {
        const hostId = text(raw.realGroupNoteIdForTopicId(studySetId)).trim();
        if (hostId && hostId !== resolvedId) {
          const hostRaw = MNUtil.getNoteById(hostId, false);
          if (hostRaw) {
            raw = hostRaw;
            resolvedId = text(hostRaw.noteId || hostId).trim() || hostId;
          }
        }
      } catch (_) {}
    }
    let hop = 0;
    while (raw && hop < 8) {
      const gid = text(raw.groupNoteId).trim();
      if (!gid || gid === resolvedId) break;
      const gRaw = MNUtil.getNoteById(gid, false);
      if (!gRaw) break;
      raw = gRaw;
      resolvedId = text(gRaw.noteId || gid).trim() || gid;
      hop += 1;
    }
    const rawNotebookId = text(raw && raw.notebookId).trim();
    if (rawNotebookId && rawNotebookId !== studySetId) {
      atomsFail('research-atoms-wrong-study-set:' + requestedId, stage, '目标卡片不属于当前学习集', {
        requestedId,
        resolvedId,
        cardNotebookId: rawNotebookId,
        studySetId
      });
    }
    if (!options.allowSameStudySetReference && isReferenceClone(raw, studySetId)) {
      atomsFail('research-atoms-reference-card:' + requestedId, stage, '目标卡片是引用副本，不能直接挂载子卡片', {
        requestedId, resolvedId
      });
    }
    const wrapped = MNNote.new(raw, false);
    if (wrapped && !wrapped.note) wrapped.note = raw;
    return {
      requestedId,
      resolvedId,
      raw,
      wrapped: wrapped || raw,
      title: text(raw.noteTitle || raw.title || raw.excerptText).trim()
    };
  }

  function inspectCard(owner, noteId) {
    const res = resolveCardIdentity(owner, noteId, 'inspectCard');
    if (typeof Runtime.captureLocalCard === 'function') {
      try {
        const snap = Runtime.captureLocalCard(owner, res.resolvedId);
        if (snap && snap.editable !== false) return snap;
      } catch (_) {}
    }
    const raw = res.raw;
    const children = Array.from(raw.childNotes || []).map(c => text(c && c.noteId).trim()).filter(Boolean);
    return {
      id: res.resolvedId,
      parentId: raw.parentNote ? (text(raw.parentNote.noteId).trim() || null) : null,
      children,
      title: text(raw.noteTitle || raw.title),
      editable: !isReferenceClone(raw, text(raw.notebookId))
    };
  }

  function captureSubset(owner, ids) {
    const out = {};
    for (const id of [...ids].sort()) out[id] = inspectCard(owner, id);
    return out;
  }

  function isClassificationNote(note) {
    if (!note) return false;
    if (T && typeof T.isClassificationNote === 'function') {
      try { if (T.isClassificationNote(note)) return true; } catch (_) {}
    }
    const title = canonicalTitle(note.noteTitle || note.title);
    return /^(?:“[^”]+”：)?“[^”]+”\s*相关\s*(?:定义|命题|例子|反例|思想方法|问题)$/.test(title);
  }

  function parseClassificationSubtype(note) {
    if (!note || !isClassificationNote(note)) return '';
    if (T && typeof T.parseNoteTitle === 'function') {
      try {
        const parsed = T.parseNoteTitle(note, '归类') || {};
        if (parsed.type && LEAF_ROLES.has(parsed.type)) return parsed.type;
      } catch (_) {}
    }
    const title = canonicalTitle(note.noteTitle || note.title);
    const m = title.match(/相关\s*(定义|命题|例子|反例|思想方法|问题)$/);
    return m ? m[1] : '';
  }

  function parseClassificationTopic(note) {
    if (!note || !isClassificationNote(note)) return '';
    if (T && typeof T.parseNoteTitle === 'function') {
      try {
        const parsed = T.parseNoteTitle(note, '归类') || {};
        const c = normalizeSpaces(parsed.content || '');
        if (c) return c;
      } catch (_) {}
    }
    const title = canonicalTitle(note.noteTitle || note.title);
    const m = title.match(/^(?:“[^”]+”：)?“([^”]+)”\s*相关\s*(?:定义|命题|例子|反例|思想方法|问题)$/);
    return m ? normalizeSpaces(m[1]) : '';
  }

  function isRequiredKnowledgeTopic(topic) {
    return /^所需(?:知识|命题)$/.test(canonicalTitle(topic));
  }

  function isRequiredKnowledgeClassification(note) {
    if (!note) return false;
    if (T && typeof T.isRequiredPropositionsClassification === 'function') {
      try { if (T.isRequiredPropositionsClassification(note)) return true; } catch (_) {}
    }
    const title = canonicalTitle(note.noteTitle || note.title);
    return /^(?:【归类】\s*)?所需(?:知识|命题)$/.test(title)
      || /^[“「『]所需(?:知识|命题)[”」』]\s*相关\s*(?:定义|命题|例子|反例|思想方法|问题)$/.test(title);
  }

  function extractAnchorTopicName(anchorNote) {
    const rawTitle = canonicalTitle(anchorNote && (anchorNote.noteTitle || anchorNote.title || anchorNote.excerptText));
    if (!rawTitle) return '';
    if (isClassificationNote(anchorNote)) {
      const clsTopic = parseClassificationTopic(anchorNote);
      if (clsTopic) return clsTopic;
    }
    if (T && typeof T.parseNoteTitle === 'function') {
      try {
        const parsed = T.parseNoteTitle(anchorNote) || {};
        const content = normalizeSpaces(text(parsed.content || '').replace(/^;\s*/, ''));
        if (content) return content;
      } catch (_) {}
    }
    const leafMatch = rawTitle.match(/^【[^】]+】\s*(?:;\s*)?(.*)$/);
    if (leafMatch && leafMatch[1].trim()) return normalizeSpaces(leafMatch[1]);
    return rawTitle;
  }

  function detectSelectedNoteId(owner, studySetId) {
    try {
      if (owner && typeof owner.getSelectedNotes === 'function') {
        const list = owner.getSelectedNotes();
        if (Array.isArray(list) && list.length === 1 && list[0] && list[0].noteId) {
          const nb = text(list[0].notebookId).trim();
          if (!nb || nb === studySetId) return text(list[0].noteId).trim();
        }
        if (Array.isArray(list) && list.length > 1) return '__MULTI__';
      }
      const mindmapView = MNUtil && MNUtil.mindmapView;
      const selList = mindmapView && mindmapView.selViewLst;
      if (Array.isArray(selList) && selList.length > 1) return '__MULTI__';
      if (Array.isArray(selList) && selList.length === 1) {
        const raw = selList[0] && (selList[0].note && selList[0].note.note || selList[0].note);
        const id = text(raw && raw.noteId).trim();
        const nb = text(raw && raw.notebookId).trim();
        if (id && (!nb || nb === studySetId)) return id;
      }
    } catch (_) {}
    return '';
  }

  function extractLinkedIdsFromField(wrapped, fieldName) {
    if (!wrapped || !T || typeof T.extractNoteLinkUrlsFromField !== 'function' || typeof T.extractNoteIdFromLinkUrl !== 'function') {
      return [];
    }
    try {
      const urls = T.extractNoteLinkUrlsFromField(wrapped, fieldName, { rawComments: true }) || [];
      return urls.map(u => text(T.extractNoteIdFromLinkUrl(u)).trim()).filter(Boolean);
    } catch (_) {
      return [];
    }
  }

  function getRegisteredProjectsInfo(owner, studySetId) {
    const byAnchorId = new Map();
    const byProjectId = new Map();
    let active = null;
    try {
      if (typeof KnowledgeBaseResearchCore === 'undefined' || !KnowledgeBaseResearchCore || typeof KnowledgeBaseResearchCore.getRuntime !== 'function') {
        return { byAnchorId, byProjectId, active };
      }
      const state = KnowledgeBaseResearchCore.getRuntime().state(owner);
      if (state && state.notebookId && String(state.notebookId) !== studySetId) {
        return { byAnchorId, byProjectId, active };
      }
      const list = Array.isArray(state && state.projects) ? state.projects : [];
      for (const p of list) {
        const rawAnchor = text(p && (p.anchorNoteId || p.id)).trim();
        if (!rawAnchor) continue;
        try {
          const res = resolveCardIdentity(owner, rawAnchor, 'registeredProject');
          const entry = {
            id: text(p.id || p.projectId || res.resolvedId).trim() || res.resolvedId,
            anchorNoteId: res.resolvedId,
            requestedAnchorId: rawAnchor,
            title: normalizeSpaces(p.title || res.title),
            anchorTitle: res.title
          };
          byAnchorId.set(res.resolvedId, entry);
          byProjectId.set(entry.id, entry);
        } catch (_) {}
      }
      const rawActive = state && state.activeProject;
      if (rawActive) {
        const actAnchor = typeof rawActive === 'object'
          ? text(rawActive.anchorNoteId || rawActive.id || rawActive.projectId).trim()
          : text(rawActive).trim();
        if (actAnchor) {
          if (byProjectId.has(actAnchor)) {
            const p = byProjectId.get(actAnchor);
            active = {
              mode: 'activeProject',
              projectId: p.id,
              noteId: p.anchorNoteId,
              requestedId: p.requestedAnchorId,
              title: p.anchorTitle,
              projectTitle: p.title
            };
          } else {
            const res = resolveCardIdentity(owner, actAnchor, 'detectActiveProject');
            const pTitle = typeof rawActive === 'object' ? normalizeSpaces(rawActive.title || res.title) : res.title;
            const pid = typeof rawActive === 'object' ? (text(rawActive.id || rawActive.projectId).trim() || res.resolvedId) : actAnchor;
            if (!byAnchorId.has(res.resolvedId)) {
              const entry = { id: pid, anchorNoteId: res.resolvedId, requestedAnchorId: actAnchor, title: pTitle, anchorTitle: res.title };
              byAnchorId.set(res.resolvedId, entry);
              byProjectId.set(pid, entry);
            }
            active = {
              mode: 'activeProject',
              projectId: pid,
              noteId: res.resolvedId,
              requestedId: actAnchor,
              title: res.title,
              projectTitle: pTitle
            };
          }
        }
      }
    } catch (_) {}
    return { byAnchorId, byProjectId, active };
  }

  function detectActiveProjectCandidate(owner, studySetId) {
    return getRegisteredProjectsInfo(owner, studySetId).active;
  }

  function resolveAnchorCandidates(owner, explicitTargetNoteId) {
    const ctx = context(owner);
    if (explicitTargetNoteId) {
      const res = resolveCardIdentity(owner, String(explicitTargetNoteId), 'explicitTarget');
      return {
        selected: {
          mode: 'explicit',
          noteId: res.resolvedId,
          requestedId: String(explicitTargetNoteId),
          title: res.title
        },
        activeProject: null,
        requiresChoice: false
      };
    }
    const selectedRawId = detectSelectedNoteId(owner, ctx.studySetId);
    let selected = null;
    if (selectedRawId === '__MULTI__') {
      selected = { mode: 'multiSelectionError' };
    } else if (selectedRawId) {
      try {
        const res = resolveCardIdentity(owner, selectedRawId, 'selectedCandidate');
        selected = {
          mode: 'selectedCard',
          noteId: res.resolvedId,
          requestedId: selectedRawId,
          title: res.title
        };
      } catch (_) {
        selected = null;
      }
    }
    const activeProject = detectActiveProjectCandidate(owner, ctx.studySetId);
    if (selected && selected.mode === 'multiSelectionError') {
      if (!activeProject) {
        atomsFail('research-atoms-multi-selection', 'resolveAnchor', '脑图中选中了多张卡片，请只选中一张目标卡片，或先开始当前课题后再导入。');
      }
      selected = null;
    }
    // Deterministic priority: single selected card > active project (zero extra chooser dialog).
    return { selected, activeProject, requiresChoice: false };
  }

  function resolveRoleFallbackAnchor(owner, baseRes, targetRole, studySetId, projectsInfo) {
    const visited = new Set([baseRes.resolvedId]);
    let curRaw = baseRes.raw;
    let curWrapped = baseRes.wrapped;
    for (let hop = 0; hop < 64 && curRaw; hop += 1) {
      let nextId = '';
      if (curRaw.parentNote && text(curRaw.parentNote.noteId).trim()) {
        nextId = text(curRaw.parentNote.noteId).trim();
      } else {
        const belongingIds = extractLinkedIdsFromField(curWrapped, '所属');
        if (belongingIds.length > 0) nextId = belongingIds[0];
      }
      if (!nextId || visited.has(nextId)) break;
      let ancRes = null;
      try {
        ancRes = resolveCardIdentity(owner, nextId, 'roleFallback');
      } catch (_) {
        break;
      }
      if (!ancRes || visited.has(ancRes.resolvedId)) break;
      visited.add(ancRes.resolvedId);

      if (projectsInfo.byAnchorId.has(ancRes.resolvedId)) {
        const p = projectsInfo.byAnchorId.get(ancRes.resolvedId);
        return {
          res: ancRes,
          targetMode: 'roleFallbackProject',
          projectTitle: p.title,
          isProjectAnchor: true
        };
      }
      if (isClassificationNote(ancRes.wrapped)) {
        if (parseClassificationSubtype(ancRes.wrapped) === targetRole) {
          return {
            res: ancRes,
            targetMode: 'roleFallbackClassification',
            projectTitle: '',
            isProjectAnchor: false
          };
        }
        curRaw = ancRes.raw;
        curWrapped = ancRes.wrapped;
        continue;
      }
      return {
        res: ancRes,
        targetMode: 'roleFallbackAncestor',
        projectTitle: '',
        isProjectAnchor: false
      };
    }

    for (const p of projectsInfo.byAnchorId.values()) {
      try {
        const pWrapped = getWrapped(p.anchorNoteId);
        const pField = detectAnchorCardType(pWrapped, isClassificationNote(pWrapped)) === '归类' ? '包含' : '相关链接';
        const linkedIds = extractLinkedIdsFromField(pWrapped, pField);
        if (linkedIds.some(id => visited.has(id))) {
          const pRes = resolveCardIdentity(owner, p.anchorNoteId, 'roleFallbackLinkedProject');
          return {
            res: pRes,
            targetMode: 'roleFallbackProject',
            projectTitle: p.title,
            isProjectAnchor: true
          };
        }
      } catch (_) {}
    }

    if (projectsInfo.active && projectsInfo.active.noteId) {
      try {
        const actRes = resolveCardIdentity(owner, projectsInfo.active.noteId, 'roleFallbackActiveProject');
        return {
          res: actRes,
          targetMode: 'roleFallbackProject',
          projectTitle: projectsInfo.active.projectTitle || '',
          isProjectAnchor: true
        };
      } catch (_) {}
    }
    return {
      res: baseRes,
      targetMode: 'selectedCard',
      projectTitle: '',
      isProjectAnchor: false
    };
  }

  function isReferenceClone(raw, studySetId) {
    const originId = text(raw && raw.originNoteId).trim();
    if (!originId || originId === text(raw.noteId).trim()) return false;
    const origin = MNUtil.getNoteById(originId, false);
    const originNotebook = text(origin && origin.notebookId).trim();
    return !originNotebook || originNotebook === studySetId;
  }

  function isHostChildInStudySet(rawChild, studySetId) {
    if (!rawChild || isReferenceClone(rawChild, studySetId)) return false;
    if (rawChild.notebookId && String(rawChild.notebookId) !== studySetId) return false;
    const cid = text(rawChild.noteId).trim();
    if (!cid) return false;
    const gid = text(rawChild.groupNoteId).trim();
    if (gid && gid !== cid) return false;
    if (studySetId && typeof rawChild.realGroupNoteIdForTopicId === 'function') {
      try {
        const rgid = text(rawChild.realGroupNoteIdForTopicId(studySetId)).trim();
        if (rgid && rgid !== cid) return false;
      } catch (_) {}
    }
    return true;
  }

  function findRequiredKnowledgeChildClassification(anchorNote, role, studySetId) {
    const children = Array.from((anchorNote && anchorNote.childNotes) || []);
    for (const rawChild of children) {
      if (!isHostChildInStudySet(rawChild, studySetId)) continue;
      const wrapped = MNNote.new(rawChild, false) || rawChild;
      if (!isClassificationNote(wrapped)) continue;
      if (!isRequiredKnowledgeClassification(wrapped)) continue;
      const subtype = parseClassificationSubtype(wrapped);
      if (subtype && subtype !== role) continue;
      return wrapped;
    }
    return null;
  }

  function findChildClassificationByTopics(parentNote, role, candidateTopics, studySetId) {
    const normTargets = new Set(
      (Array.isArray(candidateTopics) ? candidateTopics : [candidateTopics])
        .map(t => canonicalTitle(t))
        .filter(Boolean)
    );
    if (normTargets.size === 0) return null;
    const children = Array.from((parentNote && parentNote.childNotes) || []);
    for (const rawChild of children) {
      if (!isHostChildInStudySet(rawChild, studySetId)) continue;
      const wrapped = MNNote.new(rawChild, false) || rawChild;
      if (!isClassificationNote(wrapped)) continue;
      if (parseClassificationSubtype(wrapped) !== role) continue;
      const topic = canonicalTitle(parseClassificationTopic(wrapped));
      if (topic && normTargets.has(topic)) return wrapped;
    }
    return null;
  }

  function findProjectOfficialClassification(anchorNote, anchorCardType, role, candidateTopics, studySetId) {
    const exactChild = findChildClassificationByTopics(anchorNote, role, candidateTopics, studySetId);
    if (exactChild) return exactChild;
    const children = Array.from((anchorNote && anchorNote.childNotes) || []);
    for (const rawChild of children) {
      if (!isHostChildInStudySet(rawChild, studySetId)) continue;
      const wrapped = MNNote.new(rawChild, false) || rawChild;
      if (!isClassificationNote(wrapped) || isRequiredKnowledgeClassification(wrapped)) continue;
      if (parseClassificationSubtype(wrapped) === role) return wrapped;
    }
    const relField = anchorCardType === '归类' ? '包含' : '相关链接';
    for (const linkedId of extractLinkedIdsFromField(anchorNote, relField)) {
      const rawLinked = MNUtil.getNoteById(linkedId, false);
      if (!isHostChildInStudySet(rawLinked, studySetId)) continue;
      const wrapped = MNNote.new(rawLinked, false) || rawLinked;
      if (!isClassificationNote(wrapped) || isRequiredKnowledgeClassification(wrapped)) continue;
      if (parseClassificationSubtype(wrapped) === role) return wrapped;
    }
    return null;
  }

  function findReusableChild(parentNote, targetTitle, expectedRole, studySetId) {
    const normTarget = canonicalTitle(targetTitle);
    const children = Array.from((parentNote && parentNote.childNotes) || []);
    for (const rawChild of children) {
      if (!isHostChildInStudySet(rawChild, studySetId)) continue;
      if (canonicalTitle(rawChild.noteTitle || rawChild.title) !== normTarget) continue;
      const wrapped = MNNote.new(rawChild, false) || rawChild;
      const detected = T.getNoteType(wrapped, true, false) || T.getNoteType(rawChild, true, false);
      if (detected !== expectedRole) continue;
      const cid = text(rawChild.noteId).trim();
      if (cid) return cid;
    }
    return null;
  }

  function assertTemplateSpecAvailable(role) {
    need(T && typeof T.getEmptyCardTemplateSpec === 'function', 'research-atoms-template-helper-missing');
    return T.getEmptyCardTemplateSpec(role);
  }

  function prepareContainerFieldHeaderIfNeeded(containerWrapped, containerCardType, options = {}) {
    // Unmade proposition anchors use "所需知识" classification without forcing a single header onto an unmade card,
    // UNLESS the card is explicitly acting as a registered project anchor whose official classifications belong in 相关链接.
    if (containerCardType === '命题' && !options.forceOfficialProjectHeader) return null;
    if (!T || typeof T.findFieldObjectByNormalizedName !== 'function') return null;
    const fieldName = containerCardType === '归类' ? '包含' : '相关链接';
    if (T.findFieldObjectByNormalizedName(containerWrapped, fieldName)) return null;
    if (containerCardType === '归类') {
      // Unmade classification cards can be maintained via standard classification template during apply
      return {
        targetId: String(containerWrapped.noteId),
        mode: 'maintainClassification',
        fieldName
      };
    }
    if (typeof T.requireMakeCardTemplate !== 'function' || typeof T.getRawCommentIndicesForManagerIndices !== 'function') {
      return null;
    }
    const fieldTemplateId = typeof T.getConfiguredReference === 'function'
      ? T.getConfiguredReference('relatedLinksTemplateNoteId')
      : '';
    if (!fieldTemplateId) return null;
    const sourceId = T.requireMakeCardTemplate(fieldTemplateId, fieldName);
    const fieldSource = MNNote.new(sourceId, false);
    const field = fieldSource ? T.findFieldObjectByNormalizedName(fieldSource, fieldName) : null;
    if (!field) atomsFail('KB_TEMPLATE_MISSING', 'prepareHeader', '缺少字段模板：' + fieldName, { fieldName });
    const rawIndices = T.getRawCommentIndicesForManagerIndices(fieldSource, [field.index]);
    need(Array.isArray(rawIndices) && rawIndices.length === 1, 'research-atoms-header-template-indices-invalid');
    return {
      targetId: String(containerWrapped.noteId),
      mode: 'cloneFieldHeader',
      fieldName,
      fieldSourceId: text(fieldSource.noteId || sourceId).trim(),
      rawIndices
    };
  }

  function applyContainerFieldHeader(containerWrapped, headerSpec) {
    if (!headerSpec) return;
    if (T.findFieldObjectByNormalizedName(containerWrapped, headerSpec.fieldName)) return;
    if (headerSpec.mode === 'maintainClassification') {
      const maker = Object.create(T);
      maker.getQuickReadingMakeCardPolicy = () => ({
        mode: 'normal',
        noteType: '归类',
        colorIndex: T.types['归类'].colorIndex
      });
      maker.makeCard(containerWrapped, false, false, {
        noteType: '归类',
        undoGrouping: false,
        requireSynchronous: true,
        deferFinalIndexSync: true,
        silent: true
      });
      need(!!T.findFieldObjectByNormalizedName(containerWrapped, '包含'), 'research-atoms-cls-header-maintain-failed');
      return;
    }
    const fieldSource = MNNote.new(headerSpec.fieldSourceId, false);
    need(fieldSource && typeof fieldSource.clone === 'function', 'research-atoms-header-source-unavailable');
    const copy = fieldSource.clone(false);
    need(copy && copy.noteId && copy.noteId !== fieldSource.noteId && copy.noteId !== containerWrapped.noteId, 'research-atoms-header-clone-failed');
    const retained = T.resolveClonedCommentIndicesBySourceIndices(fieldSource, headerSpec.rawIndices, copy);
    need(Array.isArray(retained) && retained.length === 1 && retained[0] >= 0, 'research-atoms-header-retain-failed');
    const removeIndices = Array.from({ length: copy.comments.length }, (_, i) => i).filter(i => i !== retained[0]).reverse();
    copy.removeCommentsByIndexArr(removeIndices);
    copy.title = '';
    copy.mergeInto(containerWrapped);
    need(!!T.findFieldObjectByNormalizedName(containerWrapped, headerSpec.fieldName), 'research-atoms-header-merge-failed');
  }

  function createEmptyShell(studySetId, parentNote, role, title, onAllocated) {
    const db = Database.sharedInstance();
    need(db && typeof db.createNoteWithTitleTopicid === 'function', 'research-atoms-create-api-unavailable');
    // changeTitle on 定义 cards always prepends '; ' to noteTitleParts.content, so avoid pre-seeding '; ' before makeCard.
    const initialTitle = role === '定义'
      ? normalizeSpaces(title.replace(/^(【[^】]+】)\s*;\s*/, '$1'))
      : title;
    const raw = db.createNoteWithTitleTopicid(initialTitle, studySetId);
    need(raw && raw.noteId, 'research-atoms-create-returned-empty');
    const noteId = String(raw.noteId);
    onAllocated(noteId);
    const wrapped = MNNote.new(MNUtil.getNoteById(noteId, false) || raw, false);
    need(wrapped, 'research-atoms-wrap-created-failed');
    if (!wrapped.note) wrapped.note = raw;
    const spec = T.types[role];
    raw.colorIndex = spec.colorIndex;
    wrapped.colorIndex = spec.colorIndex;
    parentNote.addChild(wrapped);

    const maker = Object.create(T);
    maker.getQuickReadingMakeCardPolicy = () => ({
      mode: 'normal',
      noteType: role,
      colorIndex: spec.colorIndex
    });
    const made = maker.makeCard(wrapped, false, false, {
      noteType: role,
      undoGrouping: false,
      requireSynchronous: true,
      deferFinalIndexSync: true,
      silent: true
    });
    const finalWrapped = made && made.noteId ? made : wrapped;
    const finalId = String(finalWrapped.noteId || noteId);
    if (finalId !== noteId) onAllocated(finalId);
    need(typeof T.setNewImportedCardWidth === 'function', 'research-atoms-width-helper-missing');
    T.setNewImportedCardWidth(finalWrapped);
    const finalRaw = MNUtil.getNoteById(finalId, false) || finalWrapped.note || raw;
    const actualParentId = finalRaw && finalRaw.parentNote ? String(finalRaw.parentNote.noteId || '') : '';
    need(actualParentId === String(parentNote.noteId), 'research-atoms-parent-attach-failed');
    const actualTitle = canonicalTitle(finalWrapped.noteTitle || finalWrapped.title || (finalRaw && finalRaw.noteTitle));
    need(
      actualTitle === canonicalTitle(title),
      'research-atoms-post-makecard-title-mismatch:' + actualTitle
    );
    return finalId;
  }

  function createChildClassification(studySetId, anchorWrapped, anchorCardType, classificationTitle, role, options = {}) {
    const parentFieldName = anchorCardType === '归类' ? '包含' : '相关链接';
    const parentHasRelations = T && typeof T.findFieldObjectByNormalizedName === 'function'
      ? !!T.findFieldObjectByNormalizedName(anchorWrapped, parentFieldName)
      : true;
    if (options.isOfficialProjectRoot || anchorCardType === '命题' || anchorCardType === '定义') {
      if (T && typeof T.createClassificationNoteAsChildNote === 'function') {
        const baseContent = classificationTitle.replace(/^“|”\s*相关.*$/g, '').trim();
        const created = T.createClassificationNoteAsChildNote(anchorWrapped, baseContent, role, false, false);
        need(created && created.noteId, 'research-atoms-create-classification-failed');
        options.onAllocated(String(created.noteId));
        if (parentHasRelations) {
          if (typeof T.linkParentNote === 'function') T.linkParentNote(created);
        } else if (typeof T.upsertNoteNativeLinkInField === 'function') {
          T.upsertNoteNativeLinkInField(created, anchorWrapped, '所属');
        }
        if (typeof T.setNewImportedCardWidth === 'function') {
          try { T.setNewImportedCardWidth(created); } catch (_) {}
        }
        return String(created.noteId);
      }
    }
    const createdId = createEmptyShell(studySetId, anchorWrapped, '归类', classificationTitle, options.onAllocated);
    if (parentHasRelations && T && typeof T.linkParentNote === 'function') {
      try { T.linkParentNote(getWrapped(createdId)); } catch (_) {}
    }
    return createdId;
  }

  function detectAnchorCardType(anchorWrapped, anchorIsCls) {
    if (anchorIsCls) return '归类';
    const byTpl = (T && typeof T.getNoteType === 'function' ? T.getNoteType(anchorWrapped, true, false) : '') || '';
    if (byTpl) return byTpl;
    const t = canonicalTitle(anchorWrapped && (anchorWrapped.noteTitle || anchorWrapped.title));
    const m = t.match(/^【(定义|命题|例子|反例|思想方法|问题)\s*(?:>>|：|:)\s*[^】]+】/);
    return m ? m[1] : '';
  }

  function prefixGroupKey(role, prefix, anchorScope) {
    const base = role + '\u0000' + canonicalTitle(prefix);
    return anchorScope ? (anchorScope + '\u0000' + base) : base;
  }

  function preview(owner, input, options = {}) {
    const plan = validate(input), ctx = context(owner);
    const projectsInfo = getRegisteredProjectsInfo(owner, ctx.studySetId);
    const isPerItemOnly = options.targetMode === 'perItemTargets' && plan.items.every(it => !!it.targetNoteId);
    const needsFallbackAnchor = plan.items.some(it => !it.targetNoteId);
    const explicitTarget = isPerItemOnly ? '' : text(options.targetNoteId || plan.targetNoteId).trim();
    let fallbackCandidate = null;
    if (needsFallbackAnchor || explicitTarget) {
      if (explicitTarget) {
        const res = resolveCardIdentity(owner, explicitTarget, 'previewTarget');
        const regProj = projectsInfo.byAnchorId.get(res.resolvedId) || null;
        fallbackCandidate = {
          mode: options.targetMode || (plan.targetNoteId ? 'planTarget' : 'explicit'),
          noteId: res.resolvedId,
          title: res.title,
          projectTitle: (regProj && regProj.title) || ''
        };
      } else {
        const candidates = resolveAnchorCandidates(owner, '');
        if (candidates.selected) {
          const regProj = projectsInfo.byAnchorId.get(candidates.selected.noteId) || null;
          fallbackCandidate = Object.assign({}, candidates.selected, {
            projectTitle: candidates.selected.projectTitle || (regProj && regProj.title) || ''
          });
        } else if (candidates.activeProject) {
          fallbackCandidate = candidates.activeProject;
        } else {
          atomsFail('research-atoms-no-target', 'preview', '请先在脑图中选中一张目标卡片，或在课题研究中开始课题后再导入。');
        }
      }
    }

    const anchorMap = new Map();
    const anchorList = [];
    let roleFallbackOccurred = false;
    const itemAnchorIds = plan.items.map(item => {
      const reqId = item.targetNoteId || (fallbackCandidate && fallbackCandidate.noteId) || '';
      need(reqId, 'research-atoms-no-target');
      let aRes = resolveCardIdentity(owner, reqId, 'previewAnchor');
      let effectiveMode = item.targetNoteId ? 'itemTarget' : (fallbackCandidate ? fallbackCandidate.mode : 'explicit');
      let effectiveProjTitle = (!item.targetNoteId && fallbackCandidate && fallbackCandidate.projectTitle) || '';
      let forcedProjectAnchor = false;

      if (!item.targetNoteId && isClassificationNote(aRes.wrapped)) {
        const baseSubtype = parseClassificationSubtype(aRes.wrapped);
        if (baseSubtype && baseSubtype !== item.role) {
          const fb = resolveRoleFallbackAnchor(owner, aRes, item.role, ctx.studySetId, projectsInfo);
          if (fb && fb.res && fb.res.resolvedId !== aRes.resolvedId) {
            aRes = fb.res;
            effectiveMode = fb.targetMode;
            effectiveProjTitle = fb.projectTitle || effectiveProjTitle;
            forcedProjectAnchor = !!fb.isProjectAnchor;
            roleFallbackOccurred = true;
          }
        }
      }

      if (!anchorMap.has(aRes.resolvedId)) {
        const aWrapped = aRes.wrapped;
        const aIsCls = isClassificationNote(aWrapped);
        const aClsSubtype = aIsCls ? parseClassificationSubtype(aWrapped) : '';
        const aCardType = detectAnchorCardType(aWrapped, aIsCls);
        const regProj = projectsInfo.byAnchorId.get(aRes.resolvedId) || null;
        const isProjectAnchor = !!(
          forcedProjectAnchor
          || effectiveMode === 'activeProject'
          || effectiveMode === 'projectAnchor'
          || effectiveMode === 'roleFallbackProject'
          || regProj
        );
        const aInfo = {
          id: aRes.resolvedId,
          title: aRes.title,
          projectTitle: effectiveProjTitle || (regProj && regProj.title) || '',
          targetMode: effectiveMode,
          isProjectAnchor,
          cardType: aCardType || '普通卡片',
          rawCardType: aCardType,
          isClassification: aIsCls,
          classificationSubtype: aClsSubtype,
          topicName: extractAnchorTopicName(aWrapped),
          wrapped: aWrapped
        };
        anchorMap.set(aRes.resolvedId, aInfo);
        anchorList.push(aInfo);
      }
      return aRes.resolvedId;
    });

    const multiAnchor = anchorList.length > 1;
    const primaryAnchor = (fallbackCandidate && anchorMap.get(fallbackCandidate.noteId)) || anchorList[0];

    const neededRoles = ROLE_ORDER.filter(r => plan.items.some(item => item.role === r));
    const templateSpecs = {};
    for (const role of neededRoles) {
      templateSpecs[role] = assertTemplateSpecAvailable(role);
    }

    const touchedIds = new Set(anchorList.map(a => a.id));
    const roleContainers = {};
    const roleRoutes = {};
    const prefixRoutes = {};
    const prefixRouteList = [];
    const classificationNodes = [];
    const clsNodeMap = new Map();
    const headerTargets = new Map();

    // Group items by (anchorId, role, prefix) while preserving optional multi-level parentPrefixes chains
    const groupsByAnchorRole = new Map();
    const groupMap = new Map();
    plan.items.forEach((item, idx) => {
      const anchorId = itemAnchorIds[idx];
      const scopePrefix = multiAnchor ? anchorId : '';
      const key = prefixGroupKey(item.role, item.prefix, scopePrefix);
      const arKey = anchorId + '\u0000' + item.role;
      if (!groupsByAnchorRole.has(arKey)) groupsByAnchorRole.set(arKey, []);
      let g = groupMap.get(key);
      if (!g) {
        const ancestors = Array.isArray(item.parentPrefixes) ? [...item.parentPrefixes] : [];
        g = {
          key,
          anchorId,
          scopePrefix,
          role: item.role,
          prefix: item.prefix,
          parentPrefixes: ancestors,
          chain: [...ancestors, item.prefix],
          classificationTitle: normalizeSpaces('“' + item.prefix + '”相关' + item.role),
          count: 0
        };
        groupMap.set(key, g);
        groupsByAnchorRole.get(arKey).push(g);
      }
      g.count += 1;
    });

    for (const aInfo of anchorList) {
      const anchorWrapped = aInfo.wrapped;
      const anchorIsCls = aInfo.isClassification;
      const anchorClsSubtype = aInfo.classificationSubtype;
      const anchorCardType = aInfo.rawCardType;
      const anchorTopicName = aInfo.topicName;
      const scopePrefix = multiAnchor ? aInfo.id : '';

      for (const role of neededRoles) {
        const arGroups = groupsByAnchorRole.get(aInfo.id + '\u0000' + role);
        if (!arGroups || arGroups.length === 0) continue;

        const rcKey = multiAnchor ? (aInfo.id + '\u0000' + role) : role;
        let rc;
        if (anchorIsCls) {
          rc = {
            key: rcKey,
            anchorId: aInfo.id,
            role,
            mode: 'anchorClassification',
            containerId: aInfo.id,
            containerTitle: canonicalTitle(aInfo.title) || ('（当前归类卡 ' + aInfo.id + '）'),
            containerTopic: anchorTopicName,
            containerSubtype: anchorClsSubtype,
            isRequiredKnowledge: isRequiredKnowledgeClassification(anchorWrapped),
            willCreateContainer: false
          };
        } else if (!aInfo.isProjectAnchor && anchorCardType === '定义') {
          rc = {
            key: rcKey,
            anchorId: aInfo.id,
            role,
            mode: 'anchorDefinition',
            containerId: aInfo.id,
            containerTitle: canonicalTitle(aInfo.title) || ('（定义卡 ' + aInfo.id + '）'),
            containerTopic: '',
            containerSubtype: '',
            isRequiredKnowledge: false,
            willCreateContainer: false
          };
        } else if (!aInfo.isProjectAnchor && anchorCardType === '命题') {
          const existingReq = findRequiredKnowledgeChildClassification(anchorWrapped, role, ctx.studySetId);
          if (existingReq && existingReq.noteId) {
            const cid = text(existingReq.noteId).trim();
            touchedIds.add(cid);
            rc = {
              key: rcKey,
              anchorId: aInfo.id,
              role,
              mode: 'reuseRoleContainer',
              containerId: cid,
              containerTitle: canonicalTitle(existingReq.noteTitle || existingReq.title),
              containerTopic: parseClassificationTopic(existingReq) || '所需知识',
              containerSubtype: role,
              isRequiredKnowledge: true,
              willCreateContainer: false
            };
          } else {
            const clsTitle = normalizeSpaces('“所需知识”相关' + role);
            rc = {
              key: rcKey,
              anchorId: aInfo.id,
              role,
              mode: 'createRoleContainer',
              containerId: null,
              containerTitle: clsTitle,
              containerTopic: '所需知识',
              containerSubtype: role,
              isRequiredKnowledge: true,
              willCreateContainer: true
            };
          }
        } else {
          const baseTopic = anchorTopicName || normalizeSpaces(aInfo.projectTitle || '');
          if (!baseTopic) {
            atomsFail('research-atoms-anchor-title-empty', 'preview', '目标锚点卡片标题为空，无法自动生成子归类标题，请先填写标题或直接选中目标归类卡。', {
              anchorId: aInfo.id
            });
          }
          const existingRoleCls = aInfo.isProjectAnchor
            ? findProjectOfficialClassification(anchorWrapped, anchorCardType, role, [baseTopic, aInfo.projectTitle], ctx.studySetId)
            : findChildClassificationByTopics(anchorWrapped, role, [baseTopic, aInfo.projectTitle], ctx.studySetId);
          if (existingRoleCls && existingRoleCls.noteId) {
            const cid = text(existingRoleCls.noteId).trim();
            touchedIds.add(cid);
            const relField = anchorCardType === '归类' ? '包含' : '相关链接';
            const anchorMissingHeader = T && typeof T.findFieldObjectByNormalizedName === 'function'
              && !T.findFieldObjectByNormalizedName(anchorWrapped, relField);
            const clsMissingParentLink = T && typeof T.hasNoteLinkInField === 'function'
              && existingRoleCls.parentNote && text(existingRoleCls.parentNote.noteId).trim() === aInfo.id
              && !T.hasNoteLinkInField(existingRoleCls, '所属', aInfo.id);
            const needsLinkRepair = !!(aInfo.isProjectAnchor && (anchorMissingHeader || clsMissingParentLink));
            if (needsLinkRepair) {
              headerTargets.set(aInfo.id, {
                wrapped: anchorWrapped,
                cardType: anchorCardType,
                forceOfficialProjectHeader: !!aInfo.isProjectAnchor
              });
            }
            rc = {
              key: rcKey,
              anchorId: aInfo.id,
              role,
              mode: 'reuseRoleContainer',
              containerId: cid,
              containerTitle: canonicalTitle(existingRoleCls.noteTitle || existingRoleCls.title),
              containerTopic: parseClassificationTopic(existingRoleCls) || baseTopic,
              containerSubtype: role,
              isRequiredKnowledge: false,
              isProjectOfficial: !!aInfo.isProjectAnchor,
              repairParentLink: needsLinkRepair,
              willCreateContainer: false
            };
          } else {
            const clsTitle = normalizeSpaces('“' + baseTopic + '”相关' + role);
            rc = {
              key: rcKey,
              anchorId: aInfo.id,
              role,
              mode: 'createRoleContainer',
              containerId: null,
              containerTitle: clsTitle,
              containerTopic: baseTopic,
              containerSubtype: role,
              isRequiredKnowledge: false,
              isProjectOfficial: !!aInfo.isProjectAnchor,
              willCreateContainer: true
            };
            headerTargets.set(aInfo.id, {
              wrapped: anchorWrapped,
              cardType: anchorCardType,
              forceOfficialProjectHeader: !!aInfo.isProjectAnchor
            });
          }
        }
        roleContainers[rcKey] = rc;

        let roleNewPrefixCls = 0;
        let roleReusePrefixCls = 0;
        let roleDirectItems = 0;
        const sameRoleAnchorTopic = (rc.containerSubtype === role && !rc.isRequiredKnowledge)
          ? canonicalTitle(rc.containerTopic)
          : '';

        for (const g of arGroups) {
          const normChain = g.chain.map(canonicalTitle);
          let effectiveChain;
          if (g.chain.length === 1 && rc.containerSubtype === role && rc.isRequiredKnowledge && isRequiredKnowledgeTopic(g.prefix)) {
            effectiveChain = [];
          } else if (sameRoleAnchorTopic && normChain.includes(sameRoleAnchorTopic)) {
            const hitIdx = normChain.indexOf(sameRoleAnchorTopic);
            effectiveChain = g.chain.slice(hitIdx + 1);
          } else {
            effectiveChain = g.chain;
          }

          let pr;
          if (effectiveChain.length === 0) {
            roleDirectItems += g.count;
            pr = {
              key: g.key,
              anchorId: aInfo.id,
              rcKey,
              role,
              prefix: g.prefix,
              parentPrefixes: [],
              count: g.count,
              mode: rc.containerId ? 'directExistingContainer' : 'directCreatedRoleContainer',
              parentId: rc.containerId,
              classificationTitle: rc.containerTitle,
              willCreateClassification: false
            };
          } else {
            for (let d = 0; d < effectiveChain.length; d += 1) {
              const topic = effectiveChain[d];
              const nodeKey = prefixGroupKey(role, topic, scopePrefix);
              const parentNodeKey = d === 0 ? null : prefixGroupKey(role, effectiveChain[d - 1], scopePrefix);
              if (clsNodeMap.has(nodeKey)) continue;

              const parentDbId = d === 0
                ? rc.containerId
                : (clsNodeMap.get(parentNodeKey) && clsNodeMap.get(parentNodeKey).existingId || null);
              const parentIsDefAnchor = d === 0 && rc.mode === 'anchorDefinition';
              let node;
              if (parentDbId) {
                const parentWrapped = anchorMap.has(parentDbId) ? anchorMap.get(parentDbId).wrapped : getWrapped(parentDbId);
                const existingCls = findChildClassificationByTopics(parentWrapped, role, [topic], ctx.studySetId);
                if (existingCls && existingCls.noteId) {
                  const eid = text(existingCls.noteId).trim();
                  touchedIds.add(eid);
                  roleReusePrefixCls += 1;
                  node = {
                    key: nodeKey,
                    anchorId: aInfo.id,
                    rcKey,
                    role,
                    topic,
                    parentNodeKey,
                    parentCardType: parentIsDefAnchor ? '定义' : '归类',
                    existingId: eid,
                    classificationTitle: canonicalTitle(existingCls.noteTitle || existingCls.title),
                    willCreate: false,
                    depth: d + 1
                  };
                } else {
                  roleNewPrefixCls += 1;
                  if (!parentIsDefAnchor) {
                    headerTargets.set(parentDbId, {
                      wrapped: parentWrapped,
                      cardType: anchorMap.has(parentDbId) ? (anchorMap.get(parentDbId).rawCardType || '归类') : '归类'
                    });
                  }
                  node = {
                    key: nodeKey,
                    anchorId: aInfo.id,
                    rcKey,
                    role,
                    topic,
                    parentNodeKey,
                    parentCardType: parentIsDefAnchor ? '定义' : '归类',
                    existingId: null,
                    classificationTitle: normalizeSpaces('“' + topic + '”相关' + role),
                    willCreate: true,
                    depth: d + 1
                  };
                }
              } else {
                roleNewPrefixCls += 1;
                node = {
                  key: nodeKey,
                  anchorId: aInfo.id,
                  rcKey,
                  role,
                  topic,
                  parentNodeKey,
                  parentCardType: '归类',
                  existingId: null,
                  classificationTitle: normalizeSpaces('“' + topic + '”相关' + role),
                  willCreate: true,
                  depth: d + 1
                };
              }
              clsNodeMap.set(nodeKey, node);
              classificationNodes.push(node);
            }

            const leafClsNode = clsNodeMap.get(prefixGroupKey(role, g.prefix, scopePrefix));
            pr = {
              key: g.key,
              anchorId: aInfo.id,
              rcKey,
              role,
              prefix: g.prefix,
              parentPrefixes: effectiveChain.slice(0, -1),
              count: g.count,
              mode: leafClsNode.existingId ? 'reusePrefixClassification' : 'createPrefixClassification',
              parentId: leafClsNode.existingId || null,
              classificationTitle: leafClsNode.classificationTitle,
              willCreateClassification: leafClsNode.willCreate
            };
          }
          prefixRoutes[g.key] = pr;
          prefixRouteList.push(pr);
        }

        const prevRR = roleRoutes[role];
        if (!prevRR) {
          roleRoutes[role] = {
            role,
            containerMode: rc.mode,
            containerId: rc.containerId,
            containerTitle: rc.containerTitle,
            willCreateContainer: rc.willCreateContainer,
            prefixGroupCount: arGroups.length,
            createPrefixClassifications: roleNewPrefixCls,
            reusePrefixClassifications: roleReusePrefixCls,
            directContainerItems: roleDirectItems,
            multiAnchorCount: 1
          };
        } else {
          prevRR.prefixGroupCount += arGroups.length;
          prevRR.createPrefixClassifications += roleNewPrefixCls;
          prevRR.reusePrefixClassifications += roleReusePrefixCls;
          prevRR.directContainerItems += roleDirectItems;
          prevRR.multiAnchorCount += 1;
        }
      }
    }

    const newContainerCount = Object.values(roleContainers).filter(rc => rc.willCreateContainer).length;
    const newPrefixClsCount = classificationNodes.filter(n => n.willCreate).length;
    const totalNewClassifications = newContainerCount + newPrefixClsCount;

    const headerSpecs = [];
    if (totalNewClassifications > 0 || headerTargets.size > 0) {
      templateSpecs['归类'] = assertTemplateSpecAvailable('归类');
      for (const target of headerTargets.values()) {
        const spec = prepareContainerFieldHeaderIfNeeded(target.wrapped, target.cardType, {
          forceOfficialProjectHeader: !!target.forceOfficialProjectHeader
        });
        if (spec) headerSpecs.push(spec);
      }
    }

    const plannedTitlesPerParent = new Map();
    const itemActions = plan.items.map((item, idx) => {
      const anchorId = itemAnchorIds[idx];
      const scopePrefix = multiAnchor ? anchorId : '';
      const pkey = prefixGroupKey(item.role, item.prefix, scopePrefix);
      const pr = prefixRoutes[pkey];
      const parentKey = pr.parentId || ('NEW_CLS:' + pkey);
      const batchSeen = plannedTitlesPerParent.get(parentKey) || new Set();
      const normTitle = canonicalTitle(item.renderedTitle);
      need(!batchSeen.has(normTitle), 'research-atoms-duplicate-title-in-batch:' + item.renderedTitle);
      batchSeen.add(normTitle);
      plannedTitlesPerParent.set(parentKey, batchSeen);

      let existingCardId = null;
      if (pr.parentId) {
        const parentWrapped = anchorMap.has(pr.parentId) ? anchorMap.get(pr.parentId).wrapped : getWrapped(pr.parentId);
        existingCardId = findReusableChild(parentWrapped, item.renderedTitle, item.role, ctx.studySetId);
        if (existingCardId) touchedIds.add(existingCardId);
      }
      return {
        slotId: item.slotId,
        anchorId,
        role: item.role,
        prefix: item.prefix,
        ...(Array.isArray(item.parentPrefixes) && item.parentPrefixes.length > 0 ? { parentPrefixes: [...item.parentPrefixes] } : {}),
        prefixKey: pkey,
        classificationTitle: pr.classificationTitle,
        title: item.renderedTitle,
        action: existingCardId ? 'reuse' : 'create',
        existingCardId: existingCardId || null
      };
    });

    const pinExistingCards = {};
    const pinIdMap = {};
    if (plan.pinPlan) {
      for (const pItem of plan.pinPlan.items) {
        if (pItem.type === 'card' && !String(pItem.cardRef).startsWith('$slot:')) {
          const pRes = resolveCardIdentity(owner, pItem.cardRef, 'pinPlan.item:' + pItem.itemId, { allowSameStudySetReference: true });
          pinIdMap[pItem.cardRef] = pRes.resolvedId;
          pinExistingCards[pRes.resolvedId] = { id: pRes.resolvedId, title: pRes.title };
        }
      }
    }

    const before = captureSubset(owner, touchedIds);
    const createCount = itemActions.filter(x => x.action === 'create').length;
    const reuseCount = itemActions.filter(x => x.action === 'reuse').length;
    const reuseClsCount = classificationNodes.filter(n => !n.willCreate).length;
    const pinCount = plan.pinPlan ? plan.pinPlan.items.length : 0;

    const prepared = {
      schema: 'mnkb.research-atoms-preview.v1',
      requestId: plan.requestId,
      planHash: digest(plan),
      epoch: epoch(owner),
      context: ctx,
      anchor: {
        id: primaryAnchor.id,
        title: primaryAnchor.title,
        projectTitle: primaryAnchor.projectTitle || '',
        targetMode: multiAnchor ? 'multiTarget' : primaryAnchor.targetMode,
        cardType: primaryAnchor.cardType,
        isClassification: primaryAnchor.isClassification,
        classificationSubtype: primaryAnchor.classificationSubtype
      },
      anchors: anchorList.map(a => ({
        id: a.id,
        title: a.title,
        projectTitle: a.projectTitle || '',
        targetMode: a.targetMode,
        isProjectAnchor: !!a.isProjectAnchor,
        cardType: a.cardType,
        rawCardType: a.rawCardType || ''
      })),
      multiAnchor,
      roleFallbackOccurred,
      headerSpecs,
      roleContainers,
      roleRoutes,
      prefixRoutes,
      prefixRouteList,
      classificationNodes,
      itemActions,
      templateSpecs,
      before,
      ...(plan.pinPlan ? { pinExistingCards, pinIdMap } : {}),
      counts: {
        totalItems: plan.items.length,
        createCards: createCount,
        reuseCards: reuseCount,
        prefixGroups: prefixRouteList.length,
        createClassifications: totalNewClassifications,
        createRoleContainers: newContainerCount,
        createPrefixClassifications: newPrefixClsCount,
        reusePrefixClassifications: reuseClsCount,
        ...(plan.pinPlan ? { pinCount } : {})
      },
      indexSources: plan.indexSources
    };
    logAtoms('INFO', 'preview.ok', '原子卡片导入预检通过', {
      requestId: plan.requestId,
      anchorId: primaryAnchor.id,
      anchorCount: anchorList.length,
      targetMode: prepared.anchor.targetMode,
      counts: prepared.counts
    });
    return prepared;
  }

  function describe(prepared) {
    const anchorList = Array.isArray(prepared.anchors) && prepared.anchors.length > 0 ? prepared.anchors : [prepared.anchor];
    const anchorDisplay = anchorList.length > 1
      ? ('共 ' + anchorList.length + ' 个指定知识库位置（' + anchorList.slice(0, 2).map(a => {
          const t = a.title || a.id;
          return t.length > 26 ? (t.slice(0, 26) + '…') : t;
        }).join('；') + (anchorList.length > 2 ? ' 等' : '') + '）')
      : (prepared.anchor.projectTitle && prepared.anchor.projectTitle !== prepared.anchor.title
          ? (prepared.anchor.projectTitle + '（入口卡：' + (prepared.anchor.title || prepared.anchor.id) + '）')
          : (prepared.anchor.title || prepared.anchor.id));

    const routeLines = ROLE_ORDER
      .filter(r => prepared.roleRoutes && prepared.roleRoutes[r])
      .map(r => {
        const rr = prepared.roleRoutes[r];
        const count = prepared.itemActions.filter(x => x.role === r).length;
        if (rr.multiAnchorCount > 1) {
          return '• ' + r + '（' + count + ' 张 / ' + rr.prefixGroupCount + ' 个叶父归类）→ 分别挂入各自对应知识库卡片下';
        }
        if (rr.containerMode === 'anchorClassification' && rr.directContainerItems === count) {
          return '• ' + r + '（' + count + ' 张）→ 前缀与当前选中归类一致，直接挂入 ' + rr.containerTitle;
        }
        const containerDesc = rr.containerMode === 'anchorClassification'
          ? ('当前归类 ' + rr.containerTitle)
          : (rr.containerMode === 'anchorDefinition'
              ? ('定义卡 ' + rr.containerTitle)
              : ((rr.willCreateContainer ? '新建外层 ' : '复用外层 ') + rr.containerTitle));
        return '• ' + r + '（' + count + ' 张 / ' + rr.prefixGroupCount + ' 个叶父归类）→ 挂于 ' + containerDesc + ' 下';
      });

    const clsLines = (prepared.prefixRouteList || []).slice(0, 4).map((pr, idx) => {
      const tag = pr.willCreateClassification
        ? '[新建归类]'
        : (pr.mode === 'reusePrefixClassification' ? '[复用归类]' : '[直接承载]');
      const chainPrefix = Array.isArray(pr.parentPrefixes) && pr.parentPrefixes.length > 0
        ? (pr.parentPrefixes.map(p => p.length > 22 ? (p.slice(0, 22) + '…') : p).join(' ↳ ') + ' ↳ ')
        : '';
      const rawDesc = chainPrefix + pr.classificationTitle;
      const shortCls = rawDesc.length > 58
        ? (rawDesc.slice(0, 58) + '…')
        : rawDesc;
      return (idx + 1) + '. ' + tag + ' ' + shortCls + '（' + pr.count + ' 张）';
    });
    if ((prepared.prefixRouteList || []).length > 4) {
      clsLines.push('… 共 ' + prepared.prefixRouteList.length + ' 个叶父归类分支');
    }

    return [
      '目标位置：' + anchorDisplay,
      '按类型与层级前缀同步归类（制卡保留原前缀，后续改归类重制卡即可更新前缀）：',
      ...routeLines,
      '归类分支预览：',
      ...clsLines,
      '本次执行：新建原子卡 ' + prepared.counts.createCards + ' 张'
        + (prepared.counts.reuseCards > 0 ? ('，复用原子卡 ' + prepared.counts.reuseCards + ' 张') : '')
        + '；新建归类卡 ' + prepared.counts.createClassifications + ' 张'
        + (prepared.counts.reusePrefixClassifications > 0 ? ('，复用前缀归类 ' + prepared.counts.reusePrefixClassifications + ' 张') : ''),
      ...(prepared.counts.pinCount > 0 ? ['联动钉板：推送 ' + prepared.counts.pinCount + ' 条工作台 Pin 至 MNPinner（含主库既有前置卡与新建原子卡）'] : []),
      '说明：1072 标准宽度 + 真实模板克隆，同步至 ' + (prepared.indexSources.join('、') || '无') + ' 索引，支持 Cmd+Z 整批撤销。'
    ].join('\n');
  }

  function buildAtomsPinExportPayload(plan, slotMap, existingCards, idMap) {
    const pinPlan = plan.pinPlan;
    const folderNodeId = pinPlan.folderNodeId || ('atoms_folder_' + plan.requestId.replace(/[^A-Za-z0-9_]/g, '_'));
    const panelGroups = pinPlan.groups.map((g, idx) => ({
      id: g.id,
      name: g.name,
      parentGroupId: g.parentGroupId || '',
      order: Number.isFinite(g.order) ? g.order : idx
    }));
    const slotSpecs = new Map();
    for (const it of plan.items) slotSpecs.set(it.slotId, { role: it.role, title: it.renderedTitle });

    const pins = pinPlan.items.map(item => {
      const base = {
        itemId: item.itemId,
        type: item.type,
        sourceNodeId: folderNodeId
      };
      if (item.groupId) base.groupId = item.groupId;
      if (item.type === 'card') {
        const isRefSlot = String(item.cardRef).startsWith('$slot:');
        const resolvedId = isRefSlot
          ? slotMap[item.cardRef]
          : ((idMap && idMap[item.cardRef]) || item.cardRef);
        need(resolvedId && !String(resolvedId).startsWith('$slot:'), 'research-atoms-unresolved-pin-slot:' + item.cardRef);
        const spec = isRefSlot ? slotSpecs.get(item.cardRef) : null;
        const cardObj = existingCards && (existingCards[resolvedId] || existingCards[item.cardRef]);
        const cardTitle = spec ? spec.title : ((cardObj && cardObj.title) || '');
        base.noteId = resolvedId;
        base.title = formatPinDisplayTitle(item, cardTitle, spec ? spec.role : '');
      } else if (item.type === 'text') {
        base.title = item.pinTitle ? String(item.pinTitle).trim() : '证明提示';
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

  function deliverAtomsToPinner(plan, pinExportPayload, owner, record, receiptJsonPath) {
    const jsonText = JSON.stringify(pinExportPayload, null, 2);
    let copied = false, attempted = false, broadcasted = false, copyError = '', broadcastError = '';
    const token = 'atoms-pin-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
    const delivery = { requestId: token, copied: false, broadcasted: false, status: 'not-sent' };
    if (!(owner._mnkbPinnerDeliveries instanceof Map)) owner._mnkbPinnerDeliveries = new Map();
    while (owner._mnkbPinnerDeliveries.size >= 8) owner._mnkbPinnerDeliveries.delete(owner._mnkbPinnerDeliveries.keys().next().value);
    const pending = { delivery, sending: true, databaseFolder: MNUtil.dbFolder, packageId: plan.pinPlan.packageId,
      pinCount: pinExportPayload.pins.length, path: receiptJsonPath };
    record.pinnerDelivery = delivery;
    owner._mnkbPinnerDeliveries.set(token, pending);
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
        delivery.copied = true;
        delivery.status = 'unconfirmed';
        // Persist the outgoing attempt before handing it to Pinner so replay cannot send it twice.
        Runtime.writeJSON(receiptJsonPath, record);
        let msg = 'mnpinner?action=importPinJSON&source=clipboard&packageId=' + encodeURIComponent(plan.pinPlan.packageId);
        msg += '&placement=current&requestId=' + encodeURIComponent(token) + '&replyNotificationName=MNKBChapterPinnerReply';
        if (plan.pinPlan.targetNodeId) msg += '&targetNodeId=' + encodeURIComponent(plan.pinPlan.targetNodeId);
        attempted = true;
        MNUtil.postNotification('AddonBroadcast', { message: msg });
        broadcasted = true;
      }
    } catch (err) {
      broadcastError = text(err && err.message || err);
      broadcasted = !['not-sent', 'unconfirmed'].includes(delivery.status);
    } finally {
      pending.sending = false;
    }
    delivery.copied = copied;
    delivery.broadcasted = broadcasted;
    if (!attempted) {
      delivery.status = 'not-sent';
      owner._mnkbPinnerDeliveries.delete(token);
    }
    logAtoms(copied && broadcasted ? 'INFO' : 'WARN', 'deliverToPinner', 'MNPinner 证明工作台投递状态', {
      requestId: plan.requestId,
      packageId: plan.pinPlan.packageId,
      pinCount: Array.isArray(pinExportPayload.pins) ? pinExportPayload.pins.length : 0,
      status: delivery.status,
      copied,
      broadcasted,
      copyError: copyError || undefined,
      broadcastError: broadcastError || undefined
    });
    return delivery;
  }

  function qualifyIndexJob(wrapped, source) {
    if (!wrapped) return { skipped: true, reason: 'note-missing' };
    if (isRequiredKnowledgeClassification(wrapped)) {
      return { skipped: true, reason: 'workflow-classification' };
    }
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
    const plan = validate(input);
    if (!prepared || prepared.planHash !== digest(plan)) {
      atomsFail('research-atoms-preview-required', 'apply', '缺少有效预检结果，请重新导入原子卡片 JSON');
    }
    context(owner, prepared.context);
    if (prepared.epoch !== epoch(owner)) {
      atomsFail('research-atoms-scene-changed', 'apply', '预检后窗口或导入会话已变化，请重新导入');
    }
    if (busy || owner._searchMutationInFlight) {
      atomsFail('research-atoms-busy', 'apply', '当前有其他整理或索引写入任务正在执行，请稍后再试');
    }
    const currentBefore = captureSubset(owner, Object.keys(prepared.before));
    if (!same(currentBefore, prepared.before)) {
      atomsFail('research-atoms-state-changed-after-preview', 'apply', '预检确认期间目标卡片状态已变化，请重新导入');
    }
    for (const [role, spec] of Object.entries(prepared.templateSpecs || {})) {
      need(same(assertTemplateSpecAvailable(role), spec), 'research-atoms-template-changed-after-preview:' + role);
    }

    const path = receiptBasePath(plan, prepared.anchor.id);
    const prior = Runtime.readJSON(path + '.json');
    const baseline = Runtime.readJSON(path + '.before.json');
    if ((prior && (prior.schema !== 'mnkb.research-atoms-receipt.v1' || prior.planHash !== prepared.planHash ||
                  !same(prior.context, prepared.context))) ||
        (baseline && (!baseline.prepared || baseline.prepared.planHash !== prepared.planHash ||
                      !same(baseline.prepared.context, prepared.context)))) {
      atomsFail('research-atoms-receipt-conflict', 'apply', '相同 requestId 已用于另一份导入计划');
    }
    if (prior && prior.status === 'complete') {
      const slots = plan.items.map(item => item.slotId);
      const allReused = (prepared.itemActions || []).every((action, i) =>
        action.existingCardId && action.existingCardId === prior.slotMap[slots[i]]);
      if (allReused && prepared.itemActions.length === slots.length) {
        if (plan.pinPlan && prior.pinExportPayload && prior.pinnerDelivery?.status === 'not-sent') {
          deliverAtomsToPinner(plan, prior.pinExportPayload, owner, prior, path + '.json');
          Runtime.writeJSON(path + '.json', prior);
        }
        return Object.assign(clone(prior), { replayed: true, createdIds: [], createdClassificationIds: [], reusedSlots: slots });
      }
    }
    if (prior && (prior.nativeAttempted || prior.status === 'running' || prior.status === 'complete')) {
      const allocated = (prior.createdIds || []).concat(prior.createdClassificationIds || []);
      const before = baseline && baseline.prepared && baseline.prepared.before;
      if (allocated.some(id => MNUtil.getNoteById(id, false)) || !before ||
          !same(captureSubset(owner, Object.keys(before)), before)) {
        atomsFail('research-atoms-prior-result-requires-inspection', 'apply', '已有导入结果与当前卡片不一致，请核对或原生撤销后再试');
      }
      Runtime.writeJSON(path + '.undone.json', prior);
    }
    const record = {
      schema: 'mnkb.research-atoms-receipt.v1',
      requestId: plan.requestId,
      planHash: prepared.planHash,
      context: prepared.context,
      anchorId: prepared.anchor.id,
      status: 'running',
      nativeAttempted: false,
      requiresUndo: false,
      roleContainerIds: {},
      classificationIds: {},
      createdClassificationIds: [],
      slotMap: {},
      createdIds: [],
      reusedSlots: [],
      index: { status: 'pending', completed: [], skipped: [] }
    };
    const persist = () => Runtime.writeJSON(path + '.json', record);

    busy = true;
    owner._searchMutationInFlight = true;
    const progress = progressReporter();
    const hasPinPlan = !!plan.pinPlan;
    const totalStages = hasPinPlan ? 4 : 3;
    let activeStep = 'init';
    try {
      await progress.stage('阶段 1/' + totalStages + '：核验并保存恢复记录', 5);
      if (!baseline) Runtime.writeJSON(path + '.before.json', { plan, prepared });
      persist();

      const createdClassificationIds = record.createdClassificationIds;
      const createdLeafIds = record.createdIds;
      const reusedSlots = record.reusedSlots;
      const slotMap = record.slotMap;
      function rememberClassification(id) { createdClassificationIds.push(id); persist(); }
      const roleContainerIds = Object.create(null);
      const classificationIds = Object.create(null);
      let ran = false, finished = false, failure = null;

      await progress.stage('阶段 2/' + totalStages + '：创建原子卡片与归类（共 ' + plan.items.length + ' 张）', 25);
      MNUtil.undoGrouping(() => {
        ran = true;
        try {
          context(owner, prepared.context);
          need(prepared.epoch === epoch(owner), 'research-atoms-scene-changed');
          record.nativeAttempted = true;
          persist();

          const anchorById = new Map((prepared.anchors || [prepared.anchor]).map(a => [a.id, a]));
          for (const hs of (prepared.headerSpecs || [])) {
            activeStep = 'containerHeader:' + hs.targetId;
            applyContainerFieldHeader(getWrapped(hs.targetId), hs);
          }

          // 1. Resolve or create outer role containers under each anchor
          for (const [rcKey, rc] of Object.entries(prepared.roleContainers || {})) {
            if (!rc) continue;
            if (rc.containerId) {
              roleContainerIds[rcKey] = rc.containerId;
              if (rc.repairParentLink && T && typeof T.linkParentNote === 'function') {
                try { T.linkParentNote(getWrapped(rc.containerId)); } catch (_) {}
              }
              continue;
            }
            const aInfo = anchorById.get(rc.anchorId || prepared.anchor.id) || prepared.anchor;
            const aWrapped = getWrapped(aInfo.id);
            activeStep = 'createRoleContainer:' + rcKey;
            const existingCls = rc.isRequiredKnowledge
              ? findRequiredKnowledgeChildClassification(aWrapped, rc.role, prepared.context.studySetId)
              : (rc.isProjectOfficial
                  ? findProjectOfficialClassification(
                      aWrapped,
                      aInfo.rawCardType || '',
                      rc.role,
                      [rc.containerTopic, aInfo.projectTitle],
                      prepared.context.studySetId
                    )
                  : findChildClassificationByTopics(
                      aWrapped,
                      rc.role,
                      [rc.containerTopic, aInfo.projectTitle],
                      prepared.context.studySetId
                    ));
            if (existingCls && existingCls.noteId) {
              roleContainerIds[rcKey] = String(existingCls.noteId);
              if (rc.isProjectOfficial && T && typeof T.linkParentNote === 'function') {
                try { T.linkParentNote(existingCls); } catch (_) {}
              }
            } else {
              const clsId = createChildClassification(
                prepared.context.studySetId,
                aWrapped,
                aInfo.rawCardType || aInfo.cardType,
                rc.containerTitle,
                rc.role,
                { isOfficialProjectRoot: !!rc.isProjectOfficial, onAllocated: rememberClassification }
              );
              roleContainerIds[rcKey] = clsId;
            }
          }

          // 2. Resolve or create topological classification hierarchy (mother-object parents -> leaf prefix classifications)
          for (const pr of (prepared.prefixRouteList || [])) {
            if (pr.mode === 'directExistingContainer' && pr.parentId) {
              classificationIds[pr.key] = pr.parentId;
            } else if (pr.mode === 'directCreatedRoleContainer') {
              const containerId = roleContainerIds[pr.rcKey || pr.role];
              need(containerId, 'research-atoms-missing-role-container:' + pr.role);
              classificationIds[pr.key] = containerId;
            }
          }
          for (const node of (prepared.classificationNodes || [])) {
            activeStep = 'prefixClassification:' + node.classificationTitle;
            if (node.existingId) {
              classificationIds[node.key] = node.existingId;
              continue;
            }
            const parentCardId = node.parentNodeKey
              ? classificationIds[node.parentNodeKey]
              : roleContainerIds[node.rcKey || node.role];
            need(parentCardId, 'research-atoms-missing-cls-parent:' + node.classificationTitle);
            const parentWrapped = getWrapped(parentCardId);
            const existingCls = findChildClassificationByTopics(
              parentWrapped,
              node.role,
              [node.topic],
              prepared.context.studySetId
            );
            if (existingCls && existingCls.noteId) {
              classificationIds[node.key] = String(existingCls.noteId);
            } else {
              const createdClsId = node.parentCardType === '定义'
                ? createChildClassification(
                    prepared.context.studySetId,
                    parentWrapped,
                    '定义',
                    node.classificationTitle,
                    node.role,
                    { onAllocated: rememberClassification }
                  )
                : createEmptyShell(
                    prepared.context.studySetId,
                    parentWrapped,
                    '归类',
                    node.classificationTitle,
                    rememberClassification
                  );
              classificationIds[node.key] = createdClsId;
            }
          }

          // 3. Create or idempotently reuse leaf atomic cards under their exact prefix classification
          plan.items.forEach((item, idx) => {
            activeStep = 'item:' + item.slotId;
            const ia = prepared.itemActions && prepared.itemActions[idx];
            const pkey = (ia && ia.prefixKey) || prefixGroupKey(item.role, item.prefix);
            const parentId = classificationIds[pkey];
            need(parentId, 'research-atoms-missing-prefix-parent:' + item.slotId);
            const parentWrapped = getWrapped(parentId);
            const existingId = findReusableChild(parentWrapped, item.renderedTitle, item.role, prepared.context.studySetId);
            if (existingId) {
              slotMap[item.slotId] = existingId;
              reusedSlots.push(item.slotId);
            } else {
              createEmptyShell(prepared.context.studySetId, parentWrapped, item.role, item.renderedTitle, id => {
                createdLeafIds.push(id);
                slotMap[item.slotId] = id;
                persist();
              });
            }
          });

          finished = true;
        } catch (err) {
          failure = err;
        }
      }, prepared.context.studySetId);

      need(ran && finished && !failure, failure ? String(failure.message || failure) : 'research-atoms-undo-group-not-synchronous');

      record.roleContainerIds = Object.assign({}, roleContainerIds);
      record.classificationIds = Object.assign({}, classificationIds);
      record.createdClassificationIds = createdClassificationIds;
      record.slotMap = Object.assign({}, slotMap);
      record.createdIds = createdLeafIds;
      record.reusedSlots = reusedSlots;
      record.status = 'complete';
      persist();

      Application.sharedInstance().refreshAfterDBChanged(prepared.context.studySetId);

      if (plan.indexSources.includes('main') &&
          typeof KnowledgeBaseIndexer !== 'undefined' &&
          KnowledgeBaseIndexer &&
          typeof KnowledgeBaseIndexer.addToIncrementalIndex === 'function') {
        for (const clsId of createdClassificationIds) {
          try {
            const clsWrapped = getWrapped(clsId);
            if (!isRequiredKnowledgeClassification(clsWrapped)) {
              KnowledgeBaseIndexer.addToIncrementalIndex(clsWrapped);
            }
          } catch (_) {}
        }
      }

      activeStep = 'indexRefresh';
      const jobs = [];
      const targetSources = plan.indexSources.includes('main') ? ['main'] : plan.indexSources;
      for (const clsId of createdClassificationIds) {
        for (const source of targetSources) jobs.push({ id: clsId, source });
      }
      for (const id of createdLeafIds) {
        for (const source of targetSources) jobs.push({ id, source });
      }
      record.index.jobs = jobs;
      persist();

      if (jobs.length > 0 && owner && typeof owner.refreshSearchCardIndex === 'function') {
        await progress.stage('阶段 3/' + totalStages + '：正在更新搜索索引 (0/' + jobs.length + ')', 55);
        try {
          for (let ji = 0; ji < jobs.length; ji++) {
            const job = jobs[ji];
            await MNUtil.delay(0.01);
            context(owner, prepared.context);
            need(prepared.epoch === epoch(owner), 'research-atoms-scene-changed');
            const wrappedForIndex = getWrapped(job.id);
            const qualification = qualifyIndexJob(wrappedForIndex, job.source);
            if (qualification.skipped) {
              record.index.skipped.push({ id: job.id, source: job.source, reason: qualification.reason });
              persist();
              await progress.stage('阶段 3/' + totalStages + '：正在更新搜索索引 (' + (ji + 1) + '/' + jobs.length + ')', 55 + Math.floor(30 * (ji + 1) / jobs.length));
              continue;
            }
            const res = await owner.refreshSearchCardIndex(job.id, {
              indexSource: job.source,
              allowCardMutation: false,
              showErrorHUD: false,
              showSuccessHUD: false,
              expectedDbFolder: prepared.context.databaseFolder,
              expectedNotebookId: prepared.context.studySetId,
              reason: 'organization.researchAtoms'
            });
            if (res && (res.skipped === true || res.error === '无法为该卡片构建索引条目')) {
              record.index.skipped.push({ id: job.id, source: job.source, reason: text(res.reason || 'unindexable-card') });
              persist();
              await progress.stage('阶段 3/' + totalStages + '：正在更新搜索索引 (' + (ji + 1) + '/' + jobs.length + ')', 55 + Math.floor(30 * (ji + 1) / jobs.length));
              continue;
            }
            need(res && res.success === true, 'research-atoms-index-refresh-failed:' + job.id);
            record.index.completed.push(job);
            persist();
            await progress.stage('阶段 3/' + totalStages + '：正在更新搜索索引 (' + (ji + 1) + '/' + jobs.length + ')', 55 + Math.floor(30 * (ji + 1) / jobs.length));
          }
          record.index.status = 'complete';
        } catch (indexError) {
          record.index.status = 'failed';
          record.index.error = String(indexError && indexError.message || indexError);
          logAtoms('WARN', 'apply.indexWarning', '原子卡片已创建，增量索引刷新有警告', {
            requestId: plan.requestId,
            error: record.index.error
          });
        }
      } else {
        await progress.stage('阶段 3/' + totalStages + '：无需新增索引条目', 80);
        record.index.status = 'complete';
      }
      if (hasPinPlan) {
        activeStep = 'deliverToPinner';
        await progress.stage('阶段 4/4：发送至 MNPinner，等待导入确认', 92);
        context(owner, prepared.context);
        const pinExportPayload = buildAtomsPinExportPayload(plan, slotMap, prepared.pinExistingCards || {}, prepared.pinIdMap || {});
        record.pinExportPayload = pinExportPayload;
        Runtime.writeJSON(path + '.pinner.json', pinExportPayload);
        record.pinnerDelivery = deliverAtomsToPinner(plan, pinExportPayload, owner, record, path + '.json');
      }
      persist();
      await progress.close();

      const deliveryLabels = { 'not-sent': '未发出', unconfirmed: '尚无导入回执', received: '已接收，等待导入回执',
        complete: '已确认导入', failed: '导入失败', cancelled: '已取消导入' };
      const summaryMsg = '已导入原子卡片：新建 ' + createdLeafIds.length + ' 张'
        + (reusedSlots.length > 0 ? ('，复用 ' + reusedSlots.length + ' 张') : '')
        + (createdClassificationIds.length > 0 ? ('（新建归类 ' + createdClassificationIds.length + ' 张）') : '')
        + (plan.pinPlan ? ('，' + plan.pinPlan.items.length + ' 条 Pin ' + deliveryLabels[record.pinnerDelivery.status]) : '');
      try {
        if (typeof Application !== 'undefined' && Application && typeof Application.sharedInstance === 'function') {
          Application.sharedInstance().showHUD(summaryMsg, owner.window, 2.2);
        } else if (typeof MNUtil !== 'undefined' && MNUtil && typeof MNUtil.showHUD === 'function') {
          MNUtil.showHUD(summaryMsg, 2.2);
        }
      } catch (_) {}

      logAtoms('INFO', 'apply.complete', summaryMsg, {
        requestId: plan.requestId,
        anchorId: prepared.anchor.id,
        createdLeafCount: createdLeafIds.length,
        reusedCount: reusedSlots.length,
        createdClassificationCount: createdClassificationIds.length
      });
      return clone(record);
    } catch (error) {
      record.status = 'failed';
      record.failedAtStep = activeStep;
      record.error = String(error && error.message || error);
      record.requiresUndo = !!record.nativeAttempted;
      try { persist(); } catch (_) {}
      logAtoms('ERROR', 'apply.failed', record.error, {
        requestId: plan.requestId,
        failedAtStep: activeStep,
        requiresUndo: record.requiresUndo
      });
      throw error;
    } finally {
      busy = false;
      owner._searchMutationInFlight = false;
      await progress.close();
    }
  }

  function buildProjectCardsIndexData(owner, options = {}) {
    const ctx = context(owner);
    const projectsInfo = getRegisteredProjectsInfo(owner, ctx.studySetId);
    const reqProjectId = text(options.projectId).trim();
    const reqAnchorId = text(options.anchorNoteId || options.targetNoteId || options.noteId).trim();

    let regProject = null;
    let anchorId = '';
    if (reqProjectId && projectsInfo.byProjectId.has(reqProjectId)) {
      regProject = projectsInfo.byProjectId.get(reqProjectId);
      anchorId = regProject.anchorNoteId;
    }
    if (!anchorId && reqAnchorId) {
      const res = resolveCardIdentity(owner, reqAnchorId, 'exportProjectIndex');
      anchorId = res.resolvedId;
      regProject = projectsInfo.byAnchorId.get(anchorId) || null;
    }
    if (!anchorId && reqProjectId) {
      const res = resolveCardIdentity(owner, reqProjectId, 'exportProjectIndex');
      anchorId = res.resolvedId;
      regProject = projectsInfo.byAnchorId.get(anchorId) || null;
    }
    if (!anchorId && projectsInfo.active && projectsInfo.active.noteId) {
      anchorId = projectsInfo.active.noteId;
      regProject = projectsInfo.byAnchorId.get(anchorId) || null;
    }
    if (!anchorId) {
      const selId = detectSelectedNoteId(owner, ctx.studySetId);
      if (selId && selId !== '__MULTI__') {
        const res = resolveCardIdentity(owner, selId, 'exportProjectIndexSelected');
        anchorId = res.resolvedId;
        regProject = projectsInfo.byAnchorId.get(anchorId) || null;
      }
    }
    if (!anchorId) {
      atomsFail('research-project-index-no-target', 'exportProjectIndex', '请先指定或开始课题，或在脑图中选中课题入口卡片后再导出索引。');
    }

    const anchorRes = resolveCardIdentity(owner, anchorId, 'exportProjectAnchor');
    const anchorWrapped = anchorRes.wrapped;
    const anchorIsCls = isClassificationNote(anchorWrapped);
    const anchorCardType = detectAnchorCardType(anchorWrapped, anchorIsCls);
    const anchorTopic = extractAnchorTopicName(anchorWrapped);
    const projectTitle = (regProject && regProject.title) || anchorRes.title || anchorTopic || anchorId;
    const isActive = !!(projectsInfo.active && projectsInfo.active.noteId === anchorRes.resolvedId);

    const officialClassifications = {};
    const extraRoots = [];
    const directChildIds = new Set(
      Array.from((anchorRes.raw && anchorRes.raw.childNotes) || [])
        .map(c => text(c && c.noteId).trim())
        .filter(Boolean)
    );

    for (const role of ROLE_ORDER) {
      const clsWrapped = findProjectOfficialClassification(
        anchorWrapped,
        anchorCardType,
        role,
        [anchorTopic, projectTitle],
        ctx.studySetId
      );
      if (clsWrapped && clsWrapped.noteId) {
        const cid = text(clsWrapped.noteId).trim();
        officialClassifications[role] = {
          id: cid,
          title: canonicalTitle(clsWrapped.noteTitle || clsWrapped.title)
        };
        if (!directChildIds.has(cid)) {
          const rawCls = MNUtil.getNoteById(cid, false) || clsWrapped.note || clsWrapped;
          extraRoots.push({ raw: rawCls, logicalParentId: anchorRes.resolvedId, depth: 1 });
        }
      } else {
        officialClassifications[role] = null;
      }
    }

    const relField = anchorCardType === '归类' ? '包含' : '相关链接';
    for (const linkedId of extractLinkedIdsFromField(anchorWrapped, relField)) {
      if (directChildIds.has(linkedId) || extraRoots.some(r => text(r.raw && r.raw.noteId).trim() === linkedId)) continue;
      const rawLinked = MNUtil.getNoteById(linkedId, false);
      if (!isHostChildInStudySet(rawLinked, ctx.studySetId)) continue;
      const wrappedLinked = MNNote.new(rawLinked, false) || rawLinked;
      if (isClassificationNote(wrappedLinked)) {
        extraRoots.push({ raw: rawLinked, logicalParentId: anchorRes.resolvedId, depth: 1 });
      }
    }

    const visited = new Set();
    const cards = [];
    const searchData = [];
    const byRole = {};
    let classificationCount = 0;
    let leafCardCount = 0;
    let unmadeCount = 0;

    function detectHasFormalFields(wrapped, role) {
      if (!T || typeof T.findFieldObjectByNormalizedName !== 'function') return false;
      const checkFields = role === '归类'
        ? ['包含', '所属']
        : ['证明', '所需知识', '概念背景', '相关思考', '验证', '构造与验证', '核心思路', '探索记录', '相关链接'];
      return checkFields.some(f => !!T.findFieldObjectByNormalizedName(wrapped, f));
    }

    function detectHasProofContent(wrapped) {
      if (!T || typeof T.getSafeComments !== 'function') return false;
      const comments = T.getSafeComments(wrapped, false) || [];
      const proofHeaders = new Set(['证明', '验证', '构造与验证', '反例', '原理', '核心思路']);
      const allHeaders = new Set(['相关链接', '证明', '所需知识', '相关思考', '应用', '概念背景', '验证', '构造与验证', '反例', '原理', '核心思路', '探索记录', '所属', '包含']);
      let inProof = false;
      for (const c of comments) {
        const rawText = normalizeSpaces(c && (c.text || c.markdown || ''));
        const cType = typeof T.getSafeCommentType === 'function' ? T.getSafeCommentType(c) : String((c && c.type) || '');
        if ((cType === 'HtmlNote' || cType === 'htmlComment') && allHeaders.has(rawText)) {
          inProof = proofHeaders.has(rawText);
          continue;
        }
        if (inProof && (rawText.length > 0 || (c && c.type && c.type !== 'HtmlNote'))) {
          return true;
        }
      }
      return false;
    }

    function extractProofCommentsSnapshot(wrapped) {
      if (!T || typeof T.getSafeComments !== 'function') return [];
      const comments = T.getSafeComments(wrapped, false) || [];
      const proofHeaders = new Set(['证明', '验证', '构造与验证', '反例', '原理', '核心思路']);
      const allHeaders = new Set(['相关链接', '证明', '所需知识', '相关思考', '应用', '概念背景', '验证', '构造与验证', '反例', '原理', '核心思路', '探索记录', '所属', '包含']);
      let inProof = false;
      const out = [];
      for (let idx = 0; idx < comments.length; idx++) {
        const c = comments[idx];
        const rawText = normalizeSpaces(c && (c.text || c.markdown || c.q_htext || ''));
        const cType = T && typeof T.getSafeCommentType === 'function' ? T.getSafeCommentType(c) : String((c && c.type) || '');
        if ((cType === 'HtmlNote' || cType === 'htmlComment') && allHeaders.has(rawText)) {
          inProof = proofHeaders.has(rawText);
          continue;
        }
        if (!inProof) continue;
        const hasMedia = Boolean(c && (c.paint || c.drawing || c.q_hpic || c.image))
          || ['drawingComment', 'imageComment', 'imageCommentWithDrawing', 'mergedImageComment', 'mergedImageCommentWithDrawing'].includes(cType);
        let linkNoteId = '';
        if (T && typeof T.getStandaloneNoteLinkInfoFromComment === 'function') {
          try {
            const info = T.getStandaloneNoteLinkInfoFromComment(c);
            if (info && info.noteId) linkNoteId = String(info.noteId).trim();
          } catch (_) {}
        }
        if (!linkNoteId && (cType === 'linkComment' || cType === 'LinkNote') && T && typeof T.extractNoteIdFromLinkUrl === 'function') {
          try { linkNoteId = String(T.extractNoteIdFromLinkUrl(rawText) || '').trim(); } catch (_) {}
        }
        let kind = 'text';
        if (hasMedia) {
          kind = (Boolean(c && (c.paint || c.drawing)) || cType.includes('Drawing') || cType === 'drawingComment') ? 'drawing' : 'image';
        } else if (linkNoteId && (cType === 'linkComment' || cType === 'LinkNote')) {
          kind = 'link';
        } else if (cType === 'markdownComment' || Boolean(c && c.markdown)) {
          kind = /^<span\b/i.test(rawText) ? 'htmlmd' : 'markdown';
        } else if (cType === 'mergedTextComment') {
          kind = 'mergedExcerpt';
        }
        if (!hasMedia && !rawText && !linkNoteId) continue;
        const item = { index: idx, kind };
        if (rawText) item.text = String(c && (c.text || c.markdown || c.q_htext || '')).trim();
        if (linkNoteId) item.linkNoteId = linkNoteId;
        out.push(item);
      }
      return out;
    }

    function extractDefinitionCommentsSnapshot(wrapped) {
      if (!T || typeof T.getSafeComments !== 'function') return [];
      const comments = T.getSafeComments(wrapped, false) || [];
      const allHeaders = new Set(['相关链接', '证明', '所需知识', '相关思考', '应用', '概念背景', '验证', '构造与验证', '反例', '原理', '核心思路', '探索记录', '所属', '包含']);
      const out = [];
      const rawNodeObj = wrapped && wrapped.note ? wrapped.note : wrapped;
      if (rawNodeObj && rawNodeObj.excerptPic) {
        out.push({ index: -1, kind: 'image' });
      }
      const primaryText = String((rawNodeObj && rawNodeObj.excerptText) || (wrapped && wrapped.excerptText) || '').trim();
      if (primaryText) {
        out.push({ index: -1, kind: 'excerptText', text: primaryText.length <= 2000 ? primaryText : `${primaryText.slice(0, 1999)}…` });
      }
      for (let idx = 0; idx < comments.length; idx++) {
        if (out.length >= 30) break;
        const c = comments[idx];
        const rawText = normalizeSpaces(c && (c.text || c.markdown || c.q_htext || ''));
        const cType = T && typeof T.getSafeCommentType === 'function' ? T.getSafeCommentType(c) : String((c && c.type) || '');
        if ((cType === 'HtmlNote' || cType === 'htmlComment') && allHeaders.has(rawText)) {
          break;
        }
        const hasMedia = Boolean(c && (c.paint || c.drawing || c.q_hpic || c.image))
          || ['drawingComment', 'imageComment', 'imageCommentWithDrawing', 'mergedImageComment', 'mergedImageCommentWithDrawing'].includes(cType);
        let linkNoteId = '';
        if (T && typeof T.getStandaloneNoteLinkInfoFromComment === 'function') {
          try {
            const info = T.getStandaloneNoteLinkInfoFromComment(c);
            if (info && info.noteId) linkNoteId = String(info.noteId).trim();
          } catch (_) {}
        }
        if (!linkNoteId && (cType === 'linkComment' || cType === 'LinkNote') && T && typeof T.extractNoteIdFromLinkUrl === 'function') {
          try { linkNoteId = String(T.extractNoteIdFromLinkUrl(rawText) || '').trim(); } catch (_) {}
        }
        let kind = 'text';
        if (hasMedia) {
          kind = (Boolean(c && (c.paint || c.drawing)) || cType.includes('Drawing') || cType === 'drawingComment') ? 'drawing' : 'image';
        } else if (linkNoteId && (cType === 'linkComment' || cType === 'LinkNote')) {
          kind = 'link';
        } else if (cType === 'markdownComment' || Boolean(c && c.markdown)) {
          kind = /^<span\b/i.test(rawText) ? 'htmlmd' : 'markdown';
        } else if (cType === 'mergedTextComment') {
          kind = 'mergedExcerpt';
        }
        if (!hasMedia && !rawText && !linkNoteId) continue;
        const item = { index: idx, kind };
        if (rawText) item.text = String(c && (c.text || c.markdown || c.q_htext || '')).trim();
        if (linkNoteId) item.linkNoteId = linkNoteId;
        out.push(item);
      }
      return out;
    }

    function visitNode(rawNode, parentId, depth, isRootAnchor) {
      if (!rawNode) return;
      const id = text(rawNode.noteId).trim();
      if (!id || visited.has(id)) return;
      if (!isRootAnchor && !isHostChildInStudySet(rawNode, ctx.studySetId)) return;
      visited.add(id);

      const wrapped = MNNote.new(rawNode, false) || rawNode;
      if (wrapped && !wrapped.note) wrapped.note = rawNode;

      const isCls = isClassificationNote(wrapped);
      const isReqCls = isCls && isRequiredKnowledgeClassification(wrapped);
      let role = detectAnchorCardType(wrapped, isCls);
      if (!role && T && typeof T.getNoteTypeByColor === 'function' && Number.isInteger(rawNode.colorIndex)) {
        try { role = text(T.getNoteTypeByColor(rawNode.colorIndex)).trim(); } catch (_) {}
      }
      const normTitle = canonicalTitle(rawNode.noteTitle || rawNode.title);
      const excerptRaw = normalizeSpaces(rawNode.excerptText || wrapped.excerptText || '');
      const excerptPreview = excerptRaw.length > 400 ? (excerptRaw.slice(0, 399) + '…') : excerptRaw;
      const templated = detectHasFormalFields(wrapped, role);

      let cardState = 'raw-excerpt';
      if (isRootAnchor) cardState = 'project-anchor';
      else if (isReqCls) cardState = 'working-classification';
      else if (templated) cardState = 'templated';
      else if (normTitle.length > 0) cardState = 'rough-titled';

      if (!isRootAnchor && !isReqCls && !templated) unmadeCount += 1;

      const cardRecord = {
        id,
        parentId: parentId || null,
        depth,
        role: role || '',
        cardState,
        title: normTitle
      };

      if (isCls) {
        classificationCount += 1;
        cardRecord.classificationSubtype = parseClassificationSubtype(wrapped) || '';
        cardRecord.topic = parseClassificationTopic(wrapped) || '';
      } else if (!isRootAnchor && LEAF_ROLES.has(role)) {
        leafCardCount += 1;
        byRole[role] = (byRole[role] || 0) + 1;
        const prefix = extractLeafPrefix(normTitle, role);
        let body = '';
        const tm = normTitle.match(/^【[^】]+】\s*(.*)$/);
        if (tm) body = normalizeSpaces(tm[1]);
        else body = normTitle;
        if (prefix) cardRecord.prefix = prefix;
        if (body) cardRecord.body = body;
        const proofComments = extractProofCommentsSnapshot(wrapped);
        cardRecord.hasProofText = proofComments.length > 0 || detectHasProofContent(wrapped);
        if (proofComments.length > 0) cardRecord.proofComments = proofComments;
        if (role === '定义') {
          const definitionComments = extractDefinitionCommentsSnapshot(wrapped);
          cardRecord.hasDefinitionContent = definitionComments.length > 0;
          if (definitionComments.length > 0) cardRecord.definitionComments = definitionComments;
        }
        const proofIds = Array.from(new Set([
          ...extractLinkedIdsFromField(wrapped, '证明'),
          ...extractLinkedIdsFromField(wrapped, '所需知识')
        ]));
        if (proofIds.length > 0) cardRecord.proofLinkIds = proofIds;
      }
      if (excerptPreview) cardRecord.excerptPreview = excerptPreview;
      cards.push(cardRecord);

      if (!isRootAnchor && !isReqCls && normTitle.length > 0 && (isCls || LEAF_ROLES.has(role))) {
        let built = null;
        if (typeof KnowledgeBaseIndexer !== 'undefined' && KnowledgeBaseIndexer && typeof KnowledgeBaseIndexer.buildIndexEntry === 'function') {
          try { built = KnowledgeBaseIndexer.buildIndexEntry(wrapped, 'light'); } catch (_) { built = null; }
        }
        if (!built) {
          built = {
            id,
            type: role,
            title: normTitle,
            parentId: parentId || null,
            indexSource: 'project-export'
          };
          if (isCls) {
            built.classificationSubtype = cardRecord.classificationSubtype;
            built.content = cardRecord.topic;
          } else {
            if (cardRecord.prefix) built.prefix = cardRecord.prefix;
            if (cardRecord.body) built.titleLinkWords = cardRecord.body.replace(/^;\s*/, '');
          }
        } else if (!built.indexSource) {
          built.indexSource = 'project-export';
        }
        searchData.push(built);
      }

      const children = Array.from(rawNode.childNotes || []);
      for (const child of children) {
        visitNode(child, id, depth + 1, false);
      }
      if (isRootAnchor) {
        for (const extra of extraRoots) {
          visitNode(extra.raw, extra.logicalParentId, extra.depth, false);
        }
      }
    }

    visitNode(anchorRes.raw, anchorRes.raw.parentNote ? text(anchorRes.raw.parentNote.noteId).trim() : null, 0, true);

    return {
      metadata: {
        exportSchema: 'mnkb.project-cards-index.v1',
        generatedAt: new Date().toISOString(),
        studySetId: ctx.studySetId,
        project: {
          projectId: (regProject && regProject.id) || anchorRes.resolvedId,
          anchorNoteId: anchorRes.resolvedId,
          title: projectTitle,
          anchorTitle: anchorRes.title,
          isActive,
          officialClassifications
        },
        stats: {
          totalNodes: cards.length,
          classifications: classificationCount,
          leafCards: leafCardCount,
          unmadeNodes: unmadeCount,
          byRole
        }
      },
      cards,
      searchData
    };
  }

  function exportProjectCardsIndex(owner, options = {}) {
    const exportData = buildProjectCardsIndexData(owner, options);
    let exportBasePath = (typeof MNUtil !== 'undefined' && MNUtil && (MNUtil.tempPath || MNUtil.tempFolder)) || '';
    if (!exportBasePath && typeof NSSearchPathForDirectoriesInDomains === 'function') {
      try {
        const dirs = NSSearchPathForDirectoriesInDomains(9, 1, true);
        exportBasePath = (dirs && dirs.firstObject) || '';
      } catch (_) {}
    }
    if (!exportBasePath && typeof MNUtil !== 'undefined' && MNUtil && MNUtil.dbFolder) {
      exportBasePath = String(MNUtil.dbFolder) + '/data';
    }
    need(exportBasePath, 'research-project-index-export-dir-missing');

    const rawTitle = String(exportData.metadata.project.title || exportData.metadata.project.projectId || 'project');
    const safeSlug = rawTitle.replace(/[\\/:*?"<>|\u0000-\u001f\s]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 36) || 'project';
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
    const filepath = exportBasePath.replace(/\/+$/, '') + '/kb-project-index-' + safeSlug + '-' + timestamp + '.json';

    const wrote = typeof MNUtil !== 'undefined' && MNUtil && typeof MNUtil.writeJSON === 'function'
      ? MNUtil.writeJSON(filepath, exportData)
      : Runtime.writeJSON(filepath, exportData);
    need(wrote !== false, 'research-project-index-write-failed');

    if (typeof MNUtil !== 'undefined' && MNUtil && typeof MNUtil.saveFile === 'function') {
      try {
        MNUtil.saveFile(filepath, 'public.json');
      } catch (_) {
        MNUtil.saveFile(filepath, ['public.json']);
      }
    }

    const stats = exportData.metadata.stats;
    const hudMsg = '课题卡片索引已导出：共 ' + stats.totalNodes + ' 个节点（知识卡 ' + stats.leafCards + ' 张）';
    try {
      Application.sharedInstance().showHUD(hudMsg, owner.window, 2.2);
    } catch (_) {}
    logAtoms('INFO', 'exportProjectIndex.ok', hudMsg, {
      projectId: exportData.metadata.project.projectId,
      anchorNoteId: exportData.metadata.project.anchorNoteId,
      filepath,
      stats
    });
    return {
      success: true,
      filepath,
      totalNodes: stats.totalNodes,
      leafCards: stats.leafCards,
      stats
    };
  }

  return {
    validate,
    buildRenderedTitle,
    resolveAnchorCandidates,
    preview,
    describe,
    apply,
    buildProjectCardsIndexData,
    exportProjectCardsIndex,
    invalidate
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseResearchAtoms;
