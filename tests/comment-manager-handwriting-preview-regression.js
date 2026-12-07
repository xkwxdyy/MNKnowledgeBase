const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const mainSource = fs.readFileSync(resolveRuntimePath('main.js', root), 'utf8');
const controllerSource = fs.readFileSync(resolveRuntimePath('knowledgebaseWebController.js', root), 'utf8');
const dataSource = fs.readFileSync(resolveRuntimePath('scripts/comment-manager/data-native.js', root), 'utf8');
const rendererSource = fs.readFileSync(resolveRuntimePath('scripts/comment-manager/render-cards.js', root), 'utf8');
const cssSource = fs.readFileSync(resolveRuntimePath('styles/comment-manager.css', root), 'utf8');

assert.match(mainSource, /getCommentManagerDrawingPreview/);
assert.match(mainSource, /KnowledgeBaseHandwritingPreview\.renderMediaDataURI\(normalizedHash\)/);
assert.match(mainSource, /rawComment\.drawing[\s\S]*?drawingPreviewDataURI/);
assert.match(mainSource, /rawComment\.q_hpic\.drawing[\s\S]*?drawingPreviewDataURI/);
assert.match(mainSource, /JSB.require\('KnowledgeBaseHandwritingPreview'\)/);
assert(require('../build/build.js').loadPayload().includes('KnowledgeBaseHandwritingPreview.js'));
assert.match(controllerSource, /drawingHash:/);
assert.match(controllerSource, /drawingPreview:/);
assert.match(controllerSource, /coordinateHandwritingPreviewRefresh/);
assert.match(controllerSource, /handwriting-preview-retry/);
assert.doesNotMatch(controllerSource, /showHUD\('手写内容转换完成/);

assert.match(dataSource, /sourceComment\.drawingHash/);
assert.match(dataSource, /sourceComment\.drawingPreviewDataURI/);
assert.match(dataSource, /sourceComment\.drawingPreviewPending/);
assert.match(dataSource, /drawingIdentity/);
assert.match(rendererSource, /function getCommentMediaSources/);
assert.match(rendererSource, /function createCommentMediaPreviewHTML/);
assert.match(rendererSource, /media-preview-\$\{media\.kind\}/);
assert.match(cssSource, /\.media-preview-grid/);
assert.match(cssSource, /\.media-converting/);

const context = vm.createContext({
  COMMENT_MEDIA_ERROR_ATTR: 'data-media-error',
  escapeHtml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  },
});
vm.runInContext(
  `${rendererSource}\nthis.createCommentMediaPreviewHTML = createCommentMediaPreviewHTML;`,
  context,
  { filename: 'render-cards.js' },
);

const drawingOnly = context.createCommentMediaPreviewHTML({
  drawingPreviewDataURI: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
}, { alt: '手写内容' });
assert.match(drawingOnly, /media-count-1/);
assert.match(drawingOnly, /media-preview-drawing/);
assert.doesNotMatch(drawingOnly, /媒体数据缺失/);

const restrictedDrawing = context.createCommentMediaPreviewHTML({
  drawingPreviewDataURI: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
  drawingPreviewOnly: true,
});
assert.match(restrictedDrawing, /class="media-warning"/);
assert.match(restrictedDrawing, /仅供近似预览/);
assert.doesNotMatch(drawingOnly, /class="media-warning"/, 'ordinary previews must not show an extra warning');

const imageAndDrawing = context.createCommentMediaPreviewHTML({
  imageBase64: 'aW1hZ2U=',
  imageMimeType: 'image/jpeg',
  drawingPreviewDataURI: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
}, { alt: '图片和手写内容' });
assert.match(imageAndDrawing, /media-count-2/);
assert.match(imageAndDrawing, /media-preview-image/);
assert.match(imageAndDrawing, /media-preview-drawing/);

const pendingDrawing = context.createCommentMediaPreviewHTML({
  drawingPreviewPending: true,
}, { alt: '手写内容' });
assert.match(pendingDrawing, /手写内容正在转换，完成后将自动刷新/);
assert.doesNotMatch(pendingDrawing, /手写数据缺失/);

const retryStart = controllerSource.indexOf('knowledgebaseWebController.prototype.coordinateHandwritingPreviewRefresh');
const retryEnd = controllerSource.indexOf('knowledgebaseWebController.prototype.getCommentDataRevision', retryStart);
assert.notStrictEqual(retryStart, -1);
assert.notStrictEqual(retryEnd, -1);
const retryTimers = [];
const retryHUD = [];
const retryLoads = [];
const retryContext = vm.createContext({
  KB_HANDWRITING_RETRY_INTERVAL: 1,
  KB_HANDWRITING_RETRY_LIMIT: 60,
  MNUtil: { showHUD(message) { retryHUD.push(String(message)); } },
  NSTimer: {
    scheduledTimerWithTimeInterval(seconds, repeats, callback) {
      retryTimers.push({ seconds, repeats, callback });
    },
  },
  knowledgebaseWebController: function () {},
});
vm.runInContext(controllerSource.slice(retryStart, retryEnd), retryContext);
const retryController = Object.create(retryContext.knowledgebaseWebController.prototype);
retryController.currentHTMLType = 'comment-manager';
retryController.loadCommentData = (noteId, options) => retryLoads.push({ noteId, options });
retryController.coordinateHandwritingPreviewRefresh('NOTE-1', { handwritingPendingCount: 1 });
assert.deepStrictEqual(retryHUD, []);
assert.strictEqual(retryTimers.length, 1);
assert.strictEqual(retryTimers[0].seconds, 1);
retryTimers[0].callback();
assert.strictEqual(retryLoads.length, 1);
assert.strictEqual(retryLoads[0].noteId, 'NOTE-1');
assert.strictEqual(retryLoads[0].options.force, true);
assert.strictEqual(retryLoads[0].options.reason, 'handwriting-preview-retry');
retryController.coordinateHandwritingPreviewRefresh('NOTE-1', { handwritingPendingCount: 0 });
assert.strictEqual(retryController._handwritingPreviewRetry, null);
assert.deepStrictEqual(retryHUD, []);
retryController.coordinateHandwritingPreviewRefresh('NOTE-1', { handwritingPendingCount: 1 });
const staleRetryTimer = retryTimers[1];
retryController.coordinateHandwritingPreviewRefresh('NOTE-2', { handwritingPendingCount: 0 });
staleRetryTimer.callback();
assert.strictEqual(retryLoads.length, 1, 'switching cards must cancel the previous handwriting retry');

// Exercise the actual native preparation chain, without host `self` or the OCR module.
// Fixtures are generated locally; no notebooks or personal handwriting are read.
const { drawing, field } = require('./fixtures/handwriting.js');
const ink = drawing().toString('base64');
const restrictedInk = drawing({ marker: 321, pathFields: [field(8, 0, 1)] }).toString('base64');
const reads = new Map();
const media = {
  method: { base64Encoding() { return ink; } },
  property: { base64Encoding: ink },
  image: { base64Encoding: 'cGFpbnQ=' },
  invalid: { base64Encoding: 'aW52YWxpZA==' },
  restricted: { base64Encoding: restrictedInk },
};
let delayedReady = false;
const nativeContext = vm.createContext({
  MNKnowledgeBaseClass: function () {},
  MNUtil: {
    getMediaByHash(hash) {
      reads.set(hash, (reads.get(hash) || 0) + 1);
      if (hash === 'throws' && !delayedReady) throw new Error('temporarily unavailable');
      if (['delayed', 'throws'].includes(hash)) return delayedReady ? media.property : null;
      if (hash === 'getter') return { get base64Encoding() {
        if (!delayedReady) throw new Error('not loaded');
        return ink;
      } };
      if (hash === 'empty') return { base64Encoding: delayedReady ? ink : '' };
      return media[hash];
    },
    showHUD(message) { throw new Error('Unexpected HUD: ' + message); },
  },
  KnowledgeBaseUtils: { log() {}, addErrorLog(error) { throw error; } },
  KnowledgeBaseTemplate: { parseNoteComments() { return {htmlCommentsObjArr: []}; } },
});
for (const file of ['KnowledgeBaseHandwritingDecoder.js', 'KnowledgeBaseHandwritingPreview.js']) {
  vm.runInContext(fs.readFileSync(resolveRuntimePath(file, root), 'utf8'), nativeContext, {filename: file});
}
const nativeStart = mainSource.indexOf('  MNKnowledgeBaseClass.prototype.getCommentRevisionForManager');
const nativeEnd = mainSource.indexOf('\n  /**', mainSource.indexOf('  MNKnowledgeBaseClass.prototype.prepareCommentDataForManager', nativeStart));
assert(nativeStart >= 0 && nativeEnd > nativeStart);
vm.runInContext(mainSource.slice(nativeStart, nativeEnd), nativeContext, {filename: 'main-comment-preparation.js'});
const addon = new nativeContext.MNKnowledgeBaseClass();
const functionPreview = addon.getCommentManagerDrawingPreview('method');
const propertyPreview = addon.getCommentManagerDrawingPreview('property');
assert.match(functionPreview.dataURI, /^data:image\/svg\+xml;base64,/);
assert.equal(propertyPreview.dataURI, functionPreview.dataURI, 'property/method bridge forms produce identical ink');
const decodedSVG = Buffer.from(propertyPreview.dataURI.split(',')[1], 'base64').toString('utf8');
assert.match(decodedSVG, /d="M 11\.00 22\.00 L 13\.00 24\.00"/);
assert.equal(addon.getCommentManagerDrawingPreview('property').dataURI, propertyPreview.dataURI);
assert.equal(reads.get('property'), 1, 'successful previews are cached by hash');
for (const hash of ['delayed', 'throws', 'getter', 'empty']) {
  const pending = addon.getCommentManagerDrawingPreview(hash);
  assert.equal(pending.pending, true, hash);
  assert.equal(pending.error, '', hash);
}
delayedReady = true;
for (const hash of ['delayed', 'throws', 'getter', 'empty']) {
  const recovered = addon.getCommentManagerDrawingPreview(hash);
  assert.equal(recovered.pending, false, hash);
  assert.equal(recovered.dataURI, propertyPreview.dataURI, hash + ' is re-read, never negatively cached');
}
const invalid = addon.getCommentManagerDrawingPreview('invalid');
assert.equal(invalid.pending, false);
assert(invalid.error && !invalid.dataURI);
media.invalid = media.property;
assert.equal(addon.getCommentManagerDrawingPreview('invalid').dataURI, propertyPreview.dataURI);
assert.equal(addon.getCommentManagerDrawingPreview('restricted').previewOnly, true);
assert.match(addon.getCommentManagerDrawingPreview('restricted').dataURI, /^data:image\/svg\+xml;base64,/);
assert.equal(addon.getCommentManagerDrawingPreview('restricted').error, '');
assert.equal(addon.getCommentManagerMediaBase64('image'), 'cGFpbnQ=');
const note = {noteId: 'synthetic', noteTitle: '手写合成样本', comments: [
  {type: 'PaintNote', drawing: 'property'},
  {type: 'PaintNote', paint: 'image', drawing: 'method'},
  {type: 'LinkNote', q_hpic: {paint: 'image', drawing: 'property'}},
  {type: 'PaintNote'},
  {type: 'LinkNote'},
  {type: 'PaintNote', drawing: 'unavailable'},
], MNComments: [null, null, null, {detail: {drawing: 'method'}}, {detail: {q_hpic: {drawing: 'property'}}}]};
const snapshot = addon.prepareCommentDataForManager(note);
assert.equal(snapshot.comments.length, 6);
for (const comment of snapshot.comments.slice(0, 5)) {
  assert.equal(comment.drawingPreviewDataURI, propertyPreview.dataURI);
  const html = context.createCommentMediaPreviewHTML(comment);
  assert.match(html, /media-preview-drawing/);
  assert.doesNotMatch(html, /媒体数据缺失/);
}
assert.match(context.createCommentMediaPreviewHTML(snapshot.comments[1]), /media-count-2/);
assert.match(context.createCommentMediaPreviewHTML(snapshot.comments[2]), /media-count-2/);
assert.equal(snapshot.comments[5].drawingPreviewPending, true);
assert.equal(snapshot.handwritingPendingCount, 1);
console.log('comment manager handwriting preview regression ok (synthetic native preparation, preview and retry)');
