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
  const BOOLEAN_PARAMS = new Set(['addToReview', 'reviewEverytime', 'focus', 'linkParentNote']);
  const active = new Set();

  function readKey(dict, key) {
    if (!dict) return undefined;
    return typeof dict.objectForKey === 'function' ? dict.objectForKey(key) : dict[key];
  }

  function parseMakeCardMessage(raw) {
    if (typeof raw !== 'string' || raw.length > 2048) return null;
    let message = raw.trim();
    if (message.toLowerCase().startsWith(URL_PREFIX)) message = message.slice(URL_PREFIX.length);
    const prefix = 'mnknowledgebase?';
    if (!message.startsWith(prefix)) return null;
    const params = Object.create(null);
    try {
      for (const pair of message.slice(prefix.length).split('&')) {
        const separator = pair.indexOf('=');
        if (separator < 1) return null;
        const key = decodeURIComponent(pair.slice(0, separator));
        const value = decodeURIComponent(pair.slice(separator + 1));
        if (Object.prototype.hasOwnProperty.call(params, key)) return null;
        if (BOOLEAN_PARAMS.has(key)) {
          if (!['true', 'false', '1', '0'].includes(value)) return null;
          params[key] = value === 'true' || value === '1';
        } else {
          if (!['action', 'noteId', 'id', 'noteType'].includes(key) || !value || value.length > 128) return null;
          params[key] = value;
        }
      }
    } catch (_) {
      return null;
    }
    if (params.action !== 'makeCard' || Boolean(params.noteId) === Boolean(params.id)) return null;
    params.noteId = params.noteId || params.id;
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(params.noteId)) return null;
    return params;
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
    const params = parseMakeCardMessage(readKey(values, KEYS.MESSAGE));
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

  function handlesCommand(commandId) {
    return commandId === COMMAND_ID;
  }

  function queryCardCommandsForNote(owner, noteId, customDeps) {
    const deps = { ...defaultDeps(), ...customDeps };
    const request = getRequest(owner, String(noteId || ''), deps);
    if (!request || active.has(request.file) || deps.readReceipt(request.file) !== null) return [];
    return [{ id: COMMAND_ID, title: '执行远程知识库制卡' }];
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
    const receipt = { rpcId, studySetId: context.studySetId, anchorNoteId, targetNoteId: params.noteId };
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
      const result = deps.runMakeCard(wrapped, params);
      if (!result?.noteId) {
        saveReceipt(file, { ...receipt, state: 'skipped' }, deps);
        return false;
      }
      const resultNoteId = String(result.noteId);
      if (deps.saveDatabase() === false) throw new Error('BRIDGE_DATABASE_SAVE_FAILED');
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

  const api = { COMMAND_ID, ADDON_OPTIONS_KEY, KEYS, makeCardFromBroadcast, handlesCommand,
    queryCardCommandsForNote, runCardCommandForNote };
  root.KnowledgeBaseBridgeCardCommands = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
