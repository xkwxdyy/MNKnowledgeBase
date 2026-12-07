'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const fs = require('./support/integration-fs');
const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
const toolbar = read('../../mntoolbar/mntoolbar/xdyy_custom_actions_registry.js');
const mnutils = read('../../mnutils/mnutils/mnutils.js');
const main = fs.readFileSync(resolveRuntimePath('main.js'), 'utf8');
const web = fs.readFileSync(resolveRuntimePath('knowledgebaseWebController.js'), 'utf8');

function between(source, first, next) {
  const start = source.indexOf(first);
  const end = source.indexOf(next, start);
  assert.ok(start >= 0 && end > start, first);
  return source.slice(start, end);
}

async function test() {
  const first = { noteId: 'card&one' }, second = { noteId: 'second' };
  const notes = new Map([first, second].map(note => [note.noteId, note]));
  const windows = { current: {} };
  const actions = new Map(), writes = [], notices = [];
  let revision = 'r1', pendingBroadcast, confirm = async () => false;
  const host = {
    MNNote: { new: value => notes.get(value) || (value && value.noteId ? value : null), getFocusNote: () => null },
    MNUtil: {
      currentWindow: windows.current, dbFolder: '/synthetic', getNoteById: id => notes.get(id), delay: async () => {},
      confirm: (...args) => confirm(...args), showHUD: msg => notices.push(msg), copyJSON: err => { throw err; },
      isValidJSON(value) { try { JSON.parse(value); return true; } catch (_) { return false; } },
      postNotification(name, userInfo) {
        assert.equal(name, 'AddonBroadcast');
        pendingBroadcast = app.onAddonBroadcast({ userInfo });
      }
    },
    NSURL: { URLWithString(raw) {
      const url = new URL(raw);
      return { absoluteString: () => raw, scheme: url.protocol.slice(0,-1), host: url.host,
        pathComponents: () => url.pathname.split('/').filter(Boolean), query: url.search.slice(1) };
    } },
    KnowledgeBaseUtils: { log() {}, checkCommentWebViewController() {}, addErrorLog(err) { throw err; } },
    KnowledgeBaseTemplate: { resolveFieldName: () => '证明', getNoteType: () => '命题' },
    KnowledgeBaseProofRestore: {
      prepare: () => ({ key:'plan-1',nodes:[{id:'child'}], warnings:[] }),
      apply(note) { writes.push(note.noteId); },
    },
    MNKnowledgeBaseClass: function() {}, knowledgebaseWebController: function() {},
    global: { registerCustomAction: (name, cb) => actions.set(name, cb) },
  };
  const ctx = vm.createContext(host);
  const run = code => vm.runInContext(code, ctx);
  host.MNUtil.parseURL = run('(class {' + between(mnutils, '  static parseURL(urlString)', '\n  /**') + '}).parseURL');
  run(between(toolbar, '  function _xdyy_getSafeFocusNotesFromContext', '\n  function _xdyy_getFillIndexGroupNoteIdSafe') +
    between(toolbar, '  function _xdyy_postKnowledgeBaseBroadcast', '\n  function _xdyy_openKnowledgeBaseSearchWithText') +
    between(toolbar, '  global.registerCustomAction("extractProofContentAndSplitComments"', '\n  function _xdyy_getBatchPrefixUpdateSupportError'));
  run(between(main, '  MNKnowledgeBaseClass.prototype.openProofRestoreQueue =', '  MNKnowledgeBaseClass.prototype.returnFromProofStructureWorkbench ='));
  run(between(web,'function normalizeNoteIdValue(', 'function normalizeIndexArray(') +
    between(web,'knowledgebaseWebController.prototype.executeAction =','knowledgebaseWebController.prototype.runJavaScript ='));
  const app = new host.MNKnowledgeBaseClass();
  app.window = host.MNUtil.currentWindow;
  host.self = app;
  app.onAddonBroadcast = run('({' + between(main, '    onAddonBroadcast: async function (sender)', '\n  }, ') + '}).onAddonBroadcast');
  app.prepareProofStructureWorkbenchData = (target, fieldName) => ({
    noteId: typeof target === 'string' ? target : target.noteId,
    noteTitle:'命题',field:{name:fieldName},revision,proofWarnings:[],comments:[],
  });
  const controller = new host.knowledgebaseWebController();
  Object.assign(controller, { view:{hidden:false}, isCommentController:true,webViewLoaded:true,
    currentHTMLType:'proof-structure-workbench',show:async () => {},loadProofStructureWorkbenchData:async () => ({success:true}),
    shouldAutoCloseAfterAction:() => false });
  host.KnowledgeBaseUtils.commentWebViewController = controller;
  const menu = actions.get('extractProofContentAndSplitComments');
  async function openMenu(focusNotes) {
    await menu({focusNotes});
    await pendingBroadcast;
  }
  const fire = (name, note = first, rev = revision, planKey = 'plan-1') => controller.executeAction({
    host:name, params:{noteId:note.noteId,fieldName:'证明',revision:rev,planKey},
  });
  // The real URL parser decodes the JSON selection before onAddonBroadcast receives it.
  await openMenu([first, first, second]);
  assert.equal(app.currentProofStructureContext.noteId, first.noteId);
  assert.deepEqual(Array.from(app.currentProofStructureContext.remaining), [second.noteId]);
  assert.equal(writes.length, 0);
  await fire('restoreProofTree'); // cancellation
  await fire('restoreprooftree', first, 'stale');
  await fire('restoreprooftree', first, revision, 'old-tree');
  assert.ok(notices.some(msg => msg.includes('子卡位置')));
  assert.ok(notices.some(msg => msg.includes('已变化')));
  assert.deepEqual(writes, []);
  let release, confirmations = 0;
  confirm = () => { confirmations++; return new Promise(resolve => { release = resolve; }); };
  const waiting = fire('restoreProofTree');
  assert.equal(confirmations, 1);
  await fire('restoreProofTree');
  await fire('nextProofTreeRestore');
  assert.equal(confirmations, 1);
  await app.openProofStructureWorkbench(second, '证明'); // change panel before confirming
  release(true);
  await waiting;
  await fire('restoreProofTree', second);
  assert.deepEqual(writes, []);
  confirm = async () => true;
  await openMenu([first, second]);
  await fire('nextprooftreerestore');
  assert.equal(app.currentProofStructureContext.noteId, second.noteId);
  await fire('restoreProofTree', first);
  await fire('restoreProofTree', second);
  await fire('restoreProofTree', second);
  assert.deepEqual(writes, [second.noteId]);
  await openMenu([first, second]);
  await fire('restoreProofTree');
  assert.equal(app.currentProofStructureContext.noteId, second.noteId);
  assert.deepEqual(writes, [second.noteId,first.noteId]);
  console.log('Toolbar selection → MNUtils URL decoder → native comment panel → guarded restore passed');
}
test().catch(err => { console.error(err); process.exitCode = 1; });
