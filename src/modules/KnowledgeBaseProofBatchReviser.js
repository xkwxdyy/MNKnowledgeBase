// Stage 2 batch revision of an existing native summary card. The transport payload is never
// trusted for protection, approval or final-state claims; every claim is re-derived from the
// live native card inside the write group.
var KnowledgeBaseProofBatchReviser = (() => {
  'use strict';
  const rules = typeof KnowledgeBaseProofBatchRules !== 'undefined' ? KnowledgeBaseProofBatchRules : require('./KnowledgeBaseProofBatchRules');
  const {need, fail, json, canonicalJson, same, hasOwn, kbrev, rpcRe, sha256, nonempty, assemble, computeSemanticDigest, validateJobShape, checkApproval, loadTemplateHeaders, verifyTargetFinal, validateTargetBaseline, validateProtection, requireCapabilities, validateBacklinkBaseline, verifyBacklinkFinal, executeTargetCheckpoint, executeBacklinkCheckpoint, captureObserved, fingerprint, commentsOf, jobPathOf, registryPathOf} = rules;
  function verifySkippedTarget(note, job, template, context, deps, expectedDigest) {
    need(typeof expectedDigest === 'string' && sha256.test(expectedDigest), 'RESUME_INVALID', 'target digest');
    const info = verifyTargetFinal(note, job, template, context, deps, null);
    const target = job.target, rows = commentsOf(note), dest = new Array(target.finalOrder.length);
    target.finalOrder.forEach((oldIdx, newIdx) => { dest[oldIdx] = newIdx; });
    for (const source of target.expectedBeforeLinkSources) {
      const position = dest[source.beforeIndex];
      need(position !== undefined && position < target.expectedFinalCount, 'LINK_SOURCE_MISMATCH', 'resume position');
      const row = rows[position];
      need(row && row.type === 'LinkNote' && String(row.noteid) === String(source.sourceNoteId), 'LINK_SOURCE_MISMATCH', 'resume source');
    }
    const tokensDigest = deps.digest(json(info.tokens));
    need(tokensDigest === expectedDigest, 'TARGET_VERIFY_FAILED', 'tokens digest');
    return {...info, tokensDigest};
  }
  function validCheckpoint(cp, job) {
    return Boolean(cp && typeof cp === 'object' && !Array.isArray(cp) && kbrev.test(cp.jobId || '') &&
      rpcRe.test(cp.executeRpcId || '') && cp.targetStage === 'verified' &&
      typeof cp.targetVerifiedTokensDigest === 'string' && sha256.test(cp.targetVerifiedTokensDigest) &&
      Array.isArray(cp.verifiedBacklinkNoteIds) &&
      cp.verifiedBacklinkNoteIds.every(id => nonempty(id) && job.backlinks.some(bl => bl.noteId === id)) &&
      new Set(cp.verifiedBacklinkNoteIds).size === cp.verifiedBacklinkNoteIds.length);
  }
  function checkpointJournal(cp, job, context, deps) {
    let priorJob;
    try { priorJob = deps.readReceipt(jobPathOf(context.database, cp.jobId)); }
    catch (_) { throw fail('RESUME_INVALID', 'checkpoint journal'); }
    need(priorJob && typeof priorJob === 'object' && priorJob.jobId === cp.jobId && priorJob.executeRpcId === cp.executeRpcId &&
      priorJob.studySetId === context.studySetId && priorJob.controlNoteId === context.anchorId &&
      priorJob.databaseId === context.database && priorJob.semanticPlanSha256 === job.semanticPlanSha256 &&
      priorJob.status !== 'completed' && priorJob.target && priorJob.target.stage === 'verified' &&
      priorJob.target.verifiedTokensDigest === cp.targetVerifiedTokensDigest, 'RESUME_INVALID', 'checkpoint journal');
    const rows = Array.isArray(priorJob.backlinks) ? priorJob.backlinks : [];
    for (const id of cp.verifiedBacklinkNoteIds) {
      const row = rows.find(item => item && item.noteId === id);
      need(row && row.stage === 'verified', 'RESUME_INVALID', 'checkpoint backlinks');
    }
    return priorJob;
  }
  function checkResume(job, registry, regKey, entry, context, deps) {
    const resume = job.resumeFrom ?? null;
    if (resume === null) {
      need(!hasOwn(registry.entries, regKey), 'DUPLICATE_PLAN');
      return {resume:false, skipTarget:false, priorJob:null, priorEntry:null, verifiedTokensDigest:null};
    }
    const cpRaw = entry && typeof entry === 'object' && hasOwn(entry, 'lastVerifiedCheckpoint') ? entry.lastVerifiedCheckpoint : null;
    const cp = validCheckpoint(cpRaw, job) ? cpRaw : null;
    const entryMatch = entry && typeof entry === 'object' && entry.jobId === resume.priorJobId &&
      entry.executeRpcId === resume.priorExecuteRpcId;
    const checkpointMatch = cp && cp.jobId === resume.priorJobId && cp.executeRpcId === resume.priorExecuteRpcId;
    need(entry && typeof entry === 'object' && entry.status !== 'completed' &&
      entry.semanticPlanSha256 === job.semanticPlanSha256 &&
      (entryMatch || (checkpointMatch && entry.status === 'running' && resume.skipCompletedTarget === true)), 'RESUME_INVALID');
    let priorJob = null;
    try { priorJob = deps.readReceipt(jobPathOf(context.database, resume.priorJobId)); }
    catch (_) { throw fail('RESUME_INVALID', 'prior journal'); }
    let verifiedTokensDigest = null;
    if (priorJob !== null) {
      need(priorJob && typeof priorJob === 'object' && priorJob.jobId === resume.priorJobId &&
        priorJob.executeRpcId === resume.priorExecuteRpcId && priorJob.studySetId === context.studySetId &&
        priorJob.controlNoteId === context.anchorId && priorJob.databaseId === context.database &&
        priorJob.semanticPlanSha256 === job.semanticPlanSha256 && priorJob.status !== 'completed', 'RESUME_INVALID', 'prior identity');
      need(typeof resume.priorJournalSha256 === 'string' && deps.digest(canonicalJson(priorJob)) === resume.priorJournalSha256, 'RESUME_INVALID', 'journal digest');
      if (resume.skipCompletedTarget === true) {
        need(priorJob.target && priorJob.target.stage === 'verified' &&
          typeof priorJob.target.verifiedTokensDigest === 'string' && sha256.test(priorJob.target.verifiedTokensDigest), 'RESUME_INVALID', 'target not verified');
        verifiedTokensDigest = priorJob.target.verifiedTokensDigest;
        if (cp && cp.jobId === priorJob.jobId) need(cp.executeRpcId === priorJob.executeRpcId &&
          cp.targetVerifiedTokensDigest === verifiedTokensDigest, 'RESUME_INVALID', 'checkpoint mismatch');
      } else {
        need(!priorJob.target || priorJob.target.stage !== 'verified', 'RESUME_INVALID', 'target already verified');
        need(!Array.isArray(priorJob.backlinks) || priorJob.backlinks.every(b => !b || b.stage !== 'verified'), 'RESUME_INVALID', 'verified backlink before target');
      }
    } else if (resume.skipCompletedTarget === true) {
      need(entryMatch && entry.status === 'running' && resume.priorJournalSha256 === null, 'RESUME_INVALID', 'missing prior journal');
      need(cp && cp.jobId !== resume.priorJobId, 'RESUME_INVALID', 'missing checkpoint');
      priorJob = checkpointJournal(cp, job, context, deps);
      verifiedTokensDigest = cp.targetVerifiedTokensDigest;
    } else {
      need(entryMatch && entry.status === 'running' && resume.priorJournalSha256 === null, 'RESUME_INVALID', 'missing prior journal');
    }
    return {resume:true, skipTarget:resume.skipCompletedTarget === true, priorJob, priorEntry:entry, verifiedTokensDigest, checkpoint:cp};
  }
  let busy = false;
  function run(params, env, claim) {
    const {context, anchorId, rpcId, deps, assertControl, assertContext} = env;
    const {database, studySetId} = context, action = params?.action, jobId = params?.jobId;
    const query = action === 'reviseProofCardStatus';
    const identity = {schemaVersion:1, action, jobId:jobId || '', rpcId, studySetId, controlNoteId:anchorId};
    const timingMs = {precheck:0, targetAppend:0, targetSort:0, targetRemove:0, targetSave:0, targetVerify:0, backlinks:0, total:0};
    const result = {...identity, ...(query ? {} : {executeRpcId:rpcId, payloadSha256:params?.payloadSha256 ?? null}),
      ok:false, status:'rejected', errorCode:null, error:null, databaseId:database, semanticPlanSha256:null,
      targetNoteId:null, phase1Digest:null,
      approvalSource:null, resumeFrom:null, target:null, backlinks:[], styleAudit:null, timingMs};
    const start = Date.now(), registryFile = registryPathOf(database), jobFile = jobPathOf(database, jobId || '');
    let locked = false, registryAttempted = false, persisted = false, mutationStarted = false;
    let jobCompletedConfirmed = false, bothCompletedConfirmed = false, registry = null, regKey = null, current = null, targetTemplate = null, skipTarget = false;
    const ctx = {database, studySetId, anchorId};
    const timed = (key, fn) => { const t = Date.now(); try { return fn(); } finally { timingMs[key] += Date.now() - t; } };
    function recordRefreshWarning(operation) {
      try { operation(); }
      catch (err) { result.refreshWarning = String(err?.message || err); }
    }
    function writeJobVerified(expect) {
      if (deps.writeReceipt(jobFile, result) === false) throw fail('JOB_WRITE_UNVERIFIED');
      let actual;
      try { actual = deps.readReceipt(jobFile); } catch (_) { throw fail('JOB_WRITE_UNVERIFIED'); }
      need(actual && actual.jobId === jobId && actual.executeRpcId === rpcId && actual.action === 'reviseProofCardBatch' &&
        actual.databaseId === database && actual.studySetId === studySetId && actual.controlNoteId === anchorId &&
        actual.semanticPlanSha256 === result.semanticPlanSha256 && actual.payloadSha256 === result.payloadSha256 &&
        actual.targetNoteId === result.targetNoteId && actual.phase1Digest === result.phase1Digest &&
        actual.status === expect.status && actual.target && actual.target.stage === expect.targetStage &&
        (expect.targetStage !== 'verified' || (typeof actual.target.verifiedTokensDigest === 'string' &&
          actual.target.verifiedTokensDigest === result.target.verifiedTokensDigest)) &&
        Array.isArray(actual.backlinks) && actual.backlinks.length === result.backlinks.length, 'JOB_WRITE_UNVERIFIED');
      return actual;
    }
    function checkpointRecord() {
      return {jobId, executeRpcId:rpcId, targetStage:'verified',
        targetVerifiedTokensDigest:result.target.verifiedTokensDigest,
        verifiedBacklinkNoteIds:result.backlinks.filter(row => row && row.stage === 'verified').map(row => row.noteId)};
    }
    function writeRegistryVerified(status) {
      const entry = registry.entries[regKey];
      entry.status = status;
      if (deps.writeReceipt(registryFile, registry) === false) throw fail('REGISTRY_WRITE_UNVERIFIED');
      let actual;
      try { actual = deps.readReceipt(registryFile); } catch (_) { throw fail('REGISTRY_WRITE_UNVERIFIED'); }
      const currentEntry = actual && actual.schemaVersion === 1 && actual.entries && actual.entries[regKey];
      need(currentEntry && currentEntry.jobId === entry.jobId && currentEntry.executeRpcId === entry.executeRpcId &&
        currentEntry.status === entry.status && currentEntry.semanticPlanSha256 === entry.semanticPlanSha256 &&
        same(currentEntry.priorJobIds || null, entry.priorJobIds || null) &&
        same(currentEntry.lastVerifiedCheckpoint || null, entry.lastVerifiedCheckpoint || null), 'REGISTRY_WRITE_UNVERIFIED');
    }
    function writeCheckpoint() {
      registry.entries[regKey].lastVerifiedCheckpoint = checkpointRecord();
      writeRegistryVerified(registry.entries[regKey].status);
    }
    const failFamily = status => status === 'completed' ? 'completed' : ['running','target_verified'].includes(status) ? 'running' : 'failed';
    const regFamily = status => status === 'completed' ? 'completed' : status === 'running' ? 'running' : 'failed';
    function statusQuery() {
      need(!params.invalid && params.rpcId === rpcId && params.schemaVersion === '1' && kbrev.test(jobId || ''), 'IDENTITY_MISMATCH');
      assertControl();
      const empty = {action, rpcId, queryRpcId:rpcId, jobId, schemaVersion:1, studySetId, controlNoteId:anchorId, databaseId:database};
      let previous = null, registryRaw = null, readError = null;
      try { previous = deps.readReceipt(jobFile); } catch (e) { readError = e; }
      try { registryRaw = deps.readReceipt(registryFile); } catch (e) { readError = readError || e; }
      if (readError) return {...empty, ok:false, status:'quarantined_inconsistent', errorCode:'KB_REVISE_READ_FAILED', error:String(readError.message || readError)};
      if (registryRaw !== null && !(registryRaw && registryRaw.schemaVersion === 1 && registryRaw.entries && typeof registryRaw.entries === 'object' && !Array.isArray(registryRaw.entries))) {
        return {...empty, ok:false, status:'quarantined_inconsistent', errorCode:'KB_REVISE_REGISTRY_INVALID', error:'registry'};
      }
      const entries = registryRaw ? registryRaw.entries : {};
      const matches = Object.entries(entries).filter(([, entry]) => entry && entry.jobId === jobId);
      if (previous === null) {
        if (matches.length) return {...empty, ok:false, status:'quarantined_inconsistent', errorCode:'KB_REVISE_REGISTRY_JOB_INCONSISTENT', error:'registry entry without job journal'};
        return {...empty, ok:false, status:'not_found', errorCode:null, error:null};
      }
      if (typeof previous !== 'object' || previous.jobId !== jobId || previous.studySetId !== studySetId ||
        previous.controlNoteId !== anchorId || previous.databaseId !== database) {
        return {...empty, ok:false, status:'quarantined_inconsistent', errorCode:'KB_REVISE_IDENTITY_MISMATCH', error:'job identity'};
      }
      const targetNoteId = previous.target && previous.target.noteId;
      const expectedRegKey = targetNoteId && previous.semanticPlanSha256 ? deps.digest(json([database, studySetId, targetNoteId, previous.semanticPlanSha256])) : null;
      const match = matches.length === 1 ? matches[0] : null, entry = match && match[1];
      if (!entry || match[0] !== expectedRegKey || entry.executeRpcId !== previous.executeRpcId ||
        entry.semanticPlanSha256 !== previous.semanticPlanSha256 ||
        (entry.databaseId !== undefined && entry.databaseId !== database) ||
        (entry.studySetId !== undefined && entry.studySetId !== studySetId) ||
        regFamily(entry.status) !== failFamily(previous.status)) {
        return {...empty, ok:false, status:'quarantined_inconsistent', errorCode:'KB_REVISE_REGISTRY_JOB_INCONSISTENT', error:'registry/job divergence'};
      }
      return {...previous, ...identity, queryRpcId:rpcId, targetNoteId: targetNoteId || null, phase1Digest: previous.phase1Digest ?? null};
    }
    try {
      need(!params?.invalid && params.rpcId === rpcId && params.schemaVersion === '1' && kbrev.test(jobId || ''), 'IDENTITY_MISMATCH');
      if (query) return statusQuery();
      const control = assertControl();
      const controlComments = Array.isArray(control.comments) ? control.comments : Array.from(control.comments || []);
      const controlChildren = Array.isArray(control.childNotes) ? control.childNotes : Array.from(control.childNotes || []);
      need(control && !control.summary && !control.excerpt && !control.childMindMap && !control.flashcard && !control.excerptText &&
        !controlComments.length && !controlChildren.length && !control.groupNoteId &&
        (!control.originNoteId || control.originNoteId === anchorId), 'CONTROL_INVALID');
      const previous = deps.readReceipt(jobFile);
      need(previous === null, 'DUPLICATE_JOB');
      need(!busy, 'DUPLICATE_JOB');
      busy = locked = true;
      const unpacked = assemble(control, params, identity, ctx, deps.digest);
      const {meta, job} = unpacked;
      result.payloadSha256 = meta.payloadSha256;
      result.semanticPlanSha256 = job.semanticPlanSha256;
      result.targetNoteId = job.target.noteId;
      result.phase1Digest = job.phase1Digest;
      result.databaseId = job.databaseId;
      result.resumeFrom = job.resumeFrom ?? null;
      const computed = computeSemanticDigest(job, deps.digest);
      need(computed === job.semanticPlanSha256 && computed === meta.semanticPlanSha256, 'SEMANTIC_SHA256');
      validateJobShape(job);
      result.approvalSource = checkApproval(job, meta, ctx, deps);
      targetTemplate = loadTemplateHeaders(job, deps, ctx);
      let loaded = deps.readReceipt(registryFile);
      if (loaded === null) loaded = {schemaVersion:1, entries:{}};
      need(loaded && loaded.schemaVersion === 1 && loaded.entries && typeof loaded.entries === 'object' && !Array.isArray(loaded.entries), 'REGISTRY_INVALID');
      registry = loaded;
      regKey = deps.digest(json([database, studySetId, job.target.noteId, job.semanticPlanSha256]));
      const existingEntry = hasOwn(registry.entries, regKey) ? registry.entries[regKey] : null;
      const resume = checkResume(job, registry, regKey, existingEntry, ctx, deps);
      skipTarget = resume.skipTarget;
      const targetRaw = deps.getNote(job.target.noteId);
      need(targetRaw, 'TARGET_STATE_MISMATCH', 'missing');
      let targetPrecheck = null, skipFinal = null;
      if (skipTarget) skipFinal = timed('precheck', () => verifySkippedTarget(targetRaw, job, targetTemplate, ctx, deps, resume.verifiedTokensDigest));
      else {
        targetPrecheck = timed('precheck', () => validateTargetBaseline(targetRaw, job.target, targetTemplate, ctx, deps));
        validateProtection(job, targetPrecheck, targetTemplate, deps);
        requireCapabilities(targetRaw, {markdown:job.target.appendMarkdown.length > 0, rich:job.target.appendKeyword != null,
          sort:job.target.finalOrder.some((oldIdx, newIdx) => oldIdx !== newIdx), remove:job.target.trailingRemovals.length > 0});
        if ((job.target.width ?? null) !== null) need(typeof deps.setCardWidth === 'function', 'CAPABILITY_MISSING', 'setCardWidth');
      }
      const backlinkPlan = [];
      for (const bl of job.backlinks) {
        const priorRow = resume.priorJob && Array.isArray(resume.priorJob.backlinks) ? resume.priorJob.backlinks.find(row => row && row.noteId === bl.noteId) : null;
        const skipThis = skipTarget && priorRow && priorRow.stage === 'verified';
        const note = deps.getNote(bl.noteId);
        need(note, 'BACKLINK_INVALID', 'missing');
        if (skipThis) backlinkPlan.push({bl, skip:true, precheck:null, final:timed('precheck', () => verifyBacklinkFinal(note, bl, ctx, deps, null))});
        else {
          requireCapabilities(note, {markdown:true, sort:bl.toIndex < bl.expectedBeforeCount});
          backlinkPlan.push({bl, skip:false, precheck:timed('precheck', () => validateBacklinkBaseline(note, bl, job, ctx, deps))});
        }
      }
      timingMs.precheck = Date.now() - start;
      // Strict write order: durable semantic key first, then claim, then the job journal.
      const priorEntry = hasOwn(registry.entries, regKey) ? registry.entries[regKey] : null;
      const priorJobIds = resume.resume && priorEntry ? Array.from(new Set([...(Array.isArray(priorEntry.priorJobIds) ? priorEntry.priorJobIds : []), priorEntry.jobId])) : null;
      const carryCheckpoint = priorEntry && validCheckpoint(priorEntry.lastVerifiedCheckpoint, job) ? priorEntry.lastVerifiedCheckpoint : null;
      const newEntry = {jobId, executeRpcId:rpcId, status:'running', semanticPlanSha256:job.semanticPlanSha256,
        databaseId:database, studySetId, targetNoteId:job.target.noteId, ...(priorJobIds && priorJobIds.length ? {priorJobIds} : {}),
        ...(carryCheckpoint ? {lastVerifiedCheckpoint:carryCheckpoint} : {})};
      registry.entries[regKey] = newEntry;
      registryAttempted = true;
      writeRegistryVerified('running');
      result.status = 'running';
      result.target = {noteId:job.target.noteId, stage:skipTarget ? 'verified' : 'not_executed',
        expectedBeforeRevision:job.target.expectedBeforeRevision, expectedBeforeCount:job.target.expectedBeforeCount,
        expectedFinalCount:job.target.expectedFinalCount, expectedFinalFingerprint:job.target.expectedFinalFingerprint,
        ...(skipTarget && skipFinal ? {afterRevision:skipFinal.revision, slotCount:skipFinal.slotCount,
          contentSha256:skipFinal.contentSha256, styleAudit:skipFinal.styleAudit, skipped:true,
          verifiedTokensDigest:skipFinal.tokensDigest} : {})};
      result.backlinks = job.backlinks.map(bl => {
        const plan = backlinkPlan.find(item => item.bl.noteId === bl.noteId);
        return {noteId:bl.noteId, stage:plan && plan.skip ? 'verified' : 'not_executed',
          expectedBeforeRevision:bl.expectedBeforeRevision, expectedBeforeCount:bl.expectedBeforeCount,
          expectedFinalCount:bl.expectedFinalCount, expectedFinalFingerprint:bl.expectedFinalFingerprint, toIndex:bl.toIndex,
          ...(plan && plan.skip ? {skipped:true, afterRevision:plan.final.revision, slotCount:plan.final.slotCount, contentSha256:plan.final.contentSha256} : {})};
      });
      if (skipTarget && skipFinal) result.styleAudit = skipFinal.styleAudit;
      claim();
      writeJobVerified({status:'running', targetStage:result.target.stage});
      persisted = true;
      current = {row:result.target};
      if (skipTarget) writeCheckpoint();
      else {
        let done = false, failure = null, open = true, checkpoint = null;
        mutationStarted = true;
        try {
          deps.batchGroup(() => {
            if (!open) return;
            open = false;
            try {
              assertControl(); assertContext();
              checkpoint = executeTargetCheckpoint(job, job.target, targetTemplate, ctx, deps, targetPrecheck, timingMs);
              done = true;
            } catch (e) { failure = e; }
          }, studySetId, 'mnknowledgebase.reviseProofCardBatch');
        } finally { open = false; }
        if (failure) throw failure;
        need(done, 'UNDO_GROUP');
        assertContext();
        timed('targetSave', () => need(deps.saveDatabase() !== false, 'SAVE_FAILED'));
        const finalInfo = timed('targetVerify', () => {
          const fresh = deps.getNote(job.target.noteId);
          need(fresh, 'TARGET_VERIFY_FAILED', 'missing');
          const expectedFinalTokens = job.target.finalOrder.slice(0, job.target.expectedFinalCount).map(i => checkpoint.preSortTokens[i]);
          return {...verifyTargetFinal(fresh, job, targetTemplate, ctx, deps, expectedFinalTokens), widthResult:checkpoint.widthResult};
        });
        Object.assign(result.target, {stage:'verified', afterRevision:finalInfo.revision, slotCount:finalInfo.slotCount,
          contentSha256:finalInfo.contentSha256, styleAudit:finalInfo.styleAudit, widthResult:finalInfo.widthResult,
          verifiedTokensDigest:deps.digest(json(finalInfo.tokens))});
        result.styleAudit = finalInfo.styleAudit;
        result.status = job.backlinks.length ? 'target_verified' : 'completed';
        result.ok = !job.backlinks.length;
        writeJobVerified({status:result.status, targetStage:'verified'});
        if (result.status === 'completed') {
          jobCompletedConfirmed = true;
          registry.entries[regKey].lastVerifiedCheckpoint = checkpointRecord();
          writeRegistryVerified('completed');
          bothCompletedConfirmed = true;
          recordRefreshWarning(() => deps.batchRefresh(studySetId));
        } else {
          writeCheckpoint();
          deps.batchRefresh(studySetId);
        }
      }
      const allVerified = () => result.target.stage === 'verified' && result.backlinks.every(row => row.stage === 'verified');
      for (const plan of backlinkPlan) {
        if (plan.skip) continue;
        const {bl} = plan, blRow = result.backlinks.find(row => row.noteId === bl.noteId);
        current = {row:blRow};
        let done = false, failure = null, open = true, checkpoint = null;
        mutationStarted = true;
        try {
          deps.batchGroup(() => {
            if (!open) return;
            open = false;
            try {
              assertControl(); assertContext();
              checkpoint = executeBacklinkCheckpoint(bl, job, ctx, deps, plan.precheck, timingMs);
              done = true;
            } catch (e) { failure = e; }
          }, studySetId, 'mnknowledgebase.reviseProofCardBatch');
        } finally { open = false; }
        if (failure) throw failure;
        need(done, 'UNDO_GROUP');
        assertContext();
        timed('backlinks', () => need(deps.saveDatabase() !== false, 'SAVE_FAILED'));
        const finalInfo = timed('backlinks', () => {
          const fresh = deps.getNote(bl.noteId);
          need(fresh, 'BACKLINK_VERIFY_FAILED', 'missing');
          return verifyBacklinkFinal(fresh, bl, ctx, deps, checkpoint.afterTokens);
        });
        Object.assign(blRow, {stage:'verified', afterRevision:finalInfo.revision, slotCount:finalInfo.slotCount, contentSha256:finalInfo.contentSha256});
        const finished = allVerified();
        if (finished) { result.status = 'completed'; result.ok = true; }
        writeJobVerified({status:result.status, targetStage:'verified'});
        if (finished) {
          jobCompletedConfirmed = true;
          registry.entries[regKey].lastVerifiedCheckpoint = checkpointRecord();
          writeRegistryVerified('completed');
          bothCompletedConfirmed = true;
          recordRefreshWarning(() => timed('backlinks', () => deps.batchRefresh(studySetId)));
        } else {
          writeCheckpoint();
          timed('backlinks', () => deps.batchRefresh(studySetId));
        }
      }
      if (allVerified() && result.status !== 'completed') {
        result.status = 'completed'; result.ok = true;
        writeJobVerified({status:'completed', targetStage:'verified'});
        jobCompletedConfirmed = true;
        registry.entries[regKey].lastVerifiedCheckpoint = checkpointRecord();
        writeRegistryVerified('completed');
        bothCompletedConfirmed = true;
        recordRefreshWarning(() => timed('backlinks', () => deps.batchRefresh(studySetId)));
      }
      need(allVerified() && result.status === 'completed' && result.ok === true, 'VERIFY_FAILED');
      timingMs.total = Date.now() - start;
      result.timingMs = timingMs;
      return result;
    } catch (e) {
      const code = e?.code || (!persisted ? (registryAttempted ? 'KB_REVISE_REGISTRY_WRITE_UNVERIFIED' : 'KB_REVISE_INVALID_PAYLOAD') : 'KB_REVISE_NATIVE_FAILED');
      const message = String(e?.message || e);
      timingMs.total = Date.now() - start;
      if (!persisted && !registryAttempted) timingMs.precheck = timingMs.total;
      result.timingMs = timingMs;
      if (bothCompletedConfirmed) {
        if (!result.refreshWarning) result.refreshWarning = message;
        return result;
      }
      if (jobCompletedConfirmed && !bothCompletedConfirmed) {
        result.ok = false; result.status = 'quarantined_inconsistent';
        result.errorCode = 'KB_REVISE_REGISTRY_WRITE_UNVERIFIED'; result.error = message;
        return result;
      }
      result.ok = false; result.errorCode = code; result.error = message;
      if (registryAttempted && !persisted) {
        result.status = 'quarantined_inconsistent';
        return result;
      }
      if (persisted) {
        result.status = mutationStarted ? 'partial_failed' : 'failed';
        if (current && current.row) {
          current.row.errorCode = code; current.row.error = message;
          if (current.row.stage !== 'verified') current.row.stage = 'failed';
          captureObserved(result, current, deps);
        }
        try { deps.writeReceipt(jobFile, result); } catch (err) { result.journalError = String(err?.message || err); }
        try {
          if (registry && regKey && registry.entries[regKey]) registry.entries[regKey].status = 'partial_failed';
          if (registry && regKey) deps.writeReceipt(registryFile, registry);
        } catch (err) { result.registryError = String(err?.message || err); }
        return result;
      }
      result.status = 'rejected';
      return result;
    } finally { if (locked) busy = false; }
  }
  return {run, computeSemanticDigest};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseProofBatchReviser;
