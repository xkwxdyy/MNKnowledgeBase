'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { compare, checkReset } = require('../tools/check-ui-copy');
const read = file => fs.readFileSync(file, 'utf8');

assert.deepEqual(compare('', "this.tableItem('AI 服务来源')"), []);
assert.match(compare('', "MNUtil.showHUD('AI Source 已设置为…')")[0], /^提示/);
assert.deepEqual(compare('', "console.log('Source')"), []);
assert.match(compare('showToast(`已选 ${count} 张`)', "showToast('已选')")[0], /^阻止/);
assert.match(compare('<button aria-label="来源">', '<button aria-label="Source">')[0], /^提示/);
const usage = read('src/modules/toolbarUsageExport.js');
assert(checkReset(usage));
assert(!checkReset(usage.replace('覆盖本机旧记录', '重新统计')));
const tmp = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'mnkb-copy-'));
try {
  fs.writeFileSync(tmp + '/draft.md', 'draft');
  const result = spawnSync(process.execPath, ['tools/check-docs-hygiene.js', tmp], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /root-md.*draft.md/);
} finally {
  fs.rmSync(tmp, { recursive: true });
}

const events = read('src/web/scripts/search/app-runtime-events.js');
const noop = () => {};
const state = { config: { typeFilters: [] }, selectedCardId: 'A', currentTypeKey: 'proof',
  currentClassificationSubtype: 'sub', activePresets: new Set(['preset']),
  activeNegativePresets: new Set(['fixed']), manualExclusionInput: 'manual', userInput: 'title' };
const dom = { searchInput: { value: 'title' }, excludeInput: { value: 'manual' } };
let timer, writes = 0, toast;
const ctx = vm.createContext({ state, dom, showToast: text => { toast = text; },
  bumpSearchExecutionRevision: noop, renderPresetBar: noop, renderNegativeBar: noop,
  scheduleSearch: noop, refreshSearchFilterControls: noop, isCompactLayout: () => false,
  focusSearchInput: noop, syncClearSearchInputButton: noop, syncSearchUsageRoundFromInput: noop,
  deactivateLocalSearch: () => { state.local = false; }, refreshClassificationOptions: noop,
  renderTypeBar: noop, renderClassificationBar: noop, clearSelection: () => { state.selectedCardId = null; },
  setTimeout: fn => (timer = fn), clearTimeout: noop, handleSidebarAction: () => writes++,
  document: { body: { classList: { add: noop, toggle: noop } } } });
for (const [start, end] of [['handleSearchRecovery', 'attachEventListeners'],
  ['handleClearFilters', 'updateClearPresetsButton'], ['createSidebarConfirmState', 'attachSidebarActionListeners']]) {
  vm.runInContext(events.slice(events.indexOf('function ' + start), events.indexOf('function ' + end)), ctx);
}
ctx.handleClearPresets();
assert.equal(toast, '已取消选中的搜索预设');
assert.equal(state.activePresets.size, 0);
assert.equal(state.activeNegativePresets.size, 1);
assert.equal(state.manualExclusionInput, 'manual');
state.activePresets.add('preset');
ctx.handleClearNegatives();
assert.equal(state.activePresets.size, 1);
assert.equal(state.activeNegativePresets.size, 0);
assert.equal(dom.excludeInput.value, '');
assert.equal(state.currentTypeKey, 'proof');
state.local = true;
ctx.handleSearchRecovery({ currentTarget: { dataset: { searchRecovery: 'filters' } } });
assert.equal(state.activePresets.size, 0);
assert.equal(state.currentTypeKey, 'all');
assert.equal(state.currentClassificationSubtype, 'all');
assert.equal(state.userInput, 'title');
assert.equal(state.selectedCardId, 'A');
assert(state.local);

const btn = { classList: { add: noop, remove: noop }, querySelector: noop,
  setAttribute: noop, removeAttribute: noop, addEventListener(name, fn) { this[name] = fn; } };
ctx.bindSidebarActionButton(btn, 'merge', ctx.createSidebarConfirmState());
btn.click();
timer();
btn.click();
assert.equal(writes, 0);
state.selectedCardId = 'A2';
btn.click();
assert.equal(writes, 0);
btn.click();
assert.equal(writes, 1);
ctx.handleClearFilters();
assert.equal(state.userInput, '');
assert.equal(state.selectedCardId, null);
assert(!state.local);

const book = read('src/web/scripts/book-reading-library.js');
const meta = {}, send = { classList: { contains: name => name === 'send' } };
const sectionRow = vm.runInNewContext(book.slice(book.indexOf('const labels'), book.indexOf('const selection')) +
  book.slice(book.indexOf('function sectionRow'), book.indexOf('function syncList')) + '\nsectionRow',
  { showingRemoved: false, makeSectionRow: () => ({
    querySelector: key => key === '.meta' ? meta : {}, querySelectorAll: () => [send],
  }) });
sectionRow({}, { pinCount: 3, status: 'received' }, false);
assert.match(meta.textContent, /MN Pinner 已收到章节，尚未确认导入/);
sectionRow({}, { pinCount: 3, status: 'complete', imported: 1, verifiedExisting: 2 }, false);
assert.match(meta.textContent, /已导入 · 新增 1 条 · 已存在 2 条/);
sectionRow({}, { pinCount: null }, false);
assert(send.disabled);
assert.match(meta.textContent, /清单不完整，请重新归档/);
console.log('UI copy, search actions and book delivery regression passed');
