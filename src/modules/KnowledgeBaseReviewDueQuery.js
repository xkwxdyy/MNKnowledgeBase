// SUNSET: 2026-12-20. Retain only if real review batches help clean source cards before
// review and independently match the host schedule. Never write cards or scheduler state.
var KnowledgeBaseReviewDueQuery = (() => {
  'use strict';
  const epoch = 978307200, day = 86400;
  const schema = {
    ZBOOKNOTE: ['ZNOTEID','ZTOPICID','ZEVERNOTEID','ZNOTETITLE','ZZINDEX'],
    ZACTIVITY: ['Z_PK','ZNOTEID','ZTOPICID','ZACTION','ZTIME','ZINFO'],
    ZTOPIC: ['ZTOPICID','ZTITLE']
  };
  // MbBookNote.flashcard and .hidden read bits 15 and 31 of ZZINDEX.
  const sql = `SELECT c.ZNOTEID card, c.ZEVERNOTEID source, s.ZTOPICID topic, s.ZNOTETITLE title,
    a.Z_PK activity, a.ZTIME due, a.ZINFO info
    FROM ZBOOKNOTE c
    LEFT JOIN (SELECT ZNOTEID, MAX(Z_PK) AS max_pk FROM ZACTIVITY
      WHERE ZTOPICID=? AND ZACTION='SpacedRepetition' GROUP BY ZNOTEID) latest ON latest.ZNOTEID=c.ZNOTEID
    LEFT JOIN ZACTIVITY a ON a.Z_PK=latest.max_pk
    LEFT JOIN ZBOOKNOTE s ON s.ZNOTEID=c.ZEVERNOTEID AND (COALESCE(s.ZZINDEX,0) & 2147483648)=0
      AND s.ZTOPICID NOT GLOB 'DELETED_*' AND s.ZTOPICID IN (SELECT ZTOPICID FROM ZTOPIC)
    WHERE c.ZTOPICID=? AND c.ZTOPICID NOT GLOB 'DELETED_*'
      AND (c.ZZINDEX & 2147516416)=32768`;
  function need(ok, code) { if (!ok) throw new Error('BRIDGE_REVIEW_DUE_' + code); }
  function rows(db, query, args, fields) {
    const rs = db.executeQueryWithArgumentsInArray(query, args);
    need(rs, 'QUERY_FAILED');
    const result = [];
    try {
      while (rs.next()) {
        const row = {};
        for (const field of fields) row[field] = rs.stringForColumn(field) ?? null;
        result.push(row);
      }
      need([0,100,101].includes(db.lastErrorCode()), 'QUERY_FAILED');
      return result;
    } finally { rs.close(); }
  }
  function instant(coreTime) {
    if (coreTime == null || coreTime === '' || !Number.isFinite(Number(coreTime))) return null;
    const unixSec = Number(coreTime) + epoch, date = new Date(unixSec * 1000);
    return Number.isFinite(date.getTime()) ? {iso:date.toISOString(), unixSec} : null;
  }
  function schedule(raw) {
    let info;
    try { info = JSON.parse(raw); } catch (_) {}
    const card = info?.card, fsrs = card && typeof card === 'object' && !Array.isArray(card) && Number.isFinite(card.scheduledDays);
    const sm2 = Number.isFinite(info?.ivl) && Number.isFinite(info?.factor);
    const number = x => Number.isFinite(x) ? x : null;
    return {scheduler:fsrs ? 'fsrs' : sm2 ? 'sm2' : 'unknown', lapses:number(card?.lapses), reps:number(card?.reps),
      stability:number(card?.stability), scheduledDays:number(fsrs ? card.scheduledDays : info?.ivl), lastReviewAt:instant(card?.lastReview)};
  }
  function readDeck(db, params, now) {
    for (const [table, required] of Object.entries(schema)) {
      const names = rows(db, 'PRAGMA table_info(' + table + ')', [], ['name']).map(r => r.name);
      const missing = required.filter(k => !names.includes(k));
      need(!missing.length, 'SCHEMA_MISMATCH: ' + table + ' ' + missing.join(','));
    }
    const {deckId, horizonDays, limit, includeNew} = params;
    const decks = rows(db, "SELECT ZTITLE FROM ZTOPIC WHERE ZTOPICID=? AND ZTOPICID NOT GLOB 'DELETED_*'", [deckId], ['ZTITLE']);
    need(decks.length === 1, 'DECK_NOT_FOUND');
    const summary = {deckId, deckTitle:decks[0].ZTITLE || '', snapshotTime:new Date(now).toISOString(), totalCards:0,
      overdueCount:0, dueTodayCount:0, dueWithinHorizonCount:0, newUnreviewedCount:0, deadSourceCount:0};
    const items = [], deadSources = [], seen = new Set();
    const today = Math.floor(now / 1000 / day); // UTC midnight, independent of device time zone and DST.
    for (const row of rows(db, sql, [deckId, deckId], ['card','source','topic','title','activity','due','info'])) {
      need(row.card && !seen.has(row.card), 'AMBIGUOUS_CARD');
      seen.add(row.card);
      const reviewed = row.activity !== null, dueAt = reviewed ? instant(row.due) : null;
      need(!reviewed || dueAt, 'INVALID_ACTIVITY_TIME');
      const days = dueAt && Math.floor(dueAt.unixSec / day) - today;
      const bucket = !reviewed ? 'new' : days < 0 ? 'overdue' : days === 0 ? 'due_today' : days <= horizonDays ? 'due_soon' : 'future';
      const base = {cardNoteId:row.card, sourceNoteId:row.source, dueAt, bucket};
      summary.totalCards++;
      if (bucket === 'overdue') summary.overdueCount++;
      if (bucket === 'due_today') summary.dueTodayCount++;
      if (bucket === 'due_today' || bucket === 'due_soon') summary.dueWithinHorizonCount++;
      if (!reviewed) summary.newUnreviewedCount++;
      if (!row.topic) { summary.deadSourceCount++; deadSources.push(base); continue; }
      if (bucket === 'future' || (!reviewed && !includeNew)) continue;
      items.push({...base, sourceAlive:true, sourceTopicId:row.topic, sourceTitle:row.title || '',
        overdueDays:days < 0 ? -days : 0, ...schedule(row.info)});
    }
    const rank = {due_today:0,due_soon:1,overdue:2,new:3};
    const priority = r => r.bucket === 'overdue' ? r.overdueDays : (r.dueAt?.unixSec || 0);
    items.sort((a,b) => rank[a.bucket]-rank[b.bucket] || priority(a)-priority(b) ||
      (b.lapses || 0)-(a.lapses || 0) || a.cardNoteId.localeCompare(b.cardNoteId));
    deadSources.sort((a,b) => a.cardNoteId.localeCompare(b.cardNoteId));
    return {summary,items:items.slice(0,limit),deadSources};
  }
  function scrubLegacySlot(fm, source) {
    try {
      const temp = typeof NSTemporaryDirectory === 'function' ? NSTemporaryDirectory() : MNUtil.tempFolder;
      if (typeof temp !== 'string' || !temp.startsWith('/')) return;
      const dir = temp.replace(/\/+$/, '') + '/mnkb-review-due-slot';
      if (!fm.fileExistsAtPath(dir)) return;
      const attrs = path => fm.attributesOfItemAtPath(path);
      const get = (record, key) => typeof record?.objectForKey === 'function' ? record.objectForKey(key) : record?.[key];
      const slot = attrs(dir);
      if (get(slot, 'NSFileType') !== 'NSFileTypeDirectory') return;
      // Foundation reports a final symlink's own inode. Skip cleanup if the live
      // directory or any member of its database family cannot be identified.
      const inode = record => {
        const id = String(get(record, 'NSFileSystemFileNumber'));
        return /^[1-9]\d*$/.test(id) ? id : null;
      };
      const parent = attrs(source.slice(0, source.lastIndexOf('/')) || '/');
      if (get(parent, 'NSFileType') !== 'NSFileTypeDirectory' ||
          !inode(parent) || !inode(slot) || inode(parent) === inode(slot)) return;
      const suffixes = ['', '-wal', '-shm', '-journal'];
      const liveFiles = new Set();
      for (const suffix of suffixes) {
        if (suffix && !fm.fileExistsAtPath(source + suffix)) continue;
        const live = attrs(source + suffix);
        if (get(live, 'NSFileType') !== 'NSFileTypeRegular' || !inode(live)) return;
        liveFiles.add(inode(live));
      }
      for (const suffix of suffixes) {
        const path = dir + '/MarginNotes.sqlite' + suffix;
        try {
          if (!fm.fileExistsAtPath(path)) continue;
          const file = attrs(path);
          if (get(file, 'NSFileType') === 'NSFileTypeRegular' && inode(file) && !liveFiles.has(inode(file)) &&
              Number(get(file, 'NSFileReferenceCount')) === 1 &&
              Number(get(file, 'NSFileSize')) > 0) MNUtil.writeText(path, '');
        } catch (_) { /* Another window can remove residue between inspection and cleanup. */ }
      }
    } catch (_) { /* Legacy temporary storage is optional. */ }
  }
  function query(params) {
    const fm = NSFileManager.defaultManager();
    const root = String(MNUtil.dbFolder || '').replace(/\/+$/, '');
    need(root.startsWith('/'), 'PATH_UNAVAILABLE');
    const name = 'MarginNotes.sqlite';
    let source = root.endsWith('/' + name) ? root : root + '/' + name;
    if (!fm.fileExistsAtPath(source)) {
      // Accept a database container only when it identifies one unambiguous store.
      const found = [];
      for (const parent of [root, root + '/MN4NotebookDatabase']) {
        if (!fm.isDirectoryAtPath(parent)) continue;
        for (const child of Array.from(fm.contentsOfDirectoryAtPath(parent) || [])) {
          const file = parent + '/' + child + '/' + name;
          if (/^\d+$/.test(child) && fm.fileExistsAtPath(file)) found.push(file);
        }
      }
      need(found.length === 1, 'STORE_UNAVAILABLE');
      source = found[0];
    }
    scrubLegacySlot(fm, source);
    // FMDB open() uses default flags on 5.1.0. SQLite's URI mode also restricts
    // this connection at open time, before the connection-local query_only guard.
    const uri = 'file:' + source.split('/').map(encodeURIComponent).join('/') + '?mode=ro';
    const db = SQLiteDatabase.databaseWithPath(uri);
    need(db, 'OPEN_FAILED');
    try {
      need(typeof db.openWithFlags === 'function' ? db.openWithFlags(1) : db.open(), 'OPEN_FAILED');
      need(db.executeStatements('PRAGMA query_only = ON') &&
        rows(db, 'PRAGMA query_only', [], ['query_only'])[0]?.query_only === '1', 'READ_ONLY_FAILED');
      need(db.executeStatements('PRAGMA busy_timeout = 1000'), 'BUSY_TIMEOUT_FAILED');
      need(db.executeStatements('PRAGMA temp_store = MEMORY'), 'TEMP_STORE_FAILED');
      // One deferred read transaction pins the same WAL snapshot through schema, deck and cards.
      need(db.executeStatements('BEGIN DEFERRED'), 'QUERY_FAILED');
      const mode = rows(db, 'PRAGMA journal_mode', [], ['journal_mode'])[0]?.journal_mode;
      need(String(mode).toLowerCase() === 'wal', 'NOT_WAL');
      return readDeck(db, params, Date.now());
    } finally { need(db.close(), 'CLOSE_FAILED'); }
  }
  return {query};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseReviewDueQuery;
