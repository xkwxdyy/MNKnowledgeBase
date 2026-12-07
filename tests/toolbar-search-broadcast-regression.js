'use strict';

const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const fs = require('./support/integration-fs');

const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const toolbar = read('../../mntoolbar/mntoolbar/xdyy_custom_actions_registry.js');
const mnutils = read('../../mnutils/mnutils/mnutils.js');
const main = fs.readFileSync(resolveRuntimePath('main.js'), 'utf8');
const utils = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');

function between(source, from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
}

async function run() {
  const queued = [], delivered = [], queries = [];
  const windowA = {}, windowB = {};
  const page = vm.createContext({
    window: {}, dom: { searchInput: {} }, state: {},
    syncSearchUsageRoundFromInput() {}, focusSearchInput() {},
    scheduleSearch() {
      assert.equal(page.state.userInput, page.dom.searchInput.value);
      queries.push(page.dom.searchInput.value);
    },
  });
  vm.runInContext(fs.readFileSync(resolveRuntimePath('scripts/search/bridge.js'), 'utf8'), page);
  vm.runInContext(fs.readFileSync(resolveRuntimePath('scripts/search/app-ui-bridge.js'), 'utf8'), page);
  page.window.MNKB = { setSearchQuery: page.handleBridgeSetSearchQuery };
  let pending, plainPanels = 0;
  const host = {
    global: {},
    NSURL: { URLWithString(raw) {
      const url = new URL(raw);
      return { absoluteString: () => raw, scheme: url.protocol.slice(0, -1), host: url.host,
        pathComponents: () => url.pathname.split('/').filter(Boolean), query: url.search.slice(1) };
    } },
    NSNotificationCenter: { defaultCenter: () => ({
      postNotificationNameObjectUserInfo(_name, window, userInfo) {
        delivered.push(window);
        host.self.window = window;
        pending = host.self.onAddonBroadcast({ object: window, userInfo });
      },
    }) },
    KnowledgeBaseUtils: { addErrorLog(error) { throw error; } },
    MNKnowledgeBaseClass: function() {},
    self: {
      openSearchWebView() { plainPanels++; },
      runSearchWebViewBridge(script) { return vm.runInContext(script, page); },
      openSearchWebViewWithLocalRoot(_id, title) { queries.push(title); return true; },
      openProofRestoreQueue() {},
    },
    toolbarUtils: { normalizeMNNote: note => note },
  };
  const ctx = vm.createContext(host);
  vm.runInContext('class MNUtil {' + ['parseURL(urlString)', 'isValidJSON(jsonObject)', 'postNotification(name, userInfo)']
    .map(name => between(mnutils, '  static ' + name, '\n  /**')).join('\n') + '} globalThis.MNUtil = MNUtil;', ctx);
  Object.assign(host.MNUtil, { currentWindow: windowA, dbFolder: 'A', showHUD() {},
    delay: () => new Promise(resolve => queued.push(resolve)) });
  host.self.onAddonBroadcast = vm.runInContext('({' + between(main, '    onAddonBroadcast: async function (sender)', '\n  }, ') + '}).onAddonBroadcast', ctx);
  const selection = between(utils, '  static getSearchSelectionText(', '\n  }') + '\n  }';
  host.KnowledgeBaseUtils.getSearchSelectionText = vm.runInContext('(class {' + selection + '}).getSearchSelectionText', ctx);
  vm.runInContext(between(main, '  MNKnowledgeBaseClass.prototype.openSearchWebViewWithText =', '\n  /**') +
    between(main, '  MNKnowledgeBaseClass.prototype.getSearchSelectionText =', '\n  // ==='), ctx);
  Object.assign(host.self, host.MNKnowledgeBaseClass.prototype);
  vm.runInContext(toolbar, ctx);
  const actions = host.global.customActions;
  async function deliver() {
    while (queued.length) queued.shift()();
    await Promise.resolve();
    await pending;
  }
  for (const literal of ['false', '[1,  2]', '{"a": "b &= +"}', 'A+B & C=1']) {
    host.MNUtil.selectionText = literal;
    for (const action of ['searchClassificationInWebview', 'searchNotesInWebview']) {
      await actions[action]({});
      await deliver();
      assert.equal(queries.pop(), literal, action + ' must preserve the selected text');
    }
    await actions.openKnowledgeBaseLocalSearch({ focusNote: { noteId: 'root', title: literal } });
    assert.equal(queries.pop(), literal, 'the local root title is plain text');
  }
  let current, reads = 0, legacyReads = 0;
  host.MNUtil.getCurrentSelection = () => { reads++; return current; };
  Object.defineProperty(host.MNUtil, 'selectionText', {
    configurable: true, get() { legacyReads++; return 'legacy selection'; },
  });
  for (const shared of [true, false]) {
    // The second run models an older KnowledgeBase or an isolated plugin JS context.
    const helper = host.KnowledgeBaseUtils.getSearchSelectionText;
    if (!shared) delete host.KnowledgeBaseUtils.getSearchSelectionText;
    for (const action of ['searchNotesInWebview', 'searchClassificationInWebview']) {
      reads = legacyReads = 0;
      current = { source: 'textview', text: ' at  click ' };
      await actions[action]({});
      current = { source: 'textview', text: 'changed after click' };
      await deliver();
      assert.equal(queries.pop(), 'at  click');
      assert.deepEqual([reads, legacyReads], [1, 0]);
      const before = plainPanels;
      current = { source: 'textview', text: '' };
      await actions[action]({});
      current = { source: 'textview', text: 'stale reader text' };
      await deliver();
      assert.equal(plainPanels, before + 1);
      assert.deepEqual([reads, legacyReads], [2, 0]);
    }
    current = { image: {}, isText: true, onSelection: true, text: 'PDF text from the active pane' };
    await actions.searchNotesInWebview({});
    await deliver();
    assert.equal(queries.pop(), 'PDF text from the active pane');
    assert.equal(legacyReads, 0, 'A PDF text selection already has its own text despite the image preview');
    current = { image: {}, isText: false, text: 'image text' };
    await actions.searchNotesInWebview({});
    await deliver();
    assert.equal(queries.pop(), 'legacy selection');
    assert.equal(legacyReads, 1);
    host.KnowledgeBaseUtils.getSearchSelectionText = helper;
  }
  async function selectionBroadcast(suffix) {
    host.MNUtil.postNotification('AddonBroadcast', { message: 'mnknowledgebase?action=openSearchWebViewWithSelectionText' + suffix });
    await deliver();
  }
  reads = legacyReads = 0;
  current = { source: 'textview', text: 'from current window' };
  const before = plainPanels;
  await selectionBroadcast('&selectionText=');
  assert.equal(plainPanels, before + 1);
  await selectionBroadcast('&selectionText=false');
  assert.equal(queries.pop(), 'false');
  assert.equal(reads, 0, 'Explicit snapshots never consult the receiving window');
  await selectionBroadcast('');
  assert.equal(queries.pop(), 'from current window');
  assert.deepEqual([reads, legacyReads], [1, 0]);
  delete host.MNUtil.getCurrentSelection;
  Object.defineProperty(host.MNUtil, 'currentSelection', {
    get() { reads++; return { source: 'textview', text: 'old host' }; },
  });
  await host.self.openSearchWebViewWithSelectionText();
  assert.equal(queries.pop(), 'old host');
  assert.deepEqual([reads, legacyReads], [2, 0]);
  const count = delivered.length;
  await actions.extractProofContentAndSplitComments({ focusNotes: [{ noteId: 'card-A' }] });
  host.MNUtil.currentWindow = windowB;
  await deliver();
  assert.equal(delivered.length, count, 'a delayed proof preview must not be delivered to window B');
  host.MNUtil.currentWindow = windowA;
  await actions.extractProofContentAndSplitComments({ focusNotes: [{ noteId: 'card-A' }] });
  host.MNUtil.dbFolder = 'B';
  await deliver();
  assert.equal(delivered.length, count, 'a delayed preview must not be delivered to another database');
  console.log('Toolbar menu → MNUtils notification/parser → KnowledgeBase preserves literal search text and originating context');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
