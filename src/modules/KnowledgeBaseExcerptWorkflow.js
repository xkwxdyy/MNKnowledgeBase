/* Shared pending/cleared facts and their device-local, read-only projection. */
var KnowledgeBaseExcerptWorkflow = (() => {
  'use strict';
  const title = 'MNKB 摘录登记 · v1';
  const bindingPrefix = 'MNKB_EXCERPT_BINDING_V1:';
  const eventPrefix = 'MNKB_EXCERPT_EVENT_V1:';
  const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
  const noteId = note => String(note?.noteId || '');
  const bookId = note => String(note?.notebookId || '');
  const key = (book, id) => JSON.stringify([book, id]);
  const canonical = value => (typeof KnowledgeBasePlanCore !== 'undefined' ? KnowledgeBasePlanCore
    : require('./KnowledgeBasePlanCore')).canonical(value);
  const same = (a, b) => a === b || (a != null && b != null && canonical(a) === canonical(b));
  const activeToolbarRequests = new Set();
  function bindingOf(note) {
    const raw = note?.note || note;
    try {
      const row = raw?.comments?.[0];
      if (row?.type !== 'TextNote' || typeof row.text !== 'string' || !row.text.startsWith(bindingPrefix)) return null;
      const binding = JSON.parse(row.text.slice(bindingPrefix.length));
      return binding?.version === 1 && validId(binding.epoch) && validId(binding.rootNoteId) &&
        validId(binding.branchNoteId) && binding.branchNoteId === noteId(raw) &&
        binding.studySetId === bookId(raw) && binding.rootNoteId !== binding.branchNoteId ? binding : null;
    } catch (_) { return null; }
  }
  const isBranch = note => Boolean(bindingOf(note));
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
      if (typeof MNUtil !== 'undefined' && MNUtil.dbFolder && typeof KnowledgeBasePlanRuntime !== 'undefined')
        binding = journal({database: MNUtil.dbFolder}, nativeDeps()).read().binding;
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
  function wrap(raw) {
    const note = MNNote.new(raw, false);
    if (noteId(note) !== noteId(raw) || bookId(note) !== bookId(raw)) fail('BRIDGE_EXCERPT_NATIVE_STATE_UNAVAILABLE');
    return note;
  }
  function nativeDeps() {
    return {
      rootId: () => KnowledgeBaseTemplate.getConfiguredReference('roots', 'defaultKnowledgeBase'),
      isProposition: raw => KnowledgeBaseTemplate.getNoteType(wrap(raw), true, false) === '命题',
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
      physical: raw => KnowledgeBaseMergeTransaction.bridgeExcerptSnapshot(raw),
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
  function readRegistry(env, io, local) {
    const requested = io.rootId();
    if (!requested) fail('BRIDGE_EXCERPT_NO_WORKSPACE_ROOT', 'no_workspace_root');
    const {deps} = env;
    const root = deps.getNote(requested);
    if (!root || noteId(root) !== requested || !bookId(root) || isBranch(root))
      fail('BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'registry_unavailable');
    const children = list(root.childNotes);
    if (children.some(child => !noteId(child))) fail('BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'registry_unavailable');
    const matches = children.filter(child => isBranch(child) || (local.binding && noteId(child) === local.binding.branchNoteId));
    if (matches.length > 1) fail('BRIDGE_EXCERPT_REGISTRY_CONFLICT', 'conflict');
    if (!matches.length) {
      if (local.binding) fail('BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'registry_unavailable');
      return {root, branch: null};
    }
    const branch = deps.getNote(noteId(matches[0]));
    if (!branch || noteId(branch) !== noteId(matches[0]) || bookId(branch) !== bookId(root) ||
        noteId(branch.parentNote) !== noteId(root) || list(branch.childNotes).length !== 0) {
      fail('BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'registry_unavailable');
    }
    const comments = list(branch.comments);
    const texts = comments.map(row => row?.type === 'TextNote' ? row.text : null);
    if (typeof texts[0] !== 'string' || !texts[0].startsWith(bindingPrefix) ||
        !texts.slice(1).every(text => typeof text === 'string' && text.startsWith(eventPrefix))) {
      fail('BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'registry_unavailable');
    }
    const binding = bindingOf(branch);
    if (!binding || binding.rootNoteId !== requested || (local.binding && !same(local.binding, binding)))
      fail('BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'registry_unavailable');
    const chains = histories(texts.slice(1).map(text => JSON.parse(text.slice(eventPrefix.length))));
    for (const [host, witness] of Object.entries(local.seen)) {
      const chain = chains.get(host) || [];
      const index = chain.findIndex(event => event.eventId === witness.event.eventId);
      const prefix = chain.slice(0, index + 1);
      // Older local receipts hashed the original native JSON key order.
      if (index < 0 || (deps.digest(canonical(prefix)) !== witness.digest &&
          deps.digest(JSON.stringify(prefix)) !== witness.digest))
        fail('BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'registry_unavailable');
    }
    return {root, branch, binding, chains};
  }
  function snapshot(env, io) {
    const storage = journal(env.context, io);
    const local = storage.read();
    if (local.version !== 1 || !local.seen || !local.indexed) fail('BRIDGE_EXCERPT_LOCAL_STATE_UNAVAILABLE');
    const registry = readRegistry(env, io, local);
    return {storage, local, ...registry};
  }
  function verifiedRegistry(snap) {
    const {local, binding, chains} = snap;
    if (!binding || !local.binding) return false;
    if (local.initializedEpoch === binding.epoch) return true;
    // The first candidate saved this exact empty bootstrap witness before
    // its key-order bug stopped the first event. An observed remote branch
    // was only ever marked confirmed after it already contained an event.
    return local.initializedEpoch === undefined && local.confirmed === true && !local.pendingWrite &&
      Object.keys(local.seen).length === 0 && chains.size === 0;
  }
  function remember(snap, deps, {initializedEpoch = snap.local.initializedEpoch ?? null, settled = false} = {}) {
    const seen = Object.fromEntries([...snap.chains].map(([host, chain]) =>
      [host, {event: chain.at(-1), digest: deps.digest(canonical(chain))}]));
    const next = {...snap.local, binding: snap.binding, initializedEpoch, seen, pendingWrite: settled ? null : snap.local.pendingWrite ?? null};
    if (!same(next, snap.local)) snap.storage.write(next);
  }
  function physicalExcerpts(target, env, io) {
    const {deps} = env, book = bookId(target), owner = noteId(target).toUpperCase();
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
      const evidence = io.physical(raw);
      if (evidence[0] == null || !String(raw.docMd5 || '').trim()) {
        if (expectedPhysical) fail('BRIDGE_EXCERPT_SOURCE_UNAVAILABLE');
        continue;
      }
      if (noteId(raw).toUpperCase() !== id.toUpperCase() || typeof raw.realGroupNoteIdForTopicId !== 'function')
        fail('BRIDGE_EXCERPT_SOURCE_UNAVAILABLE');
      const owners = [raw.groupNoteId, raw.realGroupNoteIdForTopicId(book)].filter(Boolean)
        .map(value => String(value).toUpperCase()).filter(value => value !== id.toUpperCase());
      if (!owners.includes(owner)) {
        if (expectedPhysical && owners.length) fail('BRIDGE_EXCERPT_SOURCE_UNAVAILABLE');
        continue;
      }
      if (owners.some(value => value !== owner) || raw.parentNote || raw.startPage == null ||
          !Number.isSafeInteger(Number(raw.startPage)) || Number(raw.startPage) < 0 ||
          (!raw.excerptPic && (!raw.startPos || !raw.endPos)) || physical.some(item => item.id === id.toUpperCase()))
        fail('BRIDGE_EXCERPT_SOURCE_UNAVAILABLE');
      physical.push({id: id.toUpperCase(), evidence});
    }
    return physical;
  }
  function project(target, event, indexed, env, io) {
    if (!event) return {excerptWorkflowState: 'unmarked'};
    if (event.kind === 'cleared') return {excerptWorkflowState: 'cleared'};
    try {
      const sources = physicalExcerpts(target, env, io).filter(item => !event.baselineExcerptIds.includes(item.id));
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
  function targetNote(id, env, io, allowInactive = false) {
    const raw = env.getTarget(id, allowInactive ? null : env.context.studySetId, env.deps);
    if (!raw || raw.summary || raw.childMindMap || excludes(raw) || !io.isProposition(raw))
      fail('BRIDGE_EXCERPT_TARGET_UNAVAILABLE');
    return raw;
  }
  function resultFor(target, snap, env, io) {
    const host = key(bookId(target), noteId(target));
    const event = snap.chains.get(host)?.at(-1);
    if (!verifiedRegistry(snap)) return unavailable(null, event ?? snap.local.seen[host]?.event);
    return {registryStatus: event ? 'found' : 'absent_verified', eventId: event?.eventId || null,
      reason: event?.reason || '', ...project(target, event, snap.local.indexed[host], env, io)};
  }
  function query(id, env, io = nativeDeps()) {
    const target = targetNote(id, env, io, true);
    try {
      const snap = snapshot(env, io);
      if (!snap.branch || snap.local.pendingWrite) {
        const unfinished = snap.local.pendingWrite;
        const pending = unfinished?.targetNoteId === id && unfinished.studySetId === bookId(target) ? unfinished : null;
        return unavailable(null, snap.local.seen[key(bookId(target), id)]?.event || pending);
      }
      remember(snap, env.deps, {
        initializedEpoch: verifiedRegistry(snap) ? snap.binding.epoch : null,
      });
      return resultFor(target, snap, env, io);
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
      if (snap.local.pendingWrite) fail('BRIDGE_EXCERPT_SAVE_UNVERIFIED', 'registry_unavailable');
      remember(snap, env.deps, {
        initializedEpoch: verifiedRegistry(snap) ? snap.binding.epoch : null,
      });
      const cards = [];
      for (const chain of snap.chains.values()) {
        const event = chain.at(-1);
        if (event.kind !== 'pending_excerpt') continue;
        const {targetNoteId, studySetId} = event;
        let status;
        try {
          const target = targetNote(targetNoteId, env, io, true);
          if (bookId(target) === studySetId) status = resultFor(target, snap, env, io);
        } catch (_) {}
        status ||= unavailable(null, event);
        if (status.excerptWorkflowState !== 'completed') cards.push({targetNoteId, studySetId, ...status});
      }
      return {registryStatus: verifiedRegistry(snap) ? 'verified' : 'registry_unavailable', cards};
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
  function mark(params, env, io) {
    const {deps, context, rpcId} = env;
    env.assertControl();
    let target = targetNote(params.noteId, env, io);
    let snap = snapshot(env, io);
    if (io.canPersist && !io.canPersist()) fail('BRIDGE_EXCERPT_SAVE_UNAVAILABLE');
    if (bookId(snap.root) !== context.studySetId) fail('BRIDGE_EXCERPT_MAIN_STUDY_SET_REQUIRED', 'registry_unavailable');
    if (!snap.branch) {
      if (!params.pending) fail('BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'registry_unavailable');
      // Only an explicit positive mark can initialize a never-bound main root.
      const topic = deps.getTopic();
      if (String(topic?.topicId) !== context.studySetId || list(topic.notes).some(isBranch))
        fail('BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'registry_unavailable');
      const epoch = io.uniqueId();
      if (!validId(epoch)) fail('BRIDGE_EXCERPT_EVENT_ID_UNAVAILABLE');
      const created = io.create(title, context.studySetId);
      const branch = deps.getNote(noteId(created));
      if (noteId(branch) !== noteId(created) || !validId(noteId(branch)) || bookId(branch) !== context.studySetId ||
          branch.parentNote || list(branch.comments).length !== 0 || list(branch.childNotes).length !== 0)
        fail('BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'registry_unavailable');
      const binding = {version: 1, epoch, rootNoteId: noteId(snap.root), branchNoteId: noteId(branch), studySetId: context.studySetId};
      io.append(branch, bindingPrefix + JSON.stringify(binding));
      io.attach(snap.root, branch);
      persist(env, io);
      snap = snapshot(env, io);
      if (!same(binding, snap.binding)) fail('BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'registry_unavailable');
      remember(snap, deps, {initializedEpoch: binding.epoch});
      snap = snapshot(env, io);
    }
    // Seeing a binding or a valid prefix of a remote chain cannot prove absence
    // or authorize an append. Only local initialization establishes this witness.
    if (!verifiedRegistry(snap)) fail('BRIDGE_EXCERPT_REGISTRY_UNAVAILABLE', 'registry_unavailable');
    if (!snap.local.initializedEpoch) {
      remember(snap, deps, {initializedEpoch: snap.binding.epoch});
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
      remember(snap, deps, {initializedEpoch: snap.binding.epoch, settled: true});
      return {resultNoteId: params.noteId, changed: false, ...resultFor(target, snap, env, io)};
    }
    const chain = snap.chains.get(host) || [];
    const previous = chain.at(-1);
    const changed = !(previous?.kind === kind && previous.reason === reason);
    if (!previous && !params.pending) return {resultNoteId: params.noteId, changed: false, ...resultFor(target, snap, env, io)};
    if (changed) {
      env.assertControl();
      target = targetNote(params.noteId, env, io);
      const event = {version: 1, targetNoteId: params.noteId, studySetId: context.studySetId,
        eventId: io.uniqueId(), previousEventId: previous?.eventId || '', operationId: rpcId, kind, reason,
        baselineExcerptIds: kind === 'cleared' ? [] : previous?.kind === kind
          ? previous.baselineExcerptIds : physicalExcerpts(target, env, io).map(item => item.id)};
      histories([...chain, event]);
      if (chain.some(item => item.operationId === rpcId)) fail('BRIDGE_EXCERPT_REGISTRY_CONFLICT', 'conflict');
      snap.storage.write({...snap.local, pendingWrite: event});
      io.append(snap.branch, eventPrefix + JSON.stringify(event));
      persist(env, io);
      snap = snapshot(env, io);
      if (!same(snap.chains.get(host)?.at(-1), event)) fail('BRIDGE_EXCERPT_SAVE_UNVERIFIED');
    }
    remember(snap, deps, {initializedEpoch: snap.binding.epoch, settled: true});
    return {resultNoteId: params.noteId, changed, ...resultFor(target, snap, env, io)};
  }
  async function refresh(id, env, io = nativeDeps()) {
    env.assertControl();
    targetNote(id, env, io);
    const before = query(id, env, io);
    const refreshed = await env.deps.refreshExcerptIndex(id, env.context, env.assertControl);
    env.assertControl();
    if (refreshed?.error === 'BRIDGE_EXCERPT_TARGET_UNAVAILABLE') fail(refreshed.error);
    if (refreshed?.success !== true || refreshed.id !== id || !refreshed.indexEvidence ||
        !same(refreshed.indexEvidence, env.deps.readExcerptIndexEvidence(id))) fail('BRIDGE_EXCERPT_INDEX_UNVERIFIED');
    const after = query(id, env, io);
    if (before.indexRevision !== after.indexRevision || before.eventId !== after.eventId)
      fail('BRIDGE_EXCERPT_INDEX_STALE');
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
      let status;
      try { readEnv.assertControl(); status = query(receipt.targetNoteId, readEnv, io); } catch (_) {}
      return {...(status || unavailable(error)), errorCode: String(error?.message || error).split(':')[0]};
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
    const merge = typeof KnowledgeBaseBridgeMergeSingleExcerpt !== 'undefined' ? KnowledgeBaseBridgeMergeSingleExcerpt
      : require('./KnowledgeBaseBridgeMergeSingleExcerpt');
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
        const {afterJournal, ...merged} = merge.run({...params, mode: 'merge', previewRpcId,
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

  return {excludes, exclusionPredicate, run, query, pendingCards, afterMerge, attachToolbarExcerpt};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseExcerptWorkflow;
