// Pure in-memory read-only incremental scan over a study set's mind-map cards.
// Never writes card properties, never saves the database and never touches UI.
var KnowledgeBaseRecentNotesQuery = (() => {
  'use strict';
  const fail = code => { throw new Error('BRIDGE_RECENT_NOTES_' + code); };

  function isNSNullLike(value) {
    if (value === null || value === undefined) return true;
    if (typeof value !== 'object') return false;
    try {
      if (typeof NSNull !== 'undefined' && NSNull) {
        if (typeof NSNull.null === 'function' && value === NSNull.null()) return true;
        if (typeof NSNull.new === 'function' && value === NSNull.new()) return true;
      }
    } catch (_) {}
    try {
      if (typeof value.className === 'function' && String(value.className()) === 'NSNull') return true;
    } catch (_) {}
    try {
      if (['null', '<null>', 'NSNull', '[object NSNull]'].includes(String(value))) return true;
    } catch (_) {}
    return false;
  }

  // Reading any critical card field or container member must distinguish a real
  // null/undefined/NSNull value from an accessor that throws: the former keeps
  // the existing empty semantics, the latter fails the whole query closed.
  const readField = (obj, key) => {
    if (!obj) return undefined;
    try { return obj[key]; } catch (_) { return fail('READ_FAILED'); }
  };

  function text(value) {
    if (value === null || value === undefined || isNSNullLike(value)) return '';
    try { return String(value); } catch (_) { return fail('READ_FAILED'); }
  }

  function finiteInt(raw) {
    if (raw === null || raw === undefined || isNSNullLike(raw)) return null;
    if (typeof raw === 'boolean') return null;
    if (typeof raw === 'string' && raw.trim() === '') return null;
    const value = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(value) && Number.isInteger(value) ? value : null;
  }

  function validEpochMs(number) {
    return Number.isFinite(number) && Math.abs(number) <= 8640000000000000;
  }

  function toEpochMs(raw) {
    if (raw === null || raw === undefined || isNSNullLike(raw)) return null;
    if (typeof raw === 'object') {
      let dateLike = raw instanceof Date;
      if (!dateLike) {
        try {
          dateLike = typeof raw.getTime === 'function' &&
            Object.prototype.toString.call(raw) === '[object Date]';
        } catch (_) { fail('READ_FAILED'); }
      }
      if (dateLike) {
        let value;
        try { value = raw.getTime(); } catch (_) { fail('READ_FAILED'); }
        return validEpochMs(value) ? value : null;
      }
      let interval;
      try { interval = raw.timeIntervalSince1970; } catch (_) { fail('READ_FAILED'); }
      if (typeof interval === 'function') {
        let seconds;
        try { seconds = interval.call(raw); } catch (_) { fail('READ_FAILED'); }
        const ms = Math.round(seconds * 1000);
        return validEpochMs(ms) ? ms : null;
      }
      if (typeof interval === 'number') {
        const ms = Math.round(interval * 1000);
        return validEpochMs(ms) ? ms : null;
      }
      return null;
    }
    if (typeof raw === 'string') {
      const value = Date.parse(raw);
      return Number.isFinite(value) ? value : null;
    }
    return null;
  }

  function parentNoteIdOf(note) {
    const parent = readField(note, 'parentNote');
    if (parent === null || parent === undefined || isNSNullLike(parent)) return null;
    const rawId = readField(parent, 'noteId');
    if (rawId === null || rawId === undefined || isNSNullLike(rawId)) return null;
    const id = text(rawId);
    return id === '' ? null : id;
  }

  function titleOf(note) {
    const raw = readField(note, 'noteTitle');
    if (raw === null || raw === undefined || isNSNullLike(raw)) return '';
    try { return String(raw); } catch (_) { return fail('READ_FAILED'); }
  }

  function optionalTimeMs(raw, code) {
    if (raw === undefined || raw === null) return null;
    const ms = toEpochMs(raw);
    if (ms === null) fail(code);
    return ms;
  }

  function notesShape(raw) {
    if (raw === null || raw === undefined || isNSNullLike(raw)) return 'empty';
    if (Array.isArray(raw)) return 'array';
    if (typeof raw !== 'object') return null;
    if (typeof readField(raw, 'objectAtIndex') === 'function') {
      const count = readField(raw, 'count');
      if (typeof count === 'function' || typeof count === 'number') return 'nsarray';
      return null;
    }
    const length = readField(raw, 'length');
    return Number.isSafeInteger(length) && length >= 0 ? 'arraylike' : null;
  }

  function resolveDeps(deps) {
    const custom = deps || {};
    return {
      getNotebookById: typeof custom.getNotebookById === 'function'
        ? custom.getNotebookById
        : id => Database.sharedInstance().getNotebookById(id),
      now: typeof custom.now === 'function' ? custom.now : () => Date.now(),
    };
  }

  function compareDescNullLast(a, b) {
    if (a === b) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return b - a;
  }

  function isoOrNull(ms) {
    if (ms === null) return null;
    const date = new Date(ms);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }

  function query(params, deps) {
    const p = params || {};
    const source = resolveDeps(deps);
    const studySetId = typeof p.studySetId === 'string' ? p.studySetId : '';
    if (!studySetId) fail('STUDY_SET_NOT_FOUND');

    let book;
    try { book = source.getNotebookById(studySetId); } catch (_) { book = null; }
    if (!book || isNSNullLike(book)) fail('STUDY_SET_NOT_FOUND');

    // Sample the cursor timestamp before touching any note so that cards written
    // during this scan remain newer than serverNowIso for the next incremental round.
    const startedMs = source.now();
    if (!Number.isFinite(startedMs) || !validEpochMs(startedMs)) fail('INVALID_CLOCK');
    const serverNowIso = new Date(startedMs).toISOString();

    let rawNotes;
    try { rawNotes = book.notes; } catch (_) { fail('READ_FAILED'); }
    const shape = notesShape(rawNotes);
    if (shape === null) fail('STUDY_SET_NOT_FOUND');

    let count = 0;
    if (shape === 'array' || shape === 'arraylike') {
      try { count = rawNotes.length; } catch (_) { fail('READ_FAILED'); }
    } else if (shape === 'nsarray') {
      let rawCount;
      try {
        rawCount = typeof rawNotes.count === 'function' ? rawNotes.count() : rawNotes.count;
      } catch (_) { fail('READ_FAILED'); }
      if (!Number.isSafeInteger(rawCount) || rawCount < 0) fail('STUDY_SET_NOT_FOUND');
      count = rawCount;
    }

    const modifiedSinceMs = optionalTimeMs(p.modifiedSinceIso, 'INVALID_MODIFIED_SINCE');
    const createdSinceMs = optionalTimeMs(p.createdSinceIso, 'INVALID_CREATED_SINCE');

    let limit = p.limit;
    if (limit === undefined || limit === null) limit = 500;
    if (!Number.isInteger(limit) || limit < 1 || limit > 2000) fail('INVALID_LIMIT');

    let colorSet = null;
    if (Array.isArray(p.colorIndices) && p.colorIndices.length > 0) {
      colorSet = new Set();
      for (const value of p.colorIndices) {
        if (!Number.isInteger(value) || value < 0 || value > 15) fail('INVALID_COLOR_INDEX');
        colorSet.add(value);
      }
    }

    const seen = new Set();
    let totalNoteCount = 0;
    const matched = [];

    for (let index = 0; index < count; index++) {
      let note;
      try {
        note = shape === 'nsarray' ? rawNotes.objectAtIndex(index) : rawNotes[index];
      } catch (_) { fail('READ_FAILED'); }
      if (!note || typeof note !== 'object' || isNSNullLike(note)) continue;

      const rawNoteId = readField(note, 'noteId');
      if (typeof rawNoteId !== 'string' || rawNoteId.trim() === '') continue;
      const noteId = rawNoteId;
      if (seen.has(noteId)) fail('AMBIGUOUS_NOTE');
      seen.add(noteId);

      if (readField(note, 'hidden') === true) continue;
      if (text(readField(note, 'groupNoteId')) !== '') continue;
      const notebookId = text(readField(note, 'notebookId'));
      if (notebookId.startsWith('DELETED_')) continue;
      if (notebookId !== '' && notebookId !== studySetId) continue;
      if (readField(note, 'flashcard') === true) continue;

      totalNoteCount++;
      const createdMs = toEpochMs(readField(note, 'createDate'));
      const modifiedMs = toEpochMs(readField(note, 'modifiedDate'));
      const effectiveModifiedMs = modifiedMs !== null ? modifiedMs : createdMs;
      const colorIndex = finiteInt(readField(note, 'colorIndex'));

      if (colorSet && (colorIndex === null || !colorSet.has(colorIndex))) continue;
      if (modifiedSinceMs !== null) {
        const byModified = modifiedMs !== null && modifiedMs >= modifiedSinceMs;
        const byCreated = createdMs !== null && createdMs >= modifiedSinceMs;
        if (!byModified && !byCreated) continue;
      }
      if (createdSinceMs !== null && !(createdMs !== null && createdMs >= createdSinceMs)) continue;

      matched.push({
        noteId,
        parentNoteId: parentNoteIdOf(note),
        title: titleOf(note),
        colorIndex,
        fillIndex: finiteInt(readField(note, 'fillIndex')),
        createMs: createdMs,
        modifyMs: modifiedMs,
        sortModified: effectiveModifiedMs,
        sortCreated: createdMs,
      });
    }

    matched.sort((a, b) =>
      compareDescNullLast(a.sortModified, b.sortModified) ||
      compareDescNullLast(a.sortCreated, b.sortCreated) ||
      (a.noteId < b.noteId ? -1 : a.noteId > b.noteId ? 1 : 0));

    const matchedCount = matched.length;
    const truncated = matchedCount > limit;
    const page = matched.slice(0, limit);
    const finishedMs = source.now();
    const timingMs = Number.isFinite(finishedMs) && finishedMs >= startedMs ? finishedMs - startedMs : 0;

    return {
      ok: true,
      studySetId,
      serverNowIso,
      totalNoteCount,
      matchedCount,
      returnedCount: page.length,
      truncated,
      timingMs,
      items: page.map(item => ({
        noteId: item.noteId,
        parentNoteId: item.parentNoteId,
        title: item.title,
        colorIndex: item.colorIndex,
        fillIndex: item.fillIndex,
        createDate: isoOrNull(item.createMs),
        modifiedDate: isoOrNull(item.modifyMs),
      })),
    };
  }

  return {query, toEpochMs};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseRecentNotesQuery;
