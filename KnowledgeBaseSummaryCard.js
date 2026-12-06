/* In-place Bridge edits for native summaries. Never merge, clone or replace the host. */
var KnowledgeBaseSummaryCard = (() => {
  'use strict';
  const raw = note => note.note || note;
  function comments(note) {
    const list = raw(note).comments;
    if (!list || !Number.isSafeInteger(list.length)) throw new Error('BRIDGE_SUMMARY_STATE_UNAVAILABLE');
    return Array.from(list);
  }
  function protectedRow(row) {
    return row?.type === 'LinkNote' || [row?.text, row?.html, row?.htmlText, row?.url].some(value =>
      typeof value === 'string' && /marginnote\d*app:\/\/note\/[^/\s<>"']+\/summary\//i.test(value));
  }
  function identity(row) {
    return JSON.stringify(row, function(key, value) {
      if (this === row && key === 'index') return undefined;
      return value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).filter(k => value !== row || k !== 'index').sort().map(k => [k, value[k]])) : value;
    });
  }
  function order(note, rows) {
    const host = raw(note);
    const state = typeof host.commentState === 'function' && host.commentState();
    const ids = state?.ok && String(state.noteid) === String(host.noteId) && state.comments?.length === rows.length ? state.comments : [];
    return rows.map((row,i) => JSON.stringify([ids[i]?.commentId ?? row.commentId ?? null, row.type, row.noteid, row.noteId, row.text, identity(row)]));
  }
  function snapshot(note) {
    const rows = comments(note);
    return JSON.stringify(order(note, rows).filter((_,i) => protectedRow(rows[i])));
  }
  function assertTarget(note, params, deps) {
    const host = raw(note);
    if (host.summary !== true || params.allowSummary !== true) throw new Error('BRIDGE_SUMMARY_OPT_IN_REQUIRED');
    const book = deps?.currentNotebookId || (typeof MNUtil !== 'undefined' && MNUtil.currentNotebookId);
    if (!host.noteId || (params.noteId && String(host.noteId) !== params.noteId) || !book ||
        String(host.notebookId) !== String(book) || host.hidden || host.groupNoteId || host.flashcard ||
        (host.originNoteId && String(host.originNoteId) !== String(host.noteId))) throw new Error('BRIDGE_TARGET_UNAVAILABLE');
  }
  function run(note, params, template, deps, execute) {
    assertTarget(note, params, deps);
    const initial = snapshot(note);
    const before = JSON.stringify(order(note, comments(note)));
    const verify = () => {
      if (snapshot(note) !== initial) throw new Error('BRIDGE_SUMMARY_LINKS_CHANGED');
    };
    const boundary = () => comments(note).map(protectedRow).lastIndexOf(true) + 1;
    const checkSelection = (indices, slot) => {
      const rows = comments(note);
      if (indices.some(i => protectedRow(rows[i]))) throw new Error('BRIDGE_SUMMARY_LINK_PROTECTED');
      if (indices.some(i => i < boundary()) || (slot != null && slot < boundary())) throw new Error('BRIDGE_SUMMARY_LINK_POSITION');
    };
    if (params.action === 'toNoExcerpt') throw new Error('BRIDGE_SUMMARY_MIGRATION_UNSAFE');
    if (params.action === 'removeExcerptComment') {
      if (params.mode !== 'preview') throw new Error('BRIDGE_SUMMARY_LINK_PROTECTED');
      const result = execute(params);
      verify();
      return result;
    }
    // Only write an ordinary row after proving that the preceding native operation
    // produced exactly its planned order. This also stops swallowed host errors.
    function requireOrder(expected) {
      verify();
      if (JSON.stringify(order(note, comments(note))) !== JSON.stringify(expected)) throw new Error('BRIDGE_SUMMARY_WRITE_UNVERIFIED');
    }
    function appendAt(slot, write, matches) {
      const prior = order(note, comments(note));
      checkSelection([], slot);
      if (slot < prior.length && typeof note.moveCommentsByIndexArr !== 'function') throw new Error('BRIDGE_MOVE_COMMENTS_UNSUPPORTED');
      write();
      const rows = comments(note), tail = rows[prior.length];
      if (rows.length !== prior.length + 1 || !matches(tail) || protectedRow(tail)) throw new Error('BRIDGE_SUMMARY_APPEND_UNVERIFIED');
      const added = order(note, rows)[prior.length];
      requireOrder(prior.concat(added));
      if (slot < prior.length) {
        note.moveCommentsByIndexArr([prior.length], slot);
        prior.splice(slot, 0, added);
        requireOrder(prior);
      }
    }
    function removeAt(index) {
      const expected = order(note, comments(note));
      checkSelection([index]);
      expected.splice(index, 1);
      note.removeCommentByIndex(index);
      requireOrder(expected);
    }
    const ordinaryLink = row => row?.type === 'TextNote' && !row.markdown && !protectedRow(row) &&
      /^marginnote([34])app:\/\/note\/([A-Za-z0-9_-]+)$/i.exec(row.text);
    function appendLink(target, slot) {
      appendAt(slot, () => raw(note).appendNoteLink(raw(target)), row =>
        String(ordinaryLink(row)?.[2]).toUpperCase() === String(target.noteId).toUpperCase());
    }
    function renewLinks() {
      const lookup = deps?.getNote || (id => Database.sharedInstance().getNoteById(id));
      for (let index = comments(note).length - 1; index >= boundary(); index--) {
        const link = ordinaryLink(comments(note)[index]);
        if (!link) continue;
        const target = lookup(link[2]);
        if (!target) { removeAt(index); continue; }
        const dest = target.groupNoteId ? lookup(String(target.groupNoteId)) : target;
        if (!dest || (link[1] === '4' && dest.noteId === target.noteId)) continue;
        appendLink(dest, index + 1);
        removeAt(index);
      }
    }
    function ensureFields(type, typeName) {
      const configured = template.requireMakeCardTemplate(type.templateNoteId, typeName);
      const source = configured.MNComments ? configured : MNNote.new(configured, false);
      const fields = template.parseNoteComments(source).htmlCommentsObjArr.map(field => {
        const [index] = template.getRawCommentIndicesForManagerIndices(source, [field.index]);
        const row = comments(source)[index];
        if (!row || row.type !== 'HtmlNote' || protectedRow(row) || !row.html || !row.text) throw new Error('BRIDGE_SUMMARY_TEMPLATE_FIELD_INVALID');
        return row;
      });
      if (!fields.length) throw new Error('BRIDGE_SUMMARY_TEMPLATE_FIELD_INVALID');
      const name = row => row?.type === 'HtmlNote' && !protectedRow(row) && template.normalizeFieldName(row.text || '');
      const names = fields.map(name);
      if (new Set(names).size !== fields.length) throw new Error('BRIDGE_SUMMARY_TEMPLATE_FIELD_INVALID');
      const current = comments(note);
      if (current.slice(0,boundary()).some(row => names.includes(name(row)))) throw new Error('BRIDGE_SUMMARY_LINK_POSITION');
      for (const [i, field] of fields.entries()) {
        const rows = comments(note);
        if (rows.some(row => name(row) === names[i])) continue;
        const next = rows.findIndex(row => names.slice(i + 1).includes(name(row)));
        const slot = i === 0 ? boundary() : next < 0 ? rows.length : next;
        appendAt(slot, () => raw(note).appendHtmlComment(field.html, field.text, {width:0,height:0}, field.tag || ''), row => name(row) === names[i]);
      }
    }
    let result, entered = false;
    template.runUndoGroupingWithoutGlobalDBRefresh(() => {
      assertTarget(note, params, deps);
      if (entered || before !== JSON.stringify(order(note, comments(note)))) throw new Error('BRIDGE_SUMMARY_STATE_CHANGED');
      entered = true;
      try {
        const action = params.action;
        if (action === 'makeCard' || action === 'ensureTemplateFields') {
          const making = action === 'makeCard';
          if (making) template.assertSynchronousMakeAvailable(note);
          const name = params.noteType || template.getNoteType(note, true) || template.getNoteTypeByColor(note.colorIndex);
          const type = Object.prototype.hasOwnProperty.call(template.types, name) && template.types[name];
          if (!type) throw new Error('BRIDGE_UNKNOWN_NOTE_TYPE');
          ensureFields(type, name);
          if ((making || params.setColor !== false) && Number.isFinite(Number(type.colorIndex))) note.colorIndex = Number(type.colorIndex);
          if (making) {
            template.changeTitle(note, false, name, {syncContainLinks:false, syncIndex:false});
            renewLinks();
            const parent = params.linkParentNote !== false && template.getFirstClassificationParentNote(note);
            if (parent && parent.noteId !== note.noteId && !comments(note).some(row => ordinaryLink(row)?.[2] === parent.noteId)) {
              appendLink(parent, comments(note).length);
            }
            if (params.addToReview !== false && template.shouldAutoAddToReview()) template.addToReview(note, params.reviewEverytime === true);
            const indexed = template.syncFinalMakeCardIndex(note, {indexSource:'main', showErrorHUD:false});
            if (!indexed?.success) throw new Error('BRIDGE_SUMMARY_INDEX_FAILED');
          }
          result = note;
        } else if (action === 'renewLinks') {
          renewLinks();
          result = note;
        } else {
          let next = params;
          if (action === 'moveCommentToField') {
            const field = template.resolveFieldName(params.field, template.getNoteType(note));
            const parsed = template.parseNoteComments(note).htmlCommentsObjArr;
            const names = parsed.map(f => template.normalizeFieldName(f.text));
            const position = names.indexOf(template.normalizeFieldName(field));
            let offset;
            if (field === '摘录' || field === '摘录区') {
              offset = template.getFieldInsertionIndex(note, field, true);
            } else {
              if (position < 0 || names.lastIndexOf(names[position]) !== position) throw new Error('BRIDGE_MOVE_TO_FIELD_FAILED');
              const at = entry => {
                const [i] = template.getRawCommentIndicesForManagerIndices(note, [entry.index]);
                const row = comments(note)[i];
                if (row?.type !== 'HtmlNote' || template.normalizeFieldName(row.text || '') !== template.normalizeFieldName(entry.text)) {
                  throw new Error('BRIDGE_MOVE_TO_FIELD_FAILED');
                }
                return i;
              };
              checkSelection([], at(parsed[position]));
              offset = parsed[position + 1] ? at(parsed[position + 1]) : comments(note).length;
            }
            if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('BRIDGE_MOVE_TO_FIELD_FAILED');
            next = {...params, action:'moveComments', indices:[params.index === 'Z' ? comments(note).length : params.index], toIndex:offset};
          }
          checkSelection((next.indices || []).map(i => i - 1), next.toIndex);
          result = execute(next);
        }
      } finally { verify(); }
    }, {notebookId:raw(note).notebookId, feature:'mnknowledgebase.bridge.' + params.action, finalRefreshAfterDBChanged:true});
    if (!entered) throw new Error('BRIDGE_SUMMARY_UNDO_NOT_ENTERED');
    verify();
    if (params.action === 'makeCard' && params.focus) note.focusInMindMap(0.3);
    return result;
  }
  function checkExtractSelection(note, indices) {
    const rows = comments(note), boundary = rows.map(protectedRow).lastIndexOf(true) + 1;
    if (indices.some(i => protectedRow(rows[i]))) throw new Error('BRIDGE_SUMMARY_LINK_PROTECTED');
    if (indices.some(i => i < boundary)) throw new Error('BRIDGE_SUMMARY_LINK_POSITION');
  }
  return { run, snapshot, checkExtractSelection };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseSummaryCard;
