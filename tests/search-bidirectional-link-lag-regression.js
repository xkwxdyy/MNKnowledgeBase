const { resolveRuntimePath } = require('./support/runtime-paths.js');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = fs.readFileSync(resolveRuntimePath('knowledgebaseWebController.js'), 'utf8');
const helperStart = source.indexOf('function runUndoGroupingWithoutGlobalDBRefresh');
const refreshStart = source.indexOf('async function refreshSearchMutationNotes');
const helperEnd = source.indexOf('\nfunction extractKnowledgeBaseNoteIdFromUrl', refreshStart);
const linkStart = source.indexOf("      case 'linkSearchCardToCurrentMNSelection':");
const linkEnd = source.indexOf("      case 'moveFocusNoteToTargetNoteAsChild':", linkStart);
assert(helperStart >= 0 && refreshStart > helperStart && helperEnd > refreshStart && linkStart >= 0 && linkEnd > linkStart);

// DB writes and visible map contents are separate: touching a note alone does not redraw the map.
function harness(mode = 'native') {
  const events = [], links = [], visible = [], undoGroups = [], localPokes = [];
  let inUndo = false;
  const notes = ['HTML', 'MN'].map(noteId => ({ noteId, notebookId: 'BOOK',
    appendNoteLink(note, type) { events.push('link'); if (mode !== 'silent') links.push([noteId, note.noteId, mode === 'partial' ? 'To' : type]); },
    async refresh() { localPokes.push(noteId); },
  }));
  const redraw = notebookId => {
    assert.equal(inUndo, false, 'host redraw must run after the native undo transaction commits');
    events.push(`redraw:${notebookId}`);
    if (mode === 'throws') throw Error('native redraw failed');
    visible.splice(0, visible.length, ...links.map(link => [...link]));
  };
  const util = { currentNotebookId: 'BOOK', getNoteById: id => notes.find(note => note.noteId === id), undoGroupingNotRefresh(block, notebookId) {
    assert.equal(notebookId, 'BOOK'); undoGroups.push(notebookId); inUndo = true;
    try { block(); } finally { inUndo = false; events.push('commit'); }
  } };
  if (mode !== 'unavailable') util.app = { refreshAfterDBChanged: redraw };
  if (mode === 'immediate') util.xdyyRefreshAfterDBChangedNow = id => { events.push('immediate'); redraw(id); };
  util.refreshAfterDBChanged = () => { throw Error('must not rely on a delayed refresh'); };
  const context = vm.createContext({ Date, Set, Map, MNUtil: util,
    MNNote: { new: value => notes.find(note => note.noteId === (value?.noteId || value)) },
    KnowledgeBaseUtils: { log() {} }, KnowledgeBaseConfig: { config: { autoCloseMode: false } },
    KnowledgeBaseTemplate: { removeDuplicateLinksInLastField() {}, getNoteIndexInAnotherNote(to, from) {
      return links.findIndex(([receiver, argument, type]) =>
        (receiver === from.noteId && argument === to.noteId && type !== 'From')
        || (receiver === to.noteId && argument === from.noteId && ['From', 'Both'].includes(type)));
    } },
    focusInMindMapSafely(note) { events.push(`focus:${note.noteId}`); },
  });
  vm.runInContext(source.slice(helperStart, helperEnd) + `
    this.runLink = async function(action) {
      let success = false;
      const targetNote = testNotes[0], focusNote = testNotes[1];
      switch (action) { ${source.slice(linkStart, linkEnd)} }
      return success;
    };
  `, context);
  context.testNotes = notes;
  return { context, util, notes, events, links, visible, undoGroups, localPokes };
}

(async () => {
  for (const mode of ['silent', 'partial']) {
    const h = harness(mode);
    await assert.rejects(h.context.runLink('bidirectionalLinkFromeFocusNoteToTargetNote'), error => error.searchMutationUncertain === true);
    assert.equal(h.events.some(event => event.startsWith('redraw:')), false, 'incomplete writes cannot report success or refocus');
  }
  for (const mode of ['native', 'immediate']) {
    for (const action of ['linkSearchCardToCurrentMNSelection', 'bidirectionalLinkFromeFocusNoteToTargetNote']) {
      const h = harness(mode);
      assert.equal(await h.context.runLink(action), true);
      assert.deepEqual(h.links, [action.startsWith('linkSearch') ? ['HTML', 'MN', 'From'] : ['MN', 'HTML', 'Both']]);
      assert.deepEqual(h.visible, h.links, `${action}: links must be visible without resizing a card`);
      assert.deepEqual(h.undoGroups, ['BOOK'], 'linking and redraw must not add empty-comment undo groups');
      assert.deepEqual(h.localPokes, [], 'UI refresh must not append/remove empty comments');
      assert.deepEqual(h.events, ['link', 'commit', ...(mode === 'immediate' ? ['immediate'] : []), 'redraw:BOOK', 'focus:MN']);
    }
  }
  {
    const h = harness();
    const result = await h.context.refreshSearchMutationNotes([h.notes[0], h.notes[1], h.notes[0]]);
    assert.deepEqual(h.events, ['redraw:BOOK'], 'refresh each affected notebook once, rather than once per card');
    assert.equal(result.strategy, 'native-db-refresh');
    assert.deepEqual(Array.from(result.noteIds), ['HTML', 'MN']);
    assert.deepEqual(Array.from(result.refreshedNotebookIds), ['BOOK']);
  }
  {
    const h = harness(); h.notes[0].notebookId = 'OTHER-BOOK';
    await h.context.refreshSearchMutationNotes(h.notes);
    assert.deepEqual(h.events, ['redraw:BOOK', 'redraw:OTHER-BOOK']);
  }
  for (const mode of ['throws', 'unavailable']) {
    const h = harness(mode);
    await assert.rejects(h.context.runLink('linkSearchCardToCurrentMNSelection'), error => {
      assert.equal(error.searchMutationUncertain, true, 'a completed link with failed redraw must not invite another write');
      assert.match(error.message, /链接已写入.*刷新失败/);
      return true;
    });
    assert.equal(h.links.length, 1);
    assert.equal(h.events.some(event => event.startsWith('focus:')), false);
  }
  console.log('search link refresh: native redraw after commit, both gestures, direction, one undo group and failure propagation passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
