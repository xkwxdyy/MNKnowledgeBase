'use strict'
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict')
let owner, scene = 'broad', currentBook = 'book', osType = 0, focusWindow, refreshes = 0
const dialogs = [], errors = [], undo = [], redo = []
const notes = { a: { noteId: 'a', notebookId: 'book', noteTitle: '定义群' }, b: { noteId: 'b', notebookId: 'book', noteTitle: '定义环' }, c: { noteId: 'c', notebookId: 'book', noteTitle: '未选中' } }
let selection = ['a', 'b']
const study = { notebookController: { get notebookId() { return currentBook } } }
const app = { studyController: () => study, get focusWindow() { return focusWindow }, get osType() { return osType }, checkNotifySenderInWindow: (s,w) => s.object === w, showHUD: text => errors.push(text), refreshAfterDBChanged: () => refreshes++ }
const context = { Application: { sharedInstance: () => app, immersiveTemplateForAddon: () => ({ allowed: false, config: { scene } }) },
  Database: { sharedInstance: () => ({ getNoteById: id => notes[id] }) },
  UIAlertView: { showWithTitleMessageStyleCancelButtonTitleOtherButtonTitlesTapBlock: (title, message, style, cancel, buttons, callback) => {
    assert.equal(style,2); assert.equal(cancel,'取消'); assert.deepEqual(Array.from(buttons),['重命名'])
    const field={text:''}, alert={callback, field, textFieldAtIndex: () => field, dismissWithClickedButtonIndexAnimated: i => callback(alert,i)}; dialogs.push(alert); return alert
  } },
  UndoManager: { sharedInstance: () => ({ undoGrouping: (label, book, callback) => { assert.equal(book,'book'); const snapshot=Object.fromEntries(Object.entries(notes).map(([id,n])=>[id,n.noteTitle])); callback(); undo.push(snapshot) } }) }
}
vm.createContext(context);vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseTitleRename.js'),'utf8'),context)
const feature=context.KnowledgeBaseTitleRename
let count=0
function test(name, callback) { callback(); count++; console.log('PASS '+name) }
function makeOwner() { const o={window:{}}; feature.connect(o); return o }
function open() { feature.request(owner, {object: owner.window}, selection.slice()); return dialogs.at(-1) }
function confirm(text, alert=dialogs.at(-1)) { alert.field.text=text; alert.callback(alert,1) }
function titles() { return [notes.a.noteTitle, notes.b.noteTitle] }
function assertRule(input, title, expected) { const r=feature.parse(input);assert.equal(title.replace(r.regexp,r.replacement),expected) }
owner=makeOwner();focusWindow=owner.window
test('menu broadcast entry replaces gesture and diagnostic hooks', () => {
  const main=fs.readFileSync(resolveRuntimePath('main.js'),'utf8')
  assert.match(main,/case 'batchRegexRenameTitles':[\s\S]*?KnowledgeBaseTitleRename\.request\(self, sender, noteIds\)/)
  assert.doesNotMatch(main,/onKBTitleRename(?:Swipe|Selection|Closed|Diagnostic|NativeSelection|TemplateChanged)/)
  assert.match(main,/JSB.require\('KnowledgeBaseTitleRename'\)/)
  assert(require('../build/build.js').loadPayload().includes('KnowledgeBaseTitleRename.js'))
  const source=fs.readFileSync(resolveRuntimePath('KnowledgeBaseTitleRename.js'),'utf8')
  assert.doesNotMatch(source,/UISwipeGestureRecognizer|addObserverSelectorName|bottomToolbar/)
})
test('connect is idempotent',()=>{const state=owner.kbTitleRename;feature.connect(owner);assert.equal(owner.kbTitleRename,state)})
test('foreign and inactive windows do not open input',()=>{
  feature.request(owner,{object:{}},selection);assert.equal(dialogs.length,0)
  focusWindow={};open();assert.equal(dialogs.length,0);focusWindow=owner.window
})
test('all scenes and Mac support the explicit menu without template permission',()=>{
  for(const m of ['broad','intensive','research','literature','']){scene=m;osType=2;const a=open();assert.equal(owner.kbTitleRename.pending.alert,a);a.callback(a,0)}
  const saved=context.Application.immersiveTemplateForAddon;delete context.Application.immersiveTemplateForAddon;const a=open();a.callback(a,0);context.Application.immersiveTemplateForAddon=saved
  osType=0;scene='broad'
})
test('invalid, empty and single selections never open input',()=>{
  const n=dialogs.length
  for(const ids of [null,[],['a'],['a','a'],['a',null],['a','']])assert.throws(()=>feature.request(owner,{object:owner.window},ids),/选中至少两张卡片|选区无效/)
  assert.equal(dialogs.length,n)
})
test('duplicate menu command opens only one input',()=>{const n=dialogs.length;open();open();assert.equal(dialogs.length,n+1);dialogs.at(-1).callback(dialogs.at(-1),0);assert.equal(undo.length,0)})
test('native cancel button never writes while confirmation uses index 1',()=>{
  const before=titles();const a=open();a.field.text='must not write';a.callback(a,0);assert.deepEqual(titles(),before);assert.equal(owner.kbTitleRename.pending,null)
})
test('captures rename selected titles in one undo group and one refresh',()=>{open();confirm('(/^(定义)(.*)$/, "概念$2")');assert.deepEqual(titles(),['概念群','概念环']);assert.equal(undo.length,1);assert.equal(refreshes,1);assert.equal(errors.length,0)})
test('native undo and redo snapshot semantics',()=>{const after=titles(),before=undo.pop();redo.push(after);Object.entries(before).forEach(([id,title])=>notes[id].noteTitle=title);assert.deepEqual(titles(),['定义群','定义环']);const value=redo.pop();['a','b'].forEach((id,i)=>notes[id].noteTitle=value[i]);assert.deepEqual(titles(),after)})
test('regex parser handles slash, character class, flags and escaped replacement',()=>{
  assertRule('(/a\\/b/g, "x")','a/b a/b','x x')
  assertRule('(/[/]/g, "-")','a/b','a-b')
  assertRule('(/a/i, "b")','A','b')
  assertRule('(/a/g, "x\\n\\\"y")','a','x\n"y')
  assertRule('(/a/g, "b/g, c")','a','b/g, c')
  assertRule('前缀 $&','甲\n乙','前缀 甲\n乙')
  assertRule('新标题','','新标题')
})
test('invalid expressions and unsupported old macros never write',()=>{for(const input of ['(/[/, "x")','(/a/gg, "x")','(/a/z, "x")','(/a/, "\\q")','(/a/, (()=>1)())','%["1"] $&']){const before=titles(),n=undo.length;open();confirm(input);assert.deepEqual(titles(),before);assert.equal(undo.length,n)}})
test('global and sticky expressions reset per card',()=>{notes.a.noteTitle='aa';notes.b.noteTitle='aa';open();confirm('(/a/gy, "b")');assert.deepEqual(titles(),['bb','bb'])})
test('no-op replacement neither refreshes nor creates undo',()=>{const n=undo.length,r=refreshes;open();confirm('(/q/g, "b")');assert.equal(undo.length,n);assert.equal(refreshes,r)})
test('invalid second target blocks all writes',()=>{open();const before=titles();notes.b.notebookId='other';confirm('bad');assert.deepEqual(titles(),before);notes.b.notebookId='book'})
test('concurrent title edit cancels entire batch',()=>{open();notes.b.noteTitle='external edit';confirm('bad');assert.deepEqual(titles(),['bb','external edit'])})
test('setter failure restores previously written titles',()=>{
  const previous=notes.b.noteTitle,n=undo.length
  Object.defineProperty(notes.b,'noteTitle',{configurable:true,get:()=>previous,set:value=>{if(value!==previous)throw Error('native failure')}})
  open();confirm('bad');assert.equal(notes.a.noteTitle,'bb');assert.equal(notes.b.noteTitle,previous);assert.equal(undo.length,n);assert.match(errors.at(-1),/原标题已恢复/)
  Object.defineProperty(notes.b,'noteTitle',{configurable:true,writable:true,value:previous})
})
test('ignored native write rolls back the entire batch and does not refresh',()=>{
  const before=titles(), original=Object.getOwnPropertyDescriptor(notes.b,'noteTitle'), r=refreshes
  Object.defineProperty(notes.b,'noteTitle',{configurable:true,get:()=>before[1],set(){}})
  try { open();confirm('ignored');assert.deepEqual(titles(),before);assert.equal(refreshes,r);assert.match(errors.at(-1),/原标题已恢复/) }
  finally { Object.defineProperty(notes.b,'noteTitle',original) }
})
test('a silently rejected rollback requests native undo',()=>{
  const original=Object.getOwnPropertyDescriptor(notes.a,'noteTitle'), second=Object.getOwnPropertyDescriptor(notes.b,'noteTitle')
  let first=original.value
  Object.defineProperty(notes.a,'noteTitle',{configurable:true,get:()=>first,set(v){if(v!==original.value)first=v}})
  Object.defineProperty(notes.b,'noteTitle',{configurable:true,get:()=>second.value,set(){throw Error('native failure')}})
  try { open();confirm('partial');assert.equal(first,'partial');assert.match(errors.at(-1),/请撤销/) }
  finally { Object.defineProperty(notes.a,'noteTitle',original);Object.defineProperty(notes.b,'noteTitle',second) }
})
test('a failed title read cannot be treated as an empty original',()=>{
  const original=Object.getOwnPropertyDescriptor(notes.b,'noteTitle')
  Object.defineProperty(notes.b,'noteTitle',{configurable:true,get(){throw Error('read failed')},set(){}})
  try { assert.throws(open);assert.equal(owner.kbTitleRename.pending,null) }
  finally { Object.defineProperty(notes.b,'noteTitle',original) }
})
test('late native group callback cannot rename after confirmation has returned',()=>{
  const saved=context.UndoManager.sharedInstance, before=titles(), r=refreshes
  let late
  context.UndoManager.sharedInstance=()=>({undoGrouping(label,book,write){late=write}})
  try { open();confirm('late');late();assert.deepEqual(titles(),before);assert.equal(refreshes,r);assert.match(errors.at(-1),/分组未执行/) }
  finally { context.UndoManager.sharedInstance=saved }
})
test('cross-window, scene, notebook and deleted-card guards',()=>{
  for(const change of ['window','scene','book','delete']){
    open();const before=titles();if(change==='window')focusWindow={};if(change==='scene')scene='intensive';if(change==='book')currentBook='other';let missing;if(change==='delete'){missing=notes.b;delete notes.b}
    confirm('bad');if(missing)notes.b=missing;assert.deepEqual(titles(),before);focusWindow=owner.window;scene='broad';currentBook='book'
  }
})
test('selection snapshot excludes later selections and unselected cards',()=>{
  const previous=notes.c.noteTitle;selection=['a','b','a'];open();selection=['c'];confirm('批量标题');assert.deepEqual(titles(),['批量标题','批量标题']);assert.equal(notes.c.noteTitle,previous);selection=['a','b']
})
test('notebook lifecycle clearing cancels pending input',()=>{const alert=open(),before=titles();feature.clear(owner);confirm('bad',alert);assert.deepEqual(titles(),before);assert.equal(owner.kbTitleRename.pending,null)})
test('stale alert cannot cancel a later input',()=>{const old=open();feature.clear(owner);const fresh=open();confirm('bad',old);assert.equal(owner.kbTitleRename.pending.alert,fresh);fresh.callback(fresh,0)})
test('multi-window teardown leaves other owner untouched',()=>{const other=makeOwner();feature.disconnect(owner);assert.equal(owner.kbTitleRename,null);assert(other.kbTitleRename);feature.disconnect(other)})
console.log(count+' title-rename menu checks passed; native menu and undo require device acceptance')
