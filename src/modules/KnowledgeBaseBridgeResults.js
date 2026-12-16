// Terminal receipts for bidirectional Bridge commands. A matching result ID is
// published last so a reader cannot accept a mixture of old and new chunks.
var KnowledgeBaseBridgeResults = (() => {
  'use strict';
  const optionKey = 'addon.marginnote.extension.mnknowledgebase';
  const get = (obj,k) => typeof obj?.objectForKey === 'function' ? obj.objectForKey(k) : obj?.[k];
  const read = (note,k) => get(get(note.options,optionKey),k);
  const supported = action => ['batchCompileCards', 'batchCompileStatus', 'reviseProofCardBatch', 'reviseProofCardStatus', 'queryReviewDue', 'queryRecentNotes', 'extractComments', 'ensureProofApplicationLinks'].includes(action);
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
      setVerified(getAnchor(),'bridgeRpcResultId',null);
      for (const [key,value] of fields) setVerified(getAnchor(),key,value);
      setVerified(getAnchor(),'bridgeRpcResultId',receipt.rpcId);
    }
    // Recheck ownership after publishing before acknowledging the pending request.
    const current = getAnchor();
    if (!matches(current,'bridgeRpcResultId',receipt.rpcId) || !fields.every(([k,v]) => matches(current,k,v)))
      throw new Error('BRIDGE_RESULT_WRITE_UNVERIFIED');
    setVerified(current,'bridgeRpcPending',null);
  }
  function validMessageAction(message) {
    if (typeof message !== 'string' || message.length > 8192) return null;
    const prefix = /^(?:marginnote4app:\/\/addon\/)?mnknowledgebase\?/i.exec(message);
    if (!prefix) return null;
    const actions = message.slice(prefix[0].length).split('&').filter(pair => pair.startsWith('action='));
    const action = actions.length === 1 && actions[0].slice(7);
    return supported(action) ? action : null;
  }
  function canReplay(request, anchorId, previous) {
    if (!request.message || !previous || previous.rpcId !== request.rpcId ||
        previous.requestMessage !== request.message || previous.action !== request.params.action ||
        previous.anchorNoteId !== anchorId) return false;
    if (request.params.action === 'queryRecentNotes') {
      if ((previous.controlStudySetId ?? previous.studySetId) !== request.context.studySetId) return false;
      if (previous.state === 'completed' && previous.studySetId !== request.params.studySetId) return false;
    } else if (previous.studySetId !== request.context.studySetId) {
      return false;
    }
    return (request.terminal ? ['completed','skipped','deferred','error'] : ['completed','error']).includes(previous.state);
  }
  function excerptWorkflow() {
    return typeof KnowledgeBaseExcerptWorkflow !== 'undefined' ? KnowledgeBaseExcerptWorkflow
      : require('./KnowledgeBaseExcerptWorkflow');
  }
  const excerptAction = action => (typeof KnowledgeBaseBridgeActionMessage !== 'undefined' ? KnowledgeBaseBridgeActionMessage
    : require('./KnowledgeBaseBridgeActionMessage')).isExcerptAction(action);
  function runTerminal(params, env) {
    if (excerptAction(params.action)) return excerptWorkflow().run(params, env);
    if (params.action === 'mergeSingleExcerpt') {
      const merge = typeof KnowledgeBaseBridgeMergeSingleExcerpt !== 'undefined' ? KnowledgeBaseBridgeMergeSingleExcerpt
        : require('./KnowledgeBaseBridgeMergeSingleExcerpt');
      return merge.run(params, env);
    }
    const template = typeof KnowledgeBaseBridgeTemplateResult !== 'undefined' ? KnowledgeBaseBridgeTemplateResult
      : require('./KnowledgeBaseBridgeTemplateResult');
    return template.run(params, env);
  }
  function finish(request, anchorId, deps, save, getTarget, currentContext) {
    const {params,context,rpcId,file,message,terminal} = request;
    const base = {rpcId,action:params.action,anchorNoteId:anchorId,targetNoteId:params.noteId ?? null,studySetId:context.studySetId};
    if (params.action === 'queryRecentNotes') base.controlStudySetId = context.studySetId;
    if (params.action === 'batchCompileCards') {
      base.compileRpcId = rpcId;
      base.payloadSha256 = params.payloadSha256 ?? null;
    }
    if (params.action === 'reviseProofCardBatch') {
      base.executeRpcId = rpcId;
      base.payloadSha256 = params.payloadSha256 ?? null;
    }
    if (params.action === 'mergeSingleExcerpt' && ['preview', 'merge'].includes(params.mode)) base.mode = params.mode;
    const assertContext = () => {
      const current = currentContext();
      if (current?.database !== context.database || current?.studySetId !== context.studySetId) throw new Error('BRIDGE_CONTEXT_CHANGED');
    };
    const anchor = () => {
      assertContext();
      const note = getTarget(anchorId,context.studySetId,deps);
      if (!note || read(note,'bridgeRpcId') !== rpcId || read(note,'bridgeRpcMessage') !== message ||
          ((terminal || params.action === 'ensureProofApplicationLinks') && note.summary) ||
          !/^(1|true)$/i.test(String(read(note,'bridgeRpcPending')))) throw new Error('BRIDGE_CONTROL_CHANGED');
      return note;
    };
    const previous = deps.readReceipt(file);
    if (previous) {
      if (!canReplay(request,anchorId,previous)) return false;
      publish(anchor,base.mode && previous.mode === undefined ? {...previous,mode:base.mode} : previous);
      return previous.state === 'completed';
    }
    base.requestMessage = message;
    if (terminal) {
      base.requestDigest = deps.digest(message);
      base.sourceNoteId = params.sourceNoteId || params.noteId;
      base.resultNoteId = null;
      base.changed = false;
      base.errorCode = null;
      base.fieldVerification = {status:params.action === 'mergeSingleExcerpt' ? 'notApplicable' : 'notChecked',noteType:null,missingFields:[]};
    }
    if (terminal && ['markExcerptPending', 'refreshSearchCardIndex'].includes(params.action)) base.excerptWorkflowState = 'awaiting_verification';
    const env = {anchorId,context,rpcId,file,deps,getTarget,save,assertControl:anchor,assertContext};
    if (params.action === 'batchCompileCards' || params.action === 'batchCompileStatus') {
      const compiler = typeof KnowledgeBaseBatchCompiler !== 'undefined' ? KnowledgeBaseBatchCompiler
        : require('./KnowledgeBaseBatchCompiler');
      const result = compiler.run(params, env, () => save(file, {...base,state:'running'}, deps));
      const receipt = {...base, ...result, state:result.ok ? 'completed' : 'error'};
      if (result.status !== 'rejected' && params.action === 'batchCompileCards') save(file,receipt,deps);
      publish(anchor,receipt);
      return result.ok;
    }
    if (params.action === 'reviseProofCardBatch' || params.action === 'reviseProofCardStatus') {
      const reviser = typeof KnowledgeBaseProofBatchReviser !== 'undefined' ? KnowledgeBaseProofBatchReviser
        : require('./KnowledgeBaseProofBatchReviser');
      const result = reviser.run(params, env, () => save(file, {...base,state:'running'}, deps));
      const receipt = {...base, ...result, state:result.ok ? 'completed' : 'error'};
      if (result.status !== 'rejected' && params.action === 'reviseProofCardBatch') save(file,receipt,deps);
      publish(anchor,receipt);
      return result.ok;
    }
    let receipt;
    let detail;
    let settled;
    let claimed = false;
    try {
      const control = anchor();
      if (typeof control.setAddonValueForKey !== 'function') throw new Error('BRIDGE_RESULT_CHANNEL_UNAVAILABLE');
      save(file,{...base,state:'running'},deps);
      claimed = true;
      if (terminal) setVerified(anchor(),'bridgeRpcResultId',null);
      setVerified(anchor(),'bridgeRpcStatus','running');
      if (params.invalid) throw new Error('BRIDGE_INVALID_PARAMS');
      if (terminal) {
        const result = runTerminal(params, env);
        if (typeof result?.then === 'function') {
          return result.then(completed, failed).then(publishReceipt);
        }
        completed(result);
      } else {
        const target = getTarget(params.noteId,context.studySetId,deps);
        if (!target) throw new Error('BRIDGE_TARGET_UNAVAILABLE');
        let resultNoteId;
        if (params.action === 'queryReviewDue') {
          if (params.noteId !== anchorId) throw new Error('BRIDGE_ANCHOR_MISMATCH');
          detail = deps.queryReviewDue(params);
          resultNoteId = anchorId;
        } else if (params.action === 'queryRecentNotes') {
          if (params.noteId !== anchorId) throw new Error('BRIDGE_ANCHOR_MISMATCH');
          detail = deps.queryRecentNotes(params);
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
      }
    } catch (error) {
      failed(error);
    }
    return publishReceipt();

    function completed({afterJournal, ...result}) {
      settled = afterJournal;
      receipt = {...base,state:'completed',...result};
    }
    function failed(error) {
      const message = String(error?.message || error);
      const actionDetail = params.action === 'ensureProofApplicationLinks' ? detail : null;
      receipt = {...base,...actionDetail,state:'error',resultNoteId:null,errorCode:error.code || (/^BRIDGE_[A-Z_]+/.exec(message)?.[0]) || 'BRIDGE_ACTION_FAILED',error:message};
      if (terminal) {
        Object.assign(receipt,error.receipt);
        settled = error.afterJournal;
      }
      deps.logError(error);
    }
    function publishReceipt() {
      if (terminal && !claimed) {
        diagnostic(anchor);
        return false;
      }
      if (claimed) {
        try { save(file,receipt,deps); }
        catch (error) {
          deps.logError(error);
          if (terminal) {
            diagnostic(anchor);
            return false;
          }
          receipt = {...receipt,operationState:receipt.state,state:'error',errorCode:'BRIDGE_RECEIPT_UNVERIFIED',error:String(error.message || error)};
        }
      }
      if (settled) settled();
      if (params.action === 'mergeSingleExcerpt' && receipt.mode === 'merge' && receipt.state === 'completed' &&
          typeof deps.readExcerptIndexEvidence === 'function' &&
          (deps.excerptIO || typeof KnowledgeBaseExcerptWorkflow !== 'undefined')) {
        void excerptWorkflow().afterMerge(receipt, env);
      }
      publish(anchor,receipt);
      return receipt.state === 'completed';
    }
  }
  function diagnostic(anchor) {
    setVerified(anchor(),'bridgeRpcResultId',null);
    setVerified(anchor(),'bridgeRpcStatus','error');
    setVerified(anchor(),'bridgeRpcError','BRIDGE_RECEIPT_UNVERIFIED');
  }
  return {supported,validMessageAction,canReplay,finish};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseBridgeResults;
