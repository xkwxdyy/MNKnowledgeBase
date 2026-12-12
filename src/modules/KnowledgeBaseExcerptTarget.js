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
  function model(topic, studySet, keepSource = '', members) {
    check(topic?.topicId === studySet,'partition_membership');
    const notes = list(topic.notes);
    check(notes,'partition_membership');
    const byId = new Map(), occupied = new Set(), shapes = new Map(), rootSets = new Map();
    const scoped = notes.filter(raw => book(raw) === studySet);
    for (const raw of scoped) {
      const [noteId,map,parent] = shape(raw);
      check(validId(noteId) && !occupied.has(key(noteId)),'partition_membership');
      occupied.add(key(noteId));
      byId.set(noteId,raw);
      if (!projectable(raw) && noteId !== keepSource) continue;
      check(map !== null && parent !== null && (!map || parent),'partition_membership');
      shapes.set(noteId,[noteId,map,parent]);
    }
    const reverse = members ?? reverseMembers(scoped);
    for (const [noteId,map,parent] of shapes.values()) {
      if (map) check(shapes.has(map) && isEntrance(byId.get(map),reverse),'partition_membership');
      if (parent) {
        const owner = byId.get(parent);
        check(owner && (map === parent || mapIdOf(owner) === map),'partition_membership');
      }
      if ((!map && !parent) || (map && parent === map)) {
        if (!rootSets.has(map)) rootSets.set(map,[]);
        rootSets.get(map).push(noteId);
      }
    }
    const ordered = new Map();
    function childIds(parent) {
      if (!ordered.has(parent)) {
        const children = list(byId.get(parent)?.childNotes);
        check(children,'ancestor_path');
        const ids = children.map(child => {
          check(validId(id(child)) && book(child) === studySet && byId.has(id(child)) &&
            equal(shape(child),shape(byId.get(id(child)))) && parentOf(child) === parent, 'ancestor_path');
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
      const order = childIds(map).filter(child => shapes.has(child));
      check(equal(order.slice().sort(),members),'partition_membership');
      return order;
    }
    return {notes,byId,shapes,reverse,childIds,roots};
  }
  function ancestry(initial, inventory, read) {
    const path = [], visited = new Set();
    let raw = initial;
    while (raw) {
      const [noteId,map,parent] = shape(raw);
      check(!visited.has(key(noteId)) && visited.size < 5000 && equal(inventory.shapes.get(noteId),shape(raw)),
        'ancestor_path');
      const siblings = parent ? inventory.childIds(parent) : inventory.roots(map);
      check(siblings.includes(noteId),'ancestor_path');
      path.push({noteId,mapId:map,parentId:parent,siblings,children:inventory.childIds(noteId)});
      visited.add(key(noteId));
      raw = parent ? read(parent) : null;
      if (parent) check(id(raw) === parent && book(raw) === book(initial) &&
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
      if (inventory) check(equal(inventory.shapes.get(id(raw)),shape(raw)),'view_map_membership');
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
      const modelNode = inventory.shapes.get(noteId);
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
    check([view.focusId,view.visibleFocusId].every(noteId => !noteId || inventory.byId.has(noteId)),
      'view_map_membership');
    return view;
  }
  function retireFromView(view, sourceId) {
    return {...view,nodes:view.nodes.filter(([id]) => id !== sourceId),rootOrder:view.rootOrder.filter(id => id !== sourceId)};
  }
  function placementEvidence(inventory, mapIds) {
    const maps = [...new Set(mapIds)].sort();
    return maps.map(map => [map,inventory.roots(map),
      [...inventory.shapes.values()].filter(node => node[1] === map).sort((a,b) => a[0] < b[0] ? -1 : 1)]);
  }
  function retireFromPath(path, sourceId) {
    return path?.map(row => ({...row,siblings:row.siblings.filter(id => id !== sourceId),
      children:row.children.filter(id => id !== sourceId)})) ?? null;
  }

  return {mapIdOf,parentOf,classifyMany,explainWritable,validId,uuid,nil,id,book,list,reverseMembers,isEntrance,model,ancestry,
    readProjection,verifyProjection,retireFromView,placementEvidence,retireFromPath,shape};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseExcerptTarget;
