var KnowledgeBaseBridgeExtractComments = (() => {
  'use strict';
  function run(note, params, deps, context, template = KnowledgeBaseTemplate) {
    const sourceId = String(note.noteId), indices = params.indices.map(i => i - 1);
    const selected = new Set(indices);
    const raw = note.note || note;
    const rows = n => Array.from(n.comments || []);
    const signature = template.extractionRowsSnapshot.bind(template);
    const children = n => Array.from(n.childNotes || []).map(c => String(c.noteId));
    const summary = raw.summary === true;
    if (summary && !params.allowSummary) throw new Error('BRIDGE_SUMMARY_OPT_IN_REQUIRED');
    const links = summary ? KnowledgeBaseSummaryCard.snapshot(raw) : null;
    const initial = signature(rows(raw)), originalChildren = children(raw);
    const initialChildren = JSON.stringify(originalChildren);
    const initialState = () => signature(rows(raw)) === initial && JSON.stringify(children(raw)) === initialChildren &&
      (!summary || KnowledgeBaseSummaryCard.snapshot(raw) === links);
    const manager = deps.undoManager();
    if (!manager || typeof manager.undo !== 'function' || typeof manager.canUndo !== 'function' ||
        (typeof MNUtil !== 'undefined' && MNUtil._undoGroupingDepth > 0)) throw new Error('BRIDGE_UNDO_UNAVAILABLE');
    let child, entered = false, attempted = false, result, expectedState, expectedContent, failure;
    function verify(parent, created) {
      if (!parent || String(parent.noteId) !== sourceId || signature(rows(parent)) !== expectedState ||
          (summary && (parent.summary !== true || KnowledgeBaseSummaryCard.snapshot(parent) !== links))) throw new Error('BRIDGE_SOURCE_UNVERIFIED');
      if (!created?.noteId || String(created.noteId) === sourceId || originalChildren.includes(String(created.noteId)) ||
          String(created.notebookId) !== context.studySetId || String(created.parentNote?.noteId) !== sourceId ||
          !children(parent).includes(String(created.noteId)) ||
          JSON.stringify(children(parent).filter(id => id !== String(created.noteId))) !== initialChildren)
        throw new Error('BRIDGE_CHILD_UNVERIFIED');
      if (params.title !== undefined && created.noteTitle !== params.title) throw new Error('BRIDGE_CHILD_TITLE_UNVERIFIED');
      if (params.colorIndex !== undefined && Number(created.colorIndex) !== params.colorIndex) throw new Error('BRIDGE_CHILD_COLOR_UNVERIFIED');
      if (JSON.stringify(rows(created).map(row => template.getCommentExtractionSignature(row))) !== expectedContent) throw new Error('BRIDGE_CHILD_COMMENTS_UNVERIFIED');
    }
    function edit() {
      if (entered || !initialState()) throw new Error('BRIDGE_SOURCE_CHANGED');
      entered = true;
      const before = rows(raw);
      if (params.expectedCount !== before.length) throw new Error('BRIDGE_COMMENT_COUNT_MISMATCH');
      for (const i of indices) {
        if (!Number.isInteger(i) || i < 0 || i >= before.length) throw new Error('BRIDGE_COMMENT_INDEX_OUT_OF_RANGE');
        if (params.removeOriginal && before[i].type === 'LinkNote') throw new Error('BRIDGE_EXCERPT_COMMENT_PROTECTED');
        if (params.removeOriginal && before[i].type === 'PaintNote' && !params.allowPaint) throw new Error('BRIDGE_PAINT_COMMENT_PROTECTED');
      }
      if (summary) KnowledgeBaseSummaryCard.checkExtractSelection(raw, indices);
      expectedContent = JSON.stringify(before.filter((_,i) => selected.has(i)).map(row => template.getCommentExtractionSignature(row)));
      attempted = true;
      child = template.extractComments(note, indices, {rawIndices:true, cloneChildren:false, inheritLinks:false, createChildUndoGrouping:false});
      const id = child && String(child.noteId);
      if (!id || id === sourceId || originalChildren.includes(id) || child.parentNote?.noteId !== sourceId ||
          !children(raw).includes(id)) throw new Error('BRIDGE_CHILD_UNVERIFIED');
      if (params.title !== undefined) child.noteTitle = params.title;
      if (params.colorIndex !== undefined) child.colorIndex = params.colorIndex;
      expectedState = initial;
      verify(raw,child.note || child);
      if (params.removeOriginal) {
        template.removeVerifiedSourceCommentRows(note,before,indices);
        expectedState = signature(before.filter((_,i) => !selected.has(i)));
      }
      verify(raw,child.note || child);
      result = {createdNoteId:id,createdNoteTitle:child.noteTitle || '',extractedCount:indices.length,
        removedOriginal:params.removeOriginal === true,sourceCommentCountAfter:rows(raw).length};
    }
    // Legacy MNNote.clone and downstream template error handlers can emit an error HUD.
    // These synchronous calls share one JS turn. Restore the original hook even on rollback.
    const util = typeof MNUtil === 'undefined' ? null : MNUtil, hud = util?.showHUD;
    if (hud) util.showHUD = () => {};
    try {
      template.runUndoGroupingWithoutGlobalDBRefresh(() => {
        // Finish the native group before handling failure. Its own edits then form one undo.
        try { edit(); } catch (e) { failure = e; }
      },{feature:'mnknowledgebase.broadcast.extractComments',finalRefreshAfterDBChanged:true});
      if (failure) throw failure;
      if (!entered || !result) throw new Error('BRIDGE_UNDO_NOT_ENTERED');
      if (deps.saveDatabase() === false) throw new Error('BRIDGE_DATABASE_SAVE_FAILED');
      verify(deps.getNote(sourceId),deps.getNote(result.createdNoteId));
      return result;
    } catch (error) {
      // No undo on a rejected/empty group: that could consume an unrelated user edit.
      if (attempted && !initialState()) {
        if (!manager.canUndo()) throw new Error('BRIDGE_EXTRACT_ROLLBACK_UNAVAILABLE: ' + error.message);
        manager.undo();
        if (!initialState() || (child && child.noteId !== sourceId && !originalChildren.includes(String(child.noteId)) &&
            deps.getNote(String(child.noteId))) || deps.saveDatabase() === false)
          throw new Error('BRIDGE_EXTRACT_ROLLBACK_UNVERIFIED: ' + error.message);
      }
      throw error;
    } finally { if (hud) util.showHUD = hud; }
  }
  return {run};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseBridgeExtractComments;
