/* Explicit empty-card creation. Native identities are journaled before any follow-up write. */
var KnowledgeBasePlanCreate = (function () {
  'use strict';
  const Core = KnowledgeBasePlanCore, Runtime = KnowledgeBasePlanRuntime, T = KnowledgeBaseTemplate;
  const roles = ['归类', '定义', '命题', '例子', '反例', '思想方法', '问题', 'plain'];
  const sources = ['main', 'intermediate', 'history-card', 'literature-classification'];
  let busy = false;
  const same = Core.same, clone = value => JSON.parse(Core.canonical(value));
  function need(value, message) { if (!value) throw Error(message); }
  function keys(value, expected) { need(value && typeof value === 'object' && !Array.isArray(value) && same(Object.keys(value).sort(), expected.slice().sort()), 'create-unsupported-or-missing-fields'); }
  function id(value) { need(typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value), 'create-invalid-id'); return value; }
  function text(value) { return value == null || T.isNSNullLike(value) ? '' : String(value); }
  function nativeText(value) {
    need(typeof value === 'string' && !/[\uD800-\uDFFF]/u.test(value), 'create-native-text-malformed-utf16');
    return value;
  }
  function hash(value) {
    const serialized = Core.canonical(value);
    return typeof KnowledgeBasePlanDigest !== 'undefined' ? KnowledgeBasePlanDigest.sha256(serialized)
      : MNUtil.sha256FromBase64(MNUtil.string2data(serialized).base64Encoding());
  }
  function scope(owner, studySetId, databaseFolder) {
    need(owner && owner.window === MNUtil.currentWindow && String(MNUtil.currentNotebookId) === studySetId && (!databaseFolder || MNUtil.dbFolder === databaseFolder), 'create-context-changed');
  }
  function location(requestId) { return Runtime.paths().directory + '/creations/' + id(requestId); }
  function write(path, value) { need(MNUtil.writeJSON(path, value) === true && same(Runtime.readJSON(path), value), 'create-journal-write-or-readback-failed'); }
  function save(record) { write(record.storageDirectory + '/creations/' + record.requestId + '.json', record); }
  function readSnapshot(path, revision) {
    const snapshot = Core.validateSnapshot(Runtime.readJSON(path)), raw = { ...snapshot }; delete raw.revision;
    need(snapshot.revision === revision && hash(raw) === revision, 'create-snapshot-archive-corrupt'); return snapshot;
  }
  function prepare(plan) {
    Core.canonical(plan); keys(plan, ['schema', 'requestId', 'studySetId', 'before', 'profile', 'nodes']);
    need(plan.schema === 'mnkb.create-plan.v1', 'create-plan-schema-unsupported'); id(plan.requestId); id(plan.studySetId);
    const before = Core.requireWritableSnapshot(plan.before); need(before.studySetId === plan.studySetId, 'create-cross-study-set-plan');
    need(same(before, plan.before), 'create-noncanonical-before');
    const profile = plan.profile; keys(profile, ['schema', 'syncRelations', 'indexSources', 'types'].concat(Object.prototype.hasOwnProperty.call(profile, 'nativeCarrier') ? ['nativeCarrier'] : []));
    if (profile.nativeCarrier !== undefined) {
      keys(profile.nativeCarrier, ['docMd5', 'startPage', 'endPage']);
      need(typeof profile.nativeCarrier.docMd5 === 'string' && /^(?:[a-fA-F0-9]{32}|[a-fA-F0-9]{64})$/.test(profile.nativeCarrier.docMd5) && profile.nativeCarrier.startPage === 0 && profile.nativeCarrier.endPage === 0, 'create-native-carrier-invalid');
      need(before.nodes.some(n => before.archive[n.id].native.docMd5 === profile.nativeCarrier.docMd5), 'create-native-carrier-not-in-study-baseline');
    }
    need(profile.schema === 'mnkb.create-profile.v1' && typeof profile.syncRelations === 'boolean', 'create-profile-required');
    need(Array.isArray(profile.indexSources) && new Set(profile.indexSources).size === profile.indexSources.length && profile.indexSources.every(source => sources.includes(source)), 'create-index-sources-invalid');
    need(profile.types && typeof profile.types === 'object' && !Array.isArray(profile.types) && Object.keys(profile.types).length > 0, 'create-types-required');
    for (const role of Object.keys(profile.types)) {
      need(roles.includes(role), 'create-role-unsupported'); const spec = profile.types[role]; keys(spec, ['colorIndex', 'fields']);
      const standard = role === 'plain' ? { colorIndex: 12, fields: [] } : T.types[role];
      need(standard && Number.isInteger(spec.colorIndex) && spec.colorIndex === standard.colorIndex && Array.isArray(spec.fields) && same(spec.fields, standard.fields), 'create-profile-does-not-match-standard-fields');
      spec.fields.forEach(nativeText);
    }
    need(Array.isArray(plan.nodes) && plan.nodes.length > 0 && plan.nodes.length <= 200 && before.nodes.length + plan.nodes.length <= Core.limits.nodes && (before.nodes.length + plan.nodes.length) * (plan.nodes.length + 1) <= Core.limits.projectedNodes, 'create-node-limit-exceeded');
    const aliases = new Map(), existing = new Map(before.nodes.map(n => [n.id, n])), steps = [];
    for (let index = 0; index < plan.nodes.length; index++) {
      const node = plan.nodes[index]; keys(node, ['alias', 'type', 'title', 'parent', 'contentState']); id(node.alias);
      need(!aliases.has(node.alias) && roles.includes(node.type) && Object.prototype.hasOwnProperty.call(profile.types, node.type) && typeof node.title === 'string' && node.title.length <= 10000 && !node.title.includes('\u0000') && node.contentState === 'empty', 'create-node-spec-invalid');
      nativeText(node.title);
      if (node.type !== 'plain') need(T.getNoteType({ noteTitle: node.title, title: node.title, colorIndex: profile.types[node.type].colorIndex }, true, false) === node.type, 'create-title-must-explicitly-identify-role');
      if (node.parent !== null) {
        need(node.parent && typeof node.parent === 'object' && !Array.isArray(node.parent), 'create-parent-required');
        if (Object.prototype.hasOwnProperty.call(node.parent, 'alias')) { keys(node.parent, ['alias']); id(node.parent.alias); need(aliases.has(node.parent.alias), 'create-parent-alias-must-be-earlier'); }
        else { keys(node.parent, ['noteId']); id(node.parent.noteId); need(existing.has(node.parent.noteId) && before.archive[node.parent.noteId].editable === true, 'create-parent-not-editable-or-visible'); }
      }
      const step = { index, ...clone(node), colorIndex: profile.types[node.type].colorIndex, fields: clone(profile.types[node.type].fields) };
      if (node.type !== 'plain') step.templateSpec = T.getEmptyCardTemplateSpec(node.type);
      aliases.set(node.alias, step); steps.push(step);
    }
    function parentOf(value) {
      if (!value) return null;
      if (value.alias) { const node = aliases.get(value.alias); return { key: 'alias:' + node.alias, type: node.type, fields: profile.types[node.type].fields, parent: node.parent, existingId: null }; }
      const node = existing.get(value.noteId), a = before.archive[value.noteId];
      return { key: 'note:' + node.id, type: a.type, fields: a.fields, parent: node.parentId ? { noteId: node.parentId } : null, existingId: node.id };
    }
    const affectedExisting = new Set(), relationExisting = new Set(), readingExisting = new Set(), relationEdges = [];
    for (const step of steps) {
      let parent = parentOf(step.parent);
      if (parent && parent.existingId) affectedExisting.add(parent.existingId);
      if (!profile.syncRelations || step.type === 'plain' || !parent) continue;
      if (step.type !== '归类') while (parent && parent.type !== '归类') {
        need(step.type === '问题' || parent.type !== '问题', 'create-question-chain-context-unsupported');
        parent = parentOf(parent.parent);
      }
      need(parent, 'create-needs-classification-ancestor');
      need(roles.includes(parent.type) && parent.type !== 'plain', 'create-relation-parent-role-unsupported');
      const field = parent.type === '归类' ? '包含' : '相关链接';
      need(parent.fields.includes(field), 'create-parent-needs-standard-reverse-field');
      if (parent.existingId) { need(before.archive[parent.existingId].editable === true, 'create-reverse-parent-protected'); affectedExisting.add(parent.existingId); relationExisting.add(parent.existingId); if (step.type !== '归类') readingExisting.add(parent.existingId); }
      const created = 'alias:' + step.alias;
      relationEdges.push({ from: created, field: step.type === '归类' ? '所属' : '相关链接', to: parent.key });
      relationEdges.push({ from: parent.key, field, to: created });
    }
    return { before, profile: clone(profile), steps, affectedExistingIds: [...affectedExisting].sort(), relationExistingIds: [...relationExisting].sort(), readingExistingIds: [...readingExisting].sort(), relationEdges };
  }
  function preview(owner, plan) {
    const prepared = prepare(plan); scope(owner, plan.studySetId);
    need(same(Runtime.snapshot(owner), prepared.before), 'create-stale-plan');
    const db = Database.sharedInstance(); need(db && typeof db.createNoteWithTitleTopicid === 'function', 'create-native-topic-api-unavailable');
    for (const nodeId of prepared.affectedExistingIds) {
      const native = MNUtil.getNoteById(nodeId, false), n = native && MNNote.new(native, false);
      need(n && String(n.notebookId) === plan.studySetId, 'create-parent-identity-changed');
      if (prepared.relationExistingIds.includes(nodeId)) need(T.getNoteType(n, true, false) && T.getNoteType(n, true, false) === prepared.before.archive[nodeId].type, 'create-existing-parent-role-unresolved');
      if (prepared.readingExistingIds.includes(nodeId) && typeof T.isReadingClassificationNote === 'function') need(!T.isReadingClassificationNote(n), 'create-reading-classification-context-unsupported');
    }
    return { schema: 'mnkb.create-preview.v1', requestId: plan.requestId, studySetId: plan.studySetId, planHash: hash(plan), revision: prepared.before.revision,
      totalCreates: prepared.steps.length, syncRelations: prepared.profile.syncRelations, indexSources: prepared.profile.indexSources, nativeCarrier: prepared.profile.nativeCarrier || null, rootPlacement: 'host-defined-canvas-with-canonical-root-set', contentState: 'empty', affectedExistingIds: prepared.affectedExistingIds, steps: prepared.steps };
  }
  function tree() {
    const notebook = MNUtil.currentNotebook; need(notebook && Array.isArray(notebook.notes), 'create-inventory-unavailable');
    const nodes = notebook.notes.map(raw => {
      const n = MNNote.new(raw, false), parent = n.parentNote;
      return { id: text(n.noteId), parentId: parent && !T.isNSNullLike(parent) ? text(parent.noteId) || null : null, children: Array.from(n.childNotes || []).map(c => text(c.noteId)) };
    });
    need(new Set(nodes.map(n => n.id)).size === nodes.length, 'create-inventory-duplicate');
    return { roots: nodes.filter(n => n.parentId === null).map(n => n.id).sort(), nodes: nodes.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0) };
  }
  function getNode(nodeId, studySetId) {
    const raw = MNUtil.getNoteById(nodeId, false), n = raw && MNNote.new(raw, false);
    need(n && text(n.noteId) === nodeId && text(n.notebookId) === studySetId, 'create-node-identity-unconfirmed'); n.note = raw; return n;
  }
  function cleanNative(n, carrier) {
    need(!text(n.note.originNoteId) && text(n.docMd5) === (carrier ? carrier.docMd5 : '') && (!text(n.groupNoteId) || text(n.groupNoteId) === text(n.noteId)) && KnowledgeBaseMergeTransaction.captureNativeExcerptSnapshot(n.note) === null, 'create-native-source-or-media-not-empty');
    if (carrier) need(n.startPage === 0 && n.endPage === 0, 'create-native-carrier-page-mismatch');
  }
  function labelsAndEmptyBody(n, step, permittedIds, carrier) {
    const raw = T.getSafeComments(n, false), isHeader = comment => ['HtmlNote', 'HtmlComment'].includes(T.getSafeCommentType(comment));
    const headers = raw.filter(isHeader);
    const expectedFields = step.type === 'plain' ? [] : (step.templateSpec || T.getEmptyCardTemplateSpec(step.type)).fields;
    need(headers.length === expectedFields.length && headers.every((comment, index) => T.getLegacyCommentContentSignature(comment) === expectedFields[index].signature), 'create-field-header-body-or-media-mismatch');
    const wrapped = raw.every(isHeader) ? raw : T.getSafeComments(n, true), labels = [];
    for (let index = 0; index < wrapped.length; index++) {
      const kind = T.getSafeCommentType(wrapped[index]);
      if (kind === 'HtmlComment' || kind === 'HtmlNote') labels.push(T.getSafeCommentText(wrapped[index]));
      else { const link = T.getStandaloneNoteLinkInfoFromComment(wrapped[index]); need(link && permittedIds.has(text(link.noteId)), 'create-nonempty-mathematical-body-or-unexpected-comment'); }
    }
    need(raw.length === wrapped.length && same(labels.map(field => T.normalizeFieldName(field)), step.fields.map(field => T.normalizeFieldName(field))), 'create-fieldset-mismatch');
    need(n.colorIndex === step.colorIndex && text(n.noteTitle) === (step.madeTitle === undefined ? step.title : step.madeTitle), 'create-title-or-color-mismatch');
    if (step.type !== 'plain') need(T.getNoteType(n, true, false) === step.type, 'create-role-mismatch');
    cleanNative(n, carrier);
  }
  function expectedTree(current, nodeId, parentId) {
    const result = clone(current), parent = parentId && result.nodes.find(n => n.id === parentId);
    need(!result.nodes.some(n => n.id === nodeId) && (!parentId || parent), 'create-new-identity-or-parent-invalid');
    result.nodes.push({ id: nodeId, parentId, children: [] });
    if (parent) parent.children.push(nodeId); else { result.roots.push(nodeId); result.roots.sort(); }
    result.nodes.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0); return result;
  }
  function parentId(step, aliases) { return !step.parent ? null : step.parent.noteId || aliases[step.parent.alias]; }
  function filteredExpectedLinks(n, expected) {
    const comments = T.getSafeComments(n, false);
    if (Object.keys(expected).length === 0) return comments;
    const wrapped = T.getSafeComments(n, true), skip = new Set();
    for (const field of Object.keys(expected)) {
      const block = T.findFieldObjectByNormalizedName(n, field), consumed = new Set();
      for (const index of block && block.excludingFieldBlockIndexArr || []) {
        const link = T.getStandaloneNoteLinkInfoFromComment(wrapped[index]), target = link && text(link.noteId);
        if (!target || !expected[field].has(target) || consumed.has(target)) continue;
        const raw = T.getRawCommentIndicesForManagerIndices(n, [index]); need(raw.length === 1, 'create-comment-index-unconfirmed');
        skip.add(raw[0]); consumed.add(target);
      }
    }
    return comments.filter((_, index) => !skip.has(index));
  }
  function verifyAll(owner, prepared, record, after, expected) {
    need(same(tree(), expected), 'create-final-tree-mismatch');
    const created = new Set(Object.values(record.aliases)), allowed = new Set(prepared.before.nodes.map(n => n.id).concat([...created])), expectedLinks = new Map();
    const resolve = key => key.startsWith('alias:') ? record.aliases[key.slice(6)] : key.slice(5);
    for (const edge of prepared.relationEdges) {
      const from = resolve(edge.from), to = resolve(edge.to); need(from && to, 'create-expected-link-identity-missing');
      if (!expectedLinks.has(from)) expectedLinks.set(from, {});
      const fields = expectedLinks.get(from); if (!fields[edge.field]) fields[edge.field] = new Set(); fields[edge.field].add(to);
    }
    const unchangedOrExpectedRelations = (previous, current, expected) => {
      for (const field of ['所属', '相关链接', '包含']) {
        const values = [...new Set((previous && previous.relations[field] || []).concat([...(expected[field] || [])]))].sort();
        need(same(current.relations[field], values), 'create-unrequested-relationship-change');
      }
    };
    need(after.nodes.length === prepared.before.nodes.length + prepared.steps.length && prepared.before.nodes.every(n => after.archive[n.id]), 'create-visible-inventory-mismatch');
    for (const old of prepared.before.nodes) {
      const previous = prepared.before.archive[old.id], current = after.archive[old.id];
      const expected = expectedLinks.get(old.id) || {};
      const actualNative = Object.keys(expected).length
        ? { ...clone(current.native), comments: JSON.parse(JSON.stringify(filteredExpectedLinks(getNode(old.id, record.studySetId), expected))) }
        : current.native;
      unchangedOrExpectedRelations(previous, current, expected);
      need(same(actualNative, previous.native) && same(current.reference, previous.reference) && same(current.mergedRecords, previous.mergedRecords) && same(current.fields, previous.fields) && same(current.belonging, previous.belonging), 'create-existing-card-content-changed');
      need(after.nodes.find(n => n.id === old.id).title === old.title, 'create-existing-title-changed');
    }
    for (const step of prepared.steps) {
      const nodeId = record.aliases[step.alias], n = getNode(nodeId, record.studySetId), a = after.archive[nodeId];
      labelsAndEmptyBody(n, step, allowed, prepared.profile.nativeCarrier);
      unchangedOrExpectedRelations(null, a, expectedLinks.get(nodeId) || {});
      need(filteredExpectedLinks(n, expectedLinks.get(nodeId) || {}).length === step.fields.length, 'create-new-card-unrequested-comment');
      need(a && a.editable === true && !a.reference.originLinked && a.mergedRecords.length === 0, 'create-new-card-not-independent');
      if (prepared.profile.syncRelations && step.type !== 'plain' && step.parent) {
        const directId = parentId(step, record.aliases);
        if (step.type === '归类') need(a.relations['所属'].includes(directId) && a.belonging[directId] && a.belonging[directId].auto === true, 'create-auto-belonging-missing');
        else { let parent = n.parentNote; while (parent && T.getNoteType(parent, true, false) !== '归类') parent = parent.parentNote;
          need(parent && a.relations['相关链接'].includes(text(parent.noteId)) && after.archive[text(parent.noteId)].relations['包含'].includes(nodeId), 'create-knowledge-parent-relations-missing'); }
      }
    }
  }
  function receipt(owner, requestId) {
    const record = Runtime.readJSON(location(requestId) + '.json'); if (!record) return null;
    need(record.schema === 'mnkb.create-receipt.v1' && record.requestId === requestId && /^[a-f0-9]{64}$/.test(record.planHash) && ['running', 'complete', 'failed', 'uncertain'].includes(record.status), 'create-receipt-corrupt');
    scope(owner, record.studySetId, record.databaseFolder);
    need(record.storageDirectory === Runtime.paths().directory && Array.isArray(record.specs) && Number.isInteger(record.operationCount) && record.operationCount === record.specs.length && Array.isArray(record.completed) && record.completed.length <= record.operationCount && record.aliases && typeof record.aliases === 'object' && !Array.isArray(record.aliases), 'create-receipt-state-corrupt');
    need(record.backupPath === location(requestId) + '.before.json', 'create-backup-path-corrupt');
    const before = readSnapshot(record.backupPath, record.beforeRevision), previousIds = new Set(before.nodes.map(n => n.id));
    const originalPlan = { schema: 'mnkb.create-plan.v1', requestId, studySetId: record.studySetId, before, profile: record.profile,
      nodes: record.specs.map(step => ({ alias: step.alias, type: step.type, title: step.title, parent: step.parent, contentState: step.contentState })) };
    need(hash(originalPlan) === record.planHash, 'create-receipt-plan-binding-corrupt');
    Object.keys(record.aliases).forEach(alias => {
      id(alias); id(record.aliases[alias]);
      need(record.specs.some(step => step.alias === alias) && !previousIds.has(record.aliases[alias]), 'create-receipt-alias-not-new');
    }); need(new Set(Object.values(record.aliases)).size === Object.values(record.aliases).length, 'create-alias-identity-conflict');
    if (record.status === 'complete') {
      need(record.completed.length === record.operationCount && record.completed.every((row, index) => row.index === index && record.aliases[row.alias] === row.id) && record.afterPath === location(requestId) + '.after.json', 'create-success-receipt-incomplete');
      const after = readSnapshot(record.afterPath, record.afterRevision), fresh = after.nodes.filter(n => !previousIds.has(n.id));
      need(after.schema === before.schema, 'create-receipt-snapshot-version-mismatch');
      need(fresh.length === record.operationCount && same(fresh.map(n => n.id).sort(), Object.values(record.aliases).sort()), 'create-receipt-new-inventory-corrupt');
      for (let index = 0; index < record.specs.length; index++) {
        const step = record.specs[index], nodeId = record.aliases[step.alias], node = fresh.find(n => n.id === nodeId), completed = record.completed[index];
        need(node && node.title === (step.madeTitle === undefined ? step.title : step.madeTitle) && node.parentId === parentId(step, record.aliases) && completed.alias === step.alias && completed.id === nodeId, 'create-receipt-alias-snapshot-binding-corrupt');
      }
    }
    return record.status === 'running' ? { ...record, interrupted: true, requiresReview: true } : record;
  }
  function qualify(n, source) {
    if (!text(n.noteTitle).trim() && T.getSafeComments(n, false).length === 0) return { skipped: true, reason: 'empty-content' };
    const diagnostic = { steps: [], reasons: [] }, mode = typeof KnowledgeBaseConfig !== 'undefined' && KnowledgeBaseConfig.getSearchIndexMode ? KnowledgeBaseConfig.getSearchIndexMode() : 'light';
    let entry;
    if (source === 'main') { need(typeof KnowledgeBaseIndexer !== 'undefined' && typeof KnowledgeBaseIndexer.buildIndexEntry === 'function', 'create-main-index-builder-unavailable'); entry = KnowledgeBaseIndexer.buildIndexEntry(n, mode, { diagnostic }); }
    else { need(typeof IntermediateKnowledgeIndexer !== 'undefined' && typeof IntermediateKnowledgeIndexer.buildIndexEntry === 'function', 'create-source-index-builder-unavailable'); entry = IntermediateKnowledgeIndexer.buildIndexEntry(n, 'light', { skipRenewLinks: true, diagnostic }); }
    if (!entry) { need(['empty-content', 'empty-search', 'missing-type', 'workflow-classification'].includes(diagnostic.reason), 'create-index-qualification-failed:' + (diagnostic.reason || 'unknown')); return { skipped: true, reason: diagnostic.reason }; }
    need(String(entry.id) === text(n.noteId), 'create-index-entry-identity-mismatch'); return { skipped: false };
  }
  async function refreshIndex(owner, record) {
    const after = Core.requireWritableSnapshot(readSnapshot(record.afterPath, record.afterRevision)), allowed = new Set(after.nodes.map(n => n.id));
    scope(owner, record.studySetId, record.databaseFolder); need(same(Runtime.snapshot(owner), after), 'create-index-state-changed');
    record.index.status = 'running'; save(record);
    try {
      for (const job of record.index.jobs) {
        if (record.index.completed.some(row => row.id === job.id && row.source === job.source) || record.index.skipped.some(row => row.id === job.id && row.source === job.source)) continue;
        scope(owner, record.studySetId, record.databaseFolder); const step = record.specs.find(s => record.aliases[s.alias] === job.id), n = getNode(job.id, record.studySetId);
        labelsAndEmptyBody(n, step, allowed, record.profile.nativeCarrier); const qualification = qualify(n, job.source);
        if (qualification.skipped) record.index.skipped.push({ ...job, reason: qualification.reason });
        else {
          const result = await owner.refreshSearchCardIndex(job.id, { indexSource: job.source, allowCardMutation: false, showErrorHUD: false, showSuccessHUD: false, expectedDbFolder: record.databaseFolder, expectedNotebookId: record.studySetId });
          need(result && result.success === true, 'create-index-refresh-failed:' + job.source + ':' + job.id);
          scope(owner, record.studySetId, record.databaseFolder); labelsAndEmptyBody(getNode(job.id, record.studySetId), step, allowed, record.profile.nativeCarrier); record.index.completed.push(job);
        }
        save(record);
      }
      need(same(Runtime.snapshot(owner), after), 'create-index-mutated-card-state'); record.index.status = 'complete'; delete record.index.error;
    } catch (error) { record.index.status = 'failed'; record.index.error = String(error.message || error); }
    save(record); return clone(record);
  }
  async function apply(owner, plan, options = {}) {
    const prepared = prepare(plan), planHash = hash(plan); scope(owner, plan.studySetId);
    const previous = receipt(owner, plan.requestId); if (previous) { need(previous.planHash === planHash, 'create-request-id-conflict'); return { ...clone(previous), replayed: true }; }
    need(!busy && !owner._searchMutationInFlight, 'create-busy'); preview(owner, plan);
    const storage = Runtime.paths().directory, databaseFolder = MNUtil.dbFolder, root = location(plan.requestId);
    const record = { schema: 'mnkb.create-receipt.v1', requestId: plan.requestId, studySetId: plan.studySetId, planHash, databaseFolder, storageDirectory: storage,
      status: 'running', stage: 'ready', operationCount: prepared.steps.length, beforeRevision: prepared.before.revision, backupPath: root + '.before.json', specs: prepared.steps, profile: prepared.profile,
      aliases: Object.create(null), completed: [], active: null, contentState: 'empty', relations: prepared.profile.syncRelations ? 'synchronized' : 'not-synchronized', index: { status: 'pending', jobs: [], completed: [], skipped: [] } };
    if (options.recoverySnapshotId !== undefined) record.recoverySnapshotId = id(options.recoverySnapshotId);
    busy = true; owner._searchMutationInFlight = true;
    try {
      write(record.backupPath, prepared.before); save(record); let expected = tree(), started = false, finished = false, failure = null;
      const originalRoots = expected.roots.slice();
      MNUtil.undoGrouping(() => {
        started = true;
        try {
          for (const step of prepared.steps) {
            scope(owner, plan.studySetId, databaseFolder);
            const parent = parentId(step, record.aliases); record.active = { index: step.index, alias: step.alias, parentId: parent, stage: 'before-create', invoked: false }; save(record);
            record.active.invoked = true; save(record);
            const raw = Database.sharedInstance().createNoteWithTitleTopicid(step.title, plan.studySetId), nodeId = id(text(raw && raw.noteId));
            need(!expected.nodes.some(n => n.id === nodeId) && !Object.values(record.aliases).includes(nodeId), 'create-returned-existing-identity');
            record.aliases[step.alias] = nodeId; record.active.id = nodeId; record.active.stage = 'created'; save(record);
            const n = getNode(nodeId, plan.studySetId); cleanNative(n, prepared.profile.nativeCarrier); need(T.getSafeComments(n, false).length === 0 && Array.from(n.childNotes || []).length === 0 && !n.parentNote, 'create-native-card-not-empty');
            n.note.colorIndex = step.colorIndex;

            record.active.stage = 'attaching'; save(record); if (parent) getNode(parent, plan.studySetId).addChild(n);
            expected = expectedTree(expected, nodeId, parent);
            const actualParent = n.parentNote ? text(n.parentNote.noteId) || null : null;
            need(actualParent === parent && Array.from(n.childNotes || []).length === 0, 'create-parent-order-or-extra-children-mismatch');
            if (parent) need(same(Array.from(getNode(parent, plan.studySetId).childNotes || []).map(child => text(child.noteId)), expected.nodes.find(node => node.id === parent).children), 'create-parent-order-or-extra-children-mismatch');
            if (step.type !== 'plain') {
              need(same(T.getEmptyCardTemplateSpec(step.type), step.templateSpec), 'create-template-changed');
              record.active.stage = 'make-card'; save(record);
              if (prepared.profile.syncRelations) {
                const maker = Object.create(T);
                maker.getQuickReadingMakeCardPolicy = () => ({ mode: 'normal', noteType: step.type, colorIndex: n.colorIndex });
                const made = maker.makeCard(n, false, false, { noteType: step.type, undoGrouping: false, requireSynchronous: true, deferFinalIndexSync: true, silent: true });
                need(made && typeof made.then !== 'function' && text(made.noteId) === nodeId, 'create-template-card-identity-changed');
                // Standard make owns title normalization; preserve the requested
                // title for plan binding and persist its actual result separately.
                step.madeTitle = nativeText(text(n.noteTitle));
                need(step.madeTitle.trim() && T.getNoteType(n, true, false) === step.type, 'create-standard-title-role-mismatch');
                save(record);
              } else T.mergeTemplate(n, step.type);
            }
            labelsAndEmptyBody(n, step, new Set(expected.nodes.map(n => n.id)), prepared.profile.nativeCarrier);
            T.setNewImportedCardWidth(n);
            record.completed.push({ index: step.index, alias: step.alias, id: nodeId, parentId: parent, title: step.madeTitle === undefined ? step.title : step.madeTitle, type: step.type }); record.active = null; record.stage = 'verified'; save(record);
          }
          finished = true;
        } catch (error) { failure = error; }
      }, plan.studySetId);
      need(started && finished && !failure, failure ? String(failure.message || failure) : 'create-native-group-not-synchronous');
      try { Application.sharedInstance().refreshAfterDBChanged(plan.studySetId); } catch (_) {}
      let committed = tree(); const createdIds = new Set(Object.values(record.aliases));
      for (let attempt = 0; attempt < 40 && [...createdIds].some(nodeId => !committed.nodes.some(n => n.id === nodeId)); attempt++) {
        need(typeof MNUtil.delay === 'function', 'create-native-settle-delay-unavailable'); await MNUtil.delay(0.05);
        scope(owner, plan.studySetId, databaseFolder); committed = tree();
      }
      if (!same(committed.nodes, expected.nodes)) { record.treeMismatch = { expected, actual: committed }; save(record); }
      need(same(committed.roots.filter(nodeId => !createdIds.has(nodeId)), originalRoots) && same(committed.roots, expected.roots), 'create-committed-root-inventory-changed');
      const after = Runtime.snapshot(owner); verifyAll(owner, prepared, record, after, expected);
      record.afterPath = root + '.after.json'; record.afterRevision = after.revision; write(record.afterPath, after);
      for (const nodeId of Object.values(record.aliases)) for (const source of prepared.profile.indexSources) record.index.jobs.push({ id: nodeId, source });
      record.status = 'complete'; record.stage = 'complete'; save(record);
      try { Application.sharedInstance().refreshAfterDBChanged(plan.studySetId); } catch (_) {}
      return await refreshIndex(owner, record);
    } catch (error) {
      if (record.status === 'complete') { record.index.status = 'failed'; record.index.error = String(error.message || error); }
      else { record.status = record.active && record.active.invoked ? 'uncertain' : 'failed'; record.error = String(error.message || error); if (error.stack) record.errorStack = String(error.stack); record.requiresRecovery = !!record.active || record.completed.length > 0; record.unknownWrite = !!(record.active && record.active.invoked); record.index.status = 'not-started'; }
      try { save(record); } catch (storageError) { record.persisted = false; record.storageError = String(storageError.message || storageError); } return clone(record);
    } finally { busy = false; owner._searchMutationInFlight = false; }
  }
  async function retryIndex(owner, requestId) {
    const record = receipt(owner, requestId); need(record && record.status === 'complete', 'create-complete-receipt-required'); need(!busy && !owner._searchMutationInFlight, 'create-busy');
    busy = true; owner._searchMutationInFlight = true; try { return await refreshIndex(owner, record); } finally { busy = false; owner._searchMutationInFlight = false; }
  }
  return { prepare, preview, apply, receipt, retryIndex, limits: { nodes: 200 } };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBasePlanCreate;
