/* Evidence for the opt-in terminal result, separate from the legacy command return. */
var KnowledgeBaseBridgeTemplateResult = (() => {
  'use strict';
  const raw = note => note.note || note;
  const id = note => String(note?.noteId || '');
  const rows = note => Array.from(raw(note).comments);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const member = row => String(row.noteid || row.noteId || '');
  const children = note => Array.from(raw(note).childNotes, id);
  const primary = note => KnowledgeBaseMergeTransaction.bridgeExcerptSnapshot(raw(note));

  function ownerIs(note, owner, studySet) {
    const direct = String(note.groupNoteId || '');
    const resolved = String(note.realGroupNoteIdForTopicId?.(studySet) || '');
    return (direct === owner || resolved === owner) &&
      [direct, resolved].every(value => !value || value === owner || value === id(note));
  }

  function run(params, env) {
    const { deps, getTarget, context, anchorId, assertControl } = env;
    const source = getTarget(params.noteId, context.studySetId, deps);
    if (!source) throw new Error('BRIDGE_TARGET_UNAVAILABLE');
    if (id(source) === anchorId) throw new Error('BRIDGE_ANCHOR_MISMATCH');
    if (source.summary && params.allowSummary !== true) throw new Error('BRIDGE_SUMMARY_OPT_IN_REQUIRED');
    const note = deps.wrapNote(source);
    if (!note || id(note) !== id(source) || String(note.notebookId) !== context.studySetId) {
      throw new Error('BRIDGE_TARGET_UNAVAILABLE');
    }
    const template = deps.getTemplate();
    const reading = KnowledgeBaseSummaryCard;
    const normalize = value => template.normalizeFieldName(value);
    const position = item => {
      const parentId = id(raw(item).parentNote);
      const parent = parentId && deps.getNote(parentId);
      const siblings = parent ? children(parent) : Array.from(deps.getTopic().notes)
        .filter(candidate => !candidate.parentNote && !candidate.hidden && !candidate.groupNoteId &&
          String(candidate.notebookId) === context.studySetId).map(id);
      return {parentId, siblings, children:children(item)};
    };
    const snapshot = item => JSON.stringify([
      id(item), raw(item).noteTitle, raw(item).colorIndex, raw(item).fillIndex,
      position(item), primary(item), reading.readRows(item),
    ]);
    const sourceSnapshot = snapshot(source);
    const sourcePosition = position(source);
    if (!sourcePosition.siblings.includes(id(source))) throw new Error('BRIDGE_TARGET_UNAVAILABLE');
    const protectedLinks = source.summary ? reading.snapshot(source) : null;
    const physical = new Map();
    if (primary(source)[0] !== null) physical.set(id(source), primary(source));
    for (const row of rows(source)) {
      if (row.type !== 'LinkNote' || !member(row)) continue;
      const item = deps.getNote(member(row));
      if (!item) throw new Error('BRIDGE_RESULT_UNVERIFIED');
      if (primary(item)[0] !== null && ownerIs(item, id(source), context.studySetId)) {
        physical.set(id(item), primary(item));
      }
    }
    const summary = source.summary === true;
    const migrations = new Map();
    let expected;
    let attempted = false;
    const fields = (item, wanted) => rows(item)
      .filter(row => row.type === 'HtmlNote' && wanted.includes(normalize(row.text || '')))
      .map(row => ({
        name: normalize(row.text || ''),
        placeholder: template.isImportedPlaceholderHeader(row),
        content: reading.identity(row, true),
        rich: reading.richBytes(row),
      }));
    const evidence = {
      prepare(item, name, mode) {
        if (expected) {
          if (expected.name !== name) throw new Error('BRIDGE_TEMPLATE_FIELDS_UNVERIFIED');
          return;
        }
        assertControl();
        const def = template.types[name];
        if (!def?.fields?.length) throw new Error('BRIDGE_TEMPLATE_FIELDS_UNVERIFIED');
        const names = def.fields.map(normalize);
        const donor = template.requireMakeCardTemplate(def.templateNoteId, name);
        const configured = fields(donor, names);
        const prior = fields(item, names);
        if (names.some(field => !field) || new Set(names).size !== names.length ||
            !same(configured.map(field => field.name), names) || configured.some(field => field.placeholder)) {
          throw new Error('BRIDGE_TEMPLATE_FIELDS_UNVERIFIED');
        }
        expected = {name, names, configured, prior, mode};
        attempted = true;
      },
      migrate(from, to) {
        if (!from || !to || from === to || migrations.has(String(from))) throw new Error('BRIDGE_RESULT_UNVERIFIED');
        migrations.set(String(from), String(to));
      },
    };
    function readResult(hint) {
      let recorded = id(source);
      const seen = new Set();
      while (migrations.has(recorded)) {
        if (seen.has(recorded)) throw new Error('BRIDGE_RESULT_UNVERIFIED');
        seen.add(recorded);
        recorded = migrations.get(recorded);
      }
      if (hint && hint !== recorded) throw new Error('BRIDGE_RESULT_UNVERIFIED');
      const saved = getTarget(recorded, context.studySetId, deps);
      if (!saved || (summary ? saved.summary !== true : Boolean(saved.summary))) throw new Error('BRIDGE_RESULT_UNVERIFIED');
      if (recorded !== id(source)) {
        if (summary || params.action !== 'makeCard') throw new Error('BRIDGE_RESULT_UNVERIFIED');
        const current = position(saved);
        const expectedSiblings = sourcePosition.siblings.filter(value => value !== id(source));
        if (current.parentId !== sourcePosition.parentId || !current.siblings.includes(recorded) ||
            current.siblings.includes(id(source)) ||
            current.siblings.indexOf(recorded) !== sourcePosition.siblings.indexOf(id(source)) ||
            !same(current.siblings.filter(value => value !== recorded), expectedSiblings) ||
            !same(current.children, sourcePosition.children)) throw new Error('BRIDGE_RESULT_UNVERIFIED');
        for (const [physicalId, original] of physical) {
          const item = deps.getNote(physicalId);
          if (!item || !same(primary(item), original) || !ownerIs(item, recorded, context.studySetId) ||
              rows(saved).filter(row => row.type === 'LinkNote' && member(row) === physicalId).length !== 1) {
            throw new Error('BRIDGE_RESULT_UNVERIFIED');
          }
        }
      }
      return saved;
    }
    function checkFields(saved) {
      if (!expected) throw new Error('BRIDGE_TEMPLATE_FIELDS_UNVERIFIED');
      const {name,names,configured,prior,mode} = expected;
      const actual = fields(saved,names);
      const actualNames = actual.map(field => field.name);
      const missingFields = names.filter(label => !actualNames.includes(label));
      const repairOnly = summary && params.action === 'ensureTemplateFields' && params.repairExistingOnly;
      const priorNames = prior.map(field => field.name);
      const preserveOrder = mode === 'preserve';
      const previousOrder = priorNames.filter(label => label !== '应用' || summary);
      const currentOrder = actualNames.filter(label => previousOrder.includes(label));
      const valid = new Set(actualNames).size === actual.length &&
        (repairOnly ? same(priorNames, actualNames) : !missingFields.length) &&
        (preserveOrder ? same(previousOrder, currentOrder) : same(names, actualNames)) &&
        actual.every(field => !field.placeholder && (!summary || field.rich !== null) &&
          (configured.find(item => item.name === field.name)?.content === field.content ||
           prior.some(item => item.name === field.name && !item.placeholder && item.content === field.content)));
      return {status:valid ? 'verified' : 'failed',noteType:name,missingFields};
    }
    let resultNoteId = null;
    let changed = null;
    let fieldVerification = {status:'notChecked',noteType:null,missingFields:[]};
    try {
      assertControl();
      const next = {...params,bridgeEvidence:evidence};
      const result = params.action === 'makeCard' && !summary
        ? deps.runMakeCard(note,next)
        : deps.runAction(note,next,{...deps,currentNotebookId:context.studySetId});
      if (!result?.noteId) {
        if (attempted && (migrations.size || snapshot(deps.getNote(id(source))) !== sourceSnapshot))
          throw new Error('BRIDGE_RESULT_UNVERIFIED');
        return {state:'skipped',changed:false};
      }
      if (result.changed !== false && deps.saveDatabase() === false) throw new Error('BRIDGE_DATABASE_SAVE_FAILED');
      const saved = readResult(String(result.noteId));
      resultNoteId = id(saved);
      changed = snapshot(saved) !== sourceSnapshot;
      fieldVerification = checkFields(saved);
      try {
        if (summary && reading.snapshot(saved) !== protectedLinks) throw new Error('BRIDGE_SUMMARY_LINKS_CHANGED');
        result.verifySaved?.(saved);
      } catch (error) {
        fieldVerification.status = 'failed';
        throw error;
      }
      if (fieldVerification.status !== 'verified') throw new Error('BRIDGE_TEMPLATE_FIELDS_UNVERIFIED');
      return {resultNoteId,changed,fieldVerification};
    } catch (error) {
      if (error.code === 'KB_MAKE_CARD_NOT_READY') return {state:'deferred',errorCode:error.code,changed:false};
      if (attempted && changed === null && !migrations.size) {
        try {
          const current = getTarget(id(source),context.studySetId,deps);
          if (current && snapshot(current) === sourceSnapshot) changed = false;
        } catch (_) { /* Native comparison could not establish unchanged state. */ }
      }
      let observedResultNoteId;
      if (attempted && migrations.size && !resultNoteId) {
        try { observedResultNoteId = id(readResult()); } catch (_) { /* Identity remains unknown. */ }
      }
      error.receipt = {resultNoteId,changed:attempted ? changed : false,fieldVerification,
        ...(observedResultNoteId && {observedResultNoteId})};
      throw error;
    }
  }
  return {run};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseBridgeTemplateResult;
