/* One physical document excerpt, one native merge, one isolated undo group. */
var KnowledgeBaseBridgeMergeSingleExcerpt = (() => {
  'use strict';
  const candidateStamp = null;
  const activeDatabases = new Set();
  const present = value => value != null && value !== false && !['', '[object NSNull]', '<null>'].includes(String(value));
  const text = value => present(value) ? String(value) : '';
  const id = note => text(note?.noteId);
  const key = value => String(value || '').toUpperCase();
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const member = row => text(row.noteid) || text(row.noteId);
  const ungrouped = note => !text(note.groupNoteId) || key(note.groupNoteId) === key(id(note));
  const hasSubmap = note => present(note.childMindMap);
  const fail = code => { throw new Error('BRIDGE_MERGE_' + code); };
  const unavailable = () => fail('NATIVE_STATE_UNAVAILABLE');
  function list(value) {
    if (typeof value !== 'string' && Number.isSafeInteger(value?.length) && value.length >= 0) return Array.from(value);
    if (typeof value?.objectAtIndex === 'function') {
      const count = typeof value.count === 'function' ? value.count() : value.count;
      if (Number.isSafeInteger(count) && count >= 0) return Array.from({length:count}, (_, index) => value.objectAtIndex(index));
    }
    unavailable();
  }
  const children = note => list(note.childNotes);
  const names = items => items.map(item => {
    const value = id(item);
    if (!value) unavailable();
    return value;
  });
  const hash = (deps, value) => deps.digest(JSON.stringify(value));

  function lookup(deps, requested) {
    if (!requested) return null;
    const alternate = key(requested);
    const exact = deps.getNote(requested);
    const canonical = alternate !== requested && deps.getNote(alternate);
    if (exact && canonical && id(exact) !== id(canonical)) unavailable();
    const found = exact || canonical;
    return found && key(id(found)) === alternate ? found : null;
  }
  function ownerFields(note, studySet) {
    if (typeof note.realGroupNoteIdForTopicId !== 'function') unavailable();
    return [text(note.groupNoteId),text(note.realGroupNoteIdForTopicId(studySet))];
  }
  function ownership(note, studySet) {
    return [...new Set(ownerFields(note,studySet).map(key)
      .filter(value => value && value !== key(id(note))))];
  }
  function physical(note, deps) {
    try {
      const snapshot = KnowledgeBaseMergeTransaction.verifiedBridgeExcerptSnapshot(note, deps.getMedia);
      if (present(note.excerptPic)) snapshot.push(text(note.excerptPic.paint).trim());
      return snapshot;
    } catch (_) {
      fail('SOURCE_NOT_PHYSICAL');
    }
  }

  function run(params, env) {
    const database = env.context.database;
    if (activeDatabases.has(database)) fail('RECONCILIATION_REQUIRED');
    activeDatabases.add(database);
    try { return runExclusive(params,env); }
    finally { activeDatabases.delete(database); }
  }
  function runExclusive(params, env) {
    const { deps, context, anchorId, rpcId, save, getTarget, assertControl } = env;
    const studySet = context.studySetId;
    const directory = context.database + '/data/mnkb-organization/bridge-rpc/';
    const intentFile = directory + 'merge-single-excerpt-intent.json';
    const read = requested => lookup(deps, requested);
    const template = deps.getTemplate();
    const protectedRead = KnowledgeBaseSummaryCard;
    const field = (map, name) => typeof map?.objectForKey === 'function'
      ? map.objectForKey(name) : (map && Object.prototype.hasOwnProperty.call(map, name) ? map[name] : undefined);

    function assertDocumentNotebook(origin) {
      const topic = deps.getTopic();
      const notebookId = text(origin.notebookId);
      const docMd5 = text(origin.docMd5);
      const document = notebookId && deps.getNotebook(notebookId);
      // MbTopic flags follow MNNotebook.type. The MD5-keyed group must
      // point back to this exact document notebook in the current study set.
      const groups = field(topic?.options, 'bookGroupNotes');
      const group = field(groups, docMd5);
      if (topic?.flags !== 2 || text(topic.topicId) !== studySet || document?.flags !== 1 ||
          key(document.topicId) !== key(notebookId) || !docMd5 || text(document.mainDocMd5) !== docMd5 ||
          key(field(group, 'notebookId')) !== key(notebookId)) fail('SOURCE_UNAVAILABLE');
    }

    function modelRoots() {
      const topic = deps.getTopic();
      if (!topic || String(topic.topicId) !== studySet) unavailable();
      const roots = names(list(topic.notes).filter(note => String(note.notebookId) === studySet &&
        !present(note.parentNote) && !note.hidden && ungrouped(note) && !note.flashcard));
      if (new Set(roots.map(key)).size !== roots.length) unavailable();
      return roots;
    }
    function rootOrder(roots = modelRoots()) {
      const nodes = list(deps.getMindMapNodes()).filter(node => !present(node.parentNode));
      const projected = names(nodes.map(node => node.note?.note || node.note));
      if (!same(roots.map(key).sort(), projected.map(key).sort())) unavailable();
      return projected;
    }
    function ancestry(initial, roots) {
      const seen = new Set(), path = [];
      let note = initial;
      while (note) {
        const noteId = id(note);
        const parentId = id(note.parentNote);
        if (!noteId || seen.has(key(noteId)) || seen.size >= 5000 || String(note.notebookId) !== studySet) unavailable();
        seen.add(key(noteId));
        const parent = parentId ? read(parentId) : null;
        if (parentId && (!parent || id(parent) !== parentId)) unavailable();
        const siblings = parent ? names(children(parent)) : roots;
        if (siblings.filter(child => child === noteId).length !== 1) unavailable();
        path.push({noteId,parentId,studySetId:studySet,siblings});
        note = parent;
      }
      return path;
    }
    function host() {
      const note = read(params.noteId);
      if (!note || note.summary === true || !getTarget(id(note), studySet, deps) ||
          hasSubmap(note) || ownership(note, studySet).length) fail('TARGET_UNAVAILABLE');
      ancestry(note, modelRoots());
      return note;
    }
    function source(target, priorPlacement) {
      const origin = read(params.sourceNoteId);
      if (!origin || origin.summary || origin.flashcard || hasSubmap(origin) ||
          (text(origin.originNoteId) && key(origin.originNoteId) !== key(id(origin)))) fail('SOURCE_UNAVAILABLE');
      const documentSource = text(origin.notebookId) !== studySet;
      if (documentSource) assertDocumentNotebook(origin);
      if (children(origin).length) fail('SOURCE_HAS_CHILDREN');
      const content = physical(origin, deps);
      if (content[0] === null || !text(origin.docMd5).trim() ||
          !present(origin.startPage) || !Number.isSafeInteger(Number(origin.startPage)) || Number(origin.startPage) < 0 ||
          (!present(origin.excerptPic) && (!text(origin.startPos) || !text(origin.endPos)))) fail('SOURCE_NOT_PHYSICAL');
      let note = origin, originProof = null, originOwners = [];
      if (documentSource) {
        // A document excerpt is stored outside the study set. Its native
        // scoped mapping and the outline card's reverse origin must agree.
        originOwners = ownerFields(origin, studySet);
        const scoped = originOwners[1];
        const isReference = item => item && key(item.originNoteId) === key(id(origin)) &&
          String(item.notebookId) === studySet;
        if (key(scoped) === key(id(target))) {
          const backings = list(target.comments).filter(row => row.type === 'LinkNote')
            .map(row => read(member(row))).filter(item => item && (id(item) === id(origin) || isReference(item)));
          if (backings.length !== 1) fail('SOURCE_UNAVAILABLE');
          note = backings[0];
        } else {
          note = read(scoped);
        }
        if (!note || (id(note) !== id(origin) && !isReference(note)) || note.summary || note.flashcard || hasSubmap(note) ||
            present(origin.parentNote) || (priorPlacement?.referenceId && priorPlacement.referenceId !== id(note)))
          fail('SOURCE_UNAVAILABLE');
        if (children(note).length) fail('SOURCE_HAS_CHILDREN');
        if (list(origin.comments).length) fail('SOURCE_UNAVAILABLE');
        const referenceContent = physical(note, deps);
        if (referenceContent[0] !== null && referenceContent[0] !== content[0]) fail('SOURCE_NOT_PHYSICAL');
        originProof = [id(origin),text(origin.notebookId),content,origin.noteTitle,referenceContent];
      }
      const owners = ownership(note, studySet);
      if (owners.some(owner => owner !== key(id(target))) ||
          (!owners.length && (note.hidden || !ungrouped(note) || String(note.notebookId) !== studySet))) fail('SOURCE_UNAVAILABLE');
      const validOriginOwners = [key(id(origin)), key(id(note)), ...(owners.length ? [key(id(target))] : [])];
      if (originOwners.some(owner => owner && !validOriginOwners.includes(key(owner)))) fail('SOURCE_UNAVAILABLE');
      return {note,origin,originProof,originOwners,content,merged:owners.length > 0};
    }
    function commentState(note) {
      const state = typeof note.commentState === 'function' ? note.commentState() : null;
      const comments = list(note.comments);
      const revision = state?.revision;
      if (typeof revision !== 'string' || !revision || state.ok !== true || String(state.noteid) !== id(note) ||
          !Array.isArray(state.comments) || state.comments.length !== comments.length ||
          !state.comments.every((row,i) => row?.index === i + 1)) unavailable();
      try {
        if (encodeURIComponent(revision).replace(/%[0-9A-F]{2}/g, 'x').length > 1024) unavailable();
      } catch (_) { unavailable(); }
      return {comments,revision,rows:protectedRead.readRows(note)};
    }
    function snapshot(priorPlacement) {
      assertControl();
      const target = host();
      const from = source(target, priorPlacement);
      const sourceId = id(from.note);
      const physicalId = id(from.origin);
      if ([key(sourceId),key(physicalId),key(id(target))].includes(key(anchorId))) throw new Error('BRIDGE_ANCHOR_MISMATCH');
      const roots = modelRoots();
      const tree = KnowledgeBaseOrganizationRuntime.bridgeSubtree(target, read, children);
      if (tree.some(([nodeId]) => nodeId === key(sourceId))) fail('SOURCE_PROTECTED');
      const parentId = id(from.note.parentNote);
      const parent = parentId ? read(parentId) : null;
      if (parentId && (!parent || parent.summary || !getTarget(parentId, studySet, deps))) fail('SOURCE_UNAVAILABLE');
      if (!from.merged) {
        const chain = ancestry(from.note, roots);
        if (chain.some(item => key(item.noteId) === key(id(target)))) fail('SOURCE_PROTECTED');
      }
      const placementKind = priorPlacement?.kind || (parent ? 'child' : from.merged ? 'retired' : 'root');
      const projectedRoots = rootOrder(roots);
      const oldParent = placementKind === 'child' ? read(priorPlacement?.parentId || parentId) : null;
      if (placementKind === 'child' && !oldParent) unavailable();
      const placement = {kind:placementKind,parentId:id(oldParent),
        parentPosition:oldParent ? ancestry(oldParent,projectedRoots) : null,
        siblings:oldParent ? names(children(oldParent)) : placementKind === 'root' ? projectedRoots : []};
      if (sourceId !== physicalId) placement.referenceId = sourceId;
      const targetState = commentState(target);
      const matches = targetState.comments.flatMap((row,index) =>
        row.type === 'LinkNote' && key(member(row)) === key(sourceId) ? [index] : []);
      const originalExcerpts = targetState.comments.filter(row => row.type === 'LinkNote' &&
        key(member(row)) !== key(sourceId)).map(row => {
        const backing = read(member(row));
        if (!backing && (row.q_hpic || row.q_htext)) unavailable();
        const content = backing && physical(backing,deps);
        const isExcerpt = content?.[0] != null || row.q_hpic || row.q_htext;
        return [member(row),content,isExcerpt && backing ? ownerFields(backing,studySet) : null];
      });
      const targetParent = target.parentNote && read(id(target.parentNote));
      const targetSiblings = targetParent ? names(children(targetParent)) : roots;
      // MbBookNote exposes hashtags; MNNote.tags is a wrapper getter with a UI fallback.
      const targetMeta = [target.noteTitle,target.colorIndex,target.fillIndex,
        present(target.hashtags) ? list(target.hashtags).map(text) : [],
        id(target.parentNote),physical(target,deps),targetSiblings];
      const targetProof = [targetMeta,tree,targetState.rows,originalExcerpts];
      const sourceProof = [from.content,from.note.noteTitle,from.merged,parentId,projectedRoots.includes(sourceId),placement,
        protectedRead.readRows(from.note)];
      if (from.originProof) sourceProof.push(from.originProof,from.originOwners);
      const protectedStateValid = tree.every(([, , node]) => node.studySetId === studySet) &&
        originalExcerpts.every(([, , owners]) => !owners || (
          owners.map(key).includes(key(id(target))) && owners.every(owner => !owner || key(owner) === key(id(target)))));
      return {target,from,sourceId,physicalId,parent,placement,matches,targetMeta,targetProof,sourceProof,tree,targetState,protectedStateValid,
        targetDigest:hash(deps,targetProof),sourceDigest:hash(deps,sourceProof)};
    }
    const details = snap => ({
      targetNoteId:id(snap.target),resultNoteId:id(snap.target),sourceNoteId:snap.physicalId,
      sourceParentNoteId:id(snap.parent) || null,
      sourceOwnerNoteId:snap.from.merged ? id(snap.target) : null,
      excerptIndex:snap.matches.length === 1 ? snap.matches[0] + 1 : null,
      targetRevision:snap.targetState.revision,targetCommentCount:snap.targetState.comments.length,
      targetChildIdsHash:hash(deps,snap.tree[0][1].slice().sort()),
      targetSubtreeHash:hash(deps,snap.tree.map(([nodeId,childIds]) => [nodeId,childIds])),
    });
    function allowed() {
      try {
        const app = deps.getApplication();
        const platform = Number.isInteger(app?.osType) && ['iPadOS','iPhoneOS','macOS'][app.osType];
        const fingerprint = candidateStamp?.fingerprint;
        const record = deps.readReceipt(directory + 'merge-single-excerpt-allow.json');
        return Boolean(typeof app?.appVersion === 'string' && app.appVersion.trim() &&
          typeof app.build === 'string' && app.build.trim() && platform && /^[a-f0-9]{64}$/.test(fingerprint || '') &&
          Array.isArray(record?.entries) && record.entries.some(entry =>
            entry?.studySetId === studySet && ['isolated','verified'].includes(entry.scope) &&
            entry.appVersion === app.appVersion && entry.appBuild === app.build &&
            entry.platform === platform && entry.candidateFingerprint === fingerprint));
      } catch (_) { return false; }
    }
    const journal = (phase, payload = {}) => save(intentFile,{phase,rpcId,studySetId:studySet,...payload},deps);
    let initial = snapshot();
    if (!initial.protectedStateValid) unavailable();
    const pending = deps.readReceipt(intentFile);
    if (pending && pending.phase !== 'closed') {
      const previous = deps.readReceipt(deps.receiptPath(context,pending.rpcId));
      const samePair = pending.targetNoteId === id(initial.target) && pending.sourceNoteId === initial.physicalId;
      const observed = samePair && snapshot(pending.placement);
      if (!previous || previous.studySetId !== studySet || previous.targetNoteId !== id(initial.target) ||
          previous.sourceNoteId !== initial.physicalId || !previous.mergeEvidence ||
          !['completed','error'].includes(previous.state) || previous.requiresUndo ||
          !observed || !same(previous.mergeEvidence,[observed.targetDigest,observed.sourceDigest])) {
        const error = new Error('BRIDGE_MERGE_RECONCILIATION_REQUIRED');
        error.receipt = {changed:null,requiresUndo:true,excerptIndex:details(initial).excerptIndex};
        throw error;
      }
      journal('closed');
    }
    if (initial.from.merged || initial.matches.length) {
      if (initial.from.merged && same(initial.matches,[0]) && !initial.parent &&
          !initial.sourceProof[4]) {
        return {...details(initial),mode:params.mode,mergeStatus:'alreadyMerged',changed:false,canMerge:false};
      }
      const error = new Error('BRIDGE_MERGE_RECONCILIATION_REQUIRED');
      error.receipt = {changed:null,excerptIndex:details(initial).excerptIndex};
      throw error;
    }
    if (list(initial.from.note.comments).length !== 0) fail('SOURCE_UNAVAILABLE');
    const ready = allowed();
    const manager = deps.undoManager();
    const alreadyGrouped = () => deps.undoDepth() > 0;
    const canStartGroup = () => !alreadyGrouped() &&
      typeof manager?.undoGrouping === 'function' && typeof manager?.undo === 'function' &&
      typeof manager?.canUndo === 'function' && typeof manager?.canRedo === 'function' &&
      manager.canUndo() === false && manager.canRedo() === false;
    if (params.mode === 'preview') return {...details(initial),mode:'preview',mergeStatus:'previewed',changed:false,
      canMerge:ready && canStartGroup(),writeErrorCode:!ready ? 'BRIDGE_MERGE_WRITE_DISABLED'
        : canStartGroup() ? null : 'BRIDGE_MERGE_UNDO_UNAVAILABLE',
      previewEvidence:[initial.targetDigest,initial.sourceDigest]};

    if (params.previewRpcId === rpcId) fail('PREVIEW_MISMATCH');
    const preview = deps.readReceipt(deps.receiptPath(context,params.previewRpcId));
    const proposed = [params.expectedTargetRevision,params.expectedTargetCommentCount,
      params.expectedChildIdsHash,params.expectedTargetSubtreeHash];
    const signature = receipt => [receipt.targetRevision,receipt.targetCommentCount,
      receipt.targetChildIdsHash,receipt.targetSubtreeHash];
    if (!preview || preview.rpcId !== params.previewRpcId || preview.anchorNoteId !== anchorId ||
        preview.state !== 'completed' || preview.action !== params.action || preview.mode !== 'preview' ||
        preview.mergeStatus !== 'previewed' || preview.studySetId !== studySet || preview.targetNoteId !== id(initial.target) ||
        preview.sourceNoteId !== initial.physicalId || !same(signature(preview),proposed) ||
        !Array.isArray(preview.previewEvidence)) fail('PREVIEW_MISMATCH');
    if (!ready) fail('WRITE_DISABLED');
    function recheck(snap) {
      if (!same(signature(details(snap)),proposed) || preview.previewEvidence[0] !== snap.targetDigest) fail('TARGET_CHANGED');
      if (preview.previewEvidence[1] !== snap.sourceDigest) fail('SOURCE_CHANGED');
      if (!allowed()) fail('WRITE_DISABLED');
    }
    recheck(initial);
    const wrapped = deps.wrapNote(initial.target);
    if (!canStartGroup() || typeof wrapped?.merge !== 'function' ||
        typeof template.moveCommentsArrToField !== 'function') fail('UNDO_UNAVAILABLE');

    const placement = initial.placement;
    function afterWrite(snap, newRow) {
      const expectedSiblings = placement.siblings.filter(value => value !== initial.sourceId);
      const expectedProof = initial.targetProof.slice();
      expectedProof[0] = initial.targetMeta.slice();
      expectedProof[0][6] = initial.targetMeta[6].filter(value => value !== initial.sourceId);
      expectedProof[2] = [newRow,...initial.targetState.rows];
      if (!snap.from.merged || snap.parent || snap.sourceProof[4] || !same(snap.matches,[0]) ||
          !snap.protectedStateValid || !same(snap.placement.parentPosition,placement.parentPosition) ||
          !same(snap.sourceProof.slice(0,2),initial.sourceProof.slice(0,2)) ||
          !same(snap.sourceProof.slice(6,8),initial.sourceProof.slice(6,8)) ||
          !same(snap.placement.siblings,expectedSiblings) || !same(snap.targetProof,expectedProof)) {
        fail('RESULT_UNVERIFIED');
      }
    }
    journal('running',{targetNoteId:id(initial.target),sourceNoteId:initial.physicalId,placement,previewEvidence:preview.previewEvidence});
    let accepts = true, calls = 0, attempted = false, failure, added;
    try {
      manager.undoGrouping('MNKB mergeSingleExcerpt ' + rpcId, studySet, () => {
        if (!accepts || ++calls !== 1) return;
        try {
          initial = snapshot(placement);
          recheck(initial);
          const target = deps.wrapNote(initial.target);
          const oldSource = deps.wrapNote(initial.from.note);
          if (!target || id(target) !== id(initial.target) || !oldSource || id(oldSource) !== initial.sourceId)
            fail('NATIVE_STATE_UNAVAILABLE');
          attempted = true;
          target.merge(oldSource);
          const mergedTarget = host();
          const mergedSource = source(mergedTarget, placement);
          const withNew = commentState(mergedTarget);
          const index = initial.targetState.rows.length;
          const row = withNew.comments[index];
          if (!mergedSource.merged || withNew.rows.length !== index + 1 ||
              !same(withNew.rows.slice(0,index),initial.targetState.rows) ||
              row?.type !== 'LinkNote' || member(row) !== initial.sourceId) fail('RESULT_UNVERIFIED');
          const remainingParent = id(mergedSource.note.parentNote);
          if (remainingParent) {
            const oldParent = read(placement.parentId);
            if (!oldParent || remainingParent !== id(oldParent) ||
                String(mergedSource.note.groupNoteId) !== id(mergedTarget) ||
                !same(ancestry(oldParent,rootOrder()),placement.parentPosition) ||
                !same(names(children(oldParent)),placement.siblings) ||
                !deps.detachSource(mergedSource.note,mergedTarget,oldParent)) fail('RESULT_UNVERIFIED');
            const reloadedParent = read(placement.parentId);
            if (!reloadedParent || id(read(initial.sourceId)?.parentNote) ||
                !same(ancestry(reloadedParent,rootOrder()),placement.parentPosition) ||
                !same(names(children(reloadedParent)),placement.siblings.filter(value => value !== initial.sourceId)))
              fail('RESULT_UNVERIFIED');
          }
          const originalTitle = String(initial.targetMeta[0] || '');
          const sourceTitle = String(initial.sourceProof[1] || '');
          const mergedTitle = String(mergedTarget.noteTitle || '');
          const movedTarget = deps.wrapNote(host());
          if (mergedTitle !== originalTitle) {
            if (!sourceTitle || ![originalTitle + sourceTitle, originalTitle + ' ' + sourceTitle,
              originalTitle + '\n' + sourceTitle].includes(mergedTitle)) fail('RESULT_UNVERIFIED');
            movedTarget.noteTitle = originalTitle;
          }
          added = withNew.rows[index];
          if (!template.moveCommentsArrToField(movedTarget,[index],'摘录',false)) fail('RESULT_UNVERIFIED');
          afterWrite(snapshot(placement),added);
        } catch (error) { failure = error; }
      });
      accepts = false;
      if (failure) throw failure;
      if (calls !== 1 || !attempted || added === undefined) fail('UNDO_NOT_ENTERED');
      if (deps.saveDatabase() === false) throw new Error('BRIDGE_DATABASE_SAVE_FAILED');
      const persisted = snapshot(placement);
      afterWrite(persisted,added);
      let refreshStatus = 'completed';
      try { deps.refreshStudySet(studySet); } catch (_) { refreshStatus = 'failed'; }
      return {...details(persisted),mode:'merge',mergeStatus:'merged',changed:true,refreshStatus,
        mergeEvidence:[persisted.targetDigest,persisted.sourceDigest],afterJournal:() => journal('closed')};
    } catch (error) {
      accepts = false;
      let restored;
      try {
        let current;
        // A malformed post-merge link or mapping can make the snapshot
        // unreadable. Undo the isolated write before checking the original.
        if (attempted) {
          try { current = snapshot(placement); } catch (_) {}
        }
        if (attempted && !matchesInitial(current)) {
          env.assertContext();
          if (alreadyGrouped() || manager.canUndo() !== true || manager.canRedo() !== false) fail('ROLLBACK_UNVERIFIED');
          manager.undo();
          current = snapshot(placement);
          if (!matchesInitial(current) || deps.saveDatabase() === false) fail('ROLLBACK_UNVERIFIED');
          current = snapshot(placement);
          if (!matchesInitial(current)) fail('ROLLBACK_UNVERIFIED');
        }
        restored = !attempted || matchesInitial(current);
      } catch (_) { restored = false; }
      if (!restored) {
        const unknown = new Error('BRIDGE_MERGE_ROLLBACK_UNVERIFIED');
        unknown.receipt = {targetNoteId:id(initial.target),sourceNoteId:initial.physicalId,changed:null,requiresUndo:true};
        throw unknown;
      }
      error.receipt = {targetNoteId:id(initial.target),sourceNoteId:initial.physicalId,changed:false,requiresUndo:false,
        mergeEvidence:[initial.targetDigest,initial.sourceDigest]};
      error.afterJournal = () => journal('closed');
      throw error;
    }

    function matchesInitial(snap) {
      return snap && snap.targetDigest === initial.targetDigest && snap.sourceDigest === initial.sourceDigest;
    }
  }
  return {run};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseBridgeMergeSingleExcerpt;
