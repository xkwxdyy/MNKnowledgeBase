'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const planCore = require(resolveRuntimePath('KnowledgeBasePlanCore.js'));
const digest = require(resolveRuntimePath('KnowledgeBasePlanDigest.js'));
const sharedTree = require('./support/proof-structure-core.js');

function fixture() {
  const registry = new Map(), receipts = new Map(), controls = { undoGroups: 0 };
  let serial = 0;
  class Note {
    constructor(title, comments = []) {
      this.noteId = 'n' + ++serial;
      this.notebookId = 'study'; this.noteTitle = title; this.comments = comments;
      this.childNotes = []; registry.set(this.noteId, this);
    }
    setAddonValueForKey(v,k) {
          this.options ||= {};
          const dict = this.options['addon.marginnote.extension.mnknowledgebase'] ||= {};
          if (v === null) delete dict[k]; else dict[k] = v;
          return true;
        }
    addChild(child) {
      if (child.parentNote) child.parentNote.childNotes.splice(child.parentNote.childNotes.indexOf(child), 1);
      this.childNotes.push(child); child.parentNote = this; return child;
    }
    insertChildBefore(child, before) {
      if (child.noteId === before.noteId) return;
      this.addChild(child); this.childNotes.pop();
      this.childNotes.splice(this.childNotes.indexOf(before), 0, child);
    }
    createChildNote(config) { return this.addChild(new Note(config.title)); }
    appendTextComment(text, i = this.comments.length) { this.comments.splice(i, 0, {type:'TextNote', text}); }
    appendMarkdownComment(text, i = this.comments.length) { this.comments.splice(i, 0, {type:'TextNote', text, markdown:true}); }
    moveComment(a,b) {
      this.comments.splice(b, 0, this.comments.splice(a,1)[0]);
      if (controls.interruptMove) { controls.interruptMove=false; throw Error('评论重排中断'); }
    }
    setTitle(text) { this.noteTitle = text; }
    get colorIndex() { return this.color ?? 0; }
    set colorIndex(value) {
      if (controls.interruptColor) {
        controls.interruptColor = false;
        throw Error('颜色写入中断');
      }
      this.color = value;
    }
    removeCommentByIndex(i) {
      if (controls.failDelete && this === root && i === 2) {
        controls.failDelete = false; throw Error('模拟中断');
      }
      this.comments.splice(i,1);
    }
  }
  const root = new Note('命题', [
    {type:'HtmlNote', text:'证明'}, {type:'TextNote', text:'甲 乙', markdown:true},
    {type:'LinkNote', noteid:'original-excerpt', q_htext:'原生摘录'},
    {type:'PaintNote', drawing:{hash:'ink'}}, {type:'TextNote', text:'原有根卡正文'}
  ]);
  const left = root.addChild(new Note('原左兄弟'));
  const retained = root.addChild(new Note('保留的原子卡'));
  const right = root.addChild(new Note('原右兄弟'));
  const spec = {nodes:[
    {id:'parent',parentId:null,order:1,title:'方法', beforeSiblingId:left.noteId,afterSiblingId:right.noteId,
      retainedChildren:[{id:retained.noteId,order:1}], contents:[{index:2},{index:3}]},
    {id:'a', parentId:'parent',order:0,title:'', contents:[{index:1,text:'甲',markdown:false}]},
    {id:'b', parentId:'parent',order:2,title:'', contents:[{index:1,text:'乙',markdown:true}]}
  ],consumeIndices:[1,2,3],warnings:[]};
  function payload() {
    return {noteId:root.noteId, revision:JSON.stringify(root.comments), field:{name:'证明',index:0,commentIndices:root.comments.map((_,i)=>i).slice(1)}, testSpec:spec};
  }
  const template = {
    getRawCommentIndexForManagerIndex:(n,i)=>i,
    extractComments(n,indices,options) {
      assert.equal(options.inheritLinks,false);
      const copy=Array.from(indices,i=>structuredClone(n.comments[i]));
      if (controls.badInk) copy.find(c=>c.type==='PaintNote').drawing.hash='other';
      return n.addChild(new Note('',copy));
    }
  };
  function runtime(core={restorePlan:p=>p.testSpec}) {
    const ctx=vm.createContext({ProofStructureCore:core,KnowledgeBaseTemplate:template,
      KnowledgeBasePlanCore:planCore, KnowledgeBasePlanDigest:digest,
      KnowledgeBasePlanRuntime:{paths:()=>({directory:'/synthetic'}),writeJSON:(p,r)=>receipts.set(p,structuredClone(r)),readJSON:p=>structuredClone(receipts.get(p)||null)},
      MNNote:{new:id=>registry.get(id)}, MNUtil:{dbFolder:'/db',undoGrouping(fn){ controls.undoGroups++; return fn(); }}, console});
    vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseProofMergeRecord.js'),'utf8'),ctx);
    vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseProofRestore.js'),'utf8'),ctx);
    return ctx.KnowledgeBaseProofRestore;
  }
  return {runtime,root,left,right,retained,controls,payload,spec};
}
{
  const f=fixture(), r=f.runtime(), p=r.prepare(f.root,f.payload());
  const result=r.apply(f.root,p,f.payload);
  assert.equal(result.createdCount,3);
  assert.deepEqual(f.root.childNotes.map(n=>n.noteTitle),['原左兄弟','方法','原右兄弟']);
  const parent=f.root.childNotes[1]; assert.deepEqual(parent.childNotes.map(n=>n.noteTitle),['','保留的原子卡','']);
  assert.deepEqual(parent.comments.map(c=>c.type),['LinkNote','PaintNote']);
  assert.equal(parent.comments[0].noteid,'original-excerpt');assert.deepEqual(parent.comments[1].drawing,{hash:'ink'});
  assert.deepEqual(parent.childNotes[0].comments,[{type:'TextNote',text:'甲'}]);
  assert.deepEqual(parent.childNotes[2].comments,[{type:'TextNote',text:'乙',markdown:true}]);
  assert.deepEqual(f.root.comments.map(c=>c.text),['证明','原有根卡正文']);
  assert.equal(r.apply(f.root,p,f.payload).alreadyApplied,true);
  assert.equal(f.controls.undoGroups,1);
  assert.equal(f.runtime().prepare(f.root,f.payload()).nodes.length,0,'reopening must keep root-owned headings and prose on the root');
}
{
  const f=fixture(),r=f.runtime(),p=r.prepare(f.root,f.payload());
  f.root.comments[1].text='人工改动';
  assert.throws(()=>r.apply(f.root,p,f.payload));
  assert.deepEqual(f.root.childNotes.map(n=>n.noteTitle),['原左兄弟','保留的原子卡','原右兄弟']);
  assert.equal(f.root.comments.length,5);
}
{
  const f=fixture(),r=f.runtime(),p=r.prepare(f.root,f.payload());
  f.controls.badInk=true;
  assert.throws(()=>r.apply(f.root,p,f.payload));
  assert.ok(f.root.comments.some(c=>c.drawing?.hash==='ink'));
  assert.ok(f.root.comments.some(c=>c.text==='甲 乙'));
}
{
  const f=fixture(),r=f.runtime(),p=r.prepare(f.root,f.payload());
  f.controls.failDelete=true;
  assert.throws(()=>r.apply(f.root,p,f.payload),/模拟中断/);
  const metadata=f.root.options['addon.marginnote.extension.mnknowledgebase'];
  assert.equal(metadata.proofRestoreMarker,p.key);
  assert.ok(!f.root.comments.some(c=>String(c.text).startsWith('<!--mnkb-proof-restore:')));
  const count=f.root.childNotes.length;
  const fresh=f.runtime(), resumed=fresh.prepare(f.root,f.payload());
  assert.ok(resumed.resuming);
  assert.equal(fresh.apply(f.root,resumed,f.payload).createdCount,3);
  assert.equal(f.root.childNotes.length,count);
  assert.deepEqual(f.root.comments.map(c=>c.text),['证明','原有根卡正文']);
}
{
  const f=fixture(), r=f.runtime(sharedTree);
  const heading=(type,text)=>({type:'TextNote',text:'<span id="'+type+'">'+text+'</span>',markdown:true});
  f.root.comments=[{type:'HtmlNote',text:'证明'},heading('level1','甲'),heading('level2','乙'),
    {type:'TextNote',text:'乙的正文'},{type:'PaintNote',drawing:'hash'},{type:'HtmlNote',text:'应用'}];
  const payload=()=>({noteId:f.root.noteId,field:{name:'证明',index:0,commentIndices:[1,2,3,4]},
    revision:JSON.stringify(f.root.comments),comments:f.root.comments.slice(1,5).map((c,i)=>({
      index:i+1,text:c.text || '', markdown:!!c.markdown,detailedType:c.type==='PaintNote'?'drawingComment':'markdownComment'
    }))});
  const p=r.prepare(f.root,payload());
  r.apply(f.root,p,payload);
  assert.deepEqual(f.root.comments.map(c=>c.text),['证明','应用']);
  const a=f.root.childNotes.at(-1), b=a.childNotes[0];
  assert.equal(a.noteTitle,'甲');assert.equal(b.noteTitle,'乙');
  assert.deepEqual(b.comments.map(c=>c.type),['TextNote','PaintNote']);
  assert.equal(b.comments[1].drawing,'hash');
}
{
  const f=fixture(), r=f.runtime(), p=r.prepare(f.root,f.payload());
  f.right.addChild(f.retained);
  assert.throws(()=>r.apply(f.root,p,f.payload),/既有子卡已经移动/);
  assert.equal(f.root.comments.length,5);
}
{
  const f=fixture(), r=f.runtime(), p=r.prepare(f.root,f.payload());
  f.controls.failDelete=true;
  assert.throws(()=>r.apply(f.root,p,f.payload),/模拟中断/);
  const fresh=f.runtime(), resume=fresh.prepare(f.root,f.payload());
  f.root.childNotes[1].noteTitle='用户编辑了已建卡';
  assert.throws(()=>fresh.apply(f.root,resume,f.payload),/标题或内容发生变化/);
  assert.ok(f.root.comments.find(c=>c.q_htext==='原生摘录'));
}
{
  const f=fixture(), r=f.runtime();
  f.spec.nodes=['A','B','C','D'].map((title,i)=>({id:title,parentId:null,order:i%2,title,contents:[]}));
  const p=r.prepare(f.root,f.payload());
  r.apply(f.root,p,f.payload);
  assert.deepEqual(f.root.childNotes.slice(-4).map(n=>n.noteTitle),['A','B','C','D'],
    'independent merge batches retain their field order');
}
{
  const f=fixture(), r=f.runtime();
  // The protected card is still on the root while the nested recorded method is restored.
  f.spec.nodes[1].afterSiblingId=f.retained.noteId;
  f.spec.nodes[2].beforeSiblingId=f.retained.noteId;
  const p=r.prepare(f.root,f.payload());
  r.apply(f.root,p,f.payload);
  assert.equal(f.root.childNotes[1].childNotes[1].noteId,f.retained.noteId);
}
{
  const f=fixture(), r=f.runtime();
  f.spec.nodes = [{id:'reverse', parentId:null, order:0, title:'倒序', contents:[{index:3},{index:2},{index:1}]}];
  const plan=r.prepare(f.root,f.payload());
  f.controls.interruptMove=true;
  assert.throws(()=>r.apply(f.root,plan,f.payload),/评论重排中断/);
  const pending=f.root.childNotes.at(-1);
  const fresh=f.runtime();
  fresh.apply(f.root,fresh.prepare(f.root,f.payload()),f.payload);
  assert.equal(f.root.childNotes.at(-1),pending);
  assert.deepEqual(pending.comments.map(c=>c.type),['PaintNote','LinkNote','TextNote']);
  assert.deepEqual(f.root.comments.map(c=>c.text),['证明','原有根卡正文']);
}
{
  const f=fixture(), r=f.runtime();
  f.spec.nodes[0].colorIndex=3;
  const p=r.prepare(f.root,f.payload());
  f.controls.interruptColor=true;
  assert.throws(()=>r.apply(f.root,p,f.payload),/颜色写入中断/);
  const created=f.root.childNotes.at(-1);
  const fresh=f.runtime(), resumed=fresh.prepare(f.root,f.payload());
  created.colorIndex=4;
  assert.throws(()=>fresh.apply(f.root,resumed,f.payload),/颜色发生变化/);
  assert.ok(f.root.comments.find(c=>c.q_htext==='原生摘录'));
  created.colorIndex=0;
  assert.equal(fresh.apply(f.root,resumed,f.payload).createdCount,3);
  assert.equal(f.root.childNotes[1],created);
  assert.equal(created.colorIndex,3);
}
console.log('proof restore runtime regression passed');

{
  const f=fixture(), r=f.runtime(), plan=r.prepare(f.root,f.payload());
  f.controls.failDelete=true;
  assert.throws(()=>r.apply(f.root,plan,f.payload),/模拟中断/);
  // Resume the persisted pre-v2 receipt with its real tail marker.
  f.root.setAddonValueForKey(null,'proofRestoreMarker');
  f.root.appendMarkdownComment('<!--mnkb-proof-restore:'+plan.key+'-->');
  const resumed=f.runtime();
  resumed.apply(f.root,resumed.prepare(f.root,f.payload()),f.payload);
  assert.deepEqual(f.root.comments.map(c=>c.text),['证明','原有根卡正文']);
}
