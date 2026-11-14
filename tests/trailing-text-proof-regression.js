'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=process.env.MNKB_TEST_ROOT || path.join(__dirname,'..'),source=fs.readFileSync(path.join(root,'utils.js'),'utf8'),end=source.indexOf('\nclass KnowledgeBaseIndexer');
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
console.log('Trailing proof content: exact reported Markdown expression and ordinary text move intact; pure application link and repeat layout preserved');
