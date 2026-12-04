/* Bridge input lives in the control card's addon-values; execution is journaled locally. */
(function (root) {
  'use strict';

  const COMMAND_ID = 'kbDispatchBridgeBroadcast';
  const ADDON_OPTIONS_KEY = 'addon.marginnote.extension.mnknowledgebase';
  const URL_PREFIX = 'marginnote4app://addon/';
  const KEYS = Object.freeze({
    PENDING: 'bridgeRpcPending',
    RPC_ID: 'bridgeRpcId',
    MESSAGE: 'bridgeRpcMessage',
  });
  const BOOLEAN_PARAMS = new Set([
    'addToReview', 'reviewEverytime', 'focus', 'linkParentNote',
    'allowPaint', 'preserveLinks', 'setColor',
  ]);
  const ACTION_ALLOWED_PARAMS = Object.freeze({
    makeCard: new Set(['action', 'noteId', 'id', 'noteType', 'addToReview', 'reviewEverytime', 'focus', 'linkParentNote']),
    removeComments: new Set(['action', 'noteId', 'id', 'indices', 'expectedCount', 'allowPaint']),
    moveComments: new Set(['action', 'noteId', 'id', 'indices', 'toIndex', 'expectedCount']),
    moveCommentToField: new Set(['action', 'noteId', 'id', 'field', 'index']),
    renewLinks: new Set(['action', 'noteId', 'id']),
    toNoExcerpt: new Set(['action', 'noteId', 'id']),
    ensureTemplateFields: new Set(['action', 'noteId', 'id', 'noteType', 'preserveLinks', 'setColor']),
  });
  const active = new Set();


  function readKey(dict, key) {
    if (!dict) return undefined;
    return typeof dict.objectForKey === 'function' ? dict.objectForKey(key) : dict[key];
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

  function parseBridgeActionMessage(raw) {
    if (typeof raw !== 'string' || raw.length > 2048) return null;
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
        const value = decodeURIComponent(pair.slice(separator + 1));
        if (Object.prototype.hasOwnProperty.call(rawParams, key)) return null;
        if (!value || value.length > 1024) return null;
        rawParams[key] = value;
      }
    } catch (_) {
      return null;
    }
    const action = rawParams.action;
    if (!action || !Object.prototype.hasOwnProperty.call(ACTION_ALLOWED_PARAMS, action)) return null;
    const allowed = ACTION_ALLOWED_PARAMS[action];
    for (const key of Object.keys(rawParams)) {
      if (!allowed.has(key)) return null;
    }
    if (Boolean(rawParams.noteId) === Boolean(rawParams.id)) return null;
    const noteId = rawParams.noteId || rawParams.id;
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(noteId)) return null;

    const params = Object.create(null);
    params.action = action;
    params.noteId = noteId;
    for (const key of Object.keys(rawParams)) {
      if (key === 'action' || key === 'noteId' || key === 'id') continue;
      const value = rawParams[key];
      if (BOOLEAN_PARAMS.has(key)) {
        if (!['true', 'false', '1', '0'].includes(value)) return null;
        params[key] = value === 'true' || value === '1';
      } else {
        params[key] = value;
      }
    }

    if (action === 'makeCard') {
      if (params.noteType !== undefined && params.noteType.length > 128) return null;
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
    return params;
  }

  function getCommentMoveHelper() {
    if (typeof KnowledgeBaseCommentMove !== 'undefined' && KnowledgeBaseCommentMove) return KnowledgeBaseCommentMove;
    if (typeof require === 'function') {
      try { return require('./KnowledgeBaseCommentMove'); } catch (_) { return null; }
    }
    return null;
  }

  function defaultDeps() {
    return {
      context(owner) {
        if (!owner?.window || owner.window !== MNUtil.currentWindow) return null;
        return MNUtil.currentNotebookId && MNUtil.dbFolder
          ? { studySetId: String(MNUtil.currentNotebookId), database: String(MNUtil.dbFolder) }
          : null;
      },
      getNote: id => Database.sharedInstance().getNoteById(id),
      wrapNote(note) {
        const wrapped = MNNote.new(note, false);
        if (wrapped && String(wrapped.noteId) === String(note.noteId)) wrapped.note = note;
        return wrapped;
      },
      runMakeCard: (note, params) => makeCardFromBroadcast(note, params, true),
      runAction: (note, params) => runBridgeAction(note, params, true, KnowledgeBaseTemplate),
      receiptPath: (context, rpcId) => KnowledgeBasePlanRuntime.paths().directory + '/bridge-rpc/' +
        KnowledgeBasePlanDigest.sha256(JSON.stringify([context.database, rpcId])) + '.json',
      readReceipt: file => KnowledgeBasePlanRuntime.readJSON(file),
      writeReceipt: (file, data) => KnowledgeBasePlanRuntime.writeJSON(file, data),
      saveDatabase: () => Database.sharedInstance().savedb(),
      logError: error => KnowledgeBaseUtils.addErrorLog(error, COMMAND_ID),
    };
  }

  function getWritableTarget(id, studySetId, deps) {
    const target = deps.getNote(id);
    if (!target || String(target.noteId) !== id || String(target.notebookId) !== studySetId ||
        target.hidden || target.flashcard || target.summary || target.groupNoteId ||
        (target.originNoteId && String(target.originNoteId) !== id)) return null;
    return target;
  }

  function getRequest(owner, id, deps) {
    const context = deps.context(owner);
    if (!context) return null;
    const anchor = deps.getNote(id);
    if (!anchor || String(anchor.noteId) !== id || String(anchor.notebookId) !== context.studySetId) return null;
    const values = readKey(anchor.options, ADDON_OPTIONS_KEY);
    if (!/^(1|true)$/i.test(String(readKey(values, KEYS.PENDING)))) return null;
    const rpcId = readKey(values, KEYS.RPC_ID);
    if (typeof rpcId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(rpcId)) return null;
    const params = parseBridgeActionMessage(readKey(values, KEYS.MESSAGE));
    if (!params || !getWritableTarget(params.noteId, context.studySetId, deps)) return null;
    return { context, params, rpcId, file: deps.receiptPath(context, rpcId) };
  }

  function makeCardFromBroadcast(note, params, requireSynchronous = false, template = KnowledgeBaseTemplate) {
    const addToReview = params.addToReview ?? true;
    const reviewEverytime = params.reviewEverytime ?? false;
    const linkParentNote = params.linkParentNote ?? true;
    const options = { silent: true, throwOnFailure: true };
    if (requireSynchronous) {
      options.requireSynchronous = true;
      options.requireSuccessfulWrite = true;
    }
    const noteType = typeof params.noteType === 'string' && params.noteType.trim() || null;
    if (requireSynchronous && noteType && !Object.prototype.hasOwnProperty.call(template.types, noteType)) return null;
    let processedNote;
    template.runUndoGroupingWithoutGlobalDBRefresh(() => {
      const classificationColor = Number(template.types?.归类?.colorIndex);
      if (Number.isFinite(classificationColor) && Number(note.colorIndex) === classificationColor && !linkParentNote) {
        if (requireSynchronous) template.assertSynchronousMakeAvailable(note);
        processedNote = template.convertNoteToClassificationNote(note, true, false, true, {
          ...options, undoGrouping: false
        });
      } else {
        processedNote = template.makeCard(note, addToReview, reviewEverytime, { noteType, ...options });
      }
    }, {
      feature: 'mnknowledgebase.broadcast.makeCard',
      finalRefreshAfterDBChanged: true,
    });
    if (!requireSynchronous) processedNote = processedNote || note;
    if (params.focus && typeof processedNote?.focusInMindMap === 'function') processedNote.focusInMindMap(0.3);
    return processedNote;
  }

  function runBridgeAction(note, params, requireSynchronous = false, template = KnowledgeBaseTemplate) {
    if (!note || !params || !params.action) return null;
    if (params.action === 'makeCard') {
      return makeCardFromBroadcast(note, params, requireSynchronous, template);
    }
    const getComments = () => Array.from(note.comments || (note.note && note.note.comments) || []);
    if (params.action === 'removeComments') {
      const comments = getComments();
      const beforeCount = comments.length;
      if (params.expectedCount !== undefined && beforeCount !== params.expectedCount) {
        throw new Error(`BRIDGE_COMMENT_COUNT_MISMATCH: expected=${params.expectedCount}, actual=${beforeCount}`);
      }
      const indices0Desc = [];
      for (const oneBased of params.indices) {
        if (oneBased < 1 || oneBased > beforeCount) {
          throw new Error(`BRIDGE_COMMENT_INDEX_OUT_OF_RANGE: index=${oneBased}, count=${beforeCount}`);
        }
        const comment = comments[oneBased - 1];
        const ctype = String(comment && comment.type || '');
        if (ctype === 'LinkNote') {
          throw new Error(`BRIDGE_EXCERPT_COMMENT_PROTECTED: index=${oneBased}`);
        }
        if (ctype === 'PaintNote' && params.allowPaint !== true) {
          throw new Error(`BRIDGE_PAINT_COMMENT_PROTECTED: index=${oneBased}`);
        }
        indices0Desc.push(oneBased - 1);
      }
      indices0Desc.sort((a, b) => b - a);
      const selected = new Set(indices0Desc);
      const moveHelper = getCommentMoveHelper();
      if (!moveHelper) throw new Error('BRIDGE_COMMENT_VERIFICATION_UNAVAILABLE');
      const expected = moveHelper.signature(comments.filter((_, index) => !selected.has(index)));
      template.runUndoGroupingWithoutGlobalDBRefresh(() => {
        if (typeof note.removeCommentsByIndexArr === 'function') {
          note.removeCommentsByIndexArr(indices0Desc);
        } else if (typeof note.removeCommentByIndex === 'function') {
          for (const idx0 of indices0Desc) note.removeCommentByIndex(idx0);
        } else {
          throw new Error('BRIDGE_REMOVE_COMMENTS_UNSUPPORTED');
        }
      }, {
        feature: 'mnknowledgebase.broadcast.removeComments',
        finalRefreshAfterDBChanged: true,
      });
      const after = getComments();
      const afterCount = after.length;
      if (afterCount !== beforeCount - indices0Desc.length || moveHelper.signature(after) !== expected) {
        throw new Error(`BRIDGE_REMOVE_COMMENTS_UNVERIFIED: before=${beforeCount}, removed=${indices0Desc.length}, after=${afterCount}`);
      }
      return note;
    }
    if (params.action === 'moveComments') {
      const comments = getComments();
      const count = comments.length;
      if (params.expectedCount !== undefined && count !== params.expectedCount) {
        throw new Error(`BRIDGE_COMMENT_COUNT_MISMATCH: expected=${params.expectedCount}, actual=${count}`);
      }
      if (params.toIndex < 0 || params.toIndex > count) {
        throw new Error(`BRIDGE_MOVE_TARGET_OUT_OF_RANGE: toIndex=${params.toIndex}, count=${count}`);
      }
      const indices0 = [];
      for (const oneBased of params.indices) {
        if (oneBased < 1 || oneBased > count) {
          throw new Error(`BRIDGE_COMMENT_INDEX_OUT_OF_RANGE: index=${oneBased}, count=${count}`);
        }
        indices0.push(oneBased - 1);
      }
      const moveHelper = getCommentMoveHelper();
      if (!moveHelper) throw new Error('BRIDGE_COMMENT_VERIFICATION_UNAVAILABLE');
      const planned = moveHelper.plan(count, indices0, params.toIndex);
      if (!planned.changed) return note;
      const expected = moveHelper.signature(planned.order.map(index => comments[index]));
      if (typeof note.moveCommentsByIndexArr !== 'function') {
        throw new Error('BRIDGE_MOVE_COMMENTS_UNSUPPORTED');
      }
      template.runUndoGroupingWithoutGlobalDBRefresh(() => {
        for (const op of planned.operations) {
          note.moveCommentsByIndexArr(op.indices, op.targetIndex);
        }
      }, {
        feature: 'mnknowledgebase.broadcast.moveComments',
        finalRefreshAfterDBChanged: true,
      });
      if (moveHelper.signature(getComments()) !== expected) throw new Error('BRIDGE_MOVE_COMMENTS_UNVERIFIED');
      return note;
    }
    if (params.action === 'moveCommentToField') {
      const comments = getComments();
      let idxArg = 'Z';
      if (params.index !== 'Z') {
        if (params.index < 1 || params.index > comments.length) {
          throw new Error(`BRIDGE_COMMENT_INDEX_OUT_OF_RANGE: index=${params.index}, count=${comments.length}`);
        }
        idxArg = [params.index - 1];
      }
      template.runUndoGroupingWithoutGlobalDBRefresh(() => {
        if (template.moveCommentsArrToField(note, idxArg, params.field, true) !== true) {
          throw new Error('BRIDGE_MOVE_TO_FIELD_FAILED');
        }
      }, {
        feature: 'mnknowledgebase.broadcast.moveCommentToField',
        finalRefreshAfterDBChanged: true,
      });
      return note;
    }
    if (params.action === 'renewLinks') {
      template.runUndoGroupingWithoutGlobalDBRefresh(() => {
        template.renewLinks(note);
      }, {
        feature: 'mnknowledgebase.broadcast.renewLinks',
        finalRefreshAfterDBChanged: true,
      });
      return note;
    }
    if (params.action === 'toNoExcerpt') {
      let processedNote;
      template.runUndoGroupingWithoutGlobalDBRefresh(() => {
        const parentNote = typeof template.getCardMigrationParent === 'function'
          ? template.getCardMigrationParent(note)
          : note.parentNote;
        processedNote = template.toNoExcerptVersion(note, parentNote, {
          allowTextExcerpt: true,
          allowMediaExcerpt: true,
          allowTopLevel: true,
          createChildUndoGrouping: false,
        });
      }, {
        feature: 'mnknowledgebase.broadcast.toNoExcerpt',
        finalRefreshAfterDBChanged: true,
      });
      return processedNote || note;
    }
    if (params.action === 'ensureTemplateFields') {
      if (!template.types || !Object.prototype.hasOwnProperty.call(template.types, params.noteType)) {
        if (requireSynchronous) return null;
        throw new Error(`BRIDGE_UNKNOWN_NOTE_TYPE: ${params.noteType}`);
      }
      const typeDef = template.types[params.noteType];
      template.runUndoGroupingWithoutGlobalDBRefresh(() => {
        template.ensureLegacyCardTemplate(note, params.noteType, { preserveLinks: params.preserveLinks });
        if (params.setColor && Number.isFinite(Number(typeDef && typeDef.colorIndex))) {
          note.colorIndex = Number(typeDef.colorIndex);
        }
      }, {
        feature: 'mnknowledgebase.broadcast.ensureTemplateFields',
        finalRefreshAfterDBChanged: true,
      });
      return note;
    }
    return null;
  }

  function handlesCommand(commandId) {
    return commandId === COMMAND_ID;
  }

  function queryCardCommandsForNote(owner, noteId, customDeps) {
    const deps = { ...defaultDeps(), ...customDeps };
    const request = getRequest(owner, String(noteId || ''), deps);
    if (!request || active.has(request.file) || deps.readReceipt(request.file) !== null) return [];
    const title = request.params.action === 'makeCard' ? '执行远程知识库制卡' : '执行远程知识库卡片操作';
    return [{ id: COMMAND_ID, title }];
  }

  function saveReceipt(file, receipt, deps) {
    if (deps.writeReceipt(file, receipt) === false) throw new Error('BRIDGE_RECEIPT_WRITE_FAILED');
    const actual = deps.readReceipt(file);
    if (!actual || Object.keys(receipt).some(key => actual[key] !== receipt[key])) {
      throw new Error('BRIDGE_RECEIPT_UNVERIFIED');
    }
  }

  function runCardCommandForNote(owner, commandId, noteId, customDeps) {
    if (!handlesCommand(commandId)) return false;
    const deps = { ...defaultDeps(), ...customDeps };
    const anchorNoteId = String(noteId || '');
    const request = getRequest(owner, anchorNoteId, deps);
    if (!request || active.has(request.file) || deps.readReceipt(request.file) !== null) return false;
    const { context, file, params, rpcId } = request;
    const receipt = { rpcId, action: params.action, studySetId: context.studySetId, anchorNoteId, targetNoteId: params.noteId };
    active.add(file);
    try {
      // A durable claim survives reentry, crashes and replacement of the source card.
      saveReceipt(file, { ...receipt, state: 'running' }, deps);
      const current = deps.context(owner);
      if (current?.database !== context.database || current.studySetId !== context.studySetId) {
        throw new Error('BRIDGE_CONTEXT_CHANGED');
      }
      const target = getWritableTarget(params.noteId, context.studySetId, deps);
      if (!target) throw new Error('BRIDGE_TARGET_UNAVAILABLE');
      const wrapped = deps.wrapNote(target);
      if (!wrapped || String(wrapped.noteId) !== params.noteId) throw new Error('BRIDGE_TARGET_UNAVAILABLE');
      const result = params.action === 'makeCard'
        ? deps.runMakeCard(wrapped, params)
        : deps.runAction(wrapped, params);
      if (!result?.noteId) {
        saveReceipt(file, { ...receipt, state: 'skipped' }, deps);
        return false;
      }
      const resultNoteId = String(result.noteId);
      if (deps.saveDatabase() === false) {
        throw new Error('BRIDGE_DATABASE_SAVE_FAILED');
      }
      const saved = deps.getNote(resultNoteId);
      if (!saved || String(saved.noteId) !== resultNoteId || String(saved.notebookId) !== context.studySetId) {
        throw new Error('BRIDGE_RESULT_UNVERIFIED');
      }
      saveReceipt(file, { ...receipt, state: 'completed', resultNoteId }, deps);
      return true;
    } catch (error) {
      deps.logError(error);
      const state = error?.code === 'KB_MAKE_CARD_NOT_READY' ? 'deferred' : 'error';
      try { saveReceipt(file, { ...receipt, state }, deps); } catch (receiptError) { deps.logError(receiptError); }
      return false;
    } finally {
      active.delete(file);
    }
  }

  const api = { COMMAND_ID, ADDON_OPTIONS_KEY, KEYS, parseBridgeActionMessage, makeCardFromBroadcast,
    runBridgeAction, handlesCommand, queryCardCommandsForNote, runCardCommandForNote };
  root.KnowledgeBaseBridgeCardCommands = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
