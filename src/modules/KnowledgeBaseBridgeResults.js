// Terminal receipts for bidirectional Bridge commands. A matching result ID is
// published last so a reader cannot accept a mixture of old and new chunks.
var KnowledgeBaseBridgeResults = (() => {
  'use strict';
  const optionKey = 'addon.marginnote.extension.mnknowledgebase';
  const get = (obj,k) => typeof obj?.objectForKey === 'function' ? obj.objectForKey(k) : obj?.[k];
  const read = (note,k) => get(get(note.options,optionKey),k);
  const supported = action => ['queryReviewDue', 'extractComments', 'ensureProofApplicationLinks'].includes(action);
  function chunks(value) {
    let chunk = '', size = 0;
    const out = [];
    for (const ch of value) {
      const cp = ch.codePointAt(0), bytes = cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
      if (size + bytes > 16384) { out.push(chunk); chunk = ''; size = 0; }
      chunk += ch; size += bytes;
    }
    out.push(chunk);
    return out;
  }
  function matches(anchor,key,value) {
    const current = read(anchor,key);
    return value === null ? current == null : current === value;
  }
  function setVerified(anchor,key,value) {
    if (matches(anchor,key,value)) return;
    if (!anchor.setAddonValueForKey(value,key)) throw new Error('BRIDGE_RESULT_WRITE_FAILED: ' + key);
    if (!matches(anchor,key,value)) throw new Error('BRIDGE_RESULT_WRITE_UNVERIFIED: ' + key);
  }
  function publish(getAnchor, receipt) {
    const anchor = getAnchor();
    if (typeof anchor?.setAddonValueForKey !== 'function') throw new Error('BRIDGE_RESULT_CHANNEL_UNAVAILABLE');
    const values = get(anchor.options,optionKey);
    const nativeKeys = typeof values.allKeys === 'function' ? values.allKeys() : values.allKeys;
    const keys = nativeKeys ? Array.from(nativeKeys) : Object.keys(values);
    const stale = keys.filter(k => /^bridgeRpcResultChunk\d+$/.test(k));
    const parts = chunks(JSON.stringify(receipt)), count = parts.length === 1 ? 0 : parts.length;
    const fields = [['bridgeRpcResultChunkCount',String(count)],['bridgeRpcResult',count ? null : parts[0]]];
    for (let i = 0; i < count; i++) fields.push(['bridgeRpcResultChunk'+i,parts[i]]);
    for (const key of stale) if (Number(key.slice('bridgeRpcResultChunk'.length)) >= count) fields.push([key,null]);
    fields.push(['bridgeRpcStatus',receipt.state]);
    // The full error travels inside the (possibly chunked) receipt.
    fields.push(['bridgeRpcError',receipt.error ? Array.from(receipt.error).slice(0,240).join('') : null]);
    if (!matches(anchor,'bridgeRpcResultId',receipt.rpcId) || !fields.every(([k,v]) => matches(anchor,k,v))) {
      setVerified(anchor,'bridgeRpcResultId',null);
      for (const [key,value] of fields) setVerified(anchor,key,value);
      setVerified(anchor,'bridgeRpcResultId',receipt.rpcId);
    }
    // Recheck ownership after publishing before acknowledging the pending request.
    setVerified(getAnchor(),'bridgeRpcPending',null);
  }
  function validMessageAction(message) {
    if (typeof message !== 'string' || message.length > 8192) return null;
    const prefix = /^(?:marginnote4app:\/\/addon\/)?mnknowledgebase\?/i.exec(message);
    if (!prefix) return null;
    const actions = message.slice(prefix[0].length).split('&').filter(pair => pair.startsWith('action='));
    const action = actions.length === 1 && actions[0].slice(7);
    return supported(action) ? action : null;
  }
  function finish(request, anchorId, deps, save, getTarget, currentContext) {
    const {params,context,rpcId,file,message} = request;
    const base = {rpcId,action:params.action,anchorNoteId:anchorId,targetNoteId:params.noteId,studySetId:context.studySetId};
    const anchor = () => {
      const current = currentContext();
      if (current?.database !== context.database || current?.studySetId !== context.studySetId) throw new Error('BRIDGE_CONTEXT_CHANGED');
      const note = getTarget(anchorId,context.studySetId,deps);
      if (!note || read(note,'bridgeRpcId') !== rpcId || read(note,'bridgeRpcMessage') !== message ||
          (params.action === 'ensureProofApplicationLinks' && note.summary) ||
          !/^(1|true)$/i.test(String(read(note,'bridgeRpcPending')))) throw new Error('BRIDGE_CONTROL_CHANGED');
      return note;
    };
    const previous = deps.readReceipt(file);
    if (previous) {
      if (previous.rpcId !== rpcId || previous.requestMessage !== message || previous.anchorNoteId !== anchorId ||
          previous.studySetId !== context.studySetId || !['completed','error'].includes(previous.state)) return false;
      publish(anchor,previous);
      return previous.state === 'completed';
    }
    base.requestMessage = message;
    let receipt;
    let detail;
    let claimed = false;
    try {
      save(file,{...base,state:'running'},deps);
      claimed = true;
      const control = anchor();
      if (typeof control.setAddonValueForKey !== 'function') throw new Error('BRIDGE_RESULT_CHANNEL_UNAVAILABLE');
      setVerified(control,'bridgeRpcStatus','running');
      if (params.invalid) throw new Error('BRIDGE_INVALID_PARAMS');
      const target = getTarget(params.noteId,context.studySetId,deps);
      if (!target) throw new Error('BRIDGE_TARGET_UNAVAILABLE');
      let resultNoteId;
      if (params.action === 'queryReviewDue') {
        if (params.noteId !== anchorId) throw new Error('BRIDGE_ANCHOR_MISMATCH');
        detail = deps.queryReviewDue(params);
        resultNoteId = anchorId;
      } else {
        const wrapped = deps.wrapNote(target);
        if (!wrapped || String(wrapped.noteId) !== params.noteId || String(wrapped.notebookId) !== context.studySetId)
          throw new Error('BRIDGE_TARGET_UNAVAILABLE');
        if (params.action === 'extractComments') {
          detail = deps.extractComments(wrapped,params,deps,context);
          resultNoteId = detail.createdNoteId;
        } else {
          const summaryCard = target.summary && (typeof KnowledgeBaseSummaryCard !== 'undefined'
            ? KnowledgeBaseSummaryCard : require('./KnowledgeBaseSummaryCard'));
          const links = summaryCard && summaryCard.snapshot(target);
          detail = deps.runAction(wrapped, params, deps);
          if (detail.rollbackUnverified) {
            detail.saved = false;
            throw new Error('BRIDGE_PROOF_BACKLINK_ROLLBACK_UNVERIFIED');
          }
          if (detail.added > 0) {
            detail.saved = false;
            try {
              detail.saved = deps.saveDatabase() !== false;
            } catch (error) {
              throw new Error('BRIDGE_DATABASE_SAVE_FAILED', { cause: error });
            }
            if (!detail.saved) throw new Error('BRIDGE_DATABASE_SAVE_FAILED');
          }
          const saved = getTarget(params.noteId, context.studySetId, deps);
          if (!saved) throw new Error('BRIDGE_RESULT_UNVERIFIED');
          if (summaryCard && (saved.summary !== true || summaryCard.snapshot(saved) !== links)) {
            throw new Error('BRIDGE_SUMMARY_LINKS_CHANGED');
          }
          if (detail.finalizationFailed) throw new Error('BRIDGE_PROOF_APPLICATION_LINKS_FINALIZATION_FAILED');
          if (detail.failures.length) throw new Error('BRIDGE_PROOF_APPLICATION_LINKS_FAILED');
          resultNoteId = params.noteId;
        }
      }
      receipt = {...base,state:'completed',resultNoteId,...detail};
    } catch (error) {
      const message = String(error?.message || error);
      const actionDetail = params.action === 'ensureProofApplicationLinks' ? detail : null;
      receipt = {...base,...actionDetail,state:'error',resultNoteId:null,errorCode:error.code || (/^BRIDGE_[A-Z_]+/.exec(message)?.[0]) || 'BRIDGE_ACTION_FAILED',error:message};
      deps.logError(error);
    }
    if (claimed) {
      try { save(file,receipt,deps); }
      catch (error) {
        deps.logError(error);
        receipt = {...receipt,operationState:receipt.state,state:'error',errorCode:'BRIDGE_RECEIPT_UNVERIFIED',error:String(error.message || error)};
      }
    }
    publish(anchor,receipt);
    return receipt.state === 'completed';
  }
  return {supported,validMessageAction,finish};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseBridgeResults;
