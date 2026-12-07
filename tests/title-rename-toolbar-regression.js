'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('./support/integration-fs');
const path = require('node:path');
const vm = require('node:vm');
const kbRoot = path.resolve(__dirname, '..');
const utilsRoot = path.resolve(kbRoot, '../mnutils');
const toolbarRoot = path.resolve(kbRoot, '../mntoolbar/mntoolbar');
const main = fs.readFileSync(resolveRuntimePath('main.js', kbRoot), 'utf8');
const utils = fs.readFileSync(path.join(utilsRoot, 'mnutils/mnutils.js'), 'utf8');
const toolbar = fs.readFileSync(path.join(toolbarRoot, 'xdyy_custom_actions_registry.js'), 'utf8');
function between(source, first, last) {
  const start = source.indexOf(first), end = source.indexOf(last, start);
  assert.ok(start >= 0 && end > start, first);
  return source.slice(start, end);
}
const handler = between(main, '    onAddonBroadcast: async function (sender) {', '\n  }, \n  \n  /*=== 类成员');
const parseURL = between(utils, '  static parseURL(urlString) {', '\n  /**');
const action = between(toolbar, '  global.registerCustomAction("batchRegexRenameTitles",', '  global.registerCustomAction("openKnowledgeBaseTitleRefactorWorkbench",');
const menus = {};
vm.runInNewContext(fs.readFileSync(path.join(toolbarRoot, 'xdyy_menu_registry.js'), 'utf8'), { global: menus });
function flatten(items) { return items.flatMap(item => typeof item === 'object' ? [item, ...flatten(item.menuItems || [])] : []); }
const titleMenu = flatten(menus.customMenuTemplates.menu_card.onLongPress.menuItems).find(item => item.menuTitle.includes('标题处理'));
assert.equal(titleMenu.menuItems.filter(item => item.action === 'batchRegexRenameTitles').length, 1);
const window = {}, owner = { window }, dialogs = [], errors = [], events = [];
const notes = {
  'F0000000-0000-0000-0000-000000000001': { noteTitle: '定义群', notebookId: 'BOOK' },
  'B +&/': { noteTitle: '定义环', notebookId: 'BOOK' },
  C: { noteTitle: '未选中', notebookId: 'BOOK' },
};
Object.entries(notes).forEach(([id, note]) => { note.noteId = id; });
let selection = [notes[Object.keys(notes)[0]], notes['B +&/'], notes['B +&/']], broadcast;
const app = { focusWindow: window, studyController: () => ({ notebookController: { notebookId: 'BOOK' } }),
  checkNotifySenderInWindow: sender => sender.object === window,
  showHUD: message => errors.push(message), refreshAfterDBChanged: () => events.push('refresh') };
const context = vm.createContext({
  self: owner,
  NSURL: { URLWithString(text) {
    const url = new URL(text);
    return { absoluteString: () => url.href, scheme: url.protocol.slice(0, -1), host: url.hostname,
      query: url.search.slice(1), pathComponents: () => ['/', ...url.pathname.split('/').filter(Boolean)] };
  } },
  Application: { sharedInstance: () => app },
  Database: { sharedInstance: () => ({ getNoteById: id => notes[id] }) },
  UndoManager: { sharedInstance: () => ({ undoGrouping(label, book, block) { events.push('undo'); block(); } }) },
  UIAlertView: { showWithTitleMessageStyleCancelButtonTitleOtherButtonTitlesTapBlock(title, message, style, cancel, buttons, callback) {
    const alert = { callback, textFieldAtIndex: () => ({ text: '(/定义/g, "概念")' }) };
    dialogs.push(alert); return alert;
  } },
  KnowledgeBaseUtils: { addErrorLog(error) { errors.push(error.message); } },
  global: { registerCustomAction(name, handler) { context.runAction = handler; } },
  _xdyy_getSafeFocusNotesFromContext: () => selection,
  _xdyy_getNoteIdSafe: note => note.noteId,
  _xdyy_postKnowledgeBaseBroadcast(message, delay) {
    assert.equal(delay, 0);
    broadcast = context.receiver.onAddonBroadcast({ object: window, userInfo: { message } });
  },
});
vm.runInContext('class MNUtil { ' + parseURL + '\n}\nglobalThis.MNUtil = MNUtil;', context);
context.MNUtil.currentWindow = window;
context.MNUtil.isValidJSON = value => { try { JSON.parse(value); return true; } catch (_) { return false; } };
context.MNUtil.showHUD = message => errors.push(message);
vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseTitleRename.js', kbRoot), 'utf8'), context);
vm.runInContext('globalThis.receiver = ({\n' + handler + '\n});', context);
vm.runInContext(action, context);
context.KnowledgeBaseTitleRename.connect(owner);
(async () => {
  await context.runAction({}); await broadcast;
  assert.deepEqual(errors, [], 'real URL parsing and broadcast dispatch must not parse the IDs twice');
  assert.equal(dialogs.length, 1);
  selection = [notes.C];
  dialogs[0].callback(dialogs[0], 1);
  assert.equal(notes[Object.keys(notes)[0]].noteTitle, '概念群');
  assert.equal(notes['B +&/'].noteTitle, '概念环');
  assert.equal(notes.C.noteTitle, '未选中');
  assert.deepEqual(events, ['undo', 'refresh']);
  // Older parsers may leave JSON strings intact; keep that path compatible too.
  const originalParser = context.MNUtil.parseURL;
  context.MNUtil.parseURL = value => { const config = originalParser(value); config.params.noteIds = JSON.stringify(config.params.noteIds); return config; };
  await context.receiver.onAddonBroadcast({ object: window, userInfo: { message: 'mnknowledgebase?action=batchRegexRenameTitles&noteIds=' + encodeURIComponent(JSON.stringify(Object.keys(notes).slice(0, 2))) } });
  assert.equal(dialogs.length, 2);
  dialogs[1].callback(dialogs[1], 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(events, ['undo', 'refresh']);
  await context.runAction({});
  assert.equal(dialogs.length, 2, 'single selection must not open another dialog');
  assert.match(errors.at(-1), /选中多张/);
  console.log('Title rename real broadcast passed: production MNUtil parser, array/string IDs, encoded IDs, captured selection, one undo/refresh, cancel');
})().catch(error => { console.error(error); process.exitCode = 1; });
