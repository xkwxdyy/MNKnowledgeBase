'use strict';
const {assert, bridge, Results, ActionMessage, SummaryCard, PlanDigest, Reviser, hash, json, bytes,
  fingerprint, TARGET_ID, BACKLINK_ID, CONTROL_ID, BOOK, DB, OLD_KEYWORD, NEW_KEYWORD, templateRtf,
  makeFixture, rejectedNoWrite, completedWithRefreshWarning} = require('./support/proof-batch-reviser-fixture.js');
const Rules = require('../src/modules/KnowledgeBaseProofBatchRules.js');
function reorderKeysDeep(value, reverse) {
  if (Array.isArray(value)) return value.map(item => reorderKeysDeep(item, reverse));
  if (!value || typeof value !== 'object') return value;
  const keys = Object.keys(value); if (reverse) keys.reverse(); else keys.sort();
  const out = {}; for (const key of keys) out[key] = reorderKeysDeep(value[key], reverse);
  return out;
}
function lexicographicDisk(f) {
  const write = f.deps.writeReceipt, read = f.deps.readReceipt;
  f.deps.writeReceipt = (path, data) => write(path, reorderKeysDeep(structuredClone(data)));
  f.deps.readReceipt = path => reorderKeysDeep(read(path));
  return f;
}
const bridgeDecodeText = value => {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  return typeof value === 'object' && !Array.isArray(value) && typeof value['NS.string'] === 'string' ? value['NS.string'] : '';
};
const bridgeCommentText = row => {
  if (!row || typeof row !== 'object') return '';
  const text = bridgeDecodeText(row.text);
  if (text.length > 0) return text;
  return row.type === 'LinkNote' ? bridgeDecodeText(row.q_htext) : '';
};
const bridgeFingerprint = rows => hash(json(rows.map((row, index) => [index + 1, row.type, bridgeCommentText(row)])));
function recomputeNativeJob(f) {
  const targetRows = f.base.base, N0 = f.job.target.expectedBeforeCount;
  f.job.target.expectedBeforeFingerprint = bridgeFingerprint(targetRows);
  const finalRows = f.job.target.finalOrder.slice(0, f.job.target.expectedFinalCount).map(pre => {
    if (pre < N0) return {type:targetRows[pre].type, text:bridgeCommentText(targetRows[pre])};
    if (pre < N0 + f.job.target.appendMarkdown.length) {
      return {type:'TextNote', text:f.job.target.appendMarkdown[pre - N0].text};
    }
    return {type:'HtmlNote', text:f.job.target.appendKeyword.text};
  });
  f.job.target.expectedFinalFingerprint = bridgeFingerprint(finalRows);
  const bl = f.job.backlinks[0], backRows = f.base.backBase;
  bl.expectedBeforeFingerprint = bridgeFingerprint(backRows);
  const backFinal = backRows.map(row => ({type:row.type, text:bridgeCommentText(row)}));
  backFinal.splice(bl.toIndex, 0, {type:'TextNote', text:bl.insertText});
  bl.expectedFinalFingerprint = bridgeFingerprint(backFinal);
  f.job.semanticPlanSha256 = Reviser.computeSemanticDigest(f.job, hash);
  f.base.baseFingerprint = f.job.target.expectedBeforeFingerprint;
  f.base.backBeforeFingerprint = bl.expectedBeforeFingerprint;
  f.base.backFinalFingerprint = bl.expectedFinalFingerprint;
}
function nativeLink(row, index, imageOnly = false) {
  const text = row.text;
  delete row.text;
  if (imageOnly) return;
  row.q_htext = index % 2 === 1 ? {'NS.string': text} : text;
  if (index % 3 === 0) row.q_hpic = {selLst:[{page:index + 1, text, image:'img-' + index}]};
}
function makeNativeFixture() {
  const f = makeFixture();
  const targetRows = f.base.base, backRows = f.base.backBase;
  for (let i = 0; i <= 18; i++) nativeLink(targetRows[i], i, i === 18);
  targetRows[0].q_hpic = {selLst:[{page:1, text:'摘录前置 0', image:'img-0'}]};
  targetRows[18].q_hpic = {selLst:[{page:19, image:'img-only-18'}]};
  for (const i of [24, 30, 36, 41, 44, 45]) nativeLink(targetRows[i], i);
  targetRows[20].text = {'NS.string': '证明'};
  targetRows[27].text = {'NS.string': targetRows[27].text};
  Object.assign(targetRows[23], {
    drawing:{strokes:[{points:[[0, 0], [12, 18]]}], data:'drawing-23'},
    size:{width:768, height:1024},
    mnCardAnnotation:{createdAt:new Date('2026-12-16T08:00:00.000Z')},
  });
  const sketchText = targetRows[31].text;
  delete targetRows[31].markdown;
  Object.assign(targetRows[31], {type:'SketchNote', drawing:{data:'sketch-31'},
    size:{width:320, height:240}, text:{'NS.string':sketchText}});
  const b1 = backRows[1], b1Text = b1.text;
  delete b1.text;
  Object.assign(b1, {type:'LinkNote', noteid:'cccccccc-0000-4000-8000-000000000901', q_htext:b1Text,
    q_hpic:{selLst:[{page:5, text:b1Text, image:'bl-img-1'}]}});
  const b2 = backRows[2], b2Text = b2.text;
  delete b2.text;
  Object.assign(b2, {type:'LinkNote', noteid:'cccccccc-0000-4000-8000-000000000902',
    q_htext:{'NS.string':b2Text}});
  delete backRows[3].text; delete backRows[3].markdown;
  Object.assign(backRows[3], {type:'LinkNote', noteid:'cccccccc-0000-4000-8000-000000000903',
    q_hpic:{selLst:[{page:6, image:'bl-img-only-3'}]}});
  delete backRows[4].markdown;
  Object.assign(backRows[4], {type:'PaintNote', paint:{data:'bl-ink-4'}, drawing:{data:'bl-drawing-4'},
    size:{width:512, height:512}, mnCardAnnotation:{createdAt:new Date('2026-12-16T09:30:00.000Z')}});
  const b5Text = backRows[5].text;
  delete backRows[5].markdown;
  Object.assign(backRows[5], {type:'SketchNote', drawing:{data:'bl-sketch-5'},
    size:{width:200, height:150}, text:{'NS.string':b5Text}});
  backRows[9].text = {'NS.string': backRows[9].text};
  backRows[10].text = {'NS.string': '应用'};
  backRows[11].text = {'NS.string': backRows[11].text};
  recomputeNativeJob(f);
  return f;
}
function orderHost(rows) {
  return {noteId:'paint-note', notebookId:BOOK, comments:rows, commentState: () => ({ok:true, noteid:'paint-note',
    revision:'rev-paint', comments:rows.map((_, index) => ({index:index + 1, commentId:'pcid-' + index}))})};
}
let passed = 0;
function test(name, fn) { fn(); console.log('PASS', name); passed++; }
test('semantic digest excludes transport fields and passes a pure string to digestFn', () => {
  const f = makeFixture();
  const seen = [];
  const digest = value => { seen.push(typeof value); return hash(value); };
  const digestA = Reviser.computeSemanticDigest(f.job, digest);
  assert.deepEqual(seen, ['string']);
  assert.equal(PlanDigest.sha256(JSON.stringify(seen)) !== '', true);
  const mutated = structuredClone(f.job);
  mutated.jobId = 'kbrev_other'; mutated.rpcId = 'rpc-other'; mutated.controlNoteId = 'other-control';
  mutated.proofPermitId = 'permit-other'; mutated.resumeFrom = {priorJobId:'kbrev_x', priorExecuteRpcId:'rpc-x',
    priorJournalSha256:null, skipCompletedTarget:false};
  assert.equal(Reviser.computeSemanticDigest(mutated, hash), digestA);
  const planDigestHash = Reviser.computeSemanticDigest(f.job, PlanDigest.sha256);
  assert.equal(planDigestHash, digestA);
  const changed = structuredClone(f.job);
  changed.target.appendMarkdown[0].text += ' tamper';
  assert.notEqual(Reviser.computeSemanticDigest(changed, hash), digestA);
  const changedTarget = structuredClone(f.job);
  changedTarget.target.finalOrder[0] = 1; changedTarget.target.finalOrder[1] = 0;
  assert.notEqual(Reviser.computeSemanticDigest(changedTarget, hash), digestA);
});
test('action message and result channel register both revise actions and reject allowSummary', () => {
  const payloadHash = hash('payload');
  const batch = 'mnknowledgebase?action=reviseProofCardBatch&jobId=kbrev_a&rpcId=rpc1&schemaVersion=1&chunkCount=2&payloadSha256=' + payloadHash;
  const status = 'mnknowledgebase?action=reviseProofCardStatus&jobId=kbrev_a&rpcId=rpc2&schemaVersion=1';
  assert.deepEqual([ActionMessage.parse(batch).action, ActionMessage.parse(status).action,
    Results.supported('reviseProofCardBatch'), Results.supported('reviseProofCardStatus'),
    Results.validMessageAction(batch), Results.validMessageAction(status)],
    ['reviseProofCardBatch', 'reviseProofCardStatus', true, true, 'reviseProofCardBatch', 'reviseProofCardStatus']);
  for (const bad of [
    batch + '&allowSummary=true',
    status + '&allowSummary=true',
    'mnknowledgebase?action=reviseProofCardBatch&jobId=kbjob_a&rpcId=rpc1&schemaVersion=1&chunkCount=2&payloadSha256=' + payloadHash,
    'mnknowledgebase?action=reviseProofCardStatus&jobId=kbrev_a&rpcId=rpc2&schemaVersion=2',
    'mnknowledgebase?action=reviseProofCardBatch&jobId=kbrev_a&rpcId=rpc1&schemaVersion=1&payloadSha256=' + payloadHash,
    status + '&chunkCount=2',
  ]) assert.equal(ActionMessage.parse(bad), null, bad);
});
test('positive: 96BBBD41-style 67->111 revision completes with full identity, width and receipts', () => {
  const f = makeFixture();
  const receipt = f.send({jobId:'kbrev_pos', rpcId:'rpc-pos'});
  assert.equal(receipt.state, 'completed', receipt.error);
  assert.deepEqual([receipt.ok, receipt.status, receipt.executeRpcId, receipt.action, receipt.approvalSource,
    receipt.targetNoteId, receipt.phase1Digest],
    [true, 'completed', 'rpc-pos', 'reviseProofCardBatch', 'trusted_approval_record', TARGET_ID, f.job.phase1Digest]);
  assert.equal(receipt.payloadSha256, f.lastMeta.payloadSha256);
  assert.equal(receipt.semanticPlanSha256, f.job.semanticPlanSha256);
  assert.deepEqual(Object.keys(receipt.timingMs).sort(), ['backlinks','precheck','targetAppend','targetRemove','targetSave','targetSort','targetVerify','total']);
  assert(receipt.timingMs.total >= 0 && receipt.timingMs.precheck >= 0);
  assert.deepEqual([receipt.styleAudit.templateRtfVerified, receipt.styleAudit.headerRtfCount,
    receipt.styleAudit.keywordGrayVerified, receipt.styleAudit.markdownAllTrue, receipt.styleAudit.widthVerified],
    [true, 4, true, true, 1072]);
  assert.deepEqual([receipt.target.stage, receipt.target.slotCount, receipt.target.contentSha256],
    ['verified', 111, f.job.target.expectedFinalFingerprint]);
  assert.deepEqual([receipt.backlinks.length, receipt.backlinks[0].stage, receipt.backlinks[0].slotCount,
    receipt.backlinks[0].contentSha256], [1, 'verified', 14, f.job.backlinks[0].expectedFinalFingerprint]);
  const targetNote = f.notes[TARGET_ID];
  assert.deepEqual([targetNote.comments.length, targetNote.appendCalls, targetNote.sortCalls,
    targetNote.removeCalls, targetNote.richCalls, targetNote.widthCalls, targetNote.width],
    [111, 44, 1, 1, 1, 1, 1072]);
  assert.deepEqual([f.notes[BACKLINK_ID].appendCalls, f.notes[BACKLINK_ID].comments.length,
    f.notes[BACKLINK_ID].comments[13].text, f.notes[BACKLINK_ID].comments[13].markdown],
    [1, 14, 'marginnote4app://note/' + TARGET_ID, true]);
  const headers = [[20, '证明'], [63, '相关思考'], [77, '相关链接'], [89, '应用']];
  for (const [index, text] of headers) assert.deepEqual([targetNote.comments[index].type,
    targetNote.comments[index].text, SummaryCard.richBytes(targetNote.comments[index])],
    ['HtmlNote', text, templateRtf['命题'][text]]);
  const dest = new Array(112);
  f.job.target.finalOrder.forEach((oldIndex, newIndex) => { dest[oldIndex] = newIndex; });
  for (let j = 0; j < 44; j++) {
    const row = targetNote.comments[dest[67 + j]];
    assert.deepEqual([row.type, row.text, row.markdown], ['TextNote', f.job.target.appendMarkdown[j].text, true]);
  }
  const newKeyword = targetNote.comments[dest[111]];
  assert.deepEqual([newKeyword.type, newKeyword.text], ['HtmlNote', NEW_KEYWORD]);
  assert.deepEqual([targetNote.commentIds.get(targetNote.comments[dest[24]]), targetNote.comments[dest[24]].noteid,
    targetNote.comments[dest[21]].collapsed, targetNote.commentIds.get(targetNote.comments[dest[22]])],
    ['cid-24', f.base.base[24].noteid, true, 'cid-22']);
  assert.equal(targetNote.comments.some(row => row.text === OLD_KEYWORD), false);
  const job = f.journalState('kbrev_pos');
  assert.deepEqual([job.status, job.ok, job.target.stage, job.executeRpcId, job.targetNoteId, job.phase1Digest],
    ['completed', true, 'verified', 'rpc-pos', TARGET_ID, f.job.phase1Digest]);
  const registry = f.registryState();
  const entry = registry.entries[f.regKey(f.job.semanticPlanSha256)];
  assert.deepEqual([entry.status, entry.jobId, entry.executeRpcId], ['completed', 'kbrev_pos', 'rpc-pos']);
  assert.deepEqual([f.journal.get('rpc:rpc-pos').state, f.saves, f.refreshes, f.errors], ['completed', 2, 2, []]);
});
test('positive: bridge fallback approval source records authenticated session', () => {
  const f = makeFixture();
  const receipt = f.send({jobId:'kbrev_fallback', rpcId:'rpc-fallback', noApprovalHook:true});
  assert.equal(receipt.state, 'completed', receipt.error);
  assert.equal(receipt.approvalSource, 'bridge_authenticated_session');
  assert.equal(f.notes[TARGET_ID].comments.length, 111);
});
test('positive: backlink-free revision completes right after target verification', () => {
  const f = makeFixture();
  const receipt = f.send({jobId:'kbrev_nobl', rpcId:'rpc-nobl', mutateJob: job => { job.backlinks = []; }});
  assert.equal(receipt.state, 'completed', receipt.error);
  assert.deepEqual([receipt.ok, receipt.status, receipt.backlinks, receipt.target.stage], [true, 'completed', [], 'verified']);
  assert.deepEqual([f.notes[TARGET_ID].comments.length, f.notes[BACKLINK_ID].appendCalls, f.saves, f.refreshes],
    [111, 0, 1, 1]);
  assert.deepEqual([f.journalState('kbrev_nobl').status,
    f.registryState().entries[f.regKey(receipt.semanticPlanSha256)].status], ['completed', 'completed']);
});
test('positive: backlink insertion before the next HtmlNote uses one in-place sort', () => {
  const f = makeFixture({backlinkMiddle:true});
  const receipt = f.send({jobId:'kbrev_bmid', rpcId:'rpc-bmid'});
  assert.equal(receipt.state, 'completed', receipt.error);
  assert.deepEqual([receipt.ok, receipt.backlinks[0].stage], [true, 'verified']);
  const bl = f.notes[BACKLINK_ID];
  assert.deepEqual([bl.comments.length, bl.sortCalls, bl.comments[12].text, bl.comments[12].markdown,
    bl.comments[13].text, bl.comments[13].type],
    [14, 1, 'marginnote4app://note/' + TARGET_ID, true, '相关链接', 'HtmlNote']);
});
test('negative: same-text LinkNote source swap, collapse change, attachment change and template RTF swap are rejected with zero writes', () => {
  {
    const f = makeFixture();
    f.base.base[24].noteid = 'cccccccc-9999-4000-8000-000000000999';
    rejectedNoWrite(f, f.send({jobId:'kbrev_src', rpcId:'rpc-src'}), 'KB_REVISE_LINK_SOURCE_MISMATCH');
  }
  {
    const f = makeFixture();
    f.base.base[21].collapsed = !f.base.base[21].collapsed;
    f.notes[TARGET_ID].bump();
    rejectedNoWrite(f, f.send({jobId:'kbrev_collapse', rpcId:'rpc-collapse'}), 'KB_REVISE_TARGET_STATE_MISMATCH');
  }
  {
    const f = makeFixture();
    f.base.base[22].medialst.push({hash:'tampered-attachment'});
    f.notes[TARGET_ID].bump();
    rejectedNoWrite(f, f.send({jobId:'kbrev_media', rpcId:'rpc-media'}), 'KB_REVISE_TARGET_STATE_MISMATCH');
  }
  {
    const f = makeFixture();
    f.notes[TARGET_ID].comments[20].rtf = '{\\rtf1\\ansi prop proof altered}';
    rejectedNoWrite(f, f.send({jobId:'kbrev_rtf', rpcId:'rpc-rtf'}), 'KB_REVISE_TEMPLATE_RTF_MISMATCH');
  }
  {
    const f = makeFixture();
    f.notes['tpl-prop'].comments[0].rtf = null;
    rejectedNoWrite(f, f.send({jobId:'kbrev_tpl', rpcId:'rpc-tpl'}), 'KB_REVISE_TEMPLATE_RTF_MISSING');
  }
});
test('negative: group re-fetch rejects attachment drift injected between precheck and group with zero card writes', () => {
  const f = makeFixture();
  f.onBatchGroup = index => {
    if (index === 0) f.base.base[22].medialst.push({hash:'group-drift'});
  };
  const receipt = f.send({jobId:'kbrev_group', rpcId:'rpc-group'});
  assert.equal(receipt.status, 'partial_failed');
  assert.equal(receipt.errorCode, 'KB_REVISE_TARGET_STATE_CHANGED');
  assert.equal(f.notes[TARGET_ID].appendCalls, 0);
  assert.equal(f.notes[TARGET_ID].sortCalls, 0);
  assert.equal(f.notes[TARGET_ID].removeCalls, 0);
  assert.equal(f.notes[TARGET_ID].comments.length, 67);
  assert.equal(f.notes[BACKLINK_ID].appendCalls, 0);
  assert.equal(f.journalState('kbrev_group').status, 'partial_failed');
  assert.equal(f.registryState().entries[f.regKey(f.job.semanticPlanSha256)].status, 'partial_failed');
});
test('negative: old keyword HTML link with whitespace before equals is rejected', () => {
  for (const html of ['<p><a href = "https://example.test">关键词：旧关键词、测试</a></p>',
    '<p><a href="https://example.test">关键词：旧关键词、测试</a></p>']) {
    const f = makeFixture();
    f.notes[TARGET_ID].comments[46].html = html;
    rejectedNoWrite(f, f.send({jobId:'kbrev_kw', rpcId:'rpc-kw'}), 'KB_REVISE_KEYWORD_INVALID');
  }
});
test('negative: unapproved self-consistent payload cannot delete or move protected slots or report empty protection', () => {
  {
    const f = makeFixture();
    const receipt = f.send({jobId:'kbrev_field', rpcId:'rpc-field', mutateJob: job => { job.target.protectedSlots = []; }});
    rejectedNoWrite(f, receipt, 'KB_REVISE_INVALID_PAYLOAD');
  }
  {
    const f = makeFixture();
    const receipt = f.send({jobId:'kbrev_del_link', rpcId:'rpc-del-link', mutateJob: job => {
      const pos24 = job.target.finalOrder.indexOf(24);
      const pos46 = job.target.finalOrder.indexOf(46);
      [job.target.finalOrder[pos24], job.target.finalOrder[pos46]] = [job.target.finalOrder[pos46], job.target.finalOrder[pos24]];
      job.target.trailingRemovals = [{beforeIndex:24, afterSortIndex:111, type:'LinkNote', text:f.base.base[24].text,
        isKeyword:false, expectedCommentId:'cid-24'}];
    }});
    rejectedNoWrite(f, receipt, 'KB_REVISE_PROTECTED_SLOT');
  }
  {
    const f = makeFixture();
    const receipt = f.send({jobId:'kbrev_move_pin', rpcId:'rpc-move-pin', mutateJob: job => {
      [job.target.finalOrder[0], job.target.finalOrder[19]] = [job.target.finalOrder[19], job.target.finalOrder[0]];
    }});
    rejectedNoWrite(f, receipt, 'KB_REVISE_PROTECTED_SLOT');
  }
  {
    const f = makeFixture();
    const receipt = f.send({jobId:'kbrev_cross', rpcId:'rpc-cross', mutateJob: job => {
      const pos24 = job.target.finalOrder.indexOf(24);
      const posNew = job.target.finalOrder.indexOf(87);
      [job.target.finalOrder[pos24], job.target.finalOrder[posNew]] = [job.target.finalOrder[posNew], job.target.finalOrder[pos24]];
    }});
    rejectedNoWrite(f, receipt, 'KB_REVISE_PROTECTED_SLOT');
  }
});
test('negative: backlink non-standard text, wrong position and existing target link are rejected', () => {
  for (const badInsert of ['not-a-link', 'marginnote4app://note/other-note', 'marginnote4app://note/' + BACKLINK_ID]) {
    const f = makeFixture();
    const receipt = f.send({jobId:'kbrev_bltext', rpcId:'rpc-bltext', mutateJob: job => { job.backlinks[0].insertText = badInsert; }});
    rejectedNoWrite(f, receipt, 'KB_REVISE_BACKLINK_INVALID');
  }
  {
    const f = makeFixture();
    const receipt = f.send({jobId:'kbrev_blpos', rpcId:'rpc-blpos', mutateJob: job => {
      job.backlinks[0].toIndex = 12;
      job.backlinks[0].expectedFinalFingerprint = hash('unused');
    }});
    rejectedNoWrite(f, receipt, 'KB_REVISE_BACKLINK_POSITION_MISMATCH');
  }
  {
    const f = makeFixture();
    const receipt = f.send({jobId:'kbrev_blrange', rpcId:'rpc-blrange', mutateJob: job => { job.backlinks[0].toIndex = 14; }});
    rejectedNoWrite(f, receipt, 'KB_REVISE_BACKLINK_INVALID');
  }
  for (const kind of ['standalone', 'inline']) {
    const f = makeFixture({backlinkExistingTarget:kind});
    const receipt = f.send({jobId:'kbrev_bldup', rpcId:'rpc-bldup'});
    rejectedNoWrite(f, receipt, 'KB_REVISE_BACKLINK_DUPLICATE_TARGET');
  }
});
test('negative: trusted approval hook rejects self-consistent but unapproved markdown change', () => {
  const f = makeFixture();
  const receipt = f.send({jobId:'kbrev_appr', rpcId:'rpc-appr',
    mutateJob: job => { job.target.appendMarkdown[0].text = '未经批准的新增段落'; },
    approvalMutate: approval => { approval.semanticPlanSha256 = f.job.semanticPlanSha256; }});
  rejectedNoWrite(f, receipt, 'KB_REVISE_APPROVAL_MISMATCH');
  const g = makeFixture();
  const missing = g.send({jobId:'kbrev_appr_missing', rpcId:'rpc-appr-missing', approval:null});
  rejectedNoWrite(g, missing, 'KB_REVISE_APPROVAL_MISMATCH');
  const h = makeFixture();
  const parentMismatch = h.send({jobId:'kbrev_appr_parent', rpcId:'rpc-appr-parent',
    approvalMutate: approval => { approval.expectedParentNoteId = 'other-parent'; }});
  rejectedNoWrite(h, parentMismatch, 'KB_REVISE_APPROVAL_MISMATCH');
});
test('negative: new jobId replay, same jobId different body and other control identity are rejected', () => {
  const f = makeFixture();
  const first = f.send({jobId:'kbrev_first', rpcId:'rpc-first'});
  assert.equal(first.status, 'completed');
  const journalBefore = structuredClone(f.journal);
  const second = f.send({jobId:'kbrev_second', rpcId:'rpc-second'});
  assert.equal(second.status, 'rejected');
  assert.equal(second.errorCode, 'KB_REVISE_DUPLICATE_PLAN');
  assert.equal(second.semanticPlanSha256, f.job.semanticPlanSha256);
  assert.notEqual(second.payloadSha256, first.payloadSha256);
  assert.deepEqual(f.journal, journalBefore);
  const third = f.send({jobId:'kbrev_first', rpcId:'rpc-third', mutateJob: job => {
    job.target.appendMarkdown[1].text = '同号异体';
  }});
  assert.equal(third.status, 'rejected');
  assert.equal(third.errorCode, 'KB_REVISE_DUPLICATE_JOB');
  assert.deepEqual(f.journal, journalBefore);
  const otherTask = f.send({jobId:'kbrev_task_b', rpcId:'rpc-task-b', mutateJob: job => {
    job.target.appendMarkdown[0].text = '同一控制卡的另一项任务';
  }});
  assert.notEqual(otherTask.errorCode, 'KB_REVISE_DUPLICATE_PLAN');
  assert.equal(otherTask.status, 'rejected');
  assert.equal(otherTask.errorCode, 'KB_REVISE_TARGET_STATE_MISMATCH');
  assert.deepEqual(f.journal, journalBefore);
  const g = makeFixture();
  const mismatch = g.send({jobId:'kbrev_control', rpcId:'rpc-control', mutateJob: job => {
    job.controlNoteId = 'other-control';
  }});
  rejectedNoWrite(g, mismatch, 'KB_REVISE_IDENTITY_MISMATCH');
  // Cross-control status query on an existing durable journal must quarantine.
  const h = makeFixture();
  assert.equal(h.send({jobId:'kbrev_owned', rpcId:'rpc-owned'}).status, 'completed');
  const direct = Reviser.run({action:'reviseProofCardStatus', jobId:'kbrev_owned', rpcId:'rpc-cross', schemaVersion:'1'},
    {context:h.base.context, anchorId:'other-control', rpcId:'rpc-cross', deps:h.deps, assertControl:()=>({}),
      assertContext:()=>{}, getTarget:()=>null, save:()=>true}, () => true);
  assert.equal(direct.status, 'quarantined_inconsistent');
  assert.equal(direct.errorCode, 'KB_REVISE_IDENTITY_MISMATCH');
});
test('negative: protocol tampering (payload hash, expiry, chunks, semantic digest) is rejected with zero writes', () => {
  {
    const f = makeFixture();
    const receipt = f.send({jobId:'kbrev_hash', rpcId:'rpc-hash', mutateMeta: meta => { meta.payloadSha256 = 'a'.repeat(64); }});
    rejectedNoWrite(f, receipt, 'KB_REVISE_PAYLOAD_SHA256');
  }
  {
    const f = makeFixture();
    const receipt = f.send({jobId:'kbrev_exp', rpcId:'rpc-exp', expiresAt:'2000-01-01T00:00:00.000Z'});
    rejectedNoWrite(f, receipt, 'KB_REVISE_EXPIRED');
  }
  {
    const f = makeFixture();
    const receipt = f.send({jobId:'kbrev_chunks', rpcId:'rpc-chunks', chunkCount:3});
    rejectedNoWrite(f, receipt, 'KB_REVISE_CHUNK_COUNT');
  }
  {
    const f = makeFixture();
    const receipt = f.send({jobId:'kbrev_sem', rpcId:'rpc-sem', semanticPlanAfter:'b'.repeat(64)});
    rejectedNoWrite(f, receipt, 'KB_REVISE_SEMANTIC_SHA256');
  }
  {
    const f = makeFixture();
    const receipt = f.send({jobId:'kbrev_finalfp', rpcId:'rpc-finalfp', mutateJob: job => {
      job.target.expectedFinalFingerprint = hash('wrong-final');
    }});
    rejectedNoWrite(f, receipt, 'KB_REVISE_TARGET_FINAL_FINGERPRINT_MISMATCH');
  }
});
test('negative: main card refresh then backlink parent swap is stopped inside the backlink group', () => {
  const f = makeFixture();
  f.onBatchGroup = index => {
    if (index === 1) f.notes[BACKLINK_ID].parentNote = {noteId:'swapped-parent'};
  };
  const receipt = f.send({jobId:'kbrev_backparent', rpcId:'rpc-backparent'});
  assert.deepEqual([receipt.status, receipt.ok, receipt.targetNoteId, receipt.phase1Digest],
    ['partial_failed', false, TARGET_ID, f.job.phase1Digest]);
  assert.equal(receipt.errorCode, 'KB_REVISE_BACKLINK_INVALID');
  assert.equal(f.notes[TARGET_ID].appendCalls, 44);
  assert.equal(f.notes[TARGET_ID].comments.length, 111);
  assert.equal(f.notes[BACKLINK_ID].appendCalls, 0);
  assert.equal(f.notes[BACKLINK_ID].comments.length, 13);
  assert.equal(f.saves, 1);
  assert.equal(f.refreshes, 1);
  const job = f.journalState('kbrev_backparent');
  assert.equal(job.status, 'partial_failed');
  assert.equal(job.target.stage, 'verified');
  assert.equal(job.backlinks[0].stage, 'failed');
  assert.equal(job.backlinks[0].observedSlotCount, 13);
  assert.equal(f.registryState().entries[f.regKey(f.job.semanticPlanSha256)].status, 'partial_failed');
});
test('negative: first removal altering a sibling collapse state stops before the second removal', () => {
  const f = makeFixture({twoRemovals:true});
  f.faults.removeTogglesSibling = true;
  const receipt = f.send({jobId:'kbrev_remove', rpcId:'rpc-remove'});
  assert.equal(receipt.status, 'partial_failed');
  assert.equal(receipt.ok, false);
  assert.equal(receipt.errorCode, 'KB_REVISE_REMOVE_UNVERIFIED');
  assert.equal(f.notes[TARGET_ID].removeCalls, 1);
  assert.equal(f.notes[TARGET_ID].comments.length, 111);
  assert.equal(f.notes[TARGET_ID].appendCalls, 44);
  assert.equal(f.saves, 0);
  assert.equal(f.refreshes, 0);
  assert.equal(f.notes[BACKLINK_ID].appendCalls, 0);
  const job = f.journalState('kbrev_remove');
  assert.equal(job.status, 'partial_failed');
  assert.equal(job.target.stage, 'failed');
  assert.equal(job.target.observedSlotCount, 111);
  assert.equal(job.target.observedContentSha256, fingerprint(f.notes[TARGET_ID].comments));
});
test('negative: write faults record observed state, stop further writes and never auto-rollback', () => {
  {
    const f = makeFixture();
    f.faults.appendFailAt = 20;
    const receipt = f.send({jobId:'kbrev_fault20', rpcId:'rpc-fault20'});
    assert.equal(receipt.status, 'partial_failed');
    assert.equal(receipt.ok, false);
    assert.equal(receipt.errorCode, 'KB_REVISE_NATIVE_FAILED');
    assert.deepEqual([f.notes[TARGET_ID].comments.length, f.notes[TARGET_ID].sortCalls, f.notes[TARGET_ID].removeCalls],
      [67 + 19, 0, 0]);
    assert.deepEqual([f.faults.saveFail, f.saves, f.refreshes, f.notes[BACKLINK_ID].appendCalls], [undefined, 0, 0, 0]);
    const job = f.journalState('kbrev_fault20');
    assert.equal(job.status, 'partial_failed');
    assert.equal(job.target.stage, 'failed');
    assert.equal(job.target.observedSlotCount, 86);
    assert.equal(job.target.observedContentSha256, fingerprint(f.notes[TARGET_ID].comments));
    assert.equal(typeof job.target.observedRevision, 'string');
    assert.equal(f.registryState().entries[f.regKey(f.job.semanticPlanSha256)].status, 'partial_failed');
    const replay = f.send({jobId:'kbrev_fault20_replay', rpcId:'rpc-fault20-replay'});
    assert.equal(replay.status, 'rejected');
    assert.equal(replay.errorCode, 'KB_REVISE_DUPLICATE_PLAN');
  }
  {
    const f = makeFixture();
    f.faults.sortScramble = true;
    const receipt = f.send({jobId:'kbrev_fault_sort', rpcId:'rpc-fault-sort'});
    assert.equal(receipt.status, 'partial_failed');
    assert.equal(receipt.errorCode, 'KB_REVISE_ORDER_UNVERIFIED');
    assert.equal(f.notes[TARGET_ID].appendCalls, 44);
    assert.equal(f.notes[TARGET_ID].sortCalls, 1);
    assert.equal(f.notes[TARGET_ID].removeCalls, 0);
    assert.equal(f.saves, 0);
    assert.equal(f.refreshes, 0);
    assert.equal(f.notes[BACKLINK_ID].appendCalls, 0);
    assert.equal(f.journalState('kbrev_fault_sort').target.observedSlotCount, 112);
  }
  {
    const f = makeFixture();
    f.faults.saveFail = true;
    const receipt = f.send({jobId:'kbrev_fault_save', rpcId:'rpc-fault-save'});
    assert.equal(receipt.status, 'partial_failed');
    assert.equal(receipt.errorCode, 'KB_REVISE_SAVE_FAILED');
    assert.equal(f.notes[TARGET_ID].comments.length, 111);
    assert.equal(f.saves, 1);
    assert.equal(f.refreshes, 0);
    assert.equal(f.notes[BACKLINK_ID].appendCalls, 0);
    const job = f.journalState('kbrev_fault_save');
    assert.equal(job.status, 'partial_failed');
    assert.equal(job.target.stage, 'failed');
    assert.equal(job.target.observedSlotCount, 111);
    assert.equal(job.target.observedContentSha256, f.job.target.expectedFinalFingerprint);
    assert.equal(f.registryState().entries[f.regKey(f.job.semanticPlanSha256)].status, 'partial_failed');
  }
});
test('negative: running receipt state rejects canReplay and bridge reentry writes nothing', () => {
  const f = makeFixture();
  const payloadHash = hash('payload');
  const message = 'mnknowledgebase?action=reviseProofCardBatch&jobId=kbrev_run&rpcId=rpc-run&schemaVersion=1&chunkCount=2&payloadSha256=' + payloadHash;
  const request = {message, rpcId:'rpc-run', params:{action:'reviseProofCardBatch'}, context:{studySetId:BOOK}, terminal:false};
  const previous = {rpcId:'rpc-run', requestMessage:message, action:'reviseProofCardBatch',
    anchorNoteId:CONTROL_ID, studySetId:BOOK, state:'running'};
  assert.equal(Results.canReplay(request, CONTROL_ID, previous), false);
  assert.equal(Results.canReplay(request, CONTROL_ID, {...previous, state:'completed'}), true);
  const envFile = f.deps.receiptPath(f.base.context, 'rpc-run');
  f.journal.set(envFile, structuredClone(previous));
  f.base.values.bridgeRpcId = 'rpc-run';
  f.base.values.bridgeRpcPending = '1';
  f.base.values.bridgeRpcMessage = message;
  assert.equal(bridge.runCardCommandForNote({}, bridge.COMMAND_ID, CONTROL_ID, f.deps), false);
  assert.equal(f.journal.get(envFile).state, 'running');
  assert.equal(f.journal.size, 1);
  assert.equal(f.notes[TARGET_ID].appendCalls, 0);
});
test('negative: registry written before job journal blocks new jobId and status query returns quarantined_inconsistent', () => {
  const f = makeFixture();
  const originalWrite = f.deps.writeReceipt;
  f.deps.writeReceipt = (path, data) => {
    if (path === f.jobPath('kbrev_crash')) return false;
    return originalWrite(path, data);
  };
  const crashed = f.send({jobId:'kbrev_crash', rpcId:'rpc-crash'});
  assert.equal(crashed.status, 'quarantined_inconsistent');
  assert.equal(crashed.errorCode, 'KB_REVISE_JOB_WRITE_UNVERIFIED');
  assert.equal(f.journalState('kbrev_crash'), null);
  const registry = f.registryState();
  assert.equal(registry.entries[f.regKey(f.job.semanticPlanSha256)].jobId, 'kbrev_crash');
  assert.equal(registry.entries[f.regKey(f.job.semanticPlanSha256)].status, 'running');
  assert.equal(f.notes[TARGET_ID].appendCalls, 0);
  f.deps.writeReceipt = originalWrite;
  const replay = f.send({jobId:'kbrev_newid', rpcId:'rpc-newid'});
  assert.equal(replay.status, 'rejected');
  assert.equal(replay.errorCode, 'KB_REVISE_DUPLICATE_PLAN');
  assert.equal(f.notes[TARGET_ID].appendCalls, 0);
  const status = f.query('kbrev_crash', {rpcId:'rpc-q-crash'});
  assert.equal(status.status, 'quarantined_inconsistent');
  assert.equal(status.errorCode, 'KB_REVISE_REGISTRY_JOB_INCONSISTENT');
  assert.equal(status.ok, false);
  const notFound = f.query('kbrev_never', {rpcId:'rpc-q-never'});
  assert.deepEqual([notFound.status, notFound.ok, notFound.targetNoteId ?? null], ['not_found', false, null]);
});
test('resume: controlled recovery after first-write crash succeeds and preserves priorJobIds history', () => {
  const f = makeFixture();
  // Case 1: crash after job journal running write, before any card write.
  {
    const priorJobId = 'kbrev_prior', priorRpc = 'rpc-prior';
    const priorJob = {schemaVersion:1, action:'reviseProofCardBatch', jobId:priorJobId, executeRpcId:priorRpc,
      databaseId:DB, studySetId:BOOK, controlNoteId:CONTROL_ID, payloadSha256:'a'.repeat(64),
      semanticPlanSha256:f.job.semanticPlanSha256, status:'running', ok:false,
      target:{noteId:TARGET_ID, stage:'not_executed'}, backlinks:[{noteId:BACKLINK_ID, stage:'not_executed'}],
      timingMs:{precheck:0, targetAppend:0, targetSort:0, targetRemove:0, targetSave:0, targetVerify:0, backlinks:0, total:0}};
    const key = f.regKey(f.job.semanticPlanSha256);
    f.journal.set(f.registryPath, {schemaVersion:1, entries:{[key]:{jobId:priorJobId, executeRpcId:priorRpc,
      status:'running', semanticPlanSha256:f.job.semanticPlanSha256, databaseId:DB, studySetId:BOOK, targetNoteId:TARGET_ID}}});
    f.journal.set(f.jobPath(priorJobId), priorJob);
    const receipt = f.send({jobId:'kbrev_resume1', rpcId:'rpc-resume1', mutateJob: job => {
      job.resumeFrom = {priorJobId, priorExecuteRpcId:priorRpc, priorJournalSha256:hash(Rules.canonicalJson(priorJob)),
        skipCompletedTarget:false};
    }});
    assert.equal(receipt.state, 'completed', receipt.error);
    assert.deepEqual([receipt.ok, receipt.status], [true, 'completed']);
    const registry = f.registryState();
    const entry = registry.entries[key];
    assert.deepEqual([entry.jobId, entry.executeRpcId, entry.status, entry.priorJobIds],
      ['kbrev_resume1', 'rpc-resume1', 'completed', [priorJobId]]);
    assert.deepEqual([f.journalState('kbrev_resume1').status, f.notes[TARGET_ID].comments.length,
      f.notes[BACKLINK_ID].comments.length], ['completed', 111, 14]);
  }
  // Case 2: crash after registry write and before the job journal write (registry only).
  {
    const g = makeFixture();
    const priorJobId = 'kbrev_regonly', priorRpc = 'rpc-regonly';
    const key = g.regKey(g.job.semanticPlanSha256);
    g.journal.set(g.registryPath, {schemaVersion:1, entries:{[key]:{jobId:priorJobId, executeRpcId:priorRpc,
      status:'running', semanticPlanSha256:g.job.semanticPlanSha256, databaseId:DB, studySetId:BOOK, targetNoteId:TARGET_ID}}});
    const receipt = g.send({jobId:'kbrev_resume2', rpcId:'rpc-resume2', mutateJob: job => {
      job.resumeFrom = {priorJobId, priorExecuteRpcId:priorRpc, priorJournalSha256:null, skipCompletedTarget:false};
    }});
    assert.equal(receipt.state, 'completed', receipt.error);
    assert.deepEqual(g.registryState().entries[key].priorJobIds, [priorJobId]);
    assert.equal(g.notes[TARGET_ID].comments.length, 111);
  }
});
test('resume: target_verified crash recovers by touching only the backlink (zero target writes)', () => {
  const f = makeFixture();
  f.faults.backlinkAppendFail = true;
  const first = f.send({jobId:'kbrev_prior2', rpcId:'rpc-prior2'});
  assert.equal(first.status, 'partial_failed');
  assert.equal(f.journalState('kbrev_prior2').target.stage, 'verified');
  assert.equal(f.notes[TARGET_ID].comments.length, 111);
  assert.equal(f.notes[BACKLINK_ID].comments.length, 13);
  assert.equal(f.notes[BACKLINK_ID].appendCalls, 1);
  const targetCalls = {append:f.notes[TARGET_ID].appendCalls, sort:f.notes[TARGET_ID].sortCalls,
    remove:f.notes[TARGET_ID].removeCalls, width:f.notes[TARGET_ID].widthCalls, group:f.groupCalls};
  delete f.faults.backlinkAppendFail;
  const priorJob = f.journalState('kbrev_prior2');
  const receipt = f.send({jobId:'kbrev_resume3', rpcId:'rpc-resume3', mutateJob: job => {
    job.resumeFrom = {priorJobId:'kbrev_prior2', priorExecuteRpcId:'rpc-prior2',
      priorJournalSha256:hash(Rules.canonicalJson(priorJob)), skipCompletedTarget:true};
  }});
  assert.equal(receipt.state, 'completed', receipt.error);
  assert.deepEqual([receipt.ok, receipt.target.stage, receipt.target.skipped], [true, 'verified', true]);
  assert.deepEqual([f.notes[TARGET_ID].appendCalls, f.notes[TARGET_ID].sortCalls, f.notes[TARGET_ID].removeCalls,
    f.notes[TARGET_ID].widthCalls, f.groupCalls], [targetCalls.append, targetCalls.sort, targetCalls.remove,
    targetCalls.width, targetCalls.group + 1]);
  assert.deepEqual([f.notes[TARGET_ID].comments.length, f.notes[BACKLINK_ID].comments.length,
    f.notes[BACKLINK_ID].appendCalls], [111, 14, 2]);
  const job = f.journalState('kbrev_resume3');
  assert.deepEqual([job.status, job.target.skipped,
    f.registryState().entries[f.regKey(f.job.semanticPlanSha256)].priorJobIds[0]],
    ['completed', true, 'kbrev_prior2']);
});
test('terminal state is decoupled from publish failure and stays queryable after staging expiry or clear', () => {
  const f = makeFixture();
  f.faults.publishThrow = 'bridgeRpcResultId';
  const receipt = f.send({jobId:'kbrev_pub', rpcId:'rpc-pub'});
  assert.deepEqual([receipt, f.base.values.bridgeRpcPending], [null, '1']);
  const pubJob = f.journalState('kbrev_pub');
  assert.deepEqual([pubJob.status, pubJob.ok, pubJob.targetNoteId, pubJob.phase1Digest],
    ['completed', true, TARGET_ID, f.job.phase1Digest]);
  assert.equal(f.registryState().entries[f.regKey(f.job.semanticPlanSha256)].status, 'completed');
  const envReceipt = f.journal.get('rpc:rpc-pub');
  assert.deepEqual([envReceipt.state, envReceipt.status], ['completed', 'completed']);
  delete f.faults.publishThrow;
  f.base.values.bridgeRpcPending = undefined;
  const journalBefore = structuredClone(f.journal);
  const cleared = f.query('kbrev_pub', {rpcId:'rpc-query-clear', clearStaging:true});
  assert.deepEqual([cleared.state, cleared.ok, cleared.status, cleared.action, cleared.rpcId, cleared.queryRpcId,
    cleared.executeRpcId, cleared.target.stage, cleared.backlinks[0].stage, cleared.targetNoteId, cleared.phase1Digest],
    ['completed', true, 'completed', 'reviseProofCardStatus', 'rpc-query-clear', 'rpc-query-clear', 'rpc-pub', 'verified', 'verified',
      TARGET_ID, f.job.phase1Digest]);
  assert.equal(cleared.payloadSha256, f.lastMeta.payloadSha256);
  assert.equal(cleared.semanticPlanSha256, f.job.semanticPlanSha256);
  assert.deepEqual(f.journalState('kbrev_pub'), journalBefore.get(f.jobPath('kbrev_pub')));
  // Restore expired staging chunks/meta; status query still ignores chunk/meta validity.
  f.base.values.kbReviseMeta = json({...f.lastMeta, expiresAt:'2000-01-01T00:00:00.000Z'});
  f.base.values.kbReviseChunk_000 = 'expired-chunk';
  const expired = f.query('kbrev_pub', {rpcId:'rpc-query-expired'});
  assert.deepEqual([expired.status, expired.ok, expired.executeRpcId, expired.targetNoteId, expired.phase1Digest],
    ['completed', true, 'rpc-pub', TARGET_ID, f.job.phase1Digest]);
  const legacyJob = f.journalState('kbrev_pub'); delete legacyJob.targetNoteId; delete legacyJob.phase1Digest;
  f.journal.set(f.jobPath('kbrev_pub'), legacyJob);
  const legacy = f.query('kbrev_pub', {rpcId:'rpc-query-legacy'});
  assert.deepEqual([legacy.status, legacy.ok, legacy.targetNoteId, legacy.phase1Digest], ['completed', true, TARGET_ID, null]);
});
function failedBacklinkFixture(jobId, rpcId) {
  const f = makeFixture();
  f.faults.backlinkAppendFail = true;
  const failed = f.send({jobId, rpcId});
  assert.deepEqual([failed.status, failed.ok, failed.targetNoteId, failed.phase1Digest], ['partial_failed', false, TARGET_ID, f.job.phase1Digest]);
  assert.deepEqual([f.notes[TARGET_ID].comments.length, f.notes[BACKLINK_ID].comments.length], [111, 13]);
  const journal = f.journalState(jobId);
  assert.deepEqual([journal.status, journal.targetNoteId, journal.phase1Digest], ['partial_failed', TARGET_ID, f.job.phase1Digest]);
  const queried = f.query(jobId, {rpcId:rpcId + '-status'});
  assert.deepEqual([queried.status, queried.ok, queried.targetNoteId, queried.phase1Digest], ['partial_failed', false, TARGET_ID, f.job.phase1Digest]);
  delete f.faults.backlinkAppendFail;
  return f;
}
test('resume regression: same-text LinkNote source swap or token drift rejects skip-target with zero backlink writes', () => {
  {
    const f = failedBacklinkFixture('kbrev_r1_prior', 'rpc-r1-prior');
    const priorJob = f.journalState('kbrev_r1_prior');
    assert.equal(priorJob.target.stage, 'verified');
    assert.equal(priorJob.target.verifiedTokensDigest.length, 64);
    f.notes[TARGET_ID].comments[0].noteid = 'cccccccc-9999-4000-8000-000000000999';
    const calls = {append:f.notes[TARGET_ID].appendCalls, sort:f.notes[TARGET_ID].sortCalls, remove:f.notes[TARGET_ID].removeCalls,
      width:f.notes[TARGET_ID].widthCalls, blAppend:f.notes[BACKLINK_ID].appendCalls, blCount:f.notes[BACKLINK_ID].comments.length, groups:f.groupCalls};
    const journalBefore = structuredClone(f.journal);
    const receipt = f.send({jobId:'kbrev_r1_resume', rpcId:'rpc-r1-resume', mutateJob: job => {
      job.resumeFrom = {priorJobId:'kbrev_r1_prior', priorExecuteRpcId:'rpc-r1-prior', priorJournalSha256:hash(Rules.canonicalJson(priorJob)), skipCompletedTarget:true};
    }});
    assert.equal(receipt.status, 'rejected');
    assert.equal(receipt.ok, false);
    assert.equal(receipt.errorCode, 'KB_REVISE_LINK_SOURCE_MISMATCH');
    assert.equal(f.notes[TARGET_ID].appendCalls, calls.append);
    assert.equal(f.notes[TARGET_ID].sortCalls, calls.sort);
    assert.equal(f.notes[TARGET_ID].removeCalls, calls.remove);
    assert.equal(f.notes[TARGET_ID].widthCalls, calls.width);
    assert.equal(f.notes[BACKLINK_ID].appendCalls, calls.blAppend);
    assert.equal(f.notes[BACKLINK_ID].comments.length, calls.blCount);
    assert.equal(f.groupCalls, calls.groups);
    assert.deepEqual(f.journal, journalBefore);
  }
  {
    const g = failedBacklinkFixture('kbrev_r1_digest', 'rpc-r1-digest');
    const priorJob = g.journalState('kbrev_r1_digest');
    g.notes[TARGET_ID].comments[19].noteid = 'cccccccc-9999-4000-8000-000000001999';
    const receipt = g.send({jobId:'kbrev_r1_digest_resume', rpcId:'rpc-r1-digest-resume', mutateJob: job => {
      job.resumeFrom = {priorJobId:'kbrev_r1_digest', priorExecuteRpcId:'rpc-r1-digest', priorJournalSha256:hash(Rules.canonicalJson(priorJob)), skipCompletedTarget:true};
    }});
    assert.equal(receipt.status, 'rejected');
    assert.equal(receipt.ok, false);
    assert.equal(receipt.errorCode, 'KB_REVISE_TARGET_VERIFY_FAILED');
    assert.equal(g.notes[BACKLINK_ID].appendCalls, 1);
    assert.equal(g.notes[BACKLINK_ID].comments.length, 13);
  }
});
test('regression: final registry write failure reports quarantined_inconsistent and preserves the completed job record', () => {
  const f = makeFixture();
  const key = f.regKey(f.job.semanticPlanSha256);
  const originalWrite = f.deps.writeReceipt;
  let failed = false;
  f.deps.writeReceipt = (path, data) => {
    if (path === f.registryPath && data?.entries?.[key]?.status === 'completed') { failed = true; return false; }
    return originalWrite(path, data);
  };
  const receipt = f.send({jobId:'kbrev_regfail', rpcId:'rpc-regfail'});
  assert.equal(failed, true);
  assert.equal(receipt.ok, false);
  assert.equal(receipt.status, 'quarantined_inconsistent');
  assert.equal(receipt.state, 'error');
  assert.equal(receipt.errorCode, 'KB_REVISE_REGISTRY_WRITE_UNVERIFIED');
  assert.equal(f.notes[TARGET_ID].appendCalls, 44);
  assert.equal(f.notes[TARGET_ID].sortCalls, 1);
  assert.equal(f.notes[TARGET_ID].removeCalls, 1);
  assert.equal(f.notes[TARGET_ID].widthCalls, 1);
  assert.equal(f.notes[TARGET_ID].comments.length, 111);
  assert.equal(f.notes[BACKLINK_ID].appendCalls, 1);
  assert.equal(f.notes[BACKLINK_ID].comments.length, 14);
  const job = f.journalState('kbrev_regfail');
  assert.equal(job.status, 'completed');
  assert.equal(job.ok, true);
  assert.equal(job.target.stage, 'verified');
  assert.equal(job.backlinks[0].stage, 'verified');
  assert.equal(f.registryState().entries[key].status, 'running');
  const status = f.query('kbrev_regfail', {rpcId:'rpc-q-regfail'});
  assert.equal(status.ok, false);
  assert.equal(status.status, 'quarantined_inconsistent');
  assert.equal(status.errorCode, 'KB_REVISE_REGISTRY_JOB_INCONSISTENT');
  assert.equal(f.notes[TARGET_ID].appendCalls, 44);
  assert.equal(f.notes[BACKLINK_ID].appendCalls, 1);
});
test('regression: second backlink half-write keeps checkpoint recovery and rejects unproven skip', () => {
  const f = failedBacklinkFixture('kbrev_c1', 'rpc-c1');
  const key = f.regKey(f.job.semanticPlanSha256);
  const checkpoint = f.registryState().entries[key].lastVerifiedCheckpoint;
  assert.equal(checkpoint.jobId, 'kbrev_c1');
  assert.equal(checkpoint.executeRpcId, 'rpc-c1');
  assert.equal(checkpoint.targetStage, 'verified');
  assert.equal(checkpoint.targetVerifiedTokensDigest, f.journalState('kbrev_c1').target.verifiedTokensDigest);
  assert.deepEqual(checkpoint.verifiedBacklinkNoteIds, []);
  const targetCalls = {append:f.notes[TARGET_ID].appendCalls, sort:f.notes[TARGET_ID].sortCalls, remove:f.notes[TARGET_ID].removeCalls, width:f.notes[TARGET_ID].widthCalls};
  const priorJob = f.journalState('kbrev_c1');
  const originalWrite = f.deps.writeReceipt;
  f.deps.writeReceipt = (path, data) => path === f.jobPath('kbrev_c2') ? false : originalWrite(path, data);
  const isolated = f.send({jobId:'kbrev_c2', rpcId:'rpc-c2', mutateJob: job => {
    job.resumeFrom = {priorJobId:'kbrev_c1', priorExecuteRpcId:'rpc-c1', priorJournalSha256:hash(Rules.canonicalJson(priorJob)), skipCompletedTarget:true};
  }});
  assert.equal(isolated.ok, false);
  assert.equal(isolated.status, 'quarantined_inconsistent');
  assert.equal(isolated.errorCode, 'KB_REVISE_JOB_WRITE_UNVERIFIED');
  assert.equal(f.journalState('kbrev_c2'), null);
  const isolatedEntry = f.registryState().entries[key];
  assert.equal(isolatedEntry.jobId, 'kbrev_c2');
  assert.equal(isolatedEntry.executeRpcId, 'rpc-c2');
  assert.equal(isolatedEntry.status, 'running');
  assert.equal(isolatedEntry.lastVerifiedCheckpoint.jobId, 'kbrev_c1');
  assert.equal(f.notes[TARGET_ID].appendCalls, targetCalls.append);
  assert.equal(f.notes[TARGET_ID].sortCalls, targetCalls.sort);
  assert.equal(f.notes[TARGET_ID].removeCalls, targetCalls.remove);
  assert.equal(f.notes[TARGET_ID].widthCalls, targetCalls.width);
  assert.equal(f.notes[BACKLINK_ID].comments.length, 13);
  f.deps.writeReceipt = originalWrite;
  {
    const g = makeFixture();
    g.journal.set(g.registryPath, {schemaVersion:1, entries:{[g.regKey(g.job.semanticPlanSha256)]:{jobId:'kbrev_orphan',
      executeRpcId:'rpc-orphan', status:'running', semanticPlanSha256:g.job.semanticPlanSha256, databaseId:DB, studySetId:BOOK, targetNoteId:TARGET_ID}}});
    const rejected = g.send({jobId:'kbrev_c_orphan', rpcId:'rpc-c-orphan', mutateJob: job => {
      job.resumeFrom = {priorJobId:'kbrev_orphan', priorExecuteRpcId:'rpc-orphan', priorJournalSha256:null, skipCompletedTarget:true};
    }});
    assert.equal(rejected.status, 'rejected');
    assert.equal(rejected.ok, false);
    assert.equal(rejected.errorCode, 'KB_REVISE_RESUME_INVALID');
    assert.equal(g.notes[TARGET_ID].appendCalls, 0);
    assert.equal(g.notes[BACKLINK_ID].appendCalls, 0);
    assert.equal(g.journalState('kbrev_c_orphan'), null);
  }
  const groupsBefore = f.groupCalls;
  const receipt = f.send({jobId:'kbrev_c3', rpcId:'rpc-c3', mutateJob: job => {
    job.resumeFrom = {priorJobId:'kbrev_c2', priorExecuteRpcId:'rpc-c2', priorJournalSha256:null, skipCompletedTarget:true};
  }});
  assert.equal(receipt.state, 'completed', receipt.error);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.status, 'completed');
  assert.equal(receipt.target.stage, 'verified');
  assert.equal(receipt.target.skipped, true);
  assert.equal(f.notes[TARGET_ID].appendCalls, targetCalls.append);
  assert.equal(f.notes[TARGET_ID].sortCalls, targetCalls.sort);
  assert.equal(f.notes[TARGET_ID].removeCalls, targetCalls.remove);
  assert.equal(f.notes[TARGET_ID].widthCalls, targetCalls.width);
  assert.equal(f.notes[TARGET_ID].comments.length, 111);
  assert.equal(f.notes[BACKLINK_ID].appendCalls, 2);
  assert.equal(f.notes[BACKLINK_ID].comments.length, 14);
  assert.equal(f.groupCalls, groupsBefore + 1);
  const finalJob = f.journalState('kbrev_c3');
  assert.equal(finalJob.status, 'completed');
  assert.equal(finalJob.target.stage, 'verified');
  assert.equal(finalJob.target.skipped, true);
  const finalEntry = f.registryState().entries[key];
  assert.equal(finalEntry.status, 'completed');
  assert.equal(finalEntry.jobId, 'kbrev_c3');
  assert.deepEqual(finalEntry.priorJobIds, ['kbrev_c1', 'kbrev_c2']);
  assert.deepEqual(finalEntry.lastVerifiedCheckpoint.verifiedBacklinkNoteIds, [BACKLINK_ID]);
  assert.equal(finalEntry.lastVerifiedCheckpoint.jobId, 'kbrev_c3');
});
test('regression: final refresh failure with backlink stays completed and warns', () => {
  const f = makeFixture(); f.faults.refreshFailAt = 2;
  const receipt = f.send({jobId:'kbrev_rf_bl', rpcId:'rpc-rf-bl'});
  assert.equal(f.refreshes, 2);
  assert.equal(f.notes[BACKLINK_ID].comments.length, 14);
  completedWithRefreshWarning(f, receipt, 'kbrev_rf_bl', 'rpc-q-rf-bl');
});
test('regression: final refresh failure without backlink stays completed and warns', () => {
  const f = makeFixture(); f.faults.refreshFailAt = 1;
  const receipt = f.send({jobId:'kbrev_rf_nobl', rpcId:'rpc-rf-nobl', mutateJob: job => {job.backlinks = [];}});
  assert.equal(f.refreshes, 1);
  assert.equal(f.notes[BACKLINK_ID].appendCalls, 0);
  completedWithRefreshWarning(f, receipt, 'kbrev_rf_nobl', 'rpc-q-rf-nobl');
});
test('regression: intermediate refresh failure still stops backlink writes', () => {
  const f = makeFixture(); f.faults.refreshFailAt = 1;
  const receipt = f.send({jobId:'kbrev_rf_mid', rpcId:'rpc-rf-mid'});
  assert.equal(f.refreshes, 1);
  assert.deepEqual([receipt.ok, receipt.status, receipt.errorCode, receipt.refreshWarning],
    [false, 'partial_failed', 'KB_REVISE_NATIVE_FAILED', undefined]);
  assert.equal(f.notes[TARGET_ID].comments.length, 111);
  assert.deepEqual([f.notes[BACKLINK_ID].appendCalls, f.notes[BACKLINK_ID].comments.length], [0, 13]);
  assert.equal(f.journalState('kbrev_rf_mid').target.stage, 'verified');
  assert.equal(f.registryState().entries[f.regKey(f.job.semanticPlanSha256)].status, 'partial_failed');
});
test('regression: NSJSONSerialization lexicographic key reorder completes target 67->111 and backlink 13->14', () => {
  const f = lexicographicDisk(makeFixture());
  const receipt = f.send({jobId:'kbrev_nsjson', rpcId:'rpc-nsjson'});
  assert.equal(receipt.state, 'completed', receipt.error);
  assert.notEqual(receipt.errorCode, 'KB_REVISE_REGISTRY_WRITE_UNVERIFIED');
  assert.deepEqual([receipt.status, receipt.ok, receipt.target.slotCount, receipt.backlinks[0].slotCount],
    ['completed', true, 111, 14]);
  assert.deepEqual([f.notes[TARGET_ID].comments.length, f.notes[BACKLINK_ID].comments.length], [111, 14]);
  const entry = f.registryState().entries[f.regKey(f.job.semanticPlanSha256)];
  assert.equal(entry.status, 'completed');
  assert.deepEqual(Object.keys(entry.lastVerifiedCheckpoint), Object.keys(entry.lastVerifiedCheckpoint).sort());
  assert.equal(Object.keys(entry.lastVerifiedCheckpoint)[0], 'executeRpcId');
});
test('regression: NSJSONSerialization reorder still validates resume priorJournalSha256 via canonicalJson', () => {
  const f = lexicographicDisk(makeFixture());
  f.faults.backlinkAppendFail = true;
  const first = f.send({jobId:'kbrev_nsjson_prior', rpcId:'rpc-nsjson-prior'});
  assert.equal(first.status, 'partial_failed');
  delete f.faults.backlinkAppendFail;
  assert.deepEqual([f.notes[TARGET_ID].comments.length, f.notes[BACKLINK_ID].comments.length], [111, 13]);
  const priorJob = f.journalState('kbrev_nsjson_prior');
  assert.deepEqual(Object.keys(priorJob), Object.keys(priorJob).sort());
  const shuffled = reorderKeysDeep(priorJob, true);
  const digest = hash(Rules.canonicalJson(priorJob));
  const shuffledDigest = hash(Rules.canonicalJson(shuffled));
  assert.equal(shuffledDigest, digest);
  assert.notEqual(hash(json(shuffled)), digest);
  const readReceipt = f.deps.readReceipt;
  f.deps.readReceipt = path => path === f.jobPath('kbrev_nsjson_prior') ? reorderKeysDeep(structuredClone(shuffled)) : readReceipt(path);
  const receipt = f.send({jobId:'kbrev_nsjson_resume', rpcId:'rpc-nsjson-resume', mutateJob: job => {
    job.resumeFrom = {priorJobId:'kbrev_nsjson_prior', priorExecuteRpcId:'rpc-nsjson-prior',
      priorJournalSha256:shuffledDigest, skipCompletedTarget:true};
  }});
  assert.equal(receipt.state, 'completed', receipt.error);
  assert.deepEqual([receipt.status, receipt.ok, receipt.target.skipped, receipt.target.stage],
    ['completed', true, true, 'verified']);
  assert.deepEqual([f.notes[TARGET_ID].comments.length, f.notes[BACKLINK_ID].comments.length], [111, 14]);
  const entry = f.registryState().entries[f.regKey(f.job.semanticPlanSha256)];
  assert.deepEqual([entry.status, entry.jobId, entry.lastVerifiedCheckpoint.jobId],
    ['completed', 'kbrev_nsjson_resume', 'kbrev_nsjson_resume']);
  assert.equal(f.journalState('kbrev_nsjson_resume').status, 'completed');
});
test('positive: native LinkNote q_htext, NS.string, q_hpic, PaintNote NSDate and SketchNote revision completes', () => {
  const f = makeNativeFixture();
  assert.equal('text' in f.base.base[0], false);
  assert.equal('text' in f.base.base[18] || 'q_htext' in f.base.base[18], false);
  assert.deepEqual(Object.keys(f.base.base[18].q_hpic), ['selLst']);
  assert.equal(f.base.base[23].mnCardAnnotation.createdAt instanceof Date, true);
  assert.equal(f.base.backBase[4].mnCardAnnotation.createdAt instanceof Date, true);
  const diag = Rules.fingerprintDiag(f.base.base);
  const receipt = f.send({jobId:'kbrev_native', rpcId:'rpc-native'});
  assert.equal(receipt.ok, true, receipt.error);
  assert.equal(receipt.state, 'completed', receipt.error);
  assert.equal(receipt.status, 'completed');
  const template = Rules.loadTemplateHeaders(f.job, f.deps, f.base.context);
  const targetFinal = Rules.verifyTargetFinal(f.notes[TARGET_ID], f.job, template, f.base.context, f.deps, null);
  const backlinkFinal = Rules.verifyBacklinkFinal(f.notes[BACKLINK_ID], f.job.backlinks[0], f.base.context, f.deps, null);
  assert.deepEqual([targetFinal.slotCount, targetFinal.contentSha256, backlinkFinal.slotCount, backlinkFinal.contentSha256],
    [111, f.job.target.expectedFinalFingerprint, 14, f.job.backlinks[0].expectedFinalFingerprint]);
  assert.deepEqual([Rules.orderTokens(f.notes[TARGET_ID]).length, Rules.orderTokens(f.notes[BACKLINK_ID]).length], [111, 14]);
  assert.equal(f.notes[TARGET_ID].comments.filter(row => row.type === 'LinkNote').length, 25);
  assert.equal(Rules.commentText(f.notes[TARGET_ID].comments[0]), '摘录前置 0');
  assert.equal(diag.startsWith('fingerprint [count=67; '), true);
  assert.equal(diag.includes('0:LinkNote(') && diag.includes(':q)'), true);
  assert.equal(diag.includes(',...+' + (67 - 16) + ']'), true);
  assert.equal(/摘录前置|证明|手绘|草图|marginnote|【命题/.test(diag), false);
});
test('negative: native target LinkNote q_htext drift is rejected with leak-free fingerprint diagnostics', () => {
  const f = makeNativeFixture();
  f.base.base[0].q_htext += '!';
  const receipt = f.send({jobId:'kbrev_native_drift', rpcId:'rpc-native-drift'});
  rejectedNoWrite(f, receipt, 'KB_REVISE_TARGET_STATE_MISMATCH');
  const message = String(receipt.error || '');
  assert.equal(message.includes('fingerprint [count='), true);
  assert.equal(message.includes(':LinkNote('), true);
  assert.equal(message.includes(':q)'), true);
  for (const secret of ['摘录前置 0', '证明正文', '手绘 23', '草图 31', 'marginnote4app://', TARGET_ID, BACKLINK_ID]) {
    assert.equal(message.includes(secret), false, 'diagnostic leaked: ' + secret);
  }
});
test('negative: native backlink LinkNote q_htext drift is rejected with zero writes', () => {
  const f = makeNativeFixture();
  f.base.backBase[1].q_htext += '!';
  const receipt = f.send({jobId:'kbrev_native_bl_drift', rpcId:'rpc-native-bl-drift'});
  rejectedNoWrite(f, receipt, 'KB_REVISE_BACKLINK_INVALID');
  assert.equal(f.notes[BACKLINK_ID].appendCalls, 0);
  assert.equal(f.notes[BACKLINK_ID].comments.length, 13);
  const message = String(receipt.error || '');
  assert.equal(message.includes('fingerprint [count='), true);
  assert.equal(message.includes(':LinkNote(') && message.includes(':q)'), true);
  assert.equal(/反链卡正文|应用说明/.test(message), false);
});
test('negative: native backlink 应用-section LinkNote q_htext already containing target is rejected', () => {
  const f = makeNativeFixture();
  const row = f.base.backBase[11];
  delete row.text; delete row.markdown;
  Object.assign(row, {type:'LinkNote', noteid:'cccccccc-0000-4000-8000-000000000911',
    q_htext:'marginnote4app://note/' + TARGET_ID});
  recomputeNativeJob(f);
  const receipt = f.send({jobId:'kbrev_native_dup', rpcId:'rpc-native-dup'});
  rejectedNoWrite(f, receipt, 'KB_REVISE_BACKLINK_DUPLICATE_TARGET');
  assert.equal(f.notes[BACKLINK_ID].appendCalls, 0);
  assert.equal(f.notes[BACKLINK_ID].comments.length, 13);
});
test('summary order accepts valid Date and NSDate values and strictly rejects invalid dates', () => {
  const paintRow = () => ({type:'PaintNote', text:'手绘 23', paint:{data:'ink-23'},
    drawing:{strokes:[{points:[[0, 0], [12, 18]]}], data:'drawing-23'},
    size:{width:768, height:1024},
    mnCardAnnotation:{createdAt:new Date('2026-12-16T08:00:00.000Z')}, medialst:[]});
  const rows = [paintRow(), {type:'TextNote', text:'正文', markdown:true}];
  const tokens = SummaryCard.readRows(orderHost(rows));
  assert.deepEqual(tokens, SummaryCard.readRows(orderHost(rows)));
  assert.equal(tokens[0].includes('date'), true);
  assert.equal(SummaryCard.identity(paintRow()).includes('"date"'), true);
  const invalid = [paintRow()];
  invalid[0].mnCardAnnotation.createdAt = new Date(NaN);
  assert.throws(() => SummaryCard.readRows(orderHost(invalid)), /BRIDGE_SUMMARY_FIELD_UNREADABLE/);
  const previous = global.NSDate;
  global.NSDate = function NSDate() {};
  try {
    const nsDate = seconds => ({isKindOfClass: type => type === global.NSDate,
      timeIntervalSince1970: () => seconds});
    const withNSDate = () => ({type:'PaintNote', text:'手绘 24', paint:{data:'ink-24'},
      mnCardAnnotation:{createdAt:nsDate(1765872000)}});
    const valid = [withNSDate()];
    assert.equal(SummaryCard.readRows(orderHost(valid))[0].includes('nsdate'), true);
    const bad = [withNSDate()];
    bad[0].mnCardAnnotation.createdAt = nsDate(NaN);
    assert.throws(() => SummaryCard.readRows(orderHost(bad)), /BRIDGE_SUMMARY_FIELD_UNREADABLE/);
  } finally {
    if (previous === undefined) delete global.NSDate; else global.NSDate = previous;
  }
});
console.log(passed + ' cases passed');
