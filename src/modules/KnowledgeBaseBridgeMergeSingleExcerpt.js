/* One physical document excerpt, one native merge, one undo group. */
var KnowledgeBaseBridgeMergeSingleExcerpt = (() => {
  'use strict';
  // Personal builds replace this marker with their candidate stamp. Public
  // payloads keep the null stamp and never consult it for write permission.
  const candidateStamp = null;
  const present = value => value != null && value !== false && value !== '' &&
    !['[object NSNull]', '<null>'].includes(String(value));
  const text = value => present(value) ? String(value) : '';
  const id = note => text(note?.noteId);
  const key = value => String(value || '').toUpperCase();
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const member = row => text(row?.noteid) || text(row?.noteId);
  const commentsOf = note => list(note?.comments) || [];
  function list(value) {
    if (typeof value === 'string' || Array.isArray(value)) return Array.from(value);
    if (value && Number.isSafeInteger(value.length) && value.length >= 0) return Array.from(value);
    if (typeof value?.objectAtIndex === 'function') {
      const count = typeof value.count === 'function' ? value.count() : value.count;
      if (Number.isSafeInteger(count) && count >= 0) return Array.from({length:count}, (_, i) => value.objectAtIndex(i));
    }
    return null;
  }
  const children = note => list(note?.childNotes) || [];
  const fail = (code, receipt) => {
    const error = new Error('BRIDGE_MERGE_' + code);
    if (receipt) error.receipt = receipt;
    throw error;
  };
  const targetFailure = (failedCheck, reason) => fail('TARGET_UNAVAILABLE', {changed:false,
    targetDiagnostic:{phase:'merge_preflight', failedCheck, ...(reason ? {reason} : {})}});
  const rejectSource = sourceDiagnostic => fail('SOURCE_UNAVAILABLE', {changed:false, sourceDiagnostic});

  // The only in-memory test allowed to reject a submap entrance. An ordinary
  // proposition card inside a submap never carries a reverse child edge.
  function hasReverseChildMindMap(raw) {
    const owner = key(id(raw)), book = text(raw?.notebookId);
    return owner !== '' && children(raw).some(child =>
      key(id(child?.childMindMap)) === owner && text(child?.notebookId) === book);
  }
  function explainWritable(raw, requestedId, topic, rejectSummary = true) {
    if (!raw) return 'missing';
    if (id(raw) !== requestedId) return 'identity_mismatch';
    if (topic && text(raw.notebookId) !== text(topic)) return 'study_set_mismatch';
    if (raw.hidden) return 'hidden';
    if (raw.flashcard) return 'flashcard';
    if (raw.groupNoteId) return 'grouped';
    if (raw.originNoteId && text(raw.originNoteId) !== requestedId) return 'reference';
    return rejectSummary && raw.summary ? 'summary' : '';
  }
  function scopedOwner(raw, topic) {
    try { return typeof raw?.realGroupNoteIdForTopicId === 'function' ? text(raw.realGroupNoteIdForTopicId(topic)) : ''; }
    catch (_) { return ''; }
  }
  function lookup(deps, requested) {
    if (!requested) return null;
    const exact = deps.getNote(requested);
    return exact || (key(requested) !== requested ? deps.getNote(key(requested)) || null : null);
  }
  function ownerIds(note, studySet) {
    try {
      const scoped = typeof note?.realGroupNoteIdForTopicId === 'function'
        ? text(note.realGroupNoteIdForTopicId(studySet)) : '';
      // A verified document mapping card can echo its own physical origin
      // excerpt from the study-set ownership lookup. That echo is a self
      // mapping, not a foreign owner. An explicit groupNoteId still counts.
      const reference = text(note?.originNoteId);
      const owners = [text(note?.groupNoteId), reference && key(scoped) === key(reference) ? '' : scoped];
      return [...new Set(owners.map(key).filter(owner => owner && owner !== key(id(note))))];
    } catch (_) { return []; }
  }
  function ownership(note, target) {
    return ownerIds(note, text(target.notebookId)).includes(key(id(target)));
  }
  function sourceLinks(target, note) {
    return commentsOf(target).flatMap((row, index) =>
      row?.type === 'LinkNote' && key(member(row)) === key(id(note)) ? [index] : []);
  }
  function resolveDocumentReference(origin, target, deps) {
    const studySet = text(target.notebookId), notes = list(deps.getTopic()?.notes) || [];
    const isReference = note => key(text(note?.originNoteId)) === key(id(origin)) &&
      text(note.notebookId) === studySet;
    const candidates = notes.filter(isReference);
    // Native merge can retire a study-set mapping card from topic.notes while
    // the target keeps the only LinkNote to it. Accept that linked card only
    // when the target really owns it; a plain link proves nothing.
    for (const row of commentsOf(target)) {
      if (row?.type !== 'LinkNote') continue;
      const note = lookup(deps, member(row));
      if (!note || !isReference(note) || !ownership(note, target)) continue;
      if (!candidates.some(item => key(id(item)) === key(id(note)))) candidates.push(note);
    }
    if (candidates.length !== 1) rejectSource(candidates.length ? 'doc_reference_ambiguous' : 'doc_reference_missing');
    const note = lookup(deps, id(candidates[0])) || candidates[0];
    if (text(note.notebookId) !== studySet || key(text(note.originNoteId)) !== key(id(origin)))
      rejectSource('doc_reference_identity');
    return {note};
  }
  function excerptEvidence(note, deps, diagnostic) {
    if (typeof deps.excerptSnapshot === 'function') {
      try { return deps.excerptSnapshot(note); }
      catch (_) { fail('SOURCE_NOT_PHYSICAL', {changed:false, sourceDiagnostic:diagnostic}); }
    }
    const api = typeof KnowledgeBaseMergeTransaction !== 'undefined' ? KnowledgeBaseMergeTransaction : null;
    if (api && typeof api.verifiedBridgeExcerptSnapshot === 'function') {
      try { return api.verifiedBridgeExcerptSnapshot(note, deps.getMedia); }
      catch (_) { fail('SOURCE_NOT_PHYSICAL', {changed:false, sourceDiagnostic:diagnostic}); }
    }
    return [present(note?.excerptText) ? text(note.excerptText)
      : note?.excerptPic ? 'image' : (present(note?.startPos) && present(note?.endPos) ? 'text' : null)];
  }
  function resolveSource(params, target, deps) {
    const studySet = text(target.notebookId), origin = lookup(deps, params.sourceNoteId);
    if (!origin) rejectSource('source_missing');
    if (key(id(origin)) === key(id(target))) targetFailure('self');
    if (origin.summary || origin.flashcard) rejectSource('source_card_kind');
    if (text(origin.originNoteId) && key(origin.originNoteId) !== key(id(origin))) rejectSource('source_is_reference');
    let merged = origin;
    if (text(origin.notebookId) !== studySet) {
      if (!text(origin.notebookId)) rejectSource('source_notebook_missing');
      merged = resolveDocumentReference(origin, target, deps).note;
      if (children(origin).length || children(merged).length || text(origin.originNoteId))
        rejectSource('doc_reference_not_leaf');
    } else if (children(origin).length) fail('SOURCE_HAS_CHILDREN');
    if (key(id(merged)) === key(id(target))) targetFailure('self');
    // The real physical owner must be the target or nobody. An excerpt already
    // owned by another card must never reach a native write.
    if (ownerIds(merged, studySet).some(owner => owner !== key(id(target))))
      rejectSource('source_owner_mismatch');
    if (origin !== merged) {
      const allowed = [key(id(origin)), key(id(merged)), key(id(target))];
      if (ownerIds(origin, studySet).some(owner => !allowed.includes(owner)))
        rejectSource('doc_origin_owner_mismatch');
    }
    if (hasReverseChildMindMap(merged)) rejectSource(origin === merged ? 'source_submap_root' : 'doc_reference_submap_root');
    const evidence = excerptEvidence(origin, deps, origin === merged ? 'source_excerpt_unreadable' : 'doc_excerpt_unreadable');
    if (evidence?.[0] == null) fail('SOURCE_NOT_PHYSICAL', {changed:false, sourceDiagnostic:'source_excerpt_missing'});
    if (!text(origin.docMd5).trim()) fail('SOURCE_NOT_PHYSICAL', {changed:false, sourceDiagnostic:'source_doc_md5_missing'});
    if (!Number.isSafeInteger(Number(origin.startPage)) || Number(origin.startPage) < 0)
      fail('SOURCE_NOT_PHYSICAL', {changed:false, sourceDiagnostic:'source_page_invalid'});
    if (!origin.excerptPic && (!text(origin.startPos) || !text(origin.endPos)))
      fail('SOURCE_NOT_PHYSICAL', {changed:false, sourceDiagnostic:'source_text_positions_missing'});
    if (text(merged.notebookId) !== studySet) rejectSource('source_notebook_mismatch');
    for (let ancestor = merged.parentNote, guard = 0; ancestor && guard++ < 5000; ancestor = ancestor.parentNote) {
      if (key(id(ancestor)) === key(id(target))) fail('SOURCE_PROTECTED');
    }
    return {origin, merged, evidence};
  }
  function firstSlotIs(target, note) {
    const first = commentsOf(target)[0];
    return first?.type === 'LinkNote' && key(member(first)) === key(id(note));
  }
  function subtreeRows(root) {
    const rows = [], seen = new Set();
    const walk = note => {
      const noteId = id(note);
      if (!noteId || seen.has(key(noteId))) fail('NATIVE_STATE_UNAVAILABLE');
      seen.add(key(noteId));
      const tags = list(note.hashtags);
      rows.push([noteId, children(note).map(id), text(note.noteTitle),
        Number(note.colorIndex), Number(note.fillIndex), tags ? tags.map(text) : []]);
      for (const child of children(note)) walk(child);
    };
    walk(root);
    return rows;
  }
  function signature(target, deps) {
    const comments = commentsOf(target);
    const state = typeof target.commentState === 'function' ? target.commentState() : null;
    const revision = state?.ok === true && typeof state.revision === 'string' && state.revision
      ? state.revision : deps.digest(JSON.stringify(comments.map(row =>
        [text(row?.type), member(row), text(row?.text), text(row?.html)])));
    const tree = subtreeRows(target);
    return {comments, revision, count:comments.length, tree,
      childIdsHash:deps.digest(JSON.stringify(children(target).map(id).sort())),
      subtreeHash:deps.digest(JSON.stringify(tree))};
  }
  function details(target, source, snap, extra = {}) {
    return {targetNoteId:id(target), resultNoteId:id(target), sourceNoteId:id(source.origin),
      targetRevision:snap.revision, targetCommentCount:snap.count,
      targetChildIdsHash:snap.childIdsHash, targetSubtreeHash:snap.subtreeHash, ...extra};
  }
  function changedFailure(snap, expected, target) {
    const changed = [], revision = String(expected.expectedTargetRevision ?? ''),
      count = Number(expected.expectedTargetCommentCount),
      childIds = expected.expectedChildIdsHash ?? expected.expectedTargetChildIdsHash,
      subtree = expected.expectedTargetSubtreeHash;
    if (String(snap.revision) !== revision) changed.push('target_revision');
    if (snap.count !== count) changed.push('comment_count');
    if (snap.childIdsHash !== childIds) changed.push('child_ids');
    if (snap.subtreeHash !== subtree) changed.push('subtree');
    const error = new Error('BRIDGE_MERGE_TARGET_CHANGED');
    error.receipt = {changed:false, targetNoteId:id(target), targetDiagnostic:{
      phase:'merge_preflight', failedCheck:'target_changed', changedFields:changed}};
    throw error;
  }
  function verifyPreview(params, env, target, source, snap) {
    const preview = env.preview || env.deps.readReceipt(env.deps.receiptPath(env.context, params.previewRpcId));
    if (!preview || preview.mode !== 'preview' || preview.mergeStatus !== 'previewed' || preview.canMerge !== true ||
        key(preview.targetNoteId) !== key(id(target)) || key(preview.sourceNoteId) !== key(id(source.origin)) ||
        String(preview.targetRevision) !== String(params.expectedTargetRevision) ||
        Number(preview.targetCommentCount) !== Number(params.expectedTargetCommentCount) ||
        String(preview.targetChildIdsHash) !== String(params.expectedChildIdsHash) ||
        String(preview.targetSubtreeHash) !== String(params.expectedTargetSubtreeHash)) fail('PREVIEW_MISMATCH');
    if (String(snap.revision) !== String(params.expectedTargetRevision) ||
        snap.count !== Number(params.expectedTargetCommentCount) ||
        snap.childIdsHash !== params.expectedChildIdsHash ||
        snap.subtreeHash !== params.expectedTargetSubtreeHash) changedFailure(snap, params, target);
  }
  function runUndoGroup(deps, fn) {
    return typeof deps.runUndoGrouping === 'function' ? deps.runUndoGrouping(fn)
      : typeof MNUtil !== 'undefined' && typeof MNUtil.undoGrouping === 'function' ? MNUtil.undoGrouping(fn) : fn();
  }
  function mergeNow(target, source, deps) {
    const template = deps.getTemplate();
    if (typeof template?.moveCommentsArrToField !== 'function') fail('UNDO_UNAVAILABLE');
    const wrap = note => typeof deps.wrapNote === 'function' ? deps.wrapNote(note) : note;
    if (typeof wrap(target)?.merge !== 'function') fail('NATIVE_STATE_UNAVAILABLE');
    const before = signature(target, deps), oldTitle = text(target.noteTitle);
    let failure = null, attempted = false;
    runUndoGroup(deps, () => {
      try {
        attempted = true;
        wrap(target).merge(wrap(source.merged));
        if (text(target.noteTitle) !== oldTitle) target.noteTitle = oldTitle;
        const after = commentsOf(target);
        if (after.length !== before.count + 1 || !same(after.slice(0, before.count), before.comments))
          fail('RESULT_UNVERIFIED');
        if (after[before.count]?.type !== 'LinkNote' ||
            key(member(after[before.count])) !== key(id(source.merged))) fail('RESULT_UNVERIFIED');
        if (!same(subtreeRows(target), before.tree)) fail('RESULT_UNVERIFIED');
        if (template.moveCommentsArrToField(wrap(target), [before.count], '摘录', false) !== true) fail('RESULT_UNVERIFIED');
        if (!firstSlotIs(target, source.merged)) fail('RESULT_UNVERIFIED');
        const parent = source.merged.parentNote;
        if (parent) {
          const detached = typeof deps.detachSource === 'function' ? deps.detachSource(source.merged, target, parent)
            : typeof MNNote !== 'undefined' && typeof MNNote.detachMergedSourceFromParent === 'function'
              ? MNNote.detachMergedSourceFromParent(source.merged, target, parent) : false;
          if (detached === false) fail('RESULT_UNVERIFIED');
        }
      } catch (error) { failure = error; }
    });
    if (failure) {
      if (attempted && !failure.receipt) failure.receipt = {changed:null, requiresUndo:true};
      throw failure;
    }
    if (deps.saveDatabase() === false) {
      const error = new Error('BRIDGE_DATABASE_SAVE_FAILED');
      error.receipt = {changed:null, requiresUndo:true};
      throw error;
    }
    if (text(target.noteTitle) !== oldTitle || !firstSlotIs(target, source.merged) ||
        !same(subtreeRows(target), before.tree)) fail('RESULT_UNVERIFIED');
    return signature(target, deps);
  }
  function run(params, env) {
    const deps = env.deps, context = env.context;
    const guard = () => { if (typeof env.assertControl === 'function') env.assertControl(); };
    guard();
    if (!['preview', 'merge'].includes(params.mode)) fail('INVALID_MODE');
    const target = lookup(deps, params.noteId);
    if (!target) targetFailure('missing');
    const reason = explainWritable(target, params.noteId, context.studySetId, true);
    if (reason) targetFailure(reason);
    const owner = scopedOwner(target, context.studySetId);
    if (owner && key(owner) !== key(id(target))) targetFailure('scoped_owner');
    if (hasReverseChildMindMap(target)) targetFailure('submap_root');
    if (key(id(target)) === key(params.sourceNoteId)) targetFailure('self');
    const source = resolveSource(params, target, deps), snap = signature(target, deps);
    const owns = ownership(source.merged, target), links = sourceLinks(target, source.merged);
    if (owns || links.length) {
      // A card only counts as merged when the target really owns it, the source
      // left its original parent and the first slot is the single link to it.
      const exact = owns && links.length === 1 && links[0] === 0 && !source.merged.parentNote;
      if (exact) {
        return {...details(target, source, snap), mode:params.mode, mergeStatus:'alreadyMerged',
          changed:false, canMerge:false, sourceOwnerNoteId:id(target), excerptIndex:1};
      }
      fail('RECONCILIATION_REQUIRED', {changed:null, excerptIndex:links.length === 1 ? links[0] + 1 : null,
        sourceOwnerNoteId:owns ? id(target) : null, ...(owns ? {requiresUndo:true} : {})});
    }
    // A source carrying handwritten or plain comments is moved by the native
    // merge beyond the single appended LinkNote. Reject it before any write.
    if (commentsOf(source.merged).length) rejectSource('source_has_comments');
    if (source.origin !== source.merged && commentsOf(source.origin).length)
      rejectSource('doc_origin_has_comments');
    if (params.mode === 'preview') {
      return {...details(target, source, snap), mode:'preview', mergeStatus:'previewed',
        changed:false, canMerge:true, writeErrorCode:null};
    }
    verifyPreview(params, env, target, source, snap);
    guard();
    const merged = mergeNow(target, source, deps);
    guard();
    return {...details(target, source, merged), mode:'merge', mergeStatus:'merged',
      changed:true, canMerge:false, sourceOwnerNoteId:id(target), excerptIndex:1};
  }
  const excerptSnapshot = (note, deps) => excerptEvidence(note, deps, 'source_excerpt_unreadable');
  return {run, resolveDocumentReference, explainWritable, hasReverseChildMindMap, scopedOwner, excerptSnapshot};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseBridgeMergeSingleExcerpt;
