'use strict';

const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const fs = require('./support/integration-fs');
const { harness, comment } = require('./proof-merge-check-fold-regression');
const read = file => fs.readFileSync(path.resolve(__dirname, file), 'utf8');
const templateSource = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8').split('\nclass KnowledgeBaseIndexer')[0];
const toolbar = read('../../mntoolbar/mntoolbar/xdyy_custom_actions_registry.js');
const wrapperSource = read('../../mnutils/mnutils/xdyyutils.js');
const wrapper = name => {
  const start = wrapperSource.indexOf('MNNote.prototype.' + name + ' =');
  assert.notEqual(start, -1);
  return wrapperSource.slice(start, wrapperSource.indexOf('\n/**', start));
};
const field = text => comment(text, text, { type: 'HtmlNote' });
const row = tag => comment(tag, tag);
const cases = [];
function test(name, run) { cases.push({ name, run }); }

async function fixture(rows = ['A', 'B', 'C'].map(row)) {
  const h = harness();
  const note = new h.Note('POPUP', rows);
  h.Note.focusNote = note;
  const hud = [], copies = [];
  let popup = null;
  const host = {
    global: {}, MNNote: h.Note, HtmlMarkdownUtils: h.api,
    MNUtil: {
      dbFolder: 'database', currentNotebookId: 'notebook', currentWindow: {},
      undoGrouping(fn) { fn(); }, showHUD(message) { hud.push(String(message)); },
      copy(text) { copies.push(text); }, addErrorLog() {},
    },
    UIAlertView: { showWithTitleMessageStyleCancelButtonTitleOtherButtonTitlesTapBlock(title, message, style, cancel, labels, tap) {
      popup = { title, labels: Array.from(labels), tap };
    } },
  };
  const ctx = vm.createContext(host);
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBaseCommentMove.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBasePlanCore.js'), 'utf8'), ctx);
  vm.runInContext(templateSource + '\n' + wrapper('moveCommentsByIndexArr') + '\n' + wrapper('removeCommentsByIndexArr'), ctx);
  vm.runInContext(toolbar, ctx);
  await host.global.customActions.manageCommentsByPopup({ focusNote: note });
  function choose(label, occurrence = 0) {
    const dialog = popup;
    assert.ok(dialog, 'expected dialog for ' + label);
    const index = dialog.labels.map((value, i) => value === label ? i : -1).filter(i => i >= 0)[occurrence];
    assert.notEqual(index, undefined, dialog.title + ' has no ' + label);
    popup = null;
    dialog.tap({ textFieldAtIndex: () => ({ text: '引用' }) }, index + 1);
    return () => dialog.tap({}, index + 1);
  }
  return { note, hud, copies, host, choose, popup: () => popup,
    first: () => choose('Z️⃣ 最后一条评论'), tags: () => note.comments.map(c => c.testTag) };
}

test('多选直接取消', async () => {
  const f = await fixture();
  f.choose('✅ 多选评论内容');
  assert.doesNotThrow(() => f.popup().tap({}, 0));
  assert.deepEqual(f.tags(), ['A', 'B', 'C']);
});

for (const change of ['prepend', 'edit', 'focus', 'database', 'notebook', 'window', 'revision']) {
  test('删除确认遇到变化 ' + change, async () => {
    const f = await fixture();
    f.first(); f.choose('🗑️ 删除评论');
    if (change === 'prepend') f.note.comments.unshift(row('new'));
    if (change === 'edit') f.note.comments.at(-1).text = 'edited';
    if (change === 'focus') f.host.MNNote.focusNote = { noteId: 'OTHER' };
    if (change === 'database') f.host.MNUtil.dbFolder = 'another';
    if (change === 'notebook') f.host.MNUtil.currentNotebookId = 'another';
    if (change === 'window') f.host.MNUtil.currentWindow = {};
    if (change === 'revision') f.note.commentsRevision = 'changed';
    const before = JSON.stringify(f.note.comments);
    f.choose('🗑️ 确认删除');
    assert.equal(JSON.stringify(f.note.comments), before);
    assert.ok(f.hud.length);
  });
}

test('同名及相似字段按所点行选择源和目标', async () => {
  const f = await fixture([field('证明思路'), row('A'), field('证明'), row('B'), field('证明'), row('C'), field('结尾'), row('D')]);
  f.choose('📦 选择字段区域'); f.choose('证明', 1); f.choose('➡️ 移动评论');
  f.choose('----------【证明区】----------'); f.choose('【证明】字段顶部');
  assert.deepEqual(f.tags(), ['证明思路', 'A', '证明', 'C', 'B', '证明', '结尾', 'D']);
});

test('跨过插入位置的多选保持两边的相对顺序', async () => {
  const f = await fixture([row('A'), field('证明'), row('B'), field('结尾'), row('C'), row('D')]);
  f.note.sortCommentsByNewIndices = undefined; // exercise the actual legacy MNUtils method
  f.choose('✅ 多选评论内容'); f.choose('A'); f.choose('C'); f.choose('➡️ 移动选中项'); f.choose('🔝 Top 🔝');
  assert.deepEqual(f.tags(), ['证明', 'A', 'C', 'B', '结尾', 'D']);
});

test('删除确认只生效一次', async () => {
  const f = await fixture();
  f.choose('✅ 多选评论内容'); f.choose('B'); f.choose('🗑️ 删除选中项');
  const repeat = f.choose('🗑️ 确认删除');
  repeat();
  assert.deepEqual(f.tags(), ['A', 'C']);
});

test('找不到足够的末尾评论时终止', async () => {
  for (const [rows, shortcut] of [[[], 'Z️⃣ 最后一条评论'], [[row('A')], 'YZ 最后两条评论']]) {
    const f = await fixture(rows);
    if (f.popup()) f.choose(shortcut);
    assert.equal(f.popup(), null);
    assert.ok(f.hud.length);
  }
});

test('旧的复制链接输入框不能删除或改写剪贴板', async () => {
  const f = await fixture([row('A'), comment('link', 'marginnote4app://note/REF', { type: 'LinkNote' })]);
  f.first(); f.choose('🗑️ 删除评论'); f.choose('🗑️📋 确认并复制行内链接');
  f.note.comments.unshift(row('new'));
  f.choose('确定');
  assert.deepEqual(f.tags(), ['new', 'A', 'link']);
  assert.deepEqual(f.copies, []);
});

test('字段来源选择保留重复字段的出现位置', async () => {
  const f = await fixture([field('证明'), row('A'), field('证明思路'), row('B'), field('证明'), row('C')]);
  f.choose('📦 选择字段区域'); f.choose('证明'); f.choose('🗑️ 删除评论'); f.choose('🗑️ 确认删除');
  assert.deepEqual(f.tags(), ['证明', '证明思路', 'B', '证明', 'C']);
});

test('在字段内部选择位置之前编辑评论', async () => {
  const f = await fixture([field('证明'), row('A'), field('结尾'), row('B')]);
  f.first(); f.choose('➡️ 移动评论'); f.choose('----------【证明区】----------');
  f.note.comments[1].text = 'edited';
  f.choose('【证明】字段顶部');
  assert.deepEqual(f.tags(), ['证明', 'A', '结尾', 'B']);
  assert.ok(f.hud.length);
});

for (const action of ['move', 'delete']) {
  for (const mode of ['late', 'twice', 'changed']) {
    test(action + ' / ' + mode + ' undo callback', async () => {
      const f = await fixture();
      f.first(); f.choose(action === 'delete' ? '🗑️ 删除评论' : '➡️ 移动评论');
      let callback;
      f.host.MNUtil.undoGrouping = fn => {
        callback = fn;
        if (mode === 'changed') f.note.comments.unshift(row('new'));
        if (mode !== 'late') fn();
        if (mode === 'twice') fn();
      };
      f.choose(action === 'delete' ? '🗑️ 确认删除' : '🔝🔝🔝🔝卡片最顶端🔝🔝🔝🔝');
      if (mode === 'late') callback();
      const expected = mode === 'late' ? ['A', 'B', 'C'] : mode === 'changed' ? ['new', 'A', 'B', 'C']
        : action === 'delete' ? ['A', 'B'] : ['C', 'A', 'B'];
      assert.deepEqual(f.tags(), expected);
    });
  }
}

test('长字段位置列表只读取固定次数的整卡评论', async () => {
  async function reads(size) {
    const f = await fixture([field('证明'), ...Array.from({ length: size }, (_, i) => row('A' + i)), field('结尾'), row('Z')]);
    const wrap = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(f.note), 'MNComments').get;
    let count = 0;
    Object.defineProperty(f.note, 'MNComments', { get() { count++; return wrap.call(this); } });
    f.first(); f.choose('➡️ 移动评论');
    count = 0;
    f.choose('----------【证明区】----------');
    assert.equal(f.popup().title, '选择【证明】内的具体位置');
    return count;
  }
  const small = await reads(3);
  const large = await reads(100);
  assert.equal(large, small, '3 and 100 rows should need the same number of complete wrapper projections');
});

test('评论正文与返回按钮同名仍可选择', async () => {
  const f = await fixture([row('A'), row('⬅️ 返回上一层'), row('B')]);
  f.choose('✅ 多选评论内容'); f.choose('⬅️ 返回上一层', 0); f.choose('🗑️ 删除选中项'); f.choose('🗑️ 确认删除');
  assert.deepEqual(f.tags(), ['A', 'B']);
});

test('卡片已删除且包装器仍在缓存', async () => {
  const f = await fixture();
  f.first(); f.choose('🗑️ 删除评论');
  f.host.MNUtil.getNoteById = () => undefined;
  f.choose('🗑️ 确认删除');
  assert.deepEqual(f.tags(), ['A', 'B', 'C']);
  assert.ok(f.hud.length);
});

test('确认后正常复制并删除链接', async () => {
  const f = await fixture([row('A'), comment('link', 'marginnote4app://note/REF', { type: 'LinkNote' })]);
  f.first(); f.choose('🗑️ 删除评论'); f.choose('🗑️📋 确认并复制行内链接'); f.choose('确定');
  assert.deepEqual(f.tags(), ['A']);
  assert.deepEqual(f.copies, ['[引用](marginnote4app://note/REF)']);
});

test('子标题内移动到下方只取本段范围', async () => {
  const heading = text => comment(text, '<span id="level1">' + text + '</span>', { markdown: true });
  const f = await fixture([field('证明'), heading('第一节'), row('A'), heading('第二节'), row('B'), field('结尾'), row('C')]);
  f.first(); f.choose('➡️ 移动评论'); f.choose('----------【证明区】----------');
  const section = f.popup().labels.find(label => label.startsWith('◆') && label.includes('第一节'));
  assert.ok(section);
  f.choose(section);
  assert.ok(f.popup().labels.includes('A ↓ 下方'));
  assert.ok(!f.popup().labels.includes('B ↓ 下方'));
  f.choose('A ↓ 下方');
  assert.deepEqual(f.tags(), ['证明', '第一节', 'A', 'C', '第二节', 'B', '结尾']);
});

(async () => {
  for (const { name, run } of cases) {
    try { await run(); } catch (error) {
      console.error(name, error);
      process.exitCode = 1;
    }
  }
  if (!process.exitCode) console.log(cases.length + ' Toolbar comment popup scenarios passed');
})();
