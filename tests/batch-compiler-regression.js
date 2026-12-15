'use strict';
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const bridge = require('../src/modules/KnowledgeBaseBridgeCardCommands');
const hash = value => createHash('sha256').update(value).digest('hex');
const json = JSON.stringify;
let passed = 0;
function test(name,fn) { fn(); console.log('PASS',name); passed++; }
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
function grayRtfExpanded(text) {
  return '{\\rtf1\\ansi\\ansicpg936' +
    '{\\fonttbl\\f0\\fnil\\fcharset134 PingFangSC-Regular;}' +
    '{\\colortbl;\\red255\\green255\\blue255;\\red135\\green135\\blue135;}' +
    '{\\*\\expandedcolortbl;;\\cssrgb\\c60000\\c60000\\c60000;}' +
    '\\pard\\pardirnatural \\f0\\fs26 \\cf2 \\uc0' + rtfText(text) + '}';
}
function grayRtfOrdinary(text) {
  return '{\\rtf1\\ansi\\ansicpg936' +
    '{\\colortbl;\\red255\\green255\\blue255;\\red153\\green153\\blue153;}' +
    '\\pard\\f0\\fs26 \\cf2 \\uc0' + rtfText(text) + '}';
}
const HOST_GRAY_RTF = '{\\rtf1\\ansi\\ansicpg936\\cocoartf2908' +
  '{\\fonttbl\\f0\\fnil\\fcharset134 PingFangSC-Regular;}' +
  '{\\colortbl;\\red255\\green255\\blue255;\\red135\\green135\\blue135;}' +
  '{\\*\\expandedcolortbl;;\\cssrgb\\c60000\\c60000\\c60000;}' +
  "\\pard\\pardirnatural \\f0\\fs26 \\cf2 \\uc0\\'b9\\'d8\\'bc\\'fc\\'b4\\'ca\\'a3\\'ba" +
  '\\u25968 \\u23398 }';
function fixture(count=10, opts={}) {
  const f = {created:0,saves:0,refresh:0,groups:0,grayRtf:grayRtfExpanded,templateIds:[]}, journal = new Map(), values = {}, writes = [];
  const slots = opts.slots || [{kind:'markdown',text:'设 $x$ 𝔻'},{kind:'template_header',headerText:'证明'},
    {kind:'markdown',text:'证明 ∎'},{kind:'template_header',headerText:'相关思考'},
    {kind:'markdown',text:'思考'},{kind:'rich_gray',text:'关键词：数学'},
    ...['相关链接','应用'].map(headerText=>({kind:'template_header',headerText}))];
  const expected = hash(json(slots.map((s,i)=>[i+1,s.kind==='markdown'?'TextNote':'HtmlNote',s.text||s.headerText])));
  const templateName = opts.templateName || '命题';
  const colorIndex = opts.colorIndex ?? (templateName === '例子' ? 7 : 10);
  const cards = Array.from({length:count},(_,i)=>({cardKey:'k'+i,cardOpId:'op'+i,mode:'create_new',
    title:'card'+i,parentNoteId:i===1?null:'p',parentRefCardKey:i===1?'k0':null,colorIndex,fillIndex:2,
    slots:structuredClone(slots),expectedSlotCount:slots.length,expectedContentSha256:expected}));
  function note(noteId,noteTitle) {
    return {noteId,noteTitle,notebookId:'book',childNotes:[],comments:[],
      addChild(child){child.parentNote=this; this.childNotes.push(child);},
      appendMarkdownComment(text){
        if (f.fail === noteId) throw Error('markdown failed');
        this.comments.push({type:'TextNote',text,markdown:!f.downgrade});
      },
      moveCommentsByIndexArr([i],j){this.comments.splice(j,0,...this.comments.splice(i,1));},
      removeCommentsByIndexArr([i]){
        assert.equal(this.comments[i].text,'关键词 ');
        if (!f.keep) this.comments.splice(i,1);
      },
      appendRichTextComment(text,style){
        assert.deepEqual(style,{fontName:'PingFangSC-Regular',fontSize:13,textColor:'#999999'});
        this.comments.push({type:'HtmlNote',text,html:'<span style="color:#999999">'+text+'</span>',
          rtf:f.grayRtf(text)});
      }};
  }
  const notes = {p:note('p','parent'),c:note('c','control'),t:note('t','template'),
    e:note('e','example template'),r:note('r','counterexample template')};
  notes.t.comments = ['证明','相关思考','关键词 ','相关链接','应用'].map(text=>({
    type:'HtmlNote',text,rtf:'{\\rtf1 '+text+'}'}));
  notes.t.comments[2].medialst = [];
  notes.e.comments = ['证明','相关思考','关键词 ','相关链接','应用'].map(text=>({
    type:'HtmlNote',text,rtf:'{\\rtf1 example '+text+'}'}));
  notes.e.comments[2].medialst = [];
  notes.r.comments = ['反例','相关思考','关键词 ','相关链接','应用'].map(text=>({
    type:'HtmlNote',text,rtf:'{\\rtf1 counterexample '+text+'}'}));
  notes.r.comments[2].medialst = [];
  notes.c.options = {[bridge.ADDON_OPTIONS_KEY]:values};
  notes.c.setAddonValueForKey = (v,k)=>{
    writes.push(k);
    if (v===null) delete values[k]; else {assert(Buffer.byteLength(v)<=16384);values[k]=v;}
    return true;
  };
  const deps = {context:()=>({studySetId:'book',database:'db'}),receiptPath:(_,id)=>id,
    readReceipt:path=>structuredClone(journal.get(path)??null),
    writeReceipt:(path,data)=>journal.set(path,structuredClone(data)),digest:hash,
    getNote:id=>notes[id],wrapNote:n=>n,getTemplate:()=>({cloneAndMergeById(n,id){
      f.templateIds.push(id);
      n.comments.push(...structuredClone(notes[id].comments));
      return 'consumed';
    },types:opts.types || {命题:{templateNoteId:'t'}}}),
    batchNotebook:()=>({}),batchDocument:()=>!f.noDoc,
    batchCreate:title=>{const id='n'+(++f.created);return notes[id]=note(id,title);},
    batchGroup:fn=>{f.groups++;f.inGroup=true;try {fn();} finally {f.inGroup=false;}},
    batchRefresh:()=>f.refresh++,saveDatabase:()=>{assert(!f.inGroup);f.saves++;f.afterSave?.();return !f.saveFail;},
    logError:e=>{throw e;}};
  const job = {schemaVersion:1,studySetId:'book',controlNoteId:'c',templateName,
    allowSummary:false,requireMainDocument:true,cards,backlinks:[]};
  function run(id='a',rpcId='rpc'+id,status=false) {
    const jobId = job.jobId = 'kbjob_'+id, action = status?'batchCompileStatus':'batchCompileCards';
    const payload = json(job), payloadSha256 = hash(payload);
    const meta = {schemaVersion:1,studySetId:'book',controlNoteId:'c',jobId,rpcId,action,
      issuedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString(),
      chunkCount:2,totalBytes:Buffer.byteLength(payload),payloadSha256};
    values.kbBatchChunk_000=payload.slice(0,20);
    values.kbBatchChunk_001=payload.slice(20);
    f.edit?.(values,meta);
    values.kbBatchMeta=json(meta);
    values.bridgeRpcId=rpcId;
    values.bridgeRpcPending='1';
    values.bridgeRpcMessage='mnknowledgebase?action='+action+'&jobId='+jobId+'&rpcId='+rpcId+'&schemaVersion=1'+
      (status?'':'&chunkCount=2&payloadSha256='+payloadSha256);
    bridge.runCardCommandForNote({},'kbDispatchBridgeBroadcast','c',deps);
    if (values.bridgeRpcPending) return null;
    assert.equal(values.bridgeRpcResultId,rpcId);
    assert.equal(writes.at(-1),'bridgeRpcPending');
    return JSON.parse(values.bridgeRpcResult||Array.from({length:+values.bridgeRpcResultChunkCount},
      (_,i)=>values['bridgeRpcResultChunk'+i]).join(''));
  }
  return Object.assign(f,{run,job,cards,notes,values,journal,deps,expected});
}
test('native style receipt',()=>{
  const f=fixture(1);
  assert.deepEqual(f.run().cards[0].styleAudit,{templateRtfVerified:true,headerRtfCount:4,
    headerRtfMatched:4,keywordGrayVerified:true,markdownAllTrue:true});
});
const exampleSlots = [
  {kind:'markdown',role:'陈述',text:'设 $a_n$ 为测试陈述，证明目标结论。'},
  {kind:'template_header',headerText:'证明'},
  {kind:'markdown',role:'证明',text:'<span id="method">方法一：直接展开</span>'},
  {kind:'markdown',role:'证明',text:'证法一：由定义直接计算可得 $a_n^2\\ge 0$。'},
  {kind:'markdown',role:'证明',text:'证法二：由归纳法可得目标结论。∎'},
  {kind:'template_header',headerText:'相关思考'},
  {kind:'markdown',role:'相关思考',text:'相关思考：对比例子与命题的适用边界。'},
  {kind:'rich_gray',role:'关键词',text:'关键词：例子、双证法、方法分隔条、∎'},
  {kind:'template_header',headerText:'相关链接'},
  {kind:'markdown',role:'相关链接',text:'- [相关命题](marginnote4app://note/PARENT)'},
  {kind:'template_header',headerText:'应用'},
  {kind:'markdown',role:'应用',text:'应用：用于检验例子卡原生批编译。'},
];
const bothTemplates = {命题:{templateNoteId:'t'},例子:{templateNoteId:'e'}};
const allTemplates = {命题:{templateNoteId:'t'},例子:{templateNoteId:'e'},反例:{templateNoteId:'r'}};
const counterexampleSlots = [
  {kind:'markdown',role:'陈述',text:'设数列 $a_n$ 满足题设条件，考察结论是否成立。'},
  {kind:'template_header',headerText:'反例'},
  {kind:'markdown',role:'反例',text:'反例：取 $a_n=(-1)^n$，题设条件成立而结论不成立。'},
  {kind:'template_header',headerText:'相关思考'},
  {kind:'markdown',role:'相关思考',text:'相关思考：反例说明条件不可削弱。'},
  {kind:'rich_gray',role:'关键词',text:'关键词：反例、条件必要性、收敛'},
  {kind:'template_header',headerText:'相关链接'},
  {kind:'markdown',role:'相关链接',text:'- [相关命题](marginnote4app://note/PARENT)'},
  {kind:'template_header',headerText:'应用'},
  {kind:'markdown',role:'应用',text:'应用：用于检验反例卡原生批编译。'},
];
test('counterexample card compiles with the native counterexample template and full style audit',()=>{
  const f=fixture(1,{templateName:'反例',colorIndex:3,slots:counterexampleSlots,types:allTemplates});
  f.cards[0].title='【反例 >> 数列收敛】条件不可削弱';
  const r=f.run();
  assert.equal(r.ok,true,r.error);
  assert.equal(r.status,'completed');
  assert.deepEqual(f.templateIds,[allTemplates['反例'].templateNoteId]);
  assert.notEqual(allTemplates['反例'].templateNoteId,allTemplates['命题'].templateNoteId);
  assert.notEqual(allTemplates['反例'].templateNoteId,allTemplates['例子'].templateNoteId);
  assert.equal(f.cards[0].colorIndex,3);
  assert.equal(f.cards[0].fillIndex,2);
  const created=f.notes.n1;
  assert.equal(created.colorIndex,3);
  assert.equal(created.fillIndex,2);
  const card=r.cards[0];
  assert.equal(card.stage,'verified');
  assert.equal(card.slotCount,10);
  assert.equal(card.contentSha256,f.expected);
  assert.deepEqual(card.styleAudit,{templateRtfVerified:true,headerRtfCount:4,
    headerRtfMatched:4,keywordGrayVerified:true,markdownAllTrue:true});
  const comments=created.comments;
  assert.equal(comments.length,10);
  assert.equal(comments[1].type,'HtmlNote');
  assert.equal(comments[1].text,'反例');
  assert.ok(comments.every(c=>!c.text.includes('证明')));
  assert.equal(comments.filter(c=>c.text.trim()==='关键词').length,0);
  assert.equal(comments[5].text,'关键词：反例、条件必要性、收敛');
});
test('counterexample role rejects mismatched card colors',()=>{
  for (const colorIndex of [10,7]) {
    const f=fixture(1,{templateName:'反例',colorIndex,slots:counterexampleSlots,types:allTemplates});
    f.cards[0].title='【反例 >> 极限】测试';
    const r=f.run();
    assert.equal(r.errorCode,'KB_BATCH_INVALID_PAYLOAD');
    assert.equal(r.status,'rejected');
    assert.deepEqual([f.created,f.saves,f.journal.size],[0,0,0]);
  }
});
test('counterexample role rejects formal titles of other roles',()=>{
  for (const title of ['【命题 >> 极限】测试','【例子 >> 极限】测试']) {
    const f=fixture(1,{templateName:'反例',colorIndex:3,slots:counterexampleSlots,types:allTemplates});
    f.cards[0].title=title;
    const r=f.run();
    assert.equal(r.errorCode,'KB_BATCH_INVALID_PAYLOAD');
    assert.equal(r.status,'rejected');
    assert.deepEqual([f.created,f.saves,f.journal.size],[0,0,0]);
  }
});
test('counterexample role rejects proof first header',()=>{
  const wrongSlots=structuredClone(counterexampleSlots);
  wrongSlots[1].headerText='证明';
  const missing=fixture(1,{templateName:'反例',colorIndex:3,slots:wrongSlots,types:allTemplates});
  const missingResult=missing.run();
  assert.equal(missingResult.errorCode,'KB_BATCH_TEMPLATE_HEADER_MISSING');
  assert.equal(missingResult.status,'rejected');
  assert.deepEqual([missing.created,missing.saves,missing.journal.size],[0,0,0]);
  const forged=fixture(1,{templateName:'反例',colorIndex:3,slots:wrongSlots,types:allTemplates});
  forged.notes.r.comments[0].text='证明';
  const forgedResult=forged.run();
  assert.equal(forgedResult.errorCode,'KB_BATCH_TEMPLATE_LAYOUT');
  assert.equal(forgedResult.status,'rejected');
  assert.deepEqual([forged.created,forged.saves,forged.journal.size],[0,0,0]);
});
test('proof and example roles reject counterexample first header',()=>{
  const wrongSlots=structuredClone(counterexampleSlots);
  wrongSlots[1].headerText='反例';
  for (const [templateName,colorIndex,templateKey] of [['命题',10,'t'],['例子',7,'e']]) {
    const missing=fixture(1,{templateName,colorIndex,slots:wrongSlots,types:allTemplates});
    const missingResult=missing.run();
    assert.equal(missingResult.errorCode,'KB_BATCH_TEMPLATE_HEADER_MISSING');
    assert.equal(missingResult.status,'rejected');
    assert.deepEqual([missing.created,missing.saves,missing.journal.size],[0,0,0]);
    const forged=fixture(1,{templateName,colorIndex,slots:wrongSlots,types:allTemplates});
    forged.notes[templateKey].comments[0].text='反例';
    const forgedResult=forged.run();
    assert.equal(forgedResult.errorCode,'KB_BATCH_TEMPLATE_LAYOUT');
    assert.equal(forgedResult.status,'rejected');
    assert.deepEqual([forged.created,forged.saves,forged.journal.size],[0,0,0]);
  }
});
test('proof and example roles reject counterexample color',()=>{
  for (const templateName of ['命题','例子']) {
    const f=fixture(1,{templateName,colorIndex:3,types:allTemplates});
    const r=f.run();
    assert.equal(r.errorCode,'KB_BATCH_INVALID_PAYLOAD');
    assert.equal(r.status,'rejected');
    assert.deepEqual([f.created,f.saves,f.journal.size],[0,0,0]);
  }
});
test('example card compiles with the native example template and full style audit',()=>{
  const f=fixture(1,{templateName:'例子',slots:exampleSlots,types:bothTemplates});
  const r=f.run();
  assert.equal(r.ok,true,r.error);
  assert.equal(r.status,'completed');
  assert.deepEqual(f.templateIds,['e']);
  assert.equal(f.cards[0].colorIndex,7);
  const card=r.cards[0];
  assert.equal(card.stage,'verified');
  assert.equal(card.slotCount,12);
  assert.equal(card.contentSha256,f.expected);
  assert.deepEqual(card.styleAudit,{templateRtfVerified:true,headerRtfCount:4,
    headerRtfMatched:4,keywordGrayVerified:true,markdownAllTrue:true});
  const comments=f.notes.n1.comments;
  assert.equal(comments.length,12);
  assert.equal(comments.filter(c=>c.text.trim()==='关键词').length,0);
  assert.ok(comments.some(c=>c.type==='TextNote'&&c.text.includes('<span id="method">')));
  assert.ok(comments.some(c=>c.type==='TextNote'&&c.text.includes('∎')));
  assert.equal(comments[7].text,'关键词：例子、双证法、方法分隔条、∎');
});
test('invalid batch templateName is rejected',()=>{
  for (const templateName of ['定义','未知','toString']) {
    const f=fixture(1,{templateName});
    const r=f.run();
    assert.equal(r.errorCode,'KB_BATCH_INVALID_PAYLOAD');
    assert.equal(r.status,'rejected');
    assert.deepEqual([f.created,f.saves,f.journal.size],[0,0,0]);
  }
});
test('missing example template is rejected',()=>{
  const f=fixture(1,{templateName:'例子'});
  const r=f.run();
  assert.equal(r.errorCode,'KB_BATCH_TEMPLATE_HEADER_MISSING');
  assert.equal(r.status,'rejected');
  assert.deepEqual([f.created,f.saves,f.journal.size],[0,0,0]);
});
test('example role rejects mismatched card colors',()=>{
  for (const [templateName,colorIndex] of [['例子',10],['命题',7]]) {
    const f=fixture(1,{templateName,colorIndex,types:bothTemplates});
    const r=f.run();
    assert.equal(r.errorCode,'KB_BATCH_INVALID_PAYLOAD');
    assert.equal(r.status,'rejected');
    assert.deepEqual([f.created,f.saves,f.journal.size],[0,0,0]);
  }
});
test('non-string templateName array is rejected',()=>{
  const f=fixture(1,{templateName:['命题']});
  const r=f.run();
  assert.equal(r.errorCode,'KB_BATCH_INVALID_PAYLOAD');
  assert.equal(r.status,'rejected');
  assert.deepEqual([f.created,f.saves,f.journal.size],[0,0,0]);
});
test('formal title role must match templateName regardless of leading whitespace',()=>{
  for (const [opts,title] of [
    [{templateName:'命题',colorIndex:10},'  【例子 >> 极限】测试'],
    [{templateName:'例子',colorIndex:7},'【命题 >> 极限】测试'],
    [{templateName:'例子',colorIndex:7},'【定义 >> 极限】测试'],
  ]) {
    const f=fixture(1,{...opts,types:bothTemplates});
    f.cards[0].title=title;
    const r=f.run();
    assert.equal(r.errorCode,'KB_BATCH_INVALID_PAYLOAD');
    assert.equal(r.status,'rejected');
    assert.deepEqual([f.created,f.saves,f.journal.size],[0,0,0]);
  }
});
test('formal title role matching templateName is accepted',()=>{
  const f=fixture(1,{templateName:'例子',colorIndex:7,slots:exampleSlots,types:bothTemplates});
  f.cards[0].title='【例子 >> 极限】测试';
  const r=f.run();
  assert.equal(r.ok,true,r.error);
  assert.equal(r.status,'completed');
  assert.deepEqual(f.templateIds,['e']);
});
for (const [rtf,code] of [[undefined,'NATIVE_TEMPLATE_RTF_MISSING'],['{\\rtf1 other}','TEMPLATE_RTF_MISMATCH']]) {
  test(code,()=>{
    const f=fixture(1);
    f.afterSave=()=>Object.assign(f.notes.n1.comments[1],{html:'<b>证明</b>',rtf});
    assert.equal(f.run().errorCode,'KB_BATCH_'+code);
  });
}
test('Cocoa sRGB gray and post-save color drift',()=>{
  const f=fixture(1);
  f.afterSave=()=>Object.assign(f.notes.n1.comments[5],{html:'',
    rtf:HOST_GRAY_RTF});
  assert.equal(f.run().ok,true);
  f.notes.n1.comments[5].rtf='{\\rtf1 {\\colortbl;\\red135\\green135\\blue135;}' +
    '\\pard \\cf1 \\uc0'+rtfText('关键词：数学')+'}';
  assert.equal(f.run('changed').errorCode,'KB_BATCH_KEYWORD_GRAY');
});
test('RTF foreground gray accepts ordinary RGB 153 and expanded sRGB 60000',()=>{
  const f=fixture(1);
  f.grayRtf=grayRtfOrdinary;
  const r=f.run();
  assert.equal(r.ok,true,r.error);
  assert.equal(r.cards[0].styleAudit.keywordGrayVerified,true);
  const g=fixture(1);
  assert.equal(g.run().ok,true);
  const h=fixture(1);
  h.grayRtf=()=>HOST_GRAY_RTF;
  const hr=h.run();
  assert.equal(hr.ok,true,hr.error);
  assert.equal(hr.cards[0].styleAudit.keywordGrayVerified,true);
});
test('mixed foreground color is rejected on save and reuse',()=>{
  const mixed='{\\rtf1\\ansi{\\colortbl;\\red153\\green153\\blue153;\\red0\\green0\\blue0;}' +
    '\\pard\\f0\\fs26 \\cf1 \\uc0'+rtfText('关键词：')+'\\cf2 '+rtfText('数学')+'}';
  const f=fixture(1);
  f.afterSave=()=>Object.assign(f.notes.n1.comments[5],{html:'',rtf:mixed});
  const r=f.run();
  assert.equal(r.errorCode,'KB_BATCH_KEYWORD_GRAY');
  assert(!r.cards.some(c=>c.stage==='verified'));
  const g=fixture(1);
  assert.equal(g.run().ok,true);
  g.notes.n1.comments[5].html='';
  g.notes.n1.comments[5].rtf=mixed;
  const reuse=g.run('reuse');
  assert.equal(reuse.errorCode,'KB_BATCH_KEYWORD_GRAY');
  assert.equal(reuse.status,'rejected');
  assert.equal(g.created,1);
});
test('background-only gray HTML does not bypass the RTF foreground check',()=>{
  const black='{\\rtf1\\ansi{\\colortbl;\\red255\\green255\\blue255;\\red0\\green0\\blue0;}' +
    '\\pard\\f0\\fs26 \\cf2 \\uc0'+rtfText('关键词：数学')+'}';
  for (const html of [
    '<span style="background-color:#999999;color:#000000">关键词：数学</span>',
    '<div style="background:#999999">rgb(153,153,153)</div>'
  ]) {
    const f=fixture(1);
    f.afterSave=()=>Object.assign(f.notes.n1.comments[5],{html,rtf:black});
    assert.equal(f.run().errorCode,'KB_BATCH_KEYWORD_GRAY');
  }
});
test('gray color table with black, unset or empty foreground is rejected',()=>{
  for (const rtf of [
    '{\\rtf1\\ansi{\\colortbl;\\red153\\green153\\blue153;\\red0\\green0\\blue0;}' +
      '\\pard\\f0\\fs26 \\cf2 \\uc0'+rtfText('关键词：数学')+'}',
    '{\\rtf1\\ansi{\\colortbl;\\red153\\green153\\blue153;\\red0\\green0\\blue0;}' +
      '\\pard\\f0\\fs26 \\uc0'+rtfText('关键词：数学')+'}',
    '{\\rtf1\\ansi{\\colortbl;\\red0\\green0\\blue0;\\red153\\green153\\blue153;}' +
      '\\pard\\f0\\fs26 \\cf1 \\uc0'+rtfText('关键词：数学')+'}',
    '{\\rtf1\\ansi{\\colortbl;\\red153\\green153\\blue153;}' +
      '{\\*\\expandedcolortbl;\\cssrgb\\c59999\\c60000\\c60000;}' +
      '\\pard\\f0\\fs26 \\cf1 \\uc0'+rtfText('关键词：数学')+'}',
    '{\\rtf1\\ansi{\\colortbl;\\red0\\green0\\blue0;\\red135\\green135\\blue135;}' +
      '{\\*\\expandedcolortbl;\\cssrgb\\c60000\\c60000\\c60000;}' +
      '\\pard\\f0\\fs26 \\cf2 \\uc0'+rtfText('关键词：数学')+'}',
    '{\\rtf1\\ansi{\\colortbl;\\red153\\green153\\blue153;}\\pard}'
  ]) {
    const f=fixture(1);
    f.afterSave=()=>Object.assign(f.notes.n1.comments[5],{html:'#999999',rtf});
    assert.equal(f.run().errorCode,'KB_BATCH_KEYWORD_GRAY');
  }
});
test('template placeholder with media list is rejected',()=>{
  const f=fixture(1);
  f.notes.t.comments[2].medialst=[{hash:'media'}];
  const r=f.run();
  assert.equal(r.errorCode,'KB_BATCH_KEYWORD_PROTECTED_MEDIALST');
  assert.equal(r.status,'rejected');
  assert.deepEqual([f.created,f.saves,f.journal.size],[0,0,0]);
});
test('duplicate placeholder and live clone are rejected',()=>{
  const f=fixture(1);
  f.notes.t.comments.push(f.notes.t.comments[2]);
  assert.equal(f.run().errorCode,'KB_BATCH_KEYWORD_PLACEHOLDER_COUNT');
  const g=fixture(1);
  g.notes.consumed={noteId:'consumed'};
  g.deps.batchNotebook=()=>({notes:[g.notes.consumed]});
  assert.equal(g.run().errorCode,'KB_BATCH_TEMPLATE_CLONE_RESIDUE');
});
test('retained keyword',()=>{
  const f=fixture(1);f.keep=true;
  assert.equal(f.run().errorCode,'KB_BATCH_KEYWORD_PLACEHOLDER');
});
test('two groups, topology and byte-exact slots',()=>{
  const f=fixture(),r=f.run();
  assert.equal(r.ok,true,r.error);
  assert.equal(r.cards[1].parentNoteId,'n1');
  assert.equal(r.cards.length,10);
  assert(r.cards.every(c=>c.stage==='verified'&&c.contentSha256===f.expected));
  assert.deepEqual([f.groups,f.saves,f.refresh],[2,2,2]);
});
for (const [name,change,code] of [
  ['reorder',f=>f.cards[9].slots.reverse(),'CONTENT_SHA256'],
  ['tamper',f=>f.cards[0].slots[0].text+='x','CONTENT_SHA256'],
  ['no document',f=>f.noDoc=true,'MAIN_DOCUMENT_MISSING'],
  ['missing header',f=>f.notes.t.comments.pop(),'TEMPLATE_HEADER_MISSING'],
  ['update',f=>f.cards[0].mode='update','UNSUPPORTED_MODE'],
  ['delete',f=>f.cards[1].removeComments=[1],'UNSUPPORTED_MODE'],
  ['missing chunk',f=>f.edit=v=>delete v.kbBatchChunk_000,'CHUNK_COUNT'],
  ['extra chunk',f=>f.edit=v=>v.kbBatchChunk_002='x','CHUNK_COUNT'],
  ['bad hash',f=>f.edit=(_,m)=>m.payloadSha256='a'.repeat(64),'PAYLOAD_SHA256'],
  ['expired',f=>f.edit=(_,m)=>m.expiresAt='2000-01-01','EXPIRED'],
  ['renamed',f=>f.cards[0].expectedParentTitle='other','PARENT_TITLE'],
  ['siblings',f=>f.cards[0].expectedParentChildIds=['new'],'PARENT_CHILDREN'],
  ['cycle',f=>f.cards[1].parentRefCardKey='k1','TOPOLOGY'],
  ['missing parent',f=>f.cards[1].parentRefCardKey='none','TOPOLOGY'],
  ['wrong book',f=>f.notes.p.notebookId='other','TARGET_INVALID'],
  ['duplicate op',f=>f.cards[2].cardOpId='op0','DUPLICATE_KEY'],
  ['nonblank control',f=>f.notes.c.comments.push({}),'CONTROL_INVALID'],
  ['wrong control',f=>f.job.controlNoteId='other','IDENTITY_MISMATCH'],
  ['group bound',f=>f.job.chunkSizeCards=17,'INVALID_PAYLOAD']
]) test(name,()=>{
  const f=fixture();change(f);
  const r=f.run();
  assert.equal(r.errorCode,'KB_BATCH_'+code);
  assert.equal(r.status,'rejected');
  assert.deepEqual([f.created,f.saves,f.journal.size],[0,0,0]);
});
test('markdown exception and uncertain shells',()=>{
  const f=fixture(12);f.fail='n10';
  const r=f.run();
  assert.equal(r.ok,false);assert.equal(r.status,'partial_failed');
  assert(r.cards.slice(0,8).every(c=>c.stage==='verified'));
  assert.equal(r.cards[8].stage,'provisional');
  assert.equal(r.cards[9].failedSlot,1);
  assert.equal(r.cards[9].observedSlotCount,0);
  assert(r.cards.slice(10).every(c=>c.stage==='not_executed'&&c.shellStage==='attached'));
  assert.equal(f.run('b').errorCode,'KB_BATCH_DUPLICATE_CARD_KEY_CONFLICT');
  assert.equal(f.created,12);assert.equal(f.inGroup,false);
});
test('no Markdown fallback',()=>{
  const f=fixture();f.downgrade=true;assert.equal(f.run().errorCode,'KB_BATCH_SLOT_MISMATCH');
  assert.equal(f.notes.n1.comments.length,1);
});
test('save false',()=>{
  const f=fixture();f.saveFail=true;const r=f.run();
  assert.equal(r.errorCode,'KB_BATCH_SAVE_FAILED');assert(!r.cards.some(c=>c.stage==='verified'));
  assert.equal(f.refresh,0);
});
test('saved bytes changed',()=>{
  const f=fixture();f.afterSave=()=>f.notes.n2.comments[0].text='设 $y$ 𝔻';
  const r=f.run();assert.equal(r.errorCode,'KB_BATCH_CONTENT_SHA256');
  assert(!r.cards.some(c=>c.stage==='verified'));
});
test('replay, duplicate job, duplicate rpc and status',()=>{
  const f=fixture(),first=f.run(),before=f.journal.size;
  assert.deepEqual(f.run(),first);
  assert.equal(f.run('b','rpca'),null);
  assert.equal(f.run('a','again').errorCode,'KB_BATCH_DUPLICATE_JOB');
  assert.deepEqual(f.run('a','status',true).cards,first.cards);
  assert.equal(f.run('unknown','read',true).status,'not_found');
  assert.equal(f.journal.size,before);assert.equal(f.created,10);
});
test('status keeps frozen compile identity',()=>{
  const f=fixture(),first=f.run('a','rpca');
  const path='db/data/mnkb-batch-compiler/jobs/kbjob_a.json';
  const stored=f.journal.get(path),digest=stored.payloadSha256;
  assert.equal(stored.compileRpcId,'rpca');
  assert.equal(digest,hash(json(f.job)));
  const q=f.run('a','rpcq',true);
  assert.equal(q.rpcId,'rpcq');
  assert.equal(q.queryRpcId,'rpcq');
  assert.equal(q.compileRpcId,'rpca');
  assert.equal(q.payloadSha256,digest);
  assert.deepEqual(q.cards,first.cards);
  // Same job id and card keys, new conditions, status query after a lost response:
  // the old digest must stay visible so the Python side can reject it.
  f.cards[0].title='changed conditions';
  const q2=f.run('a','rpcq2',true);
  assert.equal(q2.compileRpcId,'rpca');
  assert.equal(q2.payloadSha256,digest);
  assert.notEqual(q2.payloadSha256,hash(json(f.job)));
});
test('status never fabricates missing compile identity',()=>{
  const f=fixture();f.run('a','rpca');
  const path='db/data/mnkb-batch-compiler/jobs/kbjob_a.json';
  const stored=f.journal.get(path);
  delete stored.compileRpcId;delete stored.payloadSha256;
  f.journal.set(path,stored);
  const q=f.run('a','rpcq',true);
  assert.equal(q.compileRpcId,undefined);
  assert.equal(q.payloadSha256,undefined);
  assert.equal(q.queryRpcId,'rpcq');
  assert.equal(q.status,'completed');
});
test('running journal freezes compile identity before any card write',()=>{
  const f=fixture(),seen=[],write=f.deps.writeReceipt;
  f.deps.writeReceipt=(path,data)=>{
    if (data && data.state==='running') seen.push(structuredClone(data));
    return write(path,data);
  };
  f.run('a');
  const running=seen.find(r=>r.action==='batchCompileCards');
  assert(running,'missing running journal');
  assert.equal(running.compileRpcId,'rpca');
  assert.equal(running.payloadSha256,hash(json(f.job)));
});
test('cross-job reuse, conflict and native drift',()=>{
  const f=fixture();f.run();
  assert(f.run('b').cards.every((c,i)=>c.existed&&c.noteId==='n'+(i+1)));
  f.cards[0].expectedContentSha256='a'.repeat(64);
  assert.equal(f.run('c').errorCode,'KB_BATCH_DUPLICATE_CARD_KEY_CONFLICT');
  f.cards[0].expectedContentSha256=f.expected;f.notes.n1.comments.reverse();
  assert.equal(f.run('d').errorCode,'KB_BATCH_CONTENT_SHA256');
  assert.equal(f.created,10);
});
test('chunked result publication',()=>{
  const f=fixture(60),r=f.run();
  assert(+f.values.bridgeRpcResultChunkCount>1);
  assert.deepEqual(r.cards,f.journal.get('rpca').cards);assert.equal(r.cards.length,60);
});
test('durable attempted record survives allocation journal fault',()=>{
  const f=fixture(),write=f.deps.writeReceipt;
  f.deps.writeReceipt=(path,data)=>{
    if (path.endsWith('registry.json') && Object.values(data.entries).some(e=>e.stage==='allocated')) return false;
    return write(path,data);
  };
  const r=f.run();
  assert.equal(r.status,'partial_failed');
  assert.equal(r.cards[0].noteId,'n1');
  assert.equal(f.run('b').errorCode,'KB_BATCH_DUPLICATE_CARD_KEY_CONFLICT');
  assert.equal(f.created,1);
});
test('deferred undo callback cannot write',()=>{
  const f=fixture();let callback;
  f.deps.batchGroup=fn=>{callback=fn;};
  assert.equal(f.run().errorCode,'KB_BATCH_UNDO_GROUP');
  callback();assert.equal(f.created,0);
});
test('bad registry cannot become an empty registry',()=>{
  const f=fixture();f.journal.set('db/data/mnkb-batch-compiler/registry.json',false);
  assert.equal(f.run().errorCode,'KB_BATCH_REGISTRY_INVALID');assert.equal(f.created,0);
});
test('whole group fails verification after sibling drift',()=>{
  const f=fixture();f.afterSave=()=>f.notes.p.childNotes.reverse();
  const r=f.run();assert.equal(r.errorCode,'KB_BATCH_PARENT_CHILDREN');
  assert(r.cards.every(c=>c.stage!=='verified'));
});
console.log(passed+' cases passed');
