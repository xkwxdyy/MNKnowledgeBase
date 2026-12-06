/* Scoped native document-excerpt comment removal for the card Bridge. */
var KnowledgeBaseExcerptRemoval = (() => {
  'use strict';

  const id = value => value == null ? '' : String(value).toUpperCase();

  function read(host, hostId, signature) {
    const state = typeof host.commentState === 'function' && host.commentState();
    const raw = host.comments;
    if (!state || !state.ok || id(state.noteid) !== id(hostId) || typeof state.revision !== 'string' ||
        !Array.isArray(state.comments) || !raw || state.comments.length !== raw.length ||
        !state.comments.every((row, index) => row.index === index + 1)) {
      throw new Error('BRIDGE_EXCERPT_STATE_UNAVAILABLE');
    }
    const comments = Array.from(raw);
    return { revision: state.revision, comments, signature: signature(comments) };
  }

  function memberId(comment) {
    return id(comment && (comment.noteid || comment.noteId));
  }

  function run(note, params, template, deps, signature) {
    const host = note.note || note;
    const { noteId, excerptId, index, expectedCount, expectedRevision, mode } = params;
    if (String(host.noteId) !== noteId || !deps || typeof deps.getNote !== 'function' || !signature) {
      throw new Error('BRIDGE_EXCERPT_HOST_UNAVAILABLE');
    }
    const initial = read(host, noteId, signature);
    if (initial.revision !== expectedRevision || initial.comments.length !== expectedCount) {
      throw new Error('BRIDGE_EXCERPT_STATE_CHANGED');
    }
    const index0 = index - 1;
    const row = initial.comments[index0];
    if (!row || String(row.type) !== 'LinkNote' || memberId(row) !== id(excerptId) ||
        initial.comments.filter(comment => memberId(comment) === id(excerptId)).length !== 1) {
      throw new Error('BRIDGE_EXCERPT_ROW_MISMATCH');
    }
    const member = deps.getNote(excerptId);
    if (!member || id(member.noteId) !== id(excerptId) || id(member.groupNoteId) !== id(noteId) ||
        String(member.notebookId) !== String(host.notebookId) || !member.docMd5 || !member.startPos || member.startPage == null ||
        !Number.isInteger(Number(member.startPage)) || Number(member.startPage) < 0 ||
        member.summary || member.flashcard || member.childMindMap ||
        (member.childNotes && member.childNotes.length > 0)) {
      throw new Error('BRIDGE_EXCERPT_MEMBER_MISMATCH');
    }
    const summary = { excerptId, index, previousCount: expectedCount, mode };
    if (mode === 'preview') {
      return { noteId, changed: false, excerptRemoval: { ...summary, remainingCount: expectedCount } };
    }

    // MNCommentManager's ordinary single-comment deletion uses this native
    // method. Deliberately keep this action out of the bulk removal path.
    const remover = typeof note.removeCommentByIndex === 'function' ? note : host;
    if (typeof remover.removeCommentByIndex !== 'function') throw new Error('BRIDGE_EXCERPT_REMOVE_UNSUPPORTED');
    const expected = signature(initial.comments.filter((_, i) => i !== index0));
    const verify = nativeHost => {
      if (read(nativeHost, noteId, signature).signature !== expected) {
        throw new Error('BRIDGE_EXCERPT_REMOVAL_UNVERIFIED');
      }
    };
    let entered = false;
    template.runUndoGroupingWithoutGlobalDBRefresh(() => {
      const current = read(host, noteId, signature);
      if (entered || current.revision !== expectedRevision || current.signature !== initial.signature) {
        throw new Error('BRIDGE_EXCERPT_STATE_CHANGED');
      }
      entered = true;
      remover.removeCommentByIndex(index0);
      verify(host);
    }, { feature: 'mnknowledgebase.bridge.removeExcerptComment', finalRefreshAfterDBChanged: true });
    if (!entered) throw new Error('BRIDGE_EXCERPT_UNDO_GROUP_NOT_ENTERED');
    return { noteId, changed: true, verifySaved: verify, excerptRemoval: { ...summary, remainingCount: expectedCount - 1 } };
  }

  return { run };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseExcerptRemoval;
