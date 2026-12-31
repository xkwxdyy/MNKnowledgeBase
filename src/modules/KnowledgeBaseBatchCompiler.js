// v1 creates only new native cards. An uncertain allocation permanently blocks automatic recreation.
var KnowledgeBaseBatchCompiler = (() => {
  'use strict';
  const gray = {fontName:'PingFangSC-Regular', fontSize:13, textColor:'#999999'};
  const json = JSON.stringify;
  const get = (o,k) => typeof o?.objectForKey === 'function' ? o.objectForKey(k) : o?.[k];
  const comments = n => Array.from(n.comments || []);
  const children = n => Array.from(n.childNotes || [], c => c.noteId);
  const bytes = s => encodeURIComponent(s).replace(/%../g,'x').length;
  const nonempty = s => typeof s === 'string' && s.trim().length > 0;
  const fingerprint = (list,hash) => hash(json(list.map((c,i) => [i+1,c.type,c.text || ''])));
  const roleColors = {命题:10, 例子:7, 反例:3};
  const roleFirstHeaders = {命题:'证明', 例子:'证明', 反例:'反例'};
  let busy = false;
  function need(ok, code = 'INVALID_PAYLOAD') {
    if (!ok) throw Object.assign(new Error('KB_BATCH_' + code), {code:'KB_BATCH_' + code});
  }
  function fields(o, allowed) {
    need(o && typeof o === 'object' && !Array.isArray(o));
    const unknown = Object.keys(o).find(k => !allowed.split(' ').includes(k));
    if (unknown !== undefined) throw Object.assign(new Error('Unsupported field: ' + unknown.slice(0,64)),
      {code:'KB_BATCH_UNSUPPORTED_MODE'});
  }
  function assemble(control, params, identity, hash) {
    const values = get(control.options,'addon.marginnote.extension.mnknowledgebase');
    const rawMeta = get(values,'kbBatchMeta');
    need(typeof rawMeta === 'string');
    const meta = JSON.parse(rawMeta);
    fields(meta,'schemaVersion jobId rpcId action chunkCount totalBytes payloadSha256 studySetId controlNoteId issuedAt expiresAt');
    need(Object.keys(identity).every(k => identity[k] === meta[k]), 'IDENTITY_MISMATCH');
    need(Date.parse(meta.expiresAt) > Date.now() && Date.parse(meta.issuedAt) < Date.parse(meta.expiresAt),'EXPIRED');
    const keys = typeof values.allKeys === 'function' ? values.allKeys() : values.allKeys;
    const chunks = (keys ? Array.from(keys) : Object.keys(values)).filter(k => k.startsWith('kbBatchChunk_'));
    need(meta.chunkCount === Number(params.chunkCount) && chunks.length === meta.chunkCount,'CHUNK_COUNT');
    let payload = '';
    for (let i=0; i<meta.chunkCount; ++i) {
      const part = get(values,'kbBatchChunk_' + String(i).padStart(3,'0'));
      need(typeof part === 'string' && part.length && bytes(part) <= 262144,'CHUNK_INVALID');
      payload += part;
      need(payload.length <= 2097152);
    }
    need(meta.totalBytes === bytes(payload) && meta.totalBytes <= 2097152,'SIZE_MISMATCH');
    need(hash(payload) === meta.payloadSha256 && meta.payloadSha256 === params.payloadSha256,'PAYLOAD_SHA256');
    const job = JSON.parse(payload);
    fields(job,'schemaVersion jobId studySetId controlNoteId templateName chunkSizeCards requireMainDocument allowSummary cards backlinks');
    need(['schemaVersion','jobId','studySetId','controlNoteId'].every(k => job[k] === identity[k]),'IDENTITY_MISMATCH');
    need(job.requireMainDocument === true && job.allowSummary === false &&
      typeof job.templateName === 'string' &&
      Object.prototype.hasOwnProperty.call(roleColors, job.templateName));
    need(Array.isArray(job.backlinks) && !job.backlinks.length,'UNSUPPORTED_MODE');
    need(Array.isArray(job.cards) && job.cards.length);
    if (job.chunkSizeCards === undefined) job.chunkSizeCards = 8;
    need(Number.isInteger(job.chunkSizeCards) && job.chunkSizeCards >= 1 && job.chunkSizeCards <= 16);
    return job;
  }
  function prepareSlots(card, headers, deps, templateName) {
    need(Array.isArray(card.slots) && card.slots.length && card.expectedSlotCount === card.slots.length);
    const slots = card.slots.map(slot => {
      if (slot.kind === 'template_header') {
        fields(slot,'kind headerText');
        need(nonempty(slot.headerText));
        const found = headers.filter(c => c.type === 'HtmlNote' && c.text === slot.headerText);
        need(found.length === 1,'TEMPLATE_HEADER_MISSING');
        const c = found[0];
        return {type:c.type,text:c.text,rtf:requiredRtf(c)};
      }
      need(['markdown','rich_gray'].includes(slot.kind),'UNSUPPORTED_MODE');
      fields(slot,slot.kind === 'markdown' ? 'kind role text' : 'kind role text style');
      need(nonempty(slot.text));
      if (slot.kind === 'markdown') return {type:'TextNote',text:slot.text};
      if (slot.style !== undefined) fields(slot.style,'fontName fontSize textColor');
      const style = {...gray,...slot.style};
      need(nonempty(style.fontName) && Number.isFinite(style.fontSize) && style.fontSize > 0 &&
        /^#[a-fA-F0-9]{6}$/.test(style.textColor));
      need(Object.keys(gray).every(k => style[k] === gray[k]) &&
        /^关键词：\s*\S/.test(slot.text) && !/[\r\n#]|\*\*/.test(slot.text),'INVALID_KEYWORDS');
      return {type:'HtmlNote',text:slot.text,style};
    });
    need(fingerprint(slots,deps.digest) === card.expectedContentSha256,'CONTENT_SHA256');
    const layout = slots.filter(s => s.type === 'HtmlNote').map(s => s.style ? '关键词' : s.text);
    need(json(layout) === json([roleFirstHeaders[templateName],'相关思考','关键词','相关链接','应用']),'TEMPLATE_LAYOUT');
    need(slots.filter(s => s.style).length === 1,'KEYWORD_COUNT');
    const marker = placeholder(headers);
    slots.find(s => s.style).marker = requiredRtf(marker);
    return slots;
  }
  function requiredRtf(c) {
    const summary = typeof KnowledgeBaseSummaryCard !== 'undefined' ?
      KnowledgeBaseSummaryCard : require('./KnowledgeBaseSummaryCard');
    let data;
    try { data = summary.richBytes(c); } catch (_) { data = null; }
    need(data,'NATIVE_TEMPLATE_RTF_MISSING');
    return data;
  }
  function placeholder(rows) {
    const matches = rows.filter(c => c.text?.trim() === '关键词');
    const c = matches[0];
    need(matches.length === 1,'KEYWORD_PLACEHOLDER_COUNT');
    need(c.type === 'HtmlNote' && /^关键词 ?$/.test(c.text),'KEYWORD_PLACEHOLDER_TYPE');
    for (const k of ['link','paint','handwriting','url']) {
      const value = get(c,k);
      need(!value || (typeof NSNull !== 'undefined' && value === NSNull.new()),
        'KEYWORD_PROTECTED_' + k.toUpperCase());
    }
    need(emptyList(get(c,'medialst')),'KEYWORD_PROTECTED_MEDIALST');
    need(!/<a\b[^>]*href=/i.test(c.html || ''),'KEYWORD_PROTECTED_HTML');
    return c;
  }
  function emptyList(value) {
    if (value === undefined || value === null) return true;
    if (typeof NSNull !== 'undefined' && value === NSNull.new()) return true;
    if (Array.isArray(value)) return value.length === 0;
    if (typeof value.count === 'function') return value.count() === 0;
    if (typeof value.count === 'number') return value.count === 0;
    if (typeof value.length === 'number') return value.length === 0;
    return false;
  }
  function checkSlot(c,slot) {
    need(c && c.type === slot.type && c.text === slot.text &&
      (slot.type !== 'TextNote' || c.markdown === true),'SLOT_MISMATCH');
    if (slot.rtf) need(requiredRtf(c) === slot.rtf,'TEMPLATE_RTF_MISMATCH');
    if (slot.style) need(grayRtf(requiredRtf(c)),'KEYWORD_GRAY');
  }
  function grayRtf(data) {
    try { return rtfForegroundGray(data); } catch (_) { return false; }
  }
  // Verify the actual foreground color of every visible body character. HTML and
  // bare color-table strings are never proof; Cocoa writes the authoritative gray
  // in \expandedcolortbl (\cssrgb\c60000 = 60% sRGB = #999999) and an ordinary
  // \red135 fallback, while plain RTF callers may use \red153 directly.
  function rtfForegroundGray(data) {
    if (typeof data !== 'string' || !/^\{\\rtf[0-9]+(?=[\\{}\s])/.test(data)) return false;
    const tables = {normal:null, expanded:null};
    const used = new Set();
    let sawVisible = false, closed = false, i = 1;
    const tableDest = new Set(['colortbl','expandedcolortbl']);
    const skipDest = new Set(['fonttbl','colortbl','expandedcolortbl','stylesheet','info','pict',
      'header','headerl','headerr','headerf','footer','footerl','footerr','footerf','footnote',
      'listtable','listoverridetable','revtbl','rsidtbl','generator','xmlnstbl','themedata',
      'colorschememapping','latentstyles','datastore','mmathPr']);
    const isWs = code => code === 9 || code === 10 || code === 11 || code === 12 || code === 13 || code === 32;
    const root = {cf:0,uc:1,fallback:0,skip:false,awaitDest:false,ignorable:false,table:null,dest:'root'};
    const stack = [root];
    function finishSlot(t) {
      if (t.type === 'normal') {
        if (t.r === null && t.g === null && t.b === null) t.slots.push(null);
        else if (t.r !== null && t.g !== null && t.b !== null) t.slots.push({r:t.r,g:t.g,b:t.b});
        else return false;
        t.r = t.g = t.b = null;
        return true;
      }
      if (!t.cssrgb && !t.comps.length) t.slots.push(null);
      else if (t.cssrgb && t.comps.length === 3) t.slots.push({r:t.comps[0],g:t.comps[1],b:t.comps[2]});
      else return false;
      t.cssrgb = false;
      t.comps = [];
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
      if (closed) {
        if (!isWs(data.charCodeAt(i))) return false;
        i++;
        continue;
      }
      const f = stack[stack.length - 1];
      const ch = data[i];
      if (ch === '{') {
        if (f.table) return false;
        stack.push({cf:f.cf,uc:f.uc,fallback:0,skip:f.skip,awaitDest:!f.skip,ignorable:false,table:null,dest:null});
        i++;
        continue;
      }
      if (ch === '}') {
        if (stack.length === 1) {
          closed = true;
          i++;
          continue;
        }
        const done = stack.pop();
        if (done.table) {
          const t = done.table;
          if (t.type === 'normal' ? (t.r !== null || t.g !== null || t.b !== null)
            : (t.cssrgb || t.comps.length)) return false;
          if (tables[t.type] !== null) return false;
          tables[t.type] = t.slots;
        }
        i++;
        continue;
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
              f.table = type === 'normal'
                ? {type,slots:[],r:null,g:null,b:null}
                : {type,slots:[],cssrgb:false,comps:[]};
              continue;
            }
            if (f.ignorable || skipDest.has(w.word)) { f.skip = true; f.dest = w.word; continue; }
            f.dest = w.word;
          }
          if (f.skip) continue;
          if (w.word === 'cf') {
            if (w.num === null || w.num < 0 || w.num > 65535) return false;
            f.cf = w.num;
            continue;
          }
          if (w.word === 'uc') {
            if (w.num === null || w.num < 0 || w.num > 1024) return false;
            f.uc = w.num;
            continue;
          }
          if (w.word === 'u') {
            if (w.num === null || w.num < -32768 || w.num > 65535) return false;
            const code = w.num < 0 ? w.num + 65536 : w.num;
            if (!isWs(code)) { sawVisible = true; used.add(f.cf); }
            f.fallback = f.uc;
            continue;
          }
          if (w.word === 'plain') { f.cf = 0; f.uc = 1; continue; }
          if (w.word === 'bin') {
            if (w.num === null || w.num < 0 || i + w.num > data.length) return false;
            i += w.num;
            continue;
          }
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
        if (f.awaitDest) {
          if (c === '*') { f.ignorable = true; continue; }
          f.awaitDest = false;
        }
        if (f.skip) continue;
        if (c === '*') continue;
        if (c === '\\' || c === '{' || c === '}' || c === '_' || c === '-') {
          sawVisible = true;
          used.add(f.cf);
        }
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
      sawVisible = true;
      used.add(f.cf);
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
  function insert(n,wrapped,s,i) {
    const end = comments(n).length;
    need(i <= end,'SLOT_COUNT');
    if (s.type === 'TextNote') n.appendMarkdownComment(s.text);
    else n.appendRichTextComment(s.text,s.style);
    const list = comments(n);
    need(list.length === end+1,'SLOT_COUNT');
    checkSlot(list[end],s);
    if (end !== i) wrapped.moveCommentsByIndexArr([end],i);
    checkSlot(comments(n)[i],s);
  }

  function run(params,env,claim) {
    const {context,anchorId,rpcId,deps,assertControl,assertContext,getTarget,save} = env;
    const {database,studySetId} = context;
    const {action,jobId} = params;
    const query = action === 'batchCompileStatus';
    const identity = {schemaVersion:1,action,jobId:jobId || '',rpcId,studySetId,controlNoteId:anchorId};
    // Freeze the original compile identity before the first journal write. A later
    // status probe only adds queryRpcId and can never relabel an older completed job
    // as this run, nor backfill fields that a legacy journal never stored.
    const frozen = query ? {} : {compileRpcId:rpcId,payloadSha256:params.payloadSha256};
    const timingMs = {total:0,precheck:0,allocate:0,compile:0,save:0,verify:0};
    const result = {...identity,...frozen,ok:false,status:'rejected',errorCode:null,error:null,batchesCount:0,timingMs,cards:[]};
    const start = Date.now();
    const dir = database + '/data/mnkb-batch-compiler/';
    const file = dir + 'jobs/' + jobId + '.json', registryFile = dir + 'registry.json';
    const write = (path,data) => save(path,data,deps);
    const byKey = new Map(), ops = new Set(), siblings = new Map();
    let locked = false, started = false, current, registry;
    function timed(key,fn) {
      const t = Date.now();
      try { return fn(); } finally { timingMs[key] += Date.now()-t; }
    }
    function target(id) {
      assertContext();
      need(nonempty(id),'TARGET_INVALID');
      const n = getTarget(id,studySetId,deps);
      need(n && n.noteId !== anchorId && !n.summary,'TARGET_INVALID');
      return n;
    }
    function parentId(item) { return item.card.parentNoteId || item.parent?.row.noteId; }
    function guardParent(card,parent) {
      const ids = children(parent);
      need(card.expectedParentTitle === undefined || card.expectedParentTitle === parent.noteTitle,'PARENT_TITLE');
      need(card.expectedParentChildIds === undefined || json(card.expectedParentChildIds) === json(ids),'PARENT_CHILDREN');
      if (!siblings.has(parent.noteId)) siblings.set(parent.noteId,ids);
    }
    function checkShell(item) {
      const {row,card} = item;
      const n = target(row.noteId);
      need(n.parentNote?.noteId === row.parentNoteId && children(target(row.parentNoteId)).includes(row.noteId),'PARENT_MISMATCH');
      need(n.noteTitle === card.title && n.colorIndex === card.colorIndex && n.fillIndex === card.fillIndex,'SHELL_MISMATCH');
      return n;
    }
    function verify(item) {
      const {row,slots,card} = item;
      const list = comments(checkShell(item));
      row.slotCount = list.length;
      row.contentSha256 = fingerprint(list,deps.digest);
      need(row.slotCount === card.expectedSlotCount && row.contentSha256 === card.expectedContentSha256,'CONTENT_SHA256');
      slots.forEach((s,i) => checkSlot(list[i],s));
      need(list.filter(c => /^关键词(?:：|$)/.test(c.text.trim())).length === 1,'KEYWORD_COUNT');
      const headers = slots.filter(s => s.rtf);
      const count = headers.length;
      row.templateSourceSha256 = deps.digest(item.templateId);
      row.headerRtfLengths = headers.map(s => s.rtf.length);
      row.styleAudit = {templateRtfVerified:true,headerRtfCount:count,headerRtfMatched:count,
        keywordGrayVerified:true,markdownAllTrue:true};
    }
    function record(item,stage) {
      const {row,key,card} = item;
      row.stage = stage;
      registry.entries[key] = {jobId,noteId:row.noteId,stage,contentSha256:card.expectedContentSha256};
      write(registryFile,registry);
      write(file,result);
    }
    function allocate(item,book,doc) {
      current = item;
      const {row,card} = item;
      row.parentNoteId = parentId(item);
      const parent = target(row.parentNoteId);
      if (!siblings.has(parent.noteId)) guardParent(card,parent);
      const ids = siblings.get(parent.noteId);
      need(json(children(parent)) === json(ids),'PARENT_CHILDREN');
      record(item,'attempted');
      assertControl();
      const n = deps.batchCreate(card.title,book,doc);
      need(n?.noteId && n.notebookId === studySetId,'ALLOCATION_FAILED');
      row.noteId = n.noteId;
      record(item,'allocated');
      n.colorIndex = card.colorIndex;
      n.fillIndex = card.fillIndex;
      deps.wrapNote(parent).addChild(deps.wrapNote(n));
      record(item,'attached');
      ids.push(row.noteId);
      need(json(children(target(parent.noteId))) === json(ids),'PARENT_CHILDREN');
      need(!comments(checkShell(item)).length,'NONEMPTY_SHELL');
    }
    function compile(item) {
      current = item;
      const {row,slots} = item;
      const n = checkShell(item);
      need(!comments(n).length,'NONEMPTY_SHELL');
      const wrapped = deps.wrapNote(n);
      const first = slots.findIndex(s => s.rtf);
      const keyword = slots.findIndex(s => s.style);

      function step(i) {
        row.failedSlot = i+1;
        write(file,result);
        assertContext();
      }
      for (let i=0;i<first;i++) {
        step(i);
        insert(n,wrapped,slots[i],i);
      }
      step(first);
      const cloneId = deps.getTemplate().cloneAndMergeById(wrapped,item.templateId);
      // A consumed clone may still resolve in the undo context. Check live membership.
      need(cloneId && cloneId !== item.templateId && cloneId !== n.noteId,'TEMPLATE_CLONE_ID');
      const clone = deps.getNote(cloneId);
      if (clone?.noteId) {
        const roots = deps.batchNotebook(studySetId).notes;
        need(roots && !Array.from(roots).some(c => c.noteId === cloneId) &&
          !(clone.parentNote && children(clone.parentNote).includes(cloneId)),'TEMPLATE_CLONE_RESIDUE');
      }
      const merged = comments(n);
      need(merged.length === first+5,'TEMPLATE_LAYOUT');
      const original = placeholder(merged);
      const marker = requiredRtf(original);
      slots.filter(s => s.type === 'HtmlNote').forEach((s,j) => {
        if (s.style) need(merged[first+j].text === original.text && marker === s.marker,'KEYWORD_PLACEHOLDER_POSITION');
        else checkSlot(merged[first+j],s);
      });
      for (let i=first+1;i<slots.length;i++) {
        if (slots[i].type !== 'TextNote') continue;
        step(i);
        insert(n,wrapped,slots[i],i);
      }
      step(keyword);
      insert(n,wrapped,slots[keyword],keyword);
      const before = comments(n);
      const candidate = placeholder(before);
      need(before.length === slots.length+1 && before[keyword+1].text === candidate.text &&
        candidate.text === original.text && requiredRtf(candidate) === marker,'KEYWORD_PLACEHOLDER');
      wrapped.removeCommentsByIndexArr([keyword+1]);
      need(comments(n).length === slots.length,'KEYWORD_PLACEHOLDER');
      row.failedSlot = null;
      verify(item);
      record(item,'provisional');
    }
    try {
      need(!params.invalid && params.rpcId === rpcId && params.schemaVersion === '1' &&
        /^kbjob_[a-zA-Z0-9_-]{1,80}$/.test(jobId || ''),'IDENTITY_MISMATCH');
      const control = assertControl();
      need(!control.excerpt && !control.childMindMap && !control.summary && !control.flashcard && !control.excerptText && !comments(control).length &&
        !children(control).length && !control.groupNoteId && (!control.originNoteId || control.originNoteId === anchorId),'CONTROL_INVALID');
      const previous = deps.readReceipt(file);
      if (action === 'batchCompileStatus') {
        if (!previous) return {...result,status:'not_found'};
        need(previous.studySetId === studySetId && previous.controlNoteId === anchorId && previous.jobId === jobId,'IDENTITY_MISMATCH');
        // Keep previous.compileRpcId and previous.payloadSha256 verbatim; identity may
        // only carry rpcId/action/jobId for the query itself.
        return {...previous,...identity,queryRpcId:rpcId};
      }
      need(previous === null && !busy,'DUPLICATE_JOB');
      busy = locked = true;
      const job = assemble(control,params,identity,deps.digest);
      const book = deps.batchNotebook(studySetId);
      const doc = book && deps.batchDocument(book);
      need(doc,'MAIN_DOCUMENT_MISSING');
      const templateId = deps.getTemplate().types[job.templateName]?.templateNoteId;
      const template = templateId && deps.getNote(templateId);
      need(template && template.noteId === templateId && templateId !== anchorId,'TEMPLATE_HEADER_MISSING');
      const headers = comments(template);
      registry = deps.readReceipt(registryFile) ?? {schemaVersion:1,entries:{}};
      need(registry.schemaVersion === 1 && registry.entries && typeof registry.entries === 'object' && !Array.isArray(registry.entries),'REGISTRY_INVALID');
      for (const card of job.cards) {
        fields(card,'cardKey cardOpId mode title parentNoteId parentRefCardKey colorIndex fillIndex expectedParentTitle expectedParentChildIds slots expectedSlotCount expectedContentSha256');
        need(card.mode === 'create_new','UNSUPPORTED_MODE');
        const {cardKey,cardOpId,parentNoteId,parentRefCardKey} = card;
        need(nonempty(cardKey) && nonempty(cardOpId) && !byKey.has(cardKey) && !ops.has(cardOpId),'DUPLICATE_KEY');
        need(nonempty(card.title) && [0,2,3,5,7,9,10,12].includes(card.colorIndex) && card.fillIndex === 2);
        need(card.colorIndex === roleColors[job.templateName],'INVALID_PAYLOAD');
        const trimmed = card.title.trim();
        const titleRole = trimmed.match(/^【(命题|定义|例子?|反例|思想方法|问题|思路|归类)(?:\s*(?:>>|[:：])|】)/);
        if (titleRole) {
          const role = titleRole[1] === '例' ? '例子' : titleRole[1];
          need(role === job.templateName,'INVALID_PAYLOAD');
        }
        const parent = byKey.get(parentRefCardKey);
        need((nonempty(parentNoteId) && parentRefCardKey == null) || (parentNoteId == null && parent),'TOPOLOGY');
        if (parentNoteId) guardParent(card,target(parentNoteId));
        else if (parent.row.noteId) guardParent(card,target(parent.row.noteId));
        else need((card.expectedParentTitle === undefined || card.expectedParentTitle === parent.card.title) &&
          (card.expectedParentChildIds === undefined || json(card.expectedParentChildIds) === '[]'),'PARENT_DRIFT');
        const key = deps.digest(json([studySetId,cardKey]));
        const old = registry.entries[key];
        if (Object.prototype.hasOwnProperty.call(registry.entries,key)) need(old && old.stage === 'verified' && old.contentSha256 === card.expectedContentSha256,'DUPLICATE_CARD_KEY_CONFLICT');
        const slots = prepareSlots(card,headers,deps,job.templateName);
        const row = {cardKey,cardOpId,stage:'not_executed',noteId:null,parentNoteId:parentNoteId || null,
          existed:false,slotCount:0,contentSha256:null,errorCode:null,error:null,failedSlot:null,resumable:false};
        const item = {card,parent,key,slots,row,templateId};
        if (old) {
          Object.assign(row,{noteId:old.noteId,existed:true,parentNoteId:parentId(item) || null,stage:'verified'});
          verify(item);
        }
        result.cards.push(row);
        byKey.set(cardKey,item);
        ops.add(cardOpId);
      }
      assertControl();
      timingMs.precheck = Date.now()-start;
      claim();
      started = true;
      result.status = 'failed';
      write(file,result);
      const pending = Array.from(byKey.values()).filter(i => !i.row.existed);
      for (let i=0; i<pending.length; i+=job.chunkSizeCards) {
        const group = pending.slice(i,i+job.chunkSizeCards);
        result.batchesCount++;
        let done = false, failure, open = true;
        try {
          deps.batchGroup(() => {
            if (!open) return;
            open = false;
            try {
              assertControl();
              timed('allocate',() => group.forEach(item => allocate(item,book,doc)));
              timed('compile',() => group.forEach(compile));
              done = true;
            } catch (e) { failure = e; }
          },studySetId);
        } finally { open = false; }
        if (failure) throw failure;
        need(done,'UNDO_GROUP');
        current = null;
        assertContext();
        timed('save',() => need(deps.saveDatabase() !== false,'SAVE_FAILED'));
        timed('verify',() => {
          assertControl();
          for (const item of group) {
            current = item;
            verify(item);
            need(json(children(target(item.row.parentNoteId))) === json(siblings.get(item.row.parentNoteId)),'PARENT_CHILDREN');
          }
        });
        current = null;
        for (const item of group) record(item,'verified');
        deps.batchRefresh(studySetId);
      }
      timingMs.total = Date.now()-start;
      Object.assign(result,{ok:true,status:'completed'});
      write(file,result);
    } catch (e) {
      result.ok = false;
      result.errorCode = e?.code || (started ? 'KB_BATCH_NATIVE_FAILED' : 'KB_BATCH_INVALID_PAYLOAD');
      result.error = String(e?.message || e);
      timingMs.total = Date.now()-start;
      if (!started) timingMs.precheck = timingMs.total;
      if (started) {
        result.status = result.cards.some(r => r.noteId) ? 'partial_failed' : 'failed';
        if (current) {
          const row = current.row;
          Object.assign(row,{error:result.error,errorCode:result.errorCode});
          try {
            assertContext();
            const list = comments(target(row.noteId));
            row.observedSlotCount = list.length;
            row.observedContentSha256 = fingerprint(list,deps.digest);
          } catch (_) { /* Allocation may not have returned an ID. */ }
          for (const later of result.cards.slice(result.cards.indexOf(row)+1)) {
            if (later.stage === 'attached') { later.shellStage = later.stage; later.stage = 'not_executed'; }
          }
        }
        try { write(file,result); } catch (err) { result.journalError = String(err); }
      }
    } finally { if (locked) busy = false; }
    return result;
  }
  return {run};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseBatchCompiler;
