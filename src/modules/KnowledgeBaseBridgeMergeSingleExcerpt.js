/* One physical document excerpt, one native merge, one isolated undo group. */
var KnowledgeBaseBridgeMergeSingleExcerpt = (() => {
  'use strict';
  const candidateStamp = null;
  const activeDatabases = new Set();
  const undoGroupWillBegin = 'MbUndoManagerWillBeginUndoGroupNotification';
  const undoGroupDidEnd = 'MbUndoManagerDidEndUndoGroupNotification';
  let UndoGroupObserver;
  const present = value => {
    if (value == null || value === false || value === '') return false;
    try { return !['[object NSNull]', '<null>'].includes(String(value)); }
    catch (_) { return true; }
  };
  const text = value => present(value) ? String(value) : '';
  const id = note => text(note?.noteId);
  const key = value => String(value || '').toUpperCase();
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const member = row => text(row.noteid) || text(row.noteId);
  const ungrouped = note => !text(note.groupNoteId) || key(note.groupNoteId) === key(id(note));
  const evidenceVersion = 2;
  const targetAPI = () => typeof KnowledgeBaseExcerptTarget !== 'undefined' ? KnowledgeBaseExcerptTarget
    : require('./KnowledgeBaseExcerptTarget');
  const isHidden = note => note.hidden && present(note.hidden);
  const imageDiagnostics = new Map([
    ['invalid-native-excerpt-selection','image_selection_invalid'],
    ['invalid-native-excerpt-media','image_media_unreadable'],
    ['invalid-native-excerpt-hash','image_hash_missing'],
  ]);
  const fail = (code, sourceDiagnostic) => {
    const error = new Error('BRIDGE_MERGE_' + code);
    if (sourceDiagnostic) error.receipt = {sourceDiagnostic};
    throw error;
  };
  const rejectSource = diagnostic => fail('SOURCE_UNAVAILABLE',diagnostic);
  const unavailable = () => fail('NATIVE_STATE_UNAVAILABLE');
  function nativeList(value) {
    if (typeof value !== 'string' && Number.isSafeInteger(value?.length) && value.length >= 0) return Array.from(value);
    if (typeof value?.objectAtIndex === 'function') {
      const count = typeof value.count === 'function' ? value.count() : value.count;
      if (Number.isSafeInteger(count) && count >= 0) return Array.from({length:count}, (_, index) => value.objectAtIndex(index));
    }
    return null;
  }
  function list(value) {
    return nativeList(value) || unavailable();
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
  function ownerFields(note, studySet, referenceOrigin = '') {
    if (typeof note.realGroupNoteIdForTopicId !== 'function') unavailable();
    const scoped = text(note.realGroupNoteIdForTopicId(studySet));
    // An unresolved scoped accessor can echo the physical original. The
    // explicit groupNoteId still supplies the actual owner's identity.
    return [text(note.groupNoteId),key(scoped) === key(referenceOrigin) ? '' : scoped];
  }
  function ownership(note, studySet, originId = '') {
    return [...new Set(ownerFields(note,studySet,originId).map(key)
      .filter(value => value && value !== key(id(note))))];
  }
  function rejectHostExcerpt(noteId, diagnostic) {
    const failure = new Error('BRIDGE_MERGE_HOST_EXISTING_EXCERPT_INVALID');
    failure.receipt = {sourceDiagnostic:'host_existing_excerpt_'+diagnostic, hostExcerptNoteId:noteId};
    throw failure;
  }
  function physical(note, deps, hostExcerpt = false) {
    try {
      const snapshot = KnowledgeBaseMergeTransaction.verifiedBridgeExcerptSnapshot(note, deps.getMedia);
      if (present(note.excerptPic)) snapshot.push(text(note.excerptPic.paint).trim());
      return snapshot;
    } catch (error) {
      const diagnostic = imageDiagnostics.get(error?.message) || 'excerpt_snapshot_unreadable';
      if (hostExcerpt) rejectHostExcerpt(id(note),diagnostic);
      fail('SOURCE_NOT_PHYSICAL',diagnostic);
    }
  }

  function field(map, name) {
    if (!present(map) || ['__proto__','constructor','prototype'].includes(name)) return undefined;
    return typeof map.objectForKey === 'function' ? map.objectForKey(name) : map[name];
  }

  function nativeBool(value) {
    // Accept both boolean and numeric JSB representations of these flags.
    if (value === true || value === 1) return true;
    if (value === false || value === 0) return false;
    return null;
  }
  function hasUndoMethod(manager, name) {
    try { return typeof manager?.[name] === 'function'; }
    catch (_) { return false; }
  }
  function readUndoFlag(manager, name) {
    let hasMethod = false;
    try {
      hasMethod = typeof manager?.[name] === 'function';
      const value = hasMethod ? manager[name]() : undefined;
      return {hasMethod, type: value === null ? 'null' : typeof value,
        value: typeof value === 'boolean' || Number.isFinite(value) ? value : null};
    } catch (_) { return {hasMethod, type:'throws', value:null}; }
  }
  function undoCenter() {
    if (typeof JSB === 'undefined' || typeof JSB.defineClass !== 'function' ||
        typeof NSNotificationCenter === 'undefined') return null;
    const center = NSNotificationCenter.defaultCenter();
    return typeof center?.addObserverSelectorName === 'function' && typeof center?.removeObserver === 'function'
      ? center : null;
  }
  function watchUndoGroup(center, handler) {
    if (!UndoGroupObserver) UndoGroupObserver = JSB.defineClass('MNKBSingleExcerptUndoObserver : NSObject', {
      onUndoGroupNotification: function (notification) { self.undoGroupHandler?.(notification); },
    });
    const observer = UndoGroupObserver.new();
    observer.undoGroupHandler = handler;
    const stop = () => {
      observer.undoGroupHandler = null;
      center.removeObserver(observer);
    };
    try {
      center.addObserverSelectorName(observer, 'onUndoGroupNotification:', undoGroupWillBegin);
      center.addObserverSelectorName(observer, 'onUndoGroupNotification:', undoGroupDidEnd);
    } catch (error) { stop(); throw error; }
    return stop;
  }

  function assertDocumentNotebook(origin, topic, studySet, deps) {
    const notebookId = text(origin.notebookId);
    const docMd5 = text(origin.docMd5);
    const document = notebookId && deps.getNotebook(notebookId);
    if (topic?.flags !== 2) rejectSource('doc_topic_flags');
    if (text(topic.topicId) !== studySet) rejectSource('doc_topic_identity');
    if (!document) rejectSource('doc_notebook_missing');
    if (document.flags !== 1) rejectSource('doc_notebook_flags');
    if (key(document.topicId) !== key(notebookId)) rejectSource('doc_notebook_identity');
    if (!docMd5 || text(document.mainDocMd5) !== docMd5) rejectSource('doc_md5_mismatch');
    const groups = field(topic?.options, 'bookGroupNotes');
    const boundId = text(field(field(groups, docMd5), 'notebookId'));
    if (boundId && key(boundId) !== key(notebookId)) rejectSource('doc_group_mismatch');
    // MbTopic exposes documents as MbBook objects and docList as pipe-separated IDs.
    const mounted = nativeList(topic.documents)?.some(doc => text(doc?.docMd5) === docMd5) ||
      text(topic.docList).split('|').includes(docMd5);
    if (!mounted) rejectSource('doc_not_mounted');
    if (boundId) return true;
    const originals = nativeList(document.notes);
    if (!originals || originals.filter(note => key(id(note)) === key(id(origin)) &&
        key(note?.notebookId) === key(notebookId) && text(note.docMd5) === docMd5).length !== 1)
      rejectSource('doc_origin_not_in_notebook');
    const notebooks = nativeList(deps.allNotebooks?.());
    if (!notebooks) rejectSource('doc_notebook_inventory_unreadable');
    const matching = notebooks.filter(note => note?.flags === 1 && text(note.mainDocMd5) === docMd5);
    if (matching.length > 1) rejectSource('doc_notebook_ambiguous');
    if (matching.length !== 1 || key(matching[0].topicId) !== key(notebookId))
      rejectSource('doc_notebook_inventory_mismatch');
    return false;
  }

  function documentReference(origin, target, topic, studySet, scoped, hasGroup, deps) {
    const read = requested => lookup(deps,requested);
    const originId = key(id(origin));
    const isReference = item => item && key(item.originNoteId) === originId && text(item.notebookId) === studySet;
    const scopedToHost = key(scoped) === key(id(target));
    const unresolved = !scoped || key(scoped) === originId;
    const linked = () => list(target.comments).filter(row => row.type === 'LinkNote').map(row => read(member(row)));
    let note;
    if (scopedToHost) {
      const backings = linked().filter(item => isReference(item) || (hasGroup && key(id(item)) === originId));
      if (backings.length !== 1) rejectSource('doc_host_link_mismatch');
      note = backings[0];
    } else if (!unresolved) {
      note = read(scoped);
      if (!note) rejectSource('doc_scoped_missing');
      if (!isReference(note)) rejectSource('doc_reference_identity');
    }
    const notes = nativeList(topic.notes);
    if (!notes) rejectSource('doc_reference_inventory_unreadable');
    const candidates = notes.filter(isReference);
    // A retired reference can leave topic.notes after merge. Require
    // actual host ownership before using an attached link as evidence.
    const attached = linked().filter(item => isReference(item) &&
      ownership(item,studySet,id(origin)).includes(key(id(target))));
    for (const item of attached)
      if (!candidates.some(candidate => key(id(candidate)) === key(id(item)))) candidates.push(item);
    if (candidates.length > 1) rejectSource('doc_reference_ambiguous');
    if (note && key(id(note)) === originId && !candidates.length) return note;
    if (!candidates.length) rejectSource('doc_reference_missing');
    const reference = read(id(candidates[0]));
    if (!isReference(reference) || (note && id(note) !== id(reference))) rejectSource('doc_reference_identity');
    return reference;
  }

  function resolveDocumentReference(origin, target, topic, deps) {
    const studySet = text(target.notebookId);
    const hasGroup = assertDocumentNotebook(origin,topic,studySet,deps);
    const originOwners = ownerFields(origin,studySet);
    const note = documentReference(origin,target,topic,studySet,originOwners[1],hasGroup,deps);
    return {note,originOwners};
  }

  function run(params, env) {
    const database = env.context.database;
    if (activeDatabases.has(database)) fail('RECONCILIATION_REQUIRED');
    activeDatabases.add(database);
    const release = () => { activeDatabases.delete(database); };
    let waiting = false;
    try {
      const result = runExclusive(params,env);
      waiting = typeof result?.then === 'function';
      return waiting ? result.finally(release) : result;
    } finally { if (!waiting) release(); }
  }
  function runExclusive(params, env) {
    const { deps, context, anchorId, rpcId, save, assertControl } = env;
    const studySet = context.studySetId;
    const directory = context.database + '/data/mnkb-organization/bridge-rpc/';
    const intentFile = directory + 'merge-single-excerpt-intent.json';
    const read = requested => lookup(deps, requested);
    const template = deps.getTemplate();
    const protectedRead = KnowledgeBaseSummaryCard, positions = targetAPI();
    let stage = 'preview_snapshot', failedChecks = null, modelRootCount = null, mindmapRootCount = null, partitionViolations = null;
    let changedFields = [];
    let viewStillStale = false;
    let opened = false, closed = false, polluted = false, inCallback = false, emptyUndoStacks = false;

    function verify(checks, code = 'RESULT_UNVERIFIED') {
      const failed = Object.keys(checks).filter(name => !checks[name]);
      if (!failed.length) return;
      failedChecks = failed.join(',');
      fail(code);
    }
    function mergeDiagnostic(error) {
      const message = error?.message;
      const causeError = typeof message === 'string' && message ? message.slice(0,256) : 'Error';
      return {stage,causeError,failedChecks,opened,closed,polluted,emptyUndoStacks,modelRootCount,mindmapRootCount,
        ...(partitionViolations ? {partitionViolations:partitionViolations.slice(0,3)} : {}),
        ...(changedFields.length ? {changedFields} : {})};
    }

    function position(readPosition, code = 'NATIVE_STATE_UNAVAILABLE') {
      try { return readPosition(); }
      catch (error) {
        if (error?.violations?.length) partitionViolations = error.violations;
        verify({[error.message]:false},code);
      }
    }
    function targetFailure(failedCheck, evidence) {
      const phase = ['preview_snapshot','before_merge'].includes(stage) ? 'merge_preflight' : 'merge_readback';
      const error = new Error('BRIDGE_MERGE_TARGET_UNAVAILABLE');
      error.receipt = {changed:false,targetDiagnostic:{phase,failedCheck,
        ...(evidence?.unavailableReason ? {reason:evidence.unavailableReason} : {})}};
      throw error;
    }
    function host() {
      const note = read(params.noteId);
      const reason = positions.explainWritable(note, id(note), studySet);
      if (reason) targetFailure(reason);
      return note;
    }
    function source(target, priorPlacement, topic, classify) {
      const origin = read(params.sourceNoteId);
      if (!origin) { classify([]); rejectSource('source_missing'); }
      if (origin.summary || origin.flashcard) rejectSource('source_card_kind');
      if (text(origin.originNoteId) && key(origin.originNoteId) !== key(id(origin))) rejectSource('source_is_reference');
      const documentSource = text(origin.notebookId) !== studySet;
      const document = documentSource ? resolveDocumentReference(origin,target,topic,deps) : null;
      classify(document && document.note !== origin ? [origin,document.note] : [origin]);
      if (children(origin).length) fail('SOURCE_HAS_CHILDREN');
      const content = physical(origin, deps);
      if (content[0] === null) fail('SOURCE_NOT_PHYSICAL','source_excerpt_missing');
      if (!text(origin.docMd5).trim()) fail('SOURCE_NOT_PHYSICAL','source_doc_md5_missing');
      if (!present(origin.startPage) || !Number.isSafeInteger(Number(origin.startPage)) || Number(origin.startPage) < 0)
        fail('SOURCE_NOT_PHYSICAL','source_page_invalid');
      if (!present(origin.excerptPic) && (!text(origin.startPos) || !text(origin.endPos)))
        fail('SOURCE_NOT_PHYSICAL','source_text_positions_missing');
      let note = origin, originProof = null, originOwners = [];
      if (documentSource) {
        // A document excerpt is stored outside the study set. Its native
        // scoped mapping and the outline card's reverse origin must agree.
        ({note,originOwners} = document);
        if (note.summary || note.flashcard) rejectSource('doc_reference_card_kind');
        if (positions.parentOf(origin) !== '') rejectSource('doc_origin_has_parent');
        if (priorPlacement?.referenceId && priorPlacement.referenceId !== id(note))
          rejectSource('doc_reference_changed');
        if (children(note).length) fail('SOURCE_HAS_CHILDREN');
        if (list(origin.comments).length) rejectSource('doc_origin_has_comments');
        const referenceContent = physical(note, deps);
        if (referenceContent[0] !== null && referenceContent[0] !== content[0])
          fail('SOURCE_NOT_PHYSICAL','doc_reference_excerpt_mismatch');
        originProof = [id(origin),text(origin.notebookId),content,origin.noteTitle,referenceContent];
      }
      const owners = ownership(note, studySet, note !== origin ? id(origin) : '');
      if (owners.some(owner => owner !== key(id(target)))) rejectSource('source_owner_mismatch');
      if (!owners.length && isHidden(note)) rejectSource('source_hidden');
      if (!owners.length && (!ungrouped(note) || text(note.notebookId) !== studySet))
        rejectSource('source_notebook_mismatch');
      const validOriginOwners = [key(id(origin)), key(id(note)), ...(owners.length ? [key(id(target))] : [])];
      if (originOwners.some(owner => owner && !validOriginOwners.includes(key(owner)))) rejectSource('doc_origin_owner_mismatch');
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
    function snapshot(prior, during = null, includeRetiredView = false) {
      assertControl();
      partitionViolations = null;
      const target = host();
      const liveTopic = deps.getTopic();
      const topic = {topicId:liveTopic?.topicId, notes:list(liveTopic?.notes),
        flags:liveTopic?.flags, options:liveTopic?.options, documents:liveTopic?.documents, docList:liveTopic?.docList};
      verify({partition_membership:topic.topicId === studySet},'NATIVE_STATE_UNAVAILABLE');
      const reverse = positions.reverseMembers(topic.notes.filter(note => text(note.notebookId) === studySet));
      if (positions.isEntrance(target,reverse)) targetFailure('submap_root');
      let classification, classificationStarted = false;
      function classify(sources) {
        classificationStarted = true;
        for (const [index,raw] of sources.entries()) {
          if (positions.isEntrance(raw,reverse)) rejectSource(index ? 'doc_reference_submap_root' : 'source_submap_root');
        }
        const retired = during && during !== 'undo' && sources.at(-1);
        const cached = during && initial.classification.map(evidence =>
          retired && evidence.noteId === id(retired) && positions.parentOf(retired) === '' && positions.mapIdOf(retired) === ''
            ? {...evidence,mapId:''} : evidence);
        classification = positions.classifyMany([target,...sources],context,deps,reverse,cached || null);
        const [hostEvidence,...sourceEvidence] = classification;
        if (hostEvidence.isSubMapRoot !== false)
          targetFailure(hostEvidence.isSubMapRoot ? 'submap_root' : 'submap_state_unavailable',hostEvidence);
        if (ownership(target,studySet).length) targetFailure('scoped_owner');
        for (const [index, evidence] of sourceEvidence.entries()) {
          if (evidence.isSubMapRoot !== false)
            rejectSource((index ? 'doc_reference' : 'source') +
              (evidence.isSubMapRoot ? '_submap_root' : '_submap_state_unavailable'));
        }
      }
      let from;
      try { from = source(target, prior, topic, classify); }
      catch (error) { if (!classificationStarted) classify([]); throw error; }
      const sourceId = id(from.note), physicalId = id(from.origin);
      if ([key(sourceId),key(physicalId),key(id(target))].includes(key(anchorId))) throw new Error('BRIDGE_ANCHOR_MISMATCH');
      const hostMap = classification[0].mapId;
      const sourceMap = positions.mapIdOf(from.note);
      const parentId = positions.parentOf(from.note);
      verify({source_placement:parentId !== null},'NATIVE_STATE_UNAVAILABLE');
      const parent = parentId ? read(parentId) : null;
      const parentCheck = parentId && positions.explainWritable(parent,parentId,studySet);
      if (parentCheck) rejectSource('source_parent_unavailable');
      if (during === 'merge' && parentId && !topic.notes.some(raw => id(raw) === sourceId)) topic.notes.push(from.note);
      const inventory = position(() => positions.model(topic,studySet,during === 'merge' && parentId ? sourceId : '',reverse));
      position(() => positions.assertClosure(inventory,{host:id(target),source:sourceId,hostMap,sourceMap}));
      const indexedSource = inventory.rawOf(sourceId);
      verify({source_placement:!indexedSource || (same(positions.shape(indexedSource),positions.shape(from.note)) &&
        text(indexedSource.groupNoteId) === text(from.note.groupNoteId))},'NATIVE_STATE_UNAVAILABLE');
      verify({host_map:inventory.shapeOf(id(target))?.[1] === hostMap},'NATIVE_STATE_UNAVAILABLE');
      const ancestry = note => position(() => positions.ancestry(note,inventory,read));
      const hostPath = ancestry(target);
      const tree = KnowledgeBaseOrganizationRuntime.bridgeSubtree(target, read, children);
      // Keep the ordered tree in the persisted reconciliation digest byte-compatible.
      const proofs = [];
      for (const [, , node] of tree) {
        const raw = read(node.noteId);
        node.mapId = positions.mapIdOf(raw);
        if (node.noteId !== id(target)) proofs.push([raw.noteTitle,raw.colorIndex,raw.fillIndex,
          present(raw.hashtags) ? list(raw.hashtags).map(text) : [],
          KnowledgeBaseMergeTransaction.bridgeExcerptSnapshot(raw),protectedRead.readRows(raw)]);
        verify({host_subtree:same(inventory.shapeOf(node.noteId),positions.shape(raw)) &&
          same(inventory.childIds(node.noteId),node.childIds)},'NATIVE_STATE_UNAVAILABLE');
      }
      if (tree.some(([nodeId]) => nodeId === key(sourceId))) fail('SOURCE_PROTECTED');
      const sourcePath = !from.merged ? ancestry(from.note) : null;
      if (sourcePath?.some(item => key(item.noteId) === key(id(target)))) fail('SOURCE_PROTECTED');
      const sourceLocation = inventory.shapeOf(sourceId) ?? null;
      const placementKind = prior?.kind || (parent ? 'child' : from.merged ? 'retired' : 'root');
      const oldParentId = placementKind === 'child' ? prior?.parentId || parentId : '';
      const oldParent = oldParentId ? read(oldParentId) : null;
      if (oldParentId && id(oldParent) !== oldParentId) unavailable();
      const mapId = prior?.mapId ?? sourceMap;
      const placement = {kind:placementKind,mapId,parentId:oldParentId,
        parentPosition:oldParent ? ancestry(oldParent) : null,
        siblings:oldParent ? inventory.childIds(oldParentId) : placementKind === 'root' ? inventory.roots(mapId) : []};
      if (sourceId !== physicalId) placement.referenceId = sourceId;
      const view = prior && from.merged && initial && !includeRetiredView ? null : readView(from.merged ? null : inventory);
      const viewMap = view?.mapId ?? initial.view.mapId;
      modelRootCount = position(() => inventory.roots(viewMap).length);
      position(() => positions.assertClosure(inventory,{host:id(target),source:sourceId,hostMap,sourceMap,mapId,viewMap,
        view:view || initial?.view,hostPath,tree,placement}));
      if (!prior || !from.merged) position(() => positions.verifyProjection(view,inventory));
      if (!prior) {
        verify({background_main_host:hostMap || !view.mapId,
          source_map_unsupported:from.merged || !sourceMap || sourceMap === hostMap,
          source_selected:from.merged || ![...view.selectionIds,view.focusId,view.visibleFocusId].includes(sourceId),
          view_would_be_empty:from.merged || positions.retireFromView(view,sourceId).nodes.length},'NATIVE_STATE_UNAVAILABLE');
      }
      const partitions = position(() => positions.placementEvidence(inventory,[hostMap,mapId,viewMap,...hostPath.map(row => row.mapId),
        ...(placement.parentPosition || []).map(row => row.mapId)]));
      const targetState = commentState(target);
      const matches = targetState.comments.flatMap((row,index) =>
        row.type === 'LinkNote' && key(member(row)) === key(sourceId) ? [index] : []);
      const originalExcerpts = targetState.comments.filter(row => row.type === 'LinkNote' &&
        key(member(row)) !== key(sourceId)).map(row => {
        const backing = read(member(row));
        if (!backing && (row.q_hpic || row.q_htext)) unavailable();
        const content = backing && physical(backing,deps,true);
        const originId = text(backing?.originNoteId);
        let original;
        if (originId && key(originId) !== key(id(backing))) {
          const origin = read(originId);
          if (!origin) rejectHostExcerpt(originId,'origin_missing');
          original = [id(origin),physical(origin,deps,true)];
        }
        const isExcerpt = content?.[0] != null || original?.[1][0] != null || row.q_hpic || row.q_htext;
        const proof = [member(row),content,isExcerpt && backing ? ownerFields(backing,studySet,originId) : null];
        if (original) proof.push(original);
        return proof;
      });
      const targetMeta = [target.noteTitle,target.colorIndex,target.fillIndex,
        present(target.hashtags) ? list(target.hashtags).map(text) : [],
        id(target.parentNote),physical(target,deps,true),hostMap];
      const targetProof = [targetMeta,tree,targetState.rows,originalExcerpts,hostPath,partitions];
      const sourceProof = [from.content,from.note.noteTitle,from.merged,parentId,sourceLocation,placement,
        protectedRead.readRows(from.note)];
      if (from.originProof) sourceProof.push(from.originProof,from.originOwners);
      const protectedStateValid = tree.every(([, , node]) => node.studySetId === studySet) &&
        originalExcerpts.every(([, , owners]) => !owners || (
          owners.map(key).includes(key(id(target))) && owners.every(owner => !owner || key(owner) === key(id(target)))));
      assertControl();
      return {target,from,sourceId,physicalId,parent,parentId,placement,view,partitions,hostPath,sourcePath,sourceMap,classification,matches,targetMeta,targetProof,sourceProof,tree,proofs,targetState,protectedStateValid,
        targetDigest:hash(deps,[...targetProof,view]),sourceDigest:hash(deps,sourceProof)};
    }
    const details = snap => ({
      evidenceVersion,targetNoteId:id(snap.target),resultNoteId:id(snap.target),sourceNoteId:snap.physicalId,
      sourceParentNoteId:id(snap.parent) || null,
      sourceOwnerNoteId:snap.from.merged ? id(snap.target) : null,
      excerptIndex:snap.matches.length === 1 ? snap.matches[0] + 1 : null,
      targetRevision:snap.targetState.revision,targetCommentCount:snap.targetState.comments.length,
      targetChildIdsHash:hash(deps,snap.tree[0][1].slice().sort()),
      targetSubtreeHash:hash(deps,snap.tree.map(([nodeId,childIds]) => [nodeId,childIds])),
    });
    function previewChecks(snap) {
      const [metadata,subtree,rows,excerpts,path,partitions] = snap.targetProof;
      const {mapId,nodes,selectionIds,focusId,visibleFocusId} = snap.view;
      const isControl = row => key(row[0]) === key(anchorId);
      // Publishing a receipt can reorder its control node between RPCs.
      // Keep its membership and parent, and the order of every other node.
      return {
        host_metadata:hash(deps,metadata),host_subtree:hash(deps,[subtree,snap.proofs]),host_comments:hash(deps,rows),
        existing_excerpts:hash(deps,excerpts),ancestor_path:hash(deps,path),partition_membership:hash(deps,partitions),
        active_view:hash(deps,[mapId,nodes.find(isControl) ?? null,nodes.filter(row => !isControl(row)),
          selectionIds,focusId,visibleFocusId]),
        source_placement:hash(deps,snap.sourceProof.slice(3,6)),
        source_mapping:snap.from.originProof ? hash(deps,[snap.sourceId,text(snap.from.note.originNoteId),
          snap.sourceProof[1],snap.sourceProof[6],snap.from.originProof[4],snap.from.originOwners]) : null,
      };
    }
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
    const journal = (phase, payload = {}) => save(intentFile,{evidenceVersion,phase,rpcId,studySetId:studySet,...payload},deps);
    function readView(inventory) {
      const view = position(() => positions.readProjection(deps.getActiveProjection(context),studySet,inventory));
      mindmapRootCount = view.rootOrder.length;
      return view;
    }
    function preWriteSnapshot(placement) {
      try { return snapshot(placement,null,true); }
      catch (error) {
        error.receipt = {...error.receipt,mergeDiagnostic:mergeDiagnostic(error)};
        throw error;
      }
    }
    let initial;
    initial = preWriteSnapshot();
    if (!initial.protectedStateValid) unavailable();
    const pending = deps.readReceipt(intentFile);
    if (pending && pending.phase !== 'closed') {
      const previous = pending.evidenceVersion === evidenceVersion &&
        deps.readReceipt(deps.receiptPath(context,pending.rpcId));
      const samePair = pending.targetNoteId === id(initial.target) && pending.sourceNoteId === initial.physicalId;
      const observed = previous && samePair && preWriteSnapshot(pending.placement);
      if (!previous || previous.studySetId !== studySet || previous.targetNoteId !== id(initial.target) ||
          previous.sourceNoteId !== initial.physicalId || previous.evidenceVersion !== evidenceVersion || !previous.mergeEvidence ||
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
          !initial.sourceProof[4] && !initial.view.nodes.some(node => node[0] === initial.sourceId)) {
        return {...details(initial),mode:params.mode,mergeStatus:'alreadyMerged',changed:false,canMerge:false};
      }
      const error = new Error('BRIDGE_MERGE_RECONCILIATION_REQUIRED');
      error.receipt = {changed:null,excerptIndex:details(initial).excerptIndex};
      throw error;
    }
    if (list(initial.from.note.comments).length !== 0) rejectSource('source_has_comments');
    const ready = allowed();
    let manager, center, undoDepth;
    if (ready) {
      try { manager = deps.undoManager(); } catch (_) {}
      try { center = undoCenter(); } catch (_) {}
      try { undoDepth = deps.undoDepth(); } catch (_) {}
    }
    const canUndo = readUndoFlag(manager,'canUndo'), canRedo = readUndoFlag(manager,'canRedo');
    const undoDiagnostic = {undoDepth:Number.isSafeInteger(undoDepth) ? undoDepth : null,
      hasManager:present(manager),hasUndoGrouping:hasUndoMethod(manager,'undoGrouping'),
      hasUndo:hasUndoMethod(manager,'undo'),hasUndoGroupObserver:!!center,
      hasCanUndo:canUndo.hasMethod,canUndoType:canUndo.type,canUndoValue:canUndo.value,
      hasCanRedo:canRedo.hasMethod,canRedoType:canRedo.type,canRedoValue:canRedo.value};
    const canStartGroup = undoDepth === 0 && undoDiagnostic.hasUndoGrouping && undoDiagnostic.hasUndo &&
      !!center && nativeBool(canUndo.value) !== null && nativeBool(canRedo.value) !== null;
    if (params.mode === 'preview') {
      const writeErrorCode = !ready ? 'BRIDGE_MERGE_WRITE_DISABLED' : canStartGroup ? null : 'BRIDGE_MERGE_UNDO_UNAVAILABLE';
      const checks = previewChecks(initial);
      return {...details(initial),mode:'preview',mergeStatus:'previewed',changed:false,canMerge:writeErrorCode === null,
        writeErrorCode,...(ready && !canStartGroup ? {undoDiagnostic} : {}),
        previewEvidence:[hash(deps,checks),initial.sourceDigest],previewChecks:checks};
    }

    if (params.previewRpcId === rpcId) fail('PREVIEW_MISMATCH');
    const preview = deps.readReceipt(deps.receiptPath(context,params.previewRpcId));
    const proposed = [params.expectedTargetRevision,params.expectedTargetCommentCount,
      params.expectedChildIdsHash,params.expectedTargetSubtreeHash];
    const signature = receipt => [receipt.targetRevision,receipt.targetCommentCount,
      receipt.targetChildIdsHash,receipt.targetSubtreeHash];
    if (!preview || preview.rpcId !== params.previewRpcId || preview.anchorNoteId !== anchorId ||
        preview.state !== 'completed' || preview.action !== params.action || preview.mode !== 'preview' ||
        preview.evidenceVersion !== evidenceVersion || preview.canMerge !== true || preview.mergeStatus !== 'previewed' || preview.studySetId !== studySet || preview.targetNoteId !== id(initial.target) ||
        preview.sourceNoteId !== initial.physicalId || !same(signature(preview),proposed) ||
        !Array.isArray(preview.previewEvidence) || !preview.previewChecks) fail('PREVIEW_MISMATCH');
    if (!ready) fail('WRITE_DISABLED');
    function recheck(snap, transactionView) {
      const fields = ['target_revision','comment_count','child_ids','subtree'];
      const current = signature(details(snap)), checks = previewChecks(snap);
      changedFields = fields.filter((_,index) => current[index] !== proposed[index]);
      changedFields.push(...Object.keys(checks).filter(field => checks[field] !== preview.previewChecks[field] ||
        (field === 'active_view' && transactionView && !same(transactionView,snap.view))));
      if (!changedFields.length && preview.previewEvidence[0] !== hash(deps,checks))
        changedFields.push('preview_evidence');
      if (changedFields.length) {
        const error = new Error('BRIDGE_MERGE_TARGET_CHANGED');
        error.receipt = {mergeDiagnostic:mergeDiagnostic(error)};
        throw error;
      }
      if (preview.previewEvidence[1] !== snap.sourceDigest) fail('SOURCE_CHANGED');
      if (!allowed()) fail('WRITE_DISABLED');
    }
    recheck(initial);
    const wrapped = deps.wrapNote(initial.target);
    if (!canStartGroup || typeof wrapped?.merge !== 'function' ||
        typeof template.moveCommentsArrToField !== 'function') fail('UNDO_UNAVAILABLE');

    const placement = initial.placement;
    const expectedView = positions.retireFromView(initial.view,initial.sourceId);
    const expectedPartitions = initial.partitions.map(([map,roots,members]) => [map,
      roots.filter(value => value !== initial.sourceId),members.filter(([value]) => value !== initial.sourceId)]);
    function checkView() {
      const view = readView();
      verify({mindmap_root_order:same(view,initial.view) || same(view,expectedView)},'NATIVE_STATE_UNAVAILABLE');
      return view;
    }
    function afterStructure(snap, allowAttached = false) {
      const keep = allowAttached && snap.parent;
      const remove = values => values.filter(value => keep || value !== initial.sourceId);
      const comparePath = path => keep ? path : positions.retireFromPath(path,initial.sourceId);
      verify({source_owner:snap.from.merged,
        source_placement:keep ? id(snap.parent) === placement.parentId && same(snap.sourceProof[4],initial.sourceProof[4])
          : snap.parentId === '' && !snap.sourceProof[4] && ['',initial.sourceMap].includes(snap.sourceMap),
        source_parent_position:same(snap.placement.parentPosition,comparePath(placement.parentPosition)),
        source_siblings:same(snap.placement.siblings,remove(placement.siblings)),
        partition_membership:same(snap.partitions,keep ? initial.partitions : expectedPartitions),
        ancestor_path:same(snap.hostPath.slice(1),comparePath(initial.hostPath.slice(1))),
        host_map:snap.targetMeta[6] === initial.targetMeta[6],
        host_subtree:same(snap.tree,initial.tree) && same(snap.proofs,initial.proofs),
        source_payload:same(snap.sourceProof.slice(0,2),initial.sourceProof.slice(0,2)),
        source_rows_and_origin:same(snap.sourceProof.slice(6,8),initial.sourceProof.slice(6,8))});
    }
    function afterWrite(snap, newRow) {
      afterStructure(snap);
      verify({link_slot:same(snap.matches,[0]),link_payload:snap.targetState.rows[0] === newRow,
        original_comments:same(snap.targetState.rows.slice(1),initial.targetState.rows),
        protected_state:snap.protectedStateValid,host_metadata:same(snap.targetMeta,initial.targetMeta),
        host_existing_excerpts:same(snap.targetProof[3],initial.targetProof[3])});
    }
    journal('running',{targetNoteId:id(initial.target),sourceNoteId:initial.physicalId,placement,previewEvidence:preview.previewEvidence});
    const actionName = 'MNKB mergeSingleExcerpt ' + rpcId;
    let accepts = true, calls = 0, attempted = false, failure, added, stopWatching;
    function observeUndoGroup(notification) {
      try {
        if (notification.object !== manager) return;
        // The host identifies the group with actionName and info.topicid.
        const info = notification.userInfo;
        const matches = text(field(info,'actionName')) === actionName &&
          text(field(field(info,'info'),'topicid')) === studySet;
        const eventName = text(notification.name);
        if (matches && eventName === undoGroupWillBegin && !opened && !calls) opened = true;
        else if (matches && eventName === undoGroupDidEnd && opened && calls && !closed && !inCallback) closed = true;
        else polluted = true;
      } catch (_) { polluted = true; }
    }
    const groupClosed = () => closed && deps.undoDepth() === 0;
    function ownsUndoEntry() {
      // A closed group can share the native stack with other edits.
      return emptyUndoStacks && !polluted && groupClosed() &&
        nativeBool(readUndoFlag(manager,'canUndo').value) === true &&
        nativeBool(readUndoFlag(manager,'canRedo').value) === false && !polluted;
    }
    function unverifiedRollback(error, diagnostic) {
      const unknown = new Error('BRIDGE_MERGE_ROLLBACK_UNVERIFIED');
      unknown.receipt = {...error.receipt,targetNoteId:id(initial.target),sourceNoteId:initial.physicalId,
        changed:null,requiresUndo:true,mergeDiagnostic:diagnostic};
      return unknown;
    }
    async function waitForProjection(firstError, verifyRefreshed) {
      const first = mergeDiagnostic(firstError);
      let error = firstError;
      // The native refresh observer can schedule its mind-map update 0.2 s
      // later. Once yielding, the original undo entry can no longer be trusted.
      for (let attempt = 0; attempt < 4 && viewStillStale; attempt++) {
        viewStillStale = false;
        failedChecks = null;
        try {
          await deps.waitForMergeView();
          return verifyRefreshed();
        } catch (later) { error = later; }
      }
      const last = mergeDiagnostic(error);
      throw unverifiedRollback(error,{...first,followupCauseError:last.causeError,followupFailedChecks:last.failedChecks});
    }
    try {
      stage = 'undo_group_open';
      try { stopWatching = watchUndoGroup(center,observeUndoGroup); } catch (_) { fail('UNDO_UNAVAILABLE'); }
      const preCanUndo = nativeBool(readUndoFlag(manager,'canUndo').value);
      const preCanRedo = nativeBool(readUndoFlag(manager,'canRedo').value);
      emptyUndoStacks = preCanUndo === false && preCanRedo === false;
      manager.undoGrouping(actionName, studySet, () => {
        if (!accepts || ++calls !== 1) return;
        inCallback = true;
        try {
          if (!opened || deps.undoDepth() !== 0) fail('UNDO_UNAVAILABLE');
          stage = 'before_merge';
          const observed = snapshot(placement);
          recheck(observed,initial.view);
          initial = observed;
          const target = deps.wrapNote(initial.target);
          const oldSource = deps.wrapNote(initial.from.note);
          if (!target || id(target) !== id(initial.target) || !oldSource || id(oldSource) !== initial.sourceId)
            fail('NATIVE_STATE_UNAVAILABLE');
          attempted = true;
          stage = 'native_merge';
          target.merge(oldSource);
          stage = 'after_merge';
          const merged = snapshot(placement,'merge');
          afterStructure(merged,true);
          checkView();
          const mergedTarget = merged.target, mergedSource = merged.from;
          const withNew = merged.targetState;
          const index = initial.targetState.rows.length;
          const row = withNew.comments[index];
          verify({source_owner:mergedSource.merged,comment_count:withNew.rows.length === index + 1,
            original_comments:same(withNew.rows.slice(0,index),initial.targetState.rows),
            appended_link:row?.type === 'LinkNote' && member(row) === initial.sourceId,
            host_metadata:same(merged.targetMeta.slice(1),initial.targetMeta.slice(1)),
            host_existing_excerpts:same(merged.targetProof[3],initial.targetProof[3])});
          if (merged.parent) {
            stage = 'detach_source';
            if (String(mergedSource.note.groupNoteId) !== id(mergedTarget) ||
                !deps.detachSource(mergedSource.note,mergedTarget,merged.parent)) fail('RESULT_UNVERIFIED');
            afterStructure(snapshot(placement,'move'));
            checkView();
          }
          stage = 'move_to_excerpt';
          const originalTitle = String(initial.targetMeta[0] || '');
          const sourceTitle = String(initial.sourceProof[1] || '');
          const mergedTitle = String(mergedTarget.noteTitle || '');
          const movedTarget = deps.wrapNote(mergedTarget);
          if (!movedTarget || id(movedTarget) !== id(mergedTarget)) unavailable();
          if (mergedTitle !== originalTitle) {
            if (!sourceTitle || ![originalTitle + sourceTitle, originalTitle + ' ' + sourceTitle,
              originalTitle + '\n' + sourceTitle].includes(mergedTitle)) fail('RESULT_UNVERIFIED');
            movedTarget.noteTitle = originalTitle;
          }
          added = withNew.rows[index];
          if (!template.moveCommentsArrToField(movedTarget,[index],'摘录',false)) fail('RESULT_UNVERIFIED');
          stage = 'after_move';
          afterWrite(snapshot(placement,'move'),added);
          checkView();
        } catch (error) { failure = error; }
        finally {
          inCallback = false;
          if (!failure) stage = 'undo_group_close';
        }
      });
      accepts = false;
      if (failure) throw failure;
      stage = 'undo_group_close';
      if (calls !== 1 || !attempted || added === undefined) fail('UNDO_NOT_ENTERED');
      verify({undo_group_closed:groupClosed()});
      stage = 'save_database';
      if (deps.saveDatabase() === false) throw new Error('BRIDGE_DATABASE_SAVE_FAILED');
      stage = 'after_save';
      afterWrite(snapshot(placement),added);
      checkView();
      verify({undo_group_closed:groupClosed()});
      let refreshStatus = 'completed';
      try { deps.refreshStudySet(studySet); } catch (_) { refreshStatus = 'failed'; }
      const verifyRefreshed = () => {
        stage = 'after_refresh';
        mindmapRootCount = null;
        const persisted = snapshot(placement);
        afterWrite(persisted,added);
        const view = checkView();
        const viewMatches = same(view,expectedView);
        viewStillStale = !viewMatches && same(view,initial.view);
        verify({mindmap_root_order:viewMatches},'NATIVE_STATE_UNAVAILABLE');
        return {...details(persisted),mode:'merge',mergeStatus:'merged',changed:true,refreshStatus,
          mergeEvidence:[hash(deps,[...persisted.targetProof,view]),persisted.sourceDigest],afterJournal:() => journal('closed')};
      };
      try { return verifyRefreshed(); }
      catch (error) {
        if (!viewStillStale || typeof deps.waitForMergeView !== 'function') throw error;
        return waitForProjection(error,verifyRefreshed);
      }
    } catch (error) {
      accepts = false;
      error = failure || error;
      const diagnostic = mergeDiagnostic(error);
      let restored;
      try {
        let current;
        // An unreadable post-merge snapshot also requires proof of ownership
        // before attempting to restore the original state.
        if (attempted) {
          try { current = snapshot(placement); } catch (_) {}
        }
        if (attempted && !matchesInitial(current)) {
          env.assertContext();
          if (!ownsUndoEntry()) fail('ROLLBACK_UNVERIFIED');
          manager.undo();
          // The native undo may restore the model before its dates reach SQLite.
          current = snapshot(placement,'undo');
          if (!matchesInitial(current) || deps.saveDatabase() === false) fail('ROLLBACK_UNVERIFIED');
          current = snapshot(placement);
          if (!matchesInitial(current)) fail('ROLLBACK_UNVERIFIED');
        }
        restored = !attempted || matchesInitial(current);
      } catch (_) { restored = false; }
      if (!restored) throw unverifiedRollback(error,diagnostic);
      error.receipt = {...error.receipt,targetNoteId:id(initial.target),sourceNoteId:initial.physicalId,changed:false,requiresUndo:false,evidenceVersion,
        mergeEvidence:[initial.targetDigest,initial.sourceDigest],mergeDiagnostic:diagnostic};
      error.afterJournal = () => journal('closed');
      throw error;
    } finally {
      try { stopWatching?.(); } catch (_) {}
    }

    function matchesInitial(snap) {
      return snap && snap.targetDigest === initial.targetDigest && snap.sourceDigest === initial.sourceDigest &&
        same(snap.proofs,initial.proofs);
    }
  }
  return {run,resolveDocumentReference};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseBridgeMergeSingleExcerpt;
