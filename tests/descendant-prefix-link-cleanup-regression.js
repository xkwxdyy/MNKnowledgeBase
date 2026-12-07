'use strict';

const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('./support/integration-fs');
const path = require('node:path');
const vm = require('node:vm');

const kb = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');
const toolbar = fs.readFileSync(path.join(__dirname, '../../mntoolbar/mntoolbar/xdyy_custom_actions_registry.js'), 'utf8');
function between(source, start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert(from >= 0 && to > from, start);
  return source.slice(from, to);
}

const live = new Map();
const cached = new Map();
const actions = {};
const updated = [];
const errors = [];
const refreshes = [];
let lookupFailure = '';
let inUndo = false;
function undo(block) {
  assert.equal(inUndo, false);
  inUndo = true;
  try { block(); } finally { inUndo = false; }
}
function note(noteId, cardType = '归类', parentNote = null) {
  const card = {
    noteId, noteTitle: noteId, cardType, parentNote, childNotes: [], comments: [],
    notebookId: 'BOOK',
    removeCommentsByIndexArr(indices) {
      assert.equal(inUndo, true, 'link cleanup must be undoable');
      for (const index of indices) this.comments.splice(index, 1);
    },
    convertLinksToNewVersion() {}, cleanupBrokenLinks() {}, fixMergeProblematicLinks() {}, refreshAll() {},
  };
  card.note = card;
  live.set(noteId, card);
  cached.set(noteId, card);
  if (parentNote) parentNote.childNotes.push(card);
  return card;
}
const field = text => ({ type: 'HtmlComment', text });
const md = text => ({ type: 'markdownComment', text });
const link = id => `- [${id}](marginnote4app://note/${id})`;
const context = vm.createContext({
  global: { registerCustomAction: (key, action) => { actions[key] = action; } },
  MNNote: { new: value => typeof value === 'object' ? value : cached.get(value) },
  MNUtil: {
    currentNotebookId: 'BOOK', undoGrouping: undo, undoGroupingNotRefresh: undo,
    getNoteById(id) {
      if (id === lookupFailure) throw new Error('temporary database error');
      return live.get(id);
    },
    refreshAfterDBChanged: id => refreshes.push(id),
    showHUD() {}, delay: async () => {},
  },
  HtmlMarkdownUtils: { isHtmlMDComment: () => false },
  toolbarUtils: { addErrorLog: error => errors.push(error.message) },
  _xdyy_getSafeFocusNotesFromContext: value => value.focusNotes,
  _xdyy_isNSNullLikeSafe: value => value == null,
  _xdyy_normalizeMNNoteSafe: value => value && value.noteId ? value : undefined,
  _xdyy_getNoteIdSafe: value => value && value.noteId,
  _xdyy_invalidateKnowledgeBaseTemplateCaches() {},
  _xdyy_cleanupInvalidCommentsBeforeMakeNote: () => 0,
  _xdyy_flushCardMutationRefreshes(util, notebookIds) {
    for (const id of notebookIds) util.refreshAfterDBChanged(id);
  },
});
vm.runInContext(kb.slice(0, kb.indexOf('\nclass KnowledgeBaseIndexer')) + '\nthis.Template = KnowledgeBaseTemplate;', context);
const Template = context.Template;
Template.getNoteType = card => card.cardType;
Template.ifTemplateMerged = card => card.comments.some(comment => comment.type === 'HtmlComment');
Template.changeTitle = card => updated.push(card.noteId);
Template.linkParentNote = () => {};
vm.runInContext(
  between(toolbar, 'function _xdyy_runUndoGroupingWithoutGlobalDBRefresh(', '\nfunction _xdyy_flushCardMutationRefreshes(') +
  between(toolbar, '  function _xdyy_getBatchPrefixUpdateSupportError(', '  function _xdyy_removeTitlePrefixFromSingleNote(') +
  between(toolbar, '  async function _xdyy_batchUpdateNotePrefixesAndLinks(', '  global.registerCustomAction("moveNotesToBrotherChild"'),
  context,
);

(async () => {
  const root = note('ROOT');
  const deleted = note('DELETED', '命题', root);
  root.childNotes = [];
  live.delete(deleted.noteId); // A wrapper can outlive deletion in the native database.
  const linkedElsewhere = note('LIVE');
  linkedElsewhere.notebookId = 'OTHER-BOOK';
  const prose = md(`参见 ${link(deleted.noteId)}`);
  const related = md(link(deleted.noteId));
  const heading = field('包含');
  const liveLink = md(link(linkedElsewhere.noteId));
  const relatedHeading = field('相关链接');
  root.comments.push(heading, md(link(deleted.noteId)), liveLink, prose, relatedHeading, related);

  await actions.updateDescentNotesPrefixes({ focusNotes: [root, root] });
  assert.deepEqual(root.comments, [heading, liveLink, prose, relatedHeading, related], 'clean the root even when deletion leaves no descendants');
  assert.deepEqual(updated, [], 'root title is outside the prefix update range');
  assert.deepEqual(refreshes, ['BOOK']);
  await actions.updateDescentNotesPrefixes({ focusNotes: [root] });
  assert.deepEqual(refreshes, ['BOOK'], 'repeating cleanup with zero changes must not refresh again');

  const child = note('CHILD', '归类', root);
  child.comments.push(field('包含'), md(link('MISSING')));
  const grandchild = note('GRANDCHILD', '归类', child);
  grandchild.comments.push(field('包含'), md(link('ALSO-MISSING')));
  const outside = note('OUTSIDE');
  outside.comments.push(field('包含'), md(link('MISSING')));
  await actions.updateDescentNotesPrefixes({ focusNotes: [root, child] });
  assert.deepEqual(updated, ['CHILD', 'GRANDCHILD']);
  assert.equal(child.comments.length, 1);
  assert.equal(grandchild.comments.length, 1);
  assert.equal(outside.comments.length, 2, 'unselected branches must not be cleaned');

  root.comments.splice(1, 0, md(link('UNAVAILABLE')));
  lookupFailure = 'UNAVAILABLE';
  await actions.updateDescentNotesPrefixes({ focusNotes: [root] });
  assert.equal(root.comments[1].text, link('UNAVAILABLE'), 'a failed lookup does not confirm deletion');
  assert.deepEqual(errors, ['temporary database error']);
  lookupFailure = '';

  Template.batchUpdateChildrenPrefixes(root, true);
  assert.deepEqual(root.comments, [heading, liveLink, prose, relatedHeading, related], 'the knowledge-base title workbench uses the same cleanup rule');

  const selectedRoots = Array.from({ length: 6 }, (_, index) => note(`ROOT-${index}`));
  for (const selected of selectedRoots) selected.comments.push(field('包含'), md(link('MISSING')));
  await actions.updateChildNotesPrefixes({ focusNotes: selectedRoots });
  assert(selectedRoots.every(selected => selected.comments.length === 2), 'child-only updates keep their original scope');
  refreshes.length = 0;
  await actions.updateDescentNotesPrefixes({ focusNotes: selectedRoots });
  assert(selectedRoots.every(selected => selected.comments.length === 1));
  assert.deepEqual(refreshes, ['BOOK'], 'cleanup-only batches refresh each changed notebook once');
  console.log('Descendant prefixes and stale contain links: root, descendants, live links, empty subtrees, and failed lookup passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
