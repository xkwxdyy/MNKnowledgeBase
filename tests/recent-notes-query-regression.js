'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const query = require(resolveRuntimePath('KnowledgeBaseRecentNotesQuery.js'));
const actionMessage = require(resolveRuntimePath('KnowledgeBaseBridgeActionMessage.js'));
const bridge = require(resolveRuntimePath('KnowledgeBaseBridgeCardCommands.js'));
const results = require(resolveRuntimePath('KnowledgeBaseBridgeResults.js'));

const querySource = fs.readFileSync(resolveRuntimePath('KnowledgeBaseRecentNotesQuery.js'), 'utf8');
assert.doesNotMatch(querySource, /\bsavedb\b|refreshAfterDBChanged|focusInMindMap|runUndoGrouping|setAddonValueForKey/);
assert.match(fs.readFileSync(resolveRuntimePath('KnowledgeBaseBridgeCardCommands.js'), 'utf8'),
  /queryRecentNotes:\s*params\s*=>\s*KnowledgeBaseRecentNotesQuery\.query\(params,\s*\{\s*getNotebookById:\s*id\s*=>\s*Database\.sharedInstance\(\)\.getNotebookById\(id\)\s*\}\)/);
assert.equal(bridge.parseBridgeActionMessage('mnknowledgebase?action=queryRecentNotes&noteId=anchor&studySetId=book-1').studySetId, 'book-1');
assert.equal(results.supported('queryRecentNotes'), true);
assert.equal(results.validMessageAction('mnknowledgebase?action=queryRecentNotes&noteId=anchor&studySetId=book-1'), 'queryRecentNotes');

const iso = value => new Date(Date.parse(value)).toISOString();
const nsn = () => ({ className: () => 'NSNull' });
const nsDateMethod = value => ({ timeIntervalSince1970: () => Date.parse(value) / 1000 });
const nsDateNumber = value => ({ timeIntervalSince1970: Date.parse(value) / 1000 });

function mainNotes() {
  const notes = [];
  const add = note => notes.push({ notebookId: 'book-1', ...note });
  add({ noteId: 'c1', noteTitle: 'Alpha', colorIndex: 0, fillIndex: 2, parentNote: { noteId: 'zone' },
    createDate: new Date('2026-12-14T00:00:00.000Z'), modifiedDate: '2026-12-15T05:00:00.000Z' });
  add({ noteId: 'c2', noteTitle: 'Beta', colorIndex: 7, parentNote: nsn(),
    createDate: nsDateMethod('2026-12-10T00:00:00Z'), modifiedDate: nsDateNumber('2026-12-15T05:00:00Z') });
  add({ noteId: 'c3', noteTitle: nsn(), colorIndex: 10, fillIndex: 0, parentNote: null,
    createDate: '2026-12-15T05:00:00.000Z', modifiedDate: nsn() });
  add({ noteId: 'c4', noteTitle: 'Delta', colorIndex: 0, fillIndex: 3, groupNoteId: nsn(),
    createDate: '2026-12-13T00:00:00.000Z', modifiedDate: '2026-12-15T04:00:00.000Z' });
  add({ noteId: 'c5', noteTitle: 'Echo', colorIndex: 15, fillIndex: null,
    createDate: nsDateNumber('2026-12-15T04:00:00Z'), modifiedDate: 'not-a-date' });
  add({ noteId: 'c6', noteTitle: 'Foxtrot', colorIndex: 0, fillIndex: 1,
    createDate: nsDateMethod('2026-12-11T00:00:00Z'), modifiedDate: '2026-12-12T00:00:00.000Z' });
  add({ noteId: 'c7', noteTitle: 'Golf', colorIndex: 7, fillIndex: 2,
    createDate: '2026-12-15T03:00:00.000Z', modifiedDate: '2026-12-15T03:00:00.000Z' });
  add({ noteId: 'c8', noteTitle: 'Hotel', colorIndex: 0, fillIndex: 4,
    createDate: '2026-12-15T03:00:00.000Z', modifiedDate: '2026-12-15T03:00:00.000Z' });
  add({ noteId: 'c9', noteTitle: 'India', colorIndex: 0, fillIndex: 5,
    createDate: '2026-12-01T00:00:00.000Z', modifiedDate: '2026-12-02T00:00:00.000Z' });
  add({ noteId: 'c10', noteTitle: 'Juliet', colorIndex: 15, fillIndex: 6,
    createDate: nsn(), modifiedDate: '2026-12-14T00:00:00.000Z' });
  add({ noteId: 'c11', noteTitle: 'Kilo', colorIndex: '0', fillIndex: 2.5, notebookId: nsn(),
    parentNote: { noteId: nsn() }, createDate: '2026-12-14T12:00:00.000Z',
    modifiedDate: '2026-12-15T01:00:00.000Z' });
  add({ noteId: 'c12', noteTitle: 'Lima', colorIndex: 7, fillIndex: 7,
    createDate: '2026-12-15T04:30:00.000Z', modifiedDate: '2026-12-10T00:00:00.000Z' });
  add({ noteId: 'h1', noteTitle: 'Hidden', hidden: true, colorIndex: 0,
    createDate: '2026-12-15T00:00:00.000Z', modifiedDate: '2026-12-15T00:00:00.000Z' });
  add({ noteId: 'g1', noteTitle: 'Grouped', groupNoteId: 'grp-1', colorIndex: 0 });
  add({ noteId: 'f1', noteTitle: 'Flashcard', flashcard: true, colorIndex: 0 });
  add({ noteId: 'x1', noteTitle: 'Cross', notebookId: 'other-book', colorIndex: 0 });
  add({ noteId: 'd1', noteTitle: 'Deleted', notebookId: 'DELETED_old', colorIndex: 0 });
  add({ noteTitle: 'NoId', colorIndex: 0 });
  add({ noteId: '', noteTitle: 'EmptyId', colorIndex: 0 });
  add({ noteId: nsn(), noteTitle: 'NullId', colorIndex: 0 });
  notes.push(null, nsn());
  return notes;
}

const startMs = Date.parse('2026-12-15T06:30:00.000Z');
const notes = mainNotes();
const notebook = { notes };
function run(overrides = {}, deps = {}) {
  let calls = 0;
  const result = query.query({ studySetId: 'book-1', ...overrides }, {
    getNotebookById: id => id === 'book-1' ? notebook : undefined,
    now: () => { calls++; return calls === 1 ? startMs : startMs + 15; },
    ...deps,
  });
  assert.equal(result.ok, true);
  assert.equal(result.serverNowIso, new Date(startMs).toISOString());
  assert.equal(result.timingMs, 15);
  return result;
}

const expectedFull = [
  { noteId: 'c3', parentNoteId: null, title: '', colorIndex: 10, fillIndex: 0, createDate: iso('2026-12-15T05:00:00Z'), modifiedDate: null },
  { noteId: 'c1', parentNoteId: 'zone', title: 'Alpha', colorIndex: 0, fillIndex: 2, createDate: iso('2026-12-14T00:00:00Z'), modifiedDate: iso('2026-12-15T05:00:00Z') },
  { noteId: 'c2', parentNoteId: null, title: 'Beta', colorIndex: 7, fillIndex: null, createDate: iso('2026-12-10T00:00:00Z'), modifiedDate: iso('2026-12-15T05:00:00Z') },
  { noteId: 'c5', parentNoteId: null, title: 'Echo', colorIndex: 15, fillIndex: null, createDate: iso('2026-12-15T04:00:00Z'), modifiedDate: null },
  { noteId: 'c4', parentNoteId: null, title: 'Delta', colorIndex: 0, fillIndex: 3, createDate: iso('2026-12-13T00:00:00Z'), modifiedDate: iso('2026-12-15T04:00:00Z') },
  { noteId: 'c7', parentNoteId: null, title: 'Golf', colorIndex: 7, fillIndex: 2, createDate: iso('2026-12-15T03:00:00Z'), modifiedDate: iso('2026-12-15T03:00:00Z') },
  { noteId: 'c8', parentNoteId: null, title: 'Hotel', colorIndex: 0, fillIndex: 4, createDate: iso('2026-12-15T03:00:00Z'), modifiedDate: iso('2026-12-15T03:00:00Z') },
  { noteId: 'c11', parentNoteId: null, title: 'Kilo', colorIndex: 0, fillIndex: null, createDate: iso('2026-12-14T12:00:00Z'), modifiedDate: iso('2026-12-15T01:00:00Z') },
  { noteId: 'c10', parentNoteId: null, title: 'Juliet', colorIndex: 15, fillIndex: 6, createDate: null, modifiedDate: iso('2026-12-14T00:00:00Z') },
  { noteId: 'c6', parentNoteId: null, title: 'Foxtrot', colorIndex: 0, fillIndex: 1, createDate: iso('2026-12-11T00:00:00Z'), modifiedDate: iso('2026-12-12T00:00:00Z') },
  { noteId: 'c12', parentNoteId: null, title: 'Lima', colorIndex: 7, fillIndex: 7, createDate: iso('2026-12-15T04:30:00Z'), modifiedDate: iso('2026-12-10T00:00:00Z') },
  { noteId: 'c9', parentNoteId: null, title: 'India', colorIndex: 0, fillIndex: 5, createDate: iso('2026-12-01T00:00:00Z'), modifiedDate: iso('2026-12-02T00:00:00Z') },
];
const full = run();
assert.equal(full.totalNoteCount, 12);
assert.equal(full.matchedCount, 12);
assert.equal(full.returnedCount, 12);
assert.equal(full.truncated, false);
assert.deepEqual(full.items, expectedFull);
for (const item of full.items) {
  assert.deepEqual(Object.keys(item).sort(), ['colorIndex', 'createDate', 'fillIndex', 'modifiedDate', 'noteId', 'parentNoteId', 'title']);
}

// NSArray-like containers must behave exactly like JS arrays.
const nsArray = () => ({ count: () => notes.length, objectAtIndex: index => notes[index] });
const nsArrayCountProperty = () => ({ count: notes.length, objectAtIndex: index => notes[index] });
assert.deepEqual(run({}, { getNotebookById: () => ({ notes: nsArray() }) }).items, expectedFull);
assert.deepEqual(run({}, { getNotebookById: () => ({ notes: nsArrayCountProperty() }) }).items, expectedFull);

// serverNowIso must be sampled before reading any note.
{
  const events = [];
  const container = {
    count() { events.push('count'); return notes.length; },
    objectAtIndex(index) { events.push('iterate'); return notes[index]; },
  };
  let nowCalls = 0;
  const result = query.query({ studySetId: 'book-1' }, {
    getNotebookById: () => ({ notes: container }),
    now: () => { events.push('now'); nowCalls++; return nowCalls === 1 ? startMs : startMs + 7; },
  });
  assert.equal(events[0], 'now');
  assert.ok(events.indexOf('now') < events.indexOf('count'));
  assert.ok(events.indexOf('now') < events.indexOf('iterate'));
  assert.equal(result.serverNowIso, new Date(startMs).toISOString());
  assert.equal(result.timingMs, 7);
}

// Null or missing notes on a valid notebook mean an empty study set.
for (const raw of [null, undefined, nsn(), []]) {
  const empty = query.query({ studySetId: 'book-1' }, {
    getNotebookById: () => ({ notes: raw }),
    now: () => startMs,
  });
  assert.deepEqual(empty, { ok: true, studySetId: 'book-1', serverNowIso: new Date(startMs).toISOString(),
    totalNoteCount: 0, matchedCount: 0, returnedCount: 0, truncated: false, timingMs: 0, items: [] });
}

// Missing study sets and untraversable notes fail closed.
for (const getNotebookById of [() => null, () => nsn(), () => ({ notes: 42 }), () => ({ notes: 'abc' }), () => ({ notes: {} })]) {
  assert.throws(() => query.query({ studySetId: 'book-1' }, { getNotebookById, now: () => startMs }),
    /BRIDGE_RECENT_NOTES_STUDY_SET_NOT_FOUND/);
}
assert.throws(() => query.query({}, { getNotebookById: () => notebook, now: () => startMs }),
  /BRIDGE_RECENT_NOTES_STUDY_SET_NOT_FOUND/);

// Accessor and method failures on container or card fields fail closed instead of
// returning an empty or partial success result with a fresh cursor.
for (const [label, makeNote] of [
  ['noteId getter throws', () => ({ notebookId: 'book-1', get noteId() { throw new Error('boom'); } })],
  ['hidden getter throws', () => ({ noteId: 't-hidden', notebookId: 'book-1', get hidden() { throw new Error('boom'); } })],
  ['groupNoteId getter throws', () => ({ noteId: 't-group', notebookId: 'book-1', get groupNoteId() { throw new Error('boom'); } })],
  ['notebookId getter throws', () => ({ noteId: 't-notebook', get notebookId() { throw new Error('boom'); } })],
  ['flashcard getter throws', () => ({ noteId: 't-flash', notebookId: 'book-1', get flashcard() { throw new Error('boom'); } })],
  ['parentNote getter throws', () => ({ noteId: 't-parent', notebookId: 'book-1', get parentNote() { throw new Error('boom'); } })],
  ['parentNote.noteId getter throws', () => ({ noteId: 't-parent-id', notebookId: 'book-1',
    parentNote: { get noteId() { throw new Error('boom'); } } })],
  ['noteTitle getter throws', () => ({ noteId: 't-title', notebookId: 'book-1', get noteTitle() { throw new Error('boom'); } })],
  ['colorIndex getter throws', () => ({ noteId: 't-color', notebookId: 'book-1', get colorIndex() { throw new Error('boom'); } })],
  ['fillIndex getter throws', () => ({ noteId: 't-fill', notebookId: 'book-1', get fillIndex() { throw new Error('boom'); } })],
  ['createDate getter throws', () => ({ noteId: 't-create', notebookId: 'book-1', get createDate() { throw new Error('boom'); } })],
  ['modifiedDate getter throws', () => ({ noteId: 't-modified', notebookId: 'book-1', get modifiedDate() { throw new Error('boom'); } })],
  ['timeIntervalSince1970 getter throws', () => ({ noteId: 't-date-prop', notebookId: 'book-1',
    modifiedDate: { get timeIntervalSince1970() { throw new Error('boom'); } } })],
  ['timeIntervalSince1970 method throws', () => ({ noteId: 't-date-method', notebookId: 'book-1',
    modifiedDate: { timeIntervalSince1970() { throw new Error('boom'); } } })],
]) {
  assert.throws(() => query.query({ studySetId: 'book-1' }, {
    getNotebookById: () => ({ notes: [makeNote()] }),
    now: () => startMs,
  }), /BRIDGE_RECENT_NOTES_READ_FAILED/, label);
}
for (const [label, container] of [
  ['container count value getter throws', { get count() { throw new Error('boom'); }, objectAtIndex: () => null }],
  ['container count method throws', { count() { throw new Error('boom'); }, objectAtIndex: () => null }],
  ['container length getter throws', { get length() { throw new Error('boom'); } }],
  ['container objectAtIndex throws', { count: 2, objectAtIndex() { throw new Error('boom'); } }],
]) {
  assert.throws(() => query.query({ studySetId: 'book-1' }, {
    getNotebookById: () => ({ notes: container }),
    now: () => startMs,
  }), /BRIDGE_RECENT_NOTES_READ_FAILED/, label);
}

// modifiedSinceIso accepts cards newer by modification time or by creation time, with >=.
const modifiedHit = run({ modifiedSinceIso: '2026-12-15T04:00:00.000Z' });
assert.deepEqual(modifiedHit.items.map(item => item.noteId), ['c3', 'c1', 'c2', 'c5', 'c4', 'c12']);
assert.equal(modifiedHit.matchedCount, 6);
assert.equal(modifiedHit.truncated, false);
assert.equal(modifiedHit.items.find(item => item.noteId === 'c3').modifiedDate, null);
assert.equal(modifiedHit.items.find(item => item.noteId === 'c12').modifiedDate, iso('2026-12-10T00:00:00Z'));

// createdSinceIso includes equality and drops cards with an unparsable creation time.
const createdHit = run({ createdSinceIso: '2026-12-15T03:00:00.000Z' });
assert.deepEqual(createdHit.items.map(item => item.noteId), ['c3', 'c5', 'c7', 'c8', 'c12']);
assert.equal(createdHit.matchedCount, 5);

const combined = run({
  modifiedSinceIso: '2026-12-15T04:00:00.000Z',
  createdSinceIso: '2026-12-15T04:00:00.000Z',
});
assert.deepEqual(combined.items.map(item => item.noteId), ['c3', 'c5', 'c12']);
assert.equal(combined.matchedCount, 3);

assert.deepEqual(run({ colorIndices: [0] }).items.map(item => item.noteId), ['c1', 'c4', 'c8', 'c11', 'c6', 'c9']);
assert.deepEqual(run({ colorIndices: [0, 7] }).items.map(item => item.noteId), ['c1', 'c2', 'c4', 'c7', 'c8', 'c11', 'c6', 'c12', 'c9']);
assert.deepEqual(run({ colorIndices: [0, 7, 10] }).items.map(item => item.noteId), ['c3', 'c1', 'c2', 'c4', 'c7', 'c8', 'c11', 'c6', 'c12', 'c9']);
assert.deepEqual(run({ colorIndices: [] }).items, expectedFull);

const limited = run({ limit: 3 });
assert.deepEqual(limited.items.map(item => item.noteId), ['c3', 'c1', 'c2']);
assert.equal(limited.matchedCount, 12);
assert.equal(limited.returnedCount, 3);
assert.equal(limited.truncated, true);
assert.equal(run({ limit: 11 }).truncated, true);
assert.equal(run({ limit: 12 }).truncated, false);
const filteredLimited = run({ limit: 5, modifiedSinceIso: '2026-12-15T04:00:00.000Z' });
assert.equal(filteredLimited.matchedCount, 6);
assert.equal(filteredLimited.returnedCount, 5);
assert.equal(filteredLimited.truncated, true);
assert.deepEqual(filteredLimited.items.map(item => item.noteId), ['c3', 'c1', 'c2', 'c5', 'c4']);

assert.throws(() => run({ limit: 0 }), /BRIDGE_RECENT_NOTES_INVALID_LIMIT/);
assert.throws(() => run({ limit: 2001 }), /BRIDGE_RECENT_NOTES_INVALID_LIMIT/);
assert.throws(() => run({ modifiedSinceIso: 'not-a-date' }), /BRIDGE_RECENT_NOTES_INVALID_MODIFIED_SINCE/);
assert.throws(() => run({ createdSinceIso: 'not-a-date' }), /BRIDGE_RECENT_NOTES_INVALID_CREATED_SINCE/);

// Duplicate note IDs are dirty data and must fail closed.
for (const duplicateNotes of [
  [{ noteId: 'dup', notebookId: 'book-1', noteTitle: 'A' }, { noteId: 'dup', notebookId: 'book-1', noteTitle: 'B' }],
  [{ noteId: 'dup', notebookId: 'book-1', noteTitle: 'A' }, { noteId: 'dup', notebookId: 'book-1', hidden: true }],
]) {
  assert.throws(() => query.query({ studySetId: 'book-1' }, {
    getNotebookById: () => ({ notes: duplicateNotes }),
    now: () => startMs,
  }), /BRIDGE_RECENT_NOTES_AMBIGUOUS_NOTE/);
}

// Action message parsing: strict schema, ISO calendar validation and normalized parameters.
const parse = actionMessage.parse;
const base = 'mnknowledgebase?action=queryRecentNotes&noteId=anchor&studySetId=book-1';
const minimal = parse(base);
assert.equal(minimal.action, 'queryRecentNotes');
assert.equal(minimal.noteId, 'anchor');
assert.equal(minimal.studySetId, 'book-1');
assert.equal(minimal.colorIndices, null);
assert.equal(minimal.colorIndex, undefined);
assert.equal(minimal.limit, 500);
assert.equal(minimal.modifiedSinceIso, undefined);
assert.equal(minimal.createdSinceIso, undefined);
assert.equal(parse('mnknowledgebase?action=queryRecentNotes&id=anchor&studySetId=book-1').noteId, 'anchor');
assert.equal(parse('mnknowledgebase?action=queryRecentNotes&noteId=anchor&studySetId=' + 'a'.repeat(128)).studySetId.length, 128);
assert.equal(parse(base + '&limit=1').limit, 1);
assert.equal(parse(base + '&limit=2000').limit, 2000);
assert.deepEqual(parse(base + '&colorIndex=0').colorIndices, [0]);
assert.deepEqual(parse(base + '&colorIndex=7,0').colorIndices, [0, 7]);
assert.deepEqual(parse(base + '&colorIndex=' + encodeURIComponent('[10,0,7]')).colorIndices, [0, 7, 10]);
for (const [rawColor, expectedIds] of [
  ['0', ['c1', 'c4', 'c8', 'c11', 'c6', 'c9']],
  ['0,7', ['c1', 'c2', 'c4', 'c7', 'c8', 'c11', 'c6', 'c12', 'c9']],
  ['[0,7,10]', ['c3', 'c1', 'c2', 'c4', 'c7', 'c8', 'c11', 'c6', 'c12', 'c9']],
]) {
  const parsed = parse(base + '&colorIndex=' + encodeURIComponent(rawColor));
  const result = query.query({
    studySetId: parsed.studySetId,
    colorIndices: parsed.colorIndices,
    limit: parsed.limit,
  }, { getNotebookById: () => notebook, now: () => startMs });
  assert.deepEqual(result.items.map(item => item.noteId), expectedIds, rawColor);
}
assert.equal(parse(base + '&modifiedSinceIso=' + encodeURIComponent('2026-12-15T14:30:00+08:00')).modifiedSinceIso,
  '2026-12-15T06:30:00.000Z');
assert.equal(parse(base + '&createdSinceIso=' + encodeURIComponent('2026-12-15T06:30:00.999-05:00')).createdSinceIso,
  '2026-12-15T11:30:00.999Z');
assert.equal(parse(base + '&createdSinceIso=' + encodeURIComponent('2024-02-29T00:00:00Z')).createdSinceIso,
  '2024-02-29T00:00:00.000Z');

const invalidMessages = [
  'mnknowledgebase?action=queryRecentNotes&noteId=anchor',
  'mnknowledgebase?action=queryRecentNotes&noteId=anchor&studySetId=bad.id',
  'mnknowledgebase?action=queryRecentNotes&noteId=anchor&studySetId=' + 'a'.repeat(129),
  base + '&foo=bar',
  base + '&allowSummary=true',
  base + '&studySetId=book-1',
  base + '&limit=0',
  base + '&limit=2001',
  base + '&limit=-5',
  base + '&limit=abc',
  base + '&limit=1.5',
  base + '&colorIndex=-1',
  base + '&colorIndex=16',
  base + '&colorIndex=' + encodeURIComponent('0,'),
  base + '&colorIndex=' + encodeURIComponent('[]'),
  base + '&colorIndex=abc',
  base + '&colorIndex=' + encodeURIComponent('0,0'),
  base + '&colorIndex=' + encodeURIComponent('[0,0]'),
  base + '&colorIndex=' + encodeURIComponent('0,,1'),
  base + '&colorIndex=' + encodeURIComponent('1.5'),
  base + '&colorIndex=' + encodeURIComponent('["1"]'),
  base + '&modifiedSinceIso=' + encodeURIComponent('2026-12-15T00:00:00'),
  base + '&modifiedSinceIso=' + encodeURIComponent('2026-02-31T00:00:00Z'),
  base + '&modifiedSinceIso=' + encodeURIComponent('2026-02-29T00:00:00Z'),
  base + '&modifiedSinceIso=abc',
  base + '&modifiedSinceIso=' + encodeURIComponent('2026-12-15T24:00:00Z'),
  base + '&modifiedSinceIso=' + encodeURIComponent('2026-12-15T00:00:00+0800'),
  base + '&createdSinceIso=' + encodeURIComponent('2026-12-15T00:00:00'),
  base + '&createdSinceIso=' + encodeURIComponent('2026-02-31T00:00:00Z'),
  base + '&createdSinceIso=abc',
  base + '&modifiedSinceIso=' + encodeURIComponent('x'.repeat(1025)),
];
for (const message of invalidMessages) assert.equal(parse(message), null, message);

function makeHarness({ notebooks = new Map(), anchorId = 'anchor', summary = false } = {}) {
  const key = bridge.ADDON_OPTIONS_KEY;
  const dict = obj => ({ objectForKey: k => obj[k], allKeys: () => Object.keys(obj) });
  const state = {};
  const journal = new Map();
  const writes = [];
  const errors = [];
  const counters = { savedb: 0, refresh: 0, focus: 0 };
  const queryCalls = { count: 0, lastDeps: null };
  const anchor = {
    noteId: anchorId,
    notebookId: 'book-1',
    summary,
    get options() {
      return dict({ [key]: { ...dict(state), objectForKey(k) { return state[k]; } } });
    },
    setAddonValueForKey(value, k) {
      writes.push([k, value]);
      if (typeof value === 'string' && Buffer.byteLength(value) > 16384) return false;
      if (value === null) delete state[k]; else state[k] = value;
      return true;
    },
    focusInMindMap() { counters.focus++; },
  };
  const notes = new Map([
    [anchorId, anchor],
    ['parent', { noteId: 'parent', notebookId: 'book-1', focusInMindMap() { counters.focus++; } }],
  ]);
  const fakeDatabase = {
    sharedInstance: () => ({
      getNotebookById: id => notebooks.get(id),
      savedb: () => { counters.savedb++; return true; },
    }),
  };
  global.Database = fakeDatabase;
  global.Application = { sharedInstance: () => ({ refreshAfterDBChanged() { counters.refresh++; } }) };
  global.KnowledgeBaseRecentNotesQuery = {
    query(params, deps) {
      queryCalls.count++;
      queryCalls.lastDeps = deps;
      return query.query(params, deps);
    },
  };
  const owner = {};
  const context = { studySetId: 'book-1', database: 'test-db' };
  const deps = {
    context: () => context,
    receiptPath: (_, rpcId) => rpcId,
    readReceipt: id => journal.get(id) || null,
    writeReceipt: (id, value) => journal.set(id, structuredClone(value)),
    getNote: id => notes.get(id),
    wrapNote: note => note,
    saveDatabase: () => { counters.savedb++; return true; },
    logError: error => errors.push(error),
    digest: value => createHash('sha256').update(value).digest('hex'),
  };
  let serial = 0;
  function start(message) {
    state.bridgeRpcId = 'rpc-' + (++serial);
    state.bridgeRpcPending = '1';
    state.bridgeRpcStatus = 'pending';
    state.bridgeRpcMessage = message;
    return bridge.runCardCommandForNote(owner, bridge.COMMAND_ID, anchorId, deps);
  }
  function replay() {
    return bridge.runCardCommandForNote(owner, bridge.COMMAND_ID, anchorId, deps);
  }
  function receipt() {
    assert.equal(state.bridgeRpcPending, undefined);
    assert.equal(state.bridgeRpcResultId, state.bridgeRpcId);
    assert.deepEqual(writes.at(-1), ['bridgeRpcPending', null]);
    const count = Number(state.bridgeRpcResultChunkCount);
    let raw;
    if (count > 0) {
      for (let index = 0; index < count; index++) {
        const chunk = state['bridgeRpcResultChunk' + index];
        assert.equal(typeof chunk, 'string');
        assert.ok(Buffer.byteLength(chunk) <= 16384);
      }
      raw = Array.from({ length: count }, (_, index) => state['bridgeRpcResultChunk' + index]).join('');
    } else {
      raw = state.bridgeRpcResult;
    }
    assert.equal(typeof raw, 'string');
    const parsed = JSON.parse(raw);
    assert.deepEqual(parsed, journal.get(state.bridgeRpcId));
    return { receipt: parsed, raw, chunkCount: count };
  }
  return { state, journal, writes, errors, counters, queryCalls, start, replay, receipt, anchor, deps, owner, context };
}

// End-to-end control-card flow through CardCommands + Results + the default query injection.
const smallNotebook = {
  notes: [
    { noteId: 'a', notebookId: 'book-1', noteTitle: '甲', colorIndex: 0, fillIndex: 1, parentNote: null,
      createDate: '2026-12-15T05:00:00.000Z', modifiedDate: '2026-12-15T05:00:00.000Z' },
    { noteId: 'b', notebookId: 'book-1', noteTitle: '乙', colorIndex: 7, fillIndex: 2, parentNote: { noteId: 'a' },
      createDate: '2026-12-14T00:00:00.000Z', modifiedDate: '2026-12-15T06:00:00.000Z' },
    { noteId: 'hidden', notebookId: 'book-1', hidden: true, noteTitle: '隐藏' },
  ],
};
const largeNotes = [];
{
  const largeBase = Date.parse('2026-12-01T00:00:00.000Z');
  for (let index = 0; index < 500; index++) {
    largeNotes.push({
      noteId: 'chunk-' + String(index).padStart(3, '0'),
      notebookId: 'large-book',
      noteTitle: '中文标题😀' + '内容'.repeat(40) + index,
      colorIndex: 0,
      fillIndex: 1,
      parentNote: null,
      createDate: new Date(largeBase + index * 1000).toISOString(),
      modifiedDate: new Date(largeBase + index * 1000).toISOString(),
    });
  }
}
const notebooks = new Map([
  ['book-1', smallNotebook],
  ['large-book', { notes: largeNotes }],
  ['dup-book', { notes: [
    { noteId: 'same', notebookId: 'dup-book', noteTitle: 'A' },
    { noteId: 'same', notebookId: 'dup-book', noteTitle: 'B' },
  ] }],
]);
try {
  {
    const harness = makeHarness({ notebooks });
    assert.equal(harness.start('mnknowledgebase?action=queryRecentNotes&noteId=anchor&studySetId=book-1'), true);
    const { receipt } = harness.receipt();
    assert.equal(receipt.action, 'queryRecentNotes');
    assert.equal(receipt.state, 'completed');
    assert.equal(receipt.ok, true);
    assert.equal(receipt.resultNoteId, 'anchor');
    assert.equal(receipt.targetNoteId, 'anchor');
    assert.equal(receipt.studySetId, 'book-1');
    assert.equal(receipt.totalNoteCount, 2);
    assert.equal(receipt.matchedCount, 2);
    assert.equal(receipt.returnedCount, 2);
    assert.equal(receipt.truncated, false);
    assert.equal(typeof receipt.timingMs, 'number');
    assert.match(receipt.serverNowIso, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.deepEqual(receipt.items, [
      { noteId: 'b', parentNoteId: 'a', title: '乙', colorIndex: 7, fillIndex: 2,
        createDate: iso('2026-12-14T00:00:00Z'), modifiedDate: iso('2026-12-15T06:00:00Z') },
      { noteId: 'a', parentNoteId: null, title: '甲', colorIndex: 0, fillIndex: 1,
        createDate: iso('2026-12-15T05:00:00Z'), modifiedDate: iso('2026-12-15T05:00:00Z') },
    ]);
    assert.equal(typeof harness.queryCalls.lastDeps.getNotebookById, 'function');
    assert.equal(harness.queryCalls.count, 1);
    assert.deepEqual(harness.counters, { savedb: 0, refresh: 0, focus: 0 });
    assert.deepEqual(harness.errors, []);

    assert.equal(harness.start('mnknowledgebase?action=queryRecentNotes&noteId=anchor&studySetId=book-1&colorIndex=0'), true);
    assert.deepEqual(harness.receipt().receipt.items.map(item => item.noteId), ['a']);
    assert.equal(harness.start('mnknowledgebase?action=queryRecentNotes&noteId=anchor&studySetId=book-1&modifiedSinceIso='
      + encodeURIComponent('2026-12-15T13:00:00+08:00') + '&limit=1'), true);
    const filtered = harness.receipt().receipt;
    assert.equal(filtered.matchedCount, 2);
    assert.equal(filtered.returnedCount, 1);
    assert.equal(filtered.truncated, true);
    assert.deepEqual(filtered.items.map(item => item.noteId), ['b']);
    assert.equal(harness.start('mnknowledgebase?action=queryRecentNotes&noteId=anchor&studySetId=book-1&createdSinceIso='
      + encodeURIComponent('2026-12-15T00:00:00Z')), true);
    assert.deepEqual(harness.receipt().receipt.items.map(item => item.noteId), ['a']);
    assert.deepEqual(harness.counters, { savedb: 0, refresh: 0, focus: 0 });
    assert.deepEqual(harness.errors, []);
  }

  {
    const harness = makeHarness({ notebooks });
    const message = 'mnknowledgebase?action=queryRecentNotes&noteId=anchor&studySetId=large-book&limit=500';
    assert.equal(harness.start(message), true);
    const { receipt, raw, chunkCount } = harness.receipt();
    assert.ok(Buffer.byteLength(raw) > 16384);
    assert.ok(chunkCount > 1);
    assert.equal(receipt.state, 'completed');
    assert.equal(receipt.totalNoteCount, 500);
    assert.equal(receipt.matchedCount, 500);
    assert.equal(receipt.returnedCount, 500);
    assert.equal(receipt.truncated, false);
    const expectedIds = Array.from({ length: 500 }, (_, index) => 'chunk-' + String(499 - index).padStart(3, '0'));
    assert.deepEqual(receipt.items.map(item => item.noteId), expectedIds);
    for (const item of receipt.items) assert.match(item.title, /^中文标题😀内容/);
    assert.deepEqual(harness.counters, { savedb: 0, refresh: 0, focus: 0 });

    // A smaller following receipt must drop stale chunks instead of mixing them.
    assert.equal(harness.start('mnknowledgebase?action=queryRecentNotes&noteId=anchor&studySetId=book-1'), true);
    const smaller = harness.receipt();
    assert.equal(smaller.chunkCount, 0);
    assert.equal(smaller.receipt.items.length, 2);
    assert.equal(harness.state.bridgeRpcResultChunkCount, '0');
    assert.equal(Object.keys(harness.state).some(key => /Chunk\d+$/.test(key)), false);
    assert.deepEqual(harness.counters, { savedb: 0, refresh: 0, focus: 0 });
  }

  // P1-1: cross-study-set success receipts must replay by the original rpcId
  // after a lost receipt, and stay bound to the control card's study set.
  {
    const harness = makeHarness({ notebooks });
    const message = 'mnknowledgebase?action=queryRecentNotes&noteId=anchor&studySetId=large-book&limit=500';
    assert.equal(harness.start(message), true);
    const first = harness.receipt();
    const rpcId = harness.state.bridgeRpcId;
    assert.ok(first.chunkCount > 1);
    assert.equal(first.receipt.state, 'completed');
    assert.equal(first.receipt.studySetId, 'large-book');
    assert.equal(first.receipt.controlStudySetId, 'book-1');
    assert.equal(first.receipt.returnedCount, 500);
    assert.equal(harness.queryCalls.count, 1);

    delete harness.state.bridgeRpcResultId;
    harness.state.bridgeRpcPending = '1';
    harness.state.bridgeRpcStatus = 'pending';
    assert.equal(harness.state.bridgeRpcId, rpcId);
    assert.equal(harness.state.bridgeRpcMessage, message);
    assert.equal(bridge.queryCardCommandsForNote(harness.owner, 'anchor', harness.deps).length, 1);

    assert.equal(harness.replay(), true);
    assert.equal(harness.state.bridgeRpcId, rpcId);
    const replayed = harness.receipt();
    assert.equal(harness.queryCalls.count, 1);
    assert.equal(replayed.raw, first.raw);
    assert.equal(replayed.chunkCount, first.chunkCount);
    assert.deepEqual(replayed.receipt, first.receipt);
    assert.equal(replayed.receipt.studySetId, 'large-book');
    assert.equal(replayed.receipt.controlStudySetId, 'book-1');
    assert.equal(harness.state.bridgeRpcStatus, 'completed');
    assert.equal(bridge.queryCardCommandsForNote(harness.owner, 'anchor', harness.deps).length, 0);
    assert.deepEqual(harness.counters, { savedb: 0, refresh: 0, focus: 0 });
    assert.deepEqual(harness.errors, []);
  }

  // Same-study-set replay remains a valid control comparison.
  {
    const harness = makeHarness({ notebooks });
    const message = 'mnknowledgebase?action=queryRecentNotes&noteId=anchor&studySetId=book-1';
    assert.equal(harness.start(message), true);
    const first = harness.receipt();
    const rpcId = harness.state.bridgeRpcId;
    assert.equal(first.receipt.studySetId, 'book-1');
    assert.equal(first.receipt.controlStudySetId, 'book-1');
    assert.equal(harness.queryCalls.count, 1);

    delete harness.state.bridgeRpcResultId;
    harness.state.bridgeRpcPending = '1';
    harness.state.bridgeRpcStatus = 'pending';
    assert.equal(harness.replay(), true);
    const replayed = harness.receipt();
    assert.equal(harness.state.bridgeRpcId, rpcId);
    assert.equal(harness.queryCalls.count, 1);
    assert.equal(replayed.raw, first.raw);
    assert.deepEqual(replayed.receipt, first.receipt);
    assert.deepEqual(harness.counters, { savedb: 0, refresh: 0, focus: 0 });
    assert.deepEqual(harness.errors, []);
  }

  // Switching the control card context to another study set must reject replay
  // for the same rpcId and message instead of republishing the old receipt.
  {
    const harness = makeHarness({ notebooks });
    const message = 'mnknowledgebase?action=queryRecentNotes&noteId=anchor&studySetId=large-book&limit=500';
    assert.equal(harness.start(message), true);
    const first = harness.receipt();
    const rpcId = harness.state.bridgeRpcId;

    delete harness.state.bridgeRpcResultId;
    harness.state.bridgeRpcPending = '1';
    harness.state.bridgeRpcStatus = 'pending';
    harness.context.studySetId = 'book-2';
    harness.anchor.notebookId = 'book-2';
    assert.equal(bridge.queryCardCommandsForNote(harness.owner, 'anchor', harness.deps).length, 0);
    assert.equal(harness.replay(), false);
    assert.equal(harness.state.bridgeRpcId, rpcId);
    assert.equal(harness.state.bridgeRpcPending, '1');
    assert.equal(harness.state.bridgeRpcResultId, undefined);
    assert.equal(harness.state.bridgeRpcMessage, message);
    assert.equal(harness.queryCalls.count, 1);
    assert.deepEqual(harness.journal.get(rpcId), first.receipt);
    assert.deepEqual(harness.errors, []);
  }

  // P1-2: container and critical field read failures must fail closed through
  // the control-card channel without ok:true or a new serverNowIso cursor.
  {
    const brokenNotesBook = {};
    Object.defineProperty(brokenNotesBook, 'notes', {
      enumerable: true,
      get() { throw new Error('injected notes getter failure'); },
    });
    const failingNotebooks = new Map([
      ['broken-notes-book', brokenNotesBook],
      ['broken-index-book', { notes: {
        count: () => 2,
        objectAtIndex(index) {
          if (index === 1) throw new Error('injected objectAtIndex failure');
          return { noteId: 'ok-card', notebookId: 'broken-index-book', noteTitle: '正常', colorIndex: 0,
            fillIndex: 1, parentNote: null,
            createDate: '2026-12-15T05:00:00.000Z', modifiedDate: '2026-12-15T05:00:00.000Z' };
        },
      } }],
      ['broken-modified-book', { notes: [{
        noteId: 'bad-modified', notebookId: 'broken-modified-book', noteTitle: '坏字段',
        get modifiedDate() { throw new Error('injected modifiedDate getter failure'); },
      }] }],
      ['broken-title-book', { notes: [{
        noteId: 'bad-title', notebookId: 'broken-title-book',
        get noteTitle() { throw new Error('injected noteTitle getter failure'); },
      }] }],
      ['broken-hidden-book', { notes: [{
        noteId: 'bad-hidden', notebookId: 'broken-hidden-book',
        get hidden() { throw new Error('injected hidden getter failure'); },
      }] }],
    ]);
    for (const [label, studySetId] of [
      ['book.notes getter throws', 'broken-notes-book'],
      ['NSArray count=2 objectAtIndex(1) throws', 'broken-index-book'],
      ['modifiedDate getter throws', 'broken-modified-book'],
      ['noteTitle getter throws', 'broken-title-book'],
      ['hidden getter throws', 'broken-hidden-book'],
    ]) {
      const harness = makeHarness({ notebooks: failingNotebooks });
      const message = 'mnknowledgebase?action=queryRecentNotes&noteId=anchor&studySetId=' + studySetId;
      assert.equal(harness.start(message), false, label);
      const { receipt } = harness.receipt();
      assert.equal(receipt.state, 'error', label);
      assert.equal(receipt.errorCode, 'BRIDGE_RECENT_NOTES_READ_FAILED', label);
      assert.equal('ok' in receipt, false, label);
      assert.equal('serverNowIso' in receipt, false, label);
      assert.equal(receipt.resultNoteId, null, label);
      assert.equal(receipt.studySetId, 'book-1', label);
      assert.equal(receipt.controlStudySetId, 'book-1', label);
      assert.equal(harness.queryCalls.count, 1, label);
      assert.deepEqual(harness.counters, { savedb: 0, refresh: 0, focus: 0 }, label);
    }
  }

  {
    const harness = makeHarness({ notebooks });
    const invalidSuffixes = [
      ['missing studySetId', null],
      ['invalid studySetId', '&studySetId=bad.id'],
      ['unknown param', '&studySetId=book-1&foo=bar'],
      ['allowSummary', '&studySetId=book-1&allowSummary=true'],
      ['duplicate studySetId', '&studySetId=book-1&studySetId=book-1'],
      ['missing timezone', '&studySetId=book-1&modifiedSinceIso=' + encodeURIComponent('2026-12-15T00:00:00')],
      ['overflow date', '&studySetId=book-1&modifiedSinceIso=' + encodeURIComponent('2026-02-31T00:00:00Z')],
      ['invalid created date', '&studySetId=book-1&createdSinceIso=abc'],
      ['color negative', '&studySetId=book-1&colorIndex=-1'],
      ['color out of range', '&studySetId=book-1&colorIndex=16'],
      ['color trailing comma', '&studySetId=book-1&colorIndex=' + encodeURIComponent('0,')],
      ['color empty array', '&studySetId=book-1&colorIndex=' + encodeURIComponent('[]')],
      ['color text', '&studySetId=book-1&colorIndex=abc'],
      ['color duplicate', '&studySetId=book-1&colorIndex=' + encodeURIComponent('0,0')],
      ['limit zero', '&studySetId=book-1&limit=0'],
      ['limit too large', '&studySetId=book-1&limit=2001'],
      ['limit negative', '&studySetId=book-1&limit=-5'],
      ['limit text', '&studySetId=book-1&limit=abc'],
    ];
    for (const [label, suffix] of invalidSuffixes) {
      const message = 'mnknowledgebase?action=queryRecentNotes&noteId=anchor' + (suffix === null ? '' : suffix);
      assert.equal(harness.start(message), false, label);
      const { receipt } = harness.receipt();
      assert.equal(receipt.state, 'error', label);
      assert.equal(receipt.errorCode, 'BRIDGE_INVALID_PARAMS', label);
    }
    assert.equal(harness.queryCalls.count, 0);

    assert.equal(harness.start('mnknowledgebase?action=queryRecentNotes&noteId=anchor&studySetId=missing-book'), false);
    assert.equal(harness.receipt().receipt.errorCode, 'BRIDGE_RECENT_NOTES_STUDY_SET_NOT_FOUND');
    assert.equal(harness.queryCalls.count, 1);

    assert.equal(harness.start('mnknowledgebase?action=queryRecentNotes&noteId=parent&studySetId=book-1'), false);
    assert.equal(harness.receipt().receipt.errorCode, 'BRIDGE_ANCHOR_MISMATCH');
    assert.equal(harness.queryCalls.count, 1);

    assert.equal(harness.start('mnknowledgebase?action=queryRecentNotes&noteId=anchor&studySetId=dup-book'), false);
    assert.equal(harness.receipt().receipt.errorCode, 'BRIDGE_RECENT_NOTES_AMBIGUOUS_NOTE');
    assert.equal(harness.queryCalls.count, 2);
    assert.deepEqual(harness.counters, { savedb: 0, refresh: 0, focus: 0 });
  }

  // Summary control cards follow the existing non-terminal query policy and remain accepted.
  {
    const harness = makeHarness({ notebooks, anchorId: 'summary-anchor', summary: true });
    assert.equal(harness.start('mnknowledgebase?action=queryRecentNotes&noteId=summary-anchor&studySetId=book-1'), true);
    const { receipt } = harness.receipt();
    assert.equal(receipt.state, 'completed');
    assert.equal(receipt.resultNoteId, 'summary-anchor');
    assert.equal(receipt.returnedCount, 2);
    assert.deepEqual(harness.counters, { savedb: 0, refresh: 0, focus: 0 });
  }
} finally {
  delete global.Database;
  delete global.Application;
  delete global.KnowledgeBaseRecentNotesQuery;
}

// 3500-card offline performance benchmark with filtering, deterministic sorting and limit=500.
{
  const benchNotes = [];
  const base = Date.parse('2026-12-01T00:00:00.000Z');
  for (let index = 0; index < 3500; index++) {
    const stamp = new Date(base + index * 60000).toISOString();
    benchNotes.push({
      noteId: 'bench-' + String(index).padStart(4, '0'),
      notebookId: 'bench-book',
      noteTitle: '基准卡片 ' + index,
      colorIndex: [0, 7, 10][index % 3],
      fillIndex: index % 8,
      parentNote: null,
      createDate: stamp,
      modifiedDate: stamp,
    });
  }
  for (let index = 0; index < 100; index++) benchNotes.push({ noteId: 'hidden-' + index, notebookId: 'bench-book', hidden: true });
  for (let index = 0; index < 50; index++) benchNotes.push({ noteId: 'flash-' + index, notebookId: 'bench-book', flashcard: true });
  for (let index = 0; index < 50; index++) benchNotes.push({ noteId: 'other-' + index, notebookId: 'other-book' });

  const benchBook = { notes: benchNotes };
  const since = new Date(base + 1000 * 60000).toISOString();
  const wallStart = performance.now();
  const bench = query.query({
    studySetId: 'bench-book',
    colorIndices: [0, 7, 10],
    modifiedSinceIso: since,
    limit: 500,
  }, { getNotebookById: id => id === 'bench-book' ? benchBook : undefined });
  const wallMs = performance.now() - wallStart;
  assert.equal(bench.ok, true);
  assert.equal(bench.totalNoteCount, 3500);
  assert.equal(bench.matchedCount, 2500);
  assert.equal(bench.returnedCount, 500);
  assert.equal(bench.truncated, true);
  assert.equal(bench.items[0].noteId, 'bench-3499');
  assert.equal(bench.items[499].noteId, 'bench-3000');
  assert.ok(Number.isFinite(bench.timingMs) && bench.timingMs >= 0 && bench.timingMs < 1000,
    '3500-card query timingMs=' + bench.timingMs);
  assert.ok(wallMs < 2000, '3500-card wall time=' + wallMs);
  console.log('3500-card recent-notes benchmark: timingMs=' + bench.timingMs + ', wallMs=' + wallMs.toFixed(2));
}

console.log('Recent notes read-only query, strict action validation, control-card chunks and 3500-card benchmark passed.');
