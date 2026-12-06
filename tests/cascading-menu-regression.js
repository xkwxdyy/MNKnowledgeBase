'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const runtimeRoot = process.env.MNKB_TEST_ROOT || path.resolve(__dirname, '..');
const code = fs.readFileSync(path.join(runtimeRoot, 'KnowledgeBaseCascadingMenu.js'), 'utf8');
class Menu {
  constructor(width) { this.width = width; }
  static new(anchor, width) { return new this(width); }
  addItems(items) { this._panels = [{ items, width: this.width }]; }
  addSubmenuItem() {}
  _makeColumn() {}
  _layoutColumns() {}
  _closePanelsDeeperThan() {}
  _columnWidth() { return 250; }
  _selectRow(panel, index) {
    const item = panel.items[index];
    if (item.submenu) {
      this._panels.splice(this._panels.indexOf(panel) + 1);
      this._panels.push({ items: item.submenu, width: this._columnWidth(item.submenu) });
    } else this.resolve({ isCanceled: false, item });
  }
  show() { return new Promise(resolve => { this.resolve = resolve; }); }
  dismiss() { if (this.resolve) this.resolve({ isCanceled: true }); }
}
const view = { bounds: { width: 1200, height: 800 } };
const errors = [];
const ctx = vm.createContext({ console, MenuDev: Menu, MNUtil: { studyView: view, currentWindow: 'A', currentNotebookId: 'N', isMacOS: () => true } });
vm.runInContext(code, ctx);
const api = ctx.MNKnowledgeBaseCascadingMenu;
const originalSelect = Menu.prototype._selectRow;
const flush = () => new Promise(resolve => setImmediate(resolve));
(async () => {
  const owner = {}, anchor = {};
  const payload = { nested: { preserve: true } };
  let calls = [], canceled = 0, built = 0, expanded = 0;
  const leaf = { title: 'Leaf', object: { run(value) { calls.push(value); } }, selector: 'run:', param: payload, checked: true };
  const rootRows = [{ title: 'Header', selector: 'noopMenuAction:' }, { title: 'Branch', selector: 'open:' }, { title: 'Other', selector: 'other:' }];
  const options = { width: 300, children: row => row.selector === 'open:' || row.selector === 'other:' ? () => { built++; return [leaf]; } : null,
    expand() { expanded++; }, cancel() { canceled++; }, report(error) { errors.push(error); } };
  // Native callbacks exist only in the JSB registration table. The instance
  // deliberately has no same-named ordinary JavaScript method.
  const nativeInvocations = [], originalPayload = { nested: { intact: true } };
  const nativeOnly = {
    performSelectorWithObject(selector, value) { nativeInvocations.push({ selector, value, target: this }); },
    performSelector(selector) { nativeInvocations.push({ selector, target: this }); }
  };
  assert.equal(typeof nativeOnly.nativeAction, 'undefined');
  await api.dispatch({ object: nativeOnly, selector: 'nativeAction:', param: originalPayload });
  assert.equal(nativeInvocations.length, 1);
  assert.equal(nativeInvocations[0].selector, 'nativeAction:');
  assert.equal(nativeInvocations[0].target, nativeOnly);
  assert.equal(nativeInvocations[0].value, originalPayload, 'the adapter must not JSON-clone or normalize parameters');
  await api.dispatch({ object: nativeOnly, selector: 'noArgument' });
  assert.equal(nativeInvocations[1].selector, 'noArgument');
  assert.throws(() => api.dispatch({ object: {}, selector: 'unavailable:' }), /unavailable/);
  assert.throws(() => api.dispatch({ object: nativeOnly, selector: 'bad:two:' }), /Invalid/);

  let handle = api.present(owner, anchor, rootRows, options);
  assert(handle);assert.equal(built, 0, 'children are built on demand');
  const root = handle.menu._panels[0];
  handle.menu._selectRow(root, 0);assert.equal(handle.menu._panels.length, 1, 'headers cannot dismiss the menu');
  handle.menu._selectRow(root, 1);assert.equal(handle.menu._panels.length, 2);assert.equal(calls.length, 0);assert.equal(expanded, 1);
  assert.equal(handle.menu._panels[0], root, 'parent stays present');
  handle.menu._selectRow(root, 2);assert.equal(handle.menu._panels.length, 2, 'sibling replaces the deeper branch');
  assert.equal(handle.menu._panels[1].items[0].checked, true);
  handle.menu._selectRow(handle.menu._panels[1], 0);await flush();
  assert.equal(calls.length, 1);assert.equal(calls[0], payload, 'the original parameter object reaches the existing action');
  assert.equal(Menu.prototype._selectRow, originalSelect, 'shared MenuDev prototype stays unchanged');
  handle = api.present(owner, anchor, rootRows, options);handle.menu.dismiss();await flush();assert.equal(canceled, 1);
  handle = api.present(owner, anchor, [leaf], options);api.dismiss(owner);handle.menu.resolve({ isCanceled: false, item: handle.menu._panels[0].items[0] });await flush();assert.equal(calls.length, 1, 'closed menus cannot execute late actions');
  handle = api.present(owner, anchor, [leaf], options);ctx.MNUtil.currentWindow = 'B';handle.menu._selectRow(handle.menu._panels[0], 0);await flush();assert.equal(calls.length, 1, 'window changes invalidate pending selections');
  ctx.MNUtil.currentWindow = 'A';
  handle = api.present(owner, anchor, [leaf], options);ctx.MNUtil.currentNotebookId = 'Other';handle.menu._selectRow(handle.menu._panels[0], 0);await flush();assert.equal(calls.length, 1);ctx.MNUtil.currentNotebookId = 'N';
  ctx.MNUtil.dbFolder = '/fixture/old';
  handle = api.present(owner, anchor, [leaf], options);
  handle.menu._selectRow(handle.menu._panels[0], 0);
  ctx.MNUtil.dbFolder = '/fixture/new'; await flush();
  assert.equal(calls.length, 1, 'switching databases before the native promise resolves cancels the old action');
  handle = api.present(owner, anchor, rootRows, options);
  const builtBeforeSwitch = built; ctx.MNUtil.dbFolder = '/fixture/old';
  handle.menu._selectRow(handle.menu._panels[0], 1); await flush();
  assert.equal(built, builtBeforeSwitch, 'a submenu must not read configuration from another database');
  const first = api.present(owner, anchor, [leaf], options), second = api.present(owner, anchor, [leaf], options);
  first.menu.resolve({ isCanceled: false, item: first.menu._panels[0].items[0] });await flush();assert.equal(calls.length, 1);api.dismiss(owner);
  view.bounds.width = 400;assert.equal(api.present(owner, anchor, rootRows, options), null);view.bounds.width = 1200;
  ctx.MenuDev = undefined;assert.equal(api.present(owner, anchor, rootRows, options), null, 'ordinary older MNUtils keeps its old menu');
  ctx.MenuDev = { new() { throw Error('must not construct partial API'); }, prototype: { show() {} } };assert.equal(api.present(owner, anchor, rootRows, options), null);
  ctx.MenuDev = class extends Menu { static new() { return { addItems() {}, show() {}, dismiss() {} }; } };assert.equal(api.present(owner, anchor, rootRows, options), null);
  ctx.MenuDev = class extends Menu { show() { throw Error('native creation failed'); } };assert.equal(api.present(owner, anchor, rootRows, options), null);assert.equal(errors.length, 1);errors.length = 0;
  let fallback = 0;
  ctx.MenuDev = class extends Menu { show() { return Promise.reject(Error('failed async')); } };
  assert(api.present(owner, anchor, rootRows, { ...options, fallback() { fallback++; } }));await flush();assert.equal(fallback, 1);assert.equal(errors.length, 1);errors.length = 0;
  ctx.MenuDev = Menu;
  let valid = true;handle = api.present(owner, anchor, [leaf], { ...options, valid: () => valid });valid = false;handle.menu._selectRow(handle.menu._panels[0], 0);await flush();assert.equal(calls.length, 1);

  // Model UIKit owning the root view's frame, including the origin inside its
  // popover wrapper. MenuDev's columns must live below that root, not move it.
  class NativeView {
    constructor(frame) { this.frame = frame; this.children = []; }
    get bounds() { return { x: 0, y: 0, width: this.frame.width, height: this.frame.height }; }
    addSubview(child) { this.children.push(child); }
  }
  ctx.UIView = NativeView;
  ctx.JSB = { defineClass(name, methods) {
    return { new() {
      const controller = new NativeView({});
      for (const [key, fn] of Object.entries(methods)) controller[key] = (...args) => {
        ctx.self = controller;
        try { return fn(...args); } finally { delete ctx.self; }
      };
      return controller;
    } };
  } };
  class NativeLayoutMenu extends Menu {
    addItems(items) { this.items = items; }
    _layoutColumns() {
      let x = 0;
      for (const panel of this._panels) {
        if (x) { panel.divider = { frame: { x, y: 0, width: 1, height: this._height } }; x++; }
        panel.x = x;
        panel.tableView.frame = { x, y: 0, width: panel.width, height: this._height };
        x += panel.width;
      }
      this._containerWidth = x;
      this._container.frame = { x: 0, y: 0, width: x, height: this._height };
      this._contentController.preferredContentSize = { width: x, height: this._height };
    }
    _selectRow(panel, index) {
      super._selectRow(panel, index);
      for (const column of this._panels) column.tableView ||= {};
      this._layoutColumns();
    }
    show() {
      this._height = 776;
      this._container = new NativeView({ x: 0, y: 0, width: this.width, height: this._height });
      this._controller = { active: true, menu: this };
      const contentController = { view: this._container, menuDataSource: this._controller };
      this._contentController = contentController;
      this._panels = [{ items: this.items, width: this.width, tableView: {} }];
      this._layoutColumns();
      this.presentedController = contentController;
      return super.show();
    }
    dismiss() { this._controller.active = false; super.dismiss(); }
  }
  ctx.MenuDev = NativeLayoutMenu;
  handle = api.present(owner, anchor, rootRows, options);
  assert(handle);
  const nativeMenu = handle.menu, nativeRoot = nativeMenu._contentController.view;
  assert.equal(nativeMenu.presentedController, nativeMenu._contentController, 'MenuDev must present the controller it constructed');
  assert.notEqual(nativeRoot, nativeMenu._container, 'menu columns must not be the UIKit-owned root view');
  assert(nativeRoot.children.includes(nativeMenu._container));
  const hostedFrame = { x: 159, y: 15, width: 300, height: 640 };
  nativeRoot.frame = hostedFrame;
  nativeRoot.layoutSubviews();
  assert.equal(nativeMenu._container.frame.x, 0);
  assert.equal(nativeMenu._panels[0].tableView.frame.height, 640, 'root scroll area fits the actual popover');
  nativeMenu._selectRow(nativeMenu._panels[0], 1);
  assert.equal(nativeRoot.frame, hostedFrame, 'opening a submenu preserves the native root placement');
  assert.equal(nativeMenu._panels[0].tableView.frame.x, 0);
  assert.equal(nativeMenu._panels[1].tableView.frame.x, 301);
  for (const panel of nativeMenu._panels) assert.equal(panel.tableView.frame.height, 640);
  assert.equal(nativeMenu._panels[1].divider.frame.height, 640);
  nativeRoot.frame = { ...hostedFrame, height: 450 };
  nativeRoot.layoutSubviews();
  for (const panel of nativeMenu._panels) assert.equal(panel.tableView.frame.height, 450, 'resizing keeps every column scrollable');
  api.dismiss(owner);
  nativeRoot.layoutSubviews();
  ctx.MenuDev = Menu;

  const source = fs.readFileSync(path.join(runtimeRoot, 'main.js'), 'utf8');
  const start = source.indexOf('  MNKnowledgeBaseClass.prototype.openReadingSettingsMenuInternal =');
  const end = source.indexOf('  MNKnowledgeBaseClass.prototype.getSelectedNotes =', start);
  assert(start >= 0 && end > start);
  const Class = function () {};ctx.MNKnowledgeBaseClass = Class;
  ctx.KnowledgeBaseConfig = { config: { excerptOCRMode: 2, excerptOCRModel: 'one', excerptOCRModelIndex: 0 }, getAvailableOCRSources: () => ['one', 'two'] };
  ctx.KnowledgeBaseUtils = { addErrorLog(error) { throw error; } };
  vm.runInContext(source.slice(start, end), ctx);
  const app = new Class();let set = null, legacy = 0;
  Object.assign(app, { checkPopover() { api.dismiss(app); }, getSupportedExcerptOCRMode: () => 2,
    menuSeparator: () => ({ title: '' }), tableItem: (title, selector, param, checked) => ({ title, selector, param, checked, object: app }),
    setExcerptOCRModelForMode2(value) { set = value; } });
  ctx.MNUtil.getPopoverAndPresent = () => { legacy++;return {}; };
  app.openReadingSettingsMenuInternal({});const popup = app.popoverController;
  const readingRoot = popup.menu._panels[0], branch = readingRoot.items.findIndex(item => item.param.row.selector === 'excerptOCRModelSettingForMode2:');
  popup.menu._selectRow(readingRoot, branch);assert.equal(set, null);
  popup.menu._selectRow(popup.menu._panels[1], 1);await flush();assert.equal(set, 'two');
  ctx.MenuDev = undefined;app.openReadingSettingsMenuInternal({});assert.equal(legacy, 1);ctx.MenuDev = Menu;
  // An iPad exposes the complete MenuDev API too. API availability does not
  // establish platform compatibility: every actual opener must use the native
  // MenuController path, before constructing any custom container.
  let customConstructions = 0;
  ctx.MenuDev = class extends Menu { static new() { customConstructions++; throw Error('iPad must not construct MenuDev'); } };
  ctx.MNUtil.isMacOS = () => false;
  assert.equal(api.supported(), false, 'iPad uses the native menu even with a complete MenuDev API');
  assert.equal(api.present(owner, anchor, rootRows, options), null);
  const openers = [
    ['openMainMenu', '_buildOpenMainMenuItems', 360],
    ['openReadingSettingsMenuInternal', '_buildOpenReadingSettingsMenuInternalItems', 360],
    ['openModelSettingsMenu', '_buildOpenModelSettingsMenuItems', 440],
    ['openMaintenanceMenu', '_buildOpenMaintenanceMenuItems', 340],
    ['openCircularProtectionMenu', '_buildOpenCircularProtectionMenuItems', 320],
    ['openIntermediateIndexDebugMenu', '_buildOpenIntermediateIndexDebugMenuItems', 320]
  ];
  for (const [opener, builder, width] of openers) {
    const start = source.indexOf('  MNKnowledgeBaseClass.prototype.' + opener + ' =');
    const end = source.indexOf('\n  MNKnowledgeBaseClass.prototype.', start + 1);
    assert(start >= 0 && end > start, opener);
    vm.runInContext(source.slice(start, end), ctx);
    const rows = [{ title: 'Original checked action', selector: 'setExcerptOCRMode:', object: app, param: payload, checked: true }];
    app[builder] = button => { assert.equal(button, anchor);return rows; };
    const nativeHandle = {};
    let shown = 0;
    ctx.MNUtil.getPopoverAndPresent = (button, entries, actualWidth, position) => {
      assert.equal(button, anchor);assert.equal(entries, rows);
      assert.equal(actualWidth, width);assert.equal(position, 0);shown++;
      return nativeHandle;
    };
    app[opener](anchor);
    assert.equal(shown, 1, opener + ' opens one native menu on iPad');
    assert.equal(app.popoverController, nativeHandle);
  }
  assert.equal(customConstructions, 0);
  delete ctx.MNUtil.isMacOS;
  assert.equal(api.supported(), false, 'unknown platforms also use the native menu');
  ctx.MNUtil.isMacOS = () => { throw Error('platform bridge unavailable'); };
  assert.equal(api.supported(), false, 'platform detection failure keeps the native menu');
  assert.equal(errors.length, 0);
  console.log('KnowledgeBase cascading menu compatibility passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
