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
  function collectSelectedRuns(order, selectedSet) {
    const runs = [];
    for (let pos = 0; pos < order.length; pos += 1) {
      if (!selectedSet.has(order[pos])) continue;
      if (runs.length && runs[runs.length - 1][1] === pos - 1) {
        runs[runs.length - 1][1] = pos;
      } else {
        runs.push([pos, pos]);
      }
    }
    return runs;
  }
  function planStep(count, indices, direction, steps = 1) {
    if (!Number.isInteger(count) || count < 0 || !Array.isArray(indices)
      || (direction !== 'up' && direction !== 'down')) throw new Error('移动位置无效');
    const distance = steps === undefined ? 1 : steps;
    if (!Number.isInteger(distance) || distance < 1) throw new Error('移动步数无效');
    const selected = Array.from(new Set(indices)).sort((a, b) => a - b);
    if (!selected.length || selected.some(i => !Number.isInteger(i) || i < 0 || i >= count)) throw new Error('评论索引无效');
    const selectedSet = new Set(selected);
    let order = Array.from({length: count}, (_, i) => i);
    const operations = [];
    for (let step = 0; step < distance; step += 1) {
      const runs = collectSelectedRuns(order, selectedSet);
      let movedInStep = false;
      if (direction === 'up') {
        for (let r = 0; r < runs.length; r += 1) {
          const [start, end] = runs[r];
          if (start <= 0) continue;
          const runIndices = [];
          for (let pos = start; pos <= end; pos += 1) runIndices.push(pos);
          const targetIndex = start - 1;
          const subPlan = plan(count, runIndices, targetIndex);
          order = subPlan.order.map(pos => order[pos]);
          operations.push({indices: runIndices, targetIndex});
          movedInStep = true;
        }
      } else {
        for (let r = runs.length - 1; r >= 0; r -= 1) {
          const [start, end] = runs[r];
          if (end >= count - 1) continue;
          const runIndices = [];
          for (let pos = start; pos <= end; pos += 1) runIndices.push(pos);
          const targetIndex = end + 2;
          const subPlan = plan(count, runIndices, targetIndex);
          order = subPlan.order.map(pos => order[pos]);
          operations.push({indices: runIndices, targetIndex});
          movedInStep = true;
        }
      }
      if (!movedInStep) break;
    }
    const selectedIndices = [];
    order.forEach((origIdx, pos) => {
      if (selectedSet.has(origIdx)) selectedIndices.push(pos);
    });
    return {
      order,
      selected,
      direction,
      steps: distance,
      operations,
      selectedIndices,
      changed: order.some((i, position) => i !== position),
    };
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
