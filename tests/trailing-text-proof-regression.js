'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=process.env.MNKB_TEST_ROOT || path.join(__dirname,'..'),source=fs.readFileSync(resolveRuntimePath('utils.js', root),'utf8'),end=source.indexOf('\nclass KnowledgeBaseIndexer');
const context={console,Map,Set,Array,Object,String,Number,Boolean,RegExp,Date,Math,MNUtil:{log(){},showHUD(){}},KnowledgeBaseUtils:{log(){},addErrorLog(e){throw e}},HtmlMarkdownUtils:{isHtmlMDComment(){return false}}};context.global=context;vm.createContext(context);vm.runInContext(source.slice(0,end)+'\nthis.T=KnowledgeBaseTemplate',context);const T=context.T;
// Isolate legacy host/performance adapters; the real trailing mover and entry point remain under test.
Object.assign(T, { _beginMakeCardPerf: () => null, _makeCardPerfNow: () => 0, _recordMakeCardPerf() {}, _finishMakeCardPerf() {}, sanitizeNoteCommentsForMake() {}, autoGetNewContentToMoveIndexArr: () => [], mergeTemplate: () => true });
const quoted='[ind (σ_ν)=ramB (ν)](marginnote4app://note/00000000-0000-4000-8000-000000000001) ⇒[≥1](marginnote4app://note/00000000-0000-4000-8000-000000000002)';
assert.equal(T.isStandaloneMarkdownMarginNoteLinkText(quoted),false);
for(const text of ['- []()','- [应用](marginnote4app://note/APP)','- [A](marginnote4app://note/A)\n- [B](marginnote4app://note/B)'])assert.equal(T.isLinkOnlyBulletCommentText(text),true,text);
assert.equal(T.isLinkOnlyBulletCommentText('- '+quoted),false,'link-list prefix does not erase inference text');
T.getNoteType=()=> '命题';T.getDefaultFieldForType=()=> '证明';T.getSafeComments=n=>n.comments;T.hasHtmlCommentSafe=()=>true;T.parseNoteComments=n=>({htmlCommentsObjArr:n.comments.map((c,index)=>({...c,index})).filter(c=>c.type==='HtmlComment')});
T.moveCommentsArrToField=(n,ids)=>{const moving=ids.map(i=>n.comments[i]);n.comments=n.comments.filter((_,i)=>!ids.includes(i));n.comments.splice(1,0,...moving)};
for(const [type,text] of [['markdownComment',quoted],['textComment','普通证明正文'],['mergedMarkdownComment','这是证明正文 [参考](marginnote4app://note/REFERENCE)']]){
 const proof={type:'HtmlComment',text:'证明'},application={type:'HtmlComment',text:'应用'},link={type:'markdownComment',text:'[原有应用](marginnote4app://note/APP)'},body={type,text};const n={comments:[proof,application,link,body]};
 T.mergeTemplateAndAutoMoveNoteContent(n,false,{preserveExistingFieldContent:true,noteType:'命题'});assert.equal(n.comments[1],body);assert.equal(n.comments.at(-1),link);assert.equal(body.text,text);T.mergeTemplateAndAutoMoveNoteContent(n,false,{preserveExistingFieldContent:true,noteType:'命题'});assert.equal(n.comments[1],body);assert.equal(n.comments.at(-1),link);
}
for(const text of ['- []()','- [应用](marginnote4app://note/APP)','- [A](marginnote4app://note/A)\n- [B](marginnote4app://note/B)']){const item={type:'markdownComment',text},n={comments:[{type:'HtmlComment',text:'证明'},{type:'HtmlComment',text:'应用'},item]};T.mergeTemplateAndAutoMoveNoteContent(n,false,{preserveExistingFieldContent:true,noteType:'命题'});assert.equal(n.comments.at(-1),item,text);}
// Exercise ordinary makeNote with the complete proposition template and real
// field parsing/movement. Only host writes and unrelated finalization are mocked.
const runtime = vm.createContext({
  KnowledgeBaseConfig: { config: {} },
  KnowledgeBaseIndexer: { cleanHighlightMarkers: text => text },
  KnowledgeBaseUtils: { log() {} },
  HtmlMarkdownUtils: { isHtmlMDComment: () => false },
  MNUtil: { undoGrouping: execute => execute() },
  MNNote: { new: () => null },
});
const Maker = vm.runInContext(source.slice(0, end) + '\nKnowledgeBaseTemplate', runtime);
Object.assign(Maker, {
  renewNote: note => note,
  changeTitle() {},
  linkParentNote() {},
  syncFinalMakeCardIndex: () => ({ success: true }),
  ensureProofLinkedNotesApplicationLinks() {},
});

function makeCompleteProposition(tail) {
  const headers = Maker.types.命题.fields.map(text => ({ type: 'HtmlComment', text }));
  return {
    noteId: 'PROPOSITION',
    title: '【命题 >> 下极限】下界',
    colorIndex: 10,
    comments: [...headers, ...tail],
    get MNComments() { return this.comments; },
    moveCommentsByIndexArr(indices, target) {
      const items = Array.from(indices, index => this.comments[index]);
      const offset = indices.filter(index => index < target).length;
      this.comments = this.comments.filter((_, index) => !indices.includes(index));
      this.comments.splice(target - offset, 0, ...items);
    },
  };
}

const olderApp = { type: 'linkComment', text: 'marginnote4app://note/OLDER-APP' };
const newInk = { type: 'drawingComment', hash: 'original-ink-bytes' };
const proofReference = { type: 'linkComment', text: 'marginnote4app://note/NEW-REFERENCE' };
const proposition = makeCompleteProposition([olderApp, newInk, proofReference]);
const make = note => Maker.makeNote(note, false, false, false, { silent: true });
const contents = (note, field) => Array.from(
  Maker.findFieldObjectByNormalizedName(note, field).excludingFieldBlockIndexArr,
  index => note.comments[index],
);
assert.equal(make(proposition), proposition);
assert.deepEqual(contents(proposition, '证明'), [newInk, proofReference], 'handwriting and following native link must move together');
assert.deepEqual(contents(proposition, '应用'), [olderApp]);
assert.equal(contents(proposition, '证明')[0], newInk);
assert.equal(contents(proposition, '证明')[1], proofReference);
make(proposition);
assert.deepEqual(contents(proposition, '证明'), [newInk, proofReference]);
assert.deepEqual(contents(proposition, '应用'), [olderApp]);

const markdownReference = { type: 'markdownComment', text: '[引用](marginnote4app://note/MARKDOWN-REFERENCE)' };
const mergedReference = { type: 'mergedMarkdownComment', text: '[合并引用](marginnote4app://note/MERGED-REFERENCE)' };
const mixedReferences = makeCompleteProposition([olderApp, newInk, markdownReference, mergedReference, proofReference]);
const earlierProof = { type: 'textComment', text: '已有证明' };
mixedReferences.comments.splice(1, 0, earlierProof);
make(mixedReferences);
assert.deepEqual(contents(mixedReferences, '证明'), [earlierProof, newInk, markdownReference, mergedReference, proofReference]);
assert.deepEqual(contents(mixedReferences, '应用'), [olderApp]);

// The first handwritten block starts the proof, even when another reference
// sits between it and the final handwritten block.
const linkedInk = { type: 'mergedImageCommentWithDrawing', hash: 'ink-with-source-link' };
const finalInk = { type: 'imageCommentWithDrawing', hash: 'final-ink' };
for (const [leadingLink, middleLink, trailingLinks] of [
  [olderApp, proofReference, []],
  [markdownReference, mergedReference, [proofReference]],
]) {
  const appendedProof = [linkedInk, middleLink, finalInk, ...trailingLinks];
  const expectedProof = [earlierProof, ...appendedProof];
  const note = makeCompleteProposition([leadingLink, ...appendedProof]);
  note.comments.splice(1, 0, earlierProof);
  for (let repeat = 0; repeat < 2; repeat++) {
    assert.equal(make(note), note);
    const proofItems = contents(note, '证明');
    assert.deepEqual(proofItems, expectedProof);
    proofItems.forEach((item, index) => assert.equal(item, expectedProof[index]));
    assert.deepEqual(contents(note, '应用'), [leadingLink]);
  }
}

for (const type of ['imageComment', 'mergedImageComment']) {
  const image = { type, hash: 'original-image-bytes' };
  for (const appendedProof of [[image], [image, markdownReference, newInk], [newInk, image, proofReference]]) {
    const note = makeCompleteProposition([olderApp, ...appendedProof]);
    for (let repeat = 0; repeat < 2; repeat++) {
      assert.equal(make(note), note);
      const proofItems = contents(note, '证明');
      assert.deepEqual(proofItems, appendedProof, `${type}: images must not split proof content`);
      assert.equal(proofItems[appendedProof.indexOf(image)], image);
      assert.deepEqual(contents(note, '应用'), [olderApp]);
    }
  }
}

const applicationList = { type: 'markdownComment', text: '- [应用](marginnote4app://note/APP)' };
for (const tail of [[olderApp, proofReference], [olderApp, newInk, applicationList]]) {
  const note = makeCompleteProposition(tail);
  make(note);
  assert.deepEqual(contents(note, '证明'), []);
  assert.deepEqual(contents(note, '应用'), tail);
}

console.log('Trailing proof content: Markdown, text, handwriting with a card reference and existing application links verified');
