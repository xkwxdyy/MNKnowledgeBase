const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const controllerSource = fs.readFileSync(resolveRuntimePath('knowledgebaseWebController.js'), 'utf8');
const uiSource = fs.readFileSync(resolveRuntimePath('scripts/search/app-ui.js'), 'utf8');
const eventSource = fs.readFileSync(resolveRuntimePath('scripts/search/app-runtime-events.js'), 'utf8');
const interactionSource = fs.readFileSync(resolveRuntimePath('scripts/search/app-ui-interactions.js'), 'utf8');

function nativeHarness() {
  const notes = new Map(), wrappers = new Map(), dispatches = [], errors = [], links = [], refreshed = [], receipts = [];
  let undoCount = 0;
  let focused = null;
  const context = { console, Set, Map, Date, Number, String, Promise, global: {}, window: { completeSidebarAction: payload => receipts.push(payload) },
    knowledgebaseWebController: function() {},
    MNNote: {
      new(value) {
        const id = typeof value === 'string' ? value : value && value.noteId;
        if (wrappers.has(id)) return wrappers.get(id);
        const raw = notes.get(id); if (!raw) return null;
        const wrapper = { note: raw, get noteId() { return this.note.noteId; },
          get title() { return this.note.noteTitle; },
          get noteTitle() { return this.note.noteTitle; }, get groupNoteId() { return this.note.groupNoteId; },
          appendNoteLink(note, type) { links.push({ receiver: this.noteId, argument: note.noteId, type }); } };
        wrappers.set(id, wrapper); return wrapper;
      },
      getFocusNote: () => focused,
    },
    MNUtil: { getNoteById: id => notes.get(id), showHUD: message => errors.push(message), copyJSON() {} },
    KnowledgeBaseUtils: { log() {}, emitRuntimeLog() {}, addErrorLog() {} },
    KnowledgeBaseTemplate: { getNoteType: () => '命题', removeDuplicateLinksInLastField() {}, getNoteIndexInAnotherNote(to, from) {
      return links.findIndex(link => (link.receiver === from.noteId && link.argument === to.noteId && link.type !== 'From')
        || (link.receiver === to.noteId && link.argument === from.noteId && ['From', 'Both'].includes(link.type)));
    } },
    KnowledgeBaseConfig: { config: { autoCloseMode: false } },
    runUndoGroupingWithoutGlobalDBRefresh(fn) { undoCount++; fn(); },
    async refreshSearchMutationNotes(notes) { refreshed.push(...notes.map(note => note.noteId)); return { durationMs: 0 }; },
    focusInMindMapSafely() {},
  };
  vm.createContext(context);
  const helpers = controllerSource.slice(controllerSource.indexOf('function normalizeNoteIdValue('),
    controllerSource.indexOf('/**\n * 将 URL 传入的 indexArr'));
  const start = controllerSource.indexOf('knowledgebaseWebController.prototype.executeAction = ');
  let execute = controllerSource.slice(start, controllerSource.indexOf('\n}\n', start) + 3);
  const dispatchStart = execute.indexOf('    switch (action) {');
  const dispatchEnd = execute.indexOf('\n    if (\n      success === true', dispatchStart);
  assert.ok(dispatchStart > 0 && dispatchEnd > dispatchStart);
  // Keep production identity resolution, request gating, receipts and cleanup. Native writes are an adapter.
  const linkStart = controllerSource.indexOf("      case 'linkSearchCardToCurrentMNSelection':");
  const linkEnd = controllerSource.indexOf("      case 'moveFocusNoteToTargetNoteAsChild':", linkStart);
  const linkCase = controllerSource.slice(linkStart, linkEnd);
  const lookupStart = controllerSource.indexOf('      case "lookupSearchCardById":');
  const lookupEnd = controllerSource.indexOf("      case 'getDescendantCardIds':", lookupStart);
  const lookupCase = controllerSource.slice(lookupStart, lookupEnd);
  execute = execute.slice(0, dispatchStart) + `
    if (['linkSearchCardToCurrentMNSelection', 'bidirectionalLinkFromeFocusNoteToTargetNote', 'lookupSearchCardById'].includes(action)) {
      switch (action) { ${linkCase} ${lookupCase} }
    }
    else { await this.testDispatch({ action, targetNote, focusNote }); success = true; }
` + execute.slice(dispatchEnd);
  const verifyStart = controllerSource.indexOf('function assertSearchLinkWritten(');
  const verifyEnd = controllerSource.indexOf('\nasync function refreshSearchMutationNotes', verifyStart);
  vm.runInContext(helpers + '\n' + controllerSource.slice(verifyStart, verifyEnd) + '\n' + execute, context);
  const controller = new context.knowledgebaseWebController();
  controller.searchFocusNoteId = 'SOURCE';
  controller.shouldAutoCloseAfterAction = () => false;
  controller.runJavaScript = async script => vm.runInContext(script, context);
  controller.removeMissingSearchCardIndex = async () => {};
  controller.testDispatch = async payload => dispatches.push(payload);
  function add(id) { notes.set(id, { noteId: id, noteTitle: id }); return context.MNNote.new(id); }
  const source = add('SOURCE'), target = add('TARGET'), other = add('OTHER'); focused = source;
  return { context, controller, notes, dispatches, errors, source, target, other, links, refreshed, receipts, get undoCount() { return undoCount; },
    focus(note) { focused = note; },
    run(action, params = {}) { return controller.executeAction({ host: action, params: { id: 'TARGET', ...params } }); } };
}

function frontendHarness() {
  const timers = new Map(), requests = [], feedback = [], listeners = new Map(); let sequence = 0;
  const context = { console, Date, Math, Set, WeakMap, Map, Object, window: {},
    state: { selectedCardId: 'TARGET', mergeOptions: { keepOnlyExcerpt: true }, moveOptions: {}, templateOptions: {} },
    setTimeout(fn) { timers.set(++sequence, fn); return sequence; }, clearTimeout(id) { timers.delete(id); },
    setLastActionFeedback: (...args) => feedback.push(args), showToast() {},
    postBridge(action, params) { requests.push({ action, params }); return true; },
    withSearchUsageParams: (params, id, tier) => ({ ...params, usageTier: tier }),
    SEARCH_USAGE_TIER_POINTS: { link: 1 },
  };
  context.window.addEventListener = (event, fn) => listeners.set(`window:${event}`, fn);
  vm.createContext(context); vm.runInContext(uiSource, context); vm.runInContext(eventSource, context); vm.runInContext(interactionSource, context);
  function button() {
    const listeners = {}, attributes = {}, title = { textContent: 'Execute' }, subtitle = { textContent: 'Options' };
    const btn = { disabled: false, classList: { add() {}, remove() {} },
      querySelector: selector => selector.includes('title') ? title : subtitle,
      setAttribute: (key, value) => { attributes[key] = value; }, removeAttribute: key => { delete attributes[key]; },
      addEventListener(type, callback) { (listeners[type] ||= []).push(callback); },
      emit(type, overrides = {}) { const event = { type, preventDefault() { this.defaultPrevented = true; }, ...overrides };
        (listeners[type] || []).forEach(callback => callback(event)); return event; } };
    return btn;
  }
  context.document = { hidden: false, body: { classList: { toggle() {}, add() {}, remove() {} } },
    addEventListener: (event, fn) => listeners.set(`document:${event}`, fn) };
  return { context, timers, requests, feedback, button, listeners };
}

(async () => {
  {
    const h = nativeHarness();
    const replies = [];
    h.context.window.MNKB = { completeSearchCardLookup: reply => replies.push(JSON.parse(JSON.stringify(reply))) };
    h.controller.removeMissingSearchCardIndex = () => assert.fail('a lookup must not edit the index');
    const autoCloseActions = controllerSource.slice(controllerSource.indexOf('const KB_PREVENT_AUTO_CLOSE_ACTIONS'), controllerSource.indexOf('const KB_COMMENT_MUTATION_ACTIONS'));
    const autoCloseStart = controllerSource.indexOf('knowledgebaseWebController.prototype.shouldAutoCloseAfterAction =');
    const autoCloseEnd = controllerSource.indexOf('knowledgebaseWebController.prototype.autoCloseAfterAction =', autoCloseStart);
    vm.runInContext(autoCloseActions + controllerSource.slice(autoCloseStart, autoCloseEnd), h.context);
    delete h.controller.shouldAutoCloseAfterAction;
    h.controller.currentHTMLType = 'search';
    h.controller.autoCloseMode = true;
    h.controller.autoCloseAfterAction = () => assert.fail('a lookup must keep the search panel open');
    await h.controller.executeAction({ host: 'lookupSearchCardById', params: { noteId: 'target', requestId: '1' } }, true);
    await h.controller.executeAction({ host: 'lookupSearchCardById', params: { noteId: 'TARGE', requestId: '2' } }, true);
    assert.deepEqual(replies, [
      { requestId: '1', card: { id: 'TARGET', title: 'TARGET', type: '命题' } },
      { requestId: '2', card: null },
    ]);
    assert.deepEqual(h.errors, []);
    assert.equal(h.undoCount, 0);
  }
  {
    const h = nativeHarness(); h.source.appendNoteLink = () => {};
    await h.run('bidirectionalLinkFromeFocusNoteToTargetNote', { sidebarRequestId: 'silent-link', sidebarSection: 'merge' });
    assert.equal(h.receipts.at(-1).success, false);
    assert.equal(h.receipts.at(-1).uncertain, true, 'a swallowed native link failure must keep the page mutation gate locked');
    assert.equal(h.refreshed.length, 0);
  }
  {
    const h = nativeHarness(); h.focus(h.other);
    await h.run('linkSearchCardToCurrentMNSelection', { focusNoteId: 'SOURCE' });
    assert.deepEqual(h.links, [{ receiver: 'TARGET', argument: 'OTHER', type: 'From' }], 'HTML → current MN selection must match Pin direction, ignoring old focus parameters');
    assert.deepEqual(h.refreshed, ['TARGET', 'OTHER']);
    assert.equal(h.undoCount, 1);
    assert.equal(h.controller.searchFocusNoteId, 'SOURCE');
  }
  for (const invalid of ['missing', 'same', 'deleted', 'merged', 'missingHTML', 'busy']) {
    const h = nativeHarness(); h.focus(h.other);
    if (invalid === 'missing') h.focus(null);
    if (invalid === 'same') h.focus(h.target);
    if (invalid === 'deleted') h.notes.delete('OTHER');
    if (invalid === 'merged') h.notes.get('OTHER').groupNoteId = 'SOURCE';
    if (invalid === 'missingHTML') h.notes.delete('TARGET');
    if (invalid === 'busy') h.controller._searchMutationInFlight = {};
    await h.run('linkSearchCardToCurrentMNSelection');
    assert.equal(h.links.length, 0, `${invalid}: single-direction linking must not write or fall back to the locked card`);
    assert.equal(h.undoCount, 0);
  }
  for (const action of ['copyMarkdownLink', 'copyNoteURL', 'pinCard', 'focusCardInMindMap', 'refreshSearchCardIndex']) {
    const h = nativeHarness(); h.focus(h.other);
    await h.run(action);
    assert.equal(h.controller.searchFocusNoteId, 'SOURCE', `${action}: browsing must not replace the locked mutation source`);
    await h.run('moveFocusNoteToTargetNoteAsChild');
    assert.equal(h.dispatches.some(call => call.action.startsWith('move')), false, 'changed native selection must still block movement');
  }
  {
    const h = nativeHarness(); h.focus(h.target); h.notes.delete('SOURCE');
    await h.run('moveFocusNoteToTargetNoteAsChild');
    assert.ok(!h.dispatches.length || !h.dispatches.at(-1).focusNote, 'a deleted locked source must not resolve from the wrapper cache');
  }
  {
    const h = nativeHarness(); h.notes.delete('TARGET');
    await h.run('moveFocusNoteToTargetNoteAsChild');
    assert.equal(h.dispatches.length, 0, 'a deleted target must not fall back to the cached wrapper');
  }
  {
    const h = nativeHarness(); h.controller.searchFocusNoteId = null;
    await h.run('moveFocusNoteToTargetNoteAsChild');
    assert.ok(!h.dispatches.length || !h.dispatches.at(-1).focusNote, 'a missing lock must not silently acquire another source');
  }
  {
    const h = nativeHarness(); h.focus(null);
    await h.run('bidirectionalLinkFromeFocusNoteToTargetNote');
    assert.deepEqual(h.links, [{ receiver: 'SOURCE', argument: 'TARGET', type: 'Both' }], 'a temporarily unavailable native focus may use the existing verified lock for linking');
    assert.equal(h.controller.searchFocusNoteId, 'SOURCE');
  }
  {
    const h = nativeHarness(); h.focus(h.target); h.notes.get('SOURCE').groupNoteId = 'OTHER';
    await h.run('moveFocusNoteToTargetNoteAsChild');
    assert.equal(h.dispatches.length, 0, 'an already merged backing source cannot mutate again');
  }
  {
    const h = nativeHarness(); h.notes.get('TARGET').groupNoteId = 'OTHER';
    await h.run('moveFocusNoteToTargetNoteAsChild');
    assert.equal(h.dispatches.length, 0, 'an already merged backing target must not receive a structural mutation');
  }
  {
    const h = nativeHarness(); h.focus(h.target);
    h.notes.set('SOURCE', { noteId: 'SOURCE', noteTitle: 'Fresh source body' });
    await h.run('moveFocusNoteToTargetNoteAsChild');
    assert.equal(h.dispatches[0].focusNote.noteTitle, 'Fresh source body', 'the mutation wrapper must use the current native record');
  }
  {
    const h = nativeHarness(); let finish;
    h.controller.testDispatch = async payload => { h.dispatches.push(payload); await new Promise(resolve => { finish = resolve; }); };
    const first = h.run('addTemplateToTargetNoteAndMoveFocusNoteAsChild', { sidebarRequestId: 'first', sidebarSection: 'template' });
    await Promise.resolve();
    await h.run('mergeDuplicateKnowledgeNoteToTargetNote', { sidebarRequestId: 'second', sidebarSection: 'merge' });
    assert.equal(h.dispatches.length, 1, 'different request IDs and sections must not write concurrently');
    finish(); await first;
    assert.equal(h.controller._searchMutationInFlight, null, 'the request token must release after completion');
  }
  {
    const h = frontendHarness();
    assert.equal(h.context.postTrackedSidebarAction('merge', 'merge', { id: 'TARGET' }, 'Merge'), true);
    assert.equal(h.context.postTrackedSidebarAction('move', 'move', { id: 'TARGET' }, 'Move'), false);
    assert.equal(h.requests.length, 1, 'a pending merge must block other mutation sections');
    [...h.timers.values()].forEach(fn => fn());
    assert.equal(h.context.postTrackedSidebarAction('move', 'move', { id: 'TARGET' }, 'Move'), false, 'unknown completion must remain blocked');
    const pending = h.requests[0];
    assert.equal(h.context.completeSidebarAction({ section: 'merge', action: 'merge', requestId: pending.params.sidebarRequestId, success: true }), true);
    assert.equal(h.context.postTrackedSidebarAction('move', 'move', { id: 'TARGET' }, 'Move'), true, 'a matching confirmed receipt releases the gate');
  }
  {
    const h = frontendHarness(); h.context.window.__MNKBOrganizationMutationPending = true;
    assert.equal(h.context.postTrackedSidebarAction('merge', 'merge', { id: 'TARGET' }, 'Merge'), false);
    assert.equal(h.requests.length, 0, 'semantic organization must share the frontend mutation gate');
  }
  {
    const h = frontendHarness();
    h.context.postTrackedSidebarAction('merge', 'merge', { id: 'TARGET' }, 'Merge');
    const pending = h.requests[0];
    assert.equal(h.context.completeSidebarAction({ section: 'merge', action: 'merge', requestId: pending.params.sidebarRequestId,
      success: false, uncertain: true, message: 'Native undo required' }), true);
    assert.equal(h.context.postTrackedSidebarAction('move', 'move', { id: 'TARGET' }, 'Move'), false,
      'a partial native mutation must not unlock another action');
    h.context.handleAddTemplateCardAction('TARGET');
    assert.equal(h.requests.length, 1, 'the card template button must respect the same unknown-result gate');
  }
  for (const change of [h => { h.context.state.selectedCardId = 'OTHER'; }, h => { h.context.state.mergeOptions.keepOnlyExcerpt = false; }]) {
    const h = frontendHarness(), btn = h.button(), confirm = h.context.createSidebarConfirmState(); let performed = 0;
    h.context.handleSidebarAction = () => { performed++; };
    h.context.bindSidebarActionButton(btn, 'mergeDuplicateKnowledgeNoteToTargetNote', confirm);
    btn.emit('click'); change(h); btn.emit('click');
    assert.equal(performed, 0, 'changing the target or options must require a fresh confirmation');
    btn.emit('click'); assert.equal(performed, 1);
  }
  {
    const h = frontendHarness(), btn = h.button(), confirm = h.context.createSidebarConfirmState(); let performed = 0;
    h.context.handleSidebarAction = () => { performed++; };
    h.context.bindSidebarActionButton(btn, 'mergeDuplicateKnowledgeNoteToTargetNote', confirm);
    h.context.postTrackedSidebarAction('move', 'move', { id: 'TARGET' }, 'Move');
    btn.emit('click');
    const pending = h.requests[0];
    h.context.completeSidebarAction({ section: 'move', action: 'move', requestId: pending.params.sidebarRequestId, success: true });
    btn.emit('click'); assert.equal(performed, 0, 'confirmation cannot be armed during a previous mutation and survive its source conversion');
    btn.emit('click'); assert.equal(performed, 1);
  }
  {
    const h = frontendHarness(), btn = h.button(), confirm = h.context.createSidebarConfirmState(); let performed = 0;
    h.context.handleSidebarAction = () => { performed++; };
    h.context.bindSidebarActionButton(btn, 'mergeDuplicateKnowledgeNoteToTargetNote', confirm);
    btn.emit('click');
    const repeat = btn.emit('keydown', { key: 'Enter', repeat: true });
    assert.equal(repeat.defaultPrevented, true, 'holding Enter must not synthesize confirmation clicks');
    assert.equal(performed, 0);
  }
  for (const event of ['blur', 'pagehide', 'visibilitychange']) {
    const h = frontendHarness(), btn = h.button(); let performed = 0;
    h.context.getSidebarActionBindings = () => [{ btn, action: 'mergeDuplicateKnowledgeNoteToTargetNote' }];
    h.context.handleSidebarAction = () => { performed++; };
    h.context.attachSidebarActionListeners(); btn.emit('click');
    if (event === 'visibilitychange') h.context.document.hidden = true;
    h.listeners.get(`${event === 'visibilitychange' ? 'document' : 'window'}:${event}`)();
    btn.emit('click'); assert.equal(performed, 0, `${event}: losing page context must require a new confirmation`);
  }
  console.log('search action context safety: locked sources, fresh identities, mutation gates and confirmations passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
