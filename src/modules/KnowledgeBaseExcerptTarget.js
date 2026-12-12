/* Native note identity, submap classification, and model/view evidence. */
var KnowledgeBaseExcerptTarget = (() => {
  'use strict';
  const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
  const uuid = /^[A-Fa-f0-9]{8}(?:-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12}$/;
  const key = value => uuid.test(value) ? value.toUpperCase() : value;
  const id = note => typeof note?.noteId === 'string' ? note.noteId : '';
  const book = note => typeof note?.notebookId === 'string' ? note.notebookId : '';
  const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const store = () => typeof KnowledgeBaseReadOnlyStore !== 'undefined' ? KnowledgeBaseReadOnlyStore
    : require('./KnowledgeBaseReadOnlyStore');
  function nil(value) {
    return value == null || (typeof value === 'object' &&
      (typeof KnowledgeBaseTemplate !== 'undefined'
        ? KnowledgeBaseTemplate.isNSNullLike(value)
        : ['[object NSNull]', '<null>'].includes(String(value))));
  }
  function list(value) {
    if (typeof value !== 'string' && Number.isSafeInteger(value?.length) && value.length >= 0) return Array.from(value);
    if (typeof value?.objectAtIndex === 'function') {
      const count = typeof value.count === 'function' ? value.count() : value.count;
      if (Number.isSafeInteger(count) && count >= 0) return Array.from({length:count}, (_, i) => value.objectAtIndex(i));
    }
    return null;
  }
  function mapIdOf(raw) {
    if (!validId(id(raw)) || !validId(book(raw))) return null;
    const owner = raw.childMindMap, map = id(owner);
    if (nil(owner)) return '';
    return validId(map) && key(map) !== key(id(raw)) && book(owner) === book(raw) ? map : null;
  }
  function explainWritable(raw, requestedId, expectedTopic, rejectSummary = true) {
    if (!raw) return 'missing';
    const noteId = rejectSummary ? id(raw) : String(raw.noteId);
    const topic = rejectSummary ? book(raw) : raw.notebookId && String(raw.notebookId);
    if (noteId !== requestedId) return 'identity_mismatch';
    if (!topic || (expectedTopic !== null && topic !== expectedTopic)) return 'study_set_mismatch';
    if (raw.hidden) return 'hidden';
    if (raw.flashcard) return 'flashcard';
    if (raw.groupNoteId) return 'grouped';
    if (raw.originNoteId && String(raw.originNoteId) !== requestedId) return 'reference';
    if (rejectSummary && raw.summary) return 'summary';
    return null;
  }
  const pairKey = raw => JSON.stringify([id(raw),book(raw)]);
  function reverseMembers(raws) {
    const entries = new Set();
    for (const raw of raws) {
      const map = mapIdOf(raw);
      if (map) entries.add(JSON.stringify([map,book(raw)]));
    }
    return entries;
  }
  function isEntrance(raw, reverse) {
    return reverse?.has(pairKey(raw)) || list(raw.childNotes)?.some(child => mapIdOf(child) === id(raw) &&
      book(child) === book(raw));
  }
  // Unary + keeps the study-set filter while excluding it from index selection.
  const pointSql = 'SELECT ZNOTEID,ZTOPICID,typeof(ZZINDEX) AS ztype,ZZINDEX,ZCHILDMAPNOTEID,ZNOTE_DATE FROM ZBOOKNOTE WHERE ZNOTEID=? AND +ZTOPICID=? LIMIT 2';
  const fields = ['ZNOTEID','ZTOPICID','ztype','ZZINDEX','ZCHILDMAPNOTEID','ZNOTE_DATE'];
  const check = (ok, reason) => { if (!ok) throw new Error(reason); };
  function nativeDate(raw) {
    const value = raw?.modifiedDate;
    return typeof value?.getTime === 'function' ? value.getTime() : NaN;
  }
  function point(rows, args, map, time) {
    let plan, result;
    try {
      plan = rows('EXPLAIN QUERY PLAN ' + pointSql, args, ['detail'], 8);
      check(plan.length === 1 && /^SEARCH (?:TABLE )?ZBOOKNOTE USING (?:COVERING )?INDEX \S+ \(ZNOTEID=\?\)$/i.test(plan[0].detail || ''),
        'SCHEMA_UNAVAILABLE');
      result = rows(pointSql, args, fields, 2);
    } catch (error) {
      if (/no such (?:table|column)|SCHEMA_UNAVAILABLE/i.test(error.message)) throw new Error('SCHEMA_UNAVAILABLE');
      throw error;
    }
    check(result.length > 0,'ROW_MISSING');
    const row = result[0], bits = Number(row.ZZINDEX);
    check(result.length === 1 && row.ZNOTEID === args[0] && row.ZTOPICID === args[1] && row.ztype === 'integer' &&
      /^-?\d+$/.test(row.ZZINDEX || '') && Number.isInteger(bits) && bits >= -2147483648 && bits <= 4294967295, 'ROW_INVALID');
    // Core Data seconds since 2001-01-01 retain fractional milliseconds for the comparison.
    const timeInStore = (Number(row.ZNOTE_DATE) + 978307200) * 1000;
    check((row.ZCHILDMAPNOTEID ?? '') === map && Number.isFinite(time) &&
      /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(row.ZNOTE_DATE || '') &&
      Number.isFinite(timeInStore) && Math.abs(time - timeInStore) <= 1, 'SNAPSHOT_RACED');
    return (bits & 0x08000000) !== 0;
  }
  function refreshedMembers(deps, context, pending) {
    const topic = deps.getTopic();
    const notes = list(topic?.notes);
    check(topic?.topicId === context.studySetId && notes, 'SNAPSHOT_RACED');
    const byNote = new Map(), byOwner = new Map();
    const add = (index, key, member) => {
      if (!index.has(key)) index.set(key,[]);
      index.get(key).push(member);
    };
    for (const member of notes) {
      add(byNote,pairKey(member),member);
      const owner = member?.childMindMap;
      if (nil(owner)) continue;
      const claim = pairKey(owner);
      const localClaim = JSON.stringify([id(owner),book(member)]);
      if (pending.has(claim)) add(byOwner,claim,member);
      if (localClaim !== claim && pending.has(localClaim)) add(byOwner,localClaim,member);
    }
    return {byNote,byOwner};
  }
  function recheckEntrance(raw, deps, members) {
    const children = list(raw.childNotes);
    check(children, 'SNAPSHOT_RACED');
    const seen = new Set(), witnesses = new Map();
    for (const child of children) {
      const pair = pairKey(child), map = mapIdOf(child);
      const indexed = members?.byNote.get(pair);
      check(map !== null && book(child) === book(raw) && !seen.has(pair) &&
        (!indexed || (indexed.length === 1 && mapIdOf(indexed[0]) === map)), 'SNAPSHOT_RACED');
      seen.add(pair);
      if (map === id(raw)) witnesses.set(pair,child);
    }
    for (const child of members?.byOwner.get(pairKey(raw)) || []) {
      const pair = pairKey(child);
      check(mapIdOf(child) === id(raw) && book(child) === book(raw) &&
        members.byNote.get(pair).length === 1 && (!seen.has(pair) || witnesses.has(pair)), 'SNAPSHOT_RACED');
      witnesses.set(pair,child);
    }
    if (members) for (const child of witnesses.values()) {
      const fresh = deps.getNote(id(child));
      check(id(fresh) === id(child) && book(fresh) === book(raw) && mapIdOf(fresh) === id(raw), 'SNAPSHOT_RACED');
    }
    return witnesses.size > 0;
  }
  function classifyMany(raws, context, deps, inventory, synchronous = null) {
    const reverse = inventory instanceof Set ? inventory : reverseMembers(inventory || []);
    const pending = new Map();
    const results = raws.map(raw => {
      const noteId = id(raw), studySetId = book(raw), mapId = mapIdOf(raw);
      const result = {noteId, studySetId, mapId, isSubMapRoot:null, evidence:null, unavailableReason:null};
      const pair = pairKey(raw);
      if (mapId === null || !validId(noteId) || !validId(studySetId)) result.unavailableReason = 'row_invalid';
      else if (isEntrance(raw, reverse)) Object.assign(result,{isSubMapRoot:true,evidence:'native_members'});
      else if (synchronous?.some(prior => prior.noteId === noteId && prior.studySetId === studySetId &&
          prior.mapId === mapId && prior.isSubMapRoot === false))
        Object.assign(result,{isSubMapRoot:false,evidence:'synchronous_read'});
      else if (synchronous) result.unavailableReason = 'snapshot_raced';
      else {
        let batch = pending.get(pair);
        if (!batch) {
          batch = {ids:[noteId,studySetId],mapId,time:nativeDate(raw),results:[]};
          pending.set(pair,batch);
        }
        batch.results.push(result);
      }
      return result;
    });
    if (!pending.size) return results;
    let failure = 'store_unavailable';
    const reasons = {OPEN_FAILED:'open_failed', QUERY_FAILED:'query_failed', SCHEMA_UNAVAILABLE:'schema_unavailable',
      ROW_MISSING:'row_missing', ROW_INVALID:'row_invalid', SNAPSHOT_RACED:'snapshot_raced', CLOSE_FAILED:'close_failed',
      PATH_UNAVAILABLE:'store_unavailable', STORE_UNAVAILABLE:'store_unavailable'};
    try {
      check(pending.size <= 8 && typeof deps.getReadOnlyStore === 'function','STORE_UNAVAILABLE');
      const reader = store(), provider = deps.getReadOnlyStore(context);
      const location = reader.resolveStore(provider);
      check(location.root === String(context.database || '').replace(/\/+$/, ''),'STORE_UNAVAILABLE');
      failure = 'query_failed';
      const read = reader.withReadSnapshot(provider,location,{},(_db, rows) => [...pending.values()].map(batch => {
        try { return {bit:point(rows,batch.ids,batch.mapId,batch.time)}; }
        catch (error) {
          const reason = reasons[error.message];
          if (['schema_unavailable','row_missing','row_invalid','snapshot_raced'].includes(reason)) return {reason};
          throw error;
        }
      }));
      const currentNotes = [...pending.values()].map(batch => {
        const [requested, topic] = batch.ids;
        const current = deps.getNote(requested);
        check(id(current) === requested && book(current) === topic &&
          mapIdOf(current) === batch.mapId && nativeDate(current) === batch.time &&
          batch.results.every(result => result.mapId === batch.mapId), 'SNAPSHOT_RACED');
        return current;
      });
      // SQLite may still see a zero bit after the native model acquires members.
      const members = inventory && read.some(outcome => outcome.bit === false)
        ? refreshedMembers(deps,context,pending) : null;
      let index = 0;
      for (const batch of pending.values()) {
        let outcome = read[index];
        if (outcome.bit === false) {
          try {
            if (recheckEntrance(currentNotes[index],deps,members)) outcome = {bit:true,evidence:'native_members'};
          } catch (_) { outcome = {reason:'snapshot_raced'}; }
        }
        index++;
        for (const result of batch.results) {
          if (outcome.reason) result.unavailableReason = outcome.reason;
          else Object.assign(result,{isSubMapRoot:outcome.bit,evidence:outcome.evidence || 'sqlite'});
        }
      }
    } catch (error) {
      for (const {results:batch} of pending.values())
        for (const result of batch) result.unavailableReason = reasons[error?.message] || failure;
    }
    return results;
  }

  function parentOf(raw) {
    const parent = raw.parentNote;
    if (nil(parent)) return '';
    return validId(id(parent)) && book(parent) === book(raw) ? id(parent) : null;
  }
  const projectable = raw => !raw.hidden && !raw.flashcard && (!raw.groupNoteId || raw.groupNoteId === id(raw));
  const shape = raw => [id(raw),mapIdOf(raw),parentOf(raw)];
  // Partition violations are collected across the whole study set but only
  // asserted inside the affected closure, so an unrelated residual card can
  // no longer disable a merge. byId keeps exact ids; byKey resolves a parent
  // that differs only in UUID letter case to the same logical card.
  function model(topic, studySet, keepSource = '', members) {
    check(topic?.topicId === studySet,'partition_membership');
    const notes = list(topic.notes);
    check(notes,'partition_membership');
    const byId = new Map(), byKey = new Map(), shapes = new Map(), shapeKeys = new Map();
    const rootSets = new Map(), violations = [], seen = new Set(), reported = new Set();
    const scoped = notes.filter(raw => book(raw) === studySet);
    const record = (noteId,reason,map,parent) => violations.push({noteId:validId(noteId) ? noteId : '',
      reason,mapId:typeof map === 'string' ? map : '',parentId:typeof parent === 'string' ? parent : ''});
    for (const raw of scoped) {
      const [noteId,map,parent] = shape(raw);
      if (!validId(noteId)) { record('', 'invalid_id', map, parent); continue; }
      if (seen.has(key(noteId))) { record(noteId, 'duplicate_id', map, parent); continue; }
      seen.add(key(noteId));
      byId.set(noteId,raw);
      byKey.set(key(noteId),raw);
      if (!projectable(raw) && noteId !== keepSource) continue;
      if (map === null || parent === null) { record(noteId,'invalid_map_or_parent',map,parent); continue; }
      if (map && !parent) record(noteId,'orphan_submap_member',map,parent);
      shapes.set(noteId,[noteId,map,parent]);
      if (!shapeKeys.has(key(noteId))) shapeKeys.set(key(noteId),noteId);
    }
    const rawOf = value => {
      if (!validId(value)) return undefined;
      return byId.get(value) || byKey.get(key(value));
    };
    const shapeOf = value => {
      if (!validId(value)) return undefined;
      const exact = shapes.get(value);
      if (exact) return exact;
      const canonical = shapeKeys.get(key(value));
      return canonical ? shapes.get(canonical) : undefined;
    };
    const reverse = members ?? reverseMembers(scoped);
    for (const [noteId,map,parent] of shapes.values()) {
      if (map && !(shapeOf(map) && isEntrance(rawOf(map),reverse)) && !reported.has(key(map))) {
        reported.add(key(map));
        record(map,'entry_unprojectable',map,'');
      }
      if (parent) {
        const owner = rawOf(parent);
        if (!owner) record(noteId,'parent_missing',map,parent);
        else if (!(key(map) === key(parent) || mapIdOf(owner) === map)) record(noteId,'parent_map_mismatch',map,parent);
      }
      if ((!map && !parent) || (map && key(parent) === key(map))) {
        if (!rootSets.has(map)) rootSets.set(map,[]);
        rootSets.get(map).push(noteId);
      }
    }
    const ordered = new Map(), rootState = new Map();
    function childIds(parent) {
      if (!ordered.has(parent)) {
        const children = list(rawOf(parent)?.childNotes);
        check(children,'ancestor_path');
        const ids = children.map(child => {
          const linked = rawOf(id(child));
          check(validId(id(child)) && book(child) === studySet && linked &&
            equal(shape(child),shape(linked)) && key(parentOf(child)) === key(parent), 'ancestor_path');
          return id(child);
        });
        check(new Set(ids.map(key)).size === ids.length,'ancestor_path');
        ordered.set(parent,ids);
      }
      return ordered.get(parent);
    }
    function roots(map) {
      const members = (rootSets.get(map) || []).slice().sort();
      if (!map) return members;
      return childIds(map).filter(child => shapeOf(child));
    }
    function rootMismatch(map) {
      if (!validId(map)) return false;
      if (!rootState.has(map)) {
        const members = (rootSets.get(map) || []).slice().sort();
        const order = childIds(map).filter(child => shapeOf(child));
        rootState.set(map,!equal(order.slice().sort(),members));
      }
      return rootState.get(map);
    }
    return {notes,byId,byKey,shapes,violations,reverse,childIds,roots,rootMismatch,rawOf,shapeOf};
  }
  // The affected closure is host/source plus their full native parent chains,
  // the proof subtree, the active view and every partition those objects own.
  // Only violations that land inside that closure are asserted.
  function assertClosure(inventory, seeds = {}) {
    const idKeys = new Set(), maps = new Map(), visited = new Set();
    const addId = value => { if (typeof value === 'string' && value) idKeys.add(key(value)); };
    const addMap = value => { if (typeof value === 'string' && value) maps.set(key(value),value); };
    addId(seeds.host); addId(seeds.source); addId(seeds.physical);
    addMap(seeds.hostMap); addMap(seeds.sourceMap); addMap(seeds.mapId); addMap(seeds.viewMap);
    addMap(seeds.view?.mapId);
    for (const value of seeds.ids || []) addId(value);
    for (const value of seeds.maps || []) addMap(value);
    const walk = start => {
      let raw = inventory.rawOf(start), guard = 0;
      while (raw && guard++ < 5000) {
        const [noteId,map,parent] = shape(raw);
        addId(noteId); addMap(map);
        if (!noteId || visited.has(key(noteId))) break;
        visited.add(key(noteId));
        if (!parent) break;
        addId(parent);
        raw = inventory.rawOf(parent);
      }
    };
    walk(seeds.host); walk(seeds.source);
    for (const path of [seeds.hostPath,seeds.sourcePath,seeds.placement?.parentPosition])
      for (const row of path || []) {
        addId(row.noteId); addId(row.parentId); addMap(row.mapId);
        for (const value of row.siblings || []) addId(value);
        for (const value of row.children || []) addId(value);
      }
    for (const [nodeId, , node] of seeds.tree || []) { addId(nodeId); addMap(node?.mapId); }
    for (const node of seeds.view?.nodes || []) { addId(node[0]); addMap(node[1]); }
    for (const [noteId,sh] of inventory.shapes) if (sh[1] && maps.has(key(sh[1]))) addId(noteId);
    for (const map of maps.values()) addId(map);
    const found = [], reported = new Set();
    const push = item => {
      if (!item) return;
      const signature = [item.reason,key(item.noteId),key(item.mapId),key(item.parentId)].join('|');
      if (reported.has(signature)) return;
      reported.add(signature);
      found.push({noteId:String(item.noteId || ''),reason:String(item.reason || ''),
        mapId:String(item.mapId || ''),parentId:String(item.parentId || '')});
    };
    for (const item of inventory.violations)
      if (idKeys.has(key(item.noteId)) || (item.mapId && maps.has(key(item.mapId)))) push(item);
    if (!found.length) for (const map of maps.values())
      if (validId(map) && inventory.rootMismatch(map)) push({noteId:map,reason:'root_set_mismatch',mapId:map,parentId:''});
    if (!found.length) return inventory;
    const error = new Error('partition_membership');
    error.violations = found;
    throw error;
  }
  function ancestry(initial, inventory, read) {
    const path = [], visited = new Set();
    let raw = initial;
    while (raw) {
      const [noteId,map,parent] = shape(raw);
      check(!visited.has(key(noteId)) && visited.size < 5000 && equal(inventory.shapeOf(noteId),shape(raw)),
        'ancestor_path');
      const siblings = parent ? inventory.childIds(parent) : inventory.roots(map);
      check(siblings.includes(noteId),'ancestor_path');
      path.push({noteId,mapId:map,parentId:parent,siblings,children:inventory.childIds(noteId)});
      visited.add(key(noteId));
      raw = parent ? read(parent) : null;
      if (parent) check(key(id(raw)) === key(parent) && book(raw) === book(initial) &&
        equal((list(raw.childNotes) || []).map(id),inventory.childIds(parent)), 'ancestor_path');
    }
    return path;
  }
  function readProjection(native, studySet, inventory) {
    const rows = list(native?.nodes), selected = list(native?.selection);
    check(rows?.length && selected,'view_map_unavailable');
    const nodes = rows.map(node => {
      const raw = node.note?.note || node.note;
      const parent = node.parentNode?.note?.note || node.parentNode?.note;
      const map = mapIdOf(raw);
      check(validId(id(raw)) && book(raw) === studySet && map !== null &&
        (nil(node.parentNode) || (validId(id(parent)) && book(parent) === studySet)), 'view_map_membership');
      if (inventory) check(equal(inventory.shapeOf(id(raw)),shape(raw)),'view_map_membership');
      return [id(raw),map,id(parent)];
    });
    const mapId = nodes[0][1], ids = new Set(nodes.map(node => key(node[0])));
    check(ids.size === nodes.length && nodes.every(node => node[1] === mapId),'view_map_membership');
    const selectionIds = selected.map(node => id(node.note?.note || node.note));
    const focus = value => {
      const raw = value?.note || value;
      check(nil(raw) || (validId(id(raw)) && book(raw) === studySet),'view_map_membership');
      return id(raw);
    };
    check(new Set(selectionIds).size === selectionIds.length && selectionIds.every(value => ids.has(key(value))),
      'view_map_membership');
    return {mapId,nodes,rootOrder:nodes.filter(node => !node[2]).map(node => node[0]),selectionIds,
      focusId:focus(native.focus),visibleFocusId:focus(native.visibleFocus)};
  }
  function verifyProjection(view, inventory) {
    const byId = new Map(view.nodes.map(node => [node[0],node]));
    const connected = new Set(view.rootOrder);
    for (const [noteId,map,parent] of view.nodes) {
      const modelNode = inventory.shapeOf(noteId);
      check(modelNode && map === modelNode[1] && parent === (modelNode[2] === map ? '' : modelNode[2]) &&
        (!parent || byId.has(parent)), 'view_map_membership');
      const path = new Set();
      for (let current = noteId; !connected.has(current); current = byId.get(current)?.[2]) {
        check(current && !path.has(current) && path.size < 5000,'view_map_membership');
        path.add(current);
      }
      for (const seen of path) connected.add(seen);
    }
    // Native projection order reflects rendering and selection. The model
    // keeps the entry card's child order independently in inventory.roots().
    const roots = new Set(inventory.roots(view.mapId));
    const projected = new Set(view.rootOrder);
    check(projected.size === view.rootOrder.length && projected.size === roots.size &&
      [...projected].every(id => roots.has(id)),
      'model_view_root_membership');
    check([view.focusId,view.visibleFocusId].every(noteId => !noteId || inventory.rawOf(noteId)),
      'view_map_membership');
    return view;
  }
  function retireFromView(view, sourceId) {
    return {...view,nodes:view.nodes.filter(([id]) => id !== sourceId),rootOrder:view.rootOrder.filter(id => id !== sourceId)};
  }
  function placementEvidence(inventory, mapIds) {
    const maps = [...new Set(mapIds)].sort();
    return maps.map(map => [map,inventory.roots(map),
      [...inventory.shapes.values()].filter(node => key(node[1]) === key(map)).sort((a,b) => a[0] < b[0] ? -1 : 1)]);
  }
  function retireFromPath(path, sourceId) {
    return path?.map(row => ({...row,siblings:row.siblings.filter(id => id !== sourceId),
      children:row.children.filter(id => id !== sourceId)})) ?? null;
  }

  return {mapIdOf,parentOf,classifyMany,explainWritable,validId,uuid,nil,id,book,list,reverseMembers,isEntrance,model,assertClosure,ancestry,
    readProjection,verifyProjection,retireFromView,placementEvidence,retireFromPath,shape};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseExcerptTarget;
