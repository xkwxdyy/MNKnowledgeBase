'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const source = fs.readFileSync(resolveRuntimePath('KnowledgeBaseNativeReferences.js'), 'utf8');
const copy = value => JSON.parse(JSON.stringify(value));
const DEFAULT_ROWS = [
  { id: 'ROOT', studySetId: 'STUDY', zzindex: 0, originNoteId: null, groupNoteId: null, zType: 0 },
  { id: 'REF', studySetId: 'STUDY', zzindex: 0, originNoteId: 'SOURCE', groupNoteId: null, zType: 0 },
  { id: 'SOURCE', studySetId: 'STUDY', zzindex: 256, originNoteId: null, groupNoteId: null, zType: 0 },
  { id: 'ORDINARY', studySetId: 'STUDY', zzindex: 515, originNoteId: null, groupNoteId: null, zType: 1 },
  { id: 'LINKED', studySetId: 'STUDY', zzindex: 515, originNoteId: 'ORIGIN', groupNoteId: null, zType: 1 },
  { id: 'ORIGIN', studySetId: 'OTHER', zzindex: -2147482877, originNoteId: null, groupNoteId: null, zType: 1 }
];
let checks = 0;
function harness(options = {}) {
  const window = {}, owner = { window }, files = new Map(), rows = copy(options.rows || DEFAULT_ROWS), native = new Map(), calls = [], resultSets = [], databases = [];
  let serial = 0;
  for (const row of rows) native.set(row.id, { noteId: row.id, notebookId: row.studySetId, originNoteId: row.originNoteId, groupNoteId: row.groupNoteId });
  const db = { savedb() { calls.push('savedb'); }, exportNotebookStorePath(topicId, p) { assert.ok(p.startsWith('/system-temp/mnkb-native-reference-')); calls.push(['export', topicId, p]); if (options.exportFail) return false; files.set(p, { topicId }); if (options.sidecars) files.set(p + '-wal', { ownSidecar: true }); return true; } };
  const c = vm.createContext({ Map, Set, Object, console, KnowledgeBaseTemplate: { isNSNullLike: value => value == null }, Database: { sharedInstance: () => db },
    MNUtil: { currentWindow: window, currentNotebookId: 'STUDY', dbFolder: '/active-database', tempFolder: '/system-temp', UUID: () => options.uuid || 'scope-0000-' + (++serial),
      getNoteById: id => native.get(id), currentNotebook: { notes: [...native.values()].filter(n => n.notebookId === 'STUDY') },
      isfileExists: p => files.has(p), readText: p => files.get(p), writeText: (p, value) => { calls.push(['scrub', p]); assert.ok(p.startsWith('/system-temp/mnkb-native-reference-')); if (options.scrubFail) return false; files.set(p, value); return true; } } });
  if (!options.sqliteMissing) c.SQLiteDatabase = { databaseWithPath(p) {
    assert.ok(files.has(p)); assert.ok(p.startsWith('/system-temp/mnkb-native-reference-')); const handle = { path: p, closed: false }; databases.push(handle);
    return { open() { return !options.openFail; }, close() { handle.closed = true; return !options.closeFail; }, executeQueryWithArgumentsInArray(sql, args) {
      assert.ok(sql.startsWith('SELECT ')); assert.ok(!sql.includes('REF') && !sql.includes('ORIGIN')); calls.push(['query', sql, [...args]]);
      const schema = sql.includes('sqlite_master');
      const selected = schema ? [{ name: 'ZBOOKNOTE', sql: 'CREATE TABLE ZBOOKNOTE (ZNOTEID TEXT, ZTOPICID TEXT, ZZINDEX INTEGER, ZEVERNOTEID TEXT, ZGROUPNOTEID TEXT, ZTYPE INTEGER)' }]
        : rows.filter(row => args.includes(row.id) && (options.allOriginsInPrimary || row.studySetId === files.get(p).topicId));
      const records = selected.map(row => schema ? row : { ZNOTEID: row.id, ZTOPICID: row.studySetId, ZZINDEX: row.zzindex, ZEVERNOTEID: row.originNoteId, ZGROUPNOTEID: row.groupNoteId, ZTYPE: row.zType });
      let index = -1; const result = { closed: false }; resultSets.push(result);
      return { next() { return ++index < records.length; }, close() { result.closed = true; }, stringForColumn(key) { if (options.queryFailure && !schema) throw Error('read failure'); const value = records[index][key]; return value == null ? null : String(value); }, longLongIntForColumn(key) { return records[index][key]; } };
    } };
  } };
  if (options.scrubMissing) delete c.MNUtil.writeText;
  vm.runInContext(source, c);
  return { api: c.KnowledgeBaseNativeReferences, owner, files, rows, native, calls, resultSets, databases, c };
}
{
  const h = harness({ sidecars: true }), result = h.api.withScope(h.owner, scope => scope.capture(['ROOT', 'REF', 'SOURCE', 'ORDINARY', 'LINKED']));
  assert.equal(result.length, 5); assert.equal(result.find(info => info.id === 'REF').originHasReferenceBit8, true); checks++;
  assert.equal(result.find(info => info.id === 'ORDINARY').state, 'known'); assert.equal(result.find(info => info.id === 'ORDINARY').row.originNoteId, null); assert.equal(result.find(info => info.id === 'ORDINARY').isReference, undefined); checks++;
  assert.equal(result.find(info => info.id === 'LINKED').originChain[0].zzindex, -2147482877); assert.equal(result.find(info => info.id === 'LINKED').originHasReferenceBit8, true); checks++;
  assert.ok([...h.files.values()].every(value => value === ''));  assert.equal(h.calls.filter(call => call === 'savedb').length, 1); assert.equal(h.calls.filter(call => call[0] === 'export').length, 2); assert.ok(h.databases.every(db => db.closed)); assert.ok(h.resultSets.every(rs => rs.closed)); checks++;
}
{
  const rows = copy(DEFAULT_ROWS); rows.push(copy(rows.find(row => row.id === 'SOURCE'))); const h = harness({ rows, allOriginsInPrimary: true });
  const result = h.api.withScope(h.owner, scope => { scope.capture(['REF', 'SOURCE']); return scope.getInfo('SOURCE'); });
  assert.equal(result.rawRows.length, 1); assert.equal(h.calls.filter(call => call[0] === 'export').length, 1); checks++;
}
{
  const rows = copy(DEFAULT_ROWS); rows.push({ ...rows.find(row => row.id === 'SOURCE'), zzindex: 0 }); const h = harness({ rows });
  assert.throws(() => h.api.withScope(h.owner, scope => scope.getInfo('SOURCE')), /conflicting-duplicate-row/); assert.ok([...h.files.values()].every(value => value === ''));  assert.ok(h.databases.every(db => db.closed)); checks++;
}
{
  const h = harness(); h.native.delete('ORIGIN'); const info = h.api.withScope(h.owner, scope => scope.getInfo('LINKED'));
  assert.equal(info.state, 'unknown'); assert.match(info.reason, /native-note-identity/); assert.equal(info.isReference, undefined); checks++;
}
{
  const h = harness(); h.rows.find(row => row.id === 'REF').originNoteId = 'MISSING'; h.native.get('REF').originNoteId = 'MISSING';
  const info = h.api.withScope(h.owner, scope => scope.getInfo('REF')); assert.equal(info.state, 'unknown'); assert.equal(info.originHasReferenceBit8, null); checks++;
}
{
  const h = harness(); h.rows.find(row => row.id === 'SOURCE').originNoteId = 'REF'; h.native.get('SOURCE').originNoteId = 'REF';
  const info = h.api.withScope(h.owner, scope => scope.getInfo('REF')); assert.equal(info.state, 'unknown'); assert.match(info.reason, /cycle/); checks++;
}
{
  const h = harness(); let saved;
  h.api.withScope(h.owner, scope => { saved = scope; return scope.getInfo('ROOT'); });
  assert.throws(() => saved.getInfo('ROOT'), /scope-expired/); assert.throws(() => h.api.withScope(h.owner, () => ({ then() {} })), /must-be-synchronous/); assert.ok([...h.files.values()].every(value => value === ''));  checks++;
}
{
  const h = harness({ allOriginsInPrimary: true }); h.api.withScope(h.owner, outer => h.api.withScope(h.owner, inner => { assert.equal(inner, outer); return inner.getInfo('ROOT'); }));
  assert.equal(h.calls.filter(call => call === 'savedb').length, 1); assert.equal(h.calls.filter(call => call[0] === 'export').length, 1); checks++;
}
{
  const h = harness(); assert.throws(() => h.api.withScope(h.owner, scope => { h.c.MNUtil.dbFolder = '/different'; return scope.getInfo('ROOT'); }), /context-changed/); assert.ok([...h.files.values()].every(value => value === ''));  checks++;
}
for (const options of [{ exportFail: true }, { openFail: true }, { queryFailure: true }, { sqliteMissing: true }]) {
  const h = harness(options); assert.throws(() => h.api.withScope(h.owner, scope => scope.getInfo('ROOT'))); assert.ok([...h.files.values()].every(value => value === ''));  assert.ok(h.resultSets.every(rs => rs.closed)); checks++;
}
{
  const h = harness({ scrubMissing: true }); let error;
  try { h.api.withScope(h.owner, scope => scope.getInfo('ROOT')); } catch (caught) { error = caught; }
  assert.match(error.message, /cleanup-unverified/); assert.ok(error.temporaryPaths.length >= 1); checks++;
}
{
  const h = harness(); h.native.get('REF').originNoteId = null; const info = h.api.withScope(h.owner, scope => scope.getInfo('REF'));
  assert.equal(info.state, 'unknown'); assert.match(info.reason, /origin-or-group-mismatch/); checks++;
}
assert.ok(!/executeUpdate\(|executeStatements\(|loadHistoryArchive|valueForKey|\.isReference\b|\bawait\b/.test(source)); checks++;
{
  const h = harness({ closeFail: true }); let invoked = false, caught;
  try { h.api.withScope(h.owner, () => { invoked = true; }); } catch (error) { caught = error; }
  assert.equal(invoked, false); assert.match(caught.message, /close-failed/); assert.ok([...h.files.values()].some(value => value !== '')); assert.ok(caught.temporaryPaths.length); checks++;
}
{
  const h = harness({ sidecars: true }); h.api.withScope(h.owner, scope => scope.getInfo('ROOT'));
  const paths = h.api.getLastOwnedPaths(); assert.ok(paths.length >= 2); assert.ok(paths.every(p => h.files.get(p) === '')); assert.ok(!JSON.stringify(h.api.withScope(h.owner, scope => scope.getInfo('ROOT'))).includes('mnkb-native-reference-')); checks++;
}
{
  const h = harness(); const existing = '/system-temp/mnkb-native-reference-scope-0000-1.marginnotes'; h.files.set(existing, 'pre-existing unrelated bytes');
  assert.throws(() => h.api.withScope(h.owner, () => null), /temporary-path-collision/); assert.equal(h.files.get(existing), 'pre-existing unrelated bytes'); assert.equal(h.calls.filter(call => call[0] === 'scrub').length, 0); checks++;
}
{
  const h = harness(); assert.throws(() => h.api.withScope(h.owner, scope => { h.c.MNUtil.currentWindow = {}; return scope.getInfo('ROOT'); }), /context-changed/); assert.ok([...h.files.values()].every(value => value === '')); checks++;
}
{
  const rows = Array.from({ length: 1000 }, (_, i) => ({ ...DEFAULT_ROWS[0], id: 'CARD-' + i }));
  const h = harness({ rows }); let reads = 0;
  h.c.MNUtil.getNoteById = id => { reads++; return h.native.get(id); };
  const facts = h.api.withScope(h.owner, scope => scope.capture(rows.map(row => row.id)));
  assert.equal(facts.length, rows.length); assert.equal(reads, rows.length, 'one native identity check per requested card');
  checks++;
}
{
  const h = harness(); const info = h.api.withScope(h.owner, scope => scope.getInfo('ROOT'));
  assert.equal(info.state, 'known');
  assert.equal(h.calls.filter(call => call[0] === 'export').length, 1, 'a single-card read should not export an unrelated notebook'); checks++;
}
console.log(`native reference scope: ${checks} checks passed`);
