/* Complete native inventory and synchronous, journaled organization batches. */
var KnowledgeBasePlanRuntime = (function () {
  'use strict';
  const structuralFields = ['所属', '包含', '相关链接'];
  const clone = value => JSON.parse(JSON.stringify(value));
  let busy = false, referenceScope = null, stepMetrics = null;
  function withReferences(owner, fn) {
    return KnowledgeBaseNativeReferences.withScope(owner, facts => {
      const previous = referenceScope; referenceScope = facts;
      try { return fn(facts); } finally { referenceScope = previous; }
    });
  }
  function need(value, message) { if (!value) throw new Error(message); }
  function core() { return KnowledgeBasePlanCore; }
  const same = (a, b) => core().same(a, b);
  function text(value) { return value == null || KnowledgeBaseTemplate.isNSNullLike(value) ? '' : String(value); }
  function preparePlan(plan) {
    const prepared = core().prepare(plan);
    for (const step of prepared.steps) if (step.operation.op === 'rename') {
      const title = step.operation.title;
      for (let index = 0; index < title.length; index++) {
        const unit = title.charCodeAt(index);
        if (unit >= 0xD800 && unit <= 0xDBFF) {
          const next = title.charCodeAt(index + 1);
          need(next >= 0xDC00 && next <= 0xDFFF, 'organization-new-title-invalid-unicode'); index++;
        } else need(unit < 0xDC00 || unit > 0xDFFF, 'organization-new-title-invalid-unicode');
      }
    }
    return prepared;
  }
  function scalar(value) { return value == null || KnowledgeBaseTemplate.isNSNullLike(value) ? null : clone(value); }
  function hash(value) {
    const metrics = stepMetrics, started = metrics && Date.now();
    let succeeded = false;
    if (metrics) { metrics.hashCalls++; metrics.hashUtf16Units += value.length; }
    // Main loads the private local-context implementation. Older embeddings
    // retain compatibility only when the module is wholly absent; a present
    // but broken implementation must fail rather than silently change backend.
    try {
      if (typeof KnowledgeBasePlanDigest !== 'undefined') {
        need(KnowledgeBasePlanDigest && typeof KnowledgeBasePlanDigest.sha256 === 'function', 'organization-digest-unavailable');
        const result = KnowledgeBasePlanDigest.sha256(value); succeeded = true; return result;
      }
      const result = MNUtil.sha256FromBase64(MNUtil.string2data(value).base64Encoding()); succeeded = true; return result;
    } finally {
      if (metrics) { metrics.hashMs += Date.now() - started; if (succeeded) collectHashTiming(metrics); }
    }
  }
  function collectHashTiming(metrics) {
    // Optional, content-free backend diagnostics never alter a valid digest or
    // replace an actual hashing exception. Older digest modules have no getter.
    try {
      if (typeof KnowledgeBasePlanDigest === 'undefined') return;
      const timing = KnowledgeBasePlanDigest.lastTiming;
      if (!timing || timing.completed !== true) return;
      const fields = { utf8Ms: 'hashUtf8Ms', digestMs: 'hashKernelMs', totalMs: 'hashBackendTotalMs', utf16Length: 'hashBackendUtf16Units', utf8Length: 'hashBackendUtf8Bytes' };
      metrics.hashTimingCalls = (metrics.hashTimingCalls || 0) + 1;
      for (const key of Object.keys(fields)) if (typeof timing[key] === 'number' && Number.isFinite(timing[key]) && timing[key] >= 0) {
        metrics[fields[key]] = (metrics[fields[key]] || 0) + timing[key];
        if (key === 'utf8Ms') metrics.hashUtf8TimingCalls = (metrics.hashUtf8TimingCalls || 0) + 1;
      }
      if (timing.digestIncludesUtf8 === true) metrics.hashKernelIncludesUtf8Calls = (metrics.hashKernelIncludesUtf8Calls || 0) + 1;
      if (typeof timing.backendName === 'string' && timing.backendName.length <= 100) metrics.hashLastBackend = timing.backendName;
    } catch (_) { metrics.hashTimingReadErrors = (metrics.hashTimingReadErrors || 0) + 1; }
  }
  function timed(metrics, name, fn) { const started = Date.now(); try { return fn(); } finally { metrics[name] = (metrics[name] || 0) + Date.now() - started; } }
  function paths() {
    need(MNUtil.dbFolder, 'organization-storage-unavailable');
    const directory = MNUtil.dbFolder + '/data/mnkb-organization';
    return { directory, request: directory + '/request.json', result: directory + '/result.json', snapshot: directory + '/snapshot.json', plan: directory + '/plan.json', receipts: directory + '/receipts' };
  }
  function read(path) { return MNUtil.isfileExists(path) ? JSON.parse(MNUtil.readText(path)) : null; }
  function write(path, value) {
    // Reject lossy/non-JSON input before touching an existing recovery file.
    // Compare against the captured value even if the native writer mutates its argument.
    const expected = core().canonical(value);
    need(MNUtil.writeJSON(path, JSON.parse(expected)) === true, 'organization-file-write-failed');
    need(core().canonical(read(path)) === expected, 'organization-file-readback-failed');
  }
  function requestPath(requestId) {
    need(typeof requestId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(requestId), 'invalid-request-id');
    return paths().receipts + '/' + requestId + '.json';
  }
  function scope(owner, studySetId, databaseFolder) {
    need(owner && owner.window === MNUtil.currentWindow, 'organization-window-changed');
    need(!databaseFolder || MNUtil.dbFolder === databaseFolder, 'organization-database-changed');
    const current = text(MNUtil.currentNotebookId);
    need(current && (!studySetId || current === studySetId), 'organization-study-set-changed');
    return current;
  }
  function identity(owner) {
    const databaseFolder = MNUtil.dbFolder, studySetId = scope(owner);
    need(typeof databaseFolder === 'string' && databaseFolder.length > 0, 'organization-storage-unavailable');
    const result = { schema: 'mnkb.organization-identity.v1', databaseFolder, studySetId };
    scope(owner, studySetId, databaseFolder); return result;
  }
  function readNote(id, studySetId) {
    if (stepMetrics) stepMetrics.runtimeReadNoteCalls++;
    const native = MNUtil.getNoteById(id, false), wrapped = native && MNNote.new(native, false);
    need(wrapped && text(wrapped.noteId) === id && text(wrapped.notebookId) === studySetId, 'organization-card-identity-changed');
    wrapped.note = native; return wrapped;
  }
  function referenceRecord(wrapped, info) {
    const origin = text(wrapped.note.originNoteId), linked = !!origin;
    let resolvedSourceNoteId = null;
    if (linked && info && info.state === 'known' && info.originChain.length && info.originChain.every(row => row.hasReferenceBit8 === true)) resolvedSourceNoteId = info.originChain[info.originChain.length - 1].id;
    return { originLinked: linked, isReference: linked, resolvedSourceNoteId, protection: linked ? 'origin-linked' : null, facts: clone(info) };
  }
  function registryExclusion() {
    return typeof KnowledgeBaseExcerptWorkflow === 'undefined' ? () => false : KnowledgeBaseExcerptWorkflow.exclusionPredicate();
  }
  function registryTopology(notes, lookup) {
    return notes.map(raw => {
      const id = text(raw.noteId), parentId = text(raw.parentNote?.noteId), children = Array.from(raw.childNotes || [], n => text(n.noteId));
      const parent = parentId ? lookup(parentId) : null;
      need(id && new Set(children).size === children.length &&
        (!parentId || (parent && Array.from(parent.childNotes || []).filter(n => text(n.noteId) === id).length === 1)) &&
        children.every(child => text(lookup(child)?.parentNote?.noteId) === id), 'organization-registry-native-topology-invalid');
      return {id, parentId, children};
    }).sort((a, b) => a.id.localeCompare(b.id));
  }
  function verifyRegistryTopology(expected) {
    if (!expected.length) return;
    const lookup = id => MNUtil.getNoteById(id, false);
    const current = expected.map(row => lookup(row.id));
    need(current.every(Boolean) && same(registryTopology(current, lookup), expected), 'organization-registry-native-topology-changed');
  }
  function protectionReason(wrapped, studySetId, info) {
    if (typeof KnowledgeBaseExcerptWorkflow !== 'undefined' && KnowledgeBaseExcerptWorkflow.excludes(wrapped)) return 'excerpt-registry';
    if (typeof wrapped.realGroupNoteIdForTopicId !== 'function') return 'card-group-identity-unavailable';
    const real = text(wrapped.realGroupNoteIdForTopicId(studySetId)), group = text(wrapped.groupNoteId), id = text(wrapped.noteId);
    if ((real && real !== id) || (group && group !== id)) return 'merged-card';
    if (!info || info.ownIdentityKnown !== true) return 'native-reference-identity-unknown';
    return text(wrapped.note.originNoteId) ? 'origin-linked' : '';
  }
  function note(id, studySetId, physicalOriginMove = false) {
    need(referenceScope, 'organization-native-reference-scope-required'); referenceScope.assertActive();
    const wrapped = readNote(id, studySetId), info = referenceScope.getInfo(id), reason = protectionReason(wrapped, studySetId, info);
    need(!reason || (physicalOriginMove && reason === 'origin-linked'), 'organization-protected-card:' + reason + ':' + id); return wrapped;
  }
  function type(n, knownFields) {
    const T = KnowledgeBaseTemplate;
    const field = name => knownFields ? knownFields.includes(name) : T.findFieldObjectByNormalizedName(n, name);
    const belonging = field('所属'), contain = field('包含'), related = field('相关链接');
    if (belonging && contain) return '归类';
    if (!belonging && !related) return '';
    return T.getNoteType(n, true, false) || T.getNoteTypeByColor(n.colorIndex) || '';
  }
  function links(n, field) {
    const T = KnowledgeBaseTemplate;
    return [...new Set(T.extractNoteLinkUrlsFromField(n, field, { rawComments: true }).map(url => T.extractNoteIdFromLinkUrl(url)).filter(Boolean).map(id => String(id).toUpperCase()))].sort();
  }
  function nativeRecord(n) {
    const T = KnowledgeBaseTemplate, rawComments = T.getSafeComments(n, false);
    return { title: text(n.noteTitle), colorIndex: n.colorIndex, docMd5: text(n.docMd5), startPage: scalar(n.startPage), endPage: scalar(n.endPage),
      groupNoteId: scalar(n.groupNoteId), originNoteId: scalar(n.note.originNoteId),
      excerpt: clone(KnowledgeBaseMergeTransaction.captureNativeExcerptSnapshot(n.note)), comments: clone(rawComments),
      backingExcerpts: rawComments.filter(c => c && c.type === 'LinkNote').map(c => {
        const id = text(c.noteid || c.noteId), backing = id && MNUtil.getNoteById(id, false);
        need(id && backing, 'organization-merged-excerpt-backing-missing');
        return { id, groupNoteId: scalar(backing.groupNoteId), originNoteId: scalar(backing.originNoteId),
          excerpt: clone(KnowledgeBaseMergeTransaction.captureNativeExcerptSnapshot(backing)) };
      }) };
  }
  // Position and title changes do not depend on comments, excerpts or their backing notes.
  function captureLocalCard(owner, id) {
    const studySetId = scope(owner), n = readNote(id, studySetId), group = text(n.groupNoteId), origin = text(n.note.originNoteId);
    need(typeof n.realGroupNoteIdForTopicId === 'function', 'scoped-group-identity-unavailable');
    const realGroup = text(n.realGroupNoteIdForTopicId(studySetId));
    return { id, parentId: n.parentNote ? text(n.parentNote.noteId) : null,
      children: Array.from(n.childNotes || []).map(child => text(child.noteId)), title: text(n.noteTitle),
      editable: !origin && (!group || group === id) && (!realGroup || realGroup === id) && !registryExclusion()(n) };
  }
  function headerOnlyFields(native, allowed) {
    // No native-link, markdown, excerpt, merged or media semantics are inferred.
    // For plain HTML headers the legacy manager type/text/index are identical
    // to this raw view and neither relations nor structural standalone skips exist.
    const T = KnowledgeBaseTemplate;
    if (!allowed || native.excerpt !== null || native.backingExcerpts.length ||
        (native.groupNoteId !== null && native.groupNoteId !== '') || (native.originNoteId !== null && native.originNoteId !== '') ||
        typeof MNComment === 'undefined' || typeof MNComment.getCommentType !== 'function' || typeof T.normalizeFieldName !== 'function') return null;
    const names = new Set(), keys = new Set(['type', 'text', 'html', 'htmlSize', 'medialst', 'tag']);
    for (const comment of native.comments) {
      if (!comment || !['HtmlNote', 'HtmlComment'].includes(comment.type) || typeof comment.text !== 'string' ||
          Object.keys(comment).some(key => !keys.has(key)) || (comment.tag !== undefined && comment.tag !== null && comment.tag !== '') || (comment.medialst !== undefined && (!Array.isArray(comment.medialst) || comment.medialst.length)) ||
          (comment.html !== undefined && (typeof comment.html !== 'string' || /<(?:img|svg|audio|video|canvas|object|embed|iframe)\b|url\s*\(/i.test(comment.html))) ||
          MNComment.getCommentType(comment) !== 'HtmlComment') return null;
      // Exactly parseNoteComments.safeNormalizeFieldText + normalizeFieldName.
      const normalized = comment.text.replace(/\s+/g, ' ').trim().replace(/[：:；;，,。.!！?？]/g, '');
      if (normalized) names.add(T.normalizeFieldName(normalized));
    }
    return structuralFields.filter(field => names.has(T.normalizeFieldName(field)));
  }
  function captureEntry(id, studySetId, info, allowHeaderOnly = true, excluded = registryExclusion()) {
    const T = KnowledgeBaseTemplate, n = readNote(id, studySetId), native = nativeRecord(n), reason = protectionReason(n, studySetId, info),
      fastFields = headerOnlyFields(native, allowHeaderOnly && !reason),
      wrapped = fastFields ? [] : T.getSafeComments(n, true), skip = new Set(), relations = {}, fields = [];
    structuralFields.forEach(field => {
      relations[field] = fastFields ? [] : links(n, field);
      const f = fastFields ? fastFields.includes(field) : T.findFieldObjectByNormalizedName(n, field);
      if (!f) return;
      fields.push(field);
      for (const index of f.excludingFieldBlockIndexArr || []) if (T.getStandaloneNoteLinkInfoFromComment(wrapped[index])) {
        const indices = T.getRawCommentIndicesForManagerIndices(n, [index]);
        need(indices.length === 1, 'organization-comment-index-unavailable'); skip.add(indices[0]);
      }
    });
    const belonging = {};
    for (const parentId of relations['所属']) {
      const rawParent = MNUtil.getNoteById(parentId, false), parent = rawParent && MNNote.new(rawParent, false);
      const record = parent && T.readClassificationBelongingRecord(parent, n);
      belonging[parentId] = record ? { version: record.version, noteId: record.noteId, parentId: record.parentId, auto: record.auto, manual: record.manual, parents: clone(record.parents), fieldName: record.fieldName } : null;
    }
    const archive = { native, relations, type: type(n, fastFields || undefined), fields, belonging, editable: !reason, protectionReason: reason || null, reference: referenceRecord(n, info), mergedRecords: [] };
    const ownership = { groupNoteId: text(n.groupNoteId) || null, realGroupNoteId: typeof n.realGroupNoteIdForTopicId === 'function' ? text(n.realGroupNoteIdForTopicId(studySetId)) || null : null };
    const invariant = { ...native, comments: native.comments.filter((_, index) => !skip.has(index)), nativeReferenceFacts: info };
    delete invariant.title;
    // Every caller finalizes the visible digest after adding mergedRecords.
    // Hashing this unfinished invariant would be discarded on every path.
    return { headerOnlyFast: fastFields !== null, node: { id, parentId: n.parentNote ? text(n.parentNote.noteId) : null, children: Array.from(n.childNotes || []).filter(child => !excluded(child)).map(child => text(child.noteId)), title: native.title }, archive, invariant, ownership };
  }
  function snapshotInScope(owner, nativeRegistry) {
    const studySetId = scope(owner), T = KnowledgeBaseTemplate, book = MNUtil.currentNotebook;
    need(book && Array.isArray(book.notes), 'organization-complete-inventory-unavailable');
    const excluded = registryExclusion();
    const rawById = new Map(book.notes.map(n => [text(n.noteId), n]));
    need(rawById.size > 0 && rawById.size === book.notes.length && !rawById.has(''), 'organization-inventory-invalid-or-too-large');
    const hidden = book.notes.filter(excluded);
    const hiddenIds = new Set(hidden.map(n => text(n.noteId)));
    const topology = registryTopology(hidden, id => rawById.get(id));
    if (nativeRegistry) nativeRegistry.topology = topology;
    const inventory = [...rawById.keys()].filter(id => !hiddenIds.has(id));
    need(inventory.length > 0 && inventory.length <= core().limits.nodes, 'organization-inventory-invalid-or-too-large');
    need(referenceScope, 'organization-native-reference-scope-required');
    const references = new Map(referenceScope.capture(inventory).map(info => [info.id, info]));
    const archive = {}, invariants = new Map(), ownership = new Map(), headerOnly = new Set();
    let nodes = inventory.map(id => {
      const entry = captureEntry(id, studySetId, references.get(id), true, excluded);
      archive[id] = entry.archive; ownership.set(id, entry.ownership); invariants.set(id, entry.invariant); if (entry.headerOnlyFast) headerOnly.add(id); return entry.node;
    });
    const rawNodes = new Map(nodes.map(n => [n.id, n])), childIds = new Set(nodes.flatMap(n => n.children));
    const internal = new Set(nodes.filter(n => archive[n.id].protectionReason === 'merged-card' && n.parentId === null && !childIds.has(n.id)).map(n => n.id));
    const owners = new Map(), resolving = new Set();
    function resolveOwner(id) {
      if (!internal.has(id)) return id;
      if (owners.has(id)) return owners.get(id);
      need(!resolving.has(id), 'organization-merged-owner-cycle'); resolving.add(id);
      const n = rawNodes.get(id); need(n.children.length === 0, 'organization-merged-record-has-visible-children');
      const pointers = [...new Set(Object.values(ownership.get(id)).filter(target => target && target !== id))];
      need(pointers.length > 0 && pointers.every(target => rawNodes.has(target)), 'organization-merged-owner-unavailable');
      const candidates = [...new Set(pointers.map(resolveOwner))];
      need(candidates.length === 1 && !internal.has(candidates[0]), 'organization-merged-owner-ambiguous');
      resolving.delete(id); owners.set(id, candidates[0]); return candidates[0];
    }
    for (const id of internal) resolveOwner(id);
    for (const ownerId of new Set(owners.values())) if (headerOnly.has(ownerId)) {
      const entry = captureEntry(ownerId, studySetId, references.get(ownerId), false, excluded);
      need(same(entry.archive, archive[ownerId]) && same(entry.ownership, ownership.get(ownerId)), 'organization-header-view-legacy-mismatch');
      archive[ownerId] = entry.archive; invariants.set(ownerId, entry.invariant);
    }
    for (const id of [...internal].sort()) {
      const n = rawNodes.get(id), ownerId = owners.get(id);
      archive[ownerId].mergedRecords.push({ id, parentId: n.parentId, children: n.children, ownerId, ownership: ownership.get(id), ...archive[id] });
      delete archive[id];
    }
    nodes = nodes.filter(n => !internal.has(n.id));
    for (const n of nodes) n.contentDigest = hash(core().canonical({ ...invariants.get(n.id), mergedRecords: archive[n.id].mergedRecords }));
    // MbTopic.notes is an inventory, not a public ordered-root API. v2 encodes roots as an unordered set in canonical ID order.
    const roots = nodes.filter(n => n.parentId === null).map(n => n.id).sort();
    nodes.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const value = { schema: 'mnkb.organization-snapshot.v2', studySetId, complete: true, roots, nodes, archive };
    return core().validateSnapshot({ ...value, revision: hash(core().canonical(value)) });
  }
  function snapshot(owner, nativeRegistry) { return withReferences(owner, () => snapshotInScope(owner, nativeRegistry)); }
  // A failed export may expose these readonly views for diagnosis. This is
  // deliberately not a snapshot: no tree is accepted, repaired or normalized.
  // Do not construct wrappers, save/refresh the database, or use reference
  // export scopes here; those operations could replace the observed handles.
  function diagnoseStructure(owner, expectedStudySetId) {
    need(typeof expectedStudySetId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(expectedStudySetId), 'organization-diagnostic-study-set-required');
    const databaseFolder = MNUtil.dbFolder;
    scope(owner, expectedStudySetId, databaseFolder);
    const book = MNUtil.currentNotebook;
    need(book && Array.isArray(book.notes) && book.notes.length <= core().limits.nodes, 'organization-diagnostic-inventory-unavailable');
    const inventory = book.notes.slice(), ids = inventory.map(n => text(n && n.noteId));
    need(ids.every(id => /^[A-Za-z0-9_-]{1,100}$/.test(id)) && new Set(ids).size === ids.length, 'organization-diagnostic-inventory-invalid');
    const database = Database.sharedInstance(), cachedDatabase = MNUtil.db;
    need(database && typeof database.getNoteById === 'function', 'organization-diagnostic-native-lookup-unavailable');
    const views = { notebook: [], mnUtil: [], database: [], cache: [] }, errors = [];
    function capture(view, id, get) {
      try {
        const n = get();
        if (!n) return { id, found: false };
        const parent = n.parentNote;
        return { id, found: true, nativeId: text(n.noteId), studySetId: text(n.notebookId),
          parentId: parent && !KnowledgeBaseTemplate.isNSNullLike(parent) ? text(parent.noteId) || null : null,
          children: Array.from(n.childNotes || []).map(child => text(child && child.noteId)) };
      } catch (error) {
        const message = text(error && error.message || error).slice(0, 1000);
        errors.push({ view, id, error: message }); return { id, found: false, error: message };
      }
    }
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      views.notebook.push(capture('notebook', id, () => inventory[i]));
      views.mnUtil.push(capture('mnUtil', id, () => MNUtil.getNoteById(id, false)));
      views.database.push(capture('database', id, () => database.getNoteById(id)));
      // Read the existing wrapper's raw handle only; wrapper relationship
      // getters can populate noteCache and would change the diagnostic view.
      views.cache.push(capture('cache', id, () => MNNote.noteCache && MNNote.noteCache[id] && MNNote.noteCache[id].note));
    }
    scope(owner, expectedStudySetId, databaseFolder);
    const inconsistencies = [];
    for (const [view, rows] of Object.entries(views)) {
      const map = new Map(rows.filter(n => n.found).map(n => [n.id, n]));
      for (const n of map.values()) {
        if (n.nativeId !== n.id || n.studySetId !== expectedStudySetId) inconsistencies.push({ view, id: n.id, kind: 'identity' });
        if (new Set(n.children).size !== n.children.length) inconsistencies.push({ view, id: n.id, kind: 'duplicate-child' });
        if (n.parentId && (!map.has(n.parentId) || !map.get(n.parentId).children.includes(n.id))) inconsistencies.push({ view, id: n.id, parentId: n.parentId, kind: 'parent-missing-or-inconsistent' });
        for (const child of n.children) if (!map.has(child) || map.get(child).parentId !== n.id) inconsistencies.push({ view, id: n.id, childId: child, kind: 'child-missing-or-inconsistent' });
      }
    }
    const result = { schema: 'mnkb.organization-structure-diagnostic.v1', validated: false, studySetId: expectedStudySetId,
      databaseFolder, inventoryIds: ids,
      databaseIdentity: { cachedAvailable: !!cachedDatabase, cachedEqualsCurrent: cachedDatabase === database, comparison: 'JavaScript strict identity only; not proof of native instance identity' },
      views, inconsistencies, errors };
    core().canonical(result); scope(owner, expectedStudySetId, databaseFolder); return result;
  }
  // Local reads reuse only authoritative reference facts captured at the batch
  // boundary. A new complete NativeReferences scope must verify the final result.
  function captureVisible(snapshot, id, liveFacts) {
    const previous = snapshot.archive[id]; need(previous, 'organization-local-card-missing');
    const info = (rawId, archived) => liveFacts ? referenceScope.getInfo(rawId) : archived.reference.facts;
    const entry = captureEntry(id, snapshot.studySetId, info(id, previous), previous.mergedRecords.length === 0), merged = [];
    for (const old of previous.mergedRecords) {
      const part = captureEntry(old.id, snapshot.studySetId, info(old.id, old), false);
      need(part.node.parentId === old.parentId && same(part.node.children, old.children) && same(part.ownership, old.ownership), 'organization-merged-owner-or-structure-changed');
      merged.push({ id: old.id, parentId: part.node.parentId, children: part.node.children, ownerId: id, ownership: part.ownership, ...part.archive });
    }
    entry.archive.mergedRecords = merged;
    entry.node.contentDigest = hash(core().canonical({ ...entry.invariant, mergedRecords: merged }));
    return entry;
  }
  function aliasClosure(snapshot, ids) {
    const result = new Set([...ids].filter(id => snapshot.archive[id]));
    // The scope has already resolved alias chains to a normal visible source.
    for (const id of [...result]) {
      const reference = snapshot.archive[id].reference;
      if (reference.originLinked && reference.resolvedSourceNoteId && snapshot.archive[reference.resolvedSourceNoteId]) result.add(reference.resolvedSourceNoteId);
    }
    for (const node of snapshot.nodes) {
      const reference = snapshot.archive[node.id].reference;
      if (reference.originLinked && result.has(reference.resolvedSourceNoteId)) result.add(node.id);
    }
    return result;
  }
  function stepReadIds(current, step) {
    const ids = new Set([step.operation.noteId]), before = new Map(current.nodes.map(n => [n.id, n])), after = new Map(step.after.nodes.map(n => [n.id, n]));
    const add = id => { if (id && current.archive[id]) ids.add(id); };
    const ancestors = (id, nodes) => { const seen = new Set(); let parent = nodes.get(id).parentId; while (parent && !seen.has(parent)) { seen.add(parent); add(parent); parent = nodes.get(parent).parentId; } };
    if (step.operation.op === 'move') {
      add(step.operation.targetParentId); add(step.operation.beforeSiblingId);
      const pending = [step.operation.noteId], seen = new Set();
      while (pending.length) {
        const id = pending.pop(); need(!seen.has(id), 'organization-subtree-cycle'); seen.add(id); add(id); pending.push(...before.get(id).children);
        ancestors(id, before); ancestors(id, after);
        const a = current.archive[id];
        // Reverse helpers can touch previous explicit/manual classification
        // targets and every parent recorded in automatic belonging provenance.
        for (const field of ['所属', '相关链接']) a.relations[field].forEach(add);
        Object.values(a.belonging).filter(Boolean).forEach(record => record.parents.forEach(add));
      }
    }
    for (const change of step.relatedTitleChanges || []) add(change.noteId);
    return aliasClosure(current, ids);
  }
  function verifyLocalCurrent(owner, current, ids) {
    scope(owner, current.studySetId); need(referenceScope, 'organization-native-reference-scope-required'); referenceScope.assertActive();
    const nodes = new Map(current.nodes.map(n => [n.id, n]));
    for (const id of ids) {
      const entry = captureVisible(current, id, true);
      need(same(entry.node, nodes.get(id)) && same(entry.archive, current.archive[id]), 'organization-stale-step');
    }
  }
  // Used only within one synchronous apply. The fragments are private JSON,
  // validated by Core before freezing, never live native/SDK objects. Reusing
  // their canonical bytes preserves the complete revision without repeatedly
  // walking every unchanged raw comment/reference record after each write.
  function snapshotCanonicalizer(initial) {
    const fragments = new WeakMap(), expectedIds = initial.nodes.map(node => node.id), archiveIds = expectedIds.slice().sort();
    function fragment(value) {
      if (fragments.has(value)) return fragments.get(value);
      const bytes = core().canonical(value); let count = 0, depth = 0;
      function visit(item, level) {
        count++; depth = Math.max(depth, level);
        if (item && typeof item === 'object') {
          for (const key of Object.keys(item)) visit(item[key], level + 1);
          Object.freeze(item);
        }
      }
      visit(value, 0); const result = { bytes, count, depth }; fragments.set(value, result); return result;
    }
    return value => {
      need(Object.keys(value).sort().join('|') === 'archive|complete|nodes|roots|schema|studySetId' && value.schema === initial.schema && value.studySetId === initial.studySetId && value.complete === true, 'organization-local-snapshot-shape-changed');
      need(value.nodes.length === expectedIds.length && value.nodes.every((node, index) => node.id === expectedIds[index]) && Object.keys(value.archive).sort().every((id, index) => id === archiveIds[index]) && Object.keys(value.archive).length === archiveIds.length, 'organization-local-inventory-changed');
      need(Array.isArray(value.roots) && value.roots.every((id, index) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(value.archive, id) && (index === 0 || value.roots[index - 1] < id)) && new Set(value.roots).size === value.roots.length, 'organization-local-roots-invalid');
      let count = 7 + value.roots.length;
      function part(item) {
        const result = fragment(item); count += result.count;
        need(result.depth + 2 <= core().limits.jsonDepth, 'json-limit-exceeded'); return result.bytes;
      }
      const archive = archiveIds.map(id => JSON.stringify(id) + ':' + part(value.archive[id])).join(','), nodes = value.nodes.map(part).join(',');
      need(count <= core().limits.jsonValues, 'json-limit-exceeded');
      // v2 roots are a canonical root set; physical child arrays remain ordered.
      const roots = core().canonical(value.roots);
      return '{"archive":{' + archive + '},"complete":true,"nodes":[' + nodes + '],"roots":' + roots + ',"schema":' + core().canonical(value.schema) + ',"studySetId":' + core().canonical(value.studySetId) + '}';
    };
  }
  function localSnapshot(owner, current, ids, canonicalize) {
    scope(owner, current.studySetId); need(referenceScope, 'organization-native-reference-scope-required'); referenceScope.assertActive();
    const archive = { ...current.archive }, nodes = current.nodes.slice(), positions = new Map(nodes.map((n, i) => [n.id, i]));
    for (const id of ids) {
      const entry = captureVisible(current, id, true); archive[id] = entry.archive; nodes[positions.get(id)] = entry.node;
    }
    const byId = new Map(nodes.map(n => [n.id, n]));
    const value = { schema: current.schema, studySetId: current.studySetId, complete: true, roots: current.roots.filter(id => byId.get(id).parentId === null), nodes, archive };
    // The step verifier compares the whole ordered projection to Core's valid
    // prepared tree. Final success still requires a new authority scope and a
    // completely fresh, Core-validated native snapshot including the raw data.
    const revision = hash(canonicalize(value)); need(/^[a-f0-9]{64}$/.test(revision), 'sha256-required');
    return { ...value, revision };
  }
  function invalidateInferenceCaches() {
    // Both production caches are WeakMaps keyed by wrapper identity; deleting a
    // newly read wrapper cannot invalidate an older cached wrapper of that UUID.
    // Replacing these ephemeral JS caches changes no card, index row or config.
    const T = KnowledgeBaseTemplate;
    for (const name of ['noteTypeCache', 'classificationParentCache']) if (T[name]) T[name] = new WeakMap();
  }
  function indexAffectedIds(before, after) {
    const previous = new Map(before.nodes.map(n => [n.id, n])), current = new Map(after.nodes.map(n => [n.id, n])), ids = new Set(), seeds = [];
    for (const node of after.nodes) {
      const old = previous.get(node.id);
      if (!same(old, node) || !same(before.archive[node.id], after.archive[node.id])) ids.add(node.id);
      if (old.title !== node.title || old.parentId !== node.parentId) seeds.push(node.id);
    }
    // The actual index builder infers unstructured child types from the nearest
    // physical classification ancestor. It does not cache target-card titles.
    const inferred = id => {
      try {
        const direct = (node, archived) => {
          // MNNote.title removes whole Markdown-source segments. Semicolon
          // deduplication retains the first explicit type; source markup may not.
          if (/\{\{|\}\}/.test(node.title)) return undefined;
          return KnowledgeBaseTemplate.getNoteType({ noteTitle: node.title, title: node.title, colorIndex: archived.native.colorIndex }, true, false);
        };
        const oldType = direct(previous.get(id), before.archive[id]), newType = direct(current.get(id), after.archive[id]);
        return !(typeof oldType === 'string' && oldType && typeof newType === 'string' && newType);
      } catch (_) { return true; }
    };
    for (const map of [previous, current]) {
      const seen = new Set(), pending = seeds.slice();
      while (pending.length) {
        const id = pending.pop(); if (seen.has(id)) continue; seen.add(id); if (!ids.has(id) && inferred(id)) ids.add(id); pending.push(...map.get(id).children);
      }
    }
    return ids;
  }
  function verifyIndexTarget(owner, baseline, id, databaseFolder) {
    scope(owner, baseline.studySetId, databaseFolder);
    need(baseline.archive[id], 'organization-index-target-missing');
    invalidateInferenceCaches();
    const ids = new Set([id]), nodes = new Map(baseline.nodes.map(n => [n.id, n]));
    if (nodes.get(id).parentId) ids.add(nodes.get(id).parentId);
    for (const field of ['所属', '相关链接']) for (const target of baseline.archive[id].relations[field]) if (baseline.archive[target]) ids.add(target);
    for (const candidate of aliasClosure(baseline, ids)) {
      const entry = captureVisible(baseline, candidate, false);
      need(same(entry.node, nodes.get(candidate)) && same(entry.archive, baseline.archive[candidate]), 'organization-index-target-mutated-cards');
    }
    scope(owner, baseline.studySetId, databaseFolder);
  }
  function affectedIds(prepared) {
    const result = new Set();
    for (const step of prepared.steps) {
      if (step.operation.op !== 'move' || !step.changed) continue;
      result.add(step.operation.noteId);
      const map = new Map(step.before.nodes.map(n => [n.id, n])), pending = [step.operation.noteId];
      while (pending.length) { const id = pending.pop(); result.add(id); pending.push(...map.get(id).children); }
    }
    return result;
  }
  function assertEditablePlan(before, prepared) {
    const check = (id, physicalOriginMove = false) => {
      const a = before.archive[id];
      need(a && (a.editable === true || (physicalOriginMove && a.protectionReason === 'origin-linked' && a.reference.facts.ownIdentityKnown === true)), 'organization-protected-card-in-plan:' + id);
    };
    for (const step of prepared.steps) {
      check(step.operation.noteId, step.operation.op === 'move');
      if (step.operation.op !== 'move') continue;
      check(step.operation.targetParentId);
      if (typeof step.operation.beforeSiblingId === 'string') check(step.operation.beforeSiblingId, true);
      const oldNodes = new Map(step.before.nodes.map(n => [n.id, n])), newNodes = new Map(step.after.nodes.map(n => [n.id, n]));
      const pending = [step.operation.noteId];
      while (pending.length) {
        const id = pending.pop(), n = oldNodes.get(id), a = before.archive[id]; check(id, true); pending.push(...n.children);
        if (a.reference.originLinked) continue;
        if (!a.type || !a.fields.length || ['思路', '总结', '研究进展'].includes(a.type)) continue;
        const potential = new Set();
        if (a.type === '归类') {
          a.relations['所属'].forEach(target => potential.add(target));
          Object.values(a.belonging).filter(Boolean).forEach(record => record.parents.forEach(target => potential.add(target)));
          if (newNodes.get(id).parentId) potential.add(newNodes.get(id).parentId);
        } else {
          a.relations['相关链接'].filter(target => before.archive[target] && before.archive[target].type === '归类').forEach(target => potential.add(target));
          for (const nodes of [oldNodes, newNodes]) {
            let parentId = nodes.get(id).parentId;
            while (parentId && before.archive[parentId].type !== '归类') parentId = nodes.get(parentId).parentId;
            if (parentId) potential.add(parentId);
          }
        }
        for (const target of potential) if (before.archive[target]) check(target);
      }
    }
  }
  function assertRelationScope(before, prepared) {
    const ids = new Set(before.nodes.map(n => n.id));
    for (const id of affectedIds(prepared)) {
      const a = before.archive[id];
      if (a.reference.originLinked || !a.fields.length || !a.type) continue;
      const live = note(id, before.studySetId);
      // The existing relationship helper sanitizes comments first; require that pass to be a no-op.
      for (const comment of KnowledgeBaseTemplate.getSafeComments(live, true)) {
        const t = KnowledgeBaseTemplate.getSafeCommentType(comment), content = KnowledgeBaseTemplate.getSafeCommentText(comment);
        need(t && !(t === 'HtmlComment' && !content.replace(/\s+/g, ' ').replace(/[：:；;，,。.!！?？]/g, '').trim()) &&
          !(['linkComment', 'markdownComment', 'textComment'].includes(t) && !content), 'organization-comment-cleanup-requires-separate-review');
      }
      for (const field of a.type === '归类' ? ['所属'] : ['相关链接']) for (const targetId of a.relations[field]) {
        if (ids.has(targetId)) continue;
        const raw = MNUtil.getNoteById(targetId, false), target = raw && MNNote.new(raw, false);
        // Existing helpers can edit reverse classification links; the batch scope must contain those cards.
        need(!target || (a.type !== '归类' && type(target) !== '归类'), 'organization-external-classification-requires-same-study-set');
      }
    }
  }
  function plannedRelationTargets(before, prepared) {
    const excluded = ['思路', '总结', '研究进展'];
    for (const step of prepared.steps) {
      if (step.operation.op !== 'move' || !step.changed) continue;
      const map = new Map(step.after.nodes.map(n => [n.id, n])), pending = [step.operation.noteId];
      while (pending.length) {
        const id = pending.pop(), n = map.get(id), a = before.archive[id]; pending.push(...n.children);
        if (a.reference.originLinked || !a.type || !a.fields.length || excluded.includes(a.type)) continue;
        let parentId = n.parentId;
        if (a.type === '归类') {
          if (parentId) need(before.archive[parentId].fields.some(f => f === '包含' || f === '相关链接'), 'organization-target-needs-formal-reverse-field');
        } else {
          while (parentId && before.archive[parentId].type !== '归类') parentId = map.get(parentId).parentId;
          need(parentId && before.archive[parentId].fields.includes('包含'), 'organization-target-needs-formal-classification');
        }
      }
    }
  }
  function previewInScope(owner, plan, prepared = preparePlan(plan), computedPlanHash, nativeRegistry) {
    scope(owner, prepared.before.studySetId);
    const current = snapshot(owner, nativeRegistry);
    need(same(current, prepared.before), 'organization-stale-plan');
    assertEditablePlan(current, prepared); assertRelationScope(current, prepared); plannedRelationTargets(current, prepared);
    return { schema: 'mnkb.organization-preview.v1', requestId: plan.requestId, planHash: computedPlanHash === undefined ? hash(core().canonical(plan)) : computedPlanHash, studySetId: plan.studySetId,
      revision: current.revision, totalCards: current.nodes.length, changes: prepared.steps.map((step, index) => ({ index, ...clone(step.operation), changed: step.changed,
        before: clone(step.before.nodes.find(n => n.id === step.operation.noteId)), after: clone(step.after.nodes.find(n => n.id === step.operation.noteId)), relatedTitleChanges: clone(step.relatedTitleChanges || []) })) };
  }
  function preview(owner, plan) { const prepared = preparePlan(plan); return withReferences(owner, () => previewInScope(owner, plan, prepared)); }
  function sourceMembership(owner) {
    const loaders = { main: 'loadMainKnowledgeBaseCards', intermediate: 'loadIntermediateKnowledgeBaseCards', 'literature-classification': 'loadLiteratureClassificationKnowledgeBaseCards', 'history-card': 'loadHistoryCardKnowledgeBaseCards' }, result = new Map();
    for (const source of Object.keys(loaders)) {
      need(typeof owner[loaders[source]] === 'function', 'organization-index-source-reader-unavailable');
      let cards;
      const mainBaseExists = source !== 'main' || ['kb-search-index-full-manifest.json', 'kb-search-index-light-manifest.json', 'kb-search-index.json'].some(name => MNUtil.isfileExists(MNUtil.dbFolder + '/data/' + name));
      if (source === 'main' && !mainBaseExists) {
        // A new library may have no base index; organization remains independent of search setup.
        const incremental = read(MNUtil.dbFolder + '/data/kb-incremental-index.json');
        need(!incremental || Array.isArray(incremental.cards), 'organization-index-source-invalid');
        need(!incremental || ((!incremental.removedIds || Array.isArray(incremental.removedIds)) &&
          (!incremental.metadata || typeof incremental.metadata === 'object') && (!incremental.metadata || !incremental.metadata.removedIds || Array.isArray(incremental.metadata.removedIds))), 'organization-index-tombstones-invalid');
        const removed = incremental ? new Set([...(incremental.removedIds || []), ...((incremental.metadata || {}).removedIds || [])].map(String)) : new Set();
        cards = incremental ? incremental.cards.filter(card => card && !removed.has(String(card.id))) : [];
      } else {
        const loaded = owner[loaders[source]](); cards = source === 'main' ? loaded && loaded.cards : loaded;
      }
      need(Array.isArray(cards), 'organization-index-source-invalid');
      for (const card of cards) if (card && card.id) {
        const id = String(card.id); if (!result.has(id)) result.set(id, []); if (!result.get(id).includes(source)) result.get(id).push(source);
      }
    }
    return result;
  }
  function loadSnapshot(path, revision) {
    const value = core().validateSnapshot(read(path));
    const raw = { ...value }; delete raw.revision;
    need(value.revision === revision && hash(core().canonical(raw)) === revision, 'organization-corrupt-snapshot-archive');
    return value;
  }
  function receipt(owner, requestId) {
    const record = read(requestPath(requestId));
    if (record) {
      need(record.schema === 'mnkb.organization-receipt.v1' && record.requestId === requestId && /^[a-f0-9]{64}$/.test(record.planHash) &&
        ['running', 'complete', 'failed', 'uncertain'].includes(record.status) && Array.isArray(record.completed) && record.index &&
        Array.isArray(record.index.jobs) && Array.isArray(record.index.completed), 'organization-corrupt-receipt');
      need(record.storageDirectory === paths().directory && record.databaseFolder === MNUtil.dbFolder, 'organization-receipt-database-mismatch');
      need(record.backupPath === paths().receipts + '/' + requestId + '.before.json', 'organization-corrupt-backup-path');
      const before = loadSnapshot(record.backupPath, record.beforeRevision);
      need(before.studySetId === record.studySetId, 'organization-receipt-study-set-mismatch');
      need(Number.isInteger(record.operationCount) && record.operationCount > 0 && record.completed.length <= record.operationCount, 'organization-corrupt-operation-count');
      if (record.status === 'complete') {
        need(record.completed.length === record.operationCount && record.completed.every((row, index) => row.index === index), 'organization-incomplete-success-receipt');
        need(record.afterPath === paths().receipts + '/' + requestId + '.after.json', 'organization-corrupt-after-path');
        const after = loadSnapshot(record.afterPath, record.afterRevision);
        need(after.studySetId === record.studySetId && after.schema === before.schema, 'organization-receipt-snapshot-version-mismatch');
      }
      scope(owner, record.studySetId);
    }
    if (record && record.status === 'running') return { ...record, interrupted: true, requiresReview: true };
    return record;
  }
  function save(record) { write(record.storageDirectory + '/receipts/' + record.requestId + '.json', record); }
  function relinkSubtree(id, studySetId) {
    const T = KnowledgeBaseTemplate, pending = [id], seen = new Set(), excluded = registryExclusion();
    while (pending.length) {
      const currentId = pending.shift(); need(!seen.has(currentId), 'organization-subtree-cycle'); seen.add(currentId);
      const n = note(currentId, studySetId, true); pending.push(...Array.from(n.childNotes || []).filter(child => !excluded(child)).map(child => text(child.noteId)));
      if (text(n.note.originNoteId)) continue;
      const t = type(n), hasFields = structuralFields.some(field => !!T.findFieldObjectByNormalizedName(n, field));
      if (!t || !hasFields) continue;
      if (T.classificationParentCache) T.classificationParentCache.delete(n);
      if (T.noteTypeCache) T.noteTypeCache.delete(n);
      T.linkParentNote(n, true, false, t);
    }
  }
  function allowedRelationRemovals(before, after, affected) {
    const permitted = new Set(), oldNodes = new Map(before.nodes.map(n => [n.id, n])), newNodes = new Map(after.nodes.map(n => [n.id, n]));
    const allow = (source, field, target) => permitted.add(source + '|' + field + '|' + target);
    const nearest = (id, snapshot, nodes) => {
      let parentId = nodes.get(id).parentId;
      while (parentId && snapshot.archive[parentId].type !== '归类') parentId = nodes.get(parentId).parentId;
      return parentId;
    };
    for (const id of affected) {
      const old = before.archive[id];
      if (old.reference.originLinked || !old.type || !old.fields.length) continue;
      if (old.type === '归类') {
        const currentParent = newNodes.get(id).parentId;
        for (const parentId of Object.keys(old.belonging)) {
          const record = old.belonging[parentId];
          if (parentId === currentParent || !record || !record.auto || record.manual) continue;
          allow(id, '所属', parentId); allow(parentId, record.fieldName, id);
        }
      } else {
        const previous = nearest(id, before, oldNodes), current = nearest(id, after, newNodes);
        if (previous && previous !== current) { allow(id, '相关链接', previous); allow(previous, '包含', id); }
      }
    }
    return permitted;
  }
  function sameProjection(actual, expected) {
    const orderedIds = (a, b) => Array.isArray(a) && a.length === b.length && a.every((id, index) => id === b[index]);
    return actual.schema === expected.schema && actual.studySetId === expected.studySetId && orderedIds(actual.roots, expected.roots) && actual.nodes.length === expected.nodes.length && actual.nodes.every((node, index) => {
      const other = expected.nodes[index];
      return Object.keys(node).length === 5 && node.id === other.id && node.parentId === other.parentId && node.title === other.title && node.contentDigest === other.contentDigest && orderedIds(node.children, other.children);
    });
  }
  function verify(before, after, preparedStep) {
    // Both models have fixed JSON keys; compare every ordered field directly.
    // This is equivalent to Core.projection equality without cloning/encoding
    // every untouched node after each individual native write.
    need(sameProjection(after, preparedStep.after), 'organization-ordered-tree-title-or-content-mismatch');
    const oldMap = new Map(before.nodes.map(n => [n.id, n])), newMap = new Map(after.nodes.map(n => [n.id, n]));
    const affected = new Set(), pending = preparedStep.operation.op === 'move' ? [preparedStep.operation.noteId] : [];
    while (pending.length) { const next = pending.pop(); affected.add(next); pending.push(...newMap.get(next).children); }
    const permittedRemovals = allowedRelationRemovals(before, after, affected);
    for (const [id, previous] of oldMap) {
      need(previous.contentDigest === newMap.get(id).contentDigest, 'organization-immutable-content-changed');
      const old = before.archive[id], current = after.archive[id];
      // Unread entries are frozen private JSON and are the same object. Native
      // side effects outside the read set are caught by the final fresh guard.
      if (old === current && !affected.has(id)) continue;
      if (old.reference.originLinked || current.reference.originLinked) {
        need(same(old.reference, current.reference), 'organization-origin-reference-facts-changed');
        const sourceId = current.reference.resolvedSourceNoteId;
        const sourceAffected = sourceId && (affected.has(sourceId) || (preparedStep.operation.op === 'rename' && preparedStep.operation.noteId === sourceId));
        if (!sourceAffected) {
          need(same(old.native, current.native) && same(old.relations, current.relations) && same(old.belonging, current.belonging), 'organization-origin-reference-shared-content-changed');
        } else {
          const oldNative = { ...old.native }, currentNative = { ...current.native }; delete oldNative.title; delete currentNative.title; delete oldNative.comments; delete currentNative.comments;
          need(same(oldNative, currentNative), 'organization-origin-reference-own-content-changed');
          need(after.archive[sourceId] && same(current.relations, after.archive[sourceId].relations), 'organization-origin-reference-source-relations-mismatch');
        }
        continue;
      }
      for (const field of structuralFields) for (const targetId of old.relations[field]) {
        if (!current.relations[field].includes(targetId)) need(permittedRemovals.has(id + '|' + field + '|' + targetId), 'organization-unexpected-internal-link-removal');
      }
      for (const parentId of old.relations['所属']) {
        const record = old.belonging[parentId];
        if (!record || record.manual || !record.auto) need(current.relations['所属'].includes(parentId), 'organization-manual-belonging-lost');
        if (record && record.manual) need(current.belonging[parentId] && current.belonging[parentId].manual === true, 'organization-manual-belonging-provenance-lost');
      }
      for (const field of structuralFields) for (const targetId of old.relations[field]) if (!oldMap.has(targetId)) {
        need(current.relations[field].includes(targetId), 'organization-external-link-lost');
      }
      if (current.type === '归类' && current.fields.includes('所属') && newMap.get(id).parentId && preparedStep.operation.op === 'move') {
        // Unrelated legacy cards may have unsynchronized fields.
        if (!affected.has(id)) continue;
        const parentId = newMap.get(id).parentId;
        need(current.relations['所属'].includes(parentId), 'organization-auto-belonging-missing');
        const parent = after.archive[parentId], r = current.belonging[parentId];
        need(parent && (parent.relations['包含'].includes(id) || parent.relations['相关链接'].includes(id)), 'organization-reverse-belonging-missing');
        need(r && r.auto === true, 'organization-auto-belonging-provenance-missing');
        for (const oldParent of Object.keys(old.belonging)) if (oldParent !== parentId && old.belonging[oldParent] && old.belonging[oldParent].auto && !old.belonging[oldParent].manual) {
          need(!current.relations['所属'].includes(oldParent), 'organization-stale-auto-belonging');
        }
      }
      if (affected.has(id) && current.type && current.type !== '归类' && current.fields.includes('相关链接') && !['思路', '总结', '研究进展'].includes(current.type)) {
        let parentId = newMap.get(id).parentId;
        while (parentId && after.archive[parentId].type !== '归类') parentId = newMap.get(parentId).parentId;
        if (parentId) {
          const parentNote = note(parentId, after.studySetId);
          const reading = typeof KnowledgeBaseTemplate.isReadingClassificationNote === 'function' && KnowledgeBaseTemplate.isReadingClassificationNote(parentNote);
          need(reading || current.relations['相关链接'].includes(parentId), 'organization-knowledge-parent-link-missing');
          need(after.archive[parentId].relations['包含'].includes(id), 'organization-knowledge-reverse-link-missing');
        }
      }
    }
  }
  function recovery(completed) {
    return completed.filter(row => row.changed).slice().reverse().map(row => ({ operationIndex: row.index, op: row.operation.op, noteId: row.operation.noteId,
      ...(row.operation.op === 'rename' ? { restoreTitle: row.restoreTitle } : { restoreParentId: row.restoreParentId, beforeSiblingId: row.beforeSiblingId, ...(row.rootPlacement ? { rootPlacement: row.rootPlacement } : {}) }) }));
  }
  // Some native wrappers swallow callback exceptions or retain the callback after returning.
  function runSynchronousUndo(studySetId, missingCallbackError, writeCards) {
    let accepting = true, started = false, failure;
    try {
      MNUtil.undoGrouping(() => {
        if (!accepting || started) return;
        started = true;
        try { writeCards(); } catch (error) { failure = { error }; }
      }, studySetId);
    } finally { accepting = false; }
    if (failure) throw failure.error;
    need(started, missingCallbackError);
  }
  function perform(owner, plan, prepared, record, topology) {
    let current = prepared.before, releasedThrough = -1;
    const canonicalize = snapshotCanonicalizer(current), previousMetrics = stepMetrics;
    runSynchronousUndo(plan.studySetId, 'organization-native-group-not-synchronous', () => {
      try {
        for (let index = 0; index < prepared.steps.length; index++) {
          const step = prepared.steps[index], tick = Date.now(), metrics = { hashCalls: 0, hashUtf16Units: 0, hashMs: 0, runtimeReadNoteCalls: 0 }; stepMetrics = metrics;
          const readIds = timed(metrics, 'scopeAndReadSetMs', () => { scope(owner, plan.studySetId, record.databaseFolder); return stepReadIds(current, step); }); metrics.readSetCount = readIds.size;
          timed(metrics, 'localBeforeReadMs', () => verifyLocalCurrent(owner, current, readIds));
          verifyRegistryTopology(topology);
          if (!step.changed) { metrics.elapsedMs = Date.now() - tick; record.completed.push({ index, operation: step.operation, changed: false, beforeRevision: current.revision, afterRevision: current.revision, timings: metrics }); continue; }
          record.stage = 'writing'; record.active = { index, operation: step.operation, beforeRevision: current.revision, expectedProjectionHash: timed(metrics, 'expectedProjectionHashMs', () => hash(core().canonical(step.after))), invoked: false, timings: metrics }; timed(metrics, 'journalMs', () => save(record));
          invalidateInferenceCaches();
          const source = timed(metrics, 'sourceLookupMs', () => note(step.operation.noteId, plan.studySetId, step.operation.op === 'move'));
          record.active.invoked = true; timed(metrics, 'journalMs', () => save(record));
          timed(metrics, 'nativeWriteAndRelinkMs', () => {
            if (step.operation.op === 'rename') source.note.noteTitle = step.operation.title;
            else {
              const target = note(step.operation.targetParentId, plan.studySetId);
              if (typeof step.operation.beforeSiblingId === 'string') target.insertChildBefore(source, note(step.operation.beforeSiblingId, plan.studySetId, true));
              else target.addChild(source);
              relinkSubtree(step.operation.noteId, plan.studySetId);
            }
          });
          const after = timed(metrics, 'localAfterReadAndSnapshotMs', () => localSnapshot(owner, current, readIds, canonicalize)); record.active.observedRevision = after.revision;
          timed(metrics, 'modelVerifyMs', () => verify(current, after, step));
          verifyRegistryTopology(topology);
          const original = current.nodes.find(n => n.id === step.operation.noteId);
          const siblings = original.parentId === null ? current.roots : current.nodes.find(n => n.id === original.parentId).children;
          record.completed.push({ index, operation: step.operation, changed: true, beforeRevision: current.revision, afterRevision: after.revision,
            ...(step.operation.op === 'rename' ? { restoreTitle: original.title } : { restoreParentId: original.parentId, beforeSiblingId: original.parentId === null ? null : siblings[siblings.indexOf(original.id) + 1] || null, ...(original.parentId === null ? { rootPlacement: 'native-version-recovery-required' } : {}) }), timings: metrics });
          record.recovery = recovery(record.completed); current = after; record.active = null; record.stage = 'verified'; timed(metrics, 'journalMs', () => save(record));
          // Only drop private references after the confirmed step is durable.
          // Adjacent Core steps share projection objects; never mutate those.
          for (let consumed = releasedThrough + 1; consumed <= index; consumed++) {
            delete prepared.steps[consumed].before; delete prepared.steps[consumed].after;
          }
          releasedThrough = index;
          metrics.elapsedMs = Date.now() - tick;
        }
      } finally { stepMetrics = previousMetrics; }
    });
    return current;
  }
  async function refreshIndexes(owner, record) {
    const after = core().requireWritableSnapshot(loadSnapshot(record.afterPath, record.afterRevision));
    core().requireWritableSnapshot(loadSnapshot(record.backupPath, record.beforeRevision));
    need(same(snapshot(owner), after), 'organization-index-retry-card-state-changed');
    record.index.status = 'running'; save(record);
    try {
      for (const job of record.index.jobs) {
        if (record.index.completed.some(row => row.id === job.id && row.source === job.source)) continue;
        scope(owner, record.studySetId, record.databaseFolder);
        verifyIndexTarget(owner, after, job.id, record.databaseFolder);
        const result = await owner.refreshSearchCardIndex(job.id, { indexSource: job.source, allowCardMutation: false, showErrorHUD: false, showSuccessHUD: false, expectedDbFolder: record.databaseFolder, expectedNotebookId: record.studySetId });
        need(result && result.success === true, 'organization-index-refresh-failed:' + job.source + ':' + job.id);
        scope(owner, record.studySetId, record.databaseFolder);
        verifyIndexTarget(owner, after, job.id, record.databaseFolder);
        record.index.completed.push(job); save(record);
      }
      scope(owner, record.studySetId, record.databaseFolder);
      need(same(snapshot(owner), after), 'organization-index-mutated-cards');
      record.index.status = 'complete'; delete record.index.error;
    } catch (error) { record.index.status = 'failed'; record.index.error = text(error.message || error); }
    save(record); return clone(record);
  }
  async function apply(owner, plan, options = {}) {
    const prepared = preparePlan(plan), planHash = hash(core().canonical(plan)), storage = paths(), databaseFolder = MNUtil.dbFolder;
    scope(owner, plan.studySetId);
    const previous = receipt(owner, plan.requestId);
    if (previous) { need(previous.planHash === planHash, 'organization-request-id-conflict'); return { ...clone(previous), replayed: true }; }
    need(!busy && !owner._searchMutationInFlight, 'organization-busy');
    let membership; const backup = storage.receipts + '/' + plan.requestId + '.before.json';
    const record = { schema: 'mnkb.organization-receipt.v1', requestId: plan.requestId, studySetId: plan.studySetId, planHash,
      status: 'running', stage: 'ready', operationCount: prepared.steps.length, storageDirectory: storage.directory, databaseFolder, beforeRevision: prepared.before.revision, backupPath: backup, completed: [], recovery: [], active: null, index: { status: 'pending', jobs: [], completed: [] } };
    record.diagnostics = { timingSchema: 'mnkb.step-timings.v1', digestBackend: typeof KnowledgeBasePlanDigest === 'undefined' ? 'mnutils-legacy' : KnowledgeBasePlanDigest.backendName || 'local', webAssemblyType: typeof WebAssembly, hashDurationsOverlapPhaseDurations: true };
    if (options.recoverySnapshotId !== undefined) {
      need(typeof options.recoverySnapshotId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(options.recoverySnapshotId), 'organization-invalid-recovery-snapshot-id');
      record.recoverySnapshotId = options.recoverySnapshotId;
    }
    busy = true; owner._searchMutationInFlight = true; let preflightPassed = false;
    try {
      let localAfter;
      const nativeRegistry = {};
      withReferences(owner, () => {
        previewInScope(owner, plan, prepared, planHash, nativeRegistry); membership = sourceMembership(owner); preflightPassed = true;
        write(backup, prepared.before); save(record);
        localAfter = perform(owner, plan, prepared, record, nativeRegistry.topology);
      });
      // The undo group is closed and the pre-write SQLite scope is disposed.
      // New inventory, owner mappings and reference flags are all read afresh.
      scope(owner, plan.studySetId, databaseFolder);
      const observedRegistry = {};
      const after = snapshot(owner, observedRegistry);
      need(same(nativeRegistry.topology, observedRegistry.topology), 'organization-registry-native-topology-changed');
      need(same(after, localAfter), 'organization-final-complete-snapshot-mismatch');
      need(same(core().projection(after), prepared.after), 'organization-final-projection-mismatch');
      {
        record.afterRevision = after.revision; record.afterPath = storage.receipts + '/' + plan.requestId + '.after.json';
        write(record.afterPath, after);
        const indexIds = indexAffectedIds(prepared.before, after);
        for (const n of after.nodes) if (indexIds.has(n.id)) {
          for (const source of membership.get(n.id) || []) record.index.jobs.push({ id: n.id, source });
        }
        record.status = 'complete'; record.stage = 'complete'; save(record);
      }
      try { Application.sharedInstance().refreshAfterDBChanged(plan.studySetId); } catch (_) {}
      return await refreshIndexes(owner, record);
    } catch (error) {
      if (!preflightPassed) throw error;
      need(Number.isInteger(record.operationCount) && record.operationCount > 0 && record.completed.length <= record.operationCount, 'organization-corrupt-operation-count');
      if (record.status === 'complete') {
        need(record.completed.length === record.operationCount && record.completed.every((row, index) => row.index === index), 'organization-incomplete-success-receipt');
        record.index.status = 'failed'; record.index.error = text(error.message || error);
        try { save(record); } catch (storageError) { record.persisted = false; record.storageError = text(storageError.message || storageError); }
        return clone(record);
      }
      record.status = record.active && record.active.invoked ? 'uncertain' : 'failed'; record.error = text(error.message || error);
      record.requiresRecovery = !!record.active || record.completed.some(row => row.changed); record.unknownWrite = !!(record.active && record.active.invoked);
      record.recovery = recovery(record.completed); record.index.status = 'not-started';
      try { save(record); } catch (storageError) { record.persisted = false; record.storageError = text(storageError.message || storageError); }
      return clone(record);
    } finally { busy = false; owner._searchMutationInFlight = false; }
  }
  async function retryIndex(owner, requestId) {
    const record = receipt(owner, requestId);
    need(record && record.status === 'complete' && record.afterRevision, 'organization-complete-receipt-required');
    need(!busy && !owner._searchMutationInFlight, 'organization-busy');
    busy = true; owner._searchMutationInFlight = true;
    try { return await refreshIndexes(owner, record); } finally { busy = false; owner._searchMutationInFlight = false; }
  }
  return { paths, identity, snapshot, runSynchronousUndo, captureLocalCard, diagnoseStructure, preview, apply, receipt, retryIndex, writeJSON: write, readJSON: read, sourceMembership, verifyIndexTarget };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBasePlanRuntime;
