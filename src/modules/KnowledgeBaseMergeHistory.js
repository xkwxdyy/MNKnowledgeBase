/* Session-local Pin reconciliation after native undo/redo. No global undo is invoked. */
var KnowledgeBaseMergeHistory = (() => {
  let pending = false;
  let running = false;
  let lastCheck = 0;
  const progressByReceipt = new WeakMap();
  const reported = new WeakMap();

  function report(receipt, error) {
    const message = String(error && error.message || error);
    if (reported.get(receipt) === message) return;
    reported.set(receipt, message);
    if (typeof KnowledgeBaseUtils !== "undefined" && typeof KnowledgeBaseUtils.addErrorLog === "function") KnowledgeBaseUtils.addErrorLog(error, "merge-history.pin-reconciliation", {}, false);
    if (typeof MNUtil !== "undefined" && typeof MNUtil.showHUD === "function") MNUtil.showHUD("合并撤销后的 Pin 同步失败：" + message);
  }

  function syncReceipt(receipt, direction, targetId) {
    let progress = progressByReceipt.get(receipt);
    if (!progress) {
      progress = { pins: 'merged', index: 'merged', pending: null };
      progressByReceipt.set(receipt, progress);
    }
    const pin = receipt.pinMigration;
    function checked(method) {
      const result = pin[method]();
      if (!result || result.success !== true) throw new Error('Pin ' + method + ' 未确认成功');
    }
    if (progress.pins !== direction) {
      if (pin) checked(direction === 'restored' ? 'rollback' : 'apply');
      progress.pins = direction;
      progress.index = null;
      progress.pending = pin && direction === 'merged' ? 'verify' : null;
    }
    if (progress.pending === 'verify') { checked('verify'); progress.pending = 'commit'; }
    if (progress.pending === 'commit') { checked('commit'); progress.pending = null; }
    if (progress.index !== direction) {
      if (typeof receipt.onStateReconciled === 'function') receipt.onStateReconciled(direction, targetId);
      progress.index = direction;
    }
    reported.delete(receipt);
  }

  function reconcile() {
    if (running || typeof MNUtil === 'undefined' || MNUtil._undoGroupingDepth > 0 || typeof MNUtil.getNoteById !== 'function' ||
        typeof KnowledgeBaseMergeTransaction === 'undefined' || typeof KnowledgeBaseMergeTransaction.getUndoReceipts !== 'function') return;
    running = true;
    lastCheck = Date.now();
    try {
      const key = value => String(value).toUpperCase();
      const rows = KnowledgeBaseMergeTransaction.getUndoReceipts().filter(r => r.pinMigration || r.onStateReconciled)
        .map(receipt => ({ receipt, source: key(receipt.sourceNoteId), target: key(receipt.targetNoteId), observed: 'unknown' }));
      const bySource = new Map(rows.map(row => [row.source, row]));
      const notes = new Map(), destinations = new Map(), needsRedoEvidence = new Set();
      function read(id) {
        const normalized = key(id);
        if (!notes.has(normalized)) notes.set(normalized, MNUtil.getNoteById(id, false));
        return notes.get(normalized);
      }
      for (const row of rows) {
        const progress = progressByReceipt.get(row.receipt);
        if (!progress || progress.index === 'merged' && !progress.pending) continue;
        for (let link = row; link && !needsRedoEvidence.has(link); link = bySource.get(link.target)) needsRedoEvidence.add(link);
      }
      for (const row of rows) {
        const receipt = row.receipt;
        try {
          if (typeof receipt.getMergeState === 'function') row.observed = receipt.getMergeState(needsRedoEvidence.has(row));
          else {
            const source = read(receipt.sourceNoteId);
            const active = receipt.isSourceActive ? receipt.isSourceActive(source) : source;
            row.observed = active ? 'restored' : 'merged';
          }
        } catch (error) { report(receipt, error); }
      }
      for (let i = rows.length - 1; i >= 0; i--) {
        const row = rows[i];
        if (row.observed === 'check-successor') row.observed = bySource.get(row.target)?.observed === 'merged' ? 'merged' : 'unknown';
      }
      // A backing note can still be readable even after it was merged again.
      function destination(id) {
        const path = new Set(); let current = id;
        while (!destinations.has(key(current))) {
          const k = key(current), row = bySource.get(k);
          if (!row || row.observed === 'restored') { destinations.set(k, read(current) ? current : null); break; }
          if (row.observed !== 'merged' || path.has(k)) { destinations.set(k, null); break; }
          path.add(k); current = row.receipt.targetNoteId;
        }
        const end = destinations.get(key(current));
        for (const k of path) destinations.set(k, end);
        return end;
      }
      // Undo the latest merge first. Redo in forward order. A failure blocks
      // dependent edges in that pass while unrelated merges can finish.
      for (const direction of ['restored', 'merged']) {
        const blocked = new Set();
        for (const row of direction === 'restored' ? rows.slice().reverse() : rows) {
          const { receipt, observed } = row;
          const dependency = direction === 'restored' ? row.target : row.source;
          const affects = direction === 'restored' ? row.source : row.target;
          if (observed === 'unknown') { blocked.add(affects); continue; }
          if (observed !== direction) continue;
          if (blocked.has(dependency)) { blocked.add(affects); continue; }
          const progress = progressByReceipt.get(receipt);
          if (direction === 'merged' && (!progress || progress.index === 'merged' && !progress.pending)) continue;
          try {
            const target = direction === 'merged' ? destination(receipt.targetNoteId) : receipt.targetNoteId;
            if (!target) throw new Error('重做后的目标卡片不存在或无法核验');
            syncReceipt(receipt, direction, target);
          } catch (error) { blocked.add(affects); report(receipt, error); }
        }
      }
    } finally { running = false; }
  }

  function schedule() {
    if (pending || typeof MNUtil === 'undefined' || typeof MNUtil.delay !== 'function' ||
        typeof KnowledgeBaseMergeTransaction === 'undefined' || typeof KnowledgeBaseMergeTransaction.getUndoReceipts !== 'function') return;
    const any = KnowledgeBaseMergeTransaction.hasUndoReceipts ? KnowledgeBaseMergeTransaction.hasUndoReceipts() : KnowledgeBaseMergeTransaction.getUndoReceipts().length;
    if (!any) return;
    pending = true;
    const delay = Math.max(0.05, (150 - (Date.now() - lastCheck)) / 1000);
    Promise.resolve().then(() => MNUtil.delay(delay)).then(() => {
      pending = false;
      if (MNUtil._undoGroupingDepth > 0) schedule();
      else reconcile();
    }).catch(error => {
      pending = false;
      if (typeof KnowledgeBaseUtils !== 'undefined' && typeof KnowledgeBaseUtils.addErrorLog === 'function') KnowledgeBaseUtils.addErrorLog(error, 'merge-history.schedule', {}, false);
    });
  }
  return { reconcile, schedule };
})();
if (typeof module !== "undefined" && module.exports) module.exports = KnowledgeBaseMergeHistory;
