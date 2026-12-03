/* Synchronous reference facts from SDK-exported SQLite copies; never opens the active database. */
var KnowledgeBaseNativeReferences = (function () {
  'use strict';
  let activeScope = null, lastOwnedPaths = [];
  const columns = ['ZNOTEID', 'ZTOPICID', 'ZZINDEX', 'ZEVERNOTEID', 'ZGROUPNOTEID', 'ZTYPE'];
  const clone = value => JSON.parse(JSON.stringify(value));
  function need(value, message) { if (!value) throw Error(message); }
  function bool(value) { return value === true || value === 1; }
  function id(value) { need(typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value), 'native-reference-invalid-id'); return value; }
  function text(value) { return value == null || KnowledgeBaseTemplate.isNSNullLike(value) ? null : String(value) || null; }
  function numeric(rs, field) {
    const written = text(rs.stringForColumn(field)), value = rs.longLongIntForColumn(field);
    need(written !== null && /^-?\d+$/.test(written) && Number.isSafeInteger(value) && Number(written) === value, 'native-reference-invalid-integer:' + field);
    return value;
  }
  function invoke(fn, api) {
    const result = fn(api);
    need(!result || typeof result.then !== 'function', 'native-reference-scope-must-be-synchronous');
    api.assertActive(); return result;
  }
  function createScope(owner) {
    need(owner && owner.window === MNUtil.currentWindow && MNUtil.currentNotebookId && MNUtil.dbFolder, 'native-reference-context-unavailable');
    need(typeof SQLiteDatabase !== 'undefined' && typeof SQLiteDatabase.databaseWithPath === 'function', 'native-reference-sqlite-unavailable');
    const nativeDB = Database.sharedInstance();
    need(nativeDB && typeof nativeDB.savedb === 'function' && typeof nativeDB.exportNotebookStorePath === 'function', 'native-reference-export-unavailable');
    need(typeof MNUtil.UUID === 'function' && MNUtil.tempFolder, 'native-reference-temporary-directory-unavailable');
    const scope = { owner, window: owner.window, studySetId: id(String(MNUtil.currentNotebookId)), databaseFolder: MNUtil.dbFolder, active: true,
      stores: new Map(), rows: new Map(), allocated: new Set(), cleanupPaths: [], familyByPath: new Map(), unsafeFamilies: new Set(), nativeDB };
    scope.assertActive = function () {
      need(scope.active && scope.window === MNUtil.currentWindow && scope.owner.window === scope.window && String(MNUtil.currentNotebookId) === scope.studySetId && MNUtil.dbFolder === scope.databaseFolder, 'native-reference-scope-expired-or-context-changed');
    };
    function allocate() {
      scope.assertActive();
      const base = String(MNUtil.tempFolder).replace(/\/+$/, ''), token = String(MNUtil.UUID());
      need(base[0] === '/' && /^[A-Za-z0-9-]{8,100}$/.test(token), 'native-reference-invalid-temporary-path');
      const path = base + '/mnkb-native-reference-' + token + '.marginnotes';
      const owned = ['', '-wal', '-shm', '-journal'].map(suffix => path + suffix);
      need(owned.every(p => !MNUtil.isfileExists(p) && !scope.allocated.has(p)), 'native-reference-temporary-path-collision');
      for (const p of owned) { scope.allocated.add(p); scope.familyByPath.set(p, path); }
      scope.cleanupPaths.push(...owned); return path;
    }
    function exportTopic(topicId) {
      scope.assertActive(); id(topicId);
      if (scope.stores.has(topicId)) return scope.stores.get(topicId);
      const path = allocate(), exported = scope.nativeDB.exportNotebookStorePath(topicId, path);
      need(bool(exported) && MNUtil.isfileExists(path), 'native-reference-export-failed');
      const store = { topicId, path, queried: new Set(), schemaChecked: false };
      scope.stores.set(topicId, store); return store;
    }
    function query(database, sql, parameters, consume, closeState) {
      let rs = null;
      try {
        rs = database.executeQueryWithArgumentsInArray(sql, parameters);
        need(rs && typeof rs.next === 'function' && typeof rs.stringForColumn === 'function' && typeof rs.longLongIntForColumn === 'function' && typeof rs.close === 'function', 'native-reference-result-set-unavailable');
        while (rs.next()) consume(rs);
      } finally {
        if (rs) try { need(typeof rs.close === 'function', 'native-reference-result-set-close-unavailable'); rs.close(); }
        catch (error) { closeState.resultSetsClosed = false; throw error; }
      }
    }
    function loadRows(store, ids) {
      scope.assertActive();
      const pending = [...new Set(ids)].filter(value => !store.queried.has(value)); if (!pending.length) return;
      need(scope.allocated.has(store.path) && MNUtil.isfileExists(store.path), 'native-reference-owned-export-missing');
      let database = null, error = null; const closeState = { resultSetsClosed: true };
      try {
        database = SQLiteDatabase.databaseWithPath(store.path);
        need(database && typeof database.open === 'function' && typeof database.executeQueryWithArgumentsInArray === 'function' && typeof database.close === 'function', 'native-reference-sqlite-method-unavailable');
        scope.unsafeFamilies.add(store.path);
        need(bool(database.open()), 'native-reference-export-open-failed');
        if (!store.schemaChecked) {
          let count = 0;
          query(database, 'SELECT name, sql FROM sqlite_master WHERE type = ? AND name = ?', ['table', 'ZBOOKNOTE'], rs => {
            const definition = text(rs.stringForColumn('sql')); count++;
            need(text(rs.stringForColumn('name')) === 'ZBOOKNOTE' && definition && columns.every(column => definition.toUpperCase().includes(column)), 'native-reference-export-schema-unsupported');
          }, closeState);
          need(count === 1, 'native-reference-export-schema-missing'); store.schemaChecked = true;
        }
        for (let start = 0; start < pending.length; start += 200) {
          const batch = pending.slice(start, start + 200), requested = new Set(batch);
          query(database, 'SELECT ' + columns.join(', ') + ' FROM ZBOOKNOTE WHERE ZNOTEID IN (' + batch.map(() => '?').join(',') + ')', batch, rs => {
            const row = { id: text(rs.stringForColumn('ZNOTEID')), studySetId: text(rs.stringForColumn('ZTOPICID')), zzindex: numeric(rs, 'ZZINDEX'),
              originNoteId: text(rs.stringForColumn('ZEVERNOTEID')), groupNoteId: text(rs.stringForColumn('ZGROUPNOTEID')), zType: numeric(rs, 'ZTYPE') };
            need(row.id && row.studySetId && requested.has(row.id), 'native-reference-export-row-identity-mismatch'); id(row.id); id(row.studySetId);
            if (row.originNoteId) id(row.originNoteId); if (row.groupNoteId) id(row.groupNoteId);
            const previous = scope.rows.get(row.id);
            need(!previous || JSON.stringify(previous) === JSON.stringify(row), 'native-reference-conflicting-duplicate-row');
            if (!previous) scope.rows.set(row.id, Object.freeze(row));
          }, closeState);
          for (const value of batch) store.queried.add(value);
        }
      } catch (caught) { error = caught; }
      finally {
        if (database && typeof database.close === 'function') {
          try { need(bool(database.close()), 'native-reference-export-close-failed'); if (closeState.resultSetsClosed) scope.unsafeFamilies.delete(store.path); }
          catch (closeError) { if (!error) error = closeError; }
        }
      }
      if (error) throw error;
    }
    function rowFor(value) {
      scope.assertActive(); id(value);
      if (!scope.rows.has(value)) for (const store of scope.stores.values()) { loadRows(store, [value]); if (scope.rows.has(value)) break; }
      const native = MNUtil.getNoteById(value, false), nativeId = native && text(native.noteId), nativeStudySet = native && text(native.notebookId);
      if (!native || nativeId !== value || !nativeStudySet) return { row: scope.rows.get(value) || null, reason: 'native-note-identity-unavailable' };
      if (!scope.rows.has(value)) loadRows(exportTopic(id(nativeStudySet)), [value]);
      const row = scope.rows.get(value);
      if (!row) return { row: null, reason: 'exported-note-row-missing' };
      if (row.studySetId !== nativeStudySet) return { row, reason: 'native-and-export-study-set-mismatch' };
      if (text(native.originNoteId) !== row.originNoteId || text(native.groupNoteId) !== row.groupNoteId) return { row, reason: 'native-and-export-origin-or-group-mismatch' };
      return { row, reason: null };
    }
    function getInfo(value) {
      scope.assertActive(); id(value);
      const own = rowFor(value), row = own.row;
      const info = { id: value, state: own.reason ? 'unknown' : 'known', reason: own.reason, ownIdentityKnown: !own.reason && !!row, row: row ? clone(row) : null, rawRows: row ? [clone(row)] : [],
        hasReferenceBit8: row ? (row.zzindex & 256) !== 0 : null, originChain: [], originHasReferenceBit8: null };
      if (own.reason || !row) return info;
      const seen = new Set([value]); let origin = row.originNoteId;
      while (origin) {
        if (seen.has(origin) || seen.size >= 128) { info.state = 'unknown'; info.reason = 'native-origin-chain-cycle-or-limit'; return info; }
        seen.add(origin); const current = rowFor(origin);
        if (current.row) info.originChain.push({ ...clone(current.row), hasReferenceBit8: (current.row.zzindex & 256) !== 0 });
        if (current.reason || !current.row) { info.state = 'unknown'; info.reason = current.reason || 'native-origin-chain-incomplete'; return info; }
        origin = current.row.originNoteId;
      }
      if (info.originChain.length) info.originHasReferenceBit8 = info.originChain[0].hasReferenceBit8;
      return info;
    }
    function inventoryIds(inventory) {
      scope.assertActive(); need(Array.isArray(inventory), 'native-reference-inventory-required');
      const ids = [...new Set(inventory.map(value => id(typeof value === 'string' ? value : String(value && (value.id || value.noteId) || ''))))];
      need(ids.length <= 20000, 'native-reference-inventory-too-large');
      return ids;
    }
    function capture(inventory) {
      const ids = inventoryIds(inventory);
      loadRows(scope.stores.get(scope.studySetId), ids); return ids.map(getInfo);
    }
    scope.api = { studySetId: scope.studySetId, databaseFolder: scope.databaseFolder, assertActive: scope.assertActive, getInfo, capture,
      getRawRow(value) { const result = rowFor(value); return result.row ? clone(result.row) : null; } };
    scope.initialize = function () {
      scope.assertActive(); scope.nativeDB.savedb(); exportTopic(scope.studySetId);
      const notebook = MNUtil.currentNotebook;
      need(notebook && Array.isArray(notebook.notes), 'native-reference-inventory-unavailable');
      loadRows(scope.stores.get(scope.studySetId), inventoryIds(notebook.notes));
    };
    return scope;
  }
  function cleanup(scope) {
    const failures = [];
    for (const path of scope.cleanupPaths.slice().reverse()) if (MNUtil.isfileExists(path)) {
      if (scope.unsafeFamilies.has(scope.familyByPath.get(path))) { failures.push('open-export:' + path); continue; }
      try {
        need(typeof MNUtil.writeText === 'function' && typeof MNUtil.readText === 'function', 'native-reference-temporary-scrub-unavailable');
        need(MNUtil.writeText(path, '') === true && MNUtil.readText(path) === '', 'native-reference-temporary-scrub-unverified');
      } catch (error) { failures.push(String(error.message || error)); }
    }
    need(failures.length === 0, scope.unsafeFamilies.size ? 'native-reference-export-still-open' : 'native-reference-temporary-cleanup-unverified');
  }
  function withScope(owner, fn) {
    need(typeof fn === 'function', 'native-reference-callback-required');
    if (activeScope) { need(activeScope.owner === owner, 'native-reference-scope-owner-mismatch'); activeScope.assertActive(); return invoke(fn, activeScope.api); }
    const scope = createScope(owner); activeScope = scope;
    let result, error = null;
    try { scope.initialize(); result = invoke(fn, scope.api); }
    catch (caught) { error = caught; }
    finally {
      scope.active = false; activeScope = null;
      try { cleanup(scope); } catch (cleanupError) { if (!error) error = cleanupError; else error.cleanupError = String(cleanupError.message || cleanupError); error.temporaryPaths = scope.cleanupPaths.filter(path => MNUtil.isfileExists(path)); }
      lastOwnedPaths = scope.cleanupPaths.filter(path => MNUtil.isfileExists(path));
    }
    if (error) throw error; return result;
  }
  return { withScope, getLastOwnedPaths: () => lastOwnedPaths.slice() };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseNativeReferences;
