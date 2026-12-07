'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Core = require(resolveRuntimePath('KnowledgeBaseOrganization.js'));
function node(id, children = [], type = '归类') { return { id, title: id, path: id, type, children, fields: [], revision: id }; }
const model = { revision: 'v1', sourceId: 'B', targetId: 'A',
  sourceNodes: [node('B', ['B1', 'BX']), node('B1', ['B2']), node('B2', ['K']), node('K', [], '命题'), node('BX')],
  targetNodes: [node('A', ['A1']), node('A1', ['A2']), node('A2')] };
assert.deepEqual(Core.review(model).pending.map(row => row.source.id), ['B1', 'BX']);
for (const key of ['sourceId','targetId']) assert.throws(()=>Core.review({...model,[key]:'missing'}), /子树数据不完整/);
assert.deepEqual(Core.review(model, { B1: 'A1', BX: 'move' }).pending.map(row => row.source.id), ['B2']);
const choices = { B1: 'A1', B2: 'A2', BX: 'move' };
const plan = Core.buildPlan(model, 'classification', choices);
assert.deepEqual(plan.merges.map(p => p.sourceId), ['B2', 'B1', 'B']);
assert.ok(plan.moves.some(p => p.sourceId === 'K' && p.targetId === 'A2'));
assert.ok(plan.moves.some(p => p.sourceId === 'BX' && p.targetId === 'A'));
assert.throws(() => Core.buildPlan(model, 'classification', {}), /尚未确认/);
assert.throws(() => Core.review(model, { B1: 'move', B2: 'A2' }), /失效/);
assert.throws(() => Core.review(model, { B1: 'B2' }), /超出/);
assert.throws(() => Core.buildPlan({ ...model, targetId: 'B1' }, 'move'), /子孙/);
assert.throws(() => Core.buildPlan({ ...model, targetId: 'B' }, 'merge'), /不同/);
assert.equal(Core.buildPlan(model, 'classification', { B1: 'A1', BX: 'A1', B2: 'A2' }).merges.length, 4, 'many sources may share a retained target');
assert.deepEqual(Core.parseRelations('{"ranked":[]}', [], 'equivalent'), []);
assert.equal(Core.parseRelations('{"ranked":[{"id":"A","relation":"container","reason":"上级主题"}]}', [node('A')], 'container').length, 1);
for (const rows of [[{ id: 'outside', relation: 'equivalent' }], [{ id: 'A', relation: 'delete' }], [{ id: 'A', relation: 'equivalent' }, { id: 'A', relation: 'equivalent' }]]) {
  assert.throws(() => Core.parseRelations({ ranked: rows }, [node('A')], 'equivalent'));
}
assert.throws(() => Core.parseRelations({ ranked: [{ id: 'K', relation: 'container' }] }, [node('K', [], '命题')], 'container'));
assert.match(Core.prompt(node('B'), [node('A')], 'equivalent'), /逆命题/);
{
  const deep = Array.from({length: 4800}, (_, i) => node('N'+i, i === 4799 ? [] : ['N'+(i+1)], '命题'));
  const m = {sourceId:'N0',targetId:'T',sourceNodes:deep,targetNodes:[node('T')]};
  assert.equal(Core.buildPlan(m,'move').moves[0].sourceId,'N0');
  deep.at(-1).children=['N0'];assert.throws(()=>Core.buildPlan(m,'move'),/循环或重复归属/);
}

function runtime() {
  const notes = new Map(), events = [], payloads = new Map(), replies = new Map(); let focused;
  const context = vm.createContext({ console, KnowledgeBaseOrganization: Core,
    KnowledgeBaseConfig: { config: {} }, HtmlMarkdownUtils: { isHtmlMDComment: () => false },
    KnowledgeBaseUtils: { log() {}, addErrorLog(e) { throw e; } },
    MNUtil: { currentNotebookId: 'BOOK', getNoteById: id => notes.get(id), delay: async () => {}, undoGrouping(fn) { events.push('undo'); fn(); }, showHUD(message) { throw Error(message); } },
    MNNote: { new: id => notes.get(id), getFocusNote: () => focused },
    MNKnowledgeBaseInstance: {
      async refreshSearchCardIndex(id, options) { assert.equal(options.allowCardMutation, false); events.push(['index', id]); return { success: true }; },
      async removeSearchCardIndex(id) { events.push(['unindex', id]); return { success: true }; },
    },
    KnowledgeBaseNetwork: { isMNAIModelAvailable: () => true, async callMNAIWithNotification(prompt) { events.push(['ai', prompt]); return '{"ranked":[]}'; } },
  });
  const source = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');
  vm.runInContext(source.slice(0, source.indexOf('\nclass KnowledgeBaseIndexer')) + '\nthis.KnowledgeBaseTemplate = KnowledgeBaseTemplate;', context);
  const T = context.KnowledgeBaseTemplate;
  class Note {
    constructor(id, type = '归类', comments = []) { this.noteId = id; this.notebookId = 'BOOK'; this.type = type; this.title = this.noteTitle = id; this.colorIndex = type === '归类' ? 0 : 10; this.comments = comments; this.childNotes = []; this.noteURL = 'marginnote4app://note/' + id; notes.set(id, this); }
    get MNComments() { return this.comments; }
    addChild(child) { if (child.failMove) return; if (child.parentNote) child.removeFromParent(); child.parentNote = this; this.childNotes.push(child); }
    removeFromParent() { if (this.parentNote) this.parentNote.childNotes = this.parentNote.childNotes.filter(n => n !== this); this.parentNote = null; }
    refresh() { events.push(['localRefresh', this.noteId]); }
    appendTags() { throw new Error('Organization must not add workflow tags'); }
    removeTags() { throw new Error('Organization must not remove workflow tags'); }
    removeCommentsByIndexArr(indices) { [...indices].sort((a,b) => b-a).forEach(i => this.comments.splice(i,1)); }
    clone() { return new Note(this.noteId + '-copy-' + notes.size, this.type, structuredClone(this.comments)); }
    mergeInto(target) { target.pendingStart = target.comments.length; target.comments.push(...this.comments); this.comments = []; this.removeFromParent(); notes.delete(this.noteId); }
    merge(source) {
      events.push(['nativeMerge',source.noteId,this.noteId]);
      if (source.excerptText || source.excerptPic) {
        this.comments.push({type:'LinkNote',noteid:source.noteId,q_htext:source.excerptText,q_hpic:source.excerptPic});
        source.groupNoteId = this.noteId;
      } else notes.delete(source.noteId);
      this.comments.push(...structuredClone(source.comments)); source.removeFromParent();
    }
    removeCommentByIndex(index) { this.comments.splice(index,1); }
    sortCommentsByNewIndices(destinations) { const sorted=[]; destinations.forEach((destination,index)=>{sorted[destination]=this.comments[index];}); this.comments=sorted; }
    delete() { assert.equal(this.childNotes.length, 0); assert.equal(this.comments.length, 0); this.removeFromParent(); notes.delete(this.noteId); }
  }
  Object.assign(T, {
    async prepareCardMigrationSelection() { events.push('selectionGuard'); },
    getSafeComments: n => n.comments, getSafeCommentType: c => c?.type, getSafeCommentText: c => c?.text || '',
    getNoteType: n => n.type, getFirstClassificationParentNote: n => n.parentNote,
    toNoExcerptVersion: n => n,
    cleanupClassificationContainLink() {}, changeTitle() {}, linkParentNote(n) { events.push(['linkParent', n.noteId]); },
    mergeTitleLinkWords(target, source) { target.aliases = [...(target.aliases || []), source.noteTitle]; },
    updateAllIncomingLinks(source, target, options = {}) { assert.equal(options.refresh, false); events.push(['incoming', source, target]); for (const n of notes.values()) n.comments.forEach(c => { if (c.text) c.text = c.text.replaceAll(source, target); }); },
    getStandaloneNoteLinkInfoFromComment(c) { return c?.type === 'linkComment' ? { noteId: c.text } : null; },
    extractComments(n, indices) { const copy = new Note('extracted-' + notes.size, n.type, indices.map(i => structuredClone(n.comments[i]))); n.addChild(copy); return copy; },
    autoMoveNewContentToField(target, field) {
      const content = target.comments.splice(target.pendingStart); delete target.pendingStart;
      if (field === '摘录') { target.comments.unshift(...content); return; }
      const begin = target.comments.findIndex(c => c.type === 'HtmlComment' && c.text === field);
      assert.ok(begin >= 0, 'destination field must exist');
      let end = target.comments.findIndex((c,i) => i > begin && c.type === 'HtmlComment');
      if (end < 0) end = target.comments.length;
      target.comments.splice(end, 0, ...content);
    },
  });
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseMergeTransaction.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseOrganizationRuntime.js'), 'utf8'), context);
  const R = context.KnowledgeBaseOrganizationRuntime;
  const controller = { currentHTMLType: 'search', async runJavaScript(code) { return vm.runInNewContext(code, { window: { MNKBOrganizationUI: {
    takePayload(id) { return JSON.stringify(payloads.get(id)); }, complete(result) { replies.set(result.requestId, result); }
  } } }); } };
  let seq = 0;
  async function call(action, payload = {}) { const requestId = 'test-' + (++seq); payloads.set(requestId, { ...payload, requestId }); await R.handle(controller, action, { requestId }); return replies.get(requestId); }
  async function prepare(source, target, intent = 'classification', choices = {}) {
    focused = source; const ctx = await call('organizationcontext'); assert.equal(ctx.success, true);
    const base = { sourceId: source.noteId, sourceRevision: ctx.source.revision, targetId: target.noteId, intent };
    const data = await call('organizationmodel', base); assert.equal(data.success, true, data.error);
    const before = JSON.stringify([...notes].map(([id,n]) => [id,n.comments,n.childNotes.map(c => c.noteId)]));
    const preview = await call('organizationpreview', { ...base, revision: data.model.revision, intent, choices });
    assert.equal(preview.success, true, preview.error);
    assert.equal(JSON.stringify([...notes].map(([id,n]) => [id,n.comments,n.childNotes.map(c => c.noteId)])), before, 'preview is read-only');
    return { ...base, previewToken: preview.previewToken, executionId: 'execute-' + seq };
  }
  return { T, R, notes, events, Note, call, prepare, context, controller, setFocus(value) { focused = value; } };
}
const field = text => ({ type: 'HtmlComment', text });
const text = text => ({ type: 'markdownComment', text });
(async () => {
  {
    const h=runtime(), source=new h.Note('N0','命题'), target=new h.Note('T','归类');
    let tip=source;
    for(let i=1;i<3600;i++){const child=new h.Note('N'+i,'命题');child.title=child.noteTitle='x';tip.addChild(child);tip=child;}
    h.setFocus(source);
    const selected=h.R.context(h.controller);
    const m=h.R.model(h.controller,{sourceId:'N0',sourceRevision:selected.revision,targetId:'T',intent:'move'});
    assert.equal(m.sourceNodes.length,3600);assert.equal(m.sourceNodes.at(-1).id,'N3599');
    h.setFocus(tip);const leaf=h.R.context(h.controller);
    assert.equal(leaf.path.split(' / ').length,3600);assert.equal(leaf.path.split(' / ')[0],'N0');
  }
  {
    const large = runtime(), a = new large.Note('A','归类'), b = new large.Note('B','命题');
    for (let i = 0; i < 5000; i++) a.addChild(new large.Note('TARGET-' + i,'命题'));
    const p = await large.prepare(b,a,'move');
    const result = await large.call('organizationexecute',p);
    assert.equal(result.success,true,result.error);
    assert.equal(b.parentNote,a,'a simple move must not scan every unrelated target descendant');
    assert.equal(a.childNotes.length,5001);
  }
  const r = runtime(), { Note } = r;
  const colorConflict = new Note('COLOR','命题'); colorConflict.colorIndex = 2;
  assert.equal(r.R.describe(colorConflict).type,'定义','organization follows source color before a stale title');
  const a = new Note('A', '归类', [field('相关思考'), text('target thought'), field('包含'), text('target structural annotation')]);
  const b = new Note('B', '归类', [text('excerpt'), field('相关思考'), text('source thought'), field('自定义 HTML'), { type: 'drawingComment', paint: 'proof-media' }, field('所属'), text('annotation'), field('包含'), text('source structural annotation')]);
  const ac = new Note('AC'), bc = new Note('BC'), leaf = new Note('LEAF', '命题'), independent = new Note('KEEP');
  a.addChild(ac); b.addChild(bc); bc.addChild(leaf); b.addChild(independent);
  const p = await r.prepare(b, a, 'classification', { BC: 'AC', KEEP: 'move' });
  const outcome = await r.call('organizationexecute', p);
  assert.equal(outcome.success, true, outcome.error);
  assert.equal(r.events.filter(e => e === 'undo').length, 1);
  assert.equal(r.events.some(e => e[0] === 'localRefresh'), false, 'semantic execution must not create undo entries by refreshing comments');
  assert.deepEqual(r.events.filter(e => e[0] === 'unindex').map(e => e[1]).sort(), ['B','BC']);
  assert.equal(r.events.some(e => e[0] === 'index' && ['B','BC'].includes(e[1])), false, 'retired backing sources are removed from search, never converted again');
  assert.equal(leaf.parentNote, ac); assert.equal(independent.parentNote, a);
  assert.ok(!r.notes.has('B') && !r.notes.has('BC'));
  for (const value of ['excerpt', 'source thought', 'target thought', '自定义 HTML']) assert.ok(a.comments.some(c => c.text === value));
  assert.ok(a.comments.some(c => c.paint === 'proof-media'));
  assert.ok(a.childNotes.some(n => n.comments.some(c => c.text === 'annotation')));
  const thoughtField = r.T.findFieldObjectByNormalizedName(a, '相关思考');
  const thoughtTexts = thoughtField.excludingFieldBlockIndexArr.map(i => a.comments[i].text);
  assert.ok(thoughtTexts.includes('source thought') && thoughtTexts.includes('target thought'), 'thoughts must remain within their field, not merely somewhere on the target');
  const structuralArchives = a.childNotes.filter(n => n.title === '历史内容：包含');
  assert.equal(structuralArchives.length, 1);
  assert.ok(structuralArchives[0].comments.some(c => c.text === 'source structural annotation'), 'text appended after the contains header is structural-field content and is preserved in a named archive');
  assert.ok(a.comments.some(c => c.text === 'target structural annotation'), 'target structural annotations remain unchanged');
  assert.equal(a.noteTitle, 'A');
  await r.call('organizationexecute', p); assert.equal(r.events.filter(e => e === 'undo').length, 1, 'duplicate delivery does not execute again');

  const stale = runtime(); const sa = new stale.Note('SA'), sb = new stale.Note('SB');
  const sp = await stale.prepare(sb, sa); sb.comments.push(text('edited during review'));
  const denied = await stale.call('organizationexecute', sp); assert.equal(denied.success, false); assert.equal(stale.events.includes('undo'), false);

  const fail = runtime(); const fa = new fail.Note('FA'), fb = new fail.Note('FB'), child = new fail.Note('FAIL', '命题'); fb.addChild(child); child.failMove = true;
  const fp = await fail.prepare(fb, fa); const failure = await fail.call('organizationexecute', fp);
  assert.equal(failure.requiresUndo, true); assert.ok(fail.notes.has('FB')); assert.ok(fail.notes.has('FAIL'));
  await fail.call('organizationexecute', fp); assert.equal(fail.events.filter(e => e === 'undo').length, 1);

  for (const mode of ['swallow', 'defer']) {
    const guarded = runtime();
    const ga = new guarded.Note('GA'), gb = new guarded.Note('GB'), gc = new guarded.Note('GC','命题');
    gb.addChild(gc); gc.failMove = true;
    let deferred;
    guarded.context.MNUtil.undoGrouping = fn => {
      guarded.events.push('undo');
      if (mode === 'defer') { deferred = fn; return; }
      try { fn(); } catch (_) { /* Native JSC callback exceptions can be swallowed. */ }
    };
    const gp = await guarded.prepare(gb,ga);
    const gr = await guarded.call('organizationexecute',gp);
    assert.equal(gr.success,false,mode + ' must not return success');
    assert.equal(gr.requiresUndo,mode === 'swallow');
    if (deferred) { gc.failMove = false; deferred(); }
    assert.equal(gc.parentNote,gb,'late callback must not mutate after a failed receipt');
    assert.ok(guarded.notes.has('GB'));
    await guarded.call('organizationexecute',gp);
    assert.equal(guarded.events.filter(e=>e==='undo').length,1,'failed delivery must not execute again');
  }

  for (const mode of ['selection-failed', 'target-changed']) {
    const guarded = runtime(), a = new guarded.Note('A'), b = new guarded.Note('B');
    const p = await guarded.prepare(b, a);
    guarded.T.prepareCardMigrationSelection = async () => {
      if (mode === 'selection-failed') throw Error('selection unavailable');
      a.comments.push(text('changed during selection'));
    };
    const result = await guarded.call('organizationexecute', p);
    assert.equal(result.success, false); assert.equal(result.requiresUndo, false);
    assert.equal(guarded.events.includes('undo'), false);
    assert(guarded.notes.has('B'));
  }

  const old = runtime(); const card = new old.Note('OLD', '命题', [text('excerpt'), field('证明'), { type:'drawingComment', paint:'proof' }, field('应用'), text('application'), field('所需知识'), text('needed'), field('相关思考'), { type:'HtmlComment', text:'<span>remark is content</span>' }, field('remark'), text('archive')]);
  const processed = old.T.processOldTemplateCard(card, { preserveCoreFields: true });
  for (const value of ['excerpt', 'application', 'needed', '<span>remark is content</span>']) assert.ok(processed.comments.some(c => c.text === value));
  assert.ok(processed.comments.some(c => c.paint === 'proof'));
  assert.ok(processed.childNotes.some(n => n.comments.some(c => c.text === 'archive')));
  const length = processed.childNotes.length; old.T.processOldTemplateCard(processed, { preserveCoreFields: true }); assert.equal(processed.childNotes.length, length);
  assert.equal(old.T.isOldTemplateCard(new old.Note('HTML', '命题', [field('<span>remark is content</span>')])), false);

  const legacyMerge = runtime();
  const legacySource = new legacyMerge.Note('LEGACY', '命题', [field('证明'), text('legacy proof'),
    field('应用'), text('legacy application'), field('remark'), text('historical text')]);
  const legacyTarget = new legacyMerge.Note('MODERN', '命题', [field('证明'), field('应用')]);
  const legacyPlan = await legacyMerge.prepare(legacySource, legacyTarget, 'merge');
  const legacyResult = await legacyMerge.call('organizationexecute', legacyPlan);
  assert.equal(legacyResult.success, true, legacyResult.error);
  for (const [name, body] of [['证明', 'legacy proof'], ['应用', 'legacy application']]) {
    const targetField = legacyMerge.T.findFieldObjectByNormalizedName(legacyTarget, name);
    assert(targetField.excludingFieldBlockIndexArr.some(index => legacyTarget.comments[index].text === body),
      'semantic merging must preserve destination field ownership instead of splitting old core content');
  }
  assert(legacyTarget.childNotes.some(child => child.comments.some(comment => comment.text === 'historical text')));

  const ai = runtime(), ba = new ai.Note('BA', '命题'), aa = new ai.Note('AA', '命题');
  const ap = await ai.prepare(ba, aa, 'merge');
  const ar = await ai.call('organizationsearch', { ...ap, stage:'equivalent', candidateIds:['AA'], modelSource:'fixture', model:'fixture' });
  assert.equal(ar.success, true); assert.equal(ai.events.filter(e => e[0] === 'ai').length, 1, 'one candidate still needs semantic verification');
  const replacement = runtime();
  const original = new replacement.Note('PRIMARY', '命题'); original.excerptText = 'native primary excerpt';
  const destination = new replacement.Note('DEST', '命题', [field('证明'), text('existing proof')]);
  replacement.T.toNoExcerptVersion = function(n) {
    if (!n.excerptText) return n;
    const converted = new replacement.Note('CONVERTED', n.type, [{type:'mergedImageComment', text:n.excerptText, document:'doc', page:3}]);
    replacement.notes.delete(n.noteId); return converted;
  };
  const rp = await replacement.prepare(original, destination, 'merge');
  const rr = await replacement.call('organizationexecute', rp);
  assert.equal(rr.success, true, rr.error);
  assert.ok(destination.comments.some(c => c.q_htext === 'native primary excerpt' && c.noteid === 'PRIMARY'));
  assert.equal(replacement.notes.get('PRIMARY'),original,'the native primary excerpt remains as backing');
  assert.ok(rr.deletedIds.includes('PRIMARY') && !rr.deletedIds.includes('CONVERTED'));

  const direct = runtime();
  const before = new direct.Note('BEFORE', '命题'), after = new direct.Note('AFTER', '命题');
  const identityCalls = [];
  direct.T.requireMakeCardTemplate = () => {};
  direct.T.processOldTemplateCard = n => { identityCalls.push(['migrate', n.noteId]); return after; };
  direct.T.ensureLegacyCardTemplate = n => identityCalls.push(['template', n.noteId]);
  direct.T.templateMergedCardMake = (n,t) => identityCalls.push(['finish', n.noteId, t]);
  direct.T.syncFinalMakeCardIndex = (n,o) => { identityCalls.push(['index', n.noteId, o.staleIds[0]]); return {success:true}; };
  assert.equal(direct.T.makeLegacyCard(before, {noteType:'命题'}), after);
  assert.deepEqual(identityCalls, [['migrate','BEFORE'],['template','AFTER'],['finish','AFTER','命题'],['index','AFTER','BEFORE']]);
  direct.T.requireMakeCardTemplate = () => { throw Error('missing template'); };
  assert.throws(() => direct.T.makeLegacyCard(before, {noteType:'命题'}), /missing template/);
  assert.equal(identityCalls.length,4);

  const mapped = runtime();
  const mappedSource = new mapped.Note('RAW', '命题', [text('raw only'), field('remark'), text('archive'), field('应用'), text('keep')]);
  mapped.T.getSafeComments = (n, manager) => manager && n === mappedSource ? n.comments.slice(1) : n.comments;
  const originalMapping = mapped.T.getRawCommentIndicesForManagerIndices;
  mapped.T.getRawCommentIndicesForManagerIndices = function(n, indices) { return n === mappedSource ? indices.map(i => i + 1) : originalMapping.call(this,n,indices); };
  mapped.T.processOldTemplateCard(mappedSource, { preserveCoreFields: true });
  assert.deepEqual(mappedSource.comments.map(c => c.text), ['raw only','应用','keep']);
  assert.deepEqual(mappedSource.childNotes[0].comments.map(c => c.text), ['remark','archive']);

  const silent = runtime();
  const silentA = new silent.Note('SILENT-A','命题'), silentB = new silent.Note('SILENT-B','命题',[text('must preserve')]);
  const realMerge = silent.Note.prototype.mergeInto;
  silent.Note.prototype.mergeInto = function(target) { if (this.noteId.startsWith('extracted-')) return; return realMerge.call(this,target); };
  const silentPlan = await silent.prepare(silentB,silentA,'merge');
  const silentResult = await silent.call('organizationexecute',silentPlan);
  assert.equal(silentResult.requiresUndo,true);
  assert.equal(silentB.comments[0].text,'must preserve','silent native copy failure must not remove original content');

  const cancelled = runtime();
  const cancelSource = new cancelled.Note('CANCEL-B','命题'), cancelTarget = new cancelled.Note('CANCEL-A','命题');
  const cancelPlan = await cancelled.prepare(cancelSource,cancelTarget,'merge');
  let finish;
  cancelled.context.KnowledgeBaseNetwork.callMNAIWithNotification = () => new Promise(resolve => { finish = resolve; });
  const inFlight = cancelled.call('organizationsearch',{ ...cancelPlan,stage:'equivalent',candidateIds:['CANCEL-A'],modelSource:'fixture',model:'fixture' });
  await Promise.resolve(); await Promise.resolve();
  await cancelled.call('organizationcancel');
  finish('{"ranked":[]}');
  assert.equal((await inFlight).success,false,'cancelled model reply cannot be accepted');
  for (const pinFailure of ['', 'apply', 'verify', 'native-after-request']) {
    const pinned = runtime();
    const pa = new pinned.Note('PIN-A','命题'), pb = new pinned.Note('PIN-B','命题',[text('pinned body')]);
    let pinId = 'PIN-B'; const receipts = [], operations = [];
    pinned.context.mnpinnerPublicApi = { prepareCardPinsNoteIdMigration(from,to) { return {
      apply() { operations.push('apply'); if (pinFailure === 'apply') throw Error('persist failed'); pinId = to; return {success:true}; },
      verify() { if (pinFailure === 'verify') return {success:false}; return {success:pinId === to}; },
      rollback() { operations.push('rollback'); pinId = from; return {success:true}; },
      commit() { operations.push('commit'); return {success:true}; },
    }; } };
    pinned.context.KnowledgeBaseMergeTransaction = { ...pinned.context.KnowledgeBaseMergeTransaction, resolvePinMigrationAPI: pinned.context.KnowledgeBaseMergeTransaction.resolvePinMigrationAPI, registerExternalUndoReceipt(r) { receipts.push(r); }, forgetUndoReceipt(r) { const i=receipts.indexOf(r); if(i>=0)receipts.splice(i,1); } };
    assert.equal(typeof pinned.context.pinnerUtils,'undefined');
    assert.equal(typeof pinned.context.pinnerConfig,'undefined');
    if (pinFailure === 'native-after-request') pb.mergeInto = () => { throw new Error('native retirement buffered'); };
    const pp = await pinned.prepare(pb,pa,'merge');
    const pr = await pinned.call('organizationexecute',pp);
    if (pinFailure === 'native-after-request') {
      assert.equal(pr.success,false); assert.equal(pr.requiresUndo,true); assert.equal(pinId,'PIN-A');
      assert.equal(operations.includes('rollback'),false,'buffered native retirement must not reverse Pins to the visible source');
      assert.equal(receipts[0].nativeRetirementRequested,true);
    }
    else if (pinFailure) { assert.equal(pr.requiresUndo,true); assert.equal(pinId,'PIN-B'); assert.ok(pinned.notes.has('PIN-B')); }
    else {
      assert.equal(pr.success,true,pr.error); assert.equal(pinId,'PIN-A'); assert.equal(receipts.length,1);
      const receipt = receipts[0]; assert.equal(receipt.isSourceActive({noteid:'PIN-B',groupNoteId:'PIN-A'}),false);
      assert.equal(receipt.isSourceActive({noteid:'PIN-B'}),true); assert.equal(receipt.getMergeState(), 'merged');
      pinned.notes.set('PIN-B', pb); pb.groupNoteId = 'UNRELATED'; pb.realGroupNoteIdForTopicId = () => 'UNRELATED';
      assert.equal(receipt.getMergeState(), 'unknown');
    }
  }
  const unsupportedPin = runtime();
  const upa = new unsupportedPin.Note('UPA','命题'), upb = new unsupportedPin.Note('UPB','命题');
  unsupportedPin.context.mnpinnerPublicApi = {};
  const upp = await unsupportedPin.prepare(upb,upa,'merge');
  assert.equal((await unsupportedPin.call('organizationexecute',upp)).success,false);
  assert.equal(unsupportedPin.events.includes('undo'),false,'unsupported Pin API must fail before mutation');

  const intermediate = runtime();
  const ia = new intermediate.Note('IA','命题',[field('证明'),text('target proof'),field('应用')]);
  const ib = new intermediate.Note('IB','命题',[text('excerpt'),{type:'linkComment',text:'usage'},text('inline citation remains')]);
  const required = new intermediate.Note('REQUIRED','归类');
  required.title = required.noteTitle = '“所需命题”相关命题';
  required.addChild(ib);
  assert.equal(intermediate.T.isRequiredPropositionsClassification(required),true);
  assert.equal(intermediate.T.isIntermediateKnowledge(ib),true);
  assert.equal(intermediate.T.isIntermediateKnowledge(ia),false,'a card outside required-proposition ancestry is not intermediate');
  const branch = new intermediate.Note('DEPENDENCY-BRANCH','命题');
  const nested = new intermediate.Note('NESTED-DEPENDENCY','命题');
  const completed = new intermediate.Note('COMPLETE-DEPENDENCY','命题',[field('证明'),field('应用')]);
  required.addChild(branch); branch.addChild(nested); required.addChild(completed);
  assert.equal(intermediate.T.isIntermediateKnowledge(nested),true,'required ancestry is recognized through an intermediate branch');
  assert.equal(intermediate.T.isIntermediateKnowledge(completed),false,'template-completed dependency is not intermediate');
  const ip = await intermediate.prepare(ib,ia,'merge');
  const ir = await intermediate.call('organizationexecute',ip);
  assert.equal(ir.success,true,ir.error);
  const appIndex = ia.comments.findIndex(c => c.text === '应用');
  assert.ok(ia.comments.findIndex(c => c.text === 'usage') > appIndex);
  assert.ok(ia.comments.findIndex(c => c.text === 'inline citation remains') < appIndex);
  assert.equal(ia.aliases,undefined,'temporary intermediate title is not collected as an alias');
  assert.equal(required.tags,undefined); assert.equal(ib.tags,undefined); assert.equal(ia.tags,undefined);

  const grouped = runtime();
  const backing = new grouped.Note('BACKING', '命题');
  const group = new grouped.Note('GROUP', '命题', [text('unreviewed group content')]);
  backing.groupNoteId = group.noteId; grouped.setFocus(backing);
  const backingContext = await grouped.call('organizationcontext');
  assert.equal(backingContext.success, false, 'a backing excerpt must never preview as a standalone source');
  assert.equal(grouped.events.includes('undo'), false);

  const foreign = runtime();
  const localSource = new foreign.Note('LOCAL', '命题'), foreignTarget = new foreign.Note('FOREIGN', '命题');
  foreignTarget.notebookId = 'OTHER-BOOK'; foreign.setFocus(localSource);
  const localContext = await foreign.call('organizationcontext');
  const foreignModel = await foreign.call('organizationmodel', { sourceId:localSource.noteId, sourceRevision:localContext.source.revision, targetId:foreignTarget.noteId });
  assert.equal(foreignModel.success, false, 'cross-notebook targets must reject before preview or mutation');
  assert.equal(foreign.events.includes('undo'), false);

  for (const mutate of [
    (r, source) => { source.groupNoteId = 'OTHER-GROUP'; },
    (r, source, target) => { target.groupNoteId = 'OTHER-GROUP'; },
    (r, source, target) => { source.notebookId = target.notebookId = 'OTHER-BOOK'; },
    r => { r.context.MNUtil.currentNotebookId = 'OTHER-BOOK'; },
  ]) {
    const guarded = runtime(), a = new guarded.Note('A','命题'), b = new guarded.Note('B','命题',[text('source')]);
    const pending = await guarded.prepare(b,a,'merge'); mutate(guarded,b,a);
    const denied = await guarded.call('organizationexecute',pending);
    assert.equal(denied.success,false,'notebook or group changes invalidate a preview');
    assert.equal(guarded.events.includes('undo'),false,'invalid identity must reject before undo group');
    assert.equal(b.comments[0].text,'source');
  }

  for (const corrupt of ['empty','changed']) {
    const guarded = runtime(), a = new guarded.Note('A'), b = new guarded.Note('B','归类',[field('所属'),text('irreplaceable annotation')]);
    const pending = await guarded.prepare(b,a);
    const extract = guarded.T.extractComments;
    guarded.T.extractComments = (source,indices) => { const copy = extract(source,indices); copy.comments = corrupt === 'empty' ? [] : [text('wrong copy')]; return copy; };
    const denied = await guarded.call('organizationexecute',pending);
    assert.equal(denied.success,false,'an incomplete structural archive cannot count as a successful transfer');
    assert.equal(denied.requiresUndo,true);
    assert.ok(b.comments.some(comment=>comment.text==='irreplaceable annotation'),'original annotations remain until the archive verifies');
  }

  const references = runtime();
  const referenceTarget = new references.Note('TARGET'), referenceSource = new references.Note('SOURCE','归类',[
    field('所属'),{type:'linkComment',text:'PARENT'},{type:'linkComment',text:'MANUAL-REFERENCE'},
  ]), actualParent = new references.Note('PARENT'); actualParent.addChild(referenceSource);
  const referencePlan = await references.prepare(referenceSource,referenceTarget);
  const referenceResult = await references.call('organizationexecute',referencePlan);
  assert.equal(referenceResult.success,true,referenceResult.error);
  assert.ok(referenceTarget.childNotes.some(child=>child.comments.some(comment=>comment.text==='MANUAL-REFERENCE')),
    'non-structural references in a structural field must remain in the archive');

  const locked = runtime(), lockSource = new locked.Note('B','命题'), lockTarget = new locked.Note('A','命题');
  const lockedPlan = await locked.prepare(lockSource,lockTarget,'merge');
  const customToken = { action:'custom' }; locked.controller._searchMutationInFlight = customToken;
  assert.equal((await locked.call('organizationexecute',lockedPlan)).success,false,'custom and semantic mutations must share one controller lock');
  assert.equal(locked.controller._searchMutationInFlight,customToken,'a refused action cannot release another action lock');
  assert.equal(locked.events.includes('undo'),false);

  for (const kind of ['text','image']) for (const intent of ['merge','proof']) {
    const guarded = runtime();
    const a = new guarded.Note('A','命题',[field('证明'),text('existing proof'),field('应用')]);
    const b = new guarded.Note('B','命题',[text('prefix'),field('证明'),text('source proof'),field('自定义字段'),text('unknown content')]);
    Object.assign(b,{docMd5:'DOCUMENT',startPage:2,endPage:3,
      excerptText:kind==='text'?'document primary excerpt':'',excerptPic:kind==='image'?{paint:'IMAGE',selLst:[{pageNo:2,rect:{x:1,y:2,width:3,height:4}}]}:null});
    const child = new guarded.Note('CHILD','命题',[text('child content')]); b.addChild(child);
    const snapshot = guarded.context.KnowledgeBaseMergeTransaction.captureNativeExcerptSnapshot(b);
    guarded.T.toNoExcerptVersion = () => { throw Error('primary excerpts must not convert to a temporary group'); };
    guarded.T.extractComments = () => { throw Error('native excerpt merge must not clone comments'); };
    b.clone = b.removeCommentsByIndexArr = () => { throw Error('native excerpt sources cannot be cloned or cleaned'); };
    const p = await guarded.prepare(b,a,intent), result = await guarded.call('organizationexecute',p);
    assert.equal(result.success,true,`${kind}/${intent}: ${result.error}`);
    assert.equal(guarded.notes.get('B'),b); assert.equal(b.groupNoteId,'A'); assert.equal(child.parentNote,a);
    assert.equal(guarded.context.KnowledgeBaseMergeTransaction.captureNativeExcerptSnapshot(b),snapshot);
    assert.ok(a.comments.some(comment=>comment.type==='LinkNote'&&comment.noteid==='B'));
    for (const value of ['existing proof','source proof','自定义字段','unknown content']) assert.ok(a.comments.some(comment=>comment.text===value),value);
    const proof = guarded.T.findFieldObjectByNormalizedName(a,'证明');
    const mainIndex = a.comments.findIndex(comment=>comment.noteid==='B');
    assert.equal(proof.excludingFieldBlockIndexArr.includes(mainIndex),intent==='proof','primary excerpt must reach the selected destination field');
  }

  const ownedMerge = runtime();
  const oa = new ownedMerge.Note('A','归类',[field('相关思考'),text('old thought')]);
  const ob = new ownedMerge.Note('B','归类',[field('所属'),text('structural annotation'),{type:'LinkNote',noteid:'E',q_htext:'owned excerpt'},
    field('自定义字段'),{type:'LinkNote',noteid:'IMAGE',q_hpic:{paint:'IMAGE-DATA'}}]);
  const oe = new ownedMerge.Note('E','命题'); oe.excerptText='owned excerpt'; oe.groupNoteId='B';
  const oi = new ownedMerge.Note('IMAGE','命题'); oi.excerptPic={paint:'IMAGE-DATA'}; oi.groupNoteId='B';
  ownedMerge.T.extractComments = () => { throw Error('embedded native excerpts cannot pass through cloned extraction'); };
  ob.removeCommentsByIndexArr = () => { throw Error('embedded excerpt owners cannot be removed from the source'); };
  const ownedPlan = await ownedMerge.prepare(ob,oa), ownedResult = await ownedMerge.call('organizationexecute',ownedPlan);
  assert.equal(ownedResult.success,true,ownedResult.error);
  assert.equal(ownedMerge.notes.get('E'),oe); assert.equal(ownedMerge.notes.get('IMAGE'),oi);
  assert.ok(oa.comments.some(comment=>comment.noteid==='E')); assert.ok(oa.comments.some(comment=>comment.noteid==='IMAGE'));
  assert.ok(oa.comments.some(comment=>comment.text==='structural annotation'));
  assert.ok(oa.comments.some(comment=>comment.text==='自定义字段'));

  for (const flags of [{},{draft:true},{q_htext:''}]) {
    const guarded = runtime(), a = new guarded.Note('A','命题'), b = new guarded.Note('B','命题',[{type:'LinkNote',noteid:'E',...flags}]);
    const e = new guarded.Note('E','命题');
    guarded.T.extractComments = () => { throw Error('empty or draft native LinkNote still owns native content'); };
    const p = await guarded.prepare(b,a,'merge'), result = await guarded.call('organizationexecute',p);
    assert.equal(result.success,true,result.error); assert.equal(guarded.notes.get('E'),e);
    assert.ok(a.comments.some(comment=>comment.noteid==='E'),'empty native payloads cannot return to clone-and-delete');
  }

  for (const owner of ['source', 'target']) for (const payload of [{q_htext:'historical excerpt'}, {q_hpic:{paint:'HISTORICAL-IMAGE',selLst:[{pageNo:2}]}}]) {
    const orphaned = runtime(), comment = {type:'LinkNote',noteid:'MISSING',...payload};
    const a = new orphaned.Note('A','命题',owner === 'target' ? [comment] : []);
    const b = new orphaned.Note('B','命题',owner === 'source' ? [comment] : [text('source content')]);
    const p = await orphaned.prepare(b,a,'merge'), result = await orphaned.call('organizationexecute',p);
    assert.equal(result.success,true,`${owner}: ${result.error}`);
    assert.deepEqual(a.comments.find(c => c.noteid === 'MISSING'),comment,'historical inline excerpt must survive intact');
    assert.equal(orphaned.notes.has('MISSING'),false,'merge must not fabricate a backing card');
  }
  for (const owner of ['source','target']) for (const payload of [{},{draft:true,q_htext:'draft'},{q_hblank:true,q_htext:'blank'},{q_htext:'   '},{q_hpic:{}}]) {
    const guarded = runtime(), comment = {type:'LinkNote',noteid:'MISSING',...payload};
    const a = new guarded.Note('A','命题',owner === 'target' ? [comment] : []);
    const b = new guarded.Note('B','命题',owner === 'source' ? [comment] : [text('source')]);
    const p = await guarded.prepare(b,a,'merge'), result = await guarded.call('organizationexecute',p);
    assert.equal(result.success,true,result.error);
    assert.deepEqual(a.comments.find(c => c.noteid === 'MISSING'),comment,'empty, blank and draft historical comments must remain verbatim');
    assert.equal(guarded.notes.has('MISSING'),false);
  }
  for (const fault of ['drop','change','metadata-change','commit-change','duplicate-loss']) {
    const guarded = runtime(), comment = {type:'LinkNote',noteid:'MISSING',q_htext:'historical',documentAssociation:{page:2,document:'DOC'}};
    const a = new guarded.Note('A','命题',fault === 'duplicate-loss' ? [structuredClone(comment)] : []);
    const b = new guarded.Note('B','命题',[comment]);
    const merge = a.merge.bind(a);
    a.merge = source => {
      merge(source);
      if (fault === 'drop' || fault === 'duplicate-loss') a.comments.pop();
      if (fault === 'change') a.comments.at(-1).q_htext = 'changed';
      if (fault === 'metadata-change') a.comments.at(-1).documentAssociation.page = 9;
    };
    if (fault === 'commit-change') guarded.context.MNUtil.undoGrouping = fn => { guarded.events.push('undo'); fn(); a.comments.at(-1).q_htext = 'changed after commit'; };
    const p = await guarded.prepare(b,a,'merge'), result = await guarded.call('organizationexecute',p);
    assert.equal(result.success,false,`${fault}: orphan loss cannot count as success`);
    assert.equal(result.requiresUndo,true,`${fault}: native failure requires undo`);
  }
  {
    const guarded = runtime(), a = new guarded.Note('A','命题');
    const b = new guarded.Note('B','命题',[{type:'LinkNote',noteid:'excerpt',q_htext:'original'}]);
    const e = new guarded.Note('EXCERPT','命题'); e.excerptText = 'original';
    const merge = a.merge.bind(a);
    a.merge = source => { merge(source); guarded.notes.delete('EXCERPT'); };
    const p = await guarded.prepare(b,a,'merge'), result = await guarded.call('organizationexecute',p);
    assert.equal(result.requiresUndo,true,'case differences must not classify an existing backing as an orphan');
  }

  const missingNative = runtime(), missingSource = new missingNative.Note('B','命题'), missingTarget = new missingNative.Note('A','命题');
  missingSource.excerptText='primary'; missingTarget.merge=null;
  const missingPlan = await missingNative.prepare(missingSource,missingTarget,'merge');
  assert.equal((await missingNative.call('organizationexecute',missingPlan)).success,false);
  assert.equal(missingNative.events.includes('undo'),false,'missing native merge API must reject before any write');

  for (const fault of ['silent','source-deleted','document-changed','target-content-changed','silent-sort','residual-parent']) {
    const guarded = runtime(), a = new guarded.Note('A','命题',[field('证明'),text('existing target')]);
    const b = new guarded.Note('B','命题',[text('source prefix')]); b.excerptText='primary excerpt'; b.docMd5='DOCUMENT'; b.startPage=2;
    const parent = new guarded.Note('PARENT'); parent.addChild(b);
    const nativeMerge = a.merge.bind(a);
    a.merge = source => {
      if (fault === 'silent') return;
      nativeMerge(source);
      if (fault === 'source-deleted') guarded.notes.delete(source.noteId);
      if (fault === 'document-changed') source.docMd5='OTHER';
      if (fault === 'target-content-changed') a.comments[1].text='lost target';
      if (fault === 'residual-parent') { delete source.groupNoteId; parent.addChild(source); }
    };
    if (fault === 'silent-sort') a.sortCommentsByNewIndices = () => {};
    if (fault === 'residual-parent') guarded.context.MNUtil.undoGrouping = fn => { guarded.events.push('undo'); fn(); b.groupNoteId='A'; };
    const p = await guarded.prepare(b,a,'merge'), result = await guarded.call('organizationexecute',p);
    assert.equal(result.success,false,`${fault}: native loss or incomplete retirement must never count as success`);
    assert.equal(result.requiresUndo,true,`${fault}: partial native work must report the original undo recovery`);
  }

  const lostBacking = runtime(), lba = new lostBacking.Note('A','命题'), lbb = new lostBacking.Note('B','命题',[
    {type:'LinkNote',noteid:'BACKING',q_htext:'retained excerpt'},
  ]), lbe = new lostBacking.Note('BACKING','命题'); lbe.excerptText='retained excerpt';
  const backingNative = lba.merge.bind(lba);
  lba.merge = source => { backingNative(source); lostBacking.notes.delete('BACKING'); };
  const lbp = await lostBacking.prepare(lbb,lba,'merge'), lbr = await lostBacking.call('organizationexecute',lbp);
  assert.equal(lbr.success,false); assert.equal(lbr.requiresUndo,true,'missing embedded backing must fail after native commit');

  const held = runtime(), heldSource = new held.Note('B','命题',[text('source')]), heldTarget = new held.Note('A','命题');
  const heldPlan = await held.prepare(heldSource,heldTarget,'merge'); let releaseSelection;
  held.T.prepareCardMigrationSelection = () => new Promise(resolve=>{releaseSelection=resolve;});
  const heldInFlight = held.call('organizationexecute',heldPlan);
  for (let turn=0;turn<20&&!releaseSelection;turn++) await Promise.resolve();
  assert.ok(held.controller._searchMutationInFlight,'the shared controller lock must cover asynchronous selection preparation');
  const heldToken = held.controller._searchMutationInFlight;
  assert.equal((await held.call('organizationexecute',heldPlan)).success,false);
  assert.equal(held.controller._searchMutationInFlight,heldToken);
  releaseSelection(); assert.equal((await heldInFlight).success,true);
  assert.equal(held.controller._searchMutationInFlight,null,'a completed action releases only its own token');

  for (const duringWait of [true, false]) {
    const h = runtime(), source = new h.Note('B', '命题', [text('kept')]), target = new h.Note('A', '命题');
    const env = h.context.MNUtil; env.dbFolder = '/fixture/first';
    const plan = await h.prepare(source, target, 'merge');
    if (duringWait) h.T.prepareCardMigrationSelection = async () => { env.dbFolder = '/fixture/second'; };
    else env.dbFolder = '/fixture/second';
    const result = await h.call('organizationexecute', plan);
    assert.equal(result.success, false); assert.match(result.error, /数据库|学习集|窗口/);
    assert.equal(h.events.includes('undo'), false);
    assert.ok(!h.events.some(event => Array.isArray(event) && ['index', 'unindex'].includes(event[0])));
  }
  const tail = runtime(), tailTarget = new tail.Note('A','命题',[field('证明'),text('target proof')]);
  const tailSource = new tail.Note('B','命题',[field('自定义字段'),text('unknown body'),field('证明'),text('source proof')]);
  tailSource.excerptText='primary';
  const tailPlan = await tail.prepare(tailSource,tailTarget,'merge'), tailResult = await tail.call('organizationexecute',tailPlan);
  assert.equal(tailResult.success,true,tailResult.error);
  const lastProof = tail.T.findFieldObjectByNormalizedName(tailTarget,'证明');
  assert.ok(lastProof.excludingFieldBlockIndexArr.some(index=>tailTarget.comments[index].text==='source proof'),
    'the last existing field must receive its body before appended unknown headers');
  const unknownTail = tail.T.findFieldObjectByNormalizedName(tailTarget,'自定义字段');
  assert.deepEqual(Array.from(unknownTail.excludingFieldBlockIndexArr,index=>tailTarget.comments[index].text),['unknown body']);

  for (const fault of ['reorder-children','lose-nested-child']) {
    const guarded = runtime(), a = new guarded.Note('A','命题'), b = new guarded.Note('B','命题'); b.excerptText='primary';
    const first = new guarded.Note('C1','命题'), second = new guarded.Note('C2','命题'), nested = new guarded.Note('NEST','命题');
    a.addChild(first); a.addChild(second); first.addChild(nested);
    const nativeMerge = a.merge.bind(a);
    a.merge = source => { nativeMerge(source); if (fault==='reorder-children') a.childNotes.reverse(); else first.childNotes=[]; };
    const p = await guarded.prepare(b,a,'merge'), result = await guarded.call('organizationexecute',p);
    assert.equal(result.success,false,`${fault}: native merge cannot silently alter the retained tree`);
    assert.equal(result.requiresUndo,true);
  }

  const unretired = runtime(), urSource = new unretired.Note('B','命题',[text('plain source')]), urTarget = new unretired.Note('A','命题');
  urSource.mergeInto = () => {};
  const urPlan = await unretired.prepare(urSource,urTarget,'merge'), urResult = await unretired.call('organizationexecute',urPlan);
  assert.equal(urResult.success,false,'plain source retirement must also be verified after the native group');
  assert.equal(urResult.requiresUndo,true); assert.equal(unretired.notes.get('B'),urSource);

  // Cross-type knowledge merge: 思想方法 -> 命题 maps 原理 -> 证明 while rejecting 定义 -> 命题
  assert.equal(Core.canMergeTypes('思想方法', '命题'), true);
  assert.equal(Core.canMergeTypes('命题', '思想方法'), true);
  assert.equal(Core.canMergeTypes('定义', '命题'), false);
  assert.throws(() => Core.buildPlan({ revision: 'v1', sourceId: 'D1', targetId: 'P1',
    sourceNodes: [node('D1', [], '定义')], targetNodes: [node('P1', [], '命题')] }, 'merge'), /相同知识类型/);
  const cross = runtime();
  const tmSource = new cross.Note('TM-SRC', '思想方法', [field('原理'), text('net convergence proof'), field('相关思考'), text('tm thought')]);
  tmSource.colorIndex = 9;
  const propTarget = new cross.Note('PROP-TGT', '命题', [field('证明'), text('existing proof'), field('相关思考'), field('应用')]);
  const callerCard = new cross.Note('CALLER', '命题', [field('证明'), text('by [tm](marginnote4app://note/TM-SRC)')]);
  const crossPlan = await cross.prepare(tmSource, propTarget, 'merge');
  const crossRes = await cross.call('organizationexecute', crossPlan);
  assert.equal(crossRes.success, true, crossRes.error);
  const mergedProofField = cross.T.findFieldObjectByNormalizedName(propTarget, '证明');
  assert.ok(mergedProofField.excludingFieldBlockIndexArr.some(idx => propTarget.comments[idx].text === 'net convergence proof'),
    'cross-type 思想方法 -> 命题 merge must map 原理 body into target 证明 field');
  assert.ok(callerCard.comments.some(c => c.text && c.text.includes('marginnote4app://note/PROP-TGT')),
    'incoming citations to merged 思想方法 card must point to retained 命题 base card');

  console.log('organization: semantic validation, recursive review, native plan execution, preservation, stale revisions, single undo, replay and AI boundaries passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
