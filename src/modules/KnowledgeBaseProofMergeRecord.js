/* Portable provenance for proof merges. Only the native field owns the content. */
var KnowledgeBaseProofMergeRecord = (function () {
  'use strict';
  const prefix = '<!--mnkb-proof-tree:';
  const emptyLinkFields = new Set(['type', 'noteid', 'noteId', 'markdown', 'textFirst', 'collapsed', 'commentId']);
  function isMarker(value) { return typeof value === 'string' && value.trimStart().startsWith(prefix); }
  function requireValue(ok, message) { if (!ok) throw new Error(message); }
  function digest(data) { return KnowledgeBasePlanDigest.sha256(data); }
  const namespace = 'addon.marginnote.extension.mnknowledgebase';
  const treeKey = 'proofTreeRecord';
  const restoreKey = 'proofRestoreMarker';
  const get = (obj, key) => typeof obj?.objectForKey === 'function' ? obj.objectForKey(key) : obj?.[key];
  const values = note => get((note.note || note).options, namespace);
  const value = (note, key) => get(values(note), key);
  function set(note, key, next) {
    const host = note.note || note;
    requireValue(typeof host.setAddonValueForKey === 'function', '宿主不支持证明元数据写入');
    if ((value(note, key) ?? null) === next) return;
    requireValue(host.setAddonValueForKey(next, key) && (value(note, key) ?? null) === next, '证明元数据写入或回读失败');
  }
  function metadataKeys(note) {
    const dict = values(note) || {};
    const keys = typeof dict.allKeys === 'function' ? dict.allKeys() : dict.allKeys;
    return keys ? Array.from(keys, String) : Object.keys(dict);
  }
  function clearCloneMetadata(note) {
    for (const key of metadataKeys(note)) {
      if (key.startsWith(treeKey) || key === restoreKey) set(note,key,null);
    }
  }
  function checked(object) {
    const {checksum, ...record} = object;
    requireValue(checksum === digest(JSON.stringify(record)), '证明合并记录已变化');
    return record;
  }
  function seal(record) { return {...record, checksum: digest(JSON.stringify(record))}; }
  function unpack(raw) {
    const text = String(raw.text || '').trim();
    requireValue(text.endsWith('-->'), '证明结构记录不完整');
    const record = checked(JSON.parse(decodeURIComponent(text.slice(prefix.length, -3))));
    requireValue(record.version === 1 && typeof record.key === 'string' && record.key, '无法识别证明结构记录版本');
    return record;
  }
  function records(note) {
    const pointer = value(note, treeKey);
    if (pointer == null) return [];
    let json = pointer;
    if (pointer.startsWith('chunks:')) {
      const match = /^chunks:([ab]):([1-9][0-9]*):([a-f0-9]{64})$/.exec(pointer);
      requireValue(match && Number.isSafeInteger(Number(match[2])), '证明分片索引无效');
      const parts = [];
      for (let i = 0; i < Number(match[2]); i++) {
        const part = value(note, treeKey + 'Chunk' + match[1] + i);
        requireValue(typeof part === 'string' && part.length, '证明分片缺失');
        parts.push(part);
      }
      json = parts.join('');
      requireValue(digest(json) === match[3], '证明分片校验失败');
    }
    const bundle = checked(JSON.parse(json));
    requireValue(bundle.version === 2 && Array.isArray(bundle.groups), '无法识别证明结构记录版本');
    return bundle.groups.map(object => {
      const group = checked(object);
      requireValue(group.version === 2 && typeof group.key === 'string' && group.key, '证明组记录无效');
      return group;
    });
  }
  // Stage large values in the inactive bank. One verified native key commits
  // the entire revision, leaving the previous revision readable until then.
  function publish(note, groups) {
    const json = groups.length ? JSON.stringify(seal({version:2, groups:groups.map(seal)})) : '';
    const pieces = [];
    let bytes = 0, part = '';
    for (const ch of json) {
      const cp = ch.codePointAt(0), size = cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
      if (bytes + size > 16384) { pieces.push(part); part = ''; bytes = 0; }
      bytes += size; part += ch;
    }
    pieces.push(part);
    const keep = new Set();
    let pointer = json || null;
    if (pieces.length > 1) {
      const bank = String(value(note,treeKey)).startsWith('chunks:a:') ? 'b' : 'a';
      pieces.forEach((chunk,i) => {
        const key = treeKey + 'Chunk' + bank + i;
        set(note,key,chunk); keep.add(key);
      });
      pointer = 'chunks:' + bank + ':' + pieces.length + ':' + digest(json);
    }
    set(note,treeKey,pointer);
    requireValue(JSON.stringify(records(note)) === JSON.stringify(groups), '证明记录回读不一致');
    for (const key of metadataKeys(note)) {
      if (/^proofTreeRecordChunk[ab]\d+$/.test(key) && !keep.has(key)) set(note,key,null);
    }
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
  // Convert native NSData / NSValue properties (e.g. RTF and htmlSize)
  // before the V2 record crosses the JSON boundary.
  function headerSize(comment) {
    const value = comment.htmlSize ?? comment.size;
    if (value == null) return {width:0,height:0};
    const pair = value['NS.sizeval'] ?? value;
    const numbers = typeof pair === 'string' && /\{\s*([^,{}]+),\s*([^{}]+)\}\s*$/.exec(pair);
    const width = numbers ? Number(numbers[1]) : pair.width;
    const height = numbers ? Number(numbers[2]) : pair.height;
    requireValue(Number.isFinite(width) && Number.isFinite(height),'原生证明字段头尺寸无法还原');
    return {width,height};
  }
  function snapshotHeader(row) {
    const data = typeof Database !== 'undefined' && typeof Database.transDictionaryToJSCompatible === 'function'
      ? Database.transDictionaryToJSCompatible(row) : row;
    const comment = JSON.parse(JSON.stringify(data));
    requireValue(comment.type === row.type && typeof comment.text === 'string' && comment.text === row.text &&
      Object.keys(row).every(k => Object.prototype.hasOwnProperty.call(comment,k)),
      '原生证明字段头无法完整保存');
    headerSize(comment);
    return comment;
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
  function nativeIds(note, raw) {
    const host = note.note || note;
    const state = typeof host.commentState === 'function' && host.commentState();
    if (state && state.ok && String(state.noteid) === String(note.noteId) &&
        Array.isArray(state.comments) && state.comments.length === raw.length &&
        state.comments.every((c,i)=>c && c.index===i+1)) return state.comments.map(c=>String(c.commentId || ''));
    return raw.map(c=>String(c.commentId || ''));
  }
  function fieldFor(note, indices) {
    if (typeof KnowledgeBaseTemplate === 'undefined' || !KnowledgeBaseTemplate.parseNoteComments) return '';
    const fields = KnowledgeBaseTemplate.parseNoteComments(note).htmlCommentsObjArr;
    const wrappers = KnowledgeBaseTemplate.getSafeComments(note,true);
    const first = indices[0], end = indices[indices.length-1];
    const matches = fields.filter(f=>{
      const rows = new Set(f.excludingFieldBlockIndexArr.map(i=>wrappers[i]?.index ??
        KnowledgeBaseTemplate.getRawCommentIndexForManagerIndex(note,i)));
      for (let i=first;i<=end;i++) if (!rows.has(i)) return false;
      return true;
    });
    requireValue(matches.length || !fields.length,'证明结构记录跨越字段边界');
    if (!matches.length) return '';
    requireValue(matches.length===1 && fields.filter(f=>f.text===matches[0].text).length===1,'证明字段归属不明确');
    return String(matches[0].text);
  }
  function readAt(raw, markerIndex, record, ids) {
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
      if (entry.commentId) requireValue((ids ? ids[index] : String(raw[index].commentId || '')) === entry.commentId, '证明原生评论标识已有变化');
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
      if (record.version !== 2) delete node.proofHeader;
    }
    const resolvedNodes = Array.from(nodes.values());
    reconcilePromotedChildren(resolvedNodes);
    return { key: record.key, markerIndex, nodes: resolvedNodes, consumeIndices };
  }
  function locate(raw, group, hashes, ids) {
    requireValue(!group.pending, '上次证明合并尚未完成，请先核对或撤销该次操作');
    const entries = group.entries;
    requireValue(Array.isArray(entries) && entries.length && entries[0].delta === 0 &&
      entries.every((e,i) => Number.isSafeInteger(e.delta) && (!i || e.delta > entries[i-1].delta)), '证明组内偏移无效');
    let start = -1;
    function matches(index, entry) {
      if (!raw[index] || (entry.commentId && entry.commentId !== ids[index])) return false;
      if (!hashes.has(index)) hashes.set(index, signature(raw[index]));
      return hashes.get(index) === entry.hash;
    }
    for (let i=0; i<raw.length; i++) {
      if (!entries.every(e=>matches(i + e.delta,e))) continue;
      requireValue(start === -1, '证明内容存在多处匹配');
      start = i;
    }
    requireValue(start >= 0, '证明内容或顺序已有变化');
    const end = start + entries[entries.length-1].delta + 1;
    return readAt(raw,end,{...group,entries:entries.map(e=>({...e,offset:start+e.delta-end}))},ids);
  }
  function orderSpans(spans) {
    spans.sort((a,b)=>a.start-b.start);
    requireValue(spans.every((s,i)=>!i || s.start>spans[i-1].end),'证明组的评论范围重叠');
    return spans;
  }
  function bindings(note, raw) {
    const out = [], hashes = new Map(), keys = new Set(), used = new Set();
    function add(record, group, index) {
      requireValue(!keys.has(group.key) && group.consumeIndices.every(i=>!used.has(i)), '证明合并记录之间存在冲突');
      keys.add(group.key);
      group.consumeIndices.forEach(i=>used.add(i));
      group.markerIndex = index;
      out.push({record,group,index});
    }
    const stored = records(note);
    const ids = stored.length ? nativeIds(note,raw) : [];
    const order = [];
    for (const record of stored) {
      const group = locate(raw,record,hashes,ids);
      if (record.field) requireValue(fieldFor(note,group.consumeIndices)===record.field,'证明结构记录跨越字段边界');
      if (!record.pending) order.push({rank:record.rank,start:group.consumeIndices[0],end:group.consumeIndices[group.consumeIndices.length-1]});
      add(record,group,-1);
    }
    orderSpans(order);
    requireValue(order.every((g,i)=>Number.isSafeInteger(g.rank) && g.rank>=0 && (!i || g.rank>order[i-1].rank)),
      '证明组的顺序已有变化');
    raw.forEach((c,i)=>{
      if (!isMarker(c.text)) return;
      const record = unpack(c);
      const group = readAt(raw,i,record);
      fieldFor(note,group.consumeIndices.concat(i));
      add(record,group,i);
    });
    return out;
  }
  // A restore can leave a verified batch in another field. Translate its
  // legacy offsets against the final card before authorizing marker removal.
  function migrateRemaining(note, raw, removed, retained) {
    const consumed = new Set(removed);
    if (!raw.some((c,i)=>isMarker(c.text) && !consumed.has(i))) return null;
    const remaining = bindings(note,raw).filter(b=>b.index>=0 && !consumed.has(b.index));
    const markers = remaining.map(b=>b.index);
    markers.forEach(i=>consumed.add(i));
    const ids = nativeIds(note,raw), next = [], nextIds = [], positions = new Map();
    raw.forEach((c,i)=>{
      if (consumed.has(i)) return;
      positions.set(i,next.length); next.push(c); nextIds.push(ids[i]);
    });
    const groups = retained.slice();
    for (const {record,group} of remaining) {
      const indices = group.consumeIndices;
      requireValue(indices.length && indices.every(i=>positions.has(i)), '保留的旧证明缺少可核验的内容');
      const entries = record.entries.map(({offset,...entry},j)=>({...entry,
        commentId:entry.commentId || ids[indices[j]],delta:positions.get(indices[j])-positions.get(indices[0])}));
      groups.push({...record,version:2,field:fieldFor(note,indices),entries});
    }
    const hashes = new Map();
    const spans = groups.map(group=>{
      const indices = locate(next,group,hashes,nextIds).consumeIndices;
      return {group,start:indices[0],end:indices[indices.length-1]};
    });
    orderSpans(spans).forEach(({group},rank)=>{group.rank=rank;});
    return {groups,markers};
  }
  function resolve(note, managerComments, fieldIndices, template) {
    const raw = Array.from(note.comments || []);
    if (value(note,treeKey) == null && !raw.some(c=>isMarker(c.text))) {
      return {groups:[],warnings:[],markerIndices:[],blockedIndices:[]};
    }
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
    const groups = [], warnings = [], markerIndices = [];
    raw.forEach((c,i)=>{ if (isMarker(c.text) && field.has(managers.get(i))) markerIndices.push(managers.get(i)); });
    let blocked = false;
    try {
      for (const {group:g,index:i,record} of bindings(note,raw)) {
        const mi = managers.get(i);
        if ((i >= 0 || record.field) && !field.has(mi) && !g.consumeIndices.some(ri=>field.has(managers.get(ri)))) continue;
        requireValue((i < 0 || (!ambiguous.has(i) && field.has(mi))) &&
          g.consumeIndices.every(ri=>!ambiguous.has(ri) && field.has(managers.get(ri))), '证明结构记录跨越字段边界');
        if (g.consumeIndices.length) {
          for (let ri=g.consumeIndices[0];ri<=g.consumeIndices[g.consumeIndices.length-1];ri++)
            requireValue(!ambiguous.has(ri) && field.has(managers.get(ri)), '证明结构记录跨越字段边界');
        }
        g.markerIndex = i < 0 ? -1 : mi;
        g.consumeIndices = g.consumeIndices.map(i => managers.get(i));
        for (const node of g.nodes) {
          if (node.headingIndex !== null) node.headingIndex = managers.get(node.headingIndex);
          if (node.proofHeader) {
            node.proofHeader = {...node.proofHeader, position:node.contents.filter(c => c.order < node.proofHeader.order).length};
          }
          node.contents.forEach(c => { c.index = managers.get(c.index); delete c.order; });
        }
        groups.push(g);
      }
    } catch (error) {
      blocked = true;
      warnings.push(String(error.message || '证明合并记录无法核验'));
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
      requireValue(!restoring && value(note,restoreKey) == null, '证明正在拆回，请先完成或撤销拆回操作');
    });
    function fieldsOf(note) {
      if (typeof KnowledgeBaseTemplate === 'undefined' || !KnowledgeBaseTemplate.parseNoteComments) return [];
      const fields = KnowledgeBaseTemplate.parseNoteComments(note).htmlCommentsObjArr;
      const raw = session.comments(note);
      const headers = raw.map((row,i) => ['HtmlNote','HtmlComment'].includes(row.type) && String(row.text || '').trim() ? i : -1)
        .filter(i => i >= 0);
      requireValue(fields.length === headers.length, '原生字段头无法完整映射');
      if (!fields.length) return [];
      const wrappers = KnowledgeBaseTemplate.getSafeComments(note,true);
      return fields.map((field,i) => {
        const index = wrappers[field.index]?.index ?? KnowledgeBaseTemplate.getRawCommentIndexForManagerIndex(note,field.index);
        requireValue(index === headers[i], '原生字段头位置无法核验');
        return {text:field.text,index};
      });
    }
    const proofFieldOf = note => typeof KnowledgeBaseTemplate !== 'undefined' && KnowledgeBaseTemplate.resolveFieldName
      ? KnowledgeBaseTemplate.resolveFieldName('证明', KnowledgeBaseTemplate.getNoteType(note)) : '证明';
    function dest(id) {
      if (!dests.has(id)) {
        const key = 'proof-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
        const note = session.records.get(id).note;
        requireValue(typeof (note.note || note).setAddonValueForKey === 'function', '宿主不支持证明元数据写入');
        const fields = fieldsOf(note);
        const proofField = proofFieldOf(note);
        const proofCount = fields.filter(f => f.text === proofField).length;
        requireValue(proofCount <= 1, '目标证明字段归属不明确');
        dests.set(id, { nodes: [], key, proofCount });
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
      const innerBindings = bindings(n,raw);
      const fields = fieldsOf(n);
      if (fields.length) {
        requireValue(fields.length === 1 && fields[0].text === proofFieldOf(n) && d.proofCount === 1,
          '嵌套字段无法唯一映射到目标证明字段');
        const rawIndex = fields[0].index;
        requireValue(!innerBindings.some(b => b.group.consumeIndices.includes(rawIndex)), '嵌套证明字段头与证明内容重叠');
        requireValue(raw.length > 1 || session.hasExcerpt(n) || Array.from(n.childNotes || []).some(child => ids.has(session.noteId(child))),
          '空证明字段缺少可映射的内容');
        spec.proofHeader = {order:rawIndex, field:fields[0].text, comment:snapshotHeader(raw[rawIndex])};
        rec.nestedProofHeader = rec.tokens[rawIndex];
        delete rec.tokens[rawIndex].proofParts;
      }
      innerBindings.forEach(({group:inner,index:i}) => {
        const remap = new Map();
        inner.consumeIndices.forEach(index => {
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
          for (const content of contents) {
            const part = { id: copy.id, kind: 'content', order:content.order };
            if ('text' in content) Object.assign(part, { text: content.text, markdown: content.markdown });
            assign(content.index, part);
          }
        }
        // A bare LinkNote inserted by native merge for an empty source is an
        // implementation shell. Preserve its claim across another merge.
        inner.consumeIndices.forEach(index => {
          if (!rec.tokens[index].proofParts.length) rec.tokens[index].proofParts.push({ id: spec.id, kind: 'shell' });
        });
        if (i >= 0) {
          rec.tokens[i].proofParts = [];
          rec.tokens[i].absorbedProofMarker = true;
          absorbed.add(raw[i].text);
        }
      });
      return owner;
    }
    sourceNotes.forEach(capture);
    // Validate every destination before any source title or native card can change.
    dests.forEach((d,id) => {
      const n = session.records.get(id).note;
      const rec = session.records.get(id);
      d.previous = bindings(n,session.comments(n)).map(({group,record,index}) => ({
        record, tokens:group.consumeIndices.map(i=>rec.tokens[i]), marker:rec.tokens[index]
      }));
    });
    function last(record) { return record.tokens[record.tokens.length - 1]; }
    return {
      // Persist the in-progress identity before the first native merge. An
      // interrupted operation cannot subsequently be mistaken for legacy data.
      begin() {
        dests.forEach((d, id) => {
          const n = session.records.get(id).note;
          d.pending = {version:2,key:d.key,pending:true,nodes:d.nodes};
          d.pending.legacy = d.previous.filter(p=>p.marker).map(p=>p.record);
          const staged = records(n).concat(d.pending);
          publish(n,staged);
          d.stagedHash = digest(JSON.stringify(staged));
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
        return indices.flatMap(i => {
          const token = rec.tokens[i];
          const parts = token.proofParts;
          if (parts?.length && parts.every(p=>p.kind==='content' && typeof p.text==='string')) return parts;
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
          const staged = records(n);
          requireValue(digest(JSON.stringify(staged)) === d.stagedHash, '证明合并准备记录已变化');
          const legacy = new Set(d.previous.map(p=>p.marker).filter(Boolean));
          // The native merge can insert a bare link to a restored card with no
          // main excerpt. Its title and comments are already in the field.
          for (let i = raw.length - 1; i >= 0; i--) {
            const token = rec.tokens[i], row = raw[i];
            const parts = token.proofParts || [];
            const generatedEmptyLink = token.originalIndex === 'excerpt' && parts.length === 1 &&
              parts[0].kind === 'shell' && row.type === 'LinkNote' &&
              token.originNoteId === String(row.noteid || row.noteId) &&
              Object.keys(row).every(key => emptyLinkFields.has(key));
            if (legacy.has(token) || generatedEmptyLink || (token.absorbedProofMarker && absorbed.has(row.text))) n.removeCommentByIndex(i);
          }
          raw = session.comments(n);
          const ids = nativeIds(n,raw);
          const previous = d.previous.map(({record,tokens}) => {
            const indices = tokens.map(t=>rec.tokens.indexOf(t));
            const entries = record.entries.map(({offset, ...e},j)=>({...e,commentId:e.commentId || ids[indices[j]],delta:indices[j]-indices[0]}));
            requireValue(indices.every((i,j)=>i>=0 && entries[j].hash===signature(raw[i])), '已有证明在合并时发生变化');
            return {...record,version:2,entries};
          });
          const entries = [];
          let first;
          rec.tokens.forEach((token,i)=>{
            if (!token.proofParts || !token.proofParts.length) return;
            if (first === undefined) first = i;
            entries.push({delta:i-first,hash:signature(raw[i]),commentId:ids[i],parts:token.proofParts});
          });
          reconcilePromotedChildren(d.nodes);
          const groups = previous.concat({version:2,key:d.key,nodes:d.nodes,entries});
          const hashes = new Map(), used = new Set(), positions = [];
          for (const group of groups) {
            const indices = locate(raw,group,hashes,ids).consumeIndices;
            positions.push({group,start:indices[0],end:indices[indices.length-1]});
            const field = fieldFor(n,indices);
            requireValue(!group.field || group.field===field,'证明结构记录跨越字段边界');
            if (field) group.field = field;
            requireValue(indices.every(i=>!used.has(i)), '证明合并记录之间存在冲突');
            indices.forEach(i=>used.add(i));
          }
          orderSpans(positions).forEach(({group},rank)=>{group.rank=rank;});
          publish(n,groups);
        });
      }
    };
  }
  return { isMarker, resolve, create, records, publish, clearCloneMetadata, migrateRemaining, snapshotHeader, headerSize,
    restoreMarker:note=>value(note,restoreKey),
    setRestoreMarker:(note,key)=>set(note,restoreKey,key)
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseProofMergeRecord;
