/* Materialize the proof projection with native comments and a resumable, verified receipt. */
var KnowledgeBaseProofRestore = (function () {
  'use strict';
  const markerPattern = /^<!--mnkb-proof-restore:([a-f0-9]{64})-->$/;
  let busy = false;
  const need = (ok, reason) => { if (!ok) throw new Error('证明拆回：' + reason); };
  const id = n => String(n && n.noteId || '');
  const title = n => String(n.noteTitle == null ? n.title || '' : n.noteTitle);
  const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const copy = v => JSON.parse(JSON.stringify(v));
  const hash = v => KnowledgeBasePlanDigest.sha256(KnowledgeBasePlanCore.canonical(v));
  const keys = n => Array.from(n.childNotes || [], id);
  const own = (o,k) => Object.prototype.hasOwnProperty.call(o,k);
  const path = key => KnowledgeBasePlanRuntime.paths().directory + '/proof-restores/' + key + '.json';
  const latestPath = (note,fieldName) => path('field-' + hash([String(note.notebookId || ''),id(note),fieldName]));
  const marker = key => '<!--mnkb-proof-restore:' + key + '-->';
  function raw(note) {
    const comments = note.comments;
    need(comments && Number.isSafeInteger(comments.length), '无法读取原生评论');
    return Array.from(comments);
  }
  function keyFor(comment) {
    need(comment && comment.type, '无法核对原生评论类型');
    // Clone and native merge can assign fresh comment IDs and ordinary-comment provenance.
    // LinkNote.noteid identifies the referenced card or original PDF excerpt.
    const properties = Object.keys(comment);
    need(properties.includes('type'), '宿主未提供可校验的原生评论内容');
    const value = {};
    for (const k of properties) {
      if (['id','commentId','commentid','created','modified','date','index','collapsed','markdown'].includes(k)) continue;
      if (['noteid','noteId'].includes(k) && comment.type !== 'LinkNote') continue;
      if (comment[k] != null) value[k] = comment[k];
    }
    value.type = String(comment.type);
    value.markdown = !!comment.markdown;
    return hash(copy(value));
  }
  function identities(note,comments) {
    const host = note.note || note;
    let state;
    if (typeof host.commentState === 'function') state = host.commentState();
    if (state && state.ok && String(state.noteid) === id(note) && Array.isArray(state.comments) &&
      state.comments.length === comments.length && state.comments.every((c,i)=>c && c.index===i+1)) {
      return state.comments.map(c=>String(c.commentId || ''));
    }
    return comments.map(c=>String(c.commentId || c.commentid || ''));
  }
  function checkIds(expected,actual) {
    need(actual.length === expected.length && expected.every((v,i)=>!v || v===actual[i]),'重复评论的原生标识或位置已改变');
  }
  function readMarker(note) {
    const matches = raw(note).map((c,index) => ({index, match: markerPattern.exec(String(c.text || '').trim())}))
      .filter(entry => entry.match);
    const native = KnowledgeBaseProofMergeRecord.restoreMarker(note);
    if (native != null) {
      need(!matches.length && typeof native === 'string' && /^[a-f0-9]{64}$/.test(native), '拆回凭据冲突或损坏');
      return {index:-1,key:native};
    }
    need(matches.length <= 1, '发现多份未完成的拆回凭据，请先检查或撤销上次操作');
    return matches.length ? {index:matches[0].index, key:matches[0].match[1]} : null;
  }
  function write(r,initial = false) {
    const location = path(r.plan.key);
    if (initial) KnowledgeBasePlanRuntime.writeJSON(location,r.plan);
    // The raw fingerprints and tree are immutable and can be large. Journal
    // only the newly allocated card IDs and phase on subsequent checkpoints.
    const state = {schema:r.schema,db:r.db,key:r.plan.key,phase:r.phase,created:r.created};
    if (r.pendingColor) state.pendingColor = r.pendingColor;
    if (r.layout) state.layout = r.layout;
    if (r.after) state.after = r.after;
    KnowledgeBasePlanRuntime.writeJSON(location + '.state.json',state);
  }
  function read(note,key) {
    need(/^[a-f0-9]{64}$/.test(key), '恢复凭据无效');
    const location = path(key);
    const r = KnowledgeBasePlanRuntime.readJSON(location + '.state.json');
    if (r) {
      r.plan = KnowledgeBasePlanRuntime.readJSON(location);
      need(r.schema === 1 && r.key === key && r.plan && r.plan.key === key && r.plan.noteId === id(note) &&
        r.plan.notebookId === String(note.notebookId || '') && r.db === String(MNUtil.dbFolder), '恢复凭据与当前卡片不符');
      need(r.plan.key === planKey(r.plan) && Array.isArray(r.created) && r.created.length<=r.plan.nodes.length &&
        r.created.every(k=>typeof k==='string' && k && !r.plan.rootChildren.includes(k)) &&
        new Set(r.created).size===r.created.length && ['building','removing','complete'].includes(r.phase),'恢复凭据内容已改变');
      if (r.pendingColor) {
        const {index,previous} = r.pendingColor;
        need(r.phase==='building' && Number.isInteger(index) && index===r.created.length-1 &&
          (previous===null || Number.isFinite(previous)) && r.plan.nodes[index]?.colorIndex !== undefined,
          '颜色恢复凭据内容已改变');
      }
    }
    return r;
  }
  function planKey(p) {
    return hash([p.noteId,p.notebookId,p.fieldName,p.revision,p.nodes,p.consumeIndices,p.rawIndices,
      p.before,p.originalIds,p.rootChildren,p.expected,p.keepField].concat(p.proofState ? [p.proofState] : []));
  }
  function active(note) {
    const m = readMarker(note);
    if (!m) return null;
    const r = read(note,m.key);
    need(r, '上次拆回尚未结束，请在原设备继续或在宿主撤销。原凭据将保留');
    return r;
  }
  function mapRaw(note,index,array) {
    need(Number.isSafeInteger(index) && index >= 0,'评论索引无效');
    const i = KnowledgeBaseTemplate.getRawCommentIndexForManagerIndex(note,index);
    need(Number.isInteger(i) && i >= 0 && i < array.length, '原生评论索引已失效');
    return i;
  }
  function prepare(note,payload) {
    need(id(note) && payload && id(note) === String(payload.noteId) && payload.field && payload.field.name, '卡片或证明字段已失效');
    const pending = active(note);
    if (pending) {
      need(pending.plan.fieldName === payload.field.name,'请先完成同一卡片上另一个证明字段的拆回');
      return Object.assign(copy(pending.plan),{resuming:true});
    }
    const comments = raw(note), before = comments.map(keyFor);
    const manager = typeof KnowledgeBaseTemplate.getSafeComments === 'function' ? KnowledgeBaseTemplate.getSafeComments(note,true) : [];
    function lookup(index) {
      const m = manager[index];
      return m && Number.isSafeInteger(m.index) && m.index>=0 && m.index<comments.length
        ? m.index : mapRaw(note,index,comments);
    }
    const fieldIndices = payload.field.commentIndices || [];
    const fieldRaw = fieldIndices.map(lookup);
    const latest = KnowledgeBasePlanRuntime.readJSON(latestPath(note,payload.field.name));
    if (latest) {
      const last = read(note,latest.key);
      if (last && last.phase !== 'complete') {
        // Without the on-card marker, only a pristine / fully undone start is safe.
        need(equal(before,last.plan.before) && equal(keys(note),last.plan.rootChildren),
          '上次拆回的原生凭据已被移除，仍有未核实的结果，请撤销上次操作再试');
        need(!last.created.some(k=>MNNote.new(k,false)), '上次拆回仍有已建卡片，请先核对或撤销，避免重复创建');
      }
      if (last && last.phase === 'complete' && equal(fieldRaw.map(i=>before[i]),last.plan.keepField)) {
        verifyOutputs(note,last,last.layout,true);
        return {noteId:id(note),fieldName:payload.field.name,revision:payload.revision,
          nodes:[],consumeIndices:[],warnings:['这份证明已经拆回。原属命题卡的内容仍保留在字段中。']};
      }
    }
    const tree = ProofStructureCore.restorePlan(payload);
    const nodes = copy(tree.nodes), consumeIndices = Array.from(new Set(tree.consumeIndices));
    const rawIndices = consumeIndices.map(lookup);
    need(new Set(rawIndices).size === rawIndices.length,'原生评论位置重复');
    const allowed = new Set(fieldIndices.concat((payload.proofGroups || []).map(g=>g.markerIndex)));
    need(consumeIndices.every(i=>allowed.has(i)), '拆回范围已超出证明字段');
    const groups = KnowledgeBaseProofMergeRecord.records(note);
    const remove = (payload.proofGroups || []).filter(g=>g.markerIndex < 0 && g.consumeIndices.length &&
      g.consumeIndices.every(i=>consumeIndices.includes(i))).map(g=>g.key);
    const beforeGroups = hash(groups);
    const retainedGroups = groups.filter(g=>!remove.includes(g.key));
    const migration = nodes.length && KnowledgeBaseProofMergeRecord.migrateRemaining(note,comments,rawIndices,retainedGroups);
    if (migration) migration.markers.forEach(i=>rawIndices.push(i));
    const consumedRaw = new Set(rawIndices);
    const keepField = fieldRaw.filter(i=>!consumedRaw.has(i)).map(i=>before[i]);
    const owned = new Set(consumeIndices), consumed = new Map(consumeIndices.map((i,j)=>[i,rawIndices[j]]));
    const rootChildren = keys(note), nodeIds = new Set(), retained = new Set();
    for (const n of nodes) {
      need(typeof n.id === 'string' && n.id && !nodeIds.has(n.id) &&
        (n.parentId == null || nodeIds.has(n.parentId)) && typeof n.title === 'string' &&
        Number.isSafeInteger(n.order) && n.order >= 0 && Array.isArray(n.contents),'分支编号、顺序或上级无效');
      need(n.colorIndex === undefined || (Number.isSafeInteger(n.colorIndex) && n.colorIndex >= 0),'记录中的证明卡片颜色无效');
      if (n.proofHeader) {
        const {field,comment,position,order} = n.proofHeader;
        need(typeof field === 'string' && field && Number.isSafeInteger(order) && order >= 0 &&
          Number.isSafeInteger(position) && position >= 0 && position <= n.contents.length &&
          ['HtmlNote','HtmlComment'].includes(comment?.type) && typeof comment.text === 'string',
          '记录中的原生证明字段头无效');
        KnowledgeBaseProofMergeRecord.headerSize(comment);
      }
      nodeIds.add(n.id);
      for (const item of n.contents) {
        need(owned.has(item.index),'直属内容不在已核实的字段范围内');
        if (own(item,'text')) need(typeof item.text === 'string' && item.text.trim() && comments[consumed.get(item.index)].type === 'TextNote','无法拆回合并段落');
      }
      for (const c of n.retainedChildren || []) {
        need(rootChildren.includes(c.id) && !retained.has(c.id) && Number.isInteger(c.order) && c.order >= 0,'待归位的既有子卡已经移动');
        retained.add(c.id);
      }
    }
    const recorded = new Map(nodes.map(node=>[node.id,node]));
    const rootAnchors = rootChildren.filter(k => !retained.has(k));
    for (const n of nodes) {
      const left = n.beforeSiblingId, right = n.afterSiblingId;
      const positions = n.parentId ? (recorded.get(n.parentId).retainedChildren || [])
        .slice().sort((a,b)=>a.order-b.order).map(c=>c.id) : rootAnchors;
      for (const anchor of [left,right].filter(Boolean)) need(positions.includes(anchor),'原同级定位卡已移动');
      if (left && right) need(positions.indexOf(left) < positions.indexOf(right),'原同级定位卡顺序已改变');
    }
    const expected = nodes.map(n=>{
      const rows = n.contents.map(c=>own(c,'text') ?
        keyFor({type:'TextNote',text:c.text,markdown:!!c.markdown}) : before[consumed.get(c.index)]);
      const h = n.proofHeader;
      if (h && Number.isInteger(payload.field.index)) {
        // A common template header may carry native RTF or media. Clone
        // the surviving field header only when its full content matches.
        const i = lookup(payload.field.index), c = comments[i];
        if (['HtmlNote','HtmlComment'].includes(c.type) && !consumedRaw.has(i) &&
            headerKey(KnowledgeBaseProofMergeRecord.snapshotHeader(c)) === headerKey(h.comment)) {
          n.copyProofHeader = true;
          n.contents.splice(h.position,0,{index:payload.field.index});
          rows.splice(h.position,0,before[i]);
        }
      }
      return rows;
    });
    const plan = {noteId:id(note), notebookId:String(note.notebookId || ''), fieldName:payload.field.name,
      revision:String(payload.revision || ''),nodes,consumeIndices,rawIndices,before,originalIds:identities(note,comments),
      rootChildren,expected,keepField,warnings:tree.warnings || []};
    if (groups.length || migration) {
      plan.proofState = {before:beforeGroups,after:hash(migration ? migration.groups : retainedGroups),remove};
      if (migration) plan.proofState.migrated = migration.groups;
    }
    plan.key = planKey(plan);
    return plan;
  }
  function currentById(note,wanted) {
    const n = MNNote.new(wanted,false);
    need(n && id(n) === wanted && String(n.notebookId || '') === String(note.notebookId || ''),'已建卡片或原有子卡无法回读');
    return n;
  }
  function originalKeys(note,key) {
    return raw(note).filter(c=>String(c.text || '') !== marker(key)).map(keyFor);
  }
  function appendSplit(note,c,at) {
    if (c.markdown) note.appendMarkdownComment(c.text,at);
    else note.appendTextComment(c.text,at);
  }
  function headerHtml(c) {
    return c.html || c.text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }
  function headerKey(c) {
    // Native HTML append may materialize defaults that were implicit in
    // older comments. Keep any other native style and media properties.
    const row = {...c, html:headerHtml(c), tag:c.tag ?? '', htmlSize:KnowledgeBaseProofMergeRecord.headerSize(c)};
    delete row.size;
    if (Array.isArray(row.medialst) && !row.medialst.length) delete row.medialst;
    return keyFor(row);
  }
  function verifyHeader(note,header) {
    const all = raw(note), at = header.position;
    need(all[at] && headerKey(KnowledgeBaseProofMergeRecord.snapshotHeader(all[at])) === headerKey(header.comment),
      '新卡的证明字段头内容或样式不符');
    const fields = KnowledgeBaseTemplate.parseNoteComments(note).htmlCommentsObjArr.filter(f=>f.text===header.field);
    const wrappers = KnowledgeBaseTemplate.getSafeComments(note,true);
    need(fields.length === 1 && (wrappers[fields[0].index]?.index ??
      KnowledgeBaseTemplate.getRawCommentIndexForManagerIndex(note,fields[0].index)) === at,
      '新卡的原生证明字段或位置未能核实');
    all.splice(at,1);
    return all;
  }
  function restoreHeaderFold(note,header) {
    if (header.comment.collapsed == null) return;
    const target = !!header.comment.collapsed;
    const host = note.note || note, index = header.position + 1;
    function readState() {
      const state = host.commentState?.();
      const row = state?.comments?.[index-1];
      need(state?.ok && String(state.noteid) === id(note) && row?.index === index &&
        typeof row.collapsed === 'boolean', '原生证明字段头折叠位置或状态无法核实');
      return state;
    }
    const before = readState();
    if (before.comments[index-1].collapsed === target) return;
    const receipt = host.setCommentsCollapsed?.([{index}],target,before.revision);
    need(receipt?.ok && receipt.persisted && readState().comments[index-1].collapsed === target,
      '原生证明字段头折叠状态未写入');
  }
  function fillWithHeader(n,expected,made) {
    const header = n.proofHeader;
    if (!header) return fill(n,expected,made);
    if (n.copyProofHeader) {
      fill(n,expected,made);
      verifyHeader(made,header);
      restoreHeaderFold(made,header);
      return;
    }
    // HTML insertion and positioning are separate native calls. A resumed
    // build may already have the verified header at the tail or in position.
    if (raw(made).length <= expected.length) {
      fill(n,expected,made);
      const c = header.comment;
      made.appendHtmlComment(headerHtml(c), c.text, KnowledgeBaseProofMergeRecord.headerSize(c), c.tag ?? '');
    }
    const rows = raw(made);
    need(rows.length === expected.length + 1,'新卡证明字段头数量不符');
    const at = rows.findIndex(c=>['HtmlNote','HtmlComment'].includes(c.type));
    need((at === header.position || at === rows.length-1) && at >= 0 &&
      headerKey(KnowledgeBaseProofMergeRecord.snapshotHeader(rows[at])) === headerKey(header.comment) &&
      equal(rows.filter((_,i)=>i!==at).map(keyFor),expected),'新卡的证明字段头或正文发生变化');
    if (at !== header.position) made.moveComment(at,header.position);
    need(equal(verifyHeader(made,header).map(keyFor),expected),'回填字段头后正文顺序不符');
    restoreHeaderFold(made,header);
  }
  function fill(n,expected,made) {
    const rows = () => raw(made).map(keyFor);
    const present = rows();
    if (equal(present,expected)) return;
    const native = n.contents.map((c,i)=>({c,i})).filter(x=>!own(x.c,'text'));
    const initial = native.slice().sort((a,b)=>a.c.index-b.c.index).map(x=>expected[x.i]);
    const ordered = native.map(x=>expected[x.i]);
    if (present.length === ordered.length && !equal(present,ordered)) {
      // Replay the deterministic moves in memory until they match the
      // observed checkpoint. Only then continue moving native comments.
      const stage = initial.slice();
      let matched = equal(stage,present);
      ordered.forEach((key,i)=>{
        const at = stage.indexOf(key,i);
        need(at>=i,'提取后的内容顺序无法确认');
        if (at === i) return;
        if (matched) made.moveComment(at,i);
        stage.splice(i,0,stage.splice(at,1)[0]);
        if (!matched) matched = equal(stage,present);
      });
      need(matched,'新卡内容与原生评论不符，原字段内容已保留');
    }
    const parts = n.contents.map((c,i)=>({c,i})).filter(x=>own(x.c,'text'));
    const observed = rows(), stage = ordered.slice();
    let done = 0;
    while (!equal(stage,observed) && done < parts.length) {
      const part = parts[done++]; stage.splice(part.i,0,expected[part.i]);
    }
    need(equal(stage,observed),'新卡内容与原生评论不符，原字段内容已保留');
    for (const part of parts.slice(done)) appendSplit(made,part.c,part.i);
    need(equal(rows(),expected),'新卡的内容、媒体或顺序未能核实');
  }
  function mapChildren(note,r) {
    const plan = r.plan, retained = new Set(plan.nodes.flatMap(n=>(n.retainedChildren||[]).map(c=>c.id)));
    const fixed = plan.rootChildren.filter(i=>!retained.has(i));
    const fixedIds = new Set(fixed), rootKeys = keys(note);
    need(equal(rootKeys.filter(i=>fixedIds.has(i)),fixed),'原有兄弟卡片的顺序已改变');
    const known = new Set(plan.rootChildren.concat(r.created.filter(Boolean)));
    need(rootKeys.every(i=>known.has(i)),'发现无法确认来源的新卡，请先在宿主撤销上次操作，原文已保留');
    const output = new Map(plan.nodes.map((n,i)=>[n.id,r.created[i]]));
    const createdChildren = new Map();
    plan.nodes.forEach((n,i)=>{
      if (!r.created[i] || !n.parentId) return;
      if (!createdChildren.has(n.parentId)) createdChildren.set(n.parentId,[]);
      createdChildren.get(n.parentId).push(r.created[i]);
    });
    plan.nodes.forEach((n,i)=>{
      if (!r.created[i]) return;
      const child = currentById(note,r.created[i]);
      const parent = n.parentId ? output.get(n.parentId) : id(note);
      need([parent,id(note)].includes(id(child.parentNote)),'已建证明卡片的位置发生变化');
      const accepted = new Set((n.retainedChildren||[]).map(c=>c.id).concat(createdChildren.get(n.id) || []));
      need(keys(child).every(k=>accepted.has(k)),'已建证明卡片有新增子卡，原文已保留');
    });
    for (const n of plan.nodes) for (const c of n.retainedChildren || []) {
      const actual = currentById(note,c.id);
      need([id(note),output.get(n.id)].includes(id(actual.parentNote)),'待归位的既有子卡已经移动');
    }
    return {retained,fixed,output};
  }
  function align(note,parent,desired,movable) {
    let next = null;
    for (let i=desired.length-1; i>=0; i--) {
      const key = desired[i], row = currentById(note,key);
      if (movable.has(key)) {
        const children = keys(parent), pos = children.indexOf(key);
        if (pos < 0 || (next ? children[pos+1] !== id(next) : pos !== children.length-1)) {
          if (next) parent.insertChildBefore(row,next);
          else parent.addChild(row);
        }
      }
      next = row;
    }
    need(equal(keys(parent),desired),'子卡片排序回读不一致，证明原文已保留');
  }
  function arrangement(note,r) {
    const {fixed,output} = mapChildren(note,r);
    const specs = r.plan.nodes, byParent = new Map();
    specs.forEach(n=>{
      const pid = n.parentId || null;
      if (!byParent.has(pid)) byParent.set(pid,[]);
      byParent.get(pid).push(n);
    });
    // Roots arrive in field/batch order. Sibling positions restart at zero for each merge batch.
    const lists = [];
    for (const n of specs) {
      const desired = (byParent.get(n.id)||[]).map(c=>({id:output.get(c.id),order:c.order})).concat(n.retainedChildren || []);
      desired.sort((a,b)=>a.order-b.order);
      const ordered=desired.map(c=>c.id);
      for (const child of byParent.get(n.id) || []) {
        const at = ordered.indexOf(output.get(child.id));
        need((!child.beforeSiblingId || ordered.indexOf(child.beforeSiblingId)<at) &&
          (!child.afterSiblingId || ordered.indexOf(child.afterSiblingId)>at), '子卡次序与原同级定位卡不一致');
      }
      lists.push([output.get(n.id),ordered]);
    }
    const desired = fixed.slice(), attached = new Set();
    for (const n of byParent.get(null) || []) {
      const i = n.afterSiblingId ? desired.indexOf(n.afterSiblingId) : desired.length;
      let pos = i;
      if (n.beforeSiblingId && !n.afterSiblingId) {
        pos = desired.indexOf(n.beforeSiblingId)+1;
        while (attached.has(desired[pos])) pos++;
      }
      const k = output.get(n.id);
      desired.splice(pos,0,k); attached.add(k);
    }
    return {lists,root:desired,attached};
  }
  function sameSiblingOrder(parent, expected, allowNewSiblings) {
    const current = keys(parent);
    if (!allowNewSiblings) return equal(current, expected);
    const recorded = new Set(expected);
    return equal(current.filter(k => recorded.has(k)), expected);
  }
  function verifyOutputs(note,r,arr,allowNewSiblings = false) {
    need(arr && Array.isArray(arr.lists) && Array.isArray(arr.root) &&
      arr.lists.length === r.plan.nodes.length && r.created.length === r.plan.nodes.length, '拆回结果的层级记录不完整');
    const createdByNode = new Map(r.plan.nodes.map((node,i)=>[node.id,r.created[i]]));
    for (let i=0;i<r.plan.nodes.length;i++) {
      const n=r.plan.nodes[i], child=currentById(note,r.created[i]);
      need(n.colorIndex === undefined || Number(child.colorIndex) === n.colorIndex,'已建证明卡片的颜色发生变化');
      const withoutHeader = n.proofHeader && verifyHeader(child,n.proofHeader);
      const body = withoutHeader && !n.copyProofHeader ? withoutHeader : raw(child);
      need(title(child) === n.title && equal(body.map(keyFor),r.plan.expected[i]),'已建证明卡片的标题或内容发生变化');
      const expectedParent = n.parentId == null ? id(note) : createdByNode.get(n.parentId);
      const row = arr.lists[i];
      need(Array.isArray(row) && row[0] === id(child) && Array.isArray(row[1]),'拆回结果的子卡记录不完整');
      need(id(child.parentNote) === expectedParent && sameSiblingOrder(child,row[1],allowNewSiblings),'已建卡片的父子关系或顺序发生变化');
    }
    need(sameSiblingOrder(note,arr.root,allowNewSiblings),'命题下的兄弟次序发生变化');
  }
  function build(note,r) {
    mapChildren(note,r);
    for (let i=0;i<r.plan.nodes.length;i++) {
      const n = r.plan.nodes[i];
      let made;
      if (r.created[i]) made = currentById(note,r.created[i]);
      else {
        const native = n.contents.filter(c=>!own(c,'text')).map(c=>c.index).sort((a,b)=>a-b);
        need(new Set(native).size===native.length,'同一节点存在重复原生评论位置');
        made = native.length ? KnowledgeBaseTemplate.extractComments(note,native,{
          cloneChildren:false,inheritLinks:false,createChildUndoGrouping:false
        }) : note.createChildNote({title:'',content:'',notebookId:note.notebookId,colorIndex:n.colorIndex === undefined ? note.colorIndex : n.colorIndex},false);
        need(made && id(made) && id(made.parentNote)===id(note) && !r.plan.rootChildren.includes(id(made)) &&
          !r.created.includes(id(made)),'新的证明卡片无法确认，原字段已保留');
        r.created[i] = id(made);
        if (n.colorIndex !== undefined && Number(made.colorIndex) !== n.colorIndex) {
          const previous = Number(made.colorIndex);
          r.pendingColor = {index:i,previous:Number.isFinite(previous) ? previous : null};
        }
        write(r);
      }
      // A native clone can inherit the parent's addonValues.
      const inherited = KnowledgeBaseProofMergeRecord.records(made);
      const inheritedMarker = KnowledgeBaseProofMergeRecord.restoreMarker(made);
      need(!inherited.length || hash(inherited)===r.plan.proofState?.before,'新卡的证明记录发生变化');
      need(inheritedMarker == null || inheritedMarker===r.plan.key,'新卡存在其他拆回凭据');
      if (inherited.length) KnowledgeBaseProofMergeRecord.publish(made,[]);
      if (inheritedMarker != null) KnowledgeBaseProofMergeRecord.setRestoreMarker(made,null);
      if (n.colorIndex !== undefined && Number(made.colorIndex) !== n.colorIndex) {
        const current = Number(made.colorIndex);
        need(r.pendingColor?.index===i && r.pendingColor.previous===(Number.isFinite(current) ? current : null),
          '已建证明卡片的颜色发生变化');
        made.colorIndex = n.colorIndex;
        need(Number(made.colorIndex)===n.colorIndex,'拆回卡片的颜色未写入');
      }
      if (r.pendingColor?.index===i) {
        delete r.pendingColor;
        write(r);
      }
      need(title(made)==='' || title(made)===n.title,'已建证明卡片标题发生变化');
      fillWithHeader(n,r.plan.expected[i],made);
      if (title(made)!==n.title) made.setTitle(n.title);
    }
    const arr=arrangement(note,r);
    for (const [parent,children] of arr.lists) align(note,currentById(note,parent),children,new Set(children));
    align(note,note,arr.root,arr.attached);
    verifyOutputs(note,r,arr);
    r.layout={lists:arr.lists,root:arr.root};
    r.phase='removing';write(r);
  }
  function consume(note,r) {
    verifyOutputs(note,r,r.layout);
    const indices = r.plan.rawIndices.slice().sort((a,b)=>b-a);
    const expected=r.plan.before.slice(), expectedIds=r.plan.originalIds.slice();
    const legacy = readMarker(note).index >= 0 ? 1 : 0;
    const rows=raw(note), observed=rows.slice(0,rows.length-legacy).map(keyFor);
    const done=expected.length-observed.length;
    need(done>=0 && done<=indices.length,'证明字段在拆回过程中发生变化');
    for (const rawIndex of indices.slice(0,done)) {
      expected.splice(rawIndex,1); expectedIds.splice(rawIndex,1);
    }
    need(equal(observed,expected),'原生评论变化或删除位置不符，已停止清理');
    checkIds(expectedIds,identities(note,rows).slice(0,observed.length));
    const tail=marker(r.plan.key);
    // Native deletion is synchronous. Verify its position, immediate neighbours
    // and row count per step, then compare the entire retained field once.
    for (const rawIndex of indices.slice(done)) {
      const current = note.comments;
      need(current.length === expected.length + legacy && (!legacy || current[current.length-1].text===tail) &&
        keyFor(current[rawIndex])===expected[rawIndex],'源评论或拆回凭据已移位');
      note.removeCommentByIndex(rawIndex);
      expected.splice(rawIndex,1); expectedIds.splice(rawIndex,1);
      const after=note.comments;
      need(after.length===expected.length+legacy && (!legacy || after[after.length-1].text===tail) &&
        (!rawIndex || keyFor(after[rawIndex-1])===expected[rawIndex-1]) &&
        (rawIndex===expected.length || keyFor(after[rawIndex])===expected[rawIndex]), '原生移除回读不符，已停止后续处理');
    }
    need(equal(originalKeys(note,r.plan.key),expected),'源字段清理后回读不一致');
    const finalRows=raw(note);
    checkIds(expectedIds,identities(note,finalRows).slice(0,expected.length));
    r.phase='complete'; r.after=expected; write(r);
  }
  function result(r,alreadyApplied) {
    return {createdCount:r.created.length,removedCount:r.plan.rawIndices.length,alreadyApplied};
  }
  function apply(note,plan,getFreshPayload) {
    need(!busy && id(note)===plan.noteId,'卡片已切换或正在拆回');
    busy=true;
    try {
      let r=active(note);
      if (r) need(r.plan.key===plan.key,'上次拆回与当前请求不一致');
      else {
        const old = read(note,plan.key);
        if (old && old.phase==='complete' && equal(originalKeys(note,plan.key),old.after)) {
          verifyOutputs(note,old,old.layout,true);return result(old,true);
        }
        const fresh=prepare(note,getFreshPayload());
        need(fresh.key===plan.key && fresh.nodes.length>0 && fresh.rawIndices.length>0,'证明已变化或没有可拆回的结构，请重新预览');
        r={schema:1,db:String(MNUtil.dbFolder),phase:'building',created:[],plan:fresh};
      }
      let outcome;
      MNUtil.undoGrouping(()=>{
        if (!readMarker(note)) {
          write(r,true);
          KnowledgeBasePlanRuntime.writeJSON(latestPath(note,r.plan.fieldName),{key:r.plan.key});
          KnowledgeBaseProofMergeRecord.setRestoreMarker(note,r.plan.key);
        }
        const m=readMarker(note);
        need(m && m.key===r.plan.key && (m.index===-1 || m.index===raw(note).length-1),'无法核验拆回凭据');
        const state = r.plan.proofState;
        if (state) {
          const current = hash(KnowledgeBaseProofMergeRecord.records(note));
          need(current===state.before || (r.phase==='complete' && current===state.after),'证明结构记录在拆回期间发生变化');
        }
        if (r.phase==='building') {
          need(equal(originalKeys(note,r.plan.key),r.plan.before),'原字段内容已变化，请撤销或重新预览');
          const original = raw(note);
          checkIds(r.plan.originalIds,identities(note,original).slice(0,r.plan.before.length));
          build(note,r);
        }
        if (r.phase==='removing') consume(note,r);
        need(r.phase==='complete' && equal(originalKeys(note,r.plan.key),r.after),'无法核验拆回完成状态');
        verifyOutputs(note,r,r.layout);
        KnowledgeBasePlanRuntime.writeJSON(latestPath(note,r.plan.fieldName),{key:r.plan.key});
        if (state) {
          const retained = state.migrated || KnowledgeBaseProofMergeRecord.records(note).filter(g=>!state.remove.includes(g.key));
          need(hash(retained)===state.after,'无法核验拆回后的保留证明组');
          KnowledgeBaseProofMergeRecord.publish(note,retained);
        }
        if (m.index >= 0) note.removeCommentByIndex(readMarker(note).index);
        else KnowledgeBaseProofMergeRecord.setRestoreMarker(note,null);
        need(!readMarker(note) && equal(raw(note).map(keyFor),r.after),'完成凭据未能清除');
        outcome=result(r,false);
      },note.notebookId);
      need(outcome,'宿主未执行拆回操作');return outcome;
    } finally { busy=false; }
  }
  return {prepare,apply};
})();
if (typeof module!=='undefined' && module.exports) module.exports=KnowledgeBaseProofRestore;
