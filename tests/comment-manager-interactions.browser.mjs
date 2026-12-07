// Real production UI + simulated native transport, never opens user notebooks.
import { resolveRuntimePath } from './support/runtime-paths.js';
import { fulfillRuntimeRequest } from './support/runtime-browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import handwritingFixtures from './fixtures/handwriting.js';
import {fileURLToPath} from 'node:url';
const {chromium}=await import(process.env.MNKB_PLAYWRIGHT_MODULE || 'playwright-core');
const root=fileURLToPath(new URL('../',import.meta.url)),out=process.env.MNKB_BROWSER_OUTPUT || path.join(root,'.tmp/comment-interactions-verification');
await fs.mkdir(out,{recursive:true});
// Native property-form media is converted by the production preview module.
const previewContext=vm.createContext({MNUtil:{getMediaByHash:()=>({base64Encoding:handwritingFixtures.drawing().toString('base64')})}});
for(const file of ['KnowledgeBaseHandwritingDecoder.js','KnowledgeBaseHandwritingPreview.js']) vm.runInContext(await fs.readFile(resolveRuntimePath(file, root),'utf8'),previewContext);
const inkPreview=previewContext.KnowledgeBaseHandwritingPreview.renderMediaDataURI('synthetic-drawing').dataURI;

const commentManagerURL = 'http://comment-manager.test/comment-manager.html';
const browser=await chromium.launch({ args: ['--use-mock-keychain', '--password-store=basic'],executablePath:process.env.MNKB_BROWSER_EXECUTABLE || undefined,headless:true});
const results=[],errors=[];
try {
 const page=await browser.newPage({viewport:{width:1000,height:650}});page.on('pageerror',e=>errors.push(e.stack));
 await page.route('http://comment-manager.test/**', fulfillRuntimeRequest);
 await page.goto(commentManagerURL);
 await page.evaluate(()=>{
  window.fixtureComments=Array.from({length:35},(_,index)=>({index,originalType:'TextNote',type:'textComment',text:index===1||index===2?'重复评论':`评论 ${index}：可选择的正文内容`}));
  window.fixtureComments[5]={index:5,originalType:'HtmlNote',type:'HtmlComment',text:'<b>证明：</b>'};
  window.fixtureComments[20]={index:20,originalType:'HtmlNote',type:'HtmlComment',text:'<b>相关思考：</b>'};
  const link='marginnote4app://note/AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
  window.fixtureComments[31]={index:31,originalType:'LinkNote',type:'mergedTextComment',text:link};
  window.fixtureComments[32]={index:32,originalType:'TextNote',type:'linkComment',text:link};
  window.fixtureComments[33]={index:33,originalType:'TextNote',type:'markdownComment',text:`[参考](${link})`};
  window.fixtureComments[34]={index:34,originalType:'TextNote',type:'linkComment',text:link,canRemoveBacklink:true};
  window.fixtureVersion=1;window.writes=[];window.holdWrite=false;window.rejectWrite=false;
  window.deliverFixture=()=>Bridge.loadCommentData({noteId:'fixture',noteTitle:'测试：评论整理',revision:'r'+window.fixtureVersion,comments:window.fixtureComments});
  window.finishWrite=params=>{
   if(window.rejectWrite){Bridge.completeAction({requestId:params.requestId,success:false,message:'模拟写入失败'});return;}
   const indices=JSON.parse(params.indexArr);
   const plan=params.stepDirection
    ? KnowledgeBaseCommentMove.planStep(window.fixtureComments.length,indices,params.stepDirection,params.steps||1)
    : KnowledgeBaseCommentMove.plan(window.fixtureComments.length,indices,params.targetIndex);
   window.fixtureComments=plan.order.map((i,index)=>({...window.fixtureComments[i],index}));window.fixtureVersion++;
   const preferred=Number.isInteger(params.preferredOriginalIndex)&&plan.order.indexOf(params.preferredOriginalIndex)>=0
    ? plan.order.indexOf(params.preferredOriginalIndex)
    : plan.selectedIndices[0];
   window.deliverFixture();Bridge.completeAction({requestId:params.requestId,noteId:'fixture',success:true,order:plan.order,selectedIndices:plan.selectedIndices,preferredCommentIndex:preferred,currentRevision:'r'+window.fixtureVersion});
  };
  postToNative=(action,params)=>{
   if(action==='moveComments'){window.writes.push(params);if(!window.holdWrite)queueMicrotask(()=>window.finishWrite(params));}
   if(action==='deleteComments'||action==='deleteBidirectionalLinks'){window.lastDeleteAction={action,params};Bridge.completeAction({requestId:params.requestId,noteId:'fixture',success:true,currentRevision:'r'+window.fixtureVersion});}
  };
  window.deliverFixture();
 });
 const waitForMoveRender = () => page.waitForFunction(() =>
   !state.pendingMutations.size && !state.isCommentsRendering && !pendingCommentMoveReceipt);
 await page.waitForFunction(()=>!state.isCommentsRendering);assert.deepEqual(errors,[]);
 for(const [width,height] of [[320,400],[390,600],[640,480],[999,650],[1000,650],[1280,800],[600,300],[600,200]]){
  await page.setViewportSize({width,height});
  await page.waitForFunction(()=>parseFloat(document.documentElement.style.getPropertyValue('--comment-viewport-height'))===innerHeight);
  const r=await page.evaluate(()=>{const r=document.querySelector('.comments-section').getBoundingClientRect();return {width:r.width,height:r.height,bottom:r.bottom,close:document.getElementById('closeBtn').getBoundingClientRect().right};});
  assert.equal(r.width,width);assert(r.close<=width);assert(r.bottom<=height,JSON.stringify({width,height,r}));if(height===300)assert(r.height>=160);results.push({size:[width,height],...r});
 }
 await page.setViewportSize({width:1000,height:650});
 // Dragging to select text inside .comment-preview must NOT toggle card selection.
 const textBox=await page.locator('.comment-card[data-index="0"] .comment-preview').boundingBox();
 await page.mouse.move(textBox.x+3,textBox.y+12);await page.mouse.down();await page.mouse.move(textBox.x+160,textBox.y+12,{steps:8});await page.mouse.up();
 assert(await page.evaluate(()=>getSelection().toString().length>0),JSON.stringify(await page.evaluate(b=>({selection:getSelection().toString(),box:b,html:document.elementFromPoint(b.x+3,b.y+12)?.outerHTML,css:getComputedStyle(document.querySelector('.comment-preview')).userSelect}),textBox)));assert.equal(await page.evaluate(()=>state.selectedIndices.size),0);
 await page.evaluate(()=>{getSelection().removeAllRanges();document.dispatchEvent(new Event('contextmenu',{bubbles:true}));});
 // Whole-card click on .comment-preview toggles selection and supports Shift-click range.
 await page.locator('.comment-card[data-index="1"] .comment-preview').click();
 assert.deepEqual(await page.evaluate(()=>[...state.selectedIndices]),[1]);
 await page.locator('.comment-card[data-index="3"] .comment-preview').click({modifiers:['Shift']});assert.deepEqual(await page.evaluate(()=>[...state.selectedIndices]),[1,2,3]);
 // Per-comment quick-move-btn moves contiguous multi-selection simultaneously.
 await page.locator('.comment-card[data-index="2"] .quick-move-btn[data-direction="down"]').click();await waitForMoveRender();assert.deepEqual(await page.evaluate(()=>[...state.selectedIndices]),[2,3,4]);
 await page.locator('.comment-card[data-index="2"] .quick-move-btn[data-direction="up"]').click();await waitForMoveRender();assert.deepEqual(await page.evaluate(()=>[...state.selectedIndices]),[1,2,3]);
 // Non-contiguous multi-selection [0, 3] moves simultaneously via per-comment quick-move-btn!
 await page.evaluate(()=>{replaceSelection([0,3]);updateUI();});
 const nonContigTexts=await page.evaluate(()=>[0,3].map(i=>window.fixtureComments[i].text));
 await page.locator('.comment-card[data-index="3"] .quick-move-btn[data-direction="down"]').click();await waitForMoveRender();
 assert.deepEqual(await page.evaluate(()=>[...state.selectedIndices]),[1,4]);
 assert.deepEqual(await page.evaluate(()=>[1,4].map(i=>window.fixtureComments[i].text)),nonContigTexts);
 await page.locator('.comment-card[data-index="1"] .quick-move-btn[data-direction="up"]').click();await waitForMoveRender();
 assert.deepEqual(await page.evaluate(()=>[...state.selectedIndices]),[0,3]);
 const deleteBtn=page.locator('#deleteBtn'), deletePopover=page.locator('#deleteConfirmPopover');
 const selectForDelete=indices=>page.evaluate(indices=>{replaceSelection(indices);updateUI();window.lastDeleteAction=null;},indices);
 const deleteAction=()=>page.evaluate(()=>window.lastDeleteAction && [window.lastDeleteAction.action,JSON.parse(window.lastDeleteAction.params.indexArr)]);
 for (const indices of [[0,3],[31],[32],[33]]) {
  await selectForDelete(indices);
  assert.equal(await deleteBtn.getAttribute('aria-haspopup'),null);
  await deleteBtn.click();
  assert.equal(await deletePopover.isVisible(),false);
  assert.deepEqual(await deleteAction(),['deleteComments',[...indices].reverse()]);
 }
 await selectForDelete([31,34]);
 await deleteBtn.click();
 assert.equal(await deletePopover.isVisible(),true);
 assert.equal(await deleteAction(),null);
 assert.equal(await page.evaluate(()=>document.activeElement.id),'deleteNormalOptionBtn');
 await page.keyboard.press('Escape');
 assert.equal(await deletePopover.isVisible(),false);
 assert.equal(await page.evaluate(()=>document.activeElement.id),'deleteBtn');
 await deleteBtn.click();
 await selectForDelete([32,34]);
 assert.equal(await deletePopover.isVisible(),false,'changing a same-size selection dismisses the old choices');
 await deleteBtn.click();
 await page.locator('#deleteNormalOptionBtn').click();
 assert.deepEqual(await deleteAction(),['deleteComments',[34,32]]);
 await selectForDelete([31,34]);
 await deleteBtn.click();
 await page.locator('#deleteBidirectionalOptionBtn').click();
 assert.deepEqual(await deleteAction(),['deleteBidirectionalLinks',[34,31]]);
 await selectForDelete([31]);
 const linkedRow=page.locator('.comment-card[data-index="34"]');
 await linkedRow.locator('summary').click();
 await linkedRow.locator('.row-delete-single-btn').click();
 assert.deepEqual(await deleteAction(),['deleteComments',[34]],'the row menu removes only its own comment');
 await selectForDelete([]);
 await page.locator('[data-compact-panel="selection"]').click();
 await page.locator('#batchDeleteBtn').click();
 await page.locator('#batchDeleteTypeList input[value="links"]').check();
 await page.locator('#batchDeleteConfirmBtn').click();
 assert.equal((await deleteAction())[0],'deleteComments');
 assert.equal(await deletePopover.isVisible(),false);
 await page.evaluate(()=>{closeCompactToolsPanel({restoreFocus:false});dom.commentsSection.scrollTop=0;});
 results.push({deleteRouting:true,deleteScope:true,deleteKeyboard:true});
 await page.evaluate(()=>{replaceSelection([1,2,3]);updateUI();});
 await page.locator('#searchToggleBtn').click();await page.locator('#commentSearch').fill('评论 30');await page.waitForFunction(()=>document.querySelectorAll('.comment-card:not([hidden])').length===1);
 assert.equal(await page.locator('.comment-card:not([hidden])').getAttribute('data-index'),'30');assert.match(await page.locator('#hiddenSelectedCount').textContent(),/3 隐藏/);
 await page.evaluate(()=>selectAll());assert.deepEqual(await page.evaluate(()=>[...state.selectedIndices]),[30]);
 await page.locator('#clearCommentFilter').click();await page.locator('#searchToggleBtn').click();await page.evaluate(()=>{clearSelection();dom.commentsSection.scrollTop=0;});
 const grip=page.locator('.comment-card[data-index="0"] .comment-drag-handle'),box=await grip.boundingBox(),pane=await page.locator('.comments-section').boundingBox();
 await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2,pane.y+pane.height-29,{steps:8});
 assert.equal(await page.locator('.comment-drag-overview').count(),1);const before=await page.evaluate(()=>window.writes.length);
 await page.mouse.up();await waitForMoveRender();assert.equal(await page.evaluate(()=>window.writes.length),before+1);
 assert.equal(await page.evaluate(()=>window.fixtureComments.at(-1).text),'评论 0：可选择的正文内容');assert.deepEqual(await page.evaluate(()=>[...state.selectedIndices]),[34]);
 await page.locator('.comment-card[data-index="34"] .comment-drag-handle').focus();
 await page.keyboard.press('Space');
 await page.locator('.comment-drag-overview.is-keyboard').waitFor();
 await page.evaluate(() => dom.commentsSection.dispatchEvent(new PointerEvent('lostpointercapture', {pointerId: 1})));
 await page.keyboard.press('Home');
 await page.keyboard.press('Enter');
 await page.waitForFunction(() => !state.pendingMutations.size && !state.isCommentsRendering && !pendingCommentMoveReceipt && state.selectedIndices.has(0));
 assert.deepEqual(await page.evaluate(()=>[...state.selectedIndices]),[0]);
 const count=await page.evaluate(()=>window.writes.length);
 await page.locator('.comment-card[data-index="0"] .comment-drag-handle').focus();await page.keyboard.press('Space');await page.keyboard.press('End');await page.keyboard.press('Escape');assert.equal(await page.evaluate(()=>window.writes.length),count);
 await page.keyboard.press('Space');await page.evaluate(()=>{window.fixtureVersion++;window.deliverFixture();});assert.equal(await page.locator('.comment-drag-overview').count(),0);assert.equal(await page.evaluate(()=>window.writes.length),count);
 await page.evaluate(()=>{replaceSelection([1,2]);updateUI();window.holdWrite=true;});await page.locator('.comment-card[data-index="1"] .quick-move-btn[data-direction="down"]').click();assert.equal(await page.locator('.comment-card[data-index="1"] .quick-move-btn[data-direction="down"]').isDisabled(),true);
 await page.evaluate(()=>moveSelectionBySteps('down'));assert.equal(await page.evaluate(()=>window.writes.length),count+1);
 await page.evaluate(()=>{window.rejectWrite=true;window.finishWrite(window.writes.at(-1));window.holdWrite=false;window.rejectWrite=false;});assert.deepEqual(await page.evaluate(()=>[...state.selectedIndices]),[1,2]);
 console.log('base interaction checks passed');
 // A single-row destination must not inherit other selected rows.
 await page.locator('.comment-card[data-index="1"] .comment-row-menu summary').click();
 await page.locator('.comment-card[data-index="1"] [data-row-move="destination"]').click();
 assert.deepEqual(await page.evaluate(()=>[...state.selectedIndices]),[1]);
 await page.locator('#fieldMoveList button[aria-label="证明底部"]').click();
 await waitForMoveRender();
 assert.deepEqual(await page.evaluate(()=>JSON.parse(window.writes.at(-1).indexArr)),[1], 'row destination sends only its own comment to the native transport');
 // The explicit batch destination retains its complete selection.
 await page.evaluate(()=>{replaceSelection([1,2]);updateUI();});
 await page.locator('#moveFieldBtn').click();
 assert.deepEqual(await page.evaluate(()=>[...state.selectedIndices]),[1,2]);
 await page.evaluate(()=>closeCompactToolsPanel({restoreFocus:false}));
 results.push({singleRowDestination:true,batchDestinationSelection:true});
 // Field destination, unrelated fold preservation, and explicit insert cancellation.
 await page.evaluate(()=>{clearSelection();state.collapsedFields=new Set(state.fields.filter(f=>f.index>=0).map(getFieldUID));replaceSelection([0]);applyCommentFilters();updateUI();});
 await page.locator('#moveFieldBtn').click();await page.locator('#fieldMoveList button[aria-label="证明顶部"]').click();
 await waitForMoveRender();
 assert.equal(await page.evaluate(()=>state.fields.find(f=>f.comments.some(c=>state.selectedIndices.has(c.index))).name.replace(/[：:]+$/g,'')),'证明');
 assert.deepEqual(await page.evaluate(()=>[...state.collapsedFields].map(id=>fieldLookupById.get(id)?.name.replace(/[：:]+$/g,''))),['相关思考']);
 await page.locator('#moveBtn').click();assert.equal(await page.locator('#cancelMoveBtn').isVisible(),true);await page.locator('#cancelMoveBtn').click();assert.equal(await page.evaluate(()=>state.moveMode),false);
 // Single-row menu move to field boundary.
 const selectedInProof=await page.evaluate(()=>[...state.selectedIndices][0]);
 await page.locator(`.comment-card[data-index="${selectedInProof}"] .comment-row-menu summary`).click();
 await page.locator(`.comment-card[data-index="${selectedInProof}"] .row-move-btn[data-row-move="field-bottom"]`).click();
 await waitForMoveRender();
 assert.equal(await page.evaluate(()=>state.fields.find(f=>f.name.startsWith('证明')).comments.at(-1).index),[...await page.evaluate(()=>[...state.selectedIndices])][0]);
 console.log('field checks passed');
 // Non-contiguous group drag preserves source order and untouched items.
 await page.evaluate(()=>{state.collapsedFields.clear();applyCommentFilters();replaceSelection([0,3]);updateUI();});
 const moving=await page.evaluate(()=>[0,3].map(i=>window.fixtureComments[i].text));
 const untouched=await page.evaluate(()=>window.fixtureComments.filter((_,i)=>i!==0&&i!==3).map(c=>c.text));
 await page.locator('.comment-card[data-index="0"] .comment-drag-handle').focus();await page.keyboard.press('Space');await page.keyboard.press('End');await page.keyboard.press('Enter');await waitForMoveRender();
 assert.deepEqual(await page.evaluate(()=>window.fixtureComments.slice(-2).map(c=>c.text)),moving);assert.deepEqual(await page.evaluate(()=>window.fixtureComments.slice(0,-2).map(c=>c.text)),untouched);
 // Current selection is never overwritten by another note's late receipt.
 await page.evaluate(()=>{window.holdWrite=true;replaceSelection([1]);updateUI();moveSelectionBySteps('down');Bridge.loadCommentData({noteId:'other',revision:'other-r',comments:[{index:0,type:'textComment',text:'其他卡片'}]});replaceSelection([0]);updateUI();Bridge.completeAction({requestId:window.writes.at(-1).requestId,success:true,noteId:'fixture',currentRevision:'r999',selectedIndices:[9]});});
 assert.deepEqual(await page.evaluate(()=>[state.noteId,[...state.selectedIndices]]),['other',[0]]);
 await page.evaluate(()=>{window.holdWrite=false;window.deliverFixture();replaceSelection([0]);updateUI();});
 await page.setViewportSize({width:600,height:300});await page.waitForFunction(()=>parseFloat(document.documentElement.style.getPropertyValue('--comment-viewport-height'))===300);
 const selectedHeight=(await page.locator('.comments-section').boundingBox()).height;assert(selectedHeight>=160);results.push({selectedLowHeight:selectedHeight});
 console.log('late receipt and selected layout checks passed');
 // Large list: preview window is bounded, no list rebuild or writes during preview.
 await page.evaluate(()=>{window.fixtureComments=Array.from({length:1200},(_,index)=>({index,type:'textComment',text:'长列表 '+index}));window.fixtureVersion++;window.deliverFixture();});
 await page.waitForFunction(()=>!state.isCommentsRendering);
 await page.locator('.comment-card[data-index="0"] .comment-drag-handle').focus();await page.keyboard.press('Space');await page.keyboard.press('End');
 assert((await page.locator('.drag-summary').count())<40);assert.equal(await page.locator('.comment-card').count(),1200);await page.keyboard.press('Escape');
 // Drag cancellation paths must not write, including resize and secondary touch.
 const cancelledWrites=await page.evaluate(()=>window.writes.length);
 for (const reason of ['pointercancel','secondary','blur','scroll','resize']) {
   await page.locator('.comment-card[data-index="0"] .comment-drag-handle').focus();await page.keyboard.press('Space');
   assert.equal(await page.locator('.comment-drag-overview').count(),1);
   if(reason==='resize'){await page.setViewportSize({width:601,height:300});await page.waitForFunction(()=>!commentDrag);}
   else await page.evaluate(reason=>{
    if(reason==='pointercancel')document.dispatchEvent(new PointerEvent('pointercancel'));
    if(reason==='secondary')document.dispatchEvent(new PointerEvent('pointerdown',{pointerId:999,isPrimary:false}));
    if(reason==='blur')window.dispatchEvent(new Event('blur'));
    if(reason==='scroll'){dom.commentsSection.scrollTop+=40;dom.commentsSection.dispatchEvent(new Event('scroll'));}
   },reason);
   assert.equal(await page.locator('.comment-drag-overview').count(),0);
 }
 assert.equal(await page.evaluate(()=>window.writes.length),cancelledWrites);
 results.push({cancellationPaths:true});
 // Return to a readable fixture for screenshots.
 await page.evaluate(()=>{window.fixtureComments=window.fixtureComments.slice(0,12);window.fixtureVersion++;window.deliverFixture();document.getElementById('toast').classList.remove('show');});
 await page.waitForFunction(()=>!state.isCommentsRendering);
 const touch=await browser.newPage({viewport:{width:320,height:400},hasTouch:true,isMobile:true});touch.on('pageerror',e=>errors.push(e.stack));
 await touch.route('http://comment-manager.test/**', fulfillRuntimeRequest);
 await touch.goto(commentManagerURL);
 await touch.evaluate(()=>{postToNative=()=>{};Bridge.loadCommentData({noteId:'touch',noteTitle:'评论整理',revision:'t1',comments:[{index:0,type:'textComment',originalType:'TextNote',text:'触摸评论'},{index:1,type:'textComment',originalType:'TextNote',text:'第二条'}]});});
 const areas=await touch.locator('.comment-card[data-index="0"] .icon-btn, .comment-card[data-index="0"] .quick-move-btn, .comment-card[data-index="0"] .comment-select-hit').evaluateAll(nodes=>nodes.map(n=>{const r=n.getBoundingClientRect();return {width:r.width,height:r.height,right:r.right};}));
 assert(areas.every(r=>r.width>=44&&r.height>=44&&r.right<=320),JSON.stringify(areas));
 await touch.locator('.comment-card[data-index="0"] .comment-select-hit').tap();assert.deepEqual(await touch.evaluate(()=>[...state.selectedIndices]),[0]);
 await touch.emulateMedia({colorScheme:'dark'});await touch.screenshot({path:path.join(out,'320-touch-dark.png')});await touch.close();
 // Existing media, nested HtmlMD groups and per-link editing remain usable.
 const media=await browser.newPage({viewport:{width:390,height:400}});media.on('pageerror',e=>errors.push(e.stack));
 await media.route('http://comment-manager.test/**', fulfillRuntimeRequest);
 await media.goto(commentManagerURL);
 await media.evaluate(drawingPreview=>{
  postToNative=()=>{};
  Bridge.loadCommentData({noteId:'media',noteTitle:'媒体与链接',revision:'m1',comments:[
   {index:0,type:'HtmlComment',originalType:'HtmlNote',text:'<b>证明：</b>'},
   {index:1,type:'markdownComment',originalType:'TextNote',text:'<span id="level1">证明步骤</span>'},
   {index:2,type:'markdownComment',originalType:'TextNote',text:'<span id="level2">内部步骤</span>'},
   {index:3,type:'drawingComment',originalType:'PaintNote',drawingPreviewDataURI:drawingPreview},
   {index:4,type:'markdownComment',originalType:'TextNote',text:'[甲](marginnote4app://note/a) [乙](marginnote4app://note/b)',markdownLinks:[{displayText:'甲',linkedNoteTitle:'甲',noteId:'a',url:'marginnote4app://note/a'},{displayText:'乙',linkedNoteTitle:'乙',noteId:'b',url:'marginnote4app://note/b'}]}
  ]});
 },inkPreview);
 assert.equal(await media.locator('.htmlmd-group-header').count(),2);
 assert.equal(await media.locator('.comment-card[data-index="3"] img').count(),1);
 await media.locator('.comment-card[data-index="3"] img').scrollIntoViewIfNeeded();
 await media.waitForFunction(()=>{const img=document.querySelector('.comment-card[data-index="3"] img');return img.complete&&img.naturalWidth>0&&img.naturalHeight>0;});
 await media.screenshot({path:path.join(out,'handwriting-synthetic.png')});
 await media.locator('.comment-card[data-index="4"] summary').click();
 await media.waitForFunction(()=>document.querySelector('.comment-card[data-index="4"] .comment-row-actions').style.position==='fixed');
 const panelRect=await media.locator('.comment-card[data-index="4"] .comment-row-actions').boundingBox();assert(panelRect.y>=0&&panelRect.y+panelRect.height<=400,JSON.stringify(panelRect));
 await media.keyboard.press('Escape');
 const edit=media.locator('.comment-card[data-index="4"] .link-subitem[data-link-index="1"] .link-edit-btn');
 await edit.click();assert.equal(await media.locator('#editDisplayText').inputValue(),'乙');
 await media.setViewportSize({width:600,height:200});
 await media.waitForFunction(()=>parseFloat(document.documentElement.style.getPropertyValue('--comment-viewport-height'))===200);
 for(const id of ['editLinkConfirmBtn','editLinkCancelBtn']) {const r=await media.locator('#'+id).boundingBox();assert(r.y>=0&&r.y+r.height<=200);}
 await media.locator('#editLinkCancelBtn').click();await media.setViewportSize({width:390,height:400});
 // Clicking .thumbnail toggles card selection (does NOT open lightbox); .media-open-preview-btn inside row menu opens lightbox.
 await media.evaluate(()=>{window.locatedActions=[];sendURLToNative=(action,params)=>{window.locatedActions.push([action,params.noteId]);};});
 await media.locator('.comment-card[data-index="3"] .thumbnail').click();
 assert.equal(await media.locator('#mediaPreviewModal.show').count(),0);
 assert.deepEqual(await media.evaluate(()=>[...state.selectedIndices]),[3]);
 await media.evaluate(()=>{clearSelection();});
 await media.locator('.comment-card[data-index="3"] summary').click();
 await media.locator('.comment-card[data-index="3"] .media-open-preview-btn').click();
 assert.equal(await media.locator('#mediaPreviewModal.show').count(),1);
 assert.equal(await media.locator('#mediaPreviewProofBtn').isVisible(),true);
 await media.setViewportSize({width:600,height:200});
 await media.waitForFunction(()=>parseFloat(document.documentElement.style.getPropertyValue('--comment-viewport-height'))===200);
 const mediaSelectRect=await media.locator('#mediaPreviewSelectBtn').boundingBox();assert(mediaSelectRect.y>=0&&mediaSelectRect.y+mediaSelectRect.height<=200);
 await media.setViewportSize({width:390,height:400});
 await media.locator('#mediaPreviewSelectBtn').click();assert.deepEqual(await media.evaluate(()=>[...state.selectedIndices]),[3]);
 await media.keyboard.press('Escape');assert.equal(await media.locator('#mediaPreviewModal.show').count(),0);
 await media.evaluate(()=>{clearSelection();});
 await media.locator('.comment-card[data-index="4"] .link-subitem[data-link-index="0"]').click();
 await media.locator('.comment-card[data-index="4"] .link-subitem[data-link-index="1"]').click({modifiers:['Alt']});
 assert.deepEqual(await media.evaluate(()=>window.locatedActions),[['focusCardInMindMap','a'],['focusCardInFloatMindMap','b']]);
 await media.locator('.field-header .field-count').first().click();
 assert.deepEqual(await media.evaluate(()=>[...state.selectedIndices]),[1,2,3,4]);
 await media.evaluate(()=>{replaceSelection([1,2]);updateUI();});
 assert.equal(await media.locator('#ctxMergeTextBtn').isVisible(),true);
 await media.evaluate(()=>{clearSelection();});
 await media.locator('.htmlmd-group-header').first().click();assert.equal(await media.locator('.comment-card[data-index="3"]').isVisible(),false);
 await media.close();results.push({handwritingDecoded:true,media:true,mediaLightbox:true,linkPortals:true,contextualActions:true,nestedGroups:true,perLinkEditing:true});
 results.push({fieldMove:true,foldPreservation:true,multiDrag:true,lateReceipt:true,longList:true,touchTargets:true});
 results.push({textSelection:true,continuousSelection:true,search:true,drag:true,keyboard:true,cancel:true,stale:true,failure:true,duplicateGuard:true});
 await page.setViewportSize({width:390,height:600});await page.evaluate(()=>{clearSelection();dom.commentsSection.scrollTop=0;});await page.screenshot({path:path.join(out,'390.png')});
 await page.setViewportSize({width:1000,height:650});await page.screenshot({path:path.join(out,'1000.png')});
 assert.deepEqual(errors,[]);await fs.writeFile(path.join(out,'browser.json'),JSON.stringify({results,errors},null,2));console.log(JSON.stringify({results,errors}));
} finally {await browser.close();}
