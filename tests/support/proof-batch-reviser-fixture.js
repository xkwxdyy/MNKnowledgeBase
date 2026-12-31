'use strict';
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const bridge = require('../../src/modules/KnowledgeBaseBridgeCardCommands');
const Results = require('../../src/modules/KnowledgeBaseBridgeResults');
const ActionMessage = require('../../src/modules/KnowledgeBaseBridgeActionMessage');
const SummaryCard = require('../../src/modules/KnowledgeBaseSummaryCard');
const PlanDigest = require('../../src/modules/KnowledgeBasePlanDigest');
const Reviser = require('../../src/modules/KnowledgeBaseProofBatchReviser');
global.KnowledgeBaseSummaryCard = SummaryCard;
const hash = value => createHash('sha256').update(value).digest('hex');
const json = JSON.stringify;
const bytes = s => encodeURIComponent(s).replace(/%../g, 'x').length;
const fingerprint = rows => hash(json(rows.map((c, i) => [i + 1, c.type, c.text || ''])));
const TARGET_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const BACKLINK_ID = 'bbbbbbbb-2222-4222-8222-222222222222';
const PARENT_TARGET = 'parent-target', PARENT_BACKLINK = 'parent-backlink', CONTROL_ID = 'control';
const BOOK = 'book', DB = 'db';
const OLD_KEYWORD = '关键词：旧关键词、测试';
const NEW_KEYWORD = '关键词：极限、收敛、单调有界';
const GRAY_STYLE = {fontName:'PingFangSC-Regular', fontSize:13, textColor:'#999999'};

function rtfText(text) {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code > 0xFFFF) {
      const v = code - 0x10000;
      out += '\\u' + (0xD800 + (v >> 10)) + ' \\u' + (0xDC00 + (v & 0x3FF)) + ' ';
    } else if (code > 127) out += '\\u' + code + ' ';
    else if (ch === '\\' || ch === '{' || ch === '}') out += '\\' + ch;
    else out += ch;
  }
  return out;
}
function grayRtf(text) {
  return '{\\rtf1\\ansi\\ansicpg936{\\fonttbl\\f0\\fnil\\fcharset134 PingFangSC-Regular;}' +
    '{\\colortbl;\\red255\\green255\\blue255;\\red135\\green135\\blue135;}' +
    '{\\*\\expandedcolortbl;;\\cssrgb\\c60000\\c60000\\c60000;}' +
    '\\pard\\pardirnatural \\f0\\fs26 \\cf2 \\uc0' + rtfText(text) + '}';
}
const templateRtf = {
  命题: {'证明':'{\\rtf1\\ansi prop proof}', '相关思考':'{\\rtf1\\ansi prop think}',
    '相关链接':'{\\rtf1\\ansi prop links}', '应用':'{\\rtf1\\ansi prop app}'},
  例子: {'证明':'{\\rtf1\\ansi ex proof}', '相关思考':'{\\rtf1\\ansi ex think}',
    '相关链接':'{\\rtf1\\ansi ex links}', '应用':'{\\rtf1\\ansi ex app}'},
  反例: {'反例':'{\\rtf1\\ansi ce proof}', '相关思考':'{\\rtf1\\ansi ce think}',
    '相关链接':'{\\rtf1\\ansi ce links}', '应用':'{\\rtf1\\ansi ce app}'},
};
let sourceSerial = 0;
const sourceId = () => 'cccccccc-0000-4000-8000-' + String(++sourceSerial).padStart(12, '0');
const linkRow = text => ({type:'LinkNote', noteid:sourceId(), text, collapsed:false});
const textRow = (text, extra = {}) => ({type:'TextNote', text, markdown:true, collapsed:false, medialst:[], ...extra});

function makeFixture(opts = {}) {
  const f = {faults:{}, notes:{}, journal:new Map(), errors:[], writeLog:[], jobSerial:0, rpcSerial:0,
    groupCalls:0, inGroup:false, saves:0, refreshes:0};
  const values = {};
  const notes = f.notes;
  const context = {studySetId:BOOK, database:DB};
  function makeNote(id, title, colorIndex, parentId, revision) {
    const note = {
      noteId:id, notebookId:BOOK, noteTitle:title, colorIndex, summary:false, comments:[], childNotes:[],
      parentNote: parentId ? {noteId:parentId} : null, revision, width:null, appendCalls:0, sortCalls:0,
      removeCalls:0, widthCalls:0, richCalls:0, serial:0,
      commentState() {
        return {ok:true, noteid:this.noteId, revision:this.revision,
          comments:this.comments.map((comment, index) => ({index:index + 1, commentId:this.commentIds.get(comment)}))};
      },
      bump() { this.revision = 'rev-' + (++f.revSerial); return this.revision; },
      appendMarkdownComment(text) {
        this.appendCalls++;
        if (f.faults.appendFailAt && this.noteId === TARGET_ID && this.appendCalls === f.faults.appendFailAt) {
          throw new Error('injected append failure');
        }
        if (f.faults.backlinkAppendFail && this.noteId === BACKLINK_ID) throw new Error('injected backlink append failure');
        const row = {type:'TextNote', text, markdown: !f.faults.downgradeMarkdown, collapsed:false};
        this.comments.push(row);
        this.commentIds.set(row, 'auto-' + (++this.serial));
        this.bump();
      },
      appendRichTextComment(text, style) {
        assert.deepEqual(style, GRAY_STYLE);
        this.richCalls++;
        if (f.faults.richFail) throw new Error('injected rich failure');
        const row = {type:'HtmlNote', text, html:'<span style="color:#999999">' + text + '</span>',
          rtf: f.faults.badKeywordRtf ? '{\\rtf1\\ansi\\colortbl;\\red0\\green0\\blue0;}\\cf1 bad}' : grayRtf(text), medialst:[]};
        this.comments.push(row);
        this.commentIds.set(row, 'auto-' + (++this.serial));
        this.bump();
      },
      sortCommentsByNewIndices(destinations) {
        this.sortCalls++;
        const len = this.comments.length;
        assert.equal(destinations.length, len);
        const next = new Array(len), seen = new Set();
        this.comments.forEach((row, oldIndex) => {
          const target = destinations[oldIndex];
          assert(Number.isInteger(target) && target >= 0 && target < len && !seen.has(target));
          seen.add(target); next[target] = row;
        });
        if (f.faults.sortScramble) [next[20], next[21]] = [next[21], next[20]];
        this.comments = next; this.bump();
      },
      removeCommentByIndex(index) {
        this.removeCalls++;
        if (f.faults.removeTogglesSibling && this.removeCalls === 1 && this.comments[0]) {
          this.comments[0].collapsed = !this.comments[0].collapsed;
        }
        if (f.faults.removeNoop) return;
        this.comments.splice(index, 1);
        this.bump();
      },
      options: id === CONTROL_ID ? {[bridge.ADDON_OPTIONS_KEY]: values} : undefined,
      setAddonValueForKey(value, key) {
        if (f.faults.publishThrow && key === f.faults.publishThrow) throw new Error('injected publish failure');
        if (key === 'bridgeRpcPending' && value === null && f.faults.publishThrow === '*') throw new Error('injected publish failure');
        if (typeof value === 'string' && Buffer.byteLength(value) > 16384) return false;
        if (value === null) delete values[key]; else values[key] = value;
        return true;
      }
    };
    note.commentIds = new WeakMap();
    note.serial = 0;
    notes[id] = note;
    return note;
  }
  f.revSerial = 0;
  const control = makeNote(CONTROL_ID, 'control', 0, null, 'rev-control');
  const target = makeNote(TARGET_ID, '【命题 >> 测试】命题', 10, PARENT_TARGET, 'rev-target');
  const backlink = makeNote(BACKLINK_ID, '【命题 >> 测试】反链卡', 10, PARENT_BACKLINK, 'rev-bl');
  for (const [name, templateName] of [['tpl-prop', '命题'], ['tpl-ex', '例子'], ['tpl-ce', '反例']]) {
    const tpl = makeNote(name, name, 0, null, 'rev-' + name);
    const first = templateName === '反例' ? '反例' : '证明';
    tpl.comments = [first, '相关思考', '相关链接', '应用'].map(text => ({
      type:'HtmlNote', text, rtf:templateRtf[templateName][text], html:'<p>' + text + '</p>', medialst:[]}));
  }
  f.notes[PARENT_TARGET] = {noteId:PARENT_TARGET, notebookId:BOOK, noteTitle:'target parent', colorIndex:0, summary:false, comments:[], childNotes:[]};
  f.notes[PARENT_BACKLINK] = {noteId:PARENT_BACKLINK, notebookId:BOOK, noteTitle:'backlink parent', colorIndex:0, summary:false, comments:[], childNotes:[]};

  // 96BBBD41-style 67-slot baseline: 0-18 LinkNote, 19 statement, headers at 20/43/47/49,
  // old keyword at 46 and six body/thought LinkNotes.
  const base = [];
  for (let i = 0; i < 19; i++) base.push(linkRow('摘录前置 ' + i));
  base.push(textRow('陈述：测试命题陈述。'));
  base.push({type:'HtmlNote', text:'证明', rtf:templateRtf['命题']['证明'], html:'<p>证明</p>', medialst:[]});
  for (let i = 21; i <= 42; i++) {
    if (i === 21) base.push(textRow('证明正文段落 21', {collapsed:true}));
    else if (i === 22) base.push(textRow('带附件正文段落 22', {medialst:[{hash:'media-22'}]}));
    else if (i === 23) base.push({type:'PaintNote', paint:{data:'ink-23'}, text:'手绘 23', medialst:[]});
    else if (i === 24 || i === 30 || i === 36 || i === 41) base.push(linkRow('证明引用 ' + i));
    else if (i === 25) base.push({type:'ImageNote', text:'图片 25', medialst:[{hash:'image-25'}]});
    else base.push(textRow('证明正文段落 ' + i));
  }
  base.push({type:'HtmlNote', text:'相关思考', rtf:templateRtf['命题']['相关思考'], html:'<p>相关思考</p>', medialst:[]});
  base.push(linkRow('思考引用 44'));
  base.push(linkRow('思考引用 45'));
  base.push({type:'HtmlNote', text:OLD_KEYWORD, html:'<span style="color:#999999">' + OLD_KEYWORD + '</span>', rtf:grayRtf(OLD_KEYWORD), medialst:[]});
  base.push({type:'HtmlNote', text:'相关链接', rtf:templateRtf['命题']['相关链接'], html:'<p>相关链接</p>', medialst:[]});
  base.push(textRow('相关链接段落 48'));
  base.push({type:'HtmlNote', text:'应用', rtf:templateRtf['命题']['应用'], html:'<p>应用</p>', medialst:[]});
  for (let i = 50; i <= 66; i++) {
    if (i === 60) base.push(textRow('手写识别段落 60', {handwriting:{data:'ink-60'}}));
    else base.push(textRow('应用与补充段落 ' + i));
  }
  assert.equal(base.length, 67);
  const baseCommentIds = base.map((_, i) => 'cid-' + i);
  function attach(note, rows, ids, revision) {
    note.comments = rows;
    note.commentIds = new WeakMap();
    rows.forEach((row, i) => note.commentIds.set(row, ids[i]));
    note.revision = revision;
  }
  attach(target, base, baseCommentIds, 'rev-target');
  const baseFingerprint = fingerprint(base);

  const appendMarkdown = Array.from({length:44}, (_, j) => ({text:'新增段落 ' + String(j).padStart(2, '0') + '：极限与收敛 ∎'}));
  const appendKeyword = {text:NEW_KEYWORD, style:GRAY_STYLE};
  const finalOrder = [];
  for (let i = 0; i < 20; i++) finalOrder.push(i);
  let ap = 0;
  finalOrder.push(20);
  for (let i = 21; i <= 42; i++) {
    finalOrder.push(i);
    if (i - 21 < 20) finalOrder.push(67 + ap++);
  }
  finalOrder.push(43, 44, 45);
  for (let j = 0; j < 10; j++) finalOrder.push(67 + ap++);
  finalOrder.push(111);
  finalOrder.push(47, 48);
  for (let j = 0; j < 10; j++) finalOrder.push(67 + ap++);
  finalOrder.push(49);
  for (let i = 50; i <= 66; i++) finalOrder.push(i);
  for (let j = 0; j < 4; j++) finalOrder.push(67 + ap++);
  assert.equal(finalOrder.length, 111);
  finalOrder.push(46);
  assert.equal(finalOrder.length, 112);
  assert.equal(new Set(finalOrder).size, 112);
  const requiredHeaders = [
    {beforeIndex:20, finalIndex:20, text:'证明'},
    {beforeIndex:43, finalIndex:63, text:'相关思考'},
    {beforeIndex:47, finalIndex:77, text:'相关链接'},
    {beforeIndex:49, finalIndex:89, text:'应用'},
  ];
  const trailingRemovals = [{beforeIndex:46, afterSortIndex:111, type:'HtmlNote', text:OLD_KEYWORD,
    isKeyword:true, expectedCommentId:'cid-46'}];
  let expectedFinalCount = 111;
  if (opts.twoRemovals) {
    const pos66 = finalOrder.indexOf(66), posLast = finalOrder.indexOf(110);
    [finalOrder[pos66], finalOrder[posLast]] = [finalOrder[posLast], finalOrder[pos66]];
    [finalOrder[110], finalOrder[111]] = [finalOrder[111], finalOrder[110]];
    assert.equal(finalOrder[110], 46); assert.equal(finalOrder[111], 66);
    trailingRemovals.length = 0;
    trailingRemovals.push({beforeIndex:46, afterSortIndex:110, type:'HtmlNote', text:OLD_KEYWORD,
      isKeyword:true, expectedCommentId:'cid-46'});
    trailingRemovals.push({beforeIndex:66, afterSortIndex:111, type:'TextNote', text:base[66].text,
      isKeyword:false, expectedCommentId:'cid-66'});
    expectedFinalCount = 110;
  }
  const finalRows = finalOrder.slice(0, expectedFinalCount).map(pre => {
    if (pre < 67) return {type:base[pre].type, text:base[pre].text || ''};
    if (pre <= 110) return {type:'TextNote', text:appendMarkdown[pre - 67].text};
    return {type:'HtmlNote', text:appendKeyword.text};
  });
  const linkSources = base.flatMap((row, i) => row.type === 'LinkNote' ? [{beforeIndex:i, sourceNoteId:row.noteid}] : []);
  assert.equal(linkSources.length, 25);

  const backBase = [];
  backBase.push({type:'HtmlNote', text:'证明', rtf:templateRtf['命题']['证明'], html:'<p>证明</p>', medialst:[]});
  for (let i = 1; i <= 9; i++) backBase.push(textRow('反链卡正文 ' + i));
  backBase.push({type:'HtmlNote', text:'应用', rtf:templateRtf['命题']['应用'], html:'<p>应用</p>', medialst:[]});
  backBase.push(textRow('应用说明 1'));
  backBase.push(textRow('应用说明 2'));
  if (opts.backlinkMiddle) {
    backBase[12] = {type:'HtmlNote', text:'相关链接', rtf:templateRtf['命题']['相关链接'],
      html:'<p>相关链接</p>', medialst:[]};
  }
  if (opts.backlinkExistingTarget === 'standalone') {
    backBase[11] = textRow('marginnote4app://note/' + TARGET_ID);
  } else if (opts.backlinkExistingTarget === 'inline') {
    backBase[12] = textRow('参见 [目标](marginnote4app://note/' + TARGET_ID + ') 说明');
  }
  assert.equal(backBase.length, 13);
  const backIds = backBase.map((_, i) => 'blcid-' + i);
  attach(backlink, backBase, backIds, 'rev-bl');
  const backBeforeFingerprint = fingerprint(backBase);
  const insertText = 'marginnote4app://note/' + TARGET_ID;
  const backFinalRows = backBase.map(row => ({type:row.type, text:row.text || ''}));
  const backToIndex = opts.backlinkMiddle ? 12 : 13;
  backFinalRows.splice(backToIndex, 0, {type:'TextNote', text:insertText});
  const backFinalFingerprint = fingerprint(backFinalRows);

  f.job = {
    schemaVersion:1, mode:'revise_existing_v1', databaseId:DB, jobId:'kbrev_base', studySetId:BOOK,
    controlNoteId:CONTROL_ID, templateName:'命题', allowSummary:false, proofPermitId:'permit-001',
    planSha256:hash('plan'), scopeSha256:hash('scope'), phase1Digest:hash('phase1'),
    target:{
      noteId:TARGET_ID, expectedParentNoteId:PARENT_TARGET, expectedTitle:'【命题 >> 测试】命题',
      expectedColorIndex:10, expectedBeforeRevision:'rev-target', expectedBeforeCount:67,
      expectedBeforeFingerprint:baseFingerprint, expectedBeforeCommentIds:baseCommentIds,
      expectedBeforeLinkSources:linkSources, requiredHeaders, appendMarkdown, appendKeyword,
      finalOrder, trailingRemovals, expectedFinalCount, expectedFinalFingerprint:fingerprint(finalRows),
      width:1072,
    },
    backlinks:[{
      noteId:BACKLINK_ID, expectedParentNoteId:PARENT_BACKLINK, expectedTitle:'【命题 >> 测试】反链卡',
      expectedColorIndex:10, expectedBeforeRevision:'rev-bl', expectedBeforeCount:13,
      expectedBeforeFingerprint:backBeforeFingerprint, expectedBeforeCommentIds:backIds,
      insertText, toIndex:backToIndex, expectedFinalCount:14, expectedFinalFingerprint:backFinalFingerprint,
    }],
  };
  f.job.semanticPlanSha256 = Reviser.computeSemanticDigest(f.job, hash);
  f.base = {base, baseCommentIds, baseFingerprint, backBase, backIds, backBeforeFingerprint, backFinalFingerprint, values, context};

  f.deps = {
    context: () => context,
    receiptPath: (_ctx, rpcId) => 'rpc:' + rpcId,
    readReceipt: path => structuredClone(f.journal.get(path) ?? null),
    writeReceipt: (path, data) => {
      f.writeLog.push(path);
      if (f.onWrite) {
        const verdict = f.onWrite(path, data);
        if (verdict === false) return false;
        if (verdict === 'throw') throw new Error('injected write failure');
      }
      f.journal.set(path, structuredClone(data));
      return true;
    },
    digest: hash,
    getNote: id => notes[id] || null,
    wrapNote: n => n,
    getTemplate: () => ({types:{命题:{templateNoteId:'tpl-prop'}, 例子:{templateNoteId:'tpl-ex'}, 反例:{templateNoteId:'tpl-ce'}}}),
    batchGroup: (fn, _studySetId, feature) => {
      assert.equal(feature, 'mnknowledgebase.reviseProofCardBatch');
      assert.equal(f.inGroup, false);
      f.inGroup = true;
      const index = f.groupCalls++;
      try {
        if (f.onBatchGroup) f.onBatchGroup(index);
        fn();
      } finally { f.inGroup = false; }
    },
    batchRefresh: () => {
      assert.equal(f.inGroup, false);
      f.refreshes = (f.refreshes || 0) + 1;
      if (f.faults.refreshFailAt === f.refreshes) throw new Error('injected refresh failure');
    },
    saveDatabase: () => { assert.equal(f.inGroup, false); f.saves = (f.saves || 0) + 1; return !f.faults.saveFail; },
    setCardWidth: (note, width) => {
      assert.equal(f.inGroup, true);
      note.widthCalls++;
      note.width = width;
      return {ok:true, applied:true, changed:true, unchanged:false, updated:1, skipped:[], reason:null, state:'completed'};
    },
    logError: error => { f.errors.push(String(error?.message || error)); },
  };
  f.approvalFor = (job, meta) => ({
    proofPermitId: job.proofPermitId, databaseId: DB, studySetId: BOOK, controlNoteId: CONTROL_ID,
    targetNoteId: job.target.noteId, expectedParentNoteId: job.target.expectedParentNoteId,
    protocolVersion: 'revise-batch.v1', planSha256: job.planSha256, scopeSha256: job.scopeSha256,
    phase1Digest: job.phase1Digest, semanticPlanSha256: job.semanticPlanSha256, expiresAt: meta.expiresAt,
  });
  f.jobPath = id => DB + '/data/mnkb-revise/revise/jobs/' + id + '.json';
  f.registryPath = DB + '/data/mnkb-revise/revise/registry.json';
  f.regKey = semantic => hash(json([DB, BOOK, TARGET_ID, semantic]));
  f.publishReceipt = () => {
    assert.equal(values.bridgeRpcPending, undefined);
    assert.equal(values.bridgeRpcResultId, f.lastRpcId);
    const count = Number(values.bridgeRpcResultChunkCount || 0);
    const raw = count ? Array.from({length:count}, (_, i) => values['bridgeRpcResultChunk' + i]).join('') : values.bridgeRpcResult;
    return JSON.parse(raw);
  };
  f.send = function (options = {}) {
    const status = options.status === true;
    const action = status ? 'reviseProofCardStatus' : 'reviseProofCardBatch';
    const jobId = options.jobId || ('kbrev_' + (++f.jobSerial));
    const rpcId = options.rpcId || ('rpc-' + (++f.rpcSerial));
    let job = null, meta = null;
    if (!status) {
      job = options.job ? structuredClone(options.job) : structuredClone(f.job);
      job.jobId = jobId;
      job.databaseId = options.databaseId || DB;
      job.studySetId = options.studySetId || BOOK;
      job.controlNoteId = options.controlNoteId || CONTROL_ID;
      if (options.mutateJob) options.mutateJob(job);
      job.semanticPlanSha256 = options.semanticPlanSha256 || Reviser.computeSemanticDigest(job, hash);
      if (options.semanticPlanAfter !== undefined) job.semanticPlanSha256 = options.semanticPlanAfter;
      const payload = options.payload !== undefined ? options.payload : json(job);
      const parts = options.chunks || (() => {
        const mid = options.splitAt !== undefined ? options.splitAt : Math.ceil(payload.length / 2);
        return [payload.slice(0, mid), payload.slice(mid)];
      })();
      const chunkCount = options.chunkCount !== undefined ? options.chunkCount : parts.length;
      const issuedAt = new Date(Date.now() - 3600000).toISOString();
      const expiresAt = options.expiresAt || new Date(Date.now() + 3600000).toISOString();
      meta = {schemaVersion:1, jobId, rpcId, action:'reviseProofCardBatch', chunkCount, totalBytes:bytes(payload),
        payloadSha256:hash(payload), semanticPlanSha256:job.semanticPlanSha256, studySetId:BOOK,
        controlNoteId:CONTROL_ID, proofPermitId:job.proofPermitId, planSha256:job.planSha256,
        scopeSha256:job.scopeSha256, phase1Digest:job.phase1Digest, issuedAt, expiresAt};
      if (options.mutateMeta) options.mutateMeta(meta);
      if (options.clearChunks !== false) {
        for (const key of Object.keys(values)) if (key.startsWith('kbReviseChunk_')) delete values[key];
        parts.forEach((part, i) => { values['kbReviseChunk_' + String(i).padStart(3, '0')] = part; });
      }
      if (options.extraChunk) values[options.extraChunk.key] = options.extraChunk.value;
      if (options.clearMeta === true) delete values.kbReviseMeta;
      else values.kbReviseMeta = json(meta);
      if (options.noApprovalHook) delete f.deps.readTrustedApproval;
      else {
        let approval = options.approval !== undefined ? options.approval : f.approvalFor(job, meta);
        if (options.approvalMutate && approval) {
          approval = structuredClone(approval);
          options.approvalMutate(approval);
        }
        f.currentApproval = approval;
        f.deps.readTrustedApproval = permit => (f.currentApproval && permit === f.currentApproval.proofPermitId)
          ? structuredClone(f.currentApproval) : null;
      }
      f.lastJob = job; f.lastMeta = meta; f.lastPayload = payload;
      f.lastJobPath = f.jobPath(jobId);
    }
    f.lastJobId = jobId; f.lastRpcId = rpcId; f.lastAction = action;
    values.bridgeRpcId = rpcId;
    values.bridgeRpcPending = '1';
    values.bridgeRpcStatus = 'pending';
    values.bridgeRpcMessage = 'mnknowledgebase?action=' + action + '&jobId=' + jobId + '&rpcId=' + rpcId + '&schemaVersion=1' +
      (status ? '' : '&chunkCount=' + meta.chunkCount + '&payloadSha256=' + meta.payloadSha256);
    if (options.beforeRun) options.beforeRun(f);
    f.lastRan = bridge.runCardCommandForNote({}, bridge.COMMAND_ID, CONTROL_ID, f.deps);
    if (values.bridgeRpcPending) return null;
    return f.publishReceipt();
  };
  f.query = (jobId, options = {}) => {
    if (options.clearStaging !== false) {
      for (const key of Object.keys(values)) if (key.startsWith('kbRevise')) delete values[key];
    }
    return f.send({...options, status:true, jobId});
  };
  f.journalState = id => structuredClone(f.journal.get(f.jobPath(id)) ?? null);
  f.registryState = () => structuredClone(f.journal.get(f.registryPath) ?? null);
  return f;
}

function rejectedNoWrite(f, receipt, code) {
  assert.equal(receipt.status, 'rejected', receipt.error);
  assert.equal(receipt.ok, false);
  assert.equal(receipt.errorCode, code);
  assert.equal(f.journal.size, 0);
  assert.equal(f.notes[TARGET_ID].appendCalls, 0);
  assert.equal(f.notes[TARGET_ID].sortCalls, 0);
  assert.equal(f.notes[TARGET_ID].removeCalls, 0);
  assert.equal(f.notes[CONTROL_ID].comments.length, 0);
}
function completedWithRefreshWarning(f, receipt, jobId, queryRpcId) {
  assert.equal(receipt.ok, true);
  assert.equal(receipt.status, 'completed');
  assert.equal(receipt.refreshWarning, 'injected refresh failure');
  assert.equal(f.journalState(jobId).status, 'completed');
  assert.equal(f.registryState().entries[f.regKey(receipt.semanticPlanSha256)].status, 'completed');
  const status = f.query(jobId, {rpcId:queryRpcId});
  assert.equal(status.ok, true);
  assert.equal(status.status, 'completed');
}

module.exports = {assert, createHash, bridge, Results, ActionMessage, SummaryCard, PlanDigest, Reviser,
  hash, json, bytes, fingerprint, TARGET_ID, BACKLINK_ID, PARENT_TARGET, PARENT_BACKLINK, CONTROL_ID,
  BOOK, DB, OLD_KEYWORD, NEW_KEYWORD, GRAY_STYLE, templateRtf, makeFixture, rejectedNoWrite, completedWithRefreshWarning};
