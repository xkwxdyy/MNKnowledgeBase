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
    need(job.requireMainDocument === true && job.allowSummary === false && job.templateName === '命题');
    need(Array.isArray(job.backlinks) && !job.backlinks.length,'UNSUPPORTED_MODE');
    need(Array.isArray(job.cards) && job.cards.length);
    if (job.chunkSizeCards === undefined) job.chunkSizeCards = 8;
    need(Number.isInteger(job.chunkSizeCards) && job.chunkSizeCards >= 1 && job.chunkSizeCards <= 16);
    return job;
  }
  function prepareSlots(card, headers, deps) {
    need(Array.isArray(card.slots) && card.slots.length && card.expectedSlotCount === card.slots.length);
    const slots = card.slots.map(slot => {
      if (slot.kind === 'template_header') {
        fields(slot,'kind headerText');
        need(nonempty(slot.headerText));
        const found = headers.filter(c => c.type === 'HtmlNote' && c.text?.trim() === slot.headerText.trim() && c.html);
        need(found.length === 1,'TEMPLATE_HEADER_MISSING');
        const c = found[0];
        // Let the host size the original HTML. Native NSValue is not a JS size pair.
        return {type:c.type,text:c.text,html:c.html,size:{width:0,height:0},tag:c.tag ?? ''};
      }
      need(['markdown','rich_gray'].includes(slot.kind),'UNSUPPORTED_MODE');
      fields(slot,slot.kind === 'markdown' ? 'kind role text' : 'kind role text style');
      need(nonempty(slot.text));
      if (slot.kind === 'markdown') return {type:'TextNote',text:slot.text};
      if (slot.style !== undefined) fields(slot.style,'fontName fontSize textColor');
      const style = {...gray,...slot.style};
      need(nonempty(style.fontName) && Number.isFinite(style.fontSize) && style.fontSize > 0 &&
        /^#[a-fA-F0-9]{6}$/.test(style.textColor));
      return {type:'HtmlNote',text:slot.text,style};
    });
    need(fingerprint(slots,deps.digest) === card.expectedContentSha256,'CONTENT_SHA256');
    return slots;
  }
  function checkSlot(c,slot) {
    need(c && c.type === slot.type && c.text === slot.text &&
      (slot.type !== 'TextNote' || c.markdown === true) && (!slot.html || c.html === slot.html),'SLOT_MISMATCH');
  }
  function append(n,s,i) {
    if (s.type === 'TextNote') n.appendMarkdownComment(s.text);
    else if (s.html) n.appendHtmlComment(s.html,s.text,s.size,s.tag);
    else n.appendRichTextComment(s.text,s.style);
    const list = comments(n);
    need(list.length === i+1,'SLOT_COUNT');
    checkSlot(list[i],s);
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
      slots.forEach((slot,i) => {
        row.failedSlot = i+1;
        write(file,result);
        assertContext();
        append(n,slot,i);
      });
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
      const templateId = deps.getTemplate().types['命题']?.templateNoteId;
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
        need(nonempty(card.title) && Number.isInteger(card.colorIndex) && Number.isInteger(card.fillIndex));
        const parent = byKey.get(parentRefCardKey);
        need((nonempty(parentNoteId) && parentRefCardKey == null) || (parentNoteId == null && parent),'TOPOLOGY');
        if (parentNoteId) guardParent(card,target(parentNoteId));
        else if (parent.row.noteId) guardParent(card,target(parent.row.noteId));
        else need((card.expectedParentTitle === undefined || card.expectedParentTitle === parent.card.title) &&
          (card.expectedParentChildIds === undefined || json(card.expectedParentChildIds) === '[]'),'PARENT_DRIFT');
        const key = deps.digest(json([studySetId,cardKey]));
        const old = registry.entries[key];
        if (Object.prototype.hasOwnProperty.call(registry.entries,key)) need(old && old.stage === 'verified' && old.contentSha256 === card.expectedContentSha256,'DUPLICATE_CARD_KEY_CONFLICT');
        const slots = prepareSlots(card,headers,deps);
        const row = {cardKey,cardOpId,stage:'not_executed',noteId:null,parentNoteId:parentNoteId || null,
          existed:false,slotCount:0,contentSha256:null,errorCode:null,error:null,failedSlot:null,resumable:false};
        const item = {card,parent,key,slots,row};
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
