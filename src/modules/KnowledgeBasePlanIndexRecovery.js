/* Per-workflow search-index recovery. Native versions are restored separately.
 * Managed journals contain memberships, never replacement global index files.
 * A failed reconciliation may refresh/remove the same index row again; it never
 * creates cards, restores a native version, or writes card content. */
var KnowledgeBasePlanIndexRecovery = (function () {
  'use strict';
  const Core = KnowledgeBasePlanCore, Runtime = KnowledgeBasePlanRuntime;
  const SOURCES = ['main', 'intermediate', 'history-card', 'literature-classification'];
  const PREFIX = { intermediate: 'intermediate-kb-index', 'history-card': 'history-card-kb-index', 'literature-classification': 'literature-classification-kb-index' };
  const clone = value => JSON.parse(Core.canonical(value)), same = Core.same;
  let busy = false;
  function need(value, message) { if (!value) throw Error(message); }
  function id(value) { need(typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value), 'index-recovery-invalid-id'); return value; }
  function binding(value) { need(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value), 'index-recovery-invalid-binding'); return value; }
  function hash(value) {
    const serialized = Core.canonical(value);
    return typeof KnowledgeBasePlanDigest !== 'undefined' ? KnowledgeBasePlanDigest.sha256(serialized)
      : MNUtil.sha256FromBase64(MNUtil.string2data(serialized).base64Encoding());
  }
  function scope(owner, studySetId, databaseFolder) {
    need(owner && owner.window === MNUtil.currentWindow && MNUtil.currentNotebookId && (!studySetId || String(MNUtil.currentNotebookId) === studySetId) && (!databaseFolder || MNUtil.dbFolder === databaseFolder), 'index-recovery-context-changed');
  }
  function location(receiptId) { return Runtime.paths().directory + '/index-recovery/' + id(receiptId); }
  function read(path) { return Runtime.readJSON(path); }
  function write(path, value) { Runtime.writeJSON(path, value); }
  function checkedSnapshot(value) {
    Core.validateSnapshot(value); const raw = { ...value }; delete raw.revision;
    need(hash(raw) === value.revision, 'index-recovery-snapshot-corrupt'); return value;
  }
  function layout(snapshot) {
    return { ...(snapshot.schema === 'mnkb.organization-snapshot.v2' ? { schema: snapshot.schema } : {}), studySetId: snapshot.studySetId, roots: snapshot.roots, nodes: snapshot.nodes.map(n => ({ id: n.id, parentId: n.parentId, children: n.children, title: n.title })).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0) };
  }
  function loadCapture(owner, receiptId, bindingHash) {
    id(receiptId); binding(bindingHash);
    const record = read(location(receiptId) + '.capture.json'); need(record, 'index-recovery-capture-missing');
    const raw = { ...record }; delete raw.captureHash;
    need(record.schema === 'mnkb.index-capture.v1' && record.requestId === receiptId && record.bindingHash === bindingHash && record.captureHash === hash(raw), 'index-recovery-capture-binding-corrupt');
    scope(owner, record.studySetId, record.databaseFolder);
    need(record.storageDirectory === Runtime.paths().directory && record.beforePath === location(receiptId) + '.before.json', 'index-recovery-capture-path-corrupt');
    const before = checkedSnapshot(read(record.beforePath));
    Core.requireWritableSnapshot(before);
    need(before.revision === record.beforeRevision && before.studySetId === record.studySetId && hash(layout(before)) === record.layoutHash && record.nodeCount === before.nodes.length, 'index-recovery-capture-baseline-corrupt');
    need(record.memberships && same(Object.keys(record.memberships).sort(), before.nodes.map(n => n.id).sort()), 'index-recovery-memberships-corrupt');
    for (const sources of Object.values(record.memberships)) need(Array.isArray(sources) && new Set(sources).size === sources.length && sources.every(s => SOURCES.includes(s)), 'index-recovery-memberships-corrupt');
    return { record, before };
  }
  function capture(owner, receiptId, bindingHash) {
    id(receiptId); binding(bindingHash); scope(owner);
    need(!busy && !owner._searchMutationInFlight, 'index-recovery-busy');
    if (read(location(receiptId) + '.capture.json')) return clone(loadCapture(owner, receiptId, bindingHash).record);
    const before = Core.requireWritableSnapshot(checkedSnapshot(Runtime.snapshot(owner))), databaseFolder = MNUtil.dbFolder;
    const membership = Runtime.sourceMembership(owner), memberships = {};
    for (const n of before.nodes) memberships[n.id] = (membership.get(n.id) || []).slice().sort();
    scope(owner, before.studySetId, databaseFolder);
    need(same(Runtime.snapshot(owner), before), 'index-recovery-capture-mutated-cards');
    const record = { schema: 'mnkb.index-capture.v1', requestId: receiptId, bindingHash, status: 'complete', studySetId: before.studySetId,
      databaseFolder, storageDirectory: Runtime.paths().directory, beforePath: location(receiptId) + '.before.json', beforeRevision: before.revision,
      layoutHash: hash(layout(before)), nodeCount: before.nodes.length, memberships };
    record.captureHash = hash(record);
    // Do not overwrite a previous baseline after an interrupted capture.
    const previous = read(record.beforePath); need(!previous || same(previous, before), 'index-recovery-capture-baseline-conflict');
    write(record.beforePath, before); write(location(receiptId) + '.capture.json', record); return clone(record);
  }
  function entriesHash(managed, managedOnly = false) {
    const value = {};
    for (const source of SOURCES) {
      const indexer = source === 'main' ? KnowledgeBaseIndexer : IntermediateKnowledgeIndexer;
      need(indexer && typeof indexer.loadIncrementalIndex === 'function', 'index-recovery-index-reader-unavailable');
      const data = source === 'main' ? indexer.loadIncrementalIndex() : indexer.loadIncrementalIndex(PREFIX[source]);
      const filename = source === 'main' ? 'kb-incremental-index.json' : source === 'intermediate' ? 'intermediate-kb-incremental-index.json' : PREFIX[source] + '-incremental-index.json';
      need(data || !MNUtil.isfileExists(MNUtil.dbFolder + '/data/' + filename), 'index-recovery-existing-index-unreadable');
      need(!data || (Array.isArray(data.cards) && (!data.removedIds || Array.isArray(data.removedIds)) && (!data.metadata || !data.metadata.removedIds || Array.isArray(data.metadata.removedIds))), 'index-recovery-index-invalid');
      value[source] = { cards: data ? data.cards.filter(c => managed.has(String(c && c.id)) === managedOnly) : [],
        removedIds: data ? [...new Set([...(data.removedIds || []), ...((data.metadata || {}).removedIds || [])].map(String))].filter(n => managed.has(n) === managedOnly).sort() : [] };
    }
    return hash(value);
  }
  function creations(owner, record, receiptIds) {
    need(Array.isArray(receiptIds) && receiptIds.length <= 20000 && new Set(receiptIds).size === receiptIds.length, 'index-recovery-creation-receipts-invalid');
    const prefix = 'wf-' + record.bindingHash.slice(0, 24) + '-create-', original = new Set(Object.keys(record.memberships)), created = new Set(), jobs = [], receiptBindings = [];
    let prior = record.beforeRevision, expectedStart = 0;
    for (const requestId of receiptIds) {
      id(requestId); need(requestId === prefix + expectedStart, 'index-recovery-creation-receipt-outside-workflow');
      need(typeof KnowledgeBasePlanCreate !== 'undefined', 'index-recovery-create-reader-unavailable');
      const receipt = KnowledgeBasePlanCreate.receipt(owner, requestId);
      need(receipt && receipt.studySetId === record.studySetId && receipt.databaseFolder === record.databaseFolder && receipt.storageDirectory === record.storageDirectory && receipt.beforeRevision === prior, 'index-recovery-creation-chain-mismatch');
      const creationBefore = checkedSnapshot(read(record.storageDirectory + '/creations/' + requestId + '.before.json'));
      Core.requireWritableSnapshot(creationBefore);
      need(creationBefore.revision === receipt.beforeRevision && creationBefore.studySetId === record.studySetId, 'index-recovery-creation-baseline-mismatch');
      if (receipt.status === 'complete') {
        const creationAfter = checkedSnapshot(read(record.storageDirectory + '/creations/' + requestId + '.after.json'));
        Core.requireWritableSnapshot(creationAfter);
        need(creationAfter.revision === receipt.afterRevision && creationAfter.studySetId === record.studySetId, 'index-recovery-creation-baseline-mismatch');
      }
      need(receipt.aliases && receipt.profile && Array.isArray(receipt.profile.indexSources) && receipt.profile.indexSources.every(s => SOURCES.includes(s)), 'index-recovery-creation-receipt-corrupt');
      receiptBindings.push({ requestId, planHash: receipt.planHash, aliases: clone(receipt.aliases), indexSources: clone(receipt.profile.indexSources) });
      for (const nodeId of Object.values(receipt.aliases)) {
        id(nodeId); need(!original.has(nodeId) && !created.has(nodeId), 'index-recovery-created-id-collision'); created.add(nodeId);
        // A UUID moved into another notebook must not have its search entry removed.
        need(!MNUtil.getNoteById(nodeId, false), 'index-recovery-created-card-still-exists');
        for (const source of receipt.profile.indexSources) jobs.push({ action: 'remove', id: nodeId, source });
      }
      expectedStart += receipt.operationCount;
      if (receipt.status !== 'complete') need(requestId === receiptIds[receiptIds.length - 1], 'index-recovery-incomplete-creation-chain');
      prior = receipt.afterRevision;
    }
    need(!read(record.storageDirectory + '/creations/' + prefix + expectedStart + '.json'), 'index-recovery-creation-receipt-omitted');
    return { created, jobs, receiptBindings };
  }
  async function reconcile(owner, receiptId, bindingHash, creationReceiptIds) {
    const { record, before } = loadCapture(owner, receiptId, bindingHash);
    need(!busy && !owner._searchMutationInFlight, 'index-recovery-busy');
    busy = true; owner._searchMutationInFlight = true;
    try {
      const current = Core.requireWritableSnapshot(checkedSnapshot(Runtime.snapshot(owner)));
      need(same(layout(current), layout(before)), 'index-recovery-native-baseline-not-restored');
      const inventory = creations(owner, record, creationReceiptIds), managed = new Set([...Object.keys(record.memberships), ...inventory.created]);
      const jobs = [];
      for (const nodeId of Object.keys(record.memberships).sort()) for (const source of record.memberships[nodeId]) jobs.push({ action: 'refresh', id: nodeId, source });
      jobs.push(...inventory.jobs);
      const requestHash = hash({ captureHash: record.captureHash, receiptBindings: inventory.receiptBindings, jobs });
      const path = location(receiptId) + '.reconcile.json', existing = read(path);
      let result = existing || { schema: 'mnkb.index-recovery-receipt.v1', requestId: receiptId, bindingHash, studySetId: record.studySetId,
        databaseFolder: record.databaseFolder, captureHash: record.captureHash, beforeRevision: record.beforeRevision, requestHash,
        creationReceiptIds: clone(creationReceiptIds), createdIds: [...inventory.created].sort(), jobCount: jobs.length, completed: [], status: 'running' };
      need(result.schema === 'mnkb.index-recovery-receipt.v1' && result.requestId === receiptId && result.bindingHash === bindingHash && result.requestHash === requestHash && result.captureHash === record.captureHash && result.studySetId === record.studySetId && result.databaseFolder === record.databaseFolder && Array.isArray(result.completed) && result.completed.length <= jobs.length && result.completed.every((row, index) => same(row.job, jobs[index]))
        && result.jobCount === jobs.length && same(result.creationReceiptIds, creationReceiptIds) && same(result.createdIds, [...inventory.created].sort())
        && ['running', 'failed', 'complete'].includes(result.status) && (result.status !== 'complete' || result.completed.length === jobs.length), 'index-recovery-reconcile-binding-conflict');
      // A failed index pass must never adopt its own unintended card changes as
      // a new restored baseline on the next attempt.
      need(!existing || (result.nativeVerification && result.nativeVerification.restoredRevision === current.revision), 'index-recovery-restored-state-changed');
      if (!existing) result.nativeVerification = { structureAndTitlesMatched: true, rawRevisionMatched: current.revision === before.revision, restoredRevision: current.revision,
        rawRepresentationDifference: current.revision !== before.revision ? 'Native restored structure and titles match; raw metadata/content representation is not asserted identical.' : null };
      const unaffected = entriesHash(managed);
      if (result.unaffectedEntriesHash) need(result.unaffectedEntriesHash === unaffected, 'index-recovery-unrelated-entries-changed');
      else result.unaffectedEntriesHash = unaffected;
      need(typeof Runtime.verifyIndexTarget === 'function', 'index-recovery-local-native-guard-unavailable');
      function verify(job) {
        scope(owner, record.studySetId, record.databaseFolder);
        if (job && job.action === 'refresh') Runtime.verifyIndexTarget(owner, current, job.id, record.databaseFolder);
        // The index removal API commits synchronously before its optional UI await.
        // Recheck global absence immediately before every such call and after it.
        if (job && job.action === 'remove') need(!MNUtil.getNoteById(job.id, false), 'index-recovery-created-card-still-exists');
        need(entriesHash(managed) === unaffected, 'index-recovery-unrelated-entries-changed');
        scope(owner, record.studySetId, record.databaseFolder);
      }
      verify();
      if (result.status === 'complete') {
        need(typeof result.restoredEntriesHash === 'string' && result.restoredEntriesHash === entriesHash(managed, true), 'index-recovery-completed-index-changed-or-unverified');
        return clone({ ...result, replayed: true });
      }
      result.status = 'running'; delete result.error; write(path, result);
      try {
        for (let index = result.completed.length; index < jobs.length; index++) {
          const job = jobs[index]; verify(job); result.active = { index, job }; write(path, result);
          const options = { indexSource: job.source, allowCardMutation: false, showHUD: false, showErrorHUD: false, showSuccessHUD: false,
            expectedDbFolder: record.databaseFolder, expectedNotebookId: record.studySetId, reason: 'organization.native-recovery' };
          const outcome = job.action === 'refresh' ? await owner.refreshSearchCardIndex(job.id, options) : await owner.removeSearchCardIndex(job.id, options);
          verify(job); need(outcome && outcome.success === true, 'index-recovery-job-failed:' + job.action + ':' + job.source + ':' + job.id);
          if (job.action === 'remove' || outcome.skipped === true) need(!(Runtime.sourceMembership(owner).get(job.id) || []).includes(job.source), 'index-recovery-removed-entry-still-visible');
          else need((Runtime.sourceMembership(owner).get(job.id) || []).includes(job.source), 'index-recovery-refreshed-entry-missing');
          verify(job); result.completed.push({ job, skipped: outcome.skipped === true, reason: outcome.reason || null }); result.active = null; write(path, result);
        }
        verify();
        need(same(Runtime.snapshot(owner), current), 'index-recovery-index-mutated-cards');
        result.restoredEntriesHash = entriesHash(managed, true);
        result.status = 'complete'; result.restoredRevision = current.revision; result.cardsMutated = false;
      } catch (error) { result.status = 'failed'; result.error = String(error && error.message || error); }
      write(path, result); return clone(result);
    } finally { busy = false; owner._searchMutationInFlight = false; }
  }
  return { capture, reconcile };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBasePlanIndexRecovery;
