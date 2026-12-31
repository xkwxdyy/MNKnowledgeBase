/* Native adapter: preview is read-only; all writes occur after plan validation. */
(function(root) {
  'use strict';
  const Core = root.KnowledgeBaseOrganization;
  const sessions = new WeakMap();
  const string = value => String(value == null ? '' : value);
  const identity = value => {
    const result = value ? string(value).trim() : '';
    return ['', 'null', '<null>', 'NSNull', '[object NSNull]'].includes(result) ? '' : result.toUpperCase();
  };
  const ownsExcerpt = comment => comment && comment.type === 'LinkNote';
  const needsNativeMerge = n => KnowledgeBaseTemplate.noteHasExtractableExcerpt(n) || KnowledgeBaseTemplate.getSafeComments(n, false).some(ownsExcerpt);
  function assertEditable(n) {
    const noteId = identity(n.noteId), notebookId = identity(n.notebookId);
    if (!notebookId) throw new Error('卡片学习集身份无法核验，未执行整理');
    const groupId = identity(n.groupNoteId);
    const realGroupId = typeof n.realGroupNoteIdForTopicId === 'function' ? identity(n.realGroupNoteIdForTopicId(n.notebookId)) : '';
    if ((groupId && groupId !== noteId) || (realGroupId && realGroupId !== noteId)) {
      throw new Error('该摘录已属于其他卡片，请选择完整卡片后重新审阅');
    }
  }
  function assertSameNotebook(source, target) {
    assertEditable(source); assertEditable(target);
    if (identity(source.notebookId) !== identity(target.notebookId)) throw new Error('来源和目标不在同一学习集，未执行整理');
    const currentNotebook = identity(MNUtil.currentNotebookId);
    if (currentNotebook && identity(source.notebookId) !== currentNotebook) throw new Error('学习集已切换，请重新读取整理来源');
  }
  function hash(value) {
    const text = JSON.stringify(value); let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return (h >>> 0).toString(16) + ':' + text.length;
  }
  function session(controller) {
    if (!sessions.has(controller)) sessions.set(controller, { receipts: new Map(), busy: false, generation: 0 });
    return sessions.get(controller);
  }
  function note(id) {
    const native = MNUtil.getNoteById(string(id), false);
    const result = native && (typeof MNNote === 'function' ? new MNNote(native, 'MbBookNote') : MNNote.new(string(id), false));
    if (!result || !result.noteId) throw new Error('卡片不存在或已被移除，请刷新');
    return result;
  }
  function type(n) {
    const T = KnowledgeBaseTemplate;
    if (T.isRequiredPropositionsClassification(n)) return '归类';
    return T.getNoteTypeByColor(n.colorIndex) || T.getNoteType(n, true) || T.getNoteType(n) || '';
  }
  function children(n) { return Array.from(n.childNotes || []); }
  function revision(n) {
    const instance = root.MNKnowledgeBaseInstance;
    const comments = KnowledgeBaseTemplate.getSafeComments(n, false);
    const values = comments.map(c => {
      try { return JSON.parse(JSON.stringify(c)); } catch (_) { return string(c); }
    });
    const snapshot = typeof KnowledgeBaseMergeTransaction !== 'undefined' && KnowledgeBaseMergeTransaction.captureNativeExcerptSnapshot;
    const excerpt = typeof snapshot === 'function' ? snapshot(MNUtil.getNoteById(string(n.noteId), false)) : [n.excerptText, n.excerptPic];
    const backings = typeof snapshot === 'function' ? comments.filter(ownsExcerpt).map(comment => {
      const id = identity(comment.noteid) || identity(comment.noteId), backing = id && MNUtil.getNoteById(id, false);
      return [id, backing ? [identity(backing.groupNoteId), snapshot(backing)] : 'missing'];
    }) : [];
    return hash([n.noteId, identity(n.notebookId), identity(n.groupNoteId), n.title || n.noteTitle, n.colorIndex, n.parentNote && n.parentNote.noteId,
      n.indexInBrotherNotes, excerpt, backings, n.docMd5, n.startPage, n.endPage,
      instance && typeof instance.getCommentRevisionForManager === 'function' ? instance.getCommentRevisionForManager(n) : '',
      values, children(n).map(c => string(c.noteId))]);
  }
  function knowledgePath(n) {
    const titles = [], seen = new Set();
    for (let current = n; current; current = current.parentNote) {
      const id = string(current.noteId);
      if (seen.has(id)) throw new Error('卡片父级路径存在循环');
      seen.add(id); titles.push(string(current.noteTitle || current.title) || '无标题');
    }
    return titles.reverse().join(' / ');
  }
  function describe(n, path) {
    const parsed = KnowledgeBaseTemplate.parseNoteComments(n);
    const fields = (parsed.htmlCommentsObjArr || []).map(f => ({ name: string(f.text), count: f.excludingFieldBlockIndexArr.length }));
    const excerptCount = (parsed.htmlCommentsObjArr[0]?.index || (!fields.length ? KnowledgeBaseTemplate.getSafeComments(n, true).length : 0))
      + (n.excerptText || n.excerptPic ? 1 : 0);
    if (excerptCount) fields.unshift({ name: '摘录', count: excerptCount });
    const comments = KnowledgeBaseTemplate.getSafeComments(n, true);
    return { id: string(n.noteId), notebookId: identity(n.notebookId), groupNoteId: identity(n.groupNoteId), title: string(n.noteTitle || n.title), type: type(n), color: n.colorIndex,
      parentId: string(n.parentNote && n.parentNote.noteId), path: path || knowledgePath(n), revision: revision(n),
      children: children(n).map(c => string(c.noteId)), fields,
      excerpt: string(n.excerptText).slice(0, 2400),
      content: comments.map(c => KnowledgeBaseTemplate.getSafeCommentText(c)).filter(Boolean).join('\n').slice(0, 6000),
      nativeMerge: needsNativeMerge(n),
      legacy: !needsNativeMerge(n) && KnowledgeBaseTemplate.isOldTemplateCard(n) ? KnowledgeBaseTemplate.previewOldTemplateCard(n) : null };
  }
  function tree(rootNote, excludedId) {
    const result = [], seen = new Set();
    const pending = [{ n: rootNote, path: rootNote.parentNote ? knowledgePath(rootNote.parentNote) : '' }];
    while (pending.length) {
      const { n, path } = pending.pop();
      if (string(n.noteId) === excludedId) continue;
      assertSameNotebook(rootNote, n);
      if (seen.has(string(n.noteId))) throw new Error('子树存在循环或重复归属，未执行整理');
      if (seen.size >= 5000) throw new Error('子树过大，请先选择较小的整理范围');
      seen.add(string(n.noteId));
      const fullPath = [path, string(n.noteTitle || n.title) || '无标题'].filter(Boolean).join(' / ');
      const entry = describe(n, fullPath);
      if (excludedId) entry.children = entry.children.filter(id => id !== excludedId);
      result.push(entry);
      const childNotes = children(n);
      for (let i = childNotes.length - 1; i >= 0; i--) pending.push({ n: childNotes[i], path: fullPath });
    }
    return result;
  }
  function libraryKey() { return JSON.stringify([string(MNUtil.dbFolder), identity(MNUtil.currentNotebookId)]); }
  function assertContext(library, window) {
    if (libraryKey() !== library || MNUtil.currentWindow !== window) throw new Error('数据库、学习集或窗口已切换，请返回原处重新读取整理来源');
  }
  function context(controller) {
    if (controller._searchMutationInFlight) throw new Error('已有卡片修改正在执行，不能变更整理来源');
    const selected = MNNote.getFocusNote();
    const source = selected && selected.noteId ? selected : note(controller.searchFocusNoteId);
    assertSameNotebook(source, source);
    const result = describe(source);
    controller.searchFocusNoteId = result.id;
    session(controller).generation++;
    session(controller).source = result;
    session(controller).sourceLibrary = libraryKey();
    session(controller).sourceWindow = MNUtil.currentWindow;
    return result;
  }
  function verifySource(controller, payload) {
    const state = session(controller), saved = state.source;
    if (saved) assertContext(state.sourceLibrary, state.sourceWindow);
    if (!saved || payload.sourceId !== saved.id || payload.sourceRevision !== saved.revision) throw new Error('整理来源已变化，请重新读取脑图选卡');
    const current = note(saved.id);
    assertSameNotebook(current, current);
    if (revision(current) !== saved.revision) throw new Error('来源卡片已变化，请重新读取');
    const focused = MNNote.getFocusNote();
    if (focused && focused.noteId && string(focused.noteId) !== saved.id) throw new Error('脑图选卡已变化，请重新读取整理来源');
    return current;
  }
  function model(controller, payload) {
    const source = verifySource(controller, payload), target = note(payload.targetId);
    assertSameNotebook(source, target);
    const sourceNodes = tree(source), targetNodes = payload.intent === 'move' ? [describe(target)] : tree(target, source.noteId);
    const result = { sourceId: string(source.noteId), targetId: string(target.noteId), sourceNodes, targetNodes };
    result.revision = hash([sourceNodes.map(n => [n.id, n.revision]), targetNodes.map(n => [n.id, n.revision])]);
    return result;
  }
  function relink(n, preserveTitle = false) {
    const T = KnowledgeBaseTemplate;
    T.classificationParentCache.delete(n);
    T.noteTypeCache.delete(n);
    if (!preserveTitle && type(n) && type(n) !== '归类') T.changeTitle(n, true, null, { syncIndex: false, syncContainLinks: false });
    T.linkParentNote(n, true, false);
  }
  function move(child, parent, changed) {
    if (string(child.parentNote && child.parentNote.noteId) === string(parent.noteId)) return;
    const oldParent = child.parentNote;
    if (changed && oldParent) changed.add(string(oldParent.noteId));
    parent.addChild(child);
    if (string(note(child.noteId).parentNote && note(child.noteId).parentNote.noteId) !== string(parent.noteId)) throw new Error('子树移动校验失败');
    if (oldParent && type(oldParent) === '归类') {
      KnowledgeBaseTemplate.cleanupClassificationContainLink(oldParent, child);
    }
    relink(child);
  }
  function contentSignature(comment) {
    const fields = ['type', 'text', 'markdown', 'paint', 'drawing', 'audio', 'q_htext', 'q_hpic', 'q_hblank', 'html', 'htmlText', 'size', 'tag', 'collapsed', 'draft'];
    if (comment.type === 'LinkNote') fields.push('noteid', 'noteId');
    const normalize = value => {
      if (value == null) return '';
      if (Array.isArray(value)) return value.map(normalize);
      if (typeof value === 'object') return Object.keys(value).sort().map(key => [key, normalize(value[key])]);
      return value;
    };
    return JSON.stringify(fields.map(key => normalize(comment[key])));
  }
  function appendVerified(extracted, target) {
    const expected = new Map();
    [...KnowledgeBaseTemplate.getSafeComments(target, false), ...KnowledgeBaseTemplate.getSafeComments(extracted, false)]
      .forEach(comment => { const key = contentSignature(comment); expected.set(key, (expected.get(key) || 0) + 1); });
    extracted.title = ''; extracted.mergeInto(target);
    KnowledgeBaseTemplate.getSafeComments(target, false).forEach(comment => {
      const key = contentSignature(comment); expected.set(key, (expected.get(key) || 0) - 1);
    });
    if ([...expected.values()].some(count => count > 0)) throw new Error('目标内容迁移校验失败，未移除原内容');
  }
  function extractVerified(source, indices) {
    const T = KnowledgeBaseTemplate;
    const rawIndices = T.getRawCommentIndicesForManagerIndices(source, indices);
    if (rawIndices.length !== indices.length) throw new Error('评论位置无法唯一确认，未移除原内容');
    const original = T.getSafeComments(source, false);
    const expected = rawIndices.slice().sort((a, b) => a - b).map(index => contentSignature(original[index]));
    const extracted = T.extractComments(source, indices, { createChildUndoGrouping: false, cloneChildren: false, inheritLinks: false });
    const actual = T.getSafeComments(extracted, false).map(contentSignature);
    if (actual.length !== expected.length || expected.some((value, index) => value !== actual[index])) {
      throw new Error('评论副本不完整或内容不一致，未移除原内容');
    }
    return extracted;
  }
  function resolveMergeField(T, fieldName, sourceType, targetType) {
    const mapping = typeof T.buildFieldMapping === 'function' ? (T.buildFieldMapping(sourceType, targetType) || {}) : {};
    return T.resolveFieldName(mapping[fieldName] || fieldName, targetType);
  }
  function mergeContents(source, target, intent, changed, intermediate = false, beforeRetire = null, structuralContext = null) {
    const T = KnowledgeBaseTemplate;
    const targetType = type(target), sourceType = type(source);
    const excerptField = intent === 'proof' ? T.resolveFieldName('证明', targetType) : '摘录';
    // Transfer complete native comments. Neither AI nor string reconstruction writes content.
    const parsed = T.parseNoteComments(source), all = T.getSafeComments(source, true);
    const fields = parsed.htmlCommentsObjArr || [];
    const structure = structuralContext || { parentId: source.parentNote && source.parentNote.noteId, children: children(source).map(n => n.noteId) };
    const structuralChildren = new Set((structure.children || []).map(identity));
    const groups = fields.map(f => ({ name: T.normalizeFieldName(f.text), indices: f.includingFieldBlockIndexArr.slice(), body: f.excludingFieldBlockIndexArr.slice() }));
    const start = fields.length ? fields[0].index : all.length;
    if (start) {
      const indices = Array.from({ length: start }, (_, i) => i);
      const application = intermediate && intent !== 'proof' ? indices.filter(i => T.getStandaloneNoteLinkInfoFromComment(all[i])) : [];
      const excerpt = indices.filter(i => !application.includes(i));
      if (excerpt.length) groups.unshift({ name: '摘录', indices: excerpt, body: excerpt });
      if (application.length) groups.unshift({ name: '应用', indices: application, body: application });
    }
    if (intermediate && T.isIntermediateKnowledge(source)) T.completeIntermediateKnowledge(source);
    if (intent !== 'proof' && !intermediate) T.mergeTitleLinkWords(target, source, { allowAllSourceTypes: true });
    T.updateAllIncomingLinks(source.noteURL, target.noteURL, { refresh: false, onUpdated: n => changed && changed.add(string(n.noteId)) });
    // Extraction copies comments; remove original indices only after every copy verifies.
    const transferred = [];
    groups.sort((a, b) => b.indices[0] - a.indices[0]).forEach(group => {
      const rawIndices = T.getRawCommentIndicesForManagerIndices(source, group.indices);
      if (rawIndices.length !== group.indices.length) throw new Error('评论位置无法唯一确认，未移除原内容');
      const structural = ['所属', '包含'].includes(group.name);
      if (structural) {
        // Keep non-link annotations from structural fields in an explicit archive child.
        const meaningful = group.body.filter(i => {
          const link = T.getStandaloneNoteLinkInfoFromComment(all[i]);
          return !link || (group.name === '所属' ? identity(link.noteId) !== identity(structure.parentId) : !structuralChildren.has(identity(link.noteId)));
        });
        if (meaningful.length) {
          const archive = extractVerified(source, meaningful);
          archive.title = '历史内容：' + group.name;
          move(archive, target, changed);
          if (changed) changed.add(string(archive.noteId));
        }
      } else if (group.body.length) {
        const field = group.name === '摘录' ? excerptField : resolveMergeField(T, group.name, sourceType, targetType);
        const existing = T.findFieldObjectByNormalizedName(target, field);
        const copyIndices = (field === '摘录' || existing) ? group.body : group.indices;
        const extracted = extractVerified(source, copyIndices);
        appendVerified(extracted, target);
        if (field === '摘录' || existing) T.autoMoveNewContentToField(target, field, true, false, false);
      } else if (!structural && group.indices.length) {
        // Unknown HTML can itself hold valuable content even without following comments.
        const comment = all[group.indices[0]];
        if (!T.legacyFieldName(comment)) {
          const extracted = extractVerified(source, group.indices);
          appendVerified(extracted, target);
        }
      }
      transferred.push(...rawIndices);
    });
    source.removeCommentsByIndexArr([...new Set(transferred)].sort((a, b) => b - a));
    if (source.comments.length || children(source).length) throw new Error('来源仍有未迁移内容，已停止移除');
    // Native merge retires the logical source and retains any native backing excerpt
    // and host-managed references; direct delete would lose primary excerpts.
    source.title = '';
    const receipt = captureMergeReceipt(source, target);
    if (beforeRetire) beforeRetire();
    source.mergeInto(target);
    return receipt;
  }
  function nativeRetired(source, targetId) {
    if (!source) return true;
    if (identity(source.groupNoteId) === identity(targetId)) return true;
    return typeof source.realGroupNoteIdForTopicId === 'function'
      && identity(source.realGroupNoteIdForTopicId(source.notebookId)) === identity(targetId);
  }
  function captureOwnedExcerpts(source, target) {
    const T = KnowledgeBaseTemplate, api = KnowledgeBaseMergeTransaction;
    return [...T.getSafeComments(source, false), ...T.getSafeComments(target, false)].filter(ownsExcerpt).map(comment => {
      const noteId = identity(comment.noteid) || identity(comment.noteId);
      const backing = noteId && MNUtil.getNoteById(noteId, false);
      // Preserve pre-existing orphan comments verbatim; only existing backings can be checked for loss.
      return backing ? { noteId, snapshot: api.captureNativeExcerptSnapshot(backing) }
        : { inlineKey: T.knowledgeMergeCommentSignature(comment) };
    });
  }
  function assertNativeMergeAvailable(source, target) {
    const api = KnowledgeBaseMergeTransaction;
    if (typeof target.merge !== 'function' || typeof target.sortCommentsByNewIndices !== 'function'
      || typeof target.removeCommentByIndex !== 'function' || typeof source.removeFromParent !== 'function'
      || typeof api.captureNativeExcerptSnapshot !== 'function' || typeof api.assertNativeExcerptSnapshot !== 'function') {
      throw new Error('宿主缺少保留原生摘录的安全合并接口');
    }
    api.captureNativeExcerptSnapshot(MNUtil.getNoteById(string(source.noteId), false));
    api.captureNativeExcerptSnapshot(MNUtil.getNoteById(string(target.noteId), false));
    captureOwnedExcerpts(source, target);
  }
  function captureMergeReceipt(source, target) {
    const api = KnowledgeBaseMergeTransaction;
    const sourceId = string(source.noteId), targetId = string(target.noteId), retainedTree = [];
    const seen = new Set();
    const pending = [target];
    while (pending.length) {
      const current = pending.pop();
      const id = string(current.noteId);
      if (id === sourceId) continue;
      if (seen.has(id) || seen.size >= 5000) throw new Error('目标子树无法完整核验，未执行合并');
      seen.add(id);
      const kept = children(current).filter(child => string(child.noteId) !== sourceId);
      retainedTree.push({ id, children: kept.map(child => string(child.noteId)) });
      for (let i = kept.length - 1; i >= 0; i--) pending.push(kept[i]);
    }
    const owned = captureOwnedExcerpts(source, target);
    return { sourceId, targetId, retainedTree, owned,
      sourceExcerpt: api.captureNativeExcerptSnapshot(MNUtil.getNoteById(sourceId, false)),
      targetExcerpt: api.captureNativeExcerptSnapshot(MNUtil.getNoteById(targetId, false)) };
  }
  function bridgeSubtree(rootNote, read, childrenOf) {
    const seen = new Set(), result = [], pending = [rootNote];
    while (pending.length) {
      const current = pending.pop(), id = string(current.noteId);
      const key = id.toUpperCase();
      if (!id || seen.has(key) || seen.size >= 5000) throw new Error('BRIDGE_MERGE_NATIVE_STATE_UNAVAILABLE');
      seen.add(key);
      const children = childrenOf(current);
      const childIds = children.map(child => string(child.noteId));
      result.push([key, childIds.map(childId => childId.toUpperCase()), {
        noteId:id, studySetId:string(current.notebookId), parentId:string(current.parentNote?.noteId), childIds,
      }]);
      for (let index = children.length - 1; index >= 0; index--) {
        const child = read(childIds[index]);
        if (!child || string(child.noteId) !== childIds[index] || string(child.parentNote?.noteId) !== id)
          throw new Error('BRIDGE_MERGE_NATIVE_STATE_UNAVAILABLE');
        pending.push(child);
      }
    }
    return result;
  }
  function mergeNativeContents(source, target, intent, intermediate, structure, beforeRetire) {
    const T = KnowledgeBaseTemplate, api = KnowledgeBaseMergeTransaction;
    assertNativeMergeAvailable(source, target);
    const receipt = captureMergeReceipt(source, target), { sourceId, targetId, sourceExcerpt, targetExcerpt } = receipt;
    const originalSource = Array.from(T.getSafeComments(source, false)), sourceKeys = originalSource.map(contentSignature);
    const sourceFields = T.parseNoteComments(source).htmlCommentsObjArr || [];
    const targetFields = (T.parseNoteComments(target).htmlCommentsObjArr || []).map(field => {
      const indices = T.getRawCommentIndicesForManagerIndices(target, [field.index]);
      if (indices.length !== 1) throw new Error('目标字段位置无法核验，未执行原生合并');
      return { name: T.normalizeFieldName(field.text), index: indices[0] };
    });
    const excerptField = intent === 'proof' ? T.resolveFieldName('证明', type(target)) : '摘录';
    const destinations = originalSource.map(() => excerptField);
    const rawIndex = index => {
      const values = T.getRawCommentIndicesForManagerIndices(source, [index]);
      if (values.length !== 1) throw new Error('评论位置无法唯一确认，未执行原生合并');
      return values[0];
    };
    const managed = T.getSafeComments(source, true), childIds = new Set((structure.children || []).map(identity));
    const firstField = sourceFields.length ? sourceFields[0].index : managed.length;
    if (intermediate && intent !== 'proof') for (let index = 0; index < firstField; index++) {
      if (T.getStandaloneNoteLinkInfoFromComment(managed[index])) destinations[rawIndex(index)] = '应用';
    }
    for (const field of sourceFields) {
      const name = T.normalizeFieldName(field.text), header = rawIndex(field.index);
      if (['所属', '包含'].includes(name)) {
        destinations[header] = null;
        field.excludingFieldBlockIndexArr.forEach(index => {
          const link = T.getStandaloneNoteLinkInfoFromComment(managed[index]);
          const structural = link && (name === '所属' ? identity(link.noteId) === identity(structure.parentId) : childIds.has(identity(link.noteId)));
          destinations[rawIndex(index)] = structural && !ownsExcerpt(originalSource[rawIndex(index)]) ? null : excerptField;
        });
      } else {
        const destination = ['摘录', '摘录区'].includes(name) ? excerptField : resolveMergeField(T, name, type(source), type(target));
        const existing = destination === '摘录' || targetFields.some(item => item.name === destination);
        const unknownHeader = !field.excludingFieldBlockIndexArr.length && !T.legacyFieldName(managed[field.index]);
        destinations[header] = existing && !unknownHeader ? null : '__tail';
        field.excludingFieldBlockIndexArr.forEach(index => { destinations[rawIndex(index)] = existing ? destination : '__tail'; });
      }
    }
    if (destinations.some((destination, index) => destination === null && ownsExcerpt(originalSource[index]))) throw new Error('原生摘录不能从合并计划中删除');
    for (const destination of destinations.concat(sourceExcerpt === null ? [] : [excerptField])) {
      if (destination !== null && !['摘录', '__tail'].includes(destination) && !targetFields.some(field => field.name === destination)) throw new Error('目标缺少内容接收字段，未执行原生合并');
    }
    if (intermediate && T.isIntermediateKnowledge(source)) T.completeIntermediateKnowledge(source);
    if (intent !== 'proof' && !intermediate) T.mergeTitleLinkWords(target, source, { allowAllSourceTypes: true });
    const originalTitle = target.noteTitle, original = Array.from(T.getSafeComments(target, false)), originalKeys = original.map(contentSignature);
    const originalTags = Array.from(target.tags || []);
    beforeRetire(); target.merge(source);
    const after = T.getSafeComments(target, false), extra = after.length - original.length - originalSource.length;
    if (extra < 0 || extra > 1 || (sourceExcerpt !== null && extra !== 1)
      || originalKeys.some((key, index) => contentSignature(after[index]) !== key)
      || sourceKeys.some((key, index) => contentSignature(after[original.length + extra + index]) !== key)) throw new Error('原生合并未完整保留原内容，请执行原生撤销');
    if (extra && (after[original.length].type !== 'LinkNote' || identity(after[original.length].noteid || after[original.length].noteId) !== identity(sourceId))) throw new Error('主摘录来源身份无法核验，请执行原生撤销');
    api.assertNativeExcerptSnapshot(sourceId, sourceExcerpt); api.assertNativeExcerptSnapshot(targetId, targetExcerpt);
    if (originalTags.some(tag => !Array.from(target.tags || []).includes(tag))) throw new Error('原生合并丢失目标原有标签，请执行原生撤销');
    target.noteTitle = originalTitle;
    const freshSource = MNUtil.getNoteById(sourceId, false);
    if (freshSource && freshSource.parentNote && nativeRetired(freshSource, targetId)) note(sourceId).removeFromParent();
    const tokens = after.map((comment, index) => ({ key: contentSignature(comment), old: index < original.length,
      destination: index < original.length ? null : index < original.length + extra ? excerptField : destinations[index - original.length - extra] }));
    for (let index = tokens.length - 1; index >= original.length; index--) if (tokens[index].destination === null) {
      if (ownsExcerpt(T.getSafeComments(target, false)[index])) throw new Error('原生摘录不能从合并结果中删除');
      target.removeCommentByIndex(index); tokens.splice(index, 1);
    }
    const buckets = new Map();
    for (const token of tokens.filter(token => !token.old)) {
      const position = targetFields.findIndex(field => field.name === token.destination);
      const boundary = token.destination === '摘录' ? (targetFields[0]?.index ?? original.length)
        : token.destination === '__tail' ? original.length : (targetFields[position + 1]?.index ?? original.length);
      if (!buckets.has(boundary)) buckets.set(boundary, []); buckets.get(boundary).push(token);
    }
    const ordered = [];
    for (let index = 0; index <= original.length; index++) {
      const additions = buckets.get(index) || [];
      ordered.push(...additions.filter(token => token.destination !== '__tail'), ...additions.filter(token => token.destination === '__tail'));
      if (index < original.length) ordered.push(tokens[index]);
    }
    target.sortCommentsByNewIndices(tokens.map(token => ordered.indexOf(token)));
    const sorted = T.getSafeComments(target, false);
    if (sorted.length !== ordered.length || ordered.some((token, index) => token.key !== contentSignature(sorted[index]))) throw new Error('原生合并后的评论顺序核验失败，请执行原生撤销');
    return receipt;
  }
  function verifyNativeMerge(receipt) {
    const api = KnowledgeBaseMergeTransaction;
    api.assertNativeExcerptSnapshot(receipt.sourceId, receipt.sourceExcerpt);
    api.assertNativeExcerptSnapshot(receipt.targetId, receipt.targetExcerpt);
    const inlineCounts = new Map();
    for (const backing of receipt.owned) {
      if (backing.inlineKey) {
        inlineCounts.set(backing.inlineKey, (inlineCounts.get(backing.inlineKey) || 0) + 1);
        continue;
      }
      if (!MNUtil.getNoteById(backing.noteId, false)) throw new Error('合并后原生摘录底层卡片丢失，请执行原生撤销');
      api.assertNativeExcerptSnapshot(backing.noteId, backing.snapshot);
    }
    if (inlineCounts.size) {
      KnowledgeBaseTemplate.getSafeComments(note(receipt.targetId), false).forEach(comment => {
        const key = KnowledgeBaseTemplate.knowledgeMergeCommentSignature(comment);
        if (inlineCounts.has(key)) inlineCounts.set(key, inlineCounts.get(key) - 1);
      });
      if ([...inlineCounts.values()].some(count => count > 0)) throw new Error('历史摘录评论未完整保留，请执行原生撤销');
    }
    const source = MNUtil.getNoteById(receipt.sourceId, false);
    if (!nativeRetired(source, receipt.targetId)) return false;
    if (source && source.parentNote) throw new Error('原生合并后来源仍保留原父关系，请执行原生撤销');
    for (const retained of receipt.retainedTree) {
      const childIds = children(note(retained.id)).map(child => string(child.noteId));
      let position = -1;
      for (const childId of retained.children) {
        const next = childIds.indexOf(childId);
        if (next <= position) throw new Error('合并后目标子树缺失或原有顺序变化，请执行原生撤销');
        position = next;
      }
    }
    return true;
  }
  function preparePinMigrations(plan) {
    if (!plan.merges.length) return new Map();
    if (typeof KnowledgeBaseMergeTransaction === 'undefined'
      || typeof KnowledgeBaseMergeTransaction.resolvePinMigrationAPI !== 'function') {
      throw new Error('缺少共享 Pin 接口解析器，请同步更新配套插件');
    }
    const pinAPI = KnowledgeBaseMergeTransaction.resolvePinMigrationAPI();
    if (pinAPI === null) return new Map();
    if (!pinAPI || typeof pinAPI.prepareCardPinsNoteIdMigration !== 'function'
      || typeof KnowledgeBaseMergeTransaction.registerExternalUndoReceipt !== 'function') {
      throw new Error('已安装的 Pin 插件缺少可核验迁移接口，请同步更新配套插件');
    }
    return new Map(plan.merges.map(pair => {
      const migration = pinAPI.prepareCardPinsNoteIdMigration(pair.sourceId, pair.targetId);
      if (!migration || ['apply', 'verify', 'rollback', 'commit'].some(name => typeof migration[name] !== 'function')) throw new Error('Pin 迁移接口不完整');
      const beforeSource = revision(note(pair.sourceId)), beforeTarget = revision(note(pair.targetId));
      let afterTarget;
      return [pair.sourceId, { sourceNoteId: pair.sourceId, targetNoteId: pair.targetId, pinMigration: migration,
        recordTarget() { if (MNUtil.getNoteById(pair.targetId, false)) afterTarget = revision(note(pair.targetId)); },
        getMergeState(requireRedoEvidence = true) {
          const source = MNUtil.getNoteById(pair.sourceId, false);
          if (source) {
            if (nativeRetired(source, pair.targetId)) return 'merged';
            return this.isSourceActive(source) && revision(note(pair.sourceId)) === beforeSource ? 'restored' : 'unknown';
          }
          if (!afterTarget || afterTarget === beforeTarget) return 'unknown';
          if (!requireRedoEvidence) return 'merged';
          return MNUtil.getNoteById(pair.targetId, false) && revision(note(pair.targetId)) === afterTarget ? 'merged' : 'check-successor';
        },
        isSourceActive(nativeSource) {
          if (!nativeSource) return false;
          const value = string(nativeSource.groupNoteId);
          const group = ['', 'null', '<null>', 'NSNull', '[object NSNull]'].includes(value) ? '' : value;
          return !group || group === string(nativeSource.noteId || nativeSource.noteid || pair.sourceId);
        } }];
    }));
  }
  function checkedPin(receipt, method) {
    if (!receipt) return;
    const result = receipt.pinMigration[method]();
    if (!result || result.success !== true) throw new Error('Pin ' + method + ' 未返回可核验的成功结果');
  }
  async function execute(controller, payload) {
    const state = session(controller), receiptId = string(payload.executionId);
    if (!/^[\w.:-]{1,160}$/.test(receiptId)) throw new Error('缺少有效执行编号');
    const library = libraryKey(), window = MNUtil.currentWindow, receiptKey = JSON.stringify([library, receiptId]);
    if (state.receipts.has(receiptKey)) return state.receipts.get(receiptKey);
    if (state.busy) throw new Error('已有整理操作正在执行');
    if (controller._searchMutationInFlight) throw new Error('已有卡片修改操作正在执行，请等待完成');
    const saved = state.preview;
    if (!saved || saved.token !== payload.previewToken) throw new Error('合并预览已失效，请重新审阅');
    const current = model(controller, { ...payload, intent: saved.plan.intent });
    if (current.revision !== saved.model.revision) throw new Error('卡片内容或结构已变化，请重新审阅');
    const plan = Core.buildPlan(current, saved.plan.intent, saved.plan.choices);
    if (plan.merges.length && (typeof KnowledgeBaseMergeTransaction.captureNativeExcerptSnapshot !== 'function'
      || typeof KnowledgeBaseMergeTransaction.assertNativeExcerptSnapshot !== 'function')) throw new Error('缺少共享摘录核验接口，未执行合并');
    const protectedTargets = new Map(plan.merges.map(pair => [pair.targetId,
      KnowledgeBaseMergeTransaction.captureNativeExcerptSnapshot(MNUtil.getNoteById(pair.targetId, false))]));
    for (const pair of [...plan.merges, ...plan.moves]) assertSameNotebook(note(pair.sourceId), note(pair.targetId));
    for (const pair of plan.merges) {
      const source = note(pair.sourceId), target = note(pair.targetId);
      if (needsNativeMerge(source)) assertNativeMergeAvailable(source, target);
    }
    // Complete all predictable checks before any mutation.
    if (plan.intent === 'proof') {
      const target = note(plan.targetId), field = KnowledgeBaseTemplate.resolveFieldName('证明', type(target));
      if (!KnowledgeBaseTemplate.findFieldObjectByNormalizedName(target, field)) throw new Error('目标卡片缺少“证明”字段，请先为这张卡片完成制卡');
    }
    if (plan.intent !== 'proof') for (const pair of plan.merges) {
      const source = note(pair.sourceId), target = note(pair.targetId);
      if (KnowledgeBaseTemplate.isIntermediateKnowledge(source)) {
        const fields = KnowledgeBaseTemplate.parseNoteComments(source).htmlCommentsObjArr;
        const comments = KnowledgeBaseTemplate.getSafeComments(source, true).slice(0, fields.length ? fields[0].index : undefined);
        if (comments.some(comment => KnowledgeBaseTemplate.getStandaloneNoteLinkInfoFromComment(comment))
          && !KnowledgeBaseTemplate.findFieldObjectByNormalizedName(target, '应用')) throw new Error('目标卡片缺少“应用”字段，请先为这张卡片完成制卡');
      }
    }
    const pinMigrations = preparePinMigrations(plan), appliedPins = [];
    state.busy = true;
    const mutationToken = { action: 'organization', executionId: receiptId };
    controller._searchMutationInFlight = mutationToken;
    const changed = new Set([plan.targetId]), deleted = new Set(), replacement = new Map(), nativeMerges = [];
    let result, writesStarted = false;
    try {
      if (plan.merges.length) {
        await KnowledgeBaseTemplate.prepareCardMigrationSelection([note(plan.sourceId)], note(plan.targetId));
        assertContext(library, window);
        const sourceNodes = tree(note(plan.sourceId)), targetNodes = tree(note(plan.targetId), plan.sourceId);
        if (hash([sourceNodes.map(n => [n.id, n.revision]), targetNodes.map(n => [n.id, n.revision])]) !== current.revision) throw new Error('卡片内容或结构已变化，请重新审阅');
      }
      let callbackError, callbackComplete = false, callbackStarted = false, acceptingCallback = true;
      try {
        MNUtil.undoGrouping(() => {
          if (!acceptingCallback || callbackStarted) return;
          callbackStarted = true;
          try {
            assertContext(library, window);
            writesStarted = true;
            if (plan.intent === 'move') {
              const source = note(plan.sourceId); move(source, note(plan.targetId), changed); changed.add(source.noteId);
            } else {
              for (const pair of plan.merges) {
                let source = note(replacement.get(pair.sourceId) || pair.sourceId);
                const target = note(pair.targetId), originalId = string(source.noteId);
                const originalURL = source.noteURL;
                const pinReceipt = pinMigrations.get(pair.sourceId);
                if (pinReceipt) {
                  appliedPins.push(pinReceipt);
                  checkedPin(pinReceipt, 'apply'); checkedPin(pinReceipt, 'verify');
                }
                if (source.parentNote) {
                  changed.add(string(source.parentNote.noteId));
                  if (type(source.parentNote) === '归类') KnowledgeBaseTemplate.cleanupClassificationContainLink(source.parentNote, source);
                }
                const wasLegacy = KnowledgeBaseTemplate.isOldTemplateCard(source);
                const intermediate = KnowledgeBaseTemplate.isIntermediateKnowledge(source);
                const preserveNativeExcerpt = needsNativeMerge(source);
                KnowledgeBaseTemplate.updateAllIncomingLinks(originalURL, target.noteURL, { refresh: false, onUpdated: n => changed.add(string(n.noteId)) });
                if (!preserveNativeExcerpt) source = KnowledgeBaseTemplate.toNoExcerptVersion(source, source.parentNote, {
                  allowTextExcerpt: true, allowMediaExcerpt: true, allowTopLevel: true, createChildUndoGrouping: false
                });
                if (!source || !source.noteId || string(source.noteId) === pair.targetId) throw new Error('摘录转换未返回有效来源卡片');
                assertSameNotebook(source, target);
                if (wasLegacy && !preserveNativeExcerpt) source = KnowledgeBaseTemplate.processOldTemplateCard(source, { refresh: false, preserveCoreFields: true });
                if (source.noteId !== originalId) KnowledgeBaseTemplate.updateAllIncomingLinks(originalURL, target.noteURL, { refresh: false });
                if (source.noteId !== originalId) { replacement.set(originalId, source.noteId); deleted.add(originalId); }
                // Source archives created during migration are included here.
                const structure = { parentId: source.parentNote && source.parentNote.noteId, children: children(source).map(n => n.noteId) };
                children(source).forEach(child => { move(child, target, changed); changed.add(string(child.noteId)); });
                checkedPin(pinReceipt, 'verify');
                const beforeRetire = () => {
                  if (pinReceipt) {
                    KnowledgeBaseMergeTransaction.registerExternalUndoReceipt(pinReceipt);
                    pinReceipt.nativeRetirementRequested = true;
                  }
                };
                if (preserveNativeExcerpt) nativeMerges.push(mergeNativeContents(source, target, plan.intent, intermediate, structure, beforeRetire));
                else nativeMerges.push(mergeContents(source, target, plan.intent, changed, intermediate, beforeRetire, structure));
                checkedPin(pinReceipt, 'verify'); checkedPin(pinReceipt, 'commit');
                deleted.add(string(source.noteId)); changed.add(string(target.noteId));
                relink(target, true);
              }
            }
            deleted.forEach(id => changed.delete(id));
            // MNUtil refreshes the UI after this group. A local note.refresh()
            // writes comments and may use another runtime's undo depth.
            callbackComplete = true;
          } catch (error) { callbackError = error; }
        });
      } finally { acceptingCallback = false; }
      if (callbackError) throw callbackError;
      if (!callbackComplete) throw new Error('原生撤销分组未同步完成，整理已停止');
      for (const [targetId, snapshot] of protectedTargets) KnowledgeBaseMergeTransaction.assertNativeExcerptSnapshot(targetId, snapshot);
      for (const receipt of nativeMerges) {
        let verified = false;
        for (let attempt = 0; attempt < 10 && !verified; attempt++) {
          assertContext(library, window);
          verified = verifyNativeMerge(receipt);
          if (!verified && attempt < 9) await MNUtil.delay(0.05);
        }
        if (!verified) throw new Error('原生合并归属尚未确认，请执行原生撤销并核验摘录');
      }
      for (const receipt of appliedPins) receipt.recordTarget();
      result = { success: true, targetId: plan.intent === 'move' ? plan.sourceId : plan.targetId,
        changedIds: [...changed], deletedIds: [...deleted] };
    } catch (error) {
      const pinErrors = [];
      appliedPins.slice().reverse().forEach(receipt => {
        try {
          // Native retirement may be buffered until commit. Never reverse Pins
          // merely because the source is still visible after the request was sent.
          if (receipt.nativeRetirementRequested || libraryKey() !== library || MNUtil.currentWindow !== window) return;
          const nativeSource = MNUtil.getNoteById(receipt.sourceNoteId, false);
          if (receipt.isSourceActive(nativeSource)) {
            checkedPin(receipt, 'rollback');
            KnowledgeBaseMergeTransaction.forgetUndoReceipt(receipt);
          }
        } catch (pinError) { pinErrors.push(string(pinError.message || pinError)); }
      });
      result = { success: false, requiresUndo: writesStarted, error: string(error.message || error)
        + (pinErrors.length ? '；Pin 恢复需检查：' + pinErrors.join('；') : '') + (writesStarted ? '；操作可能已部分执行，请撤销一次后刷新。' : '；尚未开始卡片迁移。') };
    }
    state.receipts.set(receiptKey, result);
    state.preview = null;
    // Do not auto-retry mutations after refresh/index failures.
    try {
      const instance = root.MNKnowledgeBaseInstance;
      if (writesStarted && instance && typeof instance.refreshSearchCardIndex === 'function') {
        for (const id of changed) {
          assertContext(library, window);
          const refreshed = await instance.refreshSearchCardIndex(id, { showErrorHUD: false, showSuccessHUD: false, reason: 'organization', allowCardMutation: false });
          if (refreshed && refreshed.success === false) result.indexWarning = '卡片已处理，部分搜索索引需要刷新';
        }
        for (const id of deleted) {
          assertContext(library, window);
          if (typeof instance.removeSearchCardIndex !== 'function') { result.indexWarning = '卡片已处理，来源搜索索引需要移除'; continue; }
          const removed = await instance.removeSearchCardIndex(id, { showHUD: false, reason: 'organization' });
          if (removed && removed.success === false) result.indexWarning = '卡片已处理，来源搜索索引需要移除';
        }
      }
    } catch (_) { result.indexWarning = '卡片已处理，搜索索引需要刷新'; }
    finally {
      state.busy = false;
      if (controller._searchMutationInFlight === mutationToken) controller._searchMutationInFlight = null;
    }
    return result;
  }
  function compact(entry) {
    return { id: entry.id, title: entry.title, type: entry.type, path: entry.path,
      excerpt: entry.excerpt.slice(0, 1200), content: entry.content.slice(0, 3000), fields: entry.fields };
  }
  async function search(controller, payload) {
    const state = session(controller), generation = ++state.generation;
    if (!['equivalent', 'container'].includes(payload.stage)) throw new Error('整理检索意图无效');
    let source = describe(verifySource(controller, payload));
    let candidates;
    if (payload.pairSourceId) {
      const current = model(controller, payload);
      const reviewed = Core.review(current, payload.choices || {});
      const row = reviewed.rows.find(row => row.source.id === payload.pairSourceId);
      if (!row) throw new Error('归类审阅范围已变化');
      source = row.source; candidates = row.candidates;
    } else {
      if (!Array.isArray(payload.candidateIds) || payload.candidateIds.length > 48) throw new Error('候选范围无效');
      candidates = [...new Set(payload.candidateIds)].filter(id => id !== source.id).map(id => describe(note(id)));
      candidates = candidates.filter(n => payload.stage === 'container'
        ? n.type === '归类'
        : (typeof Core.canMergeTypes === 'function' ? Core.canMergeTypes(source.type, n.type) : n.type === source.type));
    }
    candidates = Core.rankCandidates(source, candidates, 40);
    if (!candidates.length) return { success: true, ranked: [], stage: payload.stage };
    if (!KnowledgeBaseNetwork.isMNAIModelAvailable(payload.modelSource, payload.model)) {
      return { success: true, local: true, error: '未选择可用模型，候选关系尚未判定',
        ranked: candidates.map(n => ({ id: n.id, relation: 'uncertain', reason: '本地候选，需人工核对内容与范围' })) };
    }
    const result = await KnowledgeBaseNetwork.callMNAIWithNotification(Core.prompt(compact(source), candidates.map(compact), payload.stage), {
      source: payload.modelSource, model: payload.model, timeoutSeconds: 45,
      shouldCancel: () => state.generation !== generation || controller.currentHTMLType !== 'search',
      suppressMNUtilsNotification: true, suppressFinishBroadcast: true, awaitNotificationClose: true,
      sourceAddon: 'mnknowledgebase', requestId: string(payload.requestId)
    });
    if (state.generation !== generation) throw new Error('整理检索已取消');
    verifySource(controller, payload);
    return { success: true, ranked: Core.parseRelations(result, candidates, payload.stage), stage: payload.stage };
  }
  async function handle(controller, action, params) {
    if (controller.currentHTMLType !== 'search' || controller.isCommentController) return;
    const requestId = string(params.requestId);
    if (!/^[\w.:-]{1,160}$/.test(requestId)) return;
    let result;
    try {
      const raw = await controller.runJavaScript(`window.MNKBOrganizationUI.takePayload(${JSON.stringify(requestId)})`);
      if (typeof raw !== 'string' || raw.length > 250000) throw new Error('整理请求无效或过大');
      const payload = JSON.parse(raw);
      if (payload.requestId !== requestId) throw new Error('整理请求身份不一致');
      switch (action) {
        case 'organizationcontext': result = { success: true, source: context(controller) }; break;
        case 'organizationmodel': result = { success: true, model: model(controller, payload) }; break;
        case 'organizationsearch': result = await search(controller, payload); break;
        case 'organizationpreview': {
          const current = model(controller, payload);
          if (current.revision !== payload.revision) throw new Error('审阅内容已变化，请刷新');
          const plan = Core.buildPlan(current, payload.intent, payload.choices || {});
          const entries = new Map([...current.sourceNodes, ...current.targetNodes].map(n => [n.id, n]));
          plan.fields.forEach(item => {
            const sourceType = entries.get(item.sourceId).type;
            const targetType = entries.get(item.targetId).type, nativeMerge = entries.get(item.sourceId).nativeMerge;
            item.fields = item.fields.map(field => ({ ...field, destination:
              item.legacy && item.legacy.childFields.includes(field.name) ? '历史内容子卡片：' + field.name
              : nativeMerge && ['所属', '包含'].includes(field.name) ? (plan.intent === 'proof' ? '证明' : '摘录') + '（保留结构注释，重建结构链接）'
              : targetType === '归类' && ['所属', '包含'].includes(field.name) ? '重建结构链接，正文转存为历史内容子卡片'
              : resolveMergeField(KnowledgeBaseTemplate, field.name, sourceType, targetType) }));
          });
          const token = requestId + ':' + current.revision;
          session(controller).preview = { model: current, plan, token };
          result = { success: true, plan, previewToken: token }; break;
        }
        case 'organizationexecute': result = await execute(controller, payload); break;
        case 'organizationcancel': session(controller).generation++; session(controller).preview = null; result = { success: true }; break;
        default: throw new Error('未知整理请求');
      }
    } catch (error) { result = { success: false, error: string(error.message || error) }; }
    await controller.runJavaScript(`window.MNKBOrganizationUI && window.MNKBOrganizationUI.complete(${JSON.stringify({ ...result, requestId })})`);
  }
  root.KnowledgeBaseOrganizationRuntime = { handle, model, execute, describe, mergeContents, context, search, bridgeSubtree };
})(typeof globalThis !== 'undefined' ? globalThis : this);
