const { resolveRuntimePath } = require('./support/runtime-paths.js');
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const source = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');
const end = source.indexOf('\nclass KnowledgeBaseIndexer');
assert.ok(end > 0);
const context = {
  console, Map, Set, Array, Object, String, Number, Boolean, RegExp, Date, Math,
  MNUtil: { log() {}, showHUD() {} },
  KnowledgeBaseUtils: { log() {}, addErrorLog(error) { throw error; } },
  HtmlMarkdownUtils: { isHtmlMDComment() { return false; } },
  KnowledgeBaseIndexer: { cleanHighlightMarkers: text => text },
};
context.global = context;
vm.createContext(context);
vm.runInContext(`${source.slice(0, end)}\nthis.KBT = KnowledgeBaseTemplate;`, context);
const T = context.KBT;
let checks = 0;
function equal(actual, expected, message) {
  assert.equal(actual, expected, message);
  checks++;
}
function valid(text, message) {
  assert.doesNotThrow(() => encodeURIComponent(text), message);
  checks++;
}

// Different mathematical characters can share their high UTF-16 surrogate.
equal(T.getLongestCommonPrefixLength('a𝒜 rest', 'a𝔐 rest'), 1);
equal(T.getLongestCommonPrefixLength('a𝒜 rest', 'a𝒜 other'), 4);
equal(T.getLongestCommonPrefixLength('😀a', '😁a'), 0);
equal(T.getLongestCommonPrefixLength('😀a', '😀b'), 2);
equal(T.getLongestCommonPrefixLength('测度空间', '测度函数'), 2);
equal(T.getLongestCommonPrefixLength('', '𝒜'), 0);
equal(T.getLongestCommonPrefixLength('𝒜', ''), 0);

function expectedPrefixLength(a, b) {
  const left = Array.from(a), right = Array.from(b);
  let offset = 0;
  for (let i = 0; i < Math.min(left.length, right.length) && left[i] === right[i]; i++) offset += left[i].length;
  return offset;
}
const strings = ['abc', '测度空间', '𝒜', '𝔐', '😀', '😁', 'a𝒜b', 'a𝔐b', '测度 (Ω, 𝒜)', '测度 (Ω, 𝔐)', '父｜𝒜的性质', '父|😀 child'];
for (const a of strings) {
  for (const b of strings) {
    const offset = T.getLongestCommonPrefixLength(a, b);
    equal(offset, expectedPrefixLength(a, b));
    valid(a.slice(offset), 'The common prefix must end at a complete character');
    valid(b.slice(offset), 'The common prefix must end at a complete character');
  }
  for (let offset = 0; offset <= a.length; offset++) {
    const start = T.findRelativeDisplayStartFromCommonPrefix(a, offset);
    assert.ok(Number.isInteger(start) && start >= 0 && start <= a.length);
    checks++;
    valid(a.slice(start), 'An arbitrary UTF-16 offset must not split a pair');
  }
}
equal(T.findRelativeDisplayStartFromCommonPrefix('a𝒜b', 2), 1);
equal(T.findRelativeDisplayStartFromCommonPrefix('父｜𝒜的性质', 3), 2);
equal(T.findRelativeDisplayStartFromCommonPrefix('父|😀 child', 3), 2);
equal(T.findRelativeDisplayStartFromCommonPrefix('a𝒜b', 2.9), 1);
equal(T.findRelativeDisplayStartFromCommonPrefix('a𝒜b', NaN), 0);
equal(T.findRelativeDisplayStartFromCommonPrefix('a𝒜b', undefined), 0);
equal(T.findRelativeDisplayStartFromCommonPrefix('a𝒜b', Infinity), 4);
equal(T.findRelativeDisplayStartFromCommonPrefix('a𝒜b', -Infinity), 0);

// Existing malformed input is not silently replaced or claimed to be repaired.
for (const malformed of ['\ud835', '\udd10', 'a\ud835b', 'a\udd10b']) {
  equal(T.getLongestCommonPrefixLength(malformed, malformed), malformed.length);
  equal(T.findRelativeDisplayStartFromCommonPrefix(malformed, 0), 0);
  equal(malformed.slice(T.findRelativeDisplayStartFromCommonPrefix(malformed, 0)), malformed);
}
equal(T.getLongestCommonPrefixLength('\ud835', '𝒜'), 0);
equal(T.getLongestCommonPrefixLength('𝒜', '\ud835'), 0);
for (const malformed of ['\ud835', '\udd10', 'a\ud835b', 'a\udd10b']) {
  for (const [label, url] of [[malformed, 'marginnote4app://note/CHILD'], ['正常标签', malformed]]) {
    assert.throws(() => T.makeMarkdownInlineNoteLink(label, url), /native-text-malformed-utf16/);
    checks++;
  }
}
for (const label of ['正常标签', '𝒜𝔐😀😁', '含[括号]与\\斜线']) {
  valid(T.makeMarkdownInlineNoteLink(label, 'marginnote4app://note/CHILD'));
}

// These are the complete title strings that exposed the device save failure.
// IDs are synthetic; parsing, relative display and Markdown escaping use the
// production methods. No private notebook or note identity is embedded here.
const parent = {
  noteId: 'PARENT', type: '归类',
  noteTitle: '“测度空间 (Ω, 𝒜, μ) 上的广义实值可测函数族 {fₜ, t∈T}”相关定义',
};
const child = {
  noteId: 'CHILD', type: '定义', parentNote: parent,
  noteTitle: '【定义 >> 测度空间 (Ω, 𝔐, μ) 上的可积函数全体 L¹(μ) 的子集】; 一致可积; uniformly integrable',
  noteURL: 'marginnote4app://note/CHILD',
};
for (const note of [parent, child]) note.title = note.noteTitle;
T.getNoteType = note => note.type;
const label = T.getInlineLinkDisplayTextForField(parent, child, '包含');
const expectedLabel = '𝔐, μ) 上的可积函数全体 L¹(μ) 的子集｜一致可积; uniformly integrable';
equal(label, expectedLabel);
const markdown = T.makeMarkdownInlineNoteLink(label, child.noteURL, { listItem: true });
equal(markdown, `- [${expectedLabel}](marginnote4app://note/CHILD)`);
valid(markdown, 'The complete generated relation link must be valid UTF-16/UTF-8');
equal(markdown.includes('\ufffd'), false);
equal(markdown.includes('𝔐'), true);

for (const [parentTitle, childTitle, expected] of [
  ['“共同前缀文本😀”相关定义', '【定义 >> 共同前缀文本😁】性质', '😁｜性质'],
  ['“共同前缀文本𝒜”相关定义', '【定义 >> 共同前缀文本𝒜】性质', '性质'],
  ['“共同前缀文本”相关定义', '【定义 >> 共同前缀文本的子集】性质', '子集｜性质'],
]) {
  parent.noteTitle = parent.title = parentTitle;
  child.noteTitle = child.title = childTitle;
  const display = T.getInlineLinkDisplayTextForField(parent, child, '包含');
  equal(display, expected);
  valid(T.makeMarkdownInlineNoteLink(display, child.noteURL, { listItem: true }));
}

console.log(`inline-link-unicode-boundary regression: ${checks} checks passed`);
