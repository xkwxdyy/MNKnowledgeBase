var KnowledgeBaseBridgeActionMessage = (() => {
  'use strict';
  const URL_PREFIX = 'marginnote4app://addon/';
  const BOOLEAN_PARAMS = new Set([
    'addToReview', 'recursiveReview', 'reviewEverytime', 'focus', 'linkParentNote',
    'allowPaint', 'preserveLinks', 'setColor', 'allowSummary', 'removeOriginal', 'includeNew', 'repairExistingOnly', 'pending',
    'initializeRegistry',
  ]);
  const excerptActions = new Set(['markExcerptPending', 'refreshSearchCardIndex', 'handoffExcerptRegistry']);
  const ACTION_ALLOWED_PARAMS = Object.freeze({
    batchCompileCards: new Set(['action','jobId','rpcId','schemaVersion','chunkCount','payloadSha256']),
    batchCompileStatus: new Set(['action','jobId','rpcId','schemaVersion']),
    reviseProofCardBatch: new Set(['action','jobId','rpcId','schemaVersion','chunkCount','payloadSha256']),
    reviseProofCardStatus: new Set(['action','jobId','rpcId','schemaVersion']),
    queryReviewDue: new Set(['action','noteId','id','deckId','horizonDays','includeNew','limit']),
    queryRecentNotes: new Set(['action','noteId','id','studySetId','modifiedSinceIso','createdSinceIso','colorIndex','limit']),
    extractComments: new Set(['action','noteId','id','indices','expectedCount','title','colorIndex','removeOriginal','allowPaint']),
    makeCard: new Set(['action', 'noteId', 'id', 'noteType', 'addToReview', 'recursiveReview', 'reviewEverytime', 'focus', 'linkParentNote', 'resultMode']),
    removeComments: new Set(['action', 'noteId', 'id', 'indices', 'expectedCount', 'allowPaint']),
    removeExcerptComment: new Set(['action', 'noteId', 'excerptId', 'index', 'expectedCount', 'expectedRevision', 'mode']),
    mergeSingleExcerpt: new Set(['action', 'noteId', 'sourceNoteId', 'mode', 'previewRpcId',
      'expectedTargetRevision', 'expectedTargetCommentCount', 'expectedChildIdsHash', 'expectedTargetSubtreeHash']),
    markExcerptPending: new Set(['action', 'targetNoteId', 'pending', 'note', 'reason', 'resultMode', 'initializeRegistry']),
    refreshSearchCardIndex: new Set(['action', 'targetNoteId', 'resultMode']),
    handoffExcerptRegistry: new Set(['action', 'targetNoteId', 'mode', 'targetReplicaId', 'transferId', 'resultMode']),
    moveComments: new Set(['action', 'noteId', 'id', 'indices', 'toIndex', 'expectedCount']),
    moveCommentToField: new Set(['action', 'noteId', 'id', 'field', 'index']),
    renewLinks: new Set(['action', 'noteId', 'id']),
    ensureProofApplicationLinks: new Set(['action', 'noteId', 'id']),
    toNoExcerpt: new Set(['action', 'noteId', 'id']),
    ensureTemplateFields: new Set(['action', 'noteId', 'id', 'noteType', 'preserveLinks', 'setColor', 'repairExistingOnly', 'resultMode']),
    setWidth: new Set(['action', 'noteId', 'id', 'width']),
  });
  for (const [action,schema] of Object.entries(ACTION_ALLOWED_PARAMS)) {
    if (!excerptActions.has(action) && !['batchCompileCards', 'batchCompileStatus', 'reviseProofCardBatch', 'reviseProofCardStatus', 'queryReviewDue', 'queryRecentNotes', 'mergeSingleExcerpt'].includes(action)) schema.add('allowSummary');
  }

  const withoutFragment = message => message.split('#', 1)[0];

  // Invalid requests can still carry unambiguous receipt correlation fields.
  function mergeReceiptIdentity(raw) {
    if (typeof raw !== 'string' || raw.length > 8192) return {};
    const message = withoutFragment(raw);
    const values = new Map(), duplicates = new Set();
    for (const pair of message.slice(message.indexOf('?') + 1).split('&')) {
      const separator = pair.indexOf('=');
      try {
        const name = decodeURIComponent(separator < 0 ? pair : pair.slice(0, separator));
        if (!['mode', 'noteId', 'sourceNoteId'].includes(name)) continue;
        if (values.has(name)) duplicates.add(name);
        values.set(name, '');
        if (separator >= 0) values.set(name, decodeURIComponent(pair.slice(separator + 1)));
      } catch (_) { /* A malformed field carries no usable identity. */ }
    }
    const read = name => !duplicates.has(name) && values.get(name) || '';
    const identity = {};
    for (const name of ['noteId', 'sourceNoteId']) {
      const value = read(name);
      if (/^[A-Za-z0-9_-]{1,128}$/.test(value)) identity[name] = value;
    }
    const mode = read('mode');
    if (['preview', 'merge'].includes(mode)) identity.mode = mode;
    return identity;
  }

  // Detect reserved actions before the old URL parser folds duplicate keys or values.
  function terminalAction(raw) {
    if (typeof raw !== 'string') return null;
    let message = withoutFragment(raw.trim());
    if (message.toLowerCase().startsWith(URL_PREFIX)) message = message.slice(URL_PREFIX.length);
    const queryOffset = message.indexOf('?');
    if (queryOffset < 0) return null;
    // NSURL.pathComponents splits on literal and percent-encoded slashes.
    const firstSegment = message.slice(0, queryOffset).split(/\/|%2f/i).find(Boolean);
    if (!firstSegment) return null;
    try {
      if (decodeURIComponent(firstSegment).toLowerCase() !== 'mnknowledgebase') return null;
    } catch (_) { return null; }
    let hasResultMode = false;
    const actions = new Set();
    for (const pair of message.slice(queryOffset + 1).split('&')) {
      const separator = pair.indexOf('=');
      try {
        const key = decodeURIComponent(separator < 0 ? pair : pair.slice(0, separator));
        if (key === 'resultMode') hasResultMode = true;
        if (key === 'action' && separator >= 0) {
          const value = decodeURIComponent(pair.slice(separator + 1));
          // MNUtil.parseURL also accepts JSON strings as parameter values.
          actions.add(value);
          if (value.startsWith('"')) actions.add(JSON.parse(value));
        }
      } catch (_) { /* Invalid values do not hide other reserved parameters. */ }
    }
    if (actions.has('mergeSingleExcerpt')) return 'mergeSingleExcerpt';
    for (const action of excerptActions) if (actions.has(action)) return action;
    return hasResultMode && ['makeCard', 'ensureTemplateFields'].find(action => actions.has(action)) || null;
  }
  function parseNonNegativeInt(raw) {
    if (typeof raw !== 'string' || !/^\d{1,6}$/.test(raw)) return null;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }

  function parsePositiveInt(raw) {
    const n = parseNonNegativeInt(raw);
    return n !== null && n >= 1 ? n : null;
  }

  function parseOneBasedIndices(raw) {
    if (typeof raw !== 'string' || !raw || raw.length > 1024) return null;
    const parts = raw.split(',');
    if (!parts.length || parts.length > 200) return null;
    const out = [];
    const seen = new Set();
    for (const part of parts) {
      const n = parsePositiveInt(part);
      if (n === null || seen.has(n)) return null;
      seen.add(n);
      out.push(n);
    }
    return out;
  }

  function daysInMonth(year, month) {
    if (month === 2) return (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)) ? 29 : 28;
    return [4, 6, 9, 11].includes(month) ? 30 : 31;
  }

  // Strict ISO-8601 with an explicit zone and a real calendar date. Date.parse
  // silently rolls 2026-02-31 over into March, so calendar components are checked first.
  function normalizeStrictIso(raw) {
    if (typeof raw !== 'string') return null;
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{3}))?(Z|[+-]\d{2}:\d{2})$/.exec(raw);
    if (!match) return null;
    const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
    const hour = Number(match[4]), minute = Number(match[5]), second = Number(match[6]);
    const millisecond = match[7] === undefined ? 0 : Number(match[7]);
    if (month < 1 || month > 12) return null;
    if (day < 1 || day > daysInMonth(year, month)) return null;
    if (hour > 23 || minute > 59 || second > 59) return null;
    let offsetMs = 0;
    const zone = match[8];
    if (zone !== 'Z') {
      const offH = Number(zone.slice(1, 3));
      const offM = Number(zone.slice(4, 6));
      if (offH > 23 || offM > 59) return null;
      offsetMs = (zone[0] === '+' ? 1 : -1) * (offH * 60 + offM) * 60000;
    }
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    date.setUTCHours(hour, minute, second, millisecond);
    const utcMs = date.getTime() - offsetMs;
    if (!Number.isFinite(utcMs)) return null;
    return new Date(utcMs).toISOString();
  }

  function parseRecentColorIndices(raw) {
    if (typeof raw !== 'string' || !raw || raw.length > 1024) return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    let list;
    if (trimmed.startsWith('[')) {
      let parsed;
      try { parsed = JSON.parse(trimmed); } catch (_) { return null; }
      if (!Array.isArray(parsed) || !parsed.length) return null;
      if (!parsed.every(value => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 15)) return null;
      list = parsed;
    } else {
      const parts = trimmed.split(',');
      if (!parts.length || parts.length > 16) return null;
      list = [];
      for (const part of parts) {
        if (!/^\d{1,2}$/.test(part)) return null;
        const value = Number(part);
        if (!Number.isInteger(value) || value < 0 || value > 15) return null;
        list.push(value);
      }
    }
    const seen = new Set();
    for (const value of list) {
      if (seen.has(value)) return null;
      seen.add(value);
    }
    return list.slice().sort((a, b) => a - b);
  }

  function parseBridgeActionMessage(raw) {
    if (typeof raw !== 'string' || raw.length > 8192) return null;
    let message = raw.trim();
    if (message.toLowerCase().startsWith(URL_PREFIX)) message = message.slice(URL_PREFIX.length);
    const prefix = 'mnknowledgebase?';
    if (!message.startsWith(prefix)) return null;
    const rawParams = Object.create(null);
    try {
      for (const pair of message.slice(prefix.length).split('&')) {
        const separator = pair.indexOf('=');
        if (separator < 1) return null;
        const key = decodeURIComponent(pair.slice(0, separator));
        const encoded = pair.slice(separator + 1);
        const value = decodeURIComponent(key === 'title' ? encoded.replace(/\+/g,' ') : encoded);
        if (Object.prototype.hasOwnProperty.call(rawParams, key)) return null;
        if ((!value && key !== 'title') || value.length > 1024) return null;
        rawParams[key] = value;
      }
    } catch (_) {
      return null;
    }
    const action = rawParams.action;
    if (!action || !Object.prototype.hasOwnProperty.call(ACTION_ALLOWED_PARAMS, action)) return null;
    if (raw.length > 2048 && !['extractComments', 'mergeSingleExcerpt'].includes(action)) return null;
    const allowed = ACTION_ALLOWED_PARAMS[action];
    for (const key of Object.keys(rawParams)) {
      if (!allowed.has(key)) return null;
    }
    if (action === 'batchCompileCards' || action === 'batchCompileStatus' ||
        action === 'reviseProofCardBatch' || action === 'reviseProofCardStatus') {
      const jobPrefix = action.startsWith('reviseProofCard') ? '^kbrev_' : '^kbjob_';
      if (rawParams.schemaVersion !== '1' || !new RegExp(jobPrefix + '[a-zA-Z0-9_-]{1,80}$').test(rawParams.jobId || '') ||
          !/^[a-zA-Z0-9_-]{1,100}$/.test(rawParams.rpcId || '')) return null;
      if ((action === 'batchCompileCards' || action === 'reviseProofCardBatch') && (!/^[1-9][0-9]{0,2}$/.test(rawParams.chunkCount || '') ||
          !/^[a-f0-9]{64}$/.test(rawParams.payloadSha256 || ''))) return null;
      return rawParams;
    }
    if (!excerptActions.has(action) && Boolean(rawParams.noteId) === Boolean(rawParams.id)) return null;
    const noteId = rawParams.targetNoteId || rawParams.noteId || rawParams.id;
    if (typeof noteId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(noteId)) return null;
    if (rawParams.resultMode !== undefined && rawParams.resultMode !== 'terminal') return null;

    const params = Object.create(null);
    params.action = action;
    params.noteId = noteId;
    for (const key of Object.keys(rawParams)) {
      if (key === 'action' || key === 'noteId' || key === 'id' || key === 'targetNoteId') continue;
      const value = rawParams[key];
      if (BOOLEAN_PARAMS.has(key)) {
        if (!['true', 'false', '1', '0'].includes(value)) return null;
        params[key] = value === 'true' || value === '1';
      } else {
        params[key] = value;
      }
    }

    if (action === 'markExcerptPending') {
      if (typeof params.pending !== 'boolean' || (params.note !== undefined && params.reason !== undefined) ||
          (params.note || params.reason || '').length > 512) return null;
      params.initializeRegistry = params.initializeRegistry === true;
      return params;
    }
    if (action === 'handoffExcerptRegistry') {
      const id = value => /^[A-Za-z0-9_-]{1,128}$/.test(value || '');
      if (params.mode === 'identify' && !params.targetReplicaId && !params.transferId) return params;
      if (params.mode === 'release' && id(params.targetReplicaId) && !params.transferId) return params;
      if (params.mode === 'accept' && id(params.transferId) && !params.targetReplicaId) return params;
      return null;
    }
    if (action === 'queryReviewDue') {
      if (typeof params.deckId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(params.deckId)) return null;
      params.limit = parsePositiveInt(params.limit ?? '50');
      params.horizonDays = parseNonNegativeInt(params.horizonDays ?? '3');
      if (params.limit === null || params.limit > 200 || params.horizonDays === null || params.horizonDays > 365) return null;
      params.includeNew = params.includeNew === true;
      return params;
    }
    if (action === 'queryRecentNotes') {
      if (typeof params.studySetId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(params.studySetId)) return null;
      if (params.modifiedSinceIso !== undefined) {
        const normalized = normalizeStrictIso(params.modifiedSinceIso);
        if (normalized === null) return null;
        params.modifiedSinceIso = normalized;
      }
      if (params.createdSinceIso !== undefined) {
        const normalized = normalizeStrictIso(params.createdSinceIso);
        if (normalized === null) return null;
        params.createdSinceIso = normalized;
      }
      if (params.colorIndex !== undefined) {
        params.colorIndices = parseRecentColorIndices(params.colorIndex);
        if (params.colorIndices === null) return null;
        delete params.colorIndex;
      } else {
        params.colorIndices = null;
      }
      if (params.limit === undefined) {
        params.limit = 500;
      } else {
        const limit = parsePositiveInt(params.limit);
        if (limit === null || limit > 2000) return null;
        params.limit = limit;
      }
      return params;
    }
    if (action === 'extractComments') {
      params.indices = parseOneBasedIndices(params.indices);
      params.expectedCount = parsePositiveInt(params.expectedCount);
      if (!params.indices || !params.expectedCount || (params.title && [...params.title].length > 240)) return null;
      if (params.colorIndex !== undefined) {
        params.colorIndex = parseNonNegativeInt(params.colorIndex);
        if (params.colorIndex === null || params.colorIndex > 15) return null;
      }
      return params;
    }
    if (action === 'makeCard') {
      if (params.noteType !== undefined && params.noteType.length > 128) return null;
      return params;
    }
    if (action === 'removeExcerptComment') {
      params.index = parsePositiveInt(params.index);
      params.expectedCount = parsePositiveInt(params.expectedCount);
      const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
      if (!uuid.test(params.noteId) || !uuid.test(params.excerptId) ||
          params.noteId.toUpperCase() === params.excerptId.toUpperCase() ||
          !params.index || !params.expectedCount || params.index > params.expectedCount ||
          !/^[0-9a-f]{64}$/i.test(params.expectedRevision) ||
          !['preview', 'remove'].includes(params.mode)) return null;
      return params;
    }
    if (action === 'mergeSingleExcerpt') {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(params.sourceNoteId || '') ||
          noteId.toUpperCase() === params.sourceNoteId.toUpperCase()) return null;
      if (params.mode === 'preview') return Object.keys(params).length === 4 ? params : null;
      params.expectedTargetCommentCount = parseNonNegativeInt(params.expectedTargetCommentCount);
      if (params.mode !== 'merge' || params.expectedTargetCommentCount === null ||
          !/^[A-Za-z0-9_-]{1,100}$/.test(params.previewRpcId || '') ||
          !/^[a-f0-9]{64}$/.test(params.expectedChildIdsHash || '') ||
          !/^[a-f0-9]{64}$/.test(params.expectedTargetSubtreeHash || '') ||
          !params.expectedTargetRevision ||
          encodeURIComponent(params.expectedTargetRevision).replace(/%[0-9A-F]{2}/g, 'x').length > 1024) return null;
      return params;
    }
    if (action === 'removeComments') {
      const indices = parseOneBasedIndices(params.indices);
      if (!indices) return null;
      params.indices = indices;
      if (params.expectedCount !== undefined) {
        const count = parsePositiveInt(params.expectedCount);
        if (count === null) return null;
        params.expectedCount = count;
      }
      params.allowPaint = params.allowPaint === true;
      return params;
    }
    if (action === 'moveComments') {
      const indices = parseOneBasedIndices(params.indices);
      const toIndex = parseNonNegativeInt(params.toIndex);
      if (!indices || toIndex === null) return null;
      params.indices = indices;
      params.toIndex = toIndex;
      if (params.expectedCount !== undefined) {
        const count = parsePositiveInt(params.expectedCount);
        if (count === null) return null;
        params.expectedCount = count;
      }
      return params;
    }
    if (action === 'moveCommentToField') {
      if (!params.field || params.field.length > 64) return null;
      if (params.index === undefined) {
        params.index = 'Z';
      } else if (params.index.toUpperCase() === 'Z') {
        params.index = 'Z';
      } else {
        const pos = parsePositiveInt(params.index);
        if (pos === null) return null;
        params.index = pos;
      }
      return params;
    }
    if (action === 'ensureTemplateFields') {
      if (!params.noteType || params.noteType.length > 64) return null;
      params.preserveLinks = params.preserveLinks !== false;
      params.setColor = params.setColor !== false;
      return params;
    }
    if (action === 'setWidth') {
      if (params.width === undefined) {
        params.width = 1072;
      } else {
        const w = parsePositiveInt(params.width);
        if (w === null || w < 200 || w > 4000) return null;
        params.width = w;
      }
      return params;
    }
    return params;
  }

  return {parse:parseBridgeActionMessage, terminalAction, mergeReceiptIdentity, withoutFragment, isExcerptAction: action => excerptActions.has(action)};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseBridgeActionMessage;
