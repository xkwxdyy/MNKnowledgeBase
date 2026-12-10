/* One physical document excerpt, one native merge, one isolated undo group. */
var KnowledgeBaseBridgeMergeSingleExcerpt = (() => {
  'use strict';
  const candidateStamp = null;
  const activeDatabases = new Set();
  const id = note => String(note?.noteId || '');
  const key = value => String(value || '').toUpperCase();
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const member = row => String(row.noteid || row.noteId || '');
  const ungrouped = note => !note.groupNoteId || key(note.groupNoteId) === key(id(note));
  const fail = code => { throw new Error('BRIDGE_MERGE_' + code); };
  const unavailable = () => fail('NATIVE_STATE_UNAVAILABLE');
  function list(value) {
    if (!value || !Number.isSafeInteger(value.length) || value.length < 0) unavailable();
    return Array.from(value);
  }
  const children = note => list(note.childNotes);
  const names = items => items.map(item => {
    const value = id(item);
    if (!value) unavailable();
    return value;
  });
  const hash = (deps, value) => deps.digest(JSON.stringify(value));

  function lookup(deps, requested) {
    const alternate = key(requested);
    const exact = deps.getNote(requested);
    const canonical = alternate !== requested && deps.getNote(alternate);
    if (exact && canonical && id(exact) !== id(canonical)) unavailable();
    const found = exact || canonical;
    return found && key(id(found)) === alternate ? found : null;
  }
  function ownerFields(note, studySet) {
    if (typeof note.realGroupNoteIdForTopicId !== 'function') unavailable();
    return [String(note.groupNoteId || ''),String(note.realGroupNoteIdForTopicId(studySet) || '')];
  }
  function ownership(note, studySet) {
    return [...new Set(ownerFields(note,studySet).map(key)
      .filter(value => value && value !== key(id(note))))];
  }
  function physical(note, deps) {
    const snapshot = KnowledgeBaseMergeTransaction.bridgeExcerptSnapshot(note);
    const picture = note.excerptPic;
    if (picture && String(picture) !== '[object NSNull]') {
      const selections = list(picture.selLst);
      const media = picture.paint && deps.getMedia(picture.paint);
      if (!selections.length || selections.some(selection => !selection.rect || !selection.imgRect) ||
          !media || Number(media.length) < 1 || !Number.isFinite(Number(media.length))) fail('SOURCE_NOT_PHYSICAL');
      snapshot.push(String(picture.paint));
    }
    return snapshot;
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

    function modelRoots() {
      const topic = deps.getTopic();
      if (!topic || String(topic.topicId) !== studySet) unavailable();
      const roots = names(list(topic.notes).filter(note => String(note.notebookId) === studySet &&
        !note.parentNote && !note.hidden && ungrouped(note) && !note.flashcard));
      if (new Set(roots.map(key)).size !== roots.length) unavailable();
      return roots;
    }
    function rootOrder(roots = modelRoots()) {
      const nodes = list(deps.getMindMapNodes()).filter(node => !node.parentNode);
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
          note.childMindMap || ownership(note, studySet).length) fail('TARGET_UNAVAILABLE');
      ancestry(note, modelRoots());
      return note;
    }
    function source(target) {
      const note = read(params.sourceNoteId);
      if (!note || note.summary || note.flashcard || note.childMindMap ||
          (note.originNoteId && key(note.originNoteId) !== key(id(note)))) fail('SOURCE_UNAVAILABLE');
      if (children(note).length) fail('SOURCE_HAS_CHILDREN');
      const content = physical(note, deps);
      if (content[0] === null || !String(note.docMd5 || '').trim() ||
          note.startPage == null || !Number.isSafeInteger(Number(note.startPage)) || Number(note.startPage) < 0 ||
          (!note.excerptPic && (!note.startPos || !note.endPos))) fail('SOURCE_NOT_PHYSICAL');
      const owners = ownership(note, studySet);
      if (owners.some(owner => owner !== key(id(target))) ||
          (!owners.length && (note.hidden || !ungrouped(note) || String(note.notebookId) !== studySet))) fail('SOURCE_UNAVAILABLE');
      return {note,content,merged:owners.length > 0};
    }
    function commentState(note) {
      const state = note.commentState?.();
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
      const from = source(target);
      const sourceId = id(from.note);
      if ([key(sourceId),key(id(target))].includes(key(anchorId))) throw new Error('BRIDGE_ANCHOR_MISMATCH');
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
      const targetMeta = [target.noteTitle,target.colorIndex,target.fillIndex,list(target.tags || []),
        id(target.parentNote),physical(target,deps),targetSiblings];
      const targetProof = [targetMeta,tree,targetState.rows,originalExcerpts];
      const sourceProof = [from.content,from.note.noteTitle,from.merged,parentId,projectedRoots.includes(sourceId),placement,
        protectedRead.readRows(from.note)];
      const protectedStateValid = tree.every(([, , node]) => node.studySetId === studySet) &&
        originalExcerpts.every(([, , owners]) => !owners || (
          owners.map(key).includes(key(id(target))) && owners.every(owner => !owner || key(owner) === key(id(target)))));
      return {target,from,sourceId,parent,placement,matches,targetMeta,targetProof,sourceProof,tree,targetState,protectedStateValid,
        targetDigest:hash(deps,targetProof),sourceDigest:hash(deps,sourceProof)};
    }
    const details = snap => ({
      targetNoteId:id(snap.target),resultNoteId:id(snap.target),sourceNoteId:snap.sourceId,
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
      const samePair = pending.targetNoteId === id(initial.target) && pending.sourceNoteId === initial.sourceId;
      const observed = samePair && snapshot(pending.placement);
      if (!previous || previous.studySetId !== studySet || previous.targetNoteId !== id(initial.target) ||
          previous.sourceNoteId !== initial.sourceId || !previous.mergeEvidence ||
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
    if (initial.from.note.comments?.length !== 0) fail('SOURCE_UNAVAILABLE');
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
        preview.sourceNoteId !== initial.sourceId || !same(signature(preview),proposed) ||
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
          !same(snap.sourceProof[6],initial.sourceProof[6]) ||
          !same(snap.placement.siblings,expectedSiblings) || !same(snap.targetProof,expectedProof)) {
        fail('RESULT_UNVERIFIED');
      }
    }
    journal('running',{targetNoteId:id(initial.target),sourceNoteId:initial.sourceId,placement,previewEvidence:preview.previewEvidence});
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
          const mergedSource = source(mergedTarget);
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
        let current = attempted && snapshot(placement);
        if (attempted && !matchesInitial(current)) {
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
        unknown.receipt = {targetNoteId:id(initial.target),sourceNoteId:initial.sourceId,changed:null,requiresUndo:true};
        throw unknown;
      }
      error.receipt = {targetNoteId:id(initial.target),sourceNoteId:initial.sourceId,changed:false,requiresUndo:false,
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
