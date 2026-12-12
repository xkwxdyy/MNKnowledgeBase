/* Shared pending/cleared facts and their device-local, read-only projection. */
var KnowledgeBaseExcerptWorkflow = (() => {
  'use strict';
  const title = 'MNKB 摘录登记 · v1';
  const bindingPrefix = 'MNKB_EXCERPT_BINDING_V1:';
  const eventPrefix = 'MNKB_EXCERPT_EVENT_V1:';
  const transferPrefix = 'MNKB_EXCERPT_HANDOFF_V1:';
  const creating = 'creating', saveFailed = 'save_failed', saveSucceeded = 'save_succeeded_unfinalized';
  const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
  const noteId = note => String(note?.noteId || '');
  const bookId = note => String(note?.notebookId || '');
  const key = (book, id) => JSON.stringify([book, id]);
  const canonical = value => (typeof KnowledgeBasePlanCore !== 'undefined' ? KnowledgeBasePlanCore
    : require('./KnowledgeBasePlanCore')).canonical(value);
  const mergeExecutor = () => typeof KnowledgeBaseBridgeMergeSingleExcerpt !== 'undefined' ? KnowledgeBaseBridgeMergeSingleExcerpt
    : require('./KnowledgeBaseBridgeMergeSingleExcerpt');
  const same = (a, b) => a === b || (a != null && b != null && canonical(a) === canonical(b));
  const targetAPI = () => typeof KnowledgeBaseExcerptTarget !== 'undefined' ? KnowledgeBaseExcerptTarget
    : require('./KnowledgeBaseExcerptTarget');
  const activeToolbarRequests = new Set();
  function bindingOf(note) {
    const raw = note?.note || note;
    try {
      const row = raw?.comments?.[0];
      if (row?.type !== 'TextNote' || typeof row.text !== 'string' || !row.text.startsWith(bindingPrefix)) return null;
      const binding = JSON.parse(row.text.slice(bindingPrefix.length));
      return binding?.version === 1 && validId(binding.epoch) && validId(binding.rootNoteId) &&
        validId(binding.branchNoteId) && binding.branchNoteId === noteId(raw) &&
        binding.studySetId === bookId(raw) && binding.rootNoteId !== binding.branchNoteId &&
        (binding.initializerReplicaId === undefined || validId(binding.initializerReplicaId)) ? binding : null;
    } catch (_) { return null; }
  }
  const isBranch = note => Boolean(bindingOf(note));
  function registryCandidate(note, local) {
    const raw = note?.note || note;
    const expected = local.binding || local.pendingInitialization?.binding;
    return isBranch(raw) || Boolean(expected && noteId(raw) === expected.branchNoteId);
  }
  const registryUnavailable = () => fail('BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'registry_unavailable');
  function excludes(note, binding) {
    for (let current = note, depth = 0; current && depth < 5000; current = current.parentNote, depth++) {
      if (isBranch(current) || (binding && binding.branchNoteId === noteId(current) &&
          binding.studySetId === bookId(current))) return true;
    }
    return false;
  }
  function exclusionPredicate() {
    let binding;
    try {
      if (typeof MNUtil !== 'undefined' && MNUtil.dbFolder && typeof KnowledgeBasePlanRuntime !== 'undefined') {
        const local = journal({database:MNUtil.dbFolder}, nativeDeps()).read();
        binding = local.binding || local.pendingInitialization?.binding;
      }
    } catch (_) {}
    return note => excludes(note, binding);
  }
  function fail(code, status) {
    throw Object.assign(new Error(code), status ? {receipt: {registryStatus: status, excerptWorkflowState: 'awaiting_verification'}} : {});
  }
  function list(value) {
    if (!value || !Number.isSafeInteger(value.length) || value.length < 0 || typeof value === 'string')
      fail('BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'registry_unavailable');
    return Array.from(value);
  }
  function nativeDeps() {
    return {
      rootId: () => KnowledgeBaseTemplate.getDefaultKnowledgeBaseRootId(),
      isProposition: (_raw, note) => KnowledgeBaseTemplate.getNoteType(note, true, false) === '命题',
      read: path => KnowledgeBasePlanRuntime.readJSON(path),
      write: (path, value) => KnowledgeBasePlanRuntime.writeJSON(path, value),
      uniqueId() {
        const uuid = NSUUID.UUID();
        return String(typeof uuid.UUIDString === 'function' ? uuid.UUIDString() : uuid.UUIDString || '');
      },
      create: (label, book) => Database.sharedInstance().createNoteWithTitleTopicid(label, book),
      attach: (parent, child) => parent.addChild(child),
      append: (branch, text) => branch.appendTextComment(text),
      canPersist() {
        const db = Database.sharedInstance();
        return typeof db?.setNotebookSyncDirty === 'function' && typeof db?.savedb === 'function';
      },
      dirty: studySet => Database.sharedInstance().setNotebookSyncDirty(studySet),
    };
  }
  function journal(context, deps) {
    const path = context.database + '/data/mnkb-organization/excerpt-workflow.json';
    const read = () => deps.read(path) || {version: 1, binding: null, initializedEpoch: null, seen: {}, indexed: {}};
    return {read, write: value => deps.write(path, value)};
  }
  function histories(rows) {
    const facts = new Map(), ids = new Set();
    for (const event of rows) {
      if (event?.version !== 1 || !validId(event.eventId) || ids.has(event.eventId) ||
          !validId(event.targetNoteId) || !validId(event.studySetId) || !validId(event.operationId) ||
          !(event.previousEventId === '' || validId(event.previousEventId)) ||
          !['pending_excerpt', 'cleared'].includes(event.kind) || typeof event.reason !== 'string' ||
          event.reason.length > 512 || !Array.isArray(event.baselineExcerptIds) ||
          event.baselineExcerptIds.some(id => !validId(id))) {
        fail('BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'registry_unavailable');
      }
      ids.add(event.eventId);
      const host = key(event.studySetId, event.targetNoteId);
      if (!facts.has(host)) facts.set(host, new Map());
      const next = facts.get(host);
      if (next.has(event.previousEventId)) fail('BRIDGE_EXCERPT_REGISTRY_CONFLICT', 'conflict');
      next.set(event.previousEventId, event);
    }
    const out = new Map();
    for (const [host, next] of facts) {
      const chain = [];
      let previous = '';
      while (next.has(previous)) {
        const event = next.get(previous);
        next.delete(previous);
        chain.push(event);
        previous = event.eventId;
      }
      if (next.size || !chain.length || chain.length > 128 || JSON.stringify(chain).length > 65536)
        fail('BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'registry_unavailable');
      out.set(host, chain);
    }
    return out;
  }
  function readRecords(records, binding, local, deps) {
    const events = [], transfers = new Set();
    let transfer = null, transferAtHead = false, acceptedTransferVisible = false;
    for (const [index, text] of records.entries()) {
      if (typeof text !== 'string') registryUnavailable();
      if (text.startsWith(eventPrefix)) {
        events.push(JSON.parse(text.slice(eventPrefix.length)));
        transferAtHead = false;
        continue;
      }
      if (!text.startsWith(transferPrefix)) registryUnavailable();
      const row = JSON.parse(text.slice(transferPrefix.length));
      if (row?.version !== 1 || row.epoch !== binding.epoch || !validId(row.id) || transfers.has(row.id) ||
          !validId(row.from) || !validId(row.to) || row.from === row.to ||
          row.previousId !== (transfer?.id || '') || (transfer && row.from !== transfer.to) ||
          !events.length || row.prefixDigest !== deps.digest(canonical(records.slice(0, index)))) registryUnavailable();
      transfers.add(row.id);
      if (row.id === local.acceptedTransferId && row.to === local.replicaId) acceptedTransferVisible = true;
      transfer = row;
      transferAtHead = true;
    }
    if (local.seenTransferId && !transfers.has(local.seenTransferId)) registryUnavailable();
    return {chains:histories(events), transfer, transferAtHead, acceptedTransferVisible};
  }
  function readRoot(env, io) {
    const requested = io.rootId();
    if (!requested) fail('BRIDGE_EXCERPT_NO_WORKSPACE_ROOT', 'no_workspace_root');
    if (!validId(requested)) registryUnavailable();
    let root = env.deps.getNote(requested), expected = requested;
    if (root == null && targetAPI().uuid.test(requested) && requested !== requested.toUpperCase()) {
      expected = requested.toUpperCase();
      root = env.deps.getNote(expected);
    }
    if (noteId(root) !== expected || !validId(bookId(root)) || isBranch(root)) registryUnavailable();
    return root;
  }
  function readRegistry(env, io, local) {
    const {deps} = env;
    const root = readRoot(env, io);
    const children = list(root.childNotes);
    if (children.some(child => !noteId(child))) fail('BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'registry_unavailable');
    const matches = children.filter(child => registryCandidate(child, local));
    if (matches.length > 1) {
      if (matches.some(child => !bindingOf(deps.getNote(noteId(child))))) registryUnavailable();
      fail('BRIDGE_EXCERPT_REGISTRY_CONFLICT', 'conflict');
    }
    if (!matches.length) {
      if (local.binding) registryUnavailable();
      return {root, branch: null};
    }
    const branch = deps.getNote(noteId(matches[0]));
    if (!branch || noteId(branch) !== noteId(matches[0]) || bookId(branch) !== bookId(root) ||
        noteId(branch.parentNote) !== noteId(root) || list(branch.childNotes).length !== 0) {
      fail('BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'registry_unavailable');
    }
    const comments = list(branch.comments);
    const binding = bindingOf(branch);
    if (!binding || binding.rootNoteId !== noteId(root) || (local.binding && !same(local.binding, binding)))
      registryUnavailable();
    const records = comments.slice(1).map(row => row?.type === 'TextNote' ? row.text : null);
    const {chains, transfer, transferAtHead, acceptedTransferVisible} = readRecords(records, binding, local, deps);
    for (const [host, witness] of Object.entries(local.seen)) {
      const chain = chains.get(host) || [];
      const index = chain.findIndex(event => event.eventId === witness.event.eventId);
      const prefix = chain.slice(0, index + 1);
      // Older local receipts hashed the original native JSON key order.
      if (index < 0 || (deps.digest(canonical(prefix)) !== witness.digest &&
          deps.digest(JSON.stringify(prefix)) !== witness.digest))
        fail('BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'registry_unavailable');
    }
    return {root, branch, binding, chains, records, transfer, transferAtHead, acceptedTransferVisible};
  }
  function snapshot(env, io) {
    const storage = journal(env.context, io);
    const local = storage.read();
    if (local.version !== 1 || !local.seen || !local.indexed) fail('BRIDGE_EXCERPT_LOCAL_STATE_UNAVAILABLE');
    const registry = readRegistry(env, io, local);
    return {storage, local, ...registry};
  }
  function initializedLocally(snap) {
    const {local, binding, chains} = snap;
    if (!binding || !local.binding) return false;
    if (local.initializedEpoch === binding.epoch) return true;
    // Recover the empty bootstrap witness left by the earlier key-order failure.
    return local.initializedEpoch === undefined && local.confirmed === true && !local.pendingWrite &&
      Object.keys(local.seen).length === 0 && chains.size === 0;
  }
  function canReadRegistry(snap) {
    const {local} = snap;
    return !local.pendingInitialization && !local.pendingHandoff &&
      (initializedLocally(snap) || snap.acceptedTransferVisible === true);
  }
  function canAppendRegistry(snap) {
    const {local, transfer} = snap;
    return canReadRegistry(snap) && (!transfer ||
      (transfer.to === local.replicaId && transfer.id === local.acceptedTransferId));
  }
  function remember(snap, deps, changes = {}) {
    const seen = Object.fromEntries([...snap.chains].map(([host, chain]) =>
      [host, {event: chain.at(-1), digest: deps.digest(canonical(chain))}]));
    const next = {...snap.local, binding:snap.binding, seen, seenTransferId:snap.transfer?.id ?? null,
      initializedEpoch:initializedLocally(snap) ? snap.binding.epoch : null,
      pendingWrite:snap.local.pendingWrite ?? null, ...changes};
    if (!same(next, snap.local)) snap.storage.write(next);
  }
  function physicalExcerpts(target, env) {
    const {deps} = env, book = bookId(target), owner = noteId(target).toUpperCase();
    const nativeId = value => {
      const text = String(value ?? '');
      return ['[object NSNull]', '<null>'].includes(text) ? '' : text.toUpperCase();
    };
    const transaction = typeof KnowledgeBaseMergeTransaction !== 'undefined' ? KnowledgeBaseMergeTransaction
      : require('./KnowledgeBaseMergeTransaction');
    const verifiedPhysical = raw => {
      try { return transaction.verifiedBridgeExcerptSnapshot(raw, deps.getMedia); }
      catch (_) { fail('BRIDGE_EXCERPT_SOURCE_UNAVAILABLE'); }
    };
    const rows = list(target.comments);
    if (rows.some(row => !row?.type)) fail('BRIDGE_EXCERPT_SOURCE_UNAVAILABLE');
    const physical = [];
    for (const row of rows) {
      if (row?.type !== 'LinkNote') continue;
      const id = String(row.noteid || row.noteId || '');
      const raw = id && (deps.getNote(id) || deps.getNote(id.toUpperCase()));
      const expectedPhysical = [row.q_hpic, row.q_htext].some(value =>
        value && String(value) !== '[object NSNull]');
      if (!raw) {
        if (expectedPhysical) fail('BRIDGE_EXCERPT_SOURCE_UNAVAILABLE');
        continue;
      }
      // A study-set LinkNote can name the outline reference while the PDF
      // coordinates and image live on its original document note.
      const originId = String(raw.originNoteId || '');
      let backing = raw;
      if (validId(originId) && originId.toUpperCase() !== id.toUpperCase()) {
        backing = deps.getNote(originId) || deps.getNote(originId.toUpperCase());
        if (!backing) {
          if (expectedPhysical || verifiedPhysical(raw)[0] != null) fail('BRIDGE_EXCERPT_SOURCE_UNAVAILABLE');
          continue;
        }
      }
      const evidence = verifiedPhysical(backing);
      if (evidence[0] == null || !String(backing.docMd5 || '').trim()) {
        if (expectedPhysical) fail('BRIDGE_EXCERPT_SOURCE_UNAVAILABLE');
        continue;
      }
      if (noteId(raw).toUpperCase() !== id.toUpperCase() || typeof raw.realGroupNoteIdForTopicId !== 'function')
        fail('BRIDGE_EXCERPT_SOURCE_UNAVAILABLE');
      const referenceOrigin = backing !== raw ? nativeId(originId) : '';
      if (referenceOrigin) {
        const allowed = ['', referenceOrigin, nativeId(id), owner];
        if (nativeId(backing.noteId) !== referenceOrigin ||
            typeof backing.realGroupNoteIdForTopicId !== 'function' ||
            !allowed.includes(nativeId(backing.realGroupNoteIdForTopicId(book))) ||
            !allowed.includes(nativeId(backing.groupNoteId))) fail('BRIDGE_EXCERPT_SOURCE_UNAVAILABLE');
      }
      const scopedOwner = nativeId(raw.realGroupNoteIdForTopicId(book));
      const owners = [nativeId(raw.groupNoteId), scopedOwner === referenceOrigin ? '' : scopedOwner]
        .filter(value => value && value !== nativeId(id));
      if (!owners.includes(owner)) {
        if (expectedPhysical && owners.length) fail('BRIDGE_EXCERPT_SOURCE_UNAVAILABLE');
        continue;
      }
      if (owners.some(value => value !== owner) || raw.parentNote || backing.startPage == null ||
          !Number.isSafeInteger(Number(backing.startPage)) || Number(backing.startPage) < 0 ||
          (!backing.excerptPic && (!backing.startPos || !backing.endPos)) || physical.some(item => item.id === id.toUpperCase()))
        fail('BRIDGE_EXCERPT_SOURCE_UNAVAILABLE');
      if (bookId(backing) !== book) {
        const topic = book === env.context.studySetId ? deps.getTopic() : deps.getNotebook(book);
        const resolved = mergeExecutor().resolveDocumentReference(backing,target,topic,deps);
        if (nativeId(resolved.note.noteId) !== nativeId(id)) fail('BRIDGE_EXCERPT_SOURCE_UNAVAILABLE');
      }
      if (backing !== raw) {
        const reference = verifiedPhysical(raw);
        if (reference[0] !== null && reference[0] !== evidence[0]) fail('BRIDGE_EXCERPT_SOURCE_UNAVAILABLE');
      }
      physical.push({id: id.toUpperCase(), evidence});
    }
    return physical;
  }
  function project(target, event, indexed, env) {
    if (!event) return {excerptWorkflowState: 'unmarked'};
    if (event.kind === 'cleared') return {excerptWorkflowState: 'cleared'};
    try {
      const sources = physicalExcerpts(target, env).filter(item => !event.baselineExcerptIds.includes(item.id));
      if (!sources.length) return {excerptWorkflowState: 'pending_excerpt'};
      const revision = target.commentState?.();
      if (revision?.ok !== true || String(revision.noteid) !== noteId(target) || !revision.revision)
        return {excerptWorkflowState: 'awaiting_verification'};
      const indexRevision = env.deps.digest(canonical([event.eventId, revision.revision, sources]));
      let verified = false;
      if (indexRevision === indexed?.revision) {
        try { verified = same(indexed.evidence, env.deps.readExcerptIndexEvidence(noteId(target))); } catch (_) {}
      }
      return {excerptWorkflowState: verified ? 'completed' : 'excerpt_attached_index_pending', indexRevision};
    } catch (_) {
      return {excerptWorkflowState: 'awaiting_verification'};
    }
  }
  function unavailable(error, cached) {
    return {registryStatus: error?.receipt?.registryStatus || 'registry_unavailable',
      excerptWorkflowState: 'awaiting_verification', lastKnownIntent: cached?.kind || null, eventId: cached?.eventId || null};
  }
  function targetFailure(failedCheck, phase, reason, code = 'BRIDGE_EXCERPT_TARGET_UNAVAILABLE') {
    throw Object.assign(new Error(code), {
      receipt:{targetDiagnostic:{phase,failedCheck,...(reason ? {reason} : {})}},
    });
  }
  function registryExclusion(raw, env, io) {
    const api = targetAPI(), {deps} = env;
    const active = new Set(), completed = new Set();
    try {
      const local = journal(env.context, io).read();
      const binding = local.binding || local.pendingInitialization?.binding;
      const topic = bookId(raw);
      function visit(note) {
        const id = noteId(note), map = api.mapIdOf(note), parent = noteId(note?.parentNote);
        if (!validId(id) || bookId(note) !== topic || active.has(id) || active.size + completed.size >= 5000 || map === null)
          return 'registry_state_unavailable';
        if (completed.has(id)) return null;
        const marker = note.comments?.[0]?.text;
        if (isBranch(note) || (binding?.branchNoteId === id && binding.studySetId === topic)) return 'registry_branch';
        if (typeof marker === 'string' && marker.startsWith(bindingPrefix)) return 'registry_state_unavailable';
        if ((!api.nil(note.parentNote) && (!parent || bookId(note.parentNote) !== topic)) || (map && !parent))
          return 'registry_state_unavailable';
        active.add(id);
        for (const ancestorId of new Set([parent, map].filter(Boolean))) {
          const ancestor = deps.getNote(ancestorId);
          if (noteId(ancestor) !== ancestorId || bookId(ancestor) !== topic) return 'registry_state_unavailable';
          const result = visit(ancestor);
          if (result) return result;
          if (ancestorId === parent && (!api.list(ancestor.childNotes)?.some(child => noteId(child) === id &&
              bookId(child) === topic) || (ancestorId !== map && map !== api.mapIdOf(ancestor)))) return 'registry_state_unavailable';
          if (ancestorId === map && !api.reverseMembers([note]).has(JSON.stringify([ancestorId, topic])))
            return 'registry_state_unavailable';
        }
        completed.add(id);
        active.delete(id);
        return null;
      }
      return visit(raw);
    } catch (_) { return 'registry_state_unavailable'; }
  }
  function readTarget(id, env, io = nativeDeps(), phase = 'excerpt_preflight', allowInactive = false) {
    const {deps, context} = env, api = targetAPI();
    const raw = deps.getNote(id), topic = allowInactive ? null : context.studySetId;
    const reason = api.explainWritable(raw,id,topic);
    if (reason) targetFailure(reason,phase);
    const [evidence] = api.classifyMany([raw],context,deps);
    if (evidence.isSubMapRoot !== false)
      targetFailure(evidence.isSubMapRoot ? 'submap_root' : 'submap_state_unavailable',phase,evidence.unavailableReason);
    const owner = raw.realGroupNoteIdForTopicId?.(bookId(raw));
    if (!api.nil(owner) && owner !== '' && String(owner) !== id) targetFailure('scoped_owner',phase);
    const registry = registryExclusion(raw,env,io);
    if (registry) targetFailure(registry,phase);
    let note;
    try {
      note = deps.wrapNote(raw);
      if (noteId(note) !== id || bookId(note) !== bookId(raw)) throw new Error('wrapper_identity_mismatch');
      if (note !== raw) note.note = raw;
    } catch (_) { targetFailure('wrapper_identity_mismatch',phase,null,'BRIDGE_EXCERPT_NATIVE_STATE_UNAVAILABLE'); }
    if (!io.isProposition(raw,note)) targetFailure('not_proposition',phase);
    return {raw,note};
  }
  const targetNote = (id, env, io, phase, allowInactive) => readTarget(id,env,io,phase,allowInactive).raw;
  function resultFor(target, snap, env) {
    const host = key(bookId(target), noteId(target));
    const event = snap.chains.get(host)?.at(-1);
    if (!canReadRegistry(snap)) return unavailable(null, event ?? snap.local.seen[host]?.event);
    return {registryStatus: event ? 'found' : 'absent_verified', eventId: event?.eventId || null,
      reason: event?.reason || '', ...project(target, event, snap.local.indexed[host], env)};
  }
  function query(id, env, io = nativeDeps(), {phase = 'excerpt_preflight', witness = true, allowInactive = true} = {}) {
    const target = targetNote(id, env, io, phase, allowInactive);
    try {
      const snap = snapshot(env, io);
      if (!snap.branch || snap.local.pendingWrite || snap.local.pendingInitialization) {
        const unfinished = snap.local.pendingWrite;
        const pending = unfinished?.targetNoteId === id && unfinished.studySetId === bookId(target) ? unfinished : null;
        return unavailable(null, snap.local.seen[key(bookId(target), id)]?.event || pending);
      }
      if (witness) remember(snap, env.deps);
      return resultFor(target, snap, env);
    } catch (error) {
      let cached;
      try { cached = journal(env.context, io).read().seen[key(bookId(target), id)]?.event; } catch (_) {}
      return unavailable(error, cached);
    }
  }
  function pendingCards(env, io = nativeDeps()) {
    try {
      const snap = snapshot(env, io);
      if (!snap.branch) return {...unavailable(null), cards: []};
      if (snap.local.pendingWrite || snap.local.pendingInitialization) fail('BRIDGE_EXCERPT_SAVE_UNVERIFIED', 'registry_unavailable');
      remember(snap, env.deps);
      const cards = [];
      for (const chain of snap.chains.values()) {
        const event = chain.at(-1);
        if (event.kind !== 'pending_excerpt') continue;
        const {targetNoteId, studySetId} = event;
        let status;
        try {
          const target = targetNote(targetNoteId, env, io, 'excerpt_preflight', true);
          if (bookId(target) === studySetId) status = resultFor(target, snap, env);
        } catch (error) {
          status = {...unavailable(error,event), ...error.receipt};
        }
        status ||= unavailable(null, event);
        if (status.excerptWorkflowState !== 'completed') cards.push({targetNoteId, studySetId, ...status});
      }
      return {registryStatus: canReadRegistry(snap) ? 'verified' : 'registry_unavailable', cards};
    } catch (error) {
      let seen = {};
      try { seen = journal(env.context, io).read().seen; } catch (_) {}
      return {...unavailable(error), cards: Object.values(seen).map(item => item.event)
        .filter(event => event.kind === 'pending_excerpt')
        .map(event => ({targetNoteId: event.targetNoteId, studySetId: event.studySetId, ...unavailable(error, event)}))};
    }
  }
  function persist(env, io) {
    env.assertControl();
    const dirty = io.dirty(env.context.studySetId);
    const saved = env.deps.saveDatabase();
    if (dirty === false || dirty === 0 || saved === false || saved === 0) fail('BRIDGE_EXCERPT_SAVE_UNVERIFIED');
  }
  function bootstrapInventory(snap, env, ignoredId) {
    const {deps, context} = env;
    const topic = deps.getTopic(), rootId = noteId(snap.root);
    if (String(topic?.topicId) !== context.studySetId) registryUnavailable();
    const notes = list(topic.notes);
    const byId = new Map(notes.map(note => [noteId(note), note]));
    if (byId.size !== notes.length || byId.has('') || bookId(byId.get(rootId)) !== context.studySetId) registryUnavailable();
    const children = list(snap.root.childNotes).map(noteId);
    const parentEdges = notes.filter(note => noteId(note.parentNote) === rootId).map(noteId);
    if (!same(children.slice().sort(), parentEdges.sort())) registryUnavailable();
    if (notes.some(note => noteId(note) !== ignoredId && isBranch(note))) registryUnavailable();
    for (const id of children) {
      const child = deps.getNote(id);
      if (noteId(child) !== id || bookId(child) !== context.studySetId || noteId(child.parentNote) !== rootId) registryUnavailable();
      if (id === ignoredId) continue;
      const comments = list(child.comments);
      if (comments.some(row => !row?.type || (row.type === 'TextNote' && typeof row.text === 'string' &&
          [bindingPrefix, eventPrefix, transferPrefix].some(prefix => row.text.startsWith(prefix))))) registryUnavailable();
    }
    return byId;
  }
  function saveInitialization(snap, env, io, fresh) {
    const {binding, local, storage} = snap;
    const confirmedUnsaved = fresh || local.pendingInitialization?.phase === saveFailed;
    const attempt = {...local, pendingInitialization:{binding, phase:creating}};
    env.assertControl();
    // A retry can succeed before its phase is written. Retire any earlier failed-save evidence first.
    if (!same(attempt, local)) storage.write(attempt);
    const dirty = io.dirty(env.context.studySetId);
    if (dirty === false || dirty === 0) fail('BRIDGE_EXCERPT_SAVE_UNVERIFIED');
    const saved = env.deps.saveDatabase();
    if (saved === false || saved === 0) {
      // A failed retry cannot disprove an earlier save whose outcome was unknown.
      if (saved === false && confirmedUnsaved) storage.write({...attempt, pendingInitialization:{binding, phase:saveFailed}});
      fail('BRIDGE_EXCERPT_SAVE_UNVERIFIED');
    }
    storage.write({...attempt, pendingInitialization:{binding, phase:saveSucceeded}});
  }
  function finishInitialization(snap, env, io, fresh = false) {
    const {binding, local} = snap;
    if (!binding || snap.records.length) registryUnavailable();
    const intent = local.pendingInitialization;
    if (intent ? !same(intent.binding, binding) :
        (!local.replicaId || binding.initializerReplicaId !== local.replicaId || local.pendingWrite ||
          local.seenTransferId || Object.keys(local.seen).length)) registryUnavailable();
    if (intent?.phase !== saveSucceeded) saveInitialization(snap, env, io, fresh);
    const saved = snapshot(env, io);
    if (!same(binding, saved.binding) || saved.records.length || saved.local.pendingInitialization?.phase !== saveSucceeded)
      registryUnavailable();
    remember(saved, env.deps, {initializedEpoch:binding.epoch, pendingInitialization:null});
    return snapshot(env, io);
  }
  function reconcileMissingInitialization(snap, env, io, allowBootstrap) {
    const {binding, phase} = snap.local.pendingInitialization;
    if (binding?.rootNoteId !== noteId(snap.root) || binding.studySetId !== env.context.studySetId ||
        !validId(binding.branchNoteId)) registryUnavailable();
    const inventory = bootstrapInventory(snap, env, binding.branchNoteId);
    const branch = env.deps.getNote(binding.branchNoteId);
    if (branch == null && !inventory.has(binding.branchNoteId)) {
      if (phase !== saveFailed || !allowBootstrap) registryUnavailable();
      env.assertControl();
      snap.storage.write({...snap.local, pendingInitialization:null});
      return snapshot(env, io);
    }
    // Reattach only the exact empty binding. A confirmed save waits for its parent edge to return.
    if (phase === saveSucceeded || !branch || !inventory.has(binding.branchNoteId) || branch.parentNote ||
        inventory.get(binding.branchNoteId).parentNote || !same(bindingOf(branch), binding) ||
        list(branch.comments).length !== 1 || list(branch.childNotes).length) registryUnavailable();
    env.assertControl();
    io.attach(snap.root, branch);
    return finishInitialization(snapshot(env, io), env, io);
  }
  function bootstrap(snap, env, io) {
    const {deps, context} = env, rootId = noteId(snap.root);
    bootstrapInventory(snap, env);
    env.assertControl();
    const replicaId = snap.local.replicaId || io.uniqueId(), epoch = io.uniqueId();
    if (!validId(replicaId) || !validId(epoch)) fail('BRIDGE_EXCERPT_EVENT_ID_UNAVAILABLE');
    const local = {...snap.local, replicaId};
    // Persist the creator identity before native writes, so a failed intent write is recoverable.
    if (!snap.local.replicaId) snap.storage.write(local);
    const created = io.create(title, context.studySetId);
    const branch = deps.getNote(noteId(created));
    if (noteId(branch) !== noteId(created) || !validId(noteId(branch)) || bookId(branch) !== context.studySetId ||
        branch.parentNote || list(branch.comments).length !== 0 || list(branch.childNotes).length !== 0) registryUnavailable();
    const binding = {version:1, epoch, rootNoteId:rootId, branchNoteId:noteId(branch),
      studySetId:context.studySetId, initializerReplicaId:replicaId};
    io.append(branch, bindingPrefix + JSON.stringify(binding));
    io.attach(snap.root, branch);
    snap.storage.write({...local, pendingInitialization:{binding, phase:creating}});
    return finishInitialization(snapshot(env, io), env, io, true);
  }
  function handoff(params, env, io) {
    const {deps, context} = env;
    env.assertControl();
    const root = readRoot(env, io);
    const rootId = noteId(root);
    if ((rootId !== params.noteId && !(targetAPI().uuid.test(rootId) &&
        rootId.toUpperCase() === params.noteId.toUpperCase())) || bookId(root) !== context.studySetId) registryUnavailable();
    const storage = journal(context, io), local = storage.read();
    if (params.mode === 'identify') {
      const replicaId = local.replicaId || io.uniqueId();
      if (!validId(replicaId)) fail('BRIDGE_EXCERPT_EVENT_ID_UNAVAILABLE');
      if (!local.replicaId) storage.write({...local, replicaId});
      return {resultNoteId:rootId, replicaId, changed:!local.replicaId};
    }
    const snap = snapshot(env, io);
    if (!snap.branch || !snap.chains.size || local.pendingWrite || local.pendingInitialization) registryUnavailable();
    if (params.mode === 'accept') {
      const transfer = snap.transfer;
      if (!transfer || transfer.id !== params.transferId || transfer.to !== local.replicaId || local.pendingHandoff) registryUnavailable();
      const changed = local.acceptedTransferId !== transfer.id;
      if (changed && !snap.transferAtHead) registryUnavailable();
      remember(snap, deps, {acceptedTransferId:transfer.id});
      return {resultNoteId:rootId, transferId:transfer.id, changed};
    }

    const existing = local.pendingHandoff;
    if (!existing && snap.transfer && snap.transfer.from === local.replicaId && snap.transfer.to === params.targetReplicaId)
      return {resultNoteId:rootId, transferId:snap.transfer.id, changed:false};
    if ((!existing && !canAppendRegistry(snap)) || (existing && existing.to !== params.targetReplicaId)) registryUnavailable();
    if (io.canPersist && !io.canPersist()) fail('BRIDGE_EXCERPT_SAVE_UNAVAILABLE');
    const replicaId = local.replicaId || io.uniqueId();
    const transfer = existing || {version:1, epoch:snap.binding.epoch, id:io.uniqueId(), from:replicaId, to:params.targetReplicaId,
      previousId:snap.transfer?.id || '', prefixDigest:deps.digest(canonical(snap.records))};
    if (!validId(transfer.id) || !validId(replicaId) || transfer.from !== replicaId || transfer.to === replicaId ||
        transfer.epoch !== snap.binding.epoch) registryUnavailable();
    if (!same(snap.transfer, transfer)) {
      if ((snap.transfer?.id || '') !== transfer.previousId || transfer.prefixDigest !== deps.digest(canonical(snap.records)))
        registryUnavailable();
      storage.write({...local, replicaId, pendingHandoff:transfer});
      io.append(snap.branch, transferPrefix + JSON.stringify(transfer));
    }
    persist(env, io);
    const saved = snapshot(env, io);
    if (!saved.transferAtHead || !same(saved.transfer, transfer)) registryUnavailable();
    remember(saved, deps, {pendingHandoff:null});
    return {resultNoteId:rootId, transferId:transfer.id, changed:!existing};
  }
  function readAfterMark(id, env, io) {
    try { return targetNote(id,env,io,'excerpt_readback'); }
    catch (error) {
      error.receipt = {...error.receipt, changed:true, registryStatus:'registry_unavailable'};
      throw error;
    }
  }
  function mark(params, env, io) {
    const {deps, context, rpcId} = env;
    env.assertControl();
    let target = targetNote(params.noteId, env, io);
    let snap = snapshot(env, io);
    if (io.canPersist && !io.canPersist()) fail('BRIDGE_EXCERPT_SAVE_UNAVAILABLE');
    if (bookId(snap.root) !== context.studySetId) fail('BRIDGE_EXCERPT_MAIN_STUDY_SET_REQUIRED', 'registry_unavailable');
    const allowBootstrap = params.pending === true && params.initializeRegistry === true;
    if (snap.local.pendingInitialization) {
      if (!params.pending) registryUnavailable();
      snap = snap.branch ? finishInitialization(snap, env, io) : reconcileMissingInitialization(snap, env, io, allowBootstrap);
    }
    if (!snap.branch) {
      if (!allowBootstrap) registryUnavailable();
      snap = bootstrap(snap, env, io);
    } else if (params.pending && !canAppendRegistry(snap) && !snap.records.length &&
        snap.local.replicaId && snap.binding.initializerReplicaId === snap.local.replicaId) {
      snap = finishInitialization(snap, env, io);
    }
    if (!canAppendRegistry(snap)) registryUnavailable();
    target = targetNote(params.noteId,env,io);
    if (initializedLocally(snap) && !snap.local.initializedEpoch) {
      remember(snap, deps);
      snap = snapshot(env, io);
    }
    const host = key(context.studySetId, params.noteId);
    const kind = params.pending ? 'pending_excerpt' : 'cleared';
    const reason = params.note || params.reason || '';
    const unfinished = snap.local.pendingWrite;
    if (unfinished) {
      const head = snap.chains.get(host)?.at(-1);
      if (unfinished.kind !== kind || unfinished.reason !== reason || !same(unfinished, head))
        fail('BRIDGE_EXCERPT_RECONCILIATION_REQUIRED', 'registry_unavailable');
      persist(env, io);
      snap = snapshot(env, io);
      if (!same(snap.chains.get(host)?.at(-1), unfinished)) fail('BRIDGE_EXCERPT_SAVE_UNVERIFIED');
      target = readAfterMark(params.noteId,env,io);
      remember(snap, deps, {pendingWrite:null});
      return {resultNoteId: params.noteId, changed: false, ...resultFor(target, snap, env)};
    }
    const chain = snap.chains.get(host) || [];
    const previous = chain.at(-1);
    const changed = !(previous?.kind === kind && previous.reason === reason);
    if (!previous && !params.pending) return {resultNoteId: params.noteId, changed: false, ...resultFor(target, snap, env)};
    if (changed) {
      env.assertControl();
      target = targetNote(params.noteId, env, io);
      const event = {version: 1, targetNoteId: params.noteId, studySetId: context.studySetId,
        eventId: io.uniqueId(), previousEventId: previous?.eventId || '', operationId: rpcId, kind, reason,
        baselineExcerptIds: kind === 'cleared' ? [] : previous?.kind === kind
          ? previous.baselineExcerptIds : physicalExcerpts(target, env).map(item => item.id)};
      histories([...chain, event]);
      if (chain.some(item => item.operationId === rpcId)) fail('BRIDGE_EXCERPT_REGISTRY_CONFLICT', 'conflict');
      snap.storage.write({...snap.local, pendingWrite: event});
      io.append(snap.branch, eventPrefix + JSON.stringify(event));
      persist(env, io);
      snap = snapshot(env, io);
      if (!same(snap.chains.get(host)?.at(-1), event)) fail('BRIDGE_EXCERPT_SAVE_UNVERIFIED');
      target = readAfterMark(params.noteId,env,io);
    }
    remember(snap, deps, {pendingWrite:null});
    return {resultNoteId: params.noteId, changed, ...resultFor(target, snap, env)};
  }
  async function refresh(id, env, io = nativeDeps()) {
    env.assertControl();
    const before = query(id, env, io, {witness:false,allowInactive:false});
    const revalidate = () => {
      env.assertControl();
      return readTarget(id,env,io,'index_revalidate');
    };
    const refreshed = await env.deps.refreshExcerptIndex(id, env.context, env.assertControl, revalidate);
    if (refreshed?.targetDiagnostic) throw Object.assign(new Error(refreshed.error),
      {receipt:{targetDiagnostic:refreshed.targetDiagnostic}});
    if (!refreshed?.success) env.assertControl();
    if (refreshed?.error === 'BRIDGE_EXCERPT_TARGET_UNAVAILABLE') fail(refreshed.error);
    if (refreshed?.success !== true || refreshed.id !== id || !refreshed.indexEvidence ||
        !same(refreshed.indexEvidence, env.deps.readExcerptIndexEvidence(id))) fail('BRIDGE_EXCERPT_INDEX_UNVERIFIED');
    let after;
    try {
      env.assertControl();
      after = query(id, env, io, {phase:'excerpt_readback',witness:false,allowInactive:false});
      if (before.indexRevision !== after.indexRevision || before.eventId !== after.eventId)
        fail('BRIDGE_EXCERPT_INDEX_STALE');
    } catch (error) {
      error.receipt = {...error.receipt, changed:true, indexEvidence:refreshed.indexEvidence};
      throw error;
    }
    const storage = journal(env.context, io), local = storage.read();
    const host = key(env.context.studySetId, id);
    const witness = after.indexRevision ? {revision: after.indexRevision, evidence: refreshed.indexEvidence} : null;
    if (!same(witness, local.indexed[host] ?? null)) {
      const indexed = {...local.indexed};
      if (witness) indexed[host] = witness;
      else delete indexed[host];
      storage.write({...local, indexed});
    }
    if (after.indexRevision) after.excerptWorkflowState = 'completed';
    return {resultNoteId: id, changed: true, ...after};
  }
  function run(params, env) {
    const io = env.deps.excerptIO || nativeDeps();
    if (params.noteId.toUpperCase() === env.anchorId.toUpperCase()) fail('BRIDGE_ANCHOR_MISMATCH');
    if (params.action === 'handoffExcerptRegistry') return handoff(params, env, io);
    return params.action === 'markExcerptPending' ? mark(params, env, io) : refresh(params.noteId, env, io);
  }
  async function afterMerge(receipt, env) {
    if (!['merged', 'alreadyMerged'].includes(receipt.mergeStatus)) return null;
    const io = env.deps.excerptIO || nativeDeps();
    const readEnv = {...env, assertControl: env.assertContext};
    try {
      readEnv.assertControl();
      return await refresh(receipt.targetNoteId, readEnv, io);
    } catch (error) {
      const errorCode = String(error?.message || error).split(':')[0];
      try { env.deps.logError(Object.assign(new Error(errorCode), {detail:{
        rpcId:receipt.rpcId || env.rpcId, errorCode, phase:error?.receipt?.targetDiagnostic?.phase || 'excerpt_readback',
      }})); } catch (_) {}
      let status;
      try { readEnv.assertControl(); status = query(receipt.targetNoteId, readEnv, io, {witness:false}); } catch (_) {}
      return {...(status || unavailable(error)), ...error.receipt, errorCode};
    }
  }
  async function attachToolbarExcerpt(owner, payload, deps, getTarget, save) {
    const context = deps.context(owner);
    const {targetNoteId, sourceNoteId, studySetId, windowId, requestId} = payload || {};
    const assertContext = () => {
      const current = deps.context(owner);
      if (!current || current.studySetId !== studySetId || current.database !== context?.database ||
          !windowId || owner.window !== windowId) throw new Error('BRIDGE_CONTEXT_CHANGED');
    };
    assertContext();
    if (!validId(targetNoteId) || !validId(sourceNoteId) || targetNoteId.toUpperCase() === sourceNoteId.toUpperCase() ||
        (requestId !== undefined && (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(requestId))))
      throw new Error('BRIDGE_INVALID_PARAMS');
    const token = requestId ?? (deps.excerptIO?.uniqueId() || nativeDeps().uniqueId());
    const rpcId = 'toolbar-' + deps.digest(token).slice(0, 64);
    const previewRpcId = rpcId + '-preview';
    const previewFile = deps.receiptPath(context, previewRpcId);
    const file = deps.receiptPath(context, rpcId);
    const anchorId = '@toolbar';
    const action = 'mergeSingleExcerpt';
    const base = {rpcId, anchorNoteId: anchorId, action, targetNoteId, sourceNoteId, studySetId};
    const env = {anchorId, context, deps, getTarget, save,
      assertControl: assertContext, assertContext};
    const merge = mergeExecutor();
    if (activeToolbarRequests.has(file)) throw new Error('BRIDGE_MERGE_RECONCILIATION_REQUIRED');
    const previous = deps.readReceipt(file);
    if (previous) {
      if (Object.keys(base).some(k => previous[k] !== base[k]) || previous.state === 'running')
        throw new Error('BRIDGE_MERGE_RECONCILIATION_REQUIRED');
      return previous.state === 'completed'
        ? {...previous, workflow: await afterMerge(previous, env)}
        : previous;
    }
    activeToolbarRequests.add(file);
    try {
      const params = {action, noteId: targetNoteId, sourceNoteId};
      const io = deps.excerptIO || nativeDeps();
      const target = targetNote(targetNoteId, env, io);
      const preview = merge.run({...params, mode: 'preview'}, {...env, rpcId: previewRpcId, file: previewFile});
      if (preview.mergeStatus === 'alreadyMerged')
        return {...base, ...preview, state: 'completed', workflow: await afterMerge(preview, env)};
      if (!preview.canMerge) throw new Error(preview.writeErrorCode || 'BRIDGE_MERGE_PREVIEW_UNAVAILABLE');
      const confirm = deps.confirmExcerptMerge || (() => MNUtil.confirm('合并单条原文摘录',
        '将选中摘录并入「' + String(target.noteTitle || targetNoteId) + '」的摘录区。'));
      if (await confirm(payload) !== true) return {...base, state: 'skipped', changed: false};
      assertContext();
      save(previewFile, {...base, ...preview, rpcId: previewRpcId, state: 'completed'}, deps);
      save(file, {...base, state: 'running'}, deps);
      let result, settle;
      try {
        const {afterJournal, ...merged} = await merge.run({...params, mode: 'merge', previewRpcId,
          expectedTargetRevision: preview.targetRevision, expectedTargetCommentCount: preview.targetCommentCount,
          expectedChildIdsHash: preview.targetChildIdsHash, expectedTargetSubtreeHash: preview.targetSubtreeHash},
        {...env, rpcId, file});
        settle = afterJournal;
        result = {...base, ...merged, state: 'completed'};
      } catch (error) {
        settle = error.afterJournal;
        result = {...base, changed: false, ...error.receipt, state: 'error', errorCode: String(error.message).split(':')[0]};
      }
      save(file, result, deps);
      settle?.();
      if (result.state === 'completed') {
        // The durable native receipt is finalized before asynchronous indexing.
        return {...result, workflow: await afterMerge(result, env)};
      }
      return result;
    } finally { activeToolbarRequests.delete(file); }
  }

  return {excludes, exclusionPredicate, readTarget, run, query, pendingCards, afterMerge, attachToolbarExcerpt};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseExcerptWorkflow;
