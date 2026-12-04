/* Portable provenance for proof merges. Only the native field owns the content. */
var KnowledgeBaseProofMergeRecord = (function () {
  'use strict';
  const prefix = '<!--mnkb-proof-tree:';
  const emptyLinkFields = new Set(['type', 'noteid', 'noteId', 'markdown', 'textFirst', 'collapsed', 'commentId']);
  function isMarker(value) { return typeof value === 'string' && value.trimStart().startsWith(prefix); }
  function requireValue(ok, message) { if (!ok) throw new Error(message); }
  function digest(data) { return KnowledgeBasePlanDigest.sha256(data); }
  function pack(record) {
    const json = JSON.stringify({ ...record, checksum: digest(JSON.stringify(record)) });
    // An original title or formula may contain HTML or the comment terminator.
    return prefix + encodeURIComponent(json).replace(/-/g, '%2D') + '-->';
  }
  function unpack(raw) {
    const text = String(raw.text || '').trim();
    requireValue(text.endsWith('-->'), '证明结构记录不完整');
    const record = JSON.parse(decodeURIComponent(text.slice(prefix.length, -3)));
    const checksum = record.checksum;
    delete record.checksum;
    requireValue(typeof checksum === 'string' && checksum === digest(JSON.stringify(record)), '证明合并记录已变化');
    requireValue(record.version === 1 && typeof record.key === 'string' && record.key.length > 0, '无法识别证明结构记录版本');
    return record;
  }
  function signature(comment) {
    requireValue(comment && typeof comment === 'object' && typeof comment.type === 'string', '无法核对原生评论类型');
    // Compare all serializable native payload fields, including future media
    // properties. Runtime folding and comment identity are checked separately.
    const sortedJson = (_, value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
      const sorted = Object.create(null);
      Object.keys(value).sort().forEach(k => { sorted[k] = value[k]; });
      return sorted;
    };
    const payload = Object.create(null);
    Object.keys(comment).forEach(k => {
      if (k !== 'collapsed' && k !== 'commentId') payload[k] = comment[k];
    });
    requireValue(payload.type === comment.type, '原生评论尚不能序列化核验');
    const json = JSON.stringify(payload, sortedJson);
    return digest(json);
  }
  // Successive single-card merges can promote the same physical child through
  // several recorded ancestors. Only a single ancestry chain proves its owner.
  function reconcilePromotedChildren(nodes) {
    const byId = new Map(nodes.map(node => [node.id, node]));
    const owners = new Map();
    for (const node of nodes) for (const child of node.retainedChildren || []) {
      if (!owners.has(child.id)) owners.set(child.id, []);
      owners.get(child.id).push(node);
    }
    for (const [childId, claims] of owners) {
      if (claims.length < 2) continue;
      // Records put parents before descendants. Do not infer ownership between
      // siblings, independent roots, or duplicate entries on the same owner.
      const deepest = claims[claims.length - 1];
      const ancestors = new Set();
      for (let current = byId.get(deepest.parentId); current; current = byId.get(current.parentId)) {
        ancestors.add(current);
      }
      const promoted = claims.slice(0, -1);
      if (new Set(claims).size !== claims.length || !promoted.every(node => ancestors.has(node))) continue;
      for (const node of promoted) {
        node.retainedChildren = node.retainedChildren.filter(child => child.id !== childId);
      }
    }
  }
  function readAt(raw, markerIndex, record) {
    requireValue(!record.pending, '上次证明合并尚未完成，请先核对或撤销该次操作');
    requireValue(Array.isArray(record.nodes) && record.nodes.length && Array.isArray(record.entries), '证明结构记录不完整');
    const nodes = new Map();
    for (const spec of record.nodes) {
      requireValue(spec && typeof spec.id === 'string' && !nodes.has(spec.id) && typeof spec.title === 'string' &&
        (spec.parentId === null || nodes.has(spec.parentId)) && Number.isSafeInteger(spec.order) && spec.order >= 0, '证明节点或父子顺序无效');
      requireValue([spec.sourceNoteId, spec.beforeSiblingId, spec.afterSiblingId].every(id => id === undefined || typeof id === 'string'), '同级位置记录无效');
      requireValue(spec.colorIndex === undefined || (Number.isSafeInteger(spec.colorIndex) && spec.colorIndex >= 0), '证明节点颜色无效');
      if (spec.retainedChildren !== undefined) requireValue(Array.isArray(spec.retainedChildren) &&
        spec.retainedChildren.every(child => child && typeof child.id === 'string' && Number.isSafeInteger(child.order) && child.order >= 0), '保留子卡记录无效');
      nodes.set(spec.id, { ...spec, contents: [], headingIndex: null });
    }
    const consumeIndices = [];
    let last = -1;
    for (const entry of record.entries) {
      const index = markerIndex + entry.offset;
      requireValue(Number.isSafeInteger(entry.offset) && entry.offset < 0 && index > last && raw[index] &&
        !isMarker(raw[index].text) && typeof entry.hash === 'string' && entry.hash === signature(raw[index]), '证明内容或顺序已有变化，当前字段已保留');
      if (entry.commentId) requireValue(String(raw[index].commentId || '') === entry.commentId, '证明原生评论标识已有变化');
      requireValue(Array.isArray(entry.parts) && entry.parts.length, '证明内容归属不完整');
      last = index;
      consumeIndices.push(index);
      for (const part of entry.parts) {
        const node = nodes.get(part.id);
        requireValue(node && ['heading', 'content', 'shell'].includes(part.kind), '证明内容归属不明确');
        if (part.kind === 'shell') continue;
        if (part.kind === 'heading') {
          requireValue(node.headingIndex === null && entry.parts.length === 1, '同一证明节点出现多个标题');
          node.headingIndex = index;
        } else {
          requireValue(Number.isSafeInteger(part.order) && part.order >= -1, '证明节点的原始评论顺序无效');
          const content = { index, order: part.order };
          if ('text' in part) {
            requireValue(typeof part.text === 'string' && typeof part.markdown === 'boolean', '证明叶子分段记录无效');
            Object.assign(content, { text: part.text, markdown: part.markdown });
          }
          node.contents.push(content);
        }
      }
      if (entry.parts.length > 1) requireValue(entry.parts.every(part => typeof part.text === 'string'), '证明分段记录不明确');
    }
    for (const node of nodes.values()) {
      node.contents.sort((left, right) => left.order - right.order);
      node.contents.forEach(content => { delete content.order; });
    }
    const resolvedNodes = Array.from(nodes.values());
    reconcilePromotedChildren(resolvedNodes);
    return { key: record.key, markerIndex, nodes: resolvedNodes, consumeIndices };
  }
  // All record offsets are relative to the adjacent native marker. Insertion
  // before the entire group changes no offsets; edits inside it fail closed.
  function resolve(note, managerComments, fieldIndices, template) {
    const raw = Array.from(note.comments || []);
    const markerRawIndices = [];
    raw.forEach((comment, i) => { if (comment && isMarker(comment.text)) markerRawIndices.push(i); });
    if (!markerRawIndices.length) return { groups: [], warnings: [], markerIndices: [], blockedIndices: [] };
    const managers = new Map();
    const ambiguous = new Set();
    const wrappers = typeof template.getSafeComments === 'function' ? template.getSafeComments(note, true) : null;
    for (const row of managerComments || []) {
      const wrapper = wrappers && wrappers[row.index];
      const ri = wrapper && Number.isInteger(wrapper.index) ? wrapper.index : template.getRawCommentIndexForManagerIndex(note, row.index);
      if (Number.isInteger(ri) && ri >= 0) {
        if (managers.has(ri)) ambiguous.add(ri);
        managers.set(ri, row.index);
      }
    }
    const field = new Set(fieldIndices || []);
    const groups = [], warnings = [], markerIndices = [], consumed = new Set(), groupKeys = new Set();
    let blocked = false;
    for (const i of markerRawIndices) {
      const mi = managers.get(i);
      if (field.has(mi)) markerIndices.push(mi);
      try {
        const encoded = unpack(raw[i]);
        const intersects = Array.isArray(encoded.entries) && encoded.entries.some(e => e && field.has(managers.get(i + e.offset)));
        if (!encoded.pending && !field.has(mi) && !intersects) continue;
        const g = readAt(raw, i, encoded);
        requireValue(!ambiguous.has(i) && field.has(mi) && g.consumeIndices.every(ri => !ambiguous.has(ri) && field.has(managers.get(ri))), '证明结构记录跨越字段边界');
        requireValue(!groupKeys.has(g.key) && g.consumeIndices.every(ri => !consumed.has(ri)), '证明合并记录之间存在冲突');
        groupKeys.add(g.key);
        g.consumeIndices.forEach(ri => consumed.add(ri));
        g.markerIndex = mi;
        g.consumeIndices = g.consumeIndices.map(i => managers.get(i));
        for (const node of g.nodes) {
          if (node.headingIndex !== null) node.headingIndex = managers.get(node.headingIndex);
          node.contents.forEach(c => { c.index = managers.get(c.index); });
        }
        groups.push(g);
      } catch (error) {
        blocked = true;
        warnings.push(String(error.message || '证明合并记录无法核验'));
      }
    }
    return { groups: blocked ? [] : groups, warnings, markerIndices, blockedIndices: blocked ? [...field] : [] };
  }

  function create(session, sourceNotes) {
    const ids = new Set(sourceNotes.map(note => session.noteId(note)));
    const merged = new Set();
    const dests = new Map();
    const nodeMap = new Map();
    const originals = new Map();
    const absorbed = new Set();
    session.records.forEach(({ note }) => {
      const restoring = session.comments(note).some(c => c && /^<!--mnkb-proof-restore:[a-f0-9]{64}-->$/.test(String(c.text || '').trim()));
      requireValue(!restoring, '证明正在拆回，请先完成或撤销拆回操作');
    });
    function dest(id) {
      if (!dests.has(id)) {
        const key = 'proof-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
        dests.set(id, { nodes: [], key });
      }
      return dests.get(id);
    }
    // Independent of the order exposed by the host's descendant iterator.
    function capture(n) {
      const id = session.noteId(n);
      if (nodeMap.has(id)) return nodeMap.get(id);
      const parent = n.parentNote;
      const pid = session.noteId(parent);
      requireValue(pid, '证明步骤缺少父卡');
      const ancestor = ids.has(pid) ? capture(parent) : null;
      const d = ancestor ? ancestor.dest : dest(pid);
      const siblings = Array.from(parent.childNotes || []).map(child => session.noteId(child));
      const order = siblings.indexOf(id);
      requireValue(order >= 0, '无法确定证明步骤的同级位置');
      const spec = { id: 'n' + d.nodes.length, sourceNoteId: id, parentId: ancestor ? ancestor.spec.id : null, order,
        title: session.valueText(n.noteTitle === undefined ? n.title : n.noteTitle) };
      const color = n.colorIndex === undefined && n.note ? n.note.colorIndex : n.colorIndex;
      if (Number.isSafeInteger(color) && color >= 0) spec.colorIndex = color;
      const retained = Array.from(n.childNotes || []).map((child, order) => ({ id: session.noteId(child), order })).filter(child => !ids.has(child.id));
      if (retained.length) spec.retainedChildren = retained;
      const left = siblings.slice(0, order).reverse().find(sibling => !ids.has(sibling));
      const right = siblings.slice(order + 1).find(sibling => !ids.has(sibling));
      if (left) spec.beforeSiblingId = left;
      if (right) spec.afterSiblingId = right;
      d.nodes.push(spec);
      const owner = { spec, dest: d };
      nodeMap.set(id, owner);
      const rec = session.records.get(id);
      const raw = session.comments(n);
      rec.tokens.forEach((token, i) => {
        token.proofParts = [{ id: spec.id, kind: 'content', order: i }];
        originals.set(id + ':' + i, { text: raw[i].text, markdown: !!raw[i].markdown });
      });
      const assigned = new Set();
      const nestedKeys = new Set();
      raw.forEach((c, i) => {
        if (!isMarker(c.text)) return;
        const inner = readAt(raw, i, unpack(c));
        const remap = new Map();
        requireValue(!nestedKeys.has(inner.key) && inner.consumeIndices.every(index => !assigned.has(index)), '来源卡存在重叠的证明记录');
        nestedKeys.add(inner.key);
        inner.consumeIndices.forEach(index => {
          assigned.add(index);
          rec.tokens[index].proofParts = [];
        });
        for (const node of inner.nodes) {
          const { headingIndex, contents, ...copy } = node;
          copy.id = 'n' + d.nodes.length;
          remap.set(node.id, copy.id);
          copy.parentId = node.parentId === null ? spec.id : remap.get(node.parentId);
          d.nodes.push(copy);
          function assign(index, part) {
            rec.tokens[index].proofParts.push(part);
          }
          if (headingIndex !== null) assign(headingIndex, { id: copy.id, kind: 'heading' });
          for (const [order, content] of contents.entries()) {
            const part = { id: copy.id, kind: 'content', order };
            if ('text' in content) Object.assign(part, { text: content.text, markdown: content.markdown });
            assign(content.index, part);
          }
        }
        // A bare LinkNote inserted by native merge for an empty source is an
        // implementation shell. Preserve its claim across another merge.
        inner.consumeIndices.forEach(index => {
          if (!rec.tokens[index].proofParts.length) rec.tokens[index].proofParts.push({ id: spec.id, kind: 'shell' });
        });
        rec.tokens[i].proofParts = [];
        rec.tokens[i].absorbedProofMarker = true;
        absorbed.add(c.text);
      });
      return owner;
    }
    sourceNotes.forEach(capture);
    function last(record) { return record.tokens[record.tokens.length - 1]; }
    return {
      // Persist the in-progress identity before the first native merge. An
      // interrupted operation cannot subsequently be mistaken for legacy data.
      begin() {
        dests.forEach((d, id) => {
          const n = session.records.get(id).note;
          for (const c of session.comments(n)) if (isMarker(c.text)) {
            requireValue(!unpack(c).pending, '上次证明合并待核对，请先撤销或恢复');
          }
          d.pending = pack({ version: 1, key: d.key, pending: true, nodes: d.nodes });
          n.appendMarkdownComment(d.pending);
          requireValue(session.comments(n).some(c => c.text === d.pending), '无法回读证明合并准备记录');
        });
      },
      heading(parent, source) {
        const rec = session.records.get(session.noteId(parent));
        const owner = nodeMap.get(session.noteId(source));
        if (owner && rec) last(rec).proofParts = [{ id: owner.spec.id, kind: 'heading' }];
      },
      guardMove(record, order) {
        const expected = [];
        let raw;
        order.forEach((from, to) => {
          if (from === to || record.keys[from] !== record.keys[to]) return;
          const a = record.tokens[from], b = record.tokens[to];
          if ((a.commentId && b.commentId) || JSON.stringify(a.proofParts) === JSON.stringify(b.proofParts)) return;
          if (!raw) raw = session.comments(record.note);
          const original = signature(raw[from]);
          requireValue(original !== signature(raw[to]), '重复评论缺少稳定标识，无法确认移动后的证明归属');
          expected.push({ to, original });
        });
        return expected.length ? actual => {
          requireValue(expected.every(e => actual[e.to] && signature(actual[e.to]) === e.original), '证明评论重排未通过核验');
        } : null;
      },
      beforeJoin(parent, indices) {
        const rec = session.records.get(session.noteId(parent));
        return indices.map(i => {
          const token = rec.tokens[i];
          const parts = token.proofParts;
          const source = originals.get(token.originNoteId + ':' + token.originalIndex);
          requireValue(parts && parts.length === 1 && parts[0].kind === 'content' && source && typeof source.text === 'string', '无法验证连续无标题推导的原始边界');
          return { ...parts[0], text: source.text, markdown: source.markdown };
        });
      },
      afterJoin(parent, parts) { last(session.records.get(session.noteId(parent))).proofParts = parts; },
      merged(id) {
        requireValue(ids.has(id) && !merged.has(id), '合并来源与实际操作不一致');
        merged.add(id);
      },
      excerpt(token, id, hasExcerpt) {
        const owner = nodeMap.get(id);
        if (owner) token.proofParts = [{ id: owner.spec.id, kind: hasExcerpt ? 'content' : 'shell', order: -1 }];
      },
      save() {
        requireValue(merged.size === ids.size, '部分来源卡尚未核验合并，保留待恢复记录');
        dests.forEach((d, id) => {
          const rec = session.records.get(id);
          const n = rec.note;
          let raw = session.comments(n);
          // The native merge can insert a bare link to a restored card with no
          // main excerpt. Its title and comments are already in the field.
          for (let i = raw.length - 1; i >= 0; i--) {
            const token = rec.tokens[i], row = raw[i];
            const parts = token.proofParts || [];
            const generatedEmptyLink = token.originalIndex === 'excerpt' && parts.length === 1 &&
              parts[0].kind === 'shell' && row.type === 'LinkNote' &&
              token.originNoteId === String(row.noteid || row.noteId) &&
              Object.keys(row).every(key => emptyLinkFields.has(key));
            if (generatedEmptyLink || (token.absorbedProofMarker && absorbed.has(row.text))) n.removeCommentByIndex(i);
          }
          raw = session.comments(n);
          let marker = raw.findIndex(c => c.text === d.pending);
          requireValue(marker >= 0, '证明合并准备记录已变化');
          let end = -1;
          rec.tokens.forEach((token, i) => { if (token.proofParts && token.proofParts.length) end = i; });
          if (end >= 0) {
            const target = marker > end ? end + 1 : end;
            if (marker !== target) n.moveComment(marker, target);
            marker = target;
          }
          raw = session.comments(n);
          requireValue(raw[marker] && raw[marker].text === d.pending, '无法定位合并记录');
          const entries = [];
          rec.tokens.forEach((token, i) => {
            if (!token.proofParts || !token.proofParts.length) return;
            const entry = { offset: i - marker, hash: signature(raw[i]), parts: token.proofParts };
            if (raw[i].commentId) entry.commentId = String(raw[i].commentId);
            entries.push(entry);
          });
          reconcilePromotedChildren(d.nodes);
          const record = { version: 1, key: d.key, nodes: d.nodes, entries };
          readAt(raw, marker, record);
          const ready = pack(record);
          n.appendMarkdownComment(ready);
          const appended = session.comments(n).length - 1;
          requireValue(session.comments(n)[appended].text === ready, '证明结构记录保存失败');
          if (appended !== marker + 1) n.moveComment(appended, marker + 1);
          requireValue(session.comments(n)[marker + 1].text === ready, '证明结构记录未归位');
          n.removeCommentByIndex(marker);
          raw = session.comments(n);
          requireValue(raw[marker].text === ready, '证明结构记录未通过回读');
          readAt(raw, marker, unpack(raw[marker]));
        });
      }
    };
  }
  return { isMarker, resolve, create };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseProofMergeRecord;
