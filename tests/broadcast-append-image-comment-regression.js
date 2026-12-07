'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const mainSource = fs.readFileSync(resolveRuntimePath('main.js'), 'utf8');

function between(source, first, last) {
  const start = source.indexOf(first);
  const end = source.indexOf(last, start);
  assert.ok(start >= 0 && end > start, `Missing marker: ${first}`);
  return source.slice(start, end);
}

const handler = between(mainSource, '    onAddonBroadcast: async function (sender) {', '\n  }, \n  \n  /*=== 类成员');

const windowObj = {};
const owner = { window: windowObj };
const hudMessages = [];
const errors = [];
const pasteCalls = [];
const removeCommentCalls = [];
const undoCalls = [];
const focusCalls = [];
const copyImageCalls = [];
const moveFieldCalls = [];
const files = {
  '/tmp/diagram.png': Buffer.from('fake-png-bytes'),
  '/tmp/diagram.jpeg': Buffer.from('fake-jpeg-bytes'),
};

const notes = {
  'NOTE-1': {
    noteId: 'NOTE-1',
    comments: [
      { type: 'TextNote', text: '推导正文。' },
      { type: 'HtmlNote', text: '几何示意图', html: '<img src="data:image/png;base64,AAAA"/>' },
      { type: 'HtmlNote', text: '包含', html: '<b>包含</b>' },
      { type: 'PaintNote', paint: 'hash-1' },
    ],
    paste() {
      pasteCalls.push('NOTE-1');
    },
    removeCommentByIndex(idx0) {
      removeCommentCalls.push({ noteId: 'NOTE-1', idx0 });
    },
    focusInMindMap(duration) {
      focusCalls.push({ noteId: 'NOTE-1', duration });
    },
  },
  'FOCUS-1': {
    noteId: 'FOCUS-1',
    paste() {
      pasteCalls.push('FOCUS-1');
    },
    focusInMindMap(duration) {
      focusCalls.push({ noteId: 'FOCUS-1', duration });
    },
  },
};

let currentFocus = notes['FOCUS-1'];
let clipboardImg = { tag: 'img' };
let clipboardImgData = null;
let pasteboardImg = null;

const context = vm.createContext({
  self: owner,
  MNNote: {
    new(id) {
      return notes[id] || null;
    },
    getFocusNote() {
      return currentFocus;
    },
  },
  MNUtil: {
    currentWindow: windowObj,
    get clipboardImage() {
      return clipboardImg;
    },
    get clipboardImageData() {
      return clipboardImgData;
    },
    parseURL(urlString) {
      const url = new URL(urlString);
      const params = {};
      for (const [k, v] of url.searchParams.entries()) {
        params[k] = v;
      }
      const pathComponents = url.pathname.split('/').filter(Boolean);
      return { scheme: url.protocol.slice(0, -1), pathComponents, params };
    },
    getFile(filePath) {
      return files[filePath] || null;
    },
    copyImage(data, utiType) {
      copyImageCalls.push({ data, utiType });
    },
    showHUD(msg) {
      hudMessages.push(msg);
    },
  },
  UIPasteboard: {
    generalPasteboard() {
      return { image: pasteboardImg };
    },
  },
  KnowledgeBaseTemplate: {
    types: { 归类: { colorIndex: 0 } },
    runUndoGroupingWithoutGlobalDBRefresh(fn, opts) {
      undoCalls.push(opts);
      fn();
    },
    moveCommentsArrToField(target, idxArg, field, toBottom) {
      moveFieldCalls.push({ noteId: target && target.noteId, idxArg, field, toBottom });
    },
  },
  KnowledgeBaseUtils: {
    addErrorLog(error, source) {
      errors.push({ source, message: error && error.message ? error.message : String(error) });
    },
  },
  MNKnowledgeBaseClass: { prototype: {} },
  KnowledgeBaseTitleRename: {},
  KBToolbarUsage: {},
  KnowledgeBasePlanEntry: {},
});

vm.runInContext('globalThis.receiver = ({\n' + handler + '\n});', context);

(async () => {
  // 1. Explicit source=clipboard & noteId=NOTE-1 pastes without focusing by default.
  await context.receiver.onAddonBroadcast({
    userInfo: { message: 'mnknowledgebase?action=appendImageComment&noteId=NOTE-1&source=clipboard' },
  });
  assert.deepEqual(pasteCalls, ['NOTE-1']);
  assert.deepEqual(JSON.parse(JSON.stringify(undoCalls[0])), {
    feature: 'mnknowledgebase.broadcast.appendImageComment',
    finalRefreshAfterDBChanged: true,
  });
  assert.equal(focusCalls.length, 0);

  // 2. Omitting noteId & source falls back to getFocusNote() and clipboard.
  await context.receiver.onAddonBroadcast({
    userInfo: { message: 'mnknowledgebase?action=appendImageComment' },
  });
  assert.deepEqual(pasteCalls, ['NOTE-1', 'FOCUS-1']);

  // 3. Empty clipboard rejects with HUD without calling paste().
  clipboardImg = null;
  clipboardImgData = null;
  pasteboardImg = null;
  await context.receiver.onAddonBroadcast({
    userInfo: { message: 'mnknowledgebase?action=appendImageComment&noteId=NOTE-1' },
  });
  assert.equal(pasteCalls.length, 2);
  assert.equal(hudMessages.at(-1), '剪贴板中无图片');

  // 4. File path .png copies public.png image data and pastes onto target card.
  await context.receiver.onAddonBroadcast({
    userInfo: { message: 'mnknowledgebase?action=appendImageComment&noteId=NOTE-1&path=%2Ftmp%2Fdiagram.png' },
  });
  assert.equal(copyImageCalls.length, 1);
  assert.equal(copyImageCalls[0].utiType, 'public.png');
  assert.equal(copyImageCalls[0].data, files['/tmp/diagram.png']);
  assert.deepEqual(pasteCalls, ['NOTE-1', 'FOCUS-1', 'NOTE-1']);

  // 5. File path .jpeg with focus=true uses public.jpeg and focuses target card.
  await context.receiver.onAddonBroadcast({
    userInfo: { message: 'mnknowledgebase?action=appendImageComment&noteId=NOTE-1&path=%2Ftmp%2Fdiagram.jpeg&focus=true' },
  });
  assert.equal(copyImageCalls.length, 2);
  assert.equal(copyImageCalls[1].utiType, 'public.jpeg');
  assert.deepEqual(JSON.parse(JSON.stringify(focusCalls)), [{ noteId: 'NOTE-1', duration: 0.3 }]);

  // 6. Missing file path returns null -> HUD '未读取到图片文件' without calling paste().
  await context.receiver.onAddonBroadcast({
    userInfo: { message: 'mnknowledgebase?action=appendImageComment&noteId=NOTE-1&path=%2Ftmp%2Fmissing.png' },
  });
  assert.equal(pasteCalls.length, 4);
  assert.equal(hudMessages.at(-1), '未读取到图片文件');

  // 7. Missing target note shows HUD without calling paste().
  currentFocus = null;
  await context.receiver.onAddonBroadcast({
    userInfo: { message: 'mnknowledgebase?action=appendImageComment&noteId=MISSING' },
  });
  assert.equal(pasteCalls.length, 4);
  assert.equal(hudMessages.at(-1), '未找到目标卡片');

  // 8. removeHtmlImageComment deletes 1-based HtmlNote containing <img / data:image/ at idx0=1.
  await context.receiver.onAddonBroadcast({
    userInfo: { message: 'mnknowledgebase?action=removeHtmlImageComment&noteId=NOTE-1&index=2' },
  });
  assert.deepEqual(removeCommentCalls, [{ noteId: 'NOTE-1', idx0: 1 }]);
  assert.deepEqual(JSON.parse(JSON.stringify(undoCalls.at(-1))), {
    feature: 'mnknowledgebase.broadcast.removeHtmlImageComment',
    finalRefreshAfterDBChanged: true,
  });

  // 9. removeHtmlImageComment refuses HtmlNote template field header (no image tag/data URI).
  await context.receiver.onAddonBroadcast({
    userInfo: { message: 'mnknowledgebase?action=removeHtmlImageComment&noteId=NOTE-1&index=3' },
  });
  assert.equal(removeCommentCalls.length, 1);
  assert.equal(hudMessages.at(-1), '目标评论不是内嵌图片 HtmlNote，已拒绝删除');

  // 10. removeHtmlImageComment refuses TextNote & PaintNote.
  for (const idx of [1, 4]) {
    await context.receiver.onAddonBroadcast({
      userInfo: { message: `mnknowledgebase?action=removeHtmlImageComment&noteId=NOTE-1&index=${idx}` },
    });
    assert.equal(removeCommentCalls.length, 1);
    assert.equal(hudMessages.at(-1), '目标评论不是内嵌图片 HtmlNote，已拒绝删除');
  }

  // 11. removeHtmlImageComment rejects missing noteId or invalid index (0 / empty).
  for (const qs of [
    'mnknowledgebase?action=removeHtmlImageComment&index=2',
    'mnknowledgebase?action=removeHtmlImageComment&noteId=NOTE-1&index=2.5',
    'mnknowledgebase?action=removeHtmlImageComment&noteId=NOTE-1&index=2abc',
    'mnknowledgebase?action=removeHtmlImageComment&noteId=NOTE-1&index=0',
    'mnknowledgebase?action=removeHtmlImageComment&noteId=NOTE-1',
  ]) {
    await context.receiver.onAddonBroadcast({ userInfo: { message: qs } });
    assert.equal(removeCommentCalls.length, 1);
    assert.equal(hudMessages.at(-1), '缺少有效的 noteId 或评论序号');
  }

  // 12. moveCommentToField supports default last ('Z') and explicit 1-based index, and rejects missing/invalid params.
  await context.receiver.onAddonBroadcast({
    userInfo: { message: 'mnknowledgebase?action=moveCommentToField&noteId=NOTE-1&field=%E8%AF%81%E6%98%8E' },
  });
  await context.receiver.onAddonBroadcast({
    userInfo: { message: 'mnknowledgebase?action=moveCommentToField&noteId=NOTE-1&field=%E8%AF%81%E6%98%8E&index=1' },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(moveFieldCalls)), [
    { noteId: 'NOTE-1', idxArg: 'Z', field: '证明', toBottom: true },
    { noteId: 'NOTE-1', idxArg: [0], field: '证明', toBottom: true },
  ]);
  for (const qs of [
    'mnknowledgebase?action=moveCommentToField&noteId=NOTE-1',
    'mnknowledgebase?action=moveCommentToField&noteId=NOTE-1&field=%E8%AF%81%E6%98%8E&index=9',
    'mnknowledgebase?action=moveCommentToField&noteId=NOTE-1&field=proof&index=1tail',
    'mnknowledgebase?action=moveCommentToField&noteId=NOTE-1&field=proof&index=',
  ]) {
    await context.receiver.onAddonBroadcast({ userInfo: { message: qs } });
  }
  assert.equal(moveFieldCalls.length, 2);

  assert.deepEqual(errors, []);

  console.log('broadcast-append-image-comment-regression passed: 12/12 cases verified');
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
