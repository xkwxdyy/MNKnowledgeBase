/* Shared, side-effect-free ordering contract for the WebView and native controller. */
(function(root) {
  function selection(count, indices) {
    if (!Number.isSafeInteger(count) || count < 0 || !Array.isArray(indices)) throw new Error('移动位置无效');
    const selected = Array.from(new Set(indices)).sort((a, b) => a - b);
    if (!selected.length || selected.some(i => !Number.isSafeInteger(i) || i < 0 || i >= count)) throw new Error('评论索引无效');
    return selected;
  }

  function permutation(count, selected, selectedIndices) {
    const order = new Array(count);
    selectedIndices.forEach((position, i) => { order[position] = selected[i]; });
    const set = new Set(selected);
    let original = 0;
    for (let position = 0; position < count; position++) {
      if (order[position] !== undefined) continue;
      while (set.has(original)) original++;
      order[position] = original++;
    }

    // Each original run moves as a unit. Moving down from the end (up from
    // the start) leaves the input positions of the remaining runs intact.
    const down = [], up = [];
    for (let first = 0; first < selected.length;) {
      let last = first;
      while (last + 1 < selected.length && selected[last + 1] === selected[last] + 1) last++;
      const delta = selectedIndices[first] - selected[first];
      if (delta) {
        const indices = selected.slice(first, last + 1);
        if (delta > 0) down.push({indices, targetIndex: selected[last] + delta + 1});
        else up.push({indices, targetIndex: selected[first] + delta});
      }
      first = last + 1;
    }
    const operations = down.reverse().concat(up);
    return {order, selected, selectedIndices, operations, changed: operations.length > 0};
  }

  function plan(count, indices, target) {
    if (!Number.isSafeInteger(target) || target < 0 || target > count) throw new Error('移动位置无效');
    const selected = selection(count, indices);
    const destination = target - selected.filter(index => index < target).length;
    return {...permutation(count, selected, selected.map((_, i) => destination + i)), target, destination};
  }

  function planStep(count, indices, direction, steps = 1) {
    if (direction !== 'up' && direction !== 'down') throw new Error('移动方向无效');
    if (!Number.isSafeInteger(steps) || steps < 1) throw new Error('移动步数无效');
    const selected = selection(count, indices);
    const unselectedCount = count - selected.length;
    const distance = Math.min(steps, unselectedCount);
    // index - i is how many unselected rows precede this selected row.
    const positions = selected.map((index, i) => i + (direction === 'up'
      ? Math.max(0, index - i - distance) : Math.min(unselectedCount, index - i + distance)));
    return {...permutation(count, selected, positions), direction, steps};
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
  const api = {plan, planStep, dragTarget, stepTarget, signature};
  root.KnowledgeBaseCommentMove = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
