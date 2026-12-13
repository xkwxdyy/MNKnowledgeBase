'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const root=process.env.MNKB_TEST_ROOT || path.join(__dirname,'..'),source=fs.readFileSync(resolveRuntimePath('utils.js', root),'utf8');
function method(name){const a=source.indexOf('  static '+name+'(');assert(a>=0,name);let b=source.indexOf('\n  static ',a+12);return source.slice(a,b<0?undefined:b).replace(/^  static /,'static ');}
const test=vm.createContext({});vm.runInContext('class T{'+method('isLinkOnlyBulletCommentText')+method('moveTrailingContentToDefaultField')+method('mergeTemplateAndAutoMoveNoteContent')+'};this.T=T',test);const T=test.T;
// Isolate legacy host/performance adapters; the real trailing mover and entry point remain under test.
Object.assign(T, { _beginMakeCardPerf: () => null, _makeCardPerfNow: () => 0, _recordMakeCardPerf() {}, _finishMakeCardPerf() {}, sanitizeNoteCommentsForMake() {}, autoGetNewContentToMoveIndexArr: () => [], mergeTemplate: () => true });
for(const kind of ['drawingComment','imageCommentWithDrawing','mergedImageCommentWithDrawing']){
 const proof={type:'HtmlComment',text:'证明'},application={type:'HtmlComment',text:'应用'},link={type:'linkComment',text:'原有应用链接'},drawing={type:kind,hash:'ink-byte-identity'};
 const note={comments:[proof,{type:'HtmlComment',text:'相关思考'},application,link,drawing]};
 T.hasHtmlCommentSafe=()=>true;T.getNoteType=()=> '命题';T.getDefaultFieldForType=()=> '证明';T.normalizeFieldName=x=>x;T.getSafeCommentType=c=>c.type;T.getSafeComments=n=>n.comments;T.parseNoteComments=n=>({htmlCommentsObjArr:n.comments.map((c,index)=>({...c,index})).filter(c=>c.type==='HtmlComment')});
 let moves=0;T.moveCommentsArrToField=(n,indices,field)=>{moves++;const selected=indices.map(i=>n.comments[i]);n.comments=n.comments.filter((_,i)=>!indices.includes(i));const next=n.comments.findIndex((c,i)=>i>n.comments.indexOf(proof)&&c.type==='HtmlComment');n.comments.splice(next,0,...selected)};
 T.mergeTemplateAndAutoMoveNoteContent(note,false,{noteType:'命题',preserveExistingFieldContent:true});assert.equal(note.comments[1],drawing);assert.equal(note.comments.at(-1),link);assert.equal(moves,1);T.mergeTemplateAndAutoMoveNoteContent(note,false,{noteType:'命题',preserveExistingFieldContent:true});assert.equal(moves,1,'repeat must not reassign old fields');
 note.comments=[proof,application,link,drawing];T.mergeTemplateAndAutoMoveNoteContent(note,false,{noteType:'命题',preserveExistingFieldContent:true,moveTrailingContent:false});assert.equal(note.comments.at(-1),drawing,'legacy migration keeps pre-assigned content');
}
const existing=fs.readFileSync(path.join(__dirname,'research-menu-refresh-regression.js'),'utf8'),shared=vm.createContext({vm,fs,path,root,source,console,assert,resolveRuntimePath});vm.runInContext(existing.slice(existing.indexOf('function fixture()'),existing.indexOf('\nconst presentation')),shared);
(async()=>{
 const h=shared.fixture(),a=h.add('A'),b=h.add('B'),c=h.add('C'),other=h.add('OTHER');a.proof=['marginnote4app://note/B','marginnote4app://note/B','marginnote4app://note/A'];b.proof=['marginnote4app://note/C'];c.proof=['marginnote4app://note/B'];
 h.context.NSNotificationCenter.defaultCenter().postNotificationNameObjectUserInfo('AddToReview',null,{note:b});h.calls.length=0;
 const made=await h.command(a);assert.equal(made.addedToReview,true);assert.deepEqual(Array.from(h.calls.filter(x=>x[0]==='review'),x=>x[1]),['A','C'],'already reviewed B must still expose C; cycle and duplicate must not add twice');
 const broken=shared.fixture(),bad=broken.add('BROKEN');bad.proof=['marginnote4app://note/MISSING'];
 const brokenResult=await broken.command(bad);assert.equal(brokenResult.addedToReview,true,'a missing chain link must not fail the finished card');
 assert(!broken.calls.some(x=>x[0]==='review'&&x[1]==='MISSING'));
 const deferred=shared.fixture(),d=deferred.add('D'),e=deferred.add('E');d.proof=['marginnote4app://note/E'];deferred.defer();assert.equal((await deferred.command(d)).cardPending,true);deferred.complete(d);for(let i=0;i<100;i++)await Promise.resolve();assert(deferred.calls.some(x=>x[0]==='review'&&x[1]==='E'),'deferred definition make must review proofs after completion');
 const changed=shared.fixture(),x=changed.add('X'),y=changed.add('Y');x.proof=['marginnote4app://note/Y'];const db=changed.context.Database.sharedInstance;changed.context.Database.sharedInstance=()=>({getNoteById:id=>{if(id==='Y')changed.switchNotebook();return db().getNoteById(id)}});const changedResult=await changed.command(x);assert.equal(changedResult.addedToReview,true,'study-set switch must abort review without failing the card');
 assert(!changed.calls.some(c=>c[0]==='review'&&c[1]==='Y'));
 const policy=vm.createContext({KnowledgeBaseConfig:{config:{readingFollowMode:true}}});vm.runInContext('class P{'+method('shouldAutoAddToReview')+'};this.P=P',policy);policy.P.getReadingScene=()=> 'research';assert.equal(policy.P.shouldAutoAddToReview(),false);policy.P.getReadingScene=()=> 'intensive';assert.equal(policy.P.shouldAutoAddToReview(),true);
 console.log('Handwriting/proof review: preserved ink bytes and application links, idempotent move, explicit recursive review, cycles/dedup/already-reviewed traversal, missing/stale/deferred guards, research Toolbar off and intensive on passed');
})().catch(e=>{console.error(e);process.exitCode=1});
