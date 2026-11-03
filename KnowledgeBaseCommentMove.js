/* Shared, side-effect-free ordering contract for the WebView and native controller. */
(function(root) {
  function plan(count, indices, target) {
    if (!Number.isInteger(count) || count < 0 || !Array.isArray(indices)
      || !Number.isInteger(target) || target < 0 || target > count) throw new Error('移动位置无效');
    const selected = Array.from(new Set(indices)).sort((a, b) => a - b);
    if (!selected.length || selected.some(i => !Number.isInteger(i) || i < 0 || i >= count)) throw new Error('评论索引无效');
    const selectedSet = new Set(selected);
    const order = Array.from({length: count}, (_, i) => i);
    const remaining = order.filter(i => !selectedSet.has(i));
    const destination = target - selected.filter(i => i < target).length;
    const next = remaining.slice();
    next.splice(destination, 0, ...selected);
    return {order: next, selected, target, destination,
      selectedIndices: selected.map((_, i) => destination + i),
      changed: next.some((i, position) => i !== position)};
  }
  function dragTarget(from, count, y, originY, top, bottom) {
    if (count < 2 || bottom - top < 3) return from;
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    const anchor = clamp(originY, top + 1, bottom - 1), position = clamp(y, top, bottom);
    return clamp(position <= anchor ? Math.round(from * (position - top) / (anchor - top))
      : from + Math.round((count - 1 - from) * (position - anchor) / (bottom - anchor)), 0, count - 1);
  }
  // Relative slot stepping: every `step` pixels of vertical travel moves exactly one
  // slot, so a short drag never jumps across a long list.
  function stepTarget(anchor, count, dy, step) {
    const last = Math.max(0, count - 1);
    const base = Math.max(0, Math.min(last, Math.round(Number(anchor) || 0)));
    const size = Number(step) > 0 ? Number(step) : 32;
    const delta = Number(dy) || 0;
    const slots = delta >= 0 ? Math.floor(delta / size + 0.5) : -Math.floor(-delta / size + 0.5);
    return Math.max(0, Math.min(last, base + slots));
  }
  function signature(comment) {
    // Ignore presentation indices; retain native content, media and source metadata.
    function stable(value) {
      if (Array.isArray(value)) return value.map(stable);
      if (value && typeof value === 'object') {
        const result = {};
        Object.keys(value).sort().forEach(key => { if (key !== 'index') result[key] = stable(value[key]); });
        return result;
      }
      return value;
    }
    return JSON.stringify(stable(comment));
  }
  const api = {plan, dragTarget, stepTarget, signature};
  root.KnowledgeBaseCommentMove = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
