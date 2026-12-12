/* A synchronous read transaction against the host's active SQLite WAL. */
var KnowledgeBaseReadOnlyStore = (() => {
  'use strict';
  function need(ok, code) { if (!ok) throw new Error(code); }
  const attributes = (fm, path) => fm.attributesOfItemAtPath(path);
  const type = record => typeof record?.objectForKey === 'function'
    ? record.objectForKey('NSFileType') : record?.NSFileType;
  function nativeProvider() {
    return {
      root: () => MNUtil.dbFolder,
      fm: NSFileManager.defaultManager(),
      database: uri => SQLiteDatabase.databaseWithPath(uri),
      canonical: path => NSURL.fileURLWithPath(path)?.URLByResolvingSymlinksInPath()?.path,
    };
  }
  function resolveStore(provider, strict = true) {
    const {fm} = provider;
    const root = String(provider.root() || '').replace(/\/+$/, '');
    need(root.startsWith('/') && (!strict || !/(?:^|\/)\.{1,2}(?:\/|$)|\u0000/.test(root)), 'PATH_UNAVAILABLE');
    const name = 'MarginNotes.sqlite';
    const isFile = root.endsWith('/' + name);
    const direct = isFile ? root : root + '/' + name;
    let source = direct;
    if (!fm.fileExistsAtPath(direct)) {
      const found = new Set();
      if (!isFile || !strict) for (const parent of [root, root + '/MN4NotebookDatabase']) {
        if (!fm.isDirectoryAtPath(parent)) continue;
        const entries = fm.contentsOfDirectoryAtPath(parent);
        need(!strict || entries != null, 'STORE_UNAVAILABLE');
        for (const child of Array.from(entries || [])) {
          if (!/^\d+$/.test(child)) continue;
          const file = parent + '/' + child + '/' + name;
          if (fm.fileExistsAtPath(file)) found.add(file);
        }
      }
      need(found.size === 1, 'STORE_UNAVAILABLE');
      source = [...found][0];
    }
    const canonical = strict ? provider.canonical?.(source) || '' : source;
    if (strict) {
      const scope = provider.canonical?.(root);
      need(type(attributes(fm, source)) === 'NSFileTypeRegular' && scope?.startsWith('/') &&
        (isFile ? scope === canonical : canonical.startsWith(scope + '/')), 'STORE_UNAVAILABLE');
    }
    return {root, source, canonical};
  }

  function readRows(db, sql, args, fields, limit = Infinity, strict = true) {
    const rs = db.executeQueryWithArgumentsInArray(sql, args);
    need(rs, 'QUERY_FAILED');
    const rows = [];
    try {
      while (rs.next()) {
        need(rows.length < limit, 'QUERY_FAILED');
        const row = {};
        for (const field of fields) row[field] = rs.stringForColumn(field) ?? null;
        rows.push(row);
      }
      need([0,100,101].includes(db.lastErrorCode()), 'QUERY_FAILED');
      return rows;
    } finally {
      try {
        const closed = rs.close();
        need(!strict || (closed !== false && closed !== 0), 'CLOSE_FAILED');
      }
      catch (error) { if (!strict) throw error; throw new Error('CLOSE_FAILED'); }
    }
  }

  function withReadSnapshot(provider, store, options, read) {
    const {strict = true, timeout = 25} = options;
    const {root, source, canonical} = store;
    const stableRoot = () => String(provider.root() || '').replace(/\/+$/, '') === root;
    const readyWal = () => {
      const {fm} = provider;
      try {
        return stableRoot() && provider.canonical(source) === canonical &&
          ['-wal','-shm'].every(suffix => {
            const path = source + suffix;
            return fm.fileExistsAtPath(path) && type(attributes(fm, path)) === 'NSFileTypeRegular' &&
              [true,1].includes(fm.isReadableFileAtPath(path)) && provider.canonical(path) === canonical + suffix;
          });
      } catch (_) { return false; }
    };
    const uri = 'file:' + source.split('/').map(encodeURIComponent).join('/') + '?mode=ro';
    // A read-only SQLite handle can create missing WAL sidecars on first access.
    if (strict) need(readyWal(), 'STORE_UNAVAILABLE');
    let db;
    try { db = provider.database(uri); }
    catch (error) { if (strict) throw new Error('OPEN_FAILED'); throw error; }
    need(db, 'OPEN_FAILED');
    const rows = (sql, args, fields, max) => readRows(db, sql, args, fields, max, strict);
    const scalar = (pragma, field) => rows('PRAGMA ' + pragma, [], [field], 1)[0]?.[field];
    let transaction = false;
    try {
      const flags = typeof db.openWithFlags === 'function';
      if (strict) {
        if (!flags) need(!provider.fm.fileExistsAtPath('file:'), 'OPEN_FAILED');
        need(readyWal(), 'STORE_UNAVAILABLE');
      }
      try { need(flags ? db.openWithFlags(1) : db.open(), 'OPEN_FAILED'); }
      catch (error) { if (strict) throw new Error('OPEN_FAILED'); throw error; }
      if (strict) {
        need(readyWal(), 'STORE_UNAVAILABLE');
        const main = rows('PRAGMA database_list', [], ['name','file'], 4).filter(row => row.name === 'main');
        let openedPath;
        try { if (main.length === 1 && main[0].file?.startsWith('/')) openedPath = provider.canonical(main[0].file); }
        catch (_) { /* An unverifiable SQLite path cannot identify the host store. */ }
        need(openedPath === canonical, 'OPEN_FAILED');
      }
      need(db.executeStatements('PRAGMA query_only = ON') &&
        scalar('query_only', 'query_only') === '1', 'READ_ONLY_FAILED');
      need(db.executeStatements('PRAGMA busy_timeout = ' + timeout), 'BUSY_TIMEOUT_FAILED');
      need(db.executeStatements('PRAGMA temp_store = MEMORY'), 'TEMP_STORE_FAILED');
      if (strict) need(readyWal(), 'STORE_UNAVAILABLE');
      const version = strict ? scalar('data_version', 'data_version') : null;
      if (strict) need(/^\d+$/.test(version || ''), 'SNAPSHOT_RACED');
      need(db.executeStatements('BEGIN DEFERRED'), 'QUERY_FAILED');
      transaction = true;
      need(String(scalar('journal_mode', 'journal_mode')).toLowerCase() === 'wal', 'NOT_WAL');
      const result = read(db, rows);
      if (strict) {
        need(db.executeStatements('ROLLBACK'), 'CLOSE_FAILED');
        transaction = false;
        need(readyWal() && scalar('data_version', 'data_version') === version, 'SNAPSHOT_RACED');
      }
      return result;
    } finally {
      try {
        if (strict && transaction) {
          try { need(db.executeStatements('ROLLBACK'), 'CLOSE_FAILED'); }
          catch (_) { throw new Error('CLOSE_FAILED'); }
        }
      } finally {
        try { need(db.close(), 'CLOSE_FAILED'); }
        catch (error) { if (!strict) throw error; throw new Error('CLOSE_FAILED'); }
      }
    }
  }
  return {nativeProvider, resolveStore, withReadSnapshot, readRows};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseReadOnlyStore;
