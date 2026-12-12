'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const {DatabaseSync} = require('node:sqlite');
const root = fs.mkdtempSync('/tmp/mnkb-due-fixture-'), dbDir = path.join(root,'store #%? 中文'), temp = path.join(root,'temp');
fs.mkdirSync(dbDir); fs.mkdirSync(temp);
const file = path.join(dbDir,'MarginNotes.sqlite');
const source = new DatabaseSync(file);
const now = Date.parse('2026-12-06T23:59:30Z'), midnight = Date.parse('2026-12-06T00:00:00Z')/1000-978307200;
const runtime = fs.readFileSync(resolveRuntimePath('KnowledgeBaseReviewDueQuery.js'), 'utf8');
assert.doesNotMatch(runtime, /NSFileHandle|contentsEqualAtPathAndPath|copyItemAtPath|copyBinary|savedb/);
const slot = path.join(temp, 'mnkb-review-due-slot'), residue = path.join(slot, 'MarginNotes.sqlite');
const suffixes = ['', '-wal', '-shm', '-journal'];
const writes = [], statements = [];
let flagsAvailable = true, fault, openCount = 0, closed = 0, activeSets = 0, store = file;
let capturedSQL, pointReads = 0, connectionCloses = 0, databaseCalls = 0;
const pointQueries = [], pointPlans = [];
const fm = {
  fileExistsAtPath: fs.existsSync,
  isReadableFileAtPath(p) {
    try { fs.accessSync(p,fs.constants.R_OK); return true; }
    catch (_) { return false; }
  },
  isDirectoryAtPath: p => fs.statSync(p, {throwIfNoEntry:false})?.isDirectory(),
  contentsOfDirectoryAtPath: fs.readdirSync,
  attributesOfItemAtPath(p) {
    const s = fs.lstatSync(p);
    return {NSFileType:s.isDirectory() ? 'NSFileTypeDirectory' : s.isFile() ? 'NSFileTypeRegular' : 'NSFileTypeSymbolicLink',
      NSFileReferenceCount:s.nlink, NSFileSize:s.size, NSFileSystemNumber:s.dev, NSFileSystemFileNumber:s.ino};
  }
};
function databaseWithPath(uri) {
  ++databaseCalls;
  const url = new URL(uri);
  assert.equal(decodeURIComponent(url.pathname), store);
  assert.equal(url.search, '?mode=ro');
  let db;
  function open(readOnly) {
    if (fault === 'open_fail') return false;
    db = new DatabaseSync(uri, {readOnly});
    ++openCount;
    // Even FMDB's default-flags branch must open a genuinely read-only handle.
    assert.throws(() => db.exec('CREATE TABLE should_never_exist(x)'), /readonly/);
    return true;
  }
  return {
    ...(flagsAvailable ? {openWithFlags(flags) { assert.equal(flags, 1); return open(true); }} : {}),
    open() { assert(!flagsAvailable); return open(false); },
    executeStatements(sql) {
      statements.push(sql);
      if (fault === 'set' && sql === 'PRAGMA query_only = ON') return false;
      db.exec(sql);
      return true;
    },
    executeQueryWithArgumentsInArray(sql, args) {
      statements.push(sql);
      if (sql.includes('ZCHILDMAPNOTEID')) {
        pointQueries.push([sql,Array.from(args)]);
        assert.match(sql, /WHERE ZNOTEID=\? AND \+ZTOPICID=\? LIMIT 2$/);
        assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout,25);
        if (!sql.startsWith('EXPLAIN')) pointReads++;
      }
      if (sql.startsWith('SELECT c.')) {
        capturedSQL = sql;
        assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout, 1000);
        assert.equal(db.prepare('PRAGMA temp_store').get().temp_store, 2);
        assert.equal(db.prepare('PRAGMA query_only').get().query_only, 1);
        assert.deepEqual(Array.from(args), [args[0], args[0]]);
      }
      const data = db.prepare(sql).all(...args);
      if (sql.startsWith('EXPLAIN QUERY PLAN SELECT ZNOTEID,ZTOPICID')) pointPlans.push(...data.map(row => row.detail));
      if (fault === 'point_race' && sql.startsWith('SELECT ZNOTEID,ZTOPICID')) {
        fault = null;
        source.exec("UPDATE ZBOOKNOTE SET ZZINDEX=134217728 WHERE ZNOTEID='ordinary' AND ZTOPICID='map'");
      }
      if (fault === 'point_throw' && sql.startsWith('SELECT ZNOTEID,ZTOPICID')) throw Error('read exception');
      if (fault === 'wrong_file' && sql === 'PRAGMA database_list') data[0].file = file + '.other';
      if (fault === 'concurrent' && sql.startsWith('SELECT ZTITLE')) {
        source.exec("INSERT INTO ZBOOKNOTE VALUES ('concurrent','deck','s-new',NULL,32768)");
      }
      let n = -1;
      ++activeSets;
      return {next() {
        if (fault === 'step' && sql.startsWith('SELECT c.')) throw Error('interrupted read');
        return ++n < data.length;
      }, stringForColumn(key) {
        if (fault === 'verify' && key === 'query_only') return '0';
        return data[n][key] == null ? null : String(data[n][key]);
      }, close() { --activeSets; if (fault === 'row_close') return false; }};
    },
    lastErrorCode: () => 0,
    close() {
      assert.equal(activeSets, 0);
      ++connectionCloses;
      if (db) { db.close(); ++closed; }
      if (fault === 'close_throw') throw new Error('close exception');
      return fault !== 'close_false';
    }
  };
}
const ctx = vm.createContext({
  Date:class extends Date { static now() { return now; } },
  NSFileManager:{defaultManager:() => fm},
  MNUtil:{dbFolder:dbDir+'/', writeText(p, text) {
    assert.equal(path.dirname(p), slot); assert.equal(text, ''); writes.push(p);
    if (fault === 'guard') return false; // Record any unsafe write without damaging the fixture.
    if (fault === 'scrub' && p === residue) throw Error('unavailable');
    fs.writeFileSync(p, text); return true;
  }},
  NSURL:{fileURLWithPath: path => ({
    URLByResolvingSymlinksInPath: () => ({path:fs.realpathSync(path)}),
  })},
  NSTemporaryDirectory:() => temp+'/', SQLiteDatabase:{databaseWithPath}
});
for (const name of ['KnowledgeBaseReadOnlyStore.js','KnowledgeBaseExcerptTarget.js'])
  vm.runInContext(fs.readFileSync(resolveRuntimePath(name),'utf8'),ctx);
vm.runInContext(runtime, ctx);
function query(overrides = {}) {
  statements.length = 0;
  try { return JSON.parse(JSON.stringify(ctx.KnowledgeBaseReviewDueQuery.query({
    deckId:'deck', horizonDays:3, includeNew:false, limit:50, ...overrides}))); }
  finally { assert.equal(openCount, closed); assert.equal(activeSets, 0); }
}
try {
  source.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
    CREATE TABLE ZTOPIC(ZTOPICID VARCHAR, ZTITLE VARCHAR);
    CREATE TABLE ZBOOKNOTE(ZNOTEID VARCHAR, ZTOPICID VARCHAR, ZEVERNOTEID VARCHAR, ZNOTETITLE VARCHAR, ZZINDEX INTEGER);
    CREATE TABLE ZACTIVITY(Z_PK INTEGER PRIMARY KEY,ZNOTEID VARCHAR,ZTOPICID VARCHAR DEFAULT 'deck',ZACTION VARCHAR,ZTIME TIMESTAMP,ZINFO VARCHAR);
    CREATE INDEX activity_topic ON ZACTIVITY(ZTOPICID);
    CREATE INDEX Z_BookNote_noteid ON ZBOOKNOTE(ZNOTEID);
    CREATE INDEX Z_BookNote_topicid ON ZBOOKNOTE(ZTOPICID);
    CREATE INDEX topic_id ON ZTOPIC(ZTOPICID);
    INSERT INTO ZTOPIC VALUES ('deck','Study'),('map','Map'),('DELETED_old','Old');
    PRAGMA wal_checkpoint(TRUNCATE);`);
  const card = source.prepare('INSERT INTO ZBOOKNOTE VALUES (?,?,?,?,?)');
  const act = source.prepare('INSERT INTO ZACTIVITY(ZNOTEID,ZACTION,ZTIME,ZINFO) VALUES (?,?,?,?)');
  const fsrs = lapses => JSON.stringify({card:{scheduledDays:4,lastReview:midnight-4*86400,reps:7,stability:9,lapses}});
  function add(id,days,info,topic='map',bits=0) {
    card.run(id,'deck','s-'+id,null,32768);
    if (topic) card.run('s-'+id,topic,null,'Title '+id,bits);
    if (days !== null) act.run(id,'SpacedRepetition',midnight+days*86400,info);
  }
  add('today',-10,'{}'); act.run('today','SpacedRepetition',midnight,fsrs(2));
  source.exec("INSERT INTO ZACTIVITY(ZNOTEID,ZTOPICID,ZACTION,ZTIME) VALUES ('today','DELETED_old','SpacedRepetition',0)");
  act.run('today','unrelated',midnight+99*86400,null);
  add('today2',0,fsrs(6)); add('soon',1,JSON.stringify({ivl:3,factor:1.6}));
  add('edge',3.999,null); add('far',4,fsrs(0)); add('recent',-0.2,'invalid json');
  add('old',-8,fsrs(10)); add('new',null,null); add('gone',0,'{}',null);
  add('trash',1,'{}','DELETED_old'); add('hidden',-1,'{}','map',-2147483648);
  card.run('front','deck',null,null,0); card.run('hidden-review','deck','s-new',null,-2147450880);
  card.run('deleted-card','DELETED_old','s-new',null,32768);
  const first = query();
  assert.deepEqual(first.summary,{deckId:'deck',deckTitle:'Study',snapshotTime:'2026-12-06T23:59:30.000Z',
    totalCards:11,overdueCount:3,dueTodayCount:3,dueWithinHorizonCount:6,newUnreviewedCount:1,deadSourceCount:3});
  assert.deepEqual(first.items.map(r=>r.cardNoteId),['today2','today','soon','edge','recent','old']);
  assert.deepEqual(first.deadSources.map(r=>r.cardNoteId),['gone','hidden','trash']);
  assert.equal(first.items[0].dueAt.iso,'2026-12-06T00:00:00.000Z'); assert.equal(first.items[0].lastReviewAt.iso,'2026-12-02T00:00:00.000Z');
  assert.equal(first.items[0].scheduler,'fsrs'); assert.equal(first.items[2].scheduler,'sm2');
  assert.equal(first.items[4].scheduler,'unknown'); assert.equal(first.items[4].overdueDays,1);
  assert.equal(first.items[0].sourceTitle,'Title today2');
  assert(fs.statSync(file+'-wal').size > 32, 'fixture rows were committed to the active WAL');
  assert.deepEqual(fs.readdirSync(temp), []);
  assert.deepEqual(query({horizonDays:0,includeNew:true}).items.map(r=>r.cardNoteId),['today2','today','recent','old','new']);
  assert.equal(query({horizonDays:1,limit:3}).items.at(-1).cardNoteId,'soon');
  assert.equal(query({horizonDays:7}).items.some(i=>i.cardNoteId==='far'),true);
  assert.equal(query({includeNew:true}).items.at(-1).dueAt,null);
  assert.throws(()=>query({deckId:'DELETED_old'}),/DECK_NOT_FOUND/);
  ctx.MNUtil.dbFolder=file; assert.equal(query().items.length,6);

  const plan = source.prepare('EXPLAIN QUERY PLAN '+capturedSQL).all('deck','deck').map(r=>r.detail).join('\n');
  assert.doesNotMatch(plan, /CORRELATED SCALAR SUBQUERY/i);
  assert.match(plan, /SEARCH ZACTIVITY USING INDEX activity_topic/);
  fs.mkdirSync(slot);
  for (const suffix of suffixes) fs.writeFileSync(residue+suffix, 'interrupted copy');
  fault='scrub'; assert.deepEqual(query(), first);
  assert(fs.statSync(residue).size > 0);
  fault=null;
  assert.deepEqual(query(), first);
  for (const suffix of suffixes) assert.equal(fs.statSync(residue+suffix).size, 0);
  writes.length = 0; query(); assert.equal(writes.length, 0);

  fs.unlinkSync(residue); fs.symlinkSync(file, residue);
  fs.unlinkSync(residue+'-wal'); fs.linkSync(file+'-wal', residue+'-wal');
  fs.mkdirSync(residue+'-journal-dir');
  query(); assert.equal(writes.length, 0, 'links and unrelated entries must be left alone');
  fs.renameSync(slot,slot+'-original'); fs.symlinkSync(dbDir,slot);
  query(); assert.equal(writes.length, 0);
  fs.unlinkSync(slot);
  fs.mkdirSync(slot);
  source.prepare('VACUUM INTO ?').run(residue);
  const liveSlot = new DatabaseSync(residue);
  try {
    liveSlot.exec("PRAGMA journal_mode=WAL; UPDATE ZTOPIC SET ZTITLE='Study' WHERE ZTOPICID='deck'");
    const alias = path.join(root, 'live-alias');
    fs.symlinkSync(slot, alias);
    fault='guard';
    ctx.MNUtil.dbFolder=alias; store=path.join(alias,'MarginNotes.sqlite');
    assert.deepEqual(query(),first);
    assert.deepEqual(writes, [], 'source directory symlink must protect the active WAL family');
    const linkedDir=path.join(root,'file-alias');
    fs.mkdirSync(linkedDir);
    store=path.join(linkedDir,'MarginNotes.sqlite');
    fs.symlinkSync(residue,store);
    ctx.MNUtil.dbFolder=store;
    assert.deepEqual(query(),first);
    assert.deepEqual(writes, [], 'source file symlink must protect the active WAL family');
  } finally { liveSlot.close(); }
  ctx.MNUtil.dbFolder=dbDir; store=file; fault=null;
  ctx.NSTemporaryDirectory = () => { throw Error('unavailable'); };
  assert.deepEqual(query(),first);
  flagsAvailable=false; assert.deepEqual(query(),first);
  for (fault of ['set','verify']) {
    assert.throws(()=>query(),/READ_ONLY_FAILED/);
    assert(statements.every(sql=>/PRAGMA query_only/.test(sql)));
  }
  fault='step'; assert.throws(()=>query(),/interrupted read/);
  fault='concurrent'; assert.deepEqual(query(),first);
  fault=null; assert.equal(query().summary.totalCards,12);

  const parent = path.join(root,'container');
  fs.mkdirSync(path.join(parent,'1'),{recursive:true});
  store=path.join(parent,'1','MarginNotes.sqlite');
  const other = new DatabaseSync(store);
  other.exec('PRAGMA journal_mode=DELETE; CREATE TABLE sample(x)'); other.close();
  ctx.MNUtil.dbFolder=parent;
  assert.throws(()=>query(),/BRIDGE_REVIEW_DUE_NOT_WAL/);
  assert(!statements.some(q=>q.includes('ZBOOKNOTE')));
  fs.mkdirSync(path.join(parent,'2')); fs.writeFileSync(path.join(parent,'2','MarginNotes.sqlite'),'');
  assert.throws(()=>query(),/STORE_UNAVAILABLE/);

  ctx.MNUtil.dbFolder=dbDir; store=file;
  source.exec(`WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<1073)
    INSERT INTO ZBOOKNOTE SELECT 'scale-'||i,'scale','s-new',NULL,32768 FROM seq;
    INSERT INTO ZTOPIC VALUES ('scale','Scale');
    INSERT INTO ZACTIVITY(ZNOTEID,ZTOPICID,ZACTION,ZTIME)
      SELECT ZNOTEID,'scale','SpacedRepetition',100 FROM ZBOOKNOTE WHERE ZTOPICID='scale';`);
  assert.equal(query({deckId:'scale'}).summary.totalCards,1073);
  source.exec('ALTER TABLE ZACTIVITY RENAME COLUMN ZTIME TO OTHER'); assert.throws(()=>query(),/SCHEMA_MISMATCH: ZACTIVITY ZTIME/);
  source.exec('ALTER TABLE ZACTIVITY RENAME COLUMN OTHER TO ZTIME; DROP TABLE ZTOPIC'); assert.throws(()=>query(),/SCHEMA_MISMATCH: ZTOPIC/);
  // Newly committed note flags remain in WAL. A separate uncommitted update
  // must never become the classification read by the plugin.
  source.exec(`ALTER TABLE ZBOOKNOTE ADD COLUMN ZCHILDMAPNOTEID VARCHAR;
    ALTER TABLE ZBOOKNOTE ADD COLUMN ZNOTE_DATE TIMESTAMP;
    PRAGMA wal_checkpoint(TRUNCATE);
    INSERT INTO ZBOOKNOTE (ZNOTEID,ZTOPICID,ZZINDEX,ZNOTE_DATE)
      VALUES ('ordinary','map',0,14.125),('ordinary','other',134217728,14.125),('entry','map',134217728,14.125),
        ('null-bit','map',NULL,14.125),('fraction-bit','map',1.5,14.125),
        ('over-32','map',4294967296,14.125),('duplicate','map',0,14.125),('duplicate','map',0,14.125),
        ('wrong-book','other',0,14.125),('drift','map',0,13),('null-date','map',0,NULL);
  `);
  const {KnowledgeBaseExcerptTarget:target,KnowledgeBaseReadOnlyStore:reader} = ctx;
  const raw = (noteId, fields) => ({noteId,notebookId:'map',modifiedDate:new Date(978307214125),childNotes:[],...fields});
  const context = {database:dbDir,studySetId:'map'};
  let lookup = x => x;
  function classify(...raws) {
    try {
      return target.classifyMany(raws,context,{getReadOnlyStore:reader.nativeProvider,
        getNote:id => lookup(raws.find(note => note.noteId === id))});
    } finally {
      assert.equal(openCount,closed);
      assert.equal(activeSets,0);
      assert.deepEqual(writes,[]);
    }
  }
  assert(fs.statSync(file+'-wal').size > 32);
  let evidence = classify(raw('ordinary'),raw('entry'));
  assert.deepEqual(Array.from(evidence, row => row.isSubMapRoot),[false,true]);
  const [explain, keys] = pointQueries[0];
  assert.deepEqual(source.prepare(explain.replace('+ZTOPICID','ZTOPICID')).all(...keys).map(row => row.detail),
    ['SEARCH ZBOOKNOTE USING INDEX Z_BookNote_topicid (ZTOPICID=?)']);

  // Mac R1 ZNOTE_DATE samples and their independently recorded Unix milliseconds.
  const macDates = [
    [818769703.790772,1797076903790.772,0],
    [818769620.648772,1797076820648.772,0],
    [818769620.699665,1797076820699.665,0],
    [818769703.838629,1797076903838.629,134217728],
    [818769703.809081,1797076903809.081,134217728],
  ];
  const insertDate = source.prepare('INSERT INTO ZBOOKNOTE(ZNOTEID,ZTOPICID,ZZINDEX,ZNOTE_DATE) VALUES (?,?,?,?)');
  for (const [index,[seconds,milliseconds,bits]] of macDates.entries()) {
    const noteId = `mac-date-${index}`;
    insertDate.run(noteId,'map',bits,seconds);
    for (const time of [Math.trunc(milliseconds),Math.round(milliseconds)]) {
      const result = classify(raw(noteId,{modifiedDate:new Date(time)}))[0];
      assert.equal(result.isSubMapRoot,bits !== 0,JSON.stringify(result));
      assert.equal(result.evidence,'sqlite');
    }
    assert.equal(classify(raw(noteId,{modifiedDate:new Date(Math.trunc(milliseconds)+2)}))[0].unavailableReason,'snapshot_raced');
  }
  assert.equal(classify(raw('ordinary',{modifiedDate:new Date(978307214126)}))[0].isSubMapRoot,false);
  assert.equal(classify(raw('null-date',{modifiedDate:new Date(978307200000)}))[0].unavailableReason,'snapshot_raced');
  const provider = reader.nativeProvider(), identityRaw = raw('ordinary');
  const classifyWith = getReadOnlyStore => target.classifyMany([identityRaw],context,
    {getNote:()=>identityRaw,getReadOnlyStore})[0];
  const nodeAttributes = p => fs.lstatSync(p, {bigint:true});
  const nodeProvider = {...provider,fm:{...fm,attributesOfItemAtPath:nodeAttributes}};
  assert.equal(classifyWith(() => nodeProvider).isSubMapRoot,false);
  const dictionaryAttributes = p => {
    const stat = nodeAttributes(p);
    const values = {NSFileType:'NSFileTypeRegular',NSFileSystemNumber:{stringValue:String(stat.dev)},
      NSFileSystemFileNumber:{stringValue:()=>String(stat.ino)}};
    return {objectForKey:key => values[key]};
  };
  assert.equal(classifyWith(() => ({...provider,fm:{...fm,attributesOfItemAtPath:dictionaryAttributes}})).isSubMapRoot,false);
  let versionReads = 0;
  const finalIdentity = classifyWith(() => ({...provider,fm:{...fm,attributesOfItemAtPath(p) {
    const record = fm.attributesOfItemAtPath(p);
    if (versionReads === 2 && p.endsWith('-shm')) record.NSFileSystemNumber++;
    return record;
  }},database(uri) {
    const db = databaseWithPath(uri), execute = db.executeQueryWithArgumentsInArray;
    db.executeQueryWithArgumentsInArray = (sql,args) => {
      if (sql === 'PRAGMA data_version') versionReads++;
      return execute(sql,args);
    };
    return db;
  }}));
  assert.equal(versionReads,2);
  assert.equal(finalIdentity.isSubMapRoot,null);
  assert.equal(finalIdentity.unavailableReason,'snapshot_raced');
  const beforeIllegal = pointQueries.length;
  evidence = classify(raw("test' OR 1=1"),raw('ordinary',{childMindMap:false}));
  assert.deepEqual(Array.from(evidence, row => row.unavailableReason),['row_invalid','row_invalid']);
  assert.equal(pointQueries.length,beforeIllegal);
  const entry = raw('nonempty'), member = raw('ordinary',{childMindMap:entry});
  entry.childNotes = [member];
  assert.equal(classify(entry)[0].evidence,'native_members');
  assert.equal(pointQueries.length,beforeIllegal);
  assert.deepEqual(Array.from(classify(...['unflushed','wrong-book','null-bit','fraction-bit','over-32','duplicate','drift'].map(id=>raw(id))),
    row => row.unavailableReason), ['row_missing','row_missing','row_invalid','row_invalid','row_invalid','row_invalid','snapshot_raced']);
  const pending = new DatabaseSync(file);
  try {
    pending.exec("BEGIN IMMEDIATE; UPDATE ZBOOKNOTE SET ZZINDEX=134217728 WHERE ZNOTEID='ordinary' AND ZTOPICID='map'");
    assert.equal(classify(raw('ordinary'))[0].isSubMapRoot,false);
    pending.exec('COMMIT');
    assert.equal(classify(raw('ordinary'))[0].isSubMapRoot,true);
  } finally { pending.close(); }
  source.exec("UPDATE ZBOOKNOTE SET ZZINDEX=0 WHERE ZNOTEID='ordinary' AND ZTOPICID='map'");
  const closesBeforeReread = connectionCloses;
  lookup = note => {
    assert.equal(connectionCloses,closesBeforeReread+1);
    return {...note,childNotes:[raw('new-member',{childMindMap:note})]};
  };
  evidence = classify(raw('ordinary'))[0];
  assert.equal(evidence.isSubMapRoot,true);
  assert.equal(evidence.evidence,'native_members');
  lookup = note => ({...note,childNotes:{}});
  assert.equal(classify(raw('ordinary'))[0].unavailableReason,'snapshot_raced');
  lookup = note => note;
  fault = 'point_race'; assert.equal(classify(raw('ordinary'))[0].unavailableReason,'snapshot_raced');
  lookup = x => ({...x,modifiedDate:new Date(+x.modifiedDate + 3)});
  assert.equal(classify(raw('ordinary'))[0].unavailableReason,'snapshot_raced');
  lookup = x => x;
  for (const [inject, reason] of Object.entries({
    open_fail:'open_failed',wrong_file:'open_failed',set:'query_failed',verify:'query_failed',
    row_close:'close_failed',close_false:'close_failed',close_throw:'close_failed',point_throw:'query_failed',
  })) {
    fault = inject;
    const before = connectionCloses;
    assert.equal(classify(raw('ordinary'))[0].unavailableReason,reason,inject);
    assert.equal(connectionCloses,before+1);
  }
  fault = null;
  const noteIdPlan = 'SEARCH ZBOOKNOTE USING INDEX Z_BookNote_noteid (ZNOTEID=?)';
  assert(pointPlans.length > 0 && pointPlans.every(detail => detail === noteIdPlan), JSON.stringify(pointPlans));
  const indexedPointPlans = pointPlans.length;
  source.exec('DROP INDEX Z_BookNote_noteid');
  const previous = pointReads;
  assert.equal(classify(raw('ordinary'))[0].unavailableReason,'schema_unavailable');
  assert.match(pointPlans.at(-1), /^SCAN (?:TABLE )?ZBOOKNOTE$/);
  assert.equal(pointReads,previous);
  console.log(`Verified ${indexedPointPlans}/${indexedPointPlans} ZNOTEID plans with both indexes, and scan rejection with only ZTOPICID.`);
  console.log('Verified all five Mac dates with truncation and rounding, races above 1 ms, the 1 ms boundary, and NULL rejection.');
  assert(pointQueries.every(([,keys]) => keys.length === 2 && keys[1] === 'map'));
  assert.deepEqual(writes,[]);
  for (const location of [dbDir,file]) {
    ctx.MNUtil.dbFolder = location;
    assert.equal(reader.resolveStore(provider).source,file);
  }
  ctx.MNUtil.dbFolder = parent;
  assert.throws(() => reader.resolveStore(provider),/STORE_UNAVAILABLE/);
  fs.unlinkSync(path.join(parent,'2','MarginNotes.sqlite'));
  assert.equal(reader.resolveStore(provider).source,path.join(parent,'1','MarginNotes.sqlite'));
  ctx.MNUtil.dbFolder = '';
  assert.throws(() => reader.resolveStore(provider),/PATH_UNAVAILABLE/);
  assert.throws(() => reader.resolveStore({...provider,root:()=>dbDir,fm:{...fm,fileExistsAtPath() { throw Error('sandbox'); }}}),/sandbox/);

  const coldDir = fs.mkdtempSync(path.join(root,'closed-wal-'));
  store = path.join(coldDir,'MarginNotes.sqlite');
  const cold = new DatabaseSync(store);
  cold.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE ZBOOKNOTE(ZNOTEID VARCHAR,ZTOPICID VARCHAR,ZZINDEX INTEGER,ZCHILDMAPNOTEID VARCHAR,ZNOTE_DATE TIMESTAMP);
    CREATE INDEX note_id ON ZBOOKNOTE(ZNOTEID);
    INSERT INTO ZBOOKNOTE VALUES ('ordinary','map',0,NULL,14.125);`);
  cold.close();
  ctx.MNUtil.dbFolder = coldDir;
  const coldRaw = raw('ordinary');
  const coldClassify = getReadOnlyStore => target.classifyMany([coldRaw],{...context,database:coldDir},
    {getNote:() => coldRaw,getReadOnlyStore})[0];
  function assertUnavailable(getReadOnlyStore = reader.nativeProvider) {
    const entries = fs.readdirSync(coldDir), before = databaseCalls;
    const result = coldClassify(getReadOnlyStore);
    assert.equal(result.isSubMapRoot,null);
    assert.equal(result.unavailableReason,'store_unavailable');
    assert.equal(databaseCalls,before);
    assert.deepEqual(fs.readdirSync(coldDir),entries);
  }
  assert.deepEqual(fs.readdirSync(coldDir),['MarginNotes.sqlite']);
  assertUnavailable();
  fs.writeFileSync(store+'-wal','');
  assertUnavailable();
  fs.unlinkSync(store+'-wal');
  fs.writeFileSync(store+'-shm','');
  assertUnavailable();
  fs.mkdirSync(store+'-wal');
  assertUnavailable();
  fs.rmdirSync(store+'-wal');
  fs.symlinkSync(file+'-wal',store+'-wal');
  assertUnavailable();
  fs.unlinkSync(store+'-wal');
  fs.writeFileSync(store+'-wal','');
  assertUnavailable(() => ({...provider,fm:{...fm,isReadableFileAtPath:p => !p.endsWith('-shm')}}));
  for (const key of ['NSFileSystemNumber','NSFileSystemFileNumber']) {
    assertUnavailable(() => ({...provider,fm:{...fm,attributesOfItemAtPath(p) {
      const record = fm.attributesOfItemAtPath(p);
      if (p.endsWith('-shm')) delete record[key];
      return record;
    }}}));
  }
  const preRaceOpens = openCount;
  const raced = coldClassify(() => ({...provider,database(uri) {
    fs.unlinkSync(store+'-shm');
    return databaseWithPath(uri);
  }}));
  assert.equal(raced.unavailableReason,'store_unavailable');
  assert.equal(openCount,preRaceOpens);
  assert.deepEqual(fs.readdirSync(coldDir),['MarginNotes.sqlite','MarginNotes.sqlite-wal']);

  // Close the last writer inside SQLite's first WAL call, after the JS preflight.
  const raceDir = fs.mkdtempSync(path.join(root,'first-wal-access-'));
  const raceFile = path.join(raceDir,'MarginNotes.sqlite');
  const writer = new DatabaseSync(raceFile);
  let writerClosed = false, readerDb, readerCloses = 0, versions = 0, rebuilt;
  const sidecars = ['-wal','-shm'];
  const identities = () => sidecars.map(suffix => {
    const {dev,ino} = fs.lstatSync(raceFile + suffix, {bigint:true});
    return [dev,ino];
  });
  try {
    writer.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE ZBOOKNOTE(ZNOTEID VARCHAR,ZTOPICID VARCHAR,ZZINDEX INTEGER,ZCHILDMAPNOTEID VARCHAR,ZNOTE_DATE TIMESTAMP);
      CREATE INDEX note_id ON ZBOOKNOTE(ZNOTEID);
      INSERT INTO ZBOOKNOTE VALUES ('ordinary','map',0,NULL,14.125);`);
    const original = identities();
    const raceProvider = {...provider,root:()=>raceDir,database(uri) {
      assert.equal(new URL(uri).search,'?mode=ro');
      return {
        openWithFlags(flags) {
          assert.equal(flags,1);
          readerDb = new DatabaseSync(uri,{readOnly:true});
          return true;
        },
        executeStatements(sql) { readerDb.exec(sql); return true; },
        lastErrorCode:()=>0,
        close() { readerDb.close(); readerCloses++; return true; },
        executeQueryWithArgumentsInArray(sql,args) {
          const firstWalRead = sql === 'PRAGMA data_version' && ++versions === 1;
          if (firstWalRead) {
            assert.deepEqual(identities(),original);
            writer.close();
            writerClosed = true;
            assert.deepEqual(fs.readdirSync(raceDir),['MarginNotes.sqlite']);
          }
          const data = readerDb.prepare(sql).all(...args);
          if (firstWalRead) rebuilt = identities();
          let index = -1;
          return {next:()=>++index < data.length,
            stringForColumn:key=>data[index][key] == null ? null : String(data[index][key]),close() {}};
        }
      };
    }};
    const [result] = target.classifyMany([coldRaw],{...context,database:raceDir},
      {getNote:()=>coldRaw,getReadOnlyStore:()=>raceProvider});
    assert(writerClosed, 'the writer must close at the first WAL access');
    assert.deepEqual(rebuilt.map(([dev,ino], index) => dev === original[index][0] && ino === original[index][1]),[false,false]);
    assert.equal(readerCloses,1);
    assert.throws(() => readerDb.prepare('SELECT 1'), /database is not open/i);
    assert.equal(result.isSubMapRoot,null);
    assert.equal(result.unavailableReason,'snapshot_raced');
    assert.equal(versions,1);
    const recovered = new DatabaseSync(raceFile);
    try {
      assert.equal(recovered.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
      assert.equal(recovered.prepare('SELECT ZZINDEX FROM ZBOOKNOTE').get().ZZINDEX,0);
    } finally { recovered.close(); }
    assert.deepEqual(fs.readdirSync(raceDir),['MarginNotes.sqlite']);
    console.log('Verified first WAL read rejects recreated sidecars, closes the read handle and leaves a healthy database.');
  } finally {
    if (!writerClosed) writer.close();
  }
} finally { source.close(); fs.rmSync(root,{recursive:true,force:true}); }
console.log('Verified direct WAL reads, read-only guards, snapshot isolation, indexed aggregation, legacy cleanup and review contract.');
