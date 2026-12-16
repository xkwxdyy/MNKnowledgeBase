// Validation, canonical digest and native-state rules for KnowledgeBaseProofBatchReviser.js.
var KnowledgeBaseProofBatchRules = (() => {
  'use strict';
  const OPTION_KEY = 'addon.marginnote.extension.mnknowledgebase';
  const PROTOCOL_VERSION = 'revise-batch.v1';
  const gray = {fontName:'PingFangSC-Regular', fontSize:13, textColor:'#999999'};
  const roleColors = {命题:10, 例子:7, 反例:3};
  const roleFirstHeaders = {命题:'证明', 例子:'证明', 反例:'反例'};
  const META_FIELDS = 'schemaVersion jobId rpcId action chunkCount totalBytes payloadSha256 semanticPlanSha256 studySetId controlNoteId proofPermitId planSha256 scopeSha256 phase1Digest issuedAt expiresAt';
  const JOB_FIELDS = 'schemaVersion mode databaseId jobId studySetId controlNoteId templateName allowSummary proofPermitId planSha256 scopeSha256 phase1Digest semanticPlanSha256 target backlinks resumeFrom';
  const TARGET_FIELDS = 'noteId expectedParentNoteId expectedTitle expectedColorIndex expectedBeforeRevision expectedBeforeCount expectedBeforeFingerprint expectedBeforeCommentIds expectedBeforeLinkSources requiredHeaders appendMarkdown appendKeyword finalOrder trailingRemovals expectedFinalCount expectedFinalFingerprint width';
  const BACKLINK_FIELDS = 'noteId expectedParentNoteId expectedTitle expectedColorIndex expectedBeforeRevision expectedBeforeCount expectedBeforeFingerprint expectedBeforeCommentIds insertText toIndex expectedFinalCount expectedFinalFingerprint';
  const RESUME_FIELDS = 'priorJobId priorExecuteRpcId priorJournalSha256 skipCompletedTarget';
  const sha256 = /^[a-f0-9]{64}$/, kbrev = /^kbrev_[a-zA-Z0-9_-]{1,80}$/, rpcRe = /^[a-zA-Z0-9_-]{1,100}$/;
  const uuidNote = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
  const standaloneNoteRe = new RegExp('^marginnote[34]app://note/(' + uuidNote + ')$', 'i');
  const inlineNoteRe = new RegExp('marginnote[34]app://note/(' + uuidNote + ')', 'gi');
  const json = JSON.stringify;
  const get = (o,k) => typeof o?.objectForKey === 'function' ? o.objectForKey(k) : o?.[k];
  function canonicalJson(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(item => {
      const s = canonicalJson(item);
      return s === undefined ? 'null' : s;
    }).join(',') + ']';
    const parts = [];
    for (const key of Object.keys(value).sort()) {
      const item = value[key];
      if (item === undefined) continue;
      const s = canonicalJson(item);
      if (s !== undefined) parts.push(JSON.stringify(key) + ':' + s);
    }
    return '{' + parts.join(',') + '}';
  }
  const same = (a,b) => canonicalJson(a) === canonicalJson(b);
  const hasOwn = (o,k) => Object.prototype.hasOwnProperty.call(o,k);
  const bytes = s => encodeURIComponent(s).replace(/%../g,'x').length;
  const nonempty = s => typeof s === 'string' && s.trim().length > 0;
  const isNull = v => v == null || (typeof NSNull !== 'undefined' && (v === NSNull.new() ||
    (typeof v.isKindOfClass === 'function' && v.isKindOfClass(NSNull))));
  const nonEmptyValue = v => {
    if (isNull(v)) return false;
    if (typeof v === 'string') return v.trim().length > 0;
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v.count === 'function') return v.count() > 0;
    if (typeof v.count === 'number') return v.count > 0;
    if (typeof v.length === 'number') return v.length > 0;
    return typeof v === 'object' ? Object.keys(v).length > 0 : Boolean(v);
  };
  const fingerprint = (list, hash) => hash(json(list.map((c,i) => [i+1,c?.type,commentText(c)])));
  const summaryCard = () => typeof KnowledgeBaseSummaryCard !== 'undefined' ? KnowledgeBaseSummaryCard : require('./KnowledgeBaseSummaryCard');
  function fail(code, detail) {
    const error = new Error('KB_REVISE_' + code + (detail ? ': ' + detail : ''));
    error.code = 'KB_REVISE_' + code;
    return error;
  }
  function need(ok, code, detail) { if (!ok) throw fail(code || 'INVALID_PAYLOAD', detail); }
  function fields(o, allowed) {
    need(o && typeof o === 'object' && !Array.isArray(o), 'INVALID_PAYLOAD');
    const list = allowed.split(' ');
    const unknown = Object.keys(o).find(k => !list.includes(k));
    if (unknown !== undefined) throw fail('INVALID_PAYLOAD', 'Unsupported field: ' + unknown.slice(0,64));
  }
  function commentsOf(note) {
    const list = note && note.comments;
    if (!list || !Number.isSafeInteger(list.length)) throw fail('STATE_UNAVAILABLE');
    return Array.from(list);
  }
  function richOf(row) {
    try { const data = summaryCard().richBytes(row); return typeof data === 'string' ? data : null; }
    catch (_) { return null; }
  }
  function orderTokens(note) {
    const card = summaryCard(), rows = commentsOf(note);
    if (typeof card.order === 'function') return card.order(note, rows);
    return card.readRows(note);
  }
  function decodeNativeText(value) {
    if (isNull(value)) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'object' && !Array.isArray(value)) {
      if (typeof value['NS.string'] === 'string') return value['NS.string'];
      if (typeof NSString !== 'undefined' && typeof value.isKindOfClass === 'function' && value.isKindOfClass(NSString)) {
        const s = String(value); return s === '[object Object]' ? '' : s;
      }
    }
    return '';
  }
  function commentText(row) {
    if (!row || typeof row !== 'object') return '';
    const text = decodeNativeText(row.text); if (text.length > 0) return text;
    return row.type === 'LinkNote' ? decodeNativeText(row.q_htext) : '';
  }
  function fingerprintDiag(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const shown = Math.min(list.length, 16);
    const parts = [];
    for (let i = 0; i < shown; i++) {
      const row = list[i];
      const type = row && typeof row === 'object' && typeof row.type === 'string' ? row.type : '';
      const q = row && row.type === 'LinkNote' && decodeNativeText(row.text).length === 0 && decodeNativeText(row.q_htext).length > 0 ? ':q' : '';
      parts.push(i + ':' + type + '(' + commentText(row).length + q + ')');
    }
    if (list.length > shown) parts.push('...+' + (list.length - shown));
    return 'fingerprint [count=' + list.length + (parts.length ? '; ' + parts.join(',') : '') + ']';
  }
  function hasNoteTarget(text, targetId) {
    const id = String(targetId || '').toLowerCase();
    const standalone = standaloneNoteRe.exec(text.trim());
    if (standalone) return standalone[1].toLowerCase() === id;
    inlineNoteRe.lastIndex = 0;
    let match;
    while ((match = inlineNoteRe.exec(text)) !== null) if (match[1].toLowerCase() === id) return true;
    return false;
  }
  function stateOf(note, noteId) {
    need(note && typeof note.commentState === 'function', 'STATE_UNAVAILABLE');
    const state = note.commentState();
    need(state && state.ok === true && String(state.noteid) === String(noteId) && Array.isArray(state.comments), 'STATE_UNAVAILABLE');
    return state;
  }
  function commentIdsMatch(state, expectedIds, code) {
    need(Array.isArray(expectedIds) && expectedIds.length === state.comments.length, 'INVALID_PAYLOAD');
    for (let i = 0; i < expectedIds.length; i++) {
      const expected = expectedIds[i];
      need(expected === null || (typeof expected === 'string' && expected.length > 0), 'INVALID_PAYLOAD');
      const actual = state.comments[i] && state.comments[i].commentId;
      need(typeof actual === 'string' && actual.length > 0 ? expected === actual : expected === null, code || 'TARGET_STATE_MISMATCH');
    }
  }
  // Foreground gray proof for appended keyword RTF: expanded sRGB 60000/60000/60000 or ordinary RGB 153.
  function rtfForegroundGray(data) {
    if (typeof data !== 'string' || !/^\{\\rtf[0-9]+(?=[\\{}\s])/.test(data)) return false;
    const tables = {normal:null, expanded:null}, used = new Set();
    let sawVisible = false, closed = false, i = 1;
    const tableDest = new Set(['colortbl','expandedcolortbl']);
    const skipDest = new Set('fonttbl colortbl expandedcolortbl stylesheet info pict header headerl headerr headerf footer footerl footerr footerf footnote listtable listoverridetable revtbl rsidtbl generator xmlnstbl themedata colorschememapping latentstyles datastore mmathPr'.split(' '));
    const isWs = code => code === 9 || code === 10 || code === 11 || code === 12 || code === 13 || code === 32;
    const stack = [{cf:0,uc:1,fallback:0,skip:false,awaitDest:false,ignorable:false,table:null,dest:'root'}];
    function finishSlot(t) {
      if (t.type === 'normal') {
        if (t.r === null && t.g === null && t.b === null) t.slots.push(null);
        else if (t.r !== null && t.g !== null && t.b !== null) t.slots.push({r:t.r,g:t.g,b:t.b});
        else return false;
        t.r = t.g = t.b = null;
      } else {
        if (!t.cssrgb && !t.comps.length) t.slots.push(null);
        else if (t.cssrgb && t.comps.length === 3) t.slots.push({r:t.comps[0],g:t.comps[1],b:t.comps[2]});
        else return false;
        t.cssrgb = false; t.comps = [];
      }
      return true;
    }
    function readWord() {
      const start = i;
      while (i < data.length && /[A-Za-z]/.test(data[i])) i++;
      const word = data.slice(start, i).toLowerCase();
      let num = null;
      if (data[i] === '-' || (data[i] >= '0' && data[i] <= '9')) {
        const numStart = i;
        if (data[i] === '-') i++;
        const digitsStart = i;
        while (i < data.length && data[i] >= '0' && data[i] <= '9') i++;
        if (i === digitsStart) return null;
        num = Number(data.slice(numStart, i));
        if (!Number.isSafeInteger(num)) return null;
      }
      if (data[i] === ' ') i++;
      return {word,num};
    }
    while (i < data.length) {
      if (closed) { if (!isWs(data.charCodeAt(i))) return false; i++; continue; }
      const f = stack[stack.length - 1], ch = data[i];
      if (ch === '{') {
        if (f.table) return false;
        stack.push({cf:f.cf,uc:f.uc,fallback:0,skip:f.skip,awaitDest:!f.skip,ignorable:false,table:null,dest:null});
        i++; continue;
      }
      if (ch === '}') {
        if (stack.length === 1) { closed = true; i++; continue; }
        const done = stack.pop();
        if (done.table) {
          const t = done.table;
          if (t.type === 'normal' ? (t.r !== null || t.g !== null || t.b !== null) : (t.cssrgb || t.comps.length)) return false;
          if (tables[t.type] !== null) return false;
          tables[t.type] = t.slots;
        }
        i++; continue;
      }
      if (ch === '\\') {
        i++;
        if (i >= data.length) return false;
        const c = data[i];
        if (/[A-Za-z]/.test(c)) {
          const w = readWord();
          if (!w) return false;
          if (f.table) {
            const t = f.table;
            if (t.type === 'normal') {
              if (!['red','green','blue'].includes(w.word) || w.num === null || w.num < 0 || w.num > 255) return false;
              const key = w.word === 'red' ? 'r' : w.word === 'green' ? 'g' : 'b';
              if (t[key] !== null) return false;
              t[key] = w.num;
            } else if (w.word === 'cssrgb') {
              if (w.num !== null || t.cssrgb || t.comps.length) return false;
              t.cssrgb = true;
            } else if (w.word === 'c') {
              if (w.num === null || !t.cssrgb || t.comps.length >= 3 || w.num < 0 || w.num > 100000) return false;
              t.comps.push(w.num);
            } else return false;
            continue;
          }
          if (f.awaitDest) {
            f.awaitDest = false;
            if (tableDest.has(w.word) && stack.length === 2) {
              const type = w.word === 'colortbl' ? 'normal' : 'expanded';
              if (tables[type] !== null) return false;
              f.dest = w.word;
              f.table = type === 'normal' ? {type,slots:[],r:null,g:null,b:null} : {type,slots:[],cssrgb:false,comps:[]};
              continue;
            }
            if (f.ignorable || skipDest.has(w.word)) { f.skip = true; f.dest = w.word; continue; }
            f.dest = w.word;
          }
          if (f.skip) continue;
          if (w.word === 'cf') { if (w.num === null || w.num < 0 || w.num > 65535) return false; f.cf = w.num; continue; }
          if (w.word === 'uc') { if (w.num === null || w.num < 0 || w.num > 1024) return false; f.uc = w.num; continue; }
          if (w.word === 'u') {
            if (w.num === null || w.num < -32768 || w.num > 65535) return false;
            const code = w.num < 0 ? w.num + 65536 : w.num;
            if (!isWs(code)) { sawVisible = true; used.add(f.cf); }
            f.fallback = f.uc; continue;
          }
          if (w.word === 'plain') { f.cf = 0; f.uc = 1; continue; }
          if (w.word === 'bin') { if (w.num === null || w.num < 0 || i + w.num > data.length) return false; i += w.num; continue; }
          continue;
        }
        if (c === "'") {
          i++;
          const hex = data.slice(i, i + 2);
          if (!/^[0-9a-fA-F]{2}$/.test(hex)) return false;
          i += 2;
          if (f.table) return false;
          if (f.awaitDest) f.awaitDest = false;
          if (f.skip) continue;
          if (f.fallback > 0) { f.fallback--; continue; }
          if (!isWs(parseInt(hex, 16))) { sawVisible = true; used.add(f.cf); }
          continue;
        }
        i++;
        if (f.table) return false;
        if (f.awaitDest) { if (c === '*') { f.ignorable = true; continue; } f.awaitDest = false; }
        if (f.skip) continue;
        if (c === '*') continue;
        if (c === '\\' || c === '{' || c === '}' || c === '_' || c === '-') { sawVisible = true; used.add(f.cf); }
        continue;
      }
      const code = data.charCodeAt(i);
      i++;
      if (f.table) {
        if (code === 59) { if (!finishSlot(f.table)) return false; continue; }
        if (isWs(code)) continue;
        return false;
      }
      if (f.awaitDest) f.awaitDest = false;
      if (f.skip) continue;
      if (f.fallback > 0) { f.fallback--; continue; }
      if (isWs(code)) continue;
      sawVisible = true; used.add(f.cf);
    }
    if (!closed || stack.length !== 1 || !sawVisible || !used.size) return false;
    for (const index of used) {
      if (!Number.isSafeInteger(index) || index <= 0) return false;
      if (tables.expanded && index < tables.expanded.length && tables.expanded[index]) {
        const c = tables.expanded[index];
        if (c.r !== 60000 || c.g !== 60000 || c.b !== 60000) return false;
        continue;
      }
      if (tables.normal && index < tables.normal.length && tables.normal[index]) {
        const c = tables.normal[index];
        if (c.r !== 153 || c.g !== 153 || c.b !== 153) return false;
        continue;
      }
      return false;
    }
    return true;
  }
  const canonicalTarget = t => ({
    noteId: t.noteId, expectedParentNoteId: t.expectedParentNoteId, expectedTitle: t.expectedTitle,
    expectedColorIndex: t.expectedColorIndex, expectedBeforeRevision: t.expectedBeforeRevision,
    expectedBeforeCount: t.expectedBeforeCount, expectedBeforeFingerprint: t.expectedBeforeFingerprint,
    expectedBeforeCommentIds: t.expectedBeforeCommentIds,
    expectedBeforeLinkSources: Array.isArray(t.expectedBeforeLinkSources)
      ? t.expectedBeforeLinkSources.map(s => ({beforeIndex:s.beforeIndex, sourceNoteId:s.sourceNoteId})) : t.expectedBeforeLinkSources,
    requiredHeaders: Array.isArray(t.requiredHeaders) ? t.requiredHeaders.map(h => ({beforeIndex:h.beforeIndex, finalIndex:h.finalIndex, text:h.text})) : t.requiredHeaders,
    appendMarkdown: Array.isArray(t.appendMarkdown) ? t.appendMarkdown.map(m => ({text:m.text})) : t.appendMarkdown,
    appendKeyword: t.appendKeyword ? {text:t.appendKeyword.text,
      style:{fontName:t.appendKeyword.style?.fontName, fontSize:t.appendKeyword.style?.fontSize, textColor:t.appendKeyword.style?.textColor}} : null,
    finalOrder: t.finalOrder,
    trailingRemovals: Array.isArray(t.trailingRemovals) ? t.trailingRemovals.map(r => ({
      beforeIndex:r.beforeIndex, afterSortIndex:r.afterSortIndex, type:r.type, text:r.text,
      isKeyword:r.isKeyword, expectedCommentId:r.expectedCommentId})) : t.trailingRemovals,
    expectedFinalCount: t.expectedFinalCount, expectedFinalFingerprint: t.expectedFinalFingerprint, width: t.width ?? null
  });
  const canonicalBacklink = b => ({
    noteId: b.noteId, expectedParentNoteId: b.expectedParentNoteId, expectedTitle: b.expectedTitle,
    expectedColorIndex: b.expectedColorIndex, expectedBeforeRevision: b.expectedBeforeRevision,
    expectedBeforeCount: b.expectedBeforeCount, expectedBeforeFingerprint: b.expectedBeforeFingerprint,
    expectedBeforeCommentIds: b.expectedBeforeCommentIds, insertText: b.insertText, toIndex: b.toIndex,
    expectedFinalCount: b.expectedFinalCount, expectedFinalFingerprint: b.expectedFinalFingerprint
  });
  function computeSemanticDigest(job, digestFn) {
    if (typeof digestFn !== 'function') throw new TypeError('digestFn must be a function');
    const target = job && job.target && typeof job.target === 'object' ? canonicalTarget(job.target) : null;
    const backlinks = Array.isArray(job?.backlinks) ? job.backlinks.map(canonicalBacklink) : null;
    return digestFn(json([job?.schemaVersion, job?.mode, job?.databaseId, job?.studySetId, job?.templateName,
      job?.planSha256, job?.scopeSha256, job?.phase1Digest, target, backlinks]));
  }
  const dirOf = database => database + '/data/mnkb-revise/';
  const jobPathOf = (database, jobId) => dirOf(database) + 'revise/jobs/' + jobId + '.json';
  const registryPathOf = database => dirOf(database) + 'revise/registry.json';
  function assemble(control, params, identity, context, digest) {
    const values = get(control.options, OPTION_KEY);
    need(values, 'CONTROL_INVALID');
    const rawMeta = get(values, 'kbReviseMeta');
    need(typeof rawMeta === 'string' && rawMeta.length > 0 && rawMeta.length <= 262144, 'INVALID_PAYLOAD', 'meta');
    let meta;
    try { meta = JSON.parse(rawMeta); } catch (_) { throw fail('INVALID_PAYLOAD', 'malformed meta'); }
    fields(meta, META_FIELDS);
    need(Object.keys(identity).every(k => identity[k] === meta[k]), 'IDENTITY_MISMATCH');
    const issued = Date.parse(meta.issuedAt), expires = Date.parse(meta.expiresAt);
    need(Number.isFinite(issued) && Number.isFinite(expires) && expires > Date.now() && issued < expires, 'EXPIRED');
    need(Number.isSafeInteger(meta.chunkCount) && meta.chunkCount >= 1 && meta.chunkCount <= 999, 'CHUNK_COUNT');
    const keys = typeof values.allKeys === 'function' ? Array.from(values.allKeys()) : Object.keys(values);
    const chunks = keys.filter(k => k.startsWith('kbReviseChunk_'));
    need(meta.chunkCount === Number(params.chunkCount) && chunks.length === meta.chunkCount, 'CHUNK_COUNT');
    let payload = '';
    for (let i = 0; i < meta.chunkCount; i++) {
      const part = get(values, 'kbReviseChunk_' + String(i).padStart(3,'0'));
      need(typeof part === 'string' && part.length > 0 && bytes(part) <= 262144, 'CHUNK_INVALID');
      payload += part;
      need(bytes(payload) <= 2097152, 'SIZE_MISMATCH');
    }
    need(meta.totalBytes === bytes(payload) && meta.totalBytes <= 2097152, 'SIZE_MISMATCH');
    need(digest(payload) === meta.payloadSha256 && meta.payloadSha256 === params.payloadSha256, 'PAYLOAD_SHA256');
    let job;
    try { job = JSON.parse(payload); } catch (_) { throw fail('INVALID_PAYLOAD', 'malformed job'); }
    fields(job, JOB_FIELDS);
    need(job.schemaVersion === 1 && job.jobId === identity.jobId && job.studySetId === context.studySetId &&
      job.controlNoteId === context.anchorId && job.databaseId === context.database, 'IDENTITY_MISMATCH');
    need(job.mode === 'revise_existing_v1' && job.allowSummary === false &&
      typeof job.templateName === 'string' && hasOwn(roleColors, job.templateName), 'INVALID_PAYLOAD');
    need(nonempty(job.proofPermitId) && job.proofPermitId.length <= 200 && sha256.test(job.planSha256) &&
      sha256.test(job.scopeSha256) && sha256.test(job.phase1Digest) && sha256.test(job.semanticPlanSha256), 'INVALID_PAYLOAD', 'permit');
    need(meta.proofPermitId === job.proofPermitId && meta.planSha256 === job.planSha256 &&
      meta.scopeSha256 === job.scopeSha256 && meta.phase1Digest === job.phase1Digest &&
      meta.semanticPlanSha256 === job.semanticPlanSha256 && meta.studySetId === job.studySetId &&
      meta.controlNoteId === job.controlNoteId, 'IDENTITY_MISMATCH');
    return {meta, job, values};
  }
  function checkApproval(job, meta, context, deps) {
    if (typeof deps.readTrustedApproval === 'function') {
      let approval = null;
      try { approval = deps.readTrustedApproval(job.proofPermitId); }
      catch (_) { throw fail('APPROVAL_MISMATCH', 'approval read failed'); }
      need(approval && typeof approval === 'object' && !Array.isArray(approval), 'APPROVAL_MISMATCH', 'missing');
      const expected = {databaseId:context.database, studySetId:context.studySetId, controlNoteId:context.anchorId,
        targetNoteId:job.target && job.target.noteId, expectedParentNoteId:job.target && job.target.expectedParentNoteId,
        protocolVersion:PROTOCOL_VERSION, planSha256:job.planSha256, scopeSha256:job.scopeSha256,
        phase1Digest:job.phase1Digest, semanticPlanSha256:job.semanticPlanSha256, expiresAt:meta.expiresAt};
      for (const [key, value] of Object.entries(expected)) need(approval[key] === value, 'APPROVAL_MISMATCH', key);
      return 'trusted_approval_record';
    }
    return 'bridge_authenticated_session';
  }
  function loadTemplateHeaders(job, deps, context) {
    const types = deps.getTemplate()?.types;
    const templateId = types?.[job.templateName]?.templateNoteId;
    need(typeof templateId === 'string' && templateId.length > 0 && templateId !== context.anchorId &&
      templateId !== job.target?.noteId, 'TEMPLATE_RTF_MISSING', 'template');
    const template = deps.getNote(templateId);
    need(template && String(template.noteId) === String(templateId), 'TEMPLATE_RTF_MISSING', 'template card');
    const rows = commentsOf(template);
    const names = [roleFirstHeaders[job.templateName], '相关思考', '相关链接', '应用'];
    const rtf = {};
    for (const name of names) {
      const matches = rows.filter(r => r.type === 'HtmlNote' && decodeNativeText(r.text) === name);
      const data = matches.length === 1 ? richOf(matches[0]) : null;
      need(typeof data === 'string' && data.length > 0, 'TEMPLATE_RTF_MISSING', name);
      rtf[name] = data;
    }
    return {templateId, headers:names, rtf};
  }
  function validateTargetShape(target, templateName) {
    fields(target, TARGET_FIELDS);
    need(nonempty(target.noteId) && nonempty(target.expectedParentNoteId) && typeof target.expectedTitle === 'string' &&
      Number.isSafeInteger(target.expectedColorIndex) && target.expectedColorIndex >= 0 && target.expectedColorIndex <= 15, 'INVALID_PAYLOAD', 'target shell');
    need(typeof target.expectedBeforeRevision === 'string' && target.expectedBeforeRevision.length > 0 &&
      Number.isSafeInteger(target.expectedBeforeCount) && target.expectedBeforeCount >= 0 &&
      sha256.test(target.expectedBeforeFingerprint) && sha256.test(target.expectedFinalFingerprint), 'INVALID_PAYLOAD', 'target base');
    need(Array.isArray(target.expectedBeforeCommentIds) && target.expectedBeforeCommentIds.length === target.expectedBeforeCount &&
      target.expectedBeforeCommentIds.every(id => id === null || (typeof id === 'string' && id.length > 0)), 'INVALID_PAYLOAD', 'commentIds');
    need(Array.isArray(target.expectedBeforeLinkSources), 'INVALID_PAYLOAD');
    const links = new Set();
    for (const source of target.expectedBeforeLinkSources) {
      fields(source, 'beforeIndex sourceNoteId');
      need(Number.isSafeInteger(source.beforeIndex) && source.beforeIndex >= 0 && source.beforeIndex < target.expectedBeforeCount &&
        nonempty(source.sourceNoteId) && !links.has(source.beforeIndex), 'INVALID_PAYLOAD', 'link sources');
      links.add(source.beforeIndex);
    }
    const official = [roleFirstHeaders[templateName], '相关思考', '相关链接', '应用'];
    need(Array.isArray(target.requiredHeaders) && target.requiredHeaders.length === 4, 'INVALID_PAYLOAD', 'headers');
    const names = [], after = [];
    for (const header of target.requiredHeaders) {
      fields(header, 'beforeIndex finalIndex text');
      need(Number.isSafeInteger(header.beforeIndex) && header.beforeIndex >= 0 && header.beforeIndex < target.expectedBeforeCount &&
        Number.isSafeInteger(header.finalIndex) && header.finalIndex >= 0 && typeof header.text === 'string', 'INVALID_PAYLOAD', 'header');
      names.push(header.text); after.push(header.finalIndex);
    }
    let ordinal = -1;
    for (const name of official) {
      const at = names.indexOf(name);
      need(at >= 0 && at > ordinal, 'INVALID_PAYLOAD', 'header layout');
      ordinal = at;
    }
    need(names.every(name => official.includes(name)), 'INVALID_PAYLOAD', 'header layout');
    need(Array.isArray(target.appendMarkdown), 'INVALID_PAYLOAD');
    for (const item of target.appendMarkdown) { fields(item, 'text'); need(nonempty(item.text), 'INVALID_PAYLOAD', 'markdown'); }
    const keyword = target.appendKeyword ?? null;
    if (keyword !== null) {
      fields(keyword, 'text style');
      need(nonempty(keyword.text) && /^关键词：\s*\S/.test(keyword.text) && !/[\r\n#]|\*\*/.test(keyword.text), 'KEYWORD_INVALID', 'append text');
      fields(keyword.style, 'fontName fontSize textColor');
      need(keyword.style.fontName === gray.fontName && keyword.style.fontSize === gray.fontSize && keyword.style.textColor === gray.textColor, 'KEYWORD_INVALID', 'append style');
    }
    const M = target.expectedBeforeCount + target.appendMarkdown.length + (keyword ? 1 : 0);
    need(Array.isArray(target.finalOrder) && target.finalOrder.length === M && Number.isSafeInteger(target.expectedFinalCount) && target.expectedFinalCount >= 1, 'FINAL_ORDER_INVALID');
    const seen = new Set();
    for (const oldIdx of target.finalOrder) {
      need(Number.isSafeInteger(oldIdx) && oldIdx >= 0 && oldIdx < M && !seen.has(oldIdx), 'FINAL_ORDER_INVALID');
      seen.add(oldIdx);
    }
    need(Array.isArray(target.trailingRemovals) && target.expectedFinalCount + target.trailingRemovals.length === M, 'TRAILING_REMOVAL_INVALID');
    need(after.every(index => index < target.expectedFinalCount), 'FINAL_ORDER_INVALID');
    const removals = new Set();
    for (const rem of target.trailingRemovals) {
      fields(rem, 'beforeIndex afterSortIndex type text isKeyword expectedCommentId');
      need(Number.isSafeInteger(rem.beforeIndex) && rem.beforeIndex >= 0 && rem.beforeIndex < target.expectedBeforeCount &&
        Number.isSafeInteger(rem.afterSortIndex) && rem.afterSortIndex >= target.expectedFinalCount && rem.afterSortIndex < M &&
        typeof rem.type === 'string' && typeof rem.text === 'string' && typeof rem.isKeyword === 'boolean' &&
        (rem.expectedCommentId === null || nonempty(rem.expectedCommentId)) && !removals.has(rem.afterSortIndex) &&
        target.finalOrder[rem.afterSortIndex] === rem.beforeIndex, 'TRAILING_REMOVAL_INVALID');
      removals.add(rem.afterSortIndex);
    }
    need(removals.size === M - target.expectedFinalCount, 'TRAILING_REMOVAL_INVALID');
    for (let index = target.expectedFinalCount; index < M; index++) need(removals.has(index), 'TRAILING_REMOVAL_INVALID');
    for (const header of target.requiredHeaders) need(target.finalOrder[header.finalIndex] === header.beforeIndex, 'FINAL_ORDER_INVALID');
    const width = target.width ?? null;
    need(width === null || (Number.isSafeInteger(width) && width > 0 && width <= 10000), 'INVALID_PAYLOAD', 'width');
    return {M, keyword};
  }
  function validateJobShape(job) {
    need(Array.isArray(job.backlinks), 'INVALID_PAYLOAD');
    const info = validateTargetShape(job.target, job.templateName);
    const ids = new Set();
    for (const bl of job.backlinks) {
      fields(bl, BACKLINK_FIELDS);
      need(nonempty(bl.noteId) && bl.noteId !== job.target.noteId && bl.noteId !== job.controlNoteId && !ids.has(bl.noteId) &&
        nonempty(bl.expectedParentNoteId) && typeof bl.expectedTitle === 'string' && Number.isSafeInteger(bl.expectedColorIndex) &&
        bl.expectedColorIndex >= 0 && bl.expectedColorIndex <= 15, 'BACKLINK_INVALID', 'shell');
      ids.add(bl.noteId);
      need(typeof bl.expectedBeforeRevision === 'string' && bl.expectedBeforeRevision.length > 0 &&
        Number.isSafeInteger(bl.expectedBeforeCount) && bl.expectedBeforeCount >= 0 &&
        sha256.test(bl.expectedBeforeFingerprint) && sha256.test(bl.expectedFinalFingerprint), 'BACKLINK_INVALID', 'base');
      need(Array.isArray(bl.expectedBeforeCommentIds) && bl.expectedBeforeCommentIds.length === bl.expectedBeforeCount &&
        bl.expectedBeforeCommentIds.every(id => id === null || (typeof id === 'string' && id.length > 0)), 'BACKLINK_INVALID', 'commentIds');
      need(bl.insertText === 'marginnote4app://note/' + job.target.noteId, 'BACKLINK_INVALID', 'insertText');
      need(Number.isSafeInteger(bl.toIndex) && bl.toIndex >= 0 && bl.toIndex <= bl.expectedBeforeCount, 'BACKLINK_INVALID', 'toIndex');
      need(bl.expectedFinalCount === bl.expectedBeforeCount + 1, 'BACKLINK_INVALID', 'finalCount');
    }
    const resume = job.resumeFrom ?? null;
    if (resume !== null) {
      fields(resume, RESUME_FIELDS);
      need(kbrev.test(resume.priorJobId || '') && rpcRe.test(resume.priorExecuteRpcId || '') &&
        (resume.priorJournalSha256 === null || sha256.test(resume.priorJournalSha256 || '')) &&
        typeof resume.skipCompletedTarget === 'boolean', 'RESUME_INVALID');
    }
    return {...info, resume};
  }
  function validateTargetBaseline(note, target, template, context, deps) {
    need(note && String(note.noteId) === String(target.noteId) && String(note.notebookId) === context.studySetId && !note.summary &&
      note.parentNote && String(note.parentNote.noteId) === String(target.expectedParentNoteId) &&
      note.noteTitle === target.expectedTitle && Number(note.colorIndex) === target.expectedColorIndex, 'TARGET_STATE_MISMATCH', 'shell');
    const state = stateOf(note, target.noteId), rows = commentsOf(note);
    need(state.revision === target.expectedBeforeRevision && state.comments.length === target.expectedBeforeCount &&
      rows.length === target.expectedBeforeCount, 'TARGET_STATE_MISMATCH', 'revision/count');
    commentIdsMatch(state, target.expectedBeforeCommentIds, 'TARGET_STATE_MISMATCH');
    need(fingerprint(rows, deps.digest) === target.expectedBeforeFingerprint, 'TARGET_STATE_MISMATCH', fingerprintDiag(rows));
    const headerByText = new Map(target.requiredHeaders.map(h => [h.text, h]));
    for (const name of template.headers) {
      const header = headerByText.get(name);
      need(header, 'TEMPLATE_RTF_MISMATCH', name);
      const row = rows[header.beforeIndex];
      need(row && row.type === 'HtmlNote' && decodeNativeText(row.text) === name && richOf(row) === template.rtf[name], 'TEMPLATE_RTF_MISMATCH', name);
    }
    const sources = new Map(target.expectedBeforeLinkSources.map(s => [s.beforeIndex, s.sourceNoteId]));
    for (const [index] of sources) need(rows[index] && rows[index].type === 'LinkNote', 'LINK_SOURCE_MISMATCH', String(index));
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].type !== 'LinkNote') continue;
      const expected = sources.get(i);
      need(typeof expected === 'string' && String(rows[i].noteid) === expected, 'LINK_SOURCE_MISMATCH', String(i));
    }
    const firstHeaderIndex = Math.min(...target.requiredHeaders.map(h => h.beforeIndex));
    const headerIndices = new Set(target.requiredHeaders.map(h => h.beforeIndex));
    const protectedSet = new Set();
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (i < firstHeaderIndex || headerIndices.has(i) || ['LinkNote','PaintNote','ImageNote','AudioNote'].includes(row.type) ||
        nonEmptyValue(row.medialst) || nonEmptyValue(row.paint) || nonEmptyValue(row.handwriting)) protectedSet.add(i);
    }
    let tokens;
    try { tokens = orderTokens(note); } catch (_) { throw fail('STATE_UNAVAILABLE', 'order'); }
    need(tokens.length === rows.length, 'STATE_UNAVAILABLE', 'order length');
    return {rows, state, tokens, protectedSet, firstHeaderIndex, headerIndices};
  }
  function validateProtection(job, baseline, template, deps) {
    const target = job.target, rows = baseline.rows, N0 = target.expectedBeforeCount,
      M = target.finalOrder.length, expectedFinal = target.expectedFinalCount;
    const dest = new Array(M);
    target.finalOrder.forEach((oldIdx, newIdx) => { dest[oldIdx] = newIdx; });
    for (const i of baseline.protectedSet) need(dest[i] !== undefined && dest[i] < expectedFinal, 'PROTECTED_SLOT', 'deleted ' + i);
    for (let i = 0; i < baseline.firstHeaderIndex; i++) need(target.finalOrder[i] === i, 'PROTECTED_SLOT', 'pinned ' + i);
    const firstThree = template.headers.slice(0, 3).map(name => target.requiredHeaders.find(h => h.text === name));
    const bucketOriginal = index => firstThree.filter(h => h.beforeIndex <= index).length;
    const bucketFinal = index => firstThree.filter(h => h.finalIndex <= index).length;
    const buckets = new Map();
    for (const i of baseline.protectedSet) {
      const bucket = bucketOriginal(i), finalIndex = dest[i];
      need(bucketFinal(finalIndex) === bucket, 'PROTECTED_SLOT', 'bucket ' + i);
      if (!buckets.has(bucket)) buckets.set(bucket, []);
      buckets.get(bucket).push([i, finalIndex]);
    }
    for (const items of buckets.values()) {
      items.sort((a,b) => a[0] - b[0]);
      for (let i = 1; i < items.length; i++) need(items[i-1][1] < items[i][1], 'PROTECTED_SLOT', 'order');
    }
    const keywordRows = rows.flatMap((row, i) => row.type === 'HtmlNote' && /^关键词(?:：|$)/.test(decodeNativeText(row.text).trim()) ? [i] : []);
    for (const rem of target.trailingRemovals) {
      const row = rows[rem.beforeIndex];
      need(row && row.type === rem.type && commentText(row) === rem.text, 'TRAILING_REMOVAL_INVALID', 'row');
      const actualId = baseline.state.comments[rem.beforeIndex]?.commentId;
      need(rem.expectedCommentId === (typeof actualId === 'string' && actualId.length > 0 ? actualId : null), 'TRAILING_REMOVAL_INVALID', 'commentId');
      need(!baseline.protectedSet.has(rem.beforeIndex), 'PROTECTED_SLOT', 'removal');
      if (rem.isKeyword) {
        need(target.appendKeyword != null, 'KEYWORD_INVALID', 'missing appendKeyword');
        need(keywordRows.length === 1 && keywordRows[0] === rem.beforeIndex, 'KEYWORD_INVALID', 'duplicate keyword');
        need(row.type === 'HtmlNote' && /^关键词：\s*\S/.test(decodeNativeText(row.text).trim()), 'KEYWORD_INVALID', 'keyword text');
        for (const key of ['link','paint','handwriting','url','medialst']) need(!nonEmptyValue(row[key]), 'KEYWORD_INVALID', key);
        need(typeof row.html !== 'string' || !/<a\b[^>]*\bhref\s*=/i.test(row.html), 'KEYWORD_INVALID', 'html href');
      } else need(rem.type === 'TextNote', 'TRAILING_REMOVAL_INVALID', 'type');
    }
    const finalRows = target.finalOrder.slice(0, expectedFinal).map(pre => {
      if (pre < N0) return {type:rows[pre].type, text:commentText(rows[pre])};
      if (pre < N0 + target.appendMarkdown.length) return {type:'TextNote', text:target.appendMarkdown[pre - N0].text};
      need(target.appendKeyword != null, 'FINAL_ORDER_INVALID', 'keyword index');
      return {type:'HtmlNote', text:target.appendKeyword.text};
    });
    need(fingerprint(finalRows, deps.digest) === target.expectedFinalFingerprint, 'TARGET_FINAL_FINGERPRINT_MISMATCH');
    return {dest, M};
  }
  function validateBacklinkBaseline(note, bl, job, context, deps) {
    need(note && String(note.noteId) === String(bl.noteId) && String(note.notebookId) === context.studySetId && !note.summary &&
      note.parentNote && String(note.parentNote.noteId) === String(bl.expectedParentNoteId) &&
      note.noteTitle === bl.expectedTitle && Number(note.colorIndex) === bl.expectedColorIndex, 'BACKLINK_INVALID', 'shell');
    const state = stateOf(note, bl.noteId), rows = commentsOf(note);
    need(state.revision === bl.expectedBeforeRevision && state.comments.length === bl.expectedBeforeCount &&
      rows.length === bl.expectedBeforeCount, 'BACKLINK_INVALID', 'revision/count');
    commentIdsMatch(state, bl.expectedBeforeCommentIds, 'BACKLINK_INVALID');
    need(fingerprint(rows, deps.digest) === bl.expectedBeforeFingerprint, 'BACKLINK_INVALID', fingerprintDiag(rows));
    const apps = rows.flatMap((row, i) => row.type === 'HtmlNote' && decodeNativeText(row.text) === '应用' ? [i] : []);
    need(apps.length === 1, 'BACKLINK_INVALID', 'application header');
    const start = apps[0] + 1;
    let end = rows.length;
    for (let i = start; i < rows.length; i++) if (rows[i].type === 'HtmlNote') { end = i; break; }
    need(bl.toIndex === end, 'BACKLINK_POSITION_MISMATCH', 'toIndex');
    for (let i = start; i < end; i++) {
      const row = rows[i];
      if (!row || !['TextNote','LinkNote'].includes(row.type)) continue;
      if (row.hidden || row.excerpt || row.summary || row.summaryLink || row.isSummaryLink) continue;
      need(!hasNoteTarget(commentText(row), job.target.noteId), 'BACKLINK_DUPLICATE_TARGET', 'existing target');
    }
    const finalRows = rows.map(row => ({type:row.type, text:commentText(row)}));
    finalRows.splice(bl.toIndex, 0, {type:'TextNote', text:bl.insertText});
    need(bl.expectedFinalCount === rows.length + 1 && fingerprint(finalRows, deps.digest) === bl.expectedFinalFingerprint, 'BACKLINK_INVALID', 'final fingerprint');
    let tokens;
    try { tokens = orderTokens(note); } catch (_) { throw fail('STATE_UNAVAILABLE', 'order'); }
    need(tokens.length === rows.length, 'STATE_UNAVAILABLE', 'order length');
    return {rows, state, tokens, appStart:start, appEnd:end};
  }
  function requireCapabilities(note, opts) {
    need(note && typeof note.commentState === 'function', 'CAPABILITY_MISSING', 'commentState');
    if (opts.markdown) need(typeof note.appendMarkdownComment === 'function', 'CAPABILITY_MISSING', 'appendMarkdownComment');
    if (opts.sort) need(typeof note.sortCommentsByNewIndices === 'function', 'CAPABILITY_MISSING', 'sortCommentsByNewIndices');
    if (opts.remove) need(typeof note.removeCommentByIndex === 'function', 'CAPABILITY_MISSING', 'removeCommentByIndex');
    if (opts.rich) need(typeof note.appendRichTextComment === 'function', 'CAPABILITY_MISSING', 'appendRichTextComment');
  }
  function widthReadback(note, width, deps) {
    if (width == null) return null;
    let value = null;
    if (typeof deps.getCardWidth === 'function') value = deps.getCardWidth(note, width);
    else for (const key of ['width','mindMapWidth','noteWidth','nodeWidth']) if (note && note[key] != null) { value = note[key]; break; }
    if (value == null) return null;
    need(Number(value) === width, 'WIDTH_VERIFY_FAILED');
    return Number(value);
  }
  function verifyTargetFinal(note, job, template, context, deps, expectedTokens) {
    const target = job.target, M = target.finalOrder.length;
    need(note && String(note.noteId) === String(target.noteId) && String(note.notebookId) === context.studySetId && !note.summary &&
      note.parentNote && String(note.parentNote.noteId) === String(target.expectedParentNoteId) &&
      note.noteTitle === target.expectedTitle && Number(note.colorIndex) === target.expectedColorIndex, 'TARGET_VERIFY_FAILED', 'shell');
    const state = stateOf(note, target.noteId), rows = commentsOf(note);
    need(state.comments.length === target.expectedFinalCount && rows.length === target.expectedFinalCount, 'TARGET_VERIFY_FAILED', 'count');
    need(fingerprint(rows, deps.digest) === target.expectedFinalFingerprint, 'TARGET_VERIFY_FAILED', fingerprintDiag(rows));
    let tokens = null;
    try { tokens = orderTokens(note); } catch (_) { throw fail('TARGET_VERIFY_FAILED', 'order'); }
    need(tokens.length === rows.length, 'TARGET_VERIFY_FAILED', 'order length');
    if (expectedTokens) need(same(tokens, expectedTokens), 'TARGET_VERIFY_FAILED', 'tokens');
    const dest = new Array(M);
    target.finalOrder.forEach((oldIdx, newIdx) => { dest[oldIdx] = newIdx; });
    const headerByText = new Map(target.requiredHeaders.map(h => [h.text, h]));
    for (const name of template.headers) {
      const header = headerByText.get(name);
      need(header && header.finalIndex < rows.length, 'TEMPLATE_RTF_MISMATCH', name);
      const row = rows[header.finalIndex];
      need(row && row.type === 'HtmlNote' && decodeNativeText(row.text) === name && richOf(row) === template.rtf[name], 'TEMPLATE_RTF_MISMATCH', name);
    }
    const N0 = target.expectedBeforeCount;
    for (let j = 0; j < target.appendMarkdown.length; j++) {
      const position = dest[N0 + j];
      need(position !== undefined && position < target.expectedFinalCount, 'TARGET_VERIFY_FAILED', 'markdown position');
      const row = rows[position];
      need(row && row.type === 'TextNote' && decodeNativeText(row.text) === target.appendMarkdown[j].text && row.markdown === true, 'TARGET_VERIFY_FAILED', 'markdown');
    }
    let keywordGray = null;
    if (target.appendKeyword != null) {
      const position = dest[N0 + target.appendMarkdown.length];
      need(position !== undefined && position < target.expectedFinalCount, 'TARGET_VERIFY_FAILED', 'keyword position');
      const row = rows[position];
      need(row && row.type === 'HtmlNote' && decodeNativeText(row.text) === target.appendKeyword.text, 'TARGET_VERIFY_FAILED', 'keyword');
      const rtf = richOf(row);
      need(typeof rtf === 'string' && rtfForegroundGray(rtf), 'KEYWORD_GRAY_UNVERIFIED');
      keywordGray = true;
    }
    const width = widthReadback(note, target.width ?? null, deps);
    const styleAudit = {templateRtfVerified:true, headerRtfCount:4, headerRtfMatched:4,
      keywordGrayVerified:keywordGray, markdownAllTrue:true, widthVerified:width};
    return {revision:state.revision, slotCount:rows.length, contentSha256:fingerprint(rows, deps.digest), styleAudit, tokens, width};
  }
  function verifyBacklinkFinal(note, bl, context, deps, expectedTokens) {
    need(note && String(note.noteId) === String(bl.noteId) && String(note.notebookId) === context.studySetId && !note.summary &&
      note.parentNote && String(note.parentNote.noteId) === String(bl.expectedParentNoteId) &&
      note.noteTitle === bl.expectedTitle && Number(note.colorIndex) === bl.expectedColorIndex, 'BACKLINK_VERIFY_FAILED', 'shell');
    const state = stateOf(note, bl.noteId), rows = commentsOf(note);
    need(state.comments.length === bl.expectedFinalCount && rows.length === bl.expectedFinalCount, 'BACKLINK_VERIFY_FAILED', 'count');
    need(fingerprint(rows, deps.digest) === bl.expectedFinalFingerprint, 'BACKLINK_VERIFY_FAILED', fingerprintDiag(rows));
    let tokens = null;
    try { tokens = orderTokens(note); } catch (_) { throw fail('BACKLINK_VERIFY_FAILED', 'order'); }
    if (expectedTokens) need(same(tokens, expectedTokens), 'BACKLINK_VERIFY_FAILED', 'tokens');
    const row = rows[bl.toIndex];
    need(row && row.type === 'TextNote' && decodeNativeText(row.text) === bl.insertText && row.markdown === true, 'BACKLINK_VERIFY_FAILED', 'insert');
    return {revision:state.revision, slotCount:rows.length, contentSha256:fingerprint(rows, deps.digest), styleAudit:{markdownAllTrue:true}, tokens};
  }
  function widthResultOf(raw, width) {
    if (!raw || typeof raw !== 'object' || raw.ok !== true || raw.applied === false || raw.state === 'skipped') return null;
    return {requested:width, updated:Number(raw.updated) || 0, changed:raw.changed === true, unchanged:raw.unchanged === true, reason:raw.reason || null};
  }
  function executeTargetCheckpoint(job, target, template, context, deps, precheck, timing) {
    const note = deps.getNote(target.noteId);
    need(note, 'TARGET_UNAVAILABLE');
    const live = validateTargetBaseline(note, target, template, context, deps);
    need(same(live.tokens, precheck.tokens), 'TARGET_STATE_CHANGED');
    const rowsFn = () => commentsOf(note);
    let tokens = live.tokens.slice(), len = target.expectedBeforeCount;
    for (const item of target.appendMarkdown) {
      const started = Date.now();
      note.appendMarkdownComment(item.text);
      timing.targetAppend += Date.now() - started;
      const rows = rowsFn();
      need(rows.length === len + 1, 'APPEND_UNVERIFIED', 'markdown length');
      const cur = orderTokens(note);
      need(cur.length === len + 1 && same(cur.slice(0, len), tokens), 'APPEND_UNVERIFIED', 'markdown prefix');
      const tail = rows[len];
      need(tail && tail.type === 'TextNote' && decodeNativeText(tail.text) === item.text && tail.markdown === true, 'APPEND_UNVERIFIED', 'markdown tail');
      tokens = cur; len++;
    }
    if (target.appendKeyword != null) {
      const started = Date.now();
      note.appendRichTextComment(target.appendKeyword.text, target.appendKeyword.style);
      timing.targetAppend += Date.now() - started;
      const rows = rowsFn();
      need(rows.length === len + 1, 'APPEND_UNVERIFIED', 'keyword length');
      const cur = orderTokens(note);
      need(cur.length === len + 1 && same(cur.slice(0, len), tokens), 'APPEND_UNVERIFIED', 'keyword prefix');
      const tail = rows[len];
      need(tail && tail.type === 'HtmlNote' && decodeNativeText(tail.text) === target.appendKeyword.text, 'APPEND_UNVERIFIED', 'keyword tail');
      const rtf = richOf(tail);
      need(typeof rtf === 'string' && rtfForegroundGray(rtf), 'KEYWORD_GRAY_UNVERIFIED');
      tokens = cur; len++;
    }
    const M = len;
    need(M === target.finalOrder.length, 'APPEND_UNVERIFIED', 'total count');
    need(same(tokens.slice(0, target.expectedBeforeCount), precheck.tokens), 'TARGET_STATE_CHANGED');
    const preSortTokens = tokens, destinations = new Array(M);
    for (let newIdx = 0; newIdx < M; newIdx++) destinations[target.finalOrder[newIdx]] = newIdx;
    let afterSort = preSortTokens;
    if (!target.finalOrder.every((oldIdx, newIdx) => oldIdx === newIdx)) {
      const started = Date.now();
      note.sortCommentsByNewIndices(destinations);
      timing.targetSort += Date.now() - started;
      const rows = rowsFn();
      need(rows.length === M, 'ORDER_UNVERIFIED', 'length');
      afterSort = orderTokens(note);
      need(afterSort.length === M && same(afterSort, target.finalOrder.map(i => preSortTokens[i])), 'ORDER_UNVERIFIED', 'sequence');
    }
    let curTokens = afterSort.slice(), curRows = rowsFn();
    const removals = target.trailingRemovals.slice().sort((a,b) => b.afterSortIndex - a.afterSortIndex);
    for (const rem of removals) {
      const index = rem.afterSortIndex;
      need(curRows.length === index + 1, 'REMOVE_UNVERIFIED', 'length before');
      const row = curRows[index];
      const expectedToken = rem.beforeIndex < target.expectedBeforeCount ? precheck.tokens[rem.beforeIndex] : preSortTokens[rem.beforeIndex];
      need(curTokens[index] === expectedToken && row && row.type === rem.type && commentText(row) === rem.text, 'REMOVE_UNVERIFIED', 'slot identity');
      const started = Date.now();
      note.removeCommentByIndex(index);
      timing.targetRemove += Date.now() - started;
      const nextRows = rowsFn();
      need(nextRows.length === index, 'REMOVE_UNVERIFIED', 'length after');
      const nextTokens = orderTokens(note);
      need(nextTokens.length === index && same(nextTokens, curTokens.slice(0, index)), 'REMOVE_UNVERIFIED', 'remaining sequence');
      curRows = nextRows; curTokens = nextTokens;
    }
    need(curRows.length === target.expectedFinalCount && curTokens.length === target.expectedFinalCount, 'REMOVE_UNVERIFIED', 'final count');
    need(same(curTokens, target.finalOrder.slice(0, target.expectedFinalCount).map(i => preSortTokens[i])), 'REMOVE_UNVERIFIED', 'final sequence');
    let widthResult = null;
    if (target.width != null) {
      need(typeof deps.setCardWidth === 'function', 'CAPABILITY_MISSING', 'setCardWidth');
      widthResult = widthResultOf(deps.setCardWidth(note, target.width), target.width);
      need(widthResult, 'WIDTH_FAILED');
    }
    return {preSortTokens, afterSort, destinations, widthResult};
  }
  function executeBacklinkCheckpoint(bl, job, context, deps, precheck, timing) {
    const note = deps.getNote(bl.noteId);
    need(note, 'BACKLINK_INVALID', 'missing');
    const live = validateBacklinkBaseline(note, bl, job, context, deps);
    need(same(live.tokens, precheck.tokens), 'BACKLINK_STATE_CHANGED');
    const rowsFn = () => commentsOf(note), len = bl.expectedBeforeCount;
    const started = Date.now();
    note.appendMarkdownComment(bl.insertText);
    timing.backlinks += Date.now() - started;
    const rows = rowsFn();
    need(rows.length === len + 1, 'BACKLINK_APPEND_UNVERIFIED', 'length');
    const cur = orderTokens(note);
    need(cur.length === len + 1 && same(cur.slice(0, len), live.tokens), 'BACKLINK_APPEND_UNVERIFIED', 'prefix');
    const tail = rows[len];
    need(tail && tail.type === 'TextNote' && decodeNativeText(tail.text) === bl.insertText && tail.markdown === true, 'BACKLINK_APPEND_UNVERIFIED', 'tail');
    let afterTokens = cur;
    if (bl.toIndex < bl.expectedBeforeCount) {
      const destinations = new Array(len + 1);
      for (let oldIdx = 0; oldIdx < len; oldIdx++) destinations[oldIdx] = oldIdx < bl.toIndex ? oldIdx : oldIdx + 1;
      destinations[len] = bl.toIndex;
      const sortStarted = Date.now();
      note.sortCommentsByNewIndices(destinations);
      timing.backlinks += Date.now() - sortStarted;
      const sortedRows = rowsFn();
      need(sortedRows.length === len + 1, 'BACKLINK_ORDER_UNVERIFIED', 'length');
      const sorted = orderTokens(note);
      const expected = live.tokens.slice();
      expected.splice(bl.toIndex, 0, cur[len]);
      need(same(sorted, expected), 'BACKLINK_ORDER_UNVERIFIED', 'sequence');
      afterTokens = sorted;
    } else need(bl.toIndex === len, 'BACKLINK_POSITION_MISMATCH');
    return {preTokens:live.tokens, afterTokens};
  }
  function captureObserved(result, current, deps) {
    try {
      const row = current && current.row;
      if (!row) return;
      const note = deps.getNote(row.noteId);
      if (!note) return;
      const state = typeof note.commentState === 'function' ? note.commentState() : null;
      const rows = Array.from(note.comments || []);
      row.observedRevision = state && state.ok ? state.revision : null;
      row.observedSlotCount = rows.length;
      row.observedContentSha256 = fingerprint(rows, deps.digest);
    } catch (_) { /* Observed diagnostics are best effort. */ }
  }
  return {OPTION_KEY, PROTOCOL_VERSION, gray, roleColors, roleFirstHeaders, META_FIELDS, JOB_FIELDS, TARGET_FIELDS, BACKLINK_FIELDS, RESUME_FIELDS, sha256, kbrev, rpcRe, json, canonicalJson, get, same, hasOwn, bytes, nonempty, isNull, nonEmptyValue, fingerprint, summaryCard, fail, need, fields, commentsOf, richOf, decodeNativeText, commentText, fingerprintDiag, hasNoteTarget, stateOf, commentIdsMatch, rtfForegroundGray, canonicalTarget, canonicalBacklink, computeSemanticDigest, dirOf, jobPathOf, registryPathOf, assemble, checkApproval, loadTemplateHeaders, validateTargetShape, validateJobShape, validateTargetBaseline, validateProtection, validateBacklinkBaseline, requireCapabilities, widthReadback, verifyTargetFinal, verifyBacklinkFinal, widthResultOf, executeTargetCheckpoint, executeBacklinkCheckpoint, orderTokens, captureObserved};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseProofBatchRules;
