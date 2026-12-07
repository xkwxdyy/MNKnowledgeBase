'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), crypto = require('node:crypto');
const Core = require(resolveRuntimePath('KnowledgeBasePlanCore.js'));
const source = fs.readFileSync(resolveRuntimePath('KnowledgeBasePlanEntry.js'), 'utf8');
function base32Reference(hex) {
  const bits = [...Buffer.from(hex, 'hex')].map(byte => byte.toString(2).padStart(8, '0')).join('');
  let encoded = '';
  for (let index = 0; index < bits.length; index += 5) encoded += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[parseInt(bits.slice(index, index + 5).padEnd(5, '0'), 2)];
  return encoded;
}
const snapshot = { schema: 'mnkb.organization-snapshot.v2', studySetId: 'book', complete: true, revision: 'a'.repeat(64), roots: ['A'],
  nodes: [{ id: 'A', parentId: null, children: ['B'], title: '父卡', contentDigest: 'b'.repeat(64) }, { id: 'B', parentId: 'A', children: [], title: '', contentDigest: 'c'.repeat(64) }], archive: { A: {}, B: {} } };
const plan = { schema: 'mnkb.organization-plan.v1', studySetId: 'book', requestId: 'plan-1', before: snapshot, operations: [{ op: 'rename', noteId: 'B', title: '测度空间' }] };
function fixture() {
  const files = new Map(), owner = { window: {} }; let applies = 0, previews = 0, identities = 0, failure = null, dialog = null;
  const paths = { directory: '/data/organization', snapshot: '/data/organization/snapshot.json', request: '/data/organization/request.json', result: '/data/organization/result.json' };
  const context = {
    KnowledgeBasePlanCore: Core,
    KnowledgeBasePlanRuntime: { paths: () => paths, snapshot: () => snapshot, identity: () => { identities++; return { schema: 'mnkb.organization-identity.v1', databaseFolder: '/db', studySetId: 'book' }; }, preview: () => { previews++; return { totalCards: 2 }; },
      apply: async () => { applies++; if (failure) throw Error(failure); return { status: 'complete', index: { status: 'complete' } }; }, receipt: () => null, retryIndex: () => ({ status: 'complete' }) },
    KnowledgeBaseScopedPlan: { invalidate() {}, preview() { previews++; return {}; }, describe() { return '测度空间 B'; }, async apply() { applies++; return {status:'complete',index:{status:'complete'}}; } },
    KnowledgeBaseUtils: { ensureDirectoryForFilePath: () => true },
    MNUtil: { currentWindow: owner.window, currentNotebookId: 'book', dbFolder: '/db', getNoteById: () => ({ notebookId: 'book' }),
      isfileExists: path => files.has(path), readText: path => files.get(path), writeJSON: (path, value) => { files.set(path, JSON.stringify(value)); return true; },
      string2data: value => ({ base64Encoding: () => Buffer.from(value).toString('base64') }), sha256FromBase64: value => crypto.createHash('sha256').update(Buffer.from(value, 'base64')).digest('hex'),
      importFile: async () => null, saveFile: () => {}, delay: async () => {} },
    Application: { sharedInstance: () => ({ showHUD: () => {} }) },
    UIAlertView: { showWithTitleMessageStyleCancelButtonTitleOtherButtonTitlesTapBlock: (...args) => { dialog = args; } }, module: { exports: {} },
  };
  vm.runInNewContext(source, context);
  const entry = context.module.exports;
  function request(id, extras = {}) { return { schema: 'mnkb.organization-request.v1', requestId: id, action: 'apply', plan, confirm: true, ...extras }; }
  function boundCommand(value, databaseFolder = context.MNUtil.dbFolder) {
    const digest = value => crypto.createHash('sha256').update(Core.canonical(value)).digest('hex');
    const hex = digest({ databaseFolder, requestId: value.requestId, requestHash: digest(value) });
    return 'mnkbRun' + base32Reference(hex);
  }
  function send(value) { files.set(paths.request, JSON.stringify(value)); return entry.run(owner, boundCommand(value), 'A'); }
  function sendIdentity(value) { files.set(paths.request, JSON.stringify(value)); return entry.runIdentity(owner, 'A'); }
  return { files, owner, paths, entry, context, request, send, sendIdentity, boundCommand, get applies() { return applies; }, get previews() { return previews; }, get identities() { return identities; }, get dialog() { return dialog; }, fail: value => { failure = value; } };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
(async function () {
  {
    const f = fixture(), urls = [];
    const panel = { view: { hidden: true }, webViewLoaded: false,
      webView: { loading: false, loadRequest(url) { urls.push(new URL(url)); this.loading = true; } },
      canReplaceCommentSurface: async () => true, show() { this.view.hidden = false; },
      updateBookReadingPanel() {} };
    f.context.KnowledgeBaseUtils.checkCommentWebViewController = () => {};
    f.context.KnowledgeBaseUtils.commentWebViewController = panel;
    f.context.KnowledgeBaseChapterPrep = { loadBookReadingLibrary() {} };
    f.context.KnowledgeBaseConfig = { mainPath: '/addon root/#顺读' };
    f.context.NSURL = { URLWithString: url => url };
    f.context.NSURLRequest = { requestWithURL: url => url };
    f.files.set('/addon root/#顺读/book-reading-library.html', 'runtime page');
    const open = () => f.entry.openBookReadingLibrary(f.owner);
    let allowReplacement;
    panel.canReplaceCommentSurface = () => new Promise(resolve => { allowReplacement = resolve; });
    const interrupted = open();
    f.entry.dismissBookReadingLibrary(f.owner, 'book');
    allowReplacement(true);
    assert.equal(await interrupted, null, 'A closed notebook cannot be resurrected by a late replacement decision');
    assert.equal(urls.length, 0);
    const superseded = open();
    const allowOldRequest = allowReplacement;
    const latest = open();
    allowReplacement(true);
    assert.equal(await latest, true);
    allowOldRequest(true);
    assert.equal(await superseded, null);
    panel.canReplaceCommentSurface = async () => true;
    assert.equal(await open(), true);
    const original = panel.bookReadingContext;
    assert.equal(decodeURIComponent(urls[0].pathname), '/addon root/#顺读/book-reading-library.html');
    assert.equal(urls[0].searchParams.get('session'), original.id);
    const secondWindow = { window: {} };
    f.context.MNUtil.currentWindow = secondWindow.window;
    let mounts = 0;
    f.context.KnowledgeBaseUtils.checkCommentWebViewController = () => { mounts++; };
    panel.canReplaceCommentSurface = async () => false;
    assert.equal(await f.entry.openBookReadingLibrary(secondWindow), null);
    assert.equal(mounts, 0, 'A refused replacement must leave the draft mounted in its original window');
    assert.equal(panel.bookReadingContext, original);
    assert.equal(urls.length, 1);
    f.context.MNUtil.currentWindow = f.owner.window;
    panel.canReplaceCommentSurface = async () => true;
    panel.miniMode = true;
    panel.fromMinimode = function () { this.miniMode = false; };
    assert.equal(await open(), true);
    assert.equal(panel.miniMode, false);
    assert.equal(urls.length, 1, 'Reopening a loading page in the same scope does not start a second load');
    f.context.MNUtil.currentNotebookId = 'other';
    panel.webViewLoaded = true;
    assert.equal(await open(), true);
    assert.notEqual(panel.bookReadingContext.id, original.id);
    f.entry.dismissBookReadingLibrary(f.owner, 'book');
    f.entry.dismissBookReadingLibrary({ window: {} }, 'other');
    assert.equal(panel.view.hidden, false, 'Stale close events preserve the active surface');
    f.entry.dismissBookReadingLibrary(f.owner, 'other');
    assert.equal(panel.view.hidden, true);
    assert.equal(panel.bookReadingContext, null);
    assert.equal(await open(), true);
    assert.equal(urls.length, 3);
    let refreshed = 0;
    const otherOwner = { window: {} };
    panel.updateBookReadingPanel = async () => { refreshed++; };
    panel.bookReadingImports = new Map([['/db', { owner: otherOwner }]]);
    f.entry.dismissBookReadingLibrary(otherOwner, null, true);
    assert.equal(refreshed, 1, 'Disconnect unlocks the visible panel even when the picker never returns');
    assert.equal(panel.view.hidden, false);
    panel.webView.loadRequest = () => { throw Error('load failure'); };
    panel.view.hidden = true;
    assert.equal(await open(), null);
    assert.equal(panel.bookReadingContext, null);
    assert.equal(panel.view.hidden, true);
  }
  const codecVectors = [
    ['00'.repeat(32), 'A'.repeat(52)],
    ['ff'.repeat(32), '7'.repeat(51) + 'Q'],
    [Buffer.from(Array.from({ length: 32 }, (_, index) => index)).toString('hex'), 'AAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPQ'],
    ...Array.from({ length: 16 }, (_, index) => { const hex = crypto.createHash('sha256').update('command-vector-' + index).digest('hex'); return [hex, base32Reference(hex)]; })
  ];
  for (const [hex, expected] of codecVectors) {
    const f = fixture(), request = f.request('codec-vector');
    f.context.KnowledgeBasePlanDigest = { sha256: () => hex };
    f.files.set(f.paths.request, JSON.stringify(request));
    const command = f.entry.commands(f.owner, 'A').find(row => row.id.startsWith('mnkbRun')).id;
    assert.equal(command, 'mnkbRun' + expected); assert.equal(command.length, 59);
    assert.match(command, /^[A-Za-z0-9_]{1,64}$/);
    const bits = [...command.slice(7)].map(character => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(character).toString(2).padStart(5, '0')).join('').slice(0, 256);
    assert.equal(Buffer.from(Array.from({ length: 32 }, (_, index) => parseInt(bits.slice(index * 8, index * 8 + 8), 2))).toString('hex'), hex, 'the command retains all256 digest bits');
    const files = [...f.files];
    for (const invalid of [command + '=', command.slice(0, -1), 'mnkbOrganizationRun-' + hex, command.toLowerCase()]) assert.equal(f.entry.run(f.owner, invalid, 'A'), false);
    assert.deepEqual([...f.files], files); assert.equal(f.applies, 0);
  }
  {
    const f = fixture(), request = { schema: 'mnkb.organization-request.v1', requestId: 'identity-only', action: 'identity' };
    f.context.KnowledgeBasePlanRuntime.snapshot = () => { throw Error('structural-snapshot-unavailable'); };
    assert.equal(f.sendIdentity(request), true); await flush();
    const result = JSON.parse(f.files.get(f.entry.resultPath(request.requestId)));
    assert.equal(result.state, 'complete'); assert.equal(result.action, 'identity');
    assert.equal(result.requestHash, crypto.createHash('sha256').update(Core.canonical(request)).digest('hex'));
    assert.deepEqual(result.result, { schema: 'mnkb.organization-identity.v1', databaseFolder: '/db', studySetId: 'book' });
    assert.equal(f.identities, 1); assert.equal(f.applies, 0); assert.equal(f.previews, 0); assert.equal(f.files.has(f.paths.snapshot), false);
    for (const extra of [{ confirm: true }, { receiptId: 'other' }, { plan }, { path: '/other' }]) assert.throws(() => f.entry.validateRequest({ ...request, ...extra }), /fields/);
  }
  for (const wrong of [
    { schema: 'mnkb.organization-identity.v1', databaseFolder: '/other', studySetId: 'book' },
    { schema: 'mnkb.organization-identity.v1', databaseFolder: '/db', studySetId: 'other' },
    { schema: 'mnkb.organization-identity.v1', databaseFolder: 'relative', studySetId: 'book' },
    { schema: 'mnkb.organization-identity.v1', databaseFolder: '/db', studySetId: 'book', extra: true },
    { schema: 'unexpected', databaseFolder: '/db', studySetId: 'book' }
  ]) {
    const f = fixture(); f.context.KnowledgeBasePlanRuntime.identity = () => wrong;
    const request = { schema: 'mnkb.organization-request.v1', requestId: 'invalid-identity', action: 'identity' };
    assert.equal(f.sendIdentity(request), true); await flush();
    assert.equal(JSON.parse(f.files.get(f.entry.resultPath(request.requestId))).state, 'failed');
    assert.equal(f.applies, 0); assert.equal(f.previews, 0);
  }
  for (const action of ['preview', 'apply']) {
    const old = fixture(), legacyPlan = JSON.parse(JSON.stringify(plan)); legacyPlan.before.schema = 'mnkb.organization-snapshot.v1';
    assert.throws(() => old.entry.validateRequest({ schema: 'mnkb.organization-request.v1', requestId: 'legacy-' + action, action, plan: legacyPlan, ...(action === 'apply' ? { confirm: true } : {}) }), /snapshot-v1-read-only/);
    assert.equal(old.applies, 0); assert.equal(old.previews, 0); assert.equal(old.files.size, 0);
  }
  {
    const f = fixture(), stale = f.request('unexecuted-other-database-plan');
    f.files.set(f.paths.request, JSON.stringify(stale)); const original = [...f.files];
    assert.equal(f.entry.runIdentity(f.owner, 'A'), false); await flush();
    assert.equal(f.applies, 0); assert.equal(f.previews, 0); assert.equal(f.identities, 0);
    assert.deepEqual([...f.files], original, 'the readonly identity selector must not dispatch or journal another database\'s stale writable request');
    const identity = { schema: 'mnkb.organization-request.v1', requestId: 'wrong-selector', action: 'identity' };
    f.files.set(f.paths.request, JSON.stringify(identity)); const before = [...f.files];
    assert.equal(f.entry.run(f.owner, 'mnkbOrganizationRun', 'A'), false); await flush();
    assert.deepEqual([...f.files], before); assert.equal(f.identities, 0);
  }
  for (const changed of ['request-id', 'request-body', 'database']) {
    const f = fixture(), wanted = f.request('bound-request'), command = f.boundCommand(wanted), candidate = JSON.parse(JSON.stringify(wanted));
    if (changed === 'request-id') candidate.requestId = 'stale-other-request';
    if (changed === 'request-body') candidate.plan.operations[0].title = 'unrequested changed title';
    if (changed === 'database') f.context.MNUtil.dbFolder = '/other';
    f.files.set(f.paths.request, JSON.stringify(candidate)); const original = [...f.files];
    assert.equal(f.entry.run(f.owner, command, 'A'), false); await flush();
    assert.equal(f.applies, 0); assert.equal(f.previews, 0); assert.deepEqual([...f.files], original, changed);
    assert.ok(!f.entry.commands(f.owner, 'A').some(row => row.id === command));
  }
  for (const changed of ['database', 'study', 'window', 'directory']) {
    const f = fixture(); assert.equal(f.send(f.request('scope-change-' + changed)), true);
    if (changed === 'database') f.context.MNUtil.dbFolder = '/other';
    if (changed === 'study') f.context.MNUtil.currentNotebookId = 'other';
    if (changed === 'window') f.context.MNUtil.currentWindow = {};
    if (changed === 'directory') f.context.KnowledgeBasePlanRuntime.paths = () => ({ directory: '/foreign', request: '/foreign/request.json', result: '/foreign/result.json' });
    await flush(); assert.equal(f.applies, 0); assert.equal(f.previews, 0);
    const result = JSON.parse(f.files.get(f.paths.directory + '/results/scope-change-' + changed + '.json'));
    assert.equal(result.state, 'failed');
    assert.ok([...f.files.keys()].every(path => path.startsWith(f.paths.directory + '/')), 'failure results stay bound to the accepted directory');
  }
  const f = fixture(); assert.equal(f.entry.commands(f.owner, 'A').length, 2);
  assert.equal(f.entry.commands(f.owner, 'A').filter(command => command.id === 'mnkbOrganizationIdentity').length, 1);
  f.files.set(f.paths.request, JSON.stringify(f.request('offered-bound-command')));
  assert.equal(f.entry.commands(f.owner, 'A').length, 3);
  assert.ok(f.entry.commands(f.owner, 'A').some(command => command.id === f.boundCommand(f.request('offered-bound-command'))));
  assert.equal(f.entry.run(f.owner, 'mnkbOrganizationRun', 'A'), false);
  const shared = JSON.parse(JSON.stringify(plan)); shared.operations = [{ op: 'rename', noteId: 'A', title: '来源新标题' }];
  shared.before.archive.B.reference = { isReference: true, resolvedSourceNoteId: 'A' };
  assert.match(f.entry.describe(Core.prepare(shared)), /同步引用显示：B → "来源新标题"/);
  assert.throws(() => f.entry.parseJSON('{"op":"rename","\\u006fp":"move"}'), /duplicate-json-field/);
  assert.deepEqual(JSON.parse(JSON.stringify(f.entry.parseJSON('{"text":"a,b:{x}","rows":[{"op":1},{"op":2}]}'))), { text: 'a,b:{x}', rows: [{ op: 1 }, { op: 2 }] });
  assert.equal(f.entry.run(f.owner, 'mnkbOrganizationExport', 'A'), true);
  assert.deepEqual(JSON.parse(f.files.get(f.paths.snapshot)), snapshot);
  assert.equal(JSON.parse(f.files.get(f.paths.directory + '/export-status.json')).digestBackend, 'legacy-mnutils');
  const backendExport = fixture(); backendExport.context.KnowledgeBasePlanDigest = { backendName: 'test-local-backend' };
  assert.equal(backendExport.entry.run(backendExport.owner, 'mnkbOrganizationExport', 'A'), true);
  assert.equal(JSON.parse(backendExport.files.get(backendExport.paths.directory + '/export-status.json')).digestBackend, 'test-local-backend');
  assert.deepEqual(JSON.parse(backendExport.files.get(backendExport.paths.snapshot)), snapshot);
  Object.defineProperty(backendExport.context.KnowledgeBasePlanDigest, 'backendName', { get() { throw Error('diagnostic-only'); } });
  assert.equal(backendExport.entry.run(backendExport.owner, 'mnkbOrganizationExport', 'A'), true);
  assert.equal(JSON.parse(backendExport.files.get(backendExport.paths.directory + '/export-status.json')).digestBackend, 'unavailable');
  const badExport = fixture(); badExport.context.KnowledgeBasePlanRuntime.snapshot = () => { throw Error('native-inventory-unavailable'); };
  assert.equal(badExport.entry.run(badExport.owner, 'mnkbOrganizationExport', 'A'), false);
  assert.match(JSON.parse(badExport.files.get(badExport.paths.directory + '/export-status.json')).error, /native-inventory/);
  const diagnosticExport = fixture(); let diagnosticCalls = 0;
  diagnosticExport.context.KnowledgeBasePlanRuntime.snapshot = () => { throw Error('parent-missing-or-inconsistent'); };
  diagnosticExport.context.KnowledgeBasePlanRuntime.diagnoseStructure = (owner, expectedStudySetId) => {
    diagnosticCalls++; assert.equal(owner, diagnosticExport.owner); assert.equal(expectedStudySetId, 'book');
    return { schema: 'mnkb.organization-structure-diagnostic.v1', studySetId: 'book', validated: false, records: [{ id: 'A', parentId: 'missing' }] };
  };
  assert.equal(diagnosticExport.entry.run(diagnosticExport.owner, 'mnkbOrganizationExport', 'A'), false);
  const failedDiagnostic = JSON.parse(diagnosticExport.files.get(diagnosticExport.paths.directory + '/export-status.json'));
  assert.equal(failedDiagnostic.state, 'failed'); assert.equal(failedDiagnostic.error, 'parent-missing-or-inconsistent');
  assert.equal(failedDiagnostic.structureDiagnostic.validated, false); assert.equal(diagnosticCalls, 1);
  assert.equal(diagnosticExport.files.has(diagnosticExport.paths.snapshot), false);
  diagnosticExport.context.KnowledgeBasePlanRuntime.diagnoseStructure = () => { throw Error('diagnostic-context-changed'); };
  assert.equal(diagnosticExport.entry.run(diagnosticExport.owner, 'mnkbOrganizationExport', 'A'), false);
  const diagnosticFailure = JSON.parse(diagnosticExport.files.get(diagnosticExport.paths.directory + '/export-status.json'));
  assert.equal(diagnosticFailure.error, 'parent-missing-or-inconsistent'); assert.equal(diagnosticFailure.structureDiagnosticError, 'diagnostic-context-changed');
  assert.equal(diagnosticFailure.structureDiagnostic, undefined);
  for (const invalidDiagnostic of [
    { schema: 'mnkb.organization-structure-diagnostic.v1', studySetId: 'other', validated: false },
    { schema: 'mnkb.organization-structure-diagnostic.v1', studySetId: 'book', validated: true }
  ]) {
    diagnosticExport.context.KnowledgeBasePlanRuntime.diagnoseStructure = () => invalidDiagnostic;
    assert.equal(diagnosticExport.entry.run(diagnosticExport.owner, 'mnkbOrganizationExport', 'A'), false);
    const invalidResult = JSON.parse(diagnosticExport.files.get(diagnosticExport.paths.directory + '/export-status.json'));
    assert.equal(invalidResult.state, 'failed'); assert.equal(invalidResult.error, 'parent-missing-or-inconsistent');
    assert.match(invalidResult.structureDiagnosticError, /invalid-structure-diagnostic/); assert.equal(invalidResult.structureDiagnostic, undefined);
  }
  assert.equal(f.send(f.request('transport-1')), true); assert.equal(f.applies, 0);
  await flush(); assert.equal(f.applies, 1);
  const path = f.entry.resultPath('transport-1'), done = f.files.get(path);
  assert.equal(JSON.parse(done).state, 'complete');
  assert.equal(f.send(f.request('transport-1')), true); await flush(); assert.equal(f.applies, 1);
  assert.equal(f.send(f.request('transport-1', { recoverySnapshotId: 'different' })), false);
  assert.equal(f.files.get(path), done); assert.equal(f.applies, 1);
  assert.equal(f.send(f.request('no-confirm', { confirm: false })), false);
  assert.match(JSON.parse(f.files.get(f.entry.resultPath('no-confirm'))).error, /confirmation/);
  assert.equal(f.send(f.request('unknown-key', { code: 'never-executed' })), false);
  assert.equal(JSON.parse(f.files.get(f.entry.resultPath('unknown-key'))).state, 'failed');
  const stale = fixture(); stale.fail('organization-stale-plan'); stale.send(stale.request('stale')); await flush();
  assert.equal(JSON.parse(stale.files.get(stale.entry.resultPath('stale'))).state, 'failed');
  const failedStorage = fixture(); failedStorage.context.MNUtil.writeJSON = () => false;
  assert.equal(failedStorage.send(failedStorage.request('no-storage')), false); await flush(); assert.equal(failedStorage.applies, 0);
  const other = fixture(); other.context.MNUtil.currentWindow = {};
  assert.equal(other.entry.commands(other.owner, 'A').length, 0); assert.equal(other.entry.run(other.owner, 'mnkbOrganizationExport', 'A'), false);
  assert.equal(other.files.has(other.paths.snapshot), false);
  const menu = fixture(); await menu.entry.importPlan(menu.owner); assert.equal(menu.previews, 0);
  menu.files.set('/import.json', JSON.stringify({schema:'mnkb.scoped-plan.v1'})); menu.context.MNUtil.importFile = async () => '/import.json';
  await menu.entry.importPlan(menu.owner); await flush(); assert.equal(menu.previews, 1); assert.equal(menu.applies, 0);
  assert.equal(menu.owner._mnkbScopedDialog, null, 'a preview must not remain rooted on the owner after a host cancellation without callback');
  assert.match(menu.dialog[1], /测度空间/); assert.match(menu.dialog[1], /B/);
  menu.dialog[5](null, 0); await flush(); assert.equal(menu.applies, 0);
  menu.dialog[5](null, 1); await flush(); assert.equal(menu.applies, 0);
  await menu.entry.importPlan(menu.owner); await flush(); menu.dialog[5](null, 1); await flush(); assert.equal(menu.applies, 1);
  const picker = fixture(); let resolveSelection; picker.context.MNUtil.importFile = () => new Promise(resolve => { resolveSelection = resolve; });
  await picker.entry.importPlan(picker.owner); assert.equal(picker.previews, 0);
  picker.entry.cancelPending(picker.owner); picker.files.set('/late.json', JSON.stringify({schema:'mnkb.scoped-plan.v1'}));
  resolveSelection('/late.json'); await flush(); assert.equal(picker.previews, 0); assert.equal(picker.applies, 0);
  const paused = fixture(); paused.context.KnowledgeBasePlanRuntime.snapshot = () => { throw Error('must-not-export'); };
  await paused.entry.shareSnapshot(paused.owner); assert.equal(paused.files.has(paused.paths.snapshot), false);
  await menu.entry.importPlan(menu.owner); await flush();
  let staleNotice = ''; menu.context.Application.sharedInstance = () => ({showHUD: message => {staleNotice = message;}});
  menu.entry.cancelPending(menu.owner); menu.dialog[5](null, 1); await flush(); assert.equal(menu.applies, 1);
  assert.match(staleNotice, /预览已失效/);
  menu.context.KnowledgeBaseScopedPlan.apply=async()=>({status:'complete',refreshError:'view-failed',index:{status:'failed',error:'index-failed'}});
  await menu.entry.importPlan(menu.owner);await flush();menu.dialog[5](null,1);await flush();
  assert.match(staleNotice,/卡片整理已完成.*view-failed.*index-failed/);
  const recovery = fixture(); let captures = 0, reconciles = 0;
  recovery.context.KnowledgeBasePlanIndexRecovery = {
    capture(owner, id, hash) { captures++; return { status: 'complete', requestId: id, bindingHash: hash }; },
    async reconcile(owner, id, hash, ids) { reconciles++; return { status: 'complete', requestId: id, bindingHash: hash, ids }; }
  };
  const capture = { schema: 'mnkb.organization-request.v1', requestId: 'capture-transport', action: 'indexCapture', receiptId: 'workflow', bindingHash: 'a'.repeat(64) };
  assert.equal(recovery.send(capture), true); await flush(); assert.equal(captures, 1);
  const reconcile = { ...capture, requestId: 'index-transport', action: 'indexReconcile', creationReceiptIds: ['create-0'], confirm: true };
  assert.equal(recovery.send(reconcile), true); await flush(); assert.equal(reconciles, 1);
  assert.throws(() => recovery.entry.validateRequest({ ...reconcile, confirm: false }), /confirmation/);
  assert.throws(() => recovery.entry.validateRequest({ ...reconcile, creationReceiptIds: ['create-0', 'create-0'] }), /receipt-ids/);
  assert.throws(() => recovery.entry.validateRequest({ ...capture, bindingHash: 'bad' }), /binding/);
  assert.throws(() => recovery.entry.validateRequest({ ...capture, path: '/arbitrary' }), /fields/);
  const legacyDigest = fixture(), localDigest = fixture();
  const wasmDigest = require(resolveRuntimePath('KnowledgeBasePlanDigest.js'));
  assert.equal(await wasmDigest.ready(), true);
  assert.equal(wasmDigest.backendName, 'hash-wasm@4.12.0');
  localDigest.context.KnowledgeBasePlanDigest = wasmDigest;
  localDigest.context.MNUtil.string2data = localDigest.context.MNUtil.sha256FromBase64 = () => { throw Error('legacy-digest-must-not-run'); };
  const digestRequest = localDigest.request('local-digest');
  assert.equal(legacyDigest.send(digestRequest), true); await flush();
  assert.equal(localDigest.send(digestRequest), true); await flush();
  const digestPath = localDigest.entry.resultPath('local-digest');
  assert.equal(localDigest.files.get(digestPath), legacyDigest.files.get(digestPath));
  assert.equal(JSON.parse(localDigest.files.get(digestPath)).requestHash, crypto.createHash('sha256').update(Core.canonical(digestRequest)).digest('hex'));
  assert.equal(localDigest.applies, 1);
  assert.equal(localDigest.send(digestRequest), true); await flush(); assert.equal(localDigest.applies, 1);
  assert.equal(localDigest.files.get(digestPath), legacyDigest.files.get(digestPath));
  const invalidDigest = fixture(); invalidDigest.context.KnowledgeBasePlanDigest = { sha256() { throw Error('local-digest-unavailable'); } };
  assert.equal(invalidDigest.send(invalidDigest.request('invalid-digest')), false); await flush();
  assert.equal(invalidDigest.applies, 0); assert.equal(invalidDigest.previews, 0);
  console.log('Permanent plan entry: correlation, cancellation, failure, replay and menu confirmation passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
