/* Reconcile verified proof records from successive native merges. */
var KnowledgeBaseProofOrder = (function () {
  'use strict';

  function requireOrder(ok, reason) {
    if (!ok) throw new Error(reason);
  }

  // Stable topological order. A card's original neighbours can disappear in a
  // later merge, but the neighbour's source identity remains in its new record.
  function orderSiblings(rows, physical, source, parent, rootInventoryKnown) {
    const vertices = new Map();
    const orderEdges = new Map();
    const batches = new Map();
    function vertex(key, row, order, batch) {
      const v = { key, row, incoming: 0, next: new Set() };
      vertices.set(key, v);
      if (batch) {
        if (!batches.has(batch)) batches.set(batch, []);
        batches.get(batch).push({ v, order });
      }
      return v;
    }
    function edge(left, right) {
      requireOrder(left && right && left !== right, '证明步骤的同级定位互相矛盾');
      if (!left.next.has(right)) {
        left.next.add(right);
        right.incoming++;
      }
    }
    let previous = null;
    for (const retained of physical) {
      const v = vertex('physical:' + retained.id, null, retained.order, parent && parent.batch);
      if (previous) edge(previous,v);
      previous = v;
    }
    for (const row of rows) vertex(row.node.id,row,row.node.order,row.batch);
    for (const list of batches.values()) {
      list.sort((a,b)=>a.order-b.order);
      for (let i=1;i<list.length;i++) {
        if (list[i-1].order !== list[i].order) edge(list[i-1].v,list[i].v);
      }
    }
    for (const row of rows) {
      const n = row.node, current = vertices.get(n.id);
      for (const [nativeId, left] of [[n.beforeSiblingId,true],[n.afterSiblingId,false]]) {
        if (!nativeId) continue;
        const known = source.get(nativeId);
        if (known && known.node.parentId !== n.parentId) {
          // A single-card merge can temporarily promote children into the root.
          // Once restored beneath their owner, such neighbours share no sibling relation.
          if (known.reparented || row.reparented) continue;
          throw new Error('同级定位指向另一层的证明步骤');
        }
        const k = known ? known.node.id : 'physical:' + nativeId;
        let other = vertices.get(k);
        if (!other) {
          requireOrder(!parent && !rootInventoryKnown, '同级定位卡已移走');
          other = vertex(k,null,0,null);
        }
        if (left) edge(other,current); else edge(current,other);
      }
    }
    const sorted = [];
    const remaining = new Set(vertices.values());
    while (remaining.size) {
      let first;
      for (const v of remaining) if (v.incoming===0) { first=v; break; }
      requireOrder(first, '多批证明的同级位置存在冲突');
      remaining.delete(first); sorted.push(first);
      first.next.forEach(v=>v.incoming--);
    }
    // Runtime only needs anchors that still exist physically. The position of
    // already-merged anchors is expressed by the resolved logical sibling order.
    let right = '';
    for (let i=sorted.length-1;i>=0;i--) {
      const v=sorted[i];
      if (!v.row) right=v.key.slice('physical:'.length);
      else if (right) orderEdges.set(v.key,right);
    }
    let left = '';
    sorted.forEach((v,i)=>{
      if (!v.row) { left=v.key.slice('physical:'.length); return; }
      const n=v.row.node;
      n.order=i;
      delete n.beforeSiblingId;
      delete n.afterSiblingId;
      if (left) n.beforeSiblingId=left;
      if (orderEdges.has(v.key)) n.afterSiblingId=orderEdges.get(v.key);
    });
    if (parent && parent.node.retainedChildren) {
      parent.node.retainedChildren = sorted.flatMap((v,i)=>v.row?[]:[{id:v.key.slice('physical:'.length),order:i}]);
    }
    return sorted.filter(v=>v.row).map(v=>v.row);
  }

  function reconcile(nodes, groupKeys, rootChildIds) {
    const source = new Map(), originalParents = new Map();
    const rows = nodes.map(node=>{
      const row = {node:{...node}, batch:node.mergeBatchKey || groupKeys.get(node.id)};
      originalParents.set(node.id,node.parentId);
      if (node.sourceNoteId) {
        requireOrder(!source.has(node.sourceNoteId), '同一原卡出现在多条证明记录中');
        source.set(node.sourceNoteId,row);
      }
      return row;
    });
    // A previous single-card merge records the original children which the host
    // promoted. If one was merged later, restore it as a new child of its old parent.
    const retained = new Set(), claimed = new Set();
    for (const owner of rows) {
      const keep = [];
      for (const child of owner.node.retainedChildren || []) {
        requireOrder(!claimed.has(child.id), '同一张原子卡有多个上级');
        claimed.add(child.id);
        const captured = source.get(child.id);
        if (captured) {
          requireOrder(captured!==owner, '证明分支出现循环归属');
          const originalParent=originalParents.get(captured.node.id);
          let ancestor=owner.node.id;
          while (ancestor!=null && ancestor!==originalParent) ancestor=originalParents.get(ancestor);
          requireOrder(originalParent===null || ancestor===originalParent, '同一张原子卡有冲突的上级');
          captured.node.parentId=owner.node.id;
          captured.node.order=child.order;
          captured.batch=owner.batch;
          captured.reparented=true;
          delete captured.node.beforeSiblingId;
          delete captured.node.afterSiblingId;
        } else {
          keep.push(child);
          retained.add(child.id);
        }
      }
      if (owner.node.retainedChildren) owner.node.retainedChildren=keep.sort((a,b)=>a.order-b.order);
    }
    const children = new Map();
    rows.forEach(row=>{
      const key=row.node.parentId;
      if (!children.has(key)) children.set(key,[]);
      children.get(key).push(row);
    });
    const fixed=(rootChildIds || []).filter(id=>!retained.has(id)).map((id,order)=>({id,order}));
    const result = [];
    function visit(parent,physical) {
      const siblings=children.get(parent ? parent.node.id : null) || [];
      const ordered=orderSiblings(siblings,physical,source,parent,Array.isArray(rootChildIds));
      for (const row of ordered) {
        result.push(row.node);
        visit(row,row.node.retainedChildren || []);
      }
    }
    visit(null,fixed);
    requireOrder(result.length===nodes.length,'证明的上下级归属存在冲突');
    return result;
  }
  // Record batches are indivisible for removal. An edited or contradictory
  // batch only blocks other batches which cite the same native identities.
  function resolve(nodes,groups,rootChildIds) {
    try {
      return {nodes:reconcile(nodes,groups,rootChildIds),blocked:new Set(),warnings:[]};
    } catch (firstError) {
      const connected = new Map(), uses = new Map();
      function add(key) {
        if (!connected.has(key)) connected.set(key,new Set([key]));
        return connected.get(key);
      }
      for (const n of nodes) {
        const batch = groups.get(n.id);
        let component = add(batch);
        const ids = [n.sourceNoteId,n.beforeSiblingId,n.afterSiblingId,...(n.retainedChildren || []).map(c=>c.id)];
        for (const nativeId of ids.filter(Boolean)) {
          if (uses.has(nativeId)) {
            const other = add(uses.get(nativeId));
            if (other!==component) {
              for (const key of other) {component.add(key);connected.set(key,component);}
            }
          }
          uses.set(nativeId,batch);
        }
      }
      const components = Array.from(new Set(connected.values())), blocked = new Set(), warnings = [];
      for (const keys of components) {
        try { reconcile(nodes.filter(n=>keys.has(groups.get(n.id))),groups,rootChildIds); }
        catch (error) {
          for (const key of keys) blocked.add(key);
          warnings.push(String(error.message || error) + '。相关分支保留在原字段。');
        }
      }
      if (!blocked.size) throw firstError;
      return {nodes:reconcile(nodes.filter(n=>!blocked.has(groups.get(n.id))),groups,rootChildIds),blocked,warnings};
    }
  }
  return {resolve};
})();
if (typeof module==='object' && module.exports) module.exports=KnowledgeBaseProofOrder;
