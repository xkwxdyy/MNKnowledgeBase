// Plugin-local adapter. Never changes MenuDev or MNUtil's shared prototypes.
var MNKnowledgeBaseCascadingMenu = (function () {
  const slot = '_MNKnowledgeBaseCascadingMenuHandle';
  function supported() {
    // The API is exposed on iPad too, but its custom popover still clips there.
    // Keep iPad on the existing native MenuController route at every entry.
    try {
      if (typeof MNUtil === 'undefined' || typeof MNUtil.isMacOS !== 'function' || !MNUtil.isMacOS()) return false;
    } catch (error) { return false; }
    if (typeof MenuDev === 'undefined' || typeof MenuDev.new !== 'function' || !MenuDev.prototype) return false;
    return ['addItems', 'addSubmenuItem', 'show', 'dismiss', '_selectRow', '_columnWidth', '_makeColumn', '_layoutColumns', '_closePanelsDeeperThan'].every(key => typeof MenuDev.prototype[key] === 'function');
  }
  let hostClass;
  function fitNativeContent(menu, bounds) {
    if (!menu._container || !bounds || !(bounds.height > 0)) return;
    // UIKit may clamp the requested height. All columns must scroll within the
    // actual viewport, including after rotation or a split-view resize.
    const height = Math.min(menu._height, bounds.height);
    menu._container.frame = { x: 0, y: 0, width: menu._containerWidth, height };
    for (const column of menu._panels) {
      column.tableView.frame = { x: column.x, y: 0, width: column.width, height };
      if (column.divider) column.divider.frame = { x: column.x - 1, y: 0, width: 1, height };
    }
  }
  function nativeHostClass() {
    if (!hostClass) hostClass = JSB.defineClass('MNKnowledgeBaseMenuHost : UIView', {
      layoutSubviews: function () {
        const source = self.menuDataSource;
        if (source && source.active && source.menu) fitNativeContent(source.menu, self.bounds);
      }
    });
    return hostClass;
  }
  function isolateNativeLayout(menu) {
    const layout = menu._layoutColumns;
    let host;
    menu._layoutColumns = function () {
      if (this._container && this._contentController && !host) {
        // MenuDev resets _container.frame on every column change. A popover's
        // root frame belongs to UIKit and may have a nonzero origin. Keep that
        // root separate so MenuDev only positions children in local coordinates.
        host = nativeHostClass().new();
        host.frame = { x: 0, y: 0, width: this.width, height: this._height };
        host.backgroundColor = this._container.backgroundColor;
        host.addSubview(this._container);
        host.menuDataSource = this._controller;
        this._contentController.view = host;
      }
      const result = layout.apply(this, arguments);
      if (host) fitNativeContent(this, host.bounds);
      return result;
    };
  }
  function dispatch(row) {
    const target = row && row.object;
    const selector = row && String(row.selector || '');
    if (!target || !/^[A-Za-z_][A-Za-z0-9_]*:?$/.test(selector)) throw new Error('Invalid menu action: ' + selector);
    // JSB callbacks are native selectors, not JavaScript instance properties.
    // Native invocation establishes the callback's self and preserves the old
    // MenuController path. Never emulate self by changing a shared global.
    if (selector.endsWith(':') && typeof target.performSelectorWithObject === 'function') {
      return target.performSelectorWithObject(selector, row.param);
    }
    if (!selector.endsWith(':') && typeof target.performSelector === 'function') {
      return target.performSelector(selector);
    }
    const fn = target[selector] || target[selector.replace(/:$/, '')];
    if (typeof fn !== 'function') throw new Error('Menu action unavailable: ' + selector);
    return fn.call(target, row.param);
  }
  function dismiss(owner) {
    const handle = owner && owner[slot];
    if (handle) handle.dismissPopoverAnimated(false);
  }
  function present(owner, anchor, rows, options) {
    const opts = options || {};
    if (!owner || !anchor || !Array.isArray(rows) || !rows.length || !supported()) return null;
    let handle, menu;
    const report = error => {
      if (typeof opts.report === 'function') opts.report(error);
      else if (typeof console !== 'undefined') console.log('[MNKnowledgeBaseCascadingMenu] ' + String(error && error.message || error));
    };
    try {
      const view = MNUtil.studyView;
      const bounds = view && (view.bounds || view.frame);
      const availableWidth = Number(bounds && bounds.width) - 24;
      // Keep the existing single-column UI when two readable columns cannot fit.
      if (!Number.isFinite(availableWidth) || availableWidth < 440) return null;
      const window = MNUtil.currentWindow;
      const notebook = MNUtil.currentNotebookId, database = MNUtil.dbFolder;
      const valid = () => MNUtil.dbFolder === database && (window === undefined || MNUtil.currentWindow === window) &&
        (notebook === undefined || MNUtil.currentNotebookId === notebook) &&
        (!opts.valid || opts.valid());
      if (!valid()) return null;
      const maxColumnWidth = Math.min(360, Math.floor((availableWidth - 1) / 2));
      menu = MenuDev.new(anchor, Math.min(Number(opts.width) || 280, maxColumnWidth), opts.position === undefined ? 0 : opts.position);
      if (!menu || !['addItems', 'addSubmenuItem', 'show', 'dismiss', '_selectRow', '_columnWidth', '_makeColumn', '_layoutColumns', '_closePanelsDeeperThan'].every(key => typeof menu[key] === 'function')) return null;
      isolateNativeLayout(menu);
      let active = true;
      let columnRoom = maxColumnWidth;
      const isDisabled = row => !row || (opts.disabled ? opts.disabled(row) : !row.selector || /^(?:noop|none|back.*Menu)/i.test(row.selector));
      const toItems = entries => entries.filter(Boolean).map(row => {
        const children = opts.children && opts.children(row);
        const display = opts.decorate ? opts.decorate(row) : row;
        return { title: display.title, image: display.image, checked: !!row.checked,
          param: { row, children: typeof children === 'function' ? children : null },
          submenu: typeof children === 'function' ? [{ title: '' }] : undefined };
      });
      const originalSelect = menu._selectRow;
      const originalWidth = menu._columnWidth;
      menu._columnWidth = function (items) {
        return Math.min(originalWidth.call(this, items), maxColumnWidth, columnRoom);
      };
      menu._selectRow = function (panel, index) {
        const item = panel.items[index];
        const payload = item && item.param;
        if (!active || !payload) return;
        if (!valid()) { handle.dismissPopoverAnimated(false); return; }
        if (isDisabled(payload.row)) return;
        if (payload.children) {
          try {
            const entries = payload.children();
            if (entries === null) item.submenu = undefined; // Let the original action handle prerequisites.
            else {
              if (!Array.isArray(entries) || !entries.length) return;
              const level = this._panels.indexOf(panel);
              const used = this._panels.slice(0, level + 1).reduce((sum, column) => sum + column.width + 1, 0);
              columnRoom = availableWidth - used;
              // A deeper level that cannot fit uses its unchanged legacy opener.
              item.submenu = columnRoom >= 180 ? toItems(entries) : undefined;
            }
          } catch (error) {
            report(error);
            item.submenu = undefined;
          }
        }
        if (item.submenu && opts.expand) {
          try { opts.expand(payload.row); } catch (error) { report(error); }
        }
        return originalSelect.call(this, panel, index);
      };
      menu.maxHeight = Math.max(70, Number(bounds.height || 700) - 24);
      menu.addItems(toItems(rows));
      handle = {
        menu,
        dismissPopoverAnimated(animate) {
          if (!active) return;
          active = false;
          if (owner[slot] === handle) owner[slot] = null;
          menu.dismiss(animate);
        },
        get popoverVisible() { return active && (!menu.popover || menu.popover.popoverVisible !== false); }
      };
      if (opts.beforeShow) opts.beforeShow();
      dismiss(owner);
      owner[slot] = handle;
      const result = menu.show();
      if (!result || typeof result.then !== 'function') throw new Error('MenuDev.show must return a Promise');
      const release = () => { active = false; if (owner[slot] === handle) owner[slot] = null; };
      result.then(async selection => {
        if (!active || owner[slot] !== handle) return;
        const current = valid();
        release();
        if (!current) return;
        if (!selection || selection.isCanceled) {
          if (opts.cancel) opts.cancel(handle);
          return;
        }
        const row = selection.item && selection.item.param && selection.item.param.row;
        if (row && !isDisabled(row)) await (opts.select || dispatch)(row);
      }).catch(error => {
        const canFallback = active && owner[slot] === handle;
        if (canFallback) { handle.dismissPopoverAnimated(false); if (opts.fallback && valid()) opts.fallback(handle); }
        report(error);
      });
      return handle;
    } catch (error) {
      if (handle) handle.dismissPopoverAnimated(false);
      else if (menu && typeof menu.dismiss === 'function') menu.dismiss(false);
      report(error);
      return null;
    }
  }
  return { supported, present, dismiss, dispatch };
})();

MNKnowledgeBaseCascadingMenu.children = function (owner, row, button) {
  const builders = {
    'openReadingSettingsMenu:': '_buildOpenReadingSettingsMenuInternalItems',
    'openModelSettingsMenu:': '_buildOpenModelSettingsMenuItems',
    'openMaintenanceMenu:': '_buildOpenMaintenanceMenuItems',
    'openCircularProtectionMenu:': '_buildOpenCircularProtectionMenuItems',
    'openIntermediateIndexDebugMenu:': '_buildOpenIntermediateIndexDebugMenuItems'
  };
  const builder = builders[row.selector];
  if (builder && typeof owner[builder] === 'function') return () => owner[builder](button);
  const models = {
    'excerptOCRModelSetting:': ['excerptOCRModel', 'setExcerptOCRModel:', 1],
    'excerptOCRModelSettingForMode1:': ['excerptOCRModelForMode1', 'setExcerptOCRModelForMode1:', 1],
    'excerptOCRModelSettingForMode2:': ['excerptOCRModelForMode2', 'setExcerptOCRModelForMode2:', 2],
    'excerptOCRTranslateModelSetting:': ['excerptOCRTranslateModel', 'setExcerptOCRTranslateModel:', 1, '（跟随 OCR 模型）'],
    'quickReadingOCRModelSetting:': ['quickReadingOCRModel', 'setQuickReadingOCRModel:', 1, '（跟随原有快速阅读 OCR 设置）']
  };
  if (models[row.selector]) return () => {
    const [key, selector, mode, follow] = models[row.selector];
    const config = KnowledgeBaseConfig.config;
    const sources = KnowledgeBaseConfig.getAvailableOCRSources(mode);
    const current = follow ? String(config[key] || '').trim() : config[key] || config.excerptOCRModel;
    const items = sources.map((source, index) => owner.tableItem(source, selector, source,
      key === 'excerptOCRModel' ? config.excerptOCRModelIndex === index : current === source));
    if (follow) items.unshift(owner.tableItem(follow, selector, '', !current));
    return items;
  };
  if (row.selector === 'mnaiModelSourceSetting:' || row.selector === 'mnaiModelNameSetting:') return () => {
    if (typeof chatAIConfig === 'undefined') return null;
    const source = KnowledgeBaseConfig.config.mnaiModelOverrideSource || chatAIConfig.config && chatAIConfig.config.source || '';
    const selectingSource = row.selector === 'mnaiModelSourceSetting:';
    const values = selectingSource ? chatAIConfig.allSource && chatAIConfig.allSource(true)
      : source && chatAIConfig.modelNames && chatAIConfig.modelNames(source);
    if (!Array.isArray(values) || !values.length) return null;
    const current = selectingSource ? source : KnowledgeBaseConfig.config.mnaiModelOverrideModel || chatAIConfig.getDefaultModel && chatAIConfig.getDefaultModel(source) || '';
    return values.map(value => owner.tableItem(value, selectingSource ? 'setMNAIModelSource:' : 'setMNAIModelName:', value, current === value));
  };
  return null;
};
MNKnowledgeBaseCascadingMenu.open = function (owner, button, rows, width, position) {
  return MNKnowledgeBaseCascadingMenu.present(owner, button, rows, {
    width, position, children: row => MNKnowledgeBaseCascadingMenu.children(owner, row, button),
    fallback: () => { owner.popoverController = MNUtil.getPopoverAndPresent(button, rows, width, position); },
    report: error => KnowledgeBaseUtils.addErrorLog(error, 'cascadingMenu')
  });
};
