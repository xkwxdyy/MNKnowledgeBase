const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const rootDir = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(rootDir, 'utils.js'), 'utf8');
const end = source.indexOf('\nclass KnowledgeBaseIndexer');
assert.notStrictEqual(end, -1, 'Cannot locate KnowledgeBaseTemplate in utils.js');

const context = {
  console,
  Map,
  Set,
  Array,
  Object,
  String,
  Number,
  Boolean,
  RegExp,
  Date,
  Math,
  MNUtil: {
    log() {},
    showHUD() {},
  },
  KnowledgeBaseUtils: {
    log() {},
    addErrorLog(error) {
      throw error;
    },
  },
  HtmlMarkdownUtils: {
    isHtmlMDComment() {
      return false;
    },
  },
};
context.global = context;
vm.createContext(context);
vm.runInContext(`${source.slice(0, end)}\nthis.KnowledgeBaseTemplate = KnowledgeBaseTemplate;`, context);

const KBT = context.KnowledgeBaseTemplate;
const title = '伴随算子 T* 与 S**；区间 [0,1]；路径 \\root';
const encodedTitle = '伴随算子 T&#42; 与 S&#42;&#42;；区间 &#91;0,1&#93;；路径 \\\\root';
const noteUrl = 'marginnote4app://note/STAR-NOTE';

assert.strictEqual(
  KBT.escapeMarkdownLinkText(title),
  encodedTitle,
  'all ASCII asterisks must be encoded without changing brackets or backslashes',
);
assert.strictEqual(
  KBT.unescapeMarkdownLinkText(encodedTitle),
  title,
  'encoded link display text must round-trip to the original title',
);

const markdownLink = KBT.makeMarkdownInlineNoteLink(title, noteUrl, { listItem: true });
assert.strictEqual(markdownLink, `- [${encodedTitle}](${noteUrl})`);

const parsedLinks = KBT.parseMarkdownLinksFromText(markdownLink, { marginNoteOnly: true });
assert.strictEqual(parsedLinks.length, 1);
assert.strictEqual(parsedLinks[0].displayText, title);
assert.strictEqual(parsedLinks[0].noteId, 'STAR-NOTE');

// Inline math ($...$) backslash preservation & round-trip regressions
const mathNoteUrl = 'marginnote4app://note/00000000-0000-4000-8000-000000000003';
const ordLabel = "$\\operatorname{ord}_c B' \\ge 1$";
assert.strictEqual(
  KBT.escapeMarkdownLinkText(ordLabel),
  ordLabel,
  'LaTeX backslashes inside $...$ must NOT be doubled',
);
assert.strictEqual(
  KBT.makeMarkdownInlineNoteLink(ordLabel, mathNoteUrl),
  `[${ordLabel}](${mathNoteUrl})`,
);
const parsedOrd = KBT.parseMarkdownLinksFromText(
  `任意临界点均满足 [${ordLabel}](${mathNoteUrl})，由此得。`,
  { marginNoteOnly: true },
);
assert.strictEqual(parsedOrd.length, 1);
assert.strictEqual(parsedOrd[0].displayText, ordLabel);
assert.strictEqual(parsedOrd[0].noteId, '00000000-0000-4000-8000-000000000003');

const kerLabel = '$\\ker f$';
assert.strictEqual(
  KBT.replaceMarkdownLinkDisplayText(
    `[旧标题](${mathNoteUrl})`,
    '00000000-0000-4000-8000-000000000003',
    kerLabel,
  ),
  `[${kerLabel}](${mathNoteUrl})`,
);

// Mixed math + non-math backslashes
const mixedLabel = "临界点满足 $\\operatorname{ord}_c B' \\ge 1$；路径 \\root";
const mixedEscaped = "临界点满足 $\\operatorname{ord}_c B' \\ge 1$；路径 \\\\root";
assert.strictEqual(KBT.escapeMarkdownLinkText(mixedLabel), mixedEscaped);
assert.strictEqual(KBT.unescapeMarkdownLinkText(mixedEscaped), mixedLabel);
const parsedMixed = KBT.parseMarkdownLinksFromText(
  KBT.makeMarkdownInlineNoteLink(mixedLabel, mathNoteUrl),
  { marginNoteOnly: true },
);
assert.strictEqual(parsedMixed.length, 1);
assert.strictEqual(parsedMixed[0].displayText, mixedLabel);

// Math with *, [, ], row-break \\, and escaped \$
const matrixAndStar = '$f^* \\in C([0,1])$ 与 $\\begin{smallmatrix}a\\\\b\\end{smallmatrix}$ 与 $a \\$ b$';
const matrixAndStarEscaped = '$f^&#42; \\in C(&#91;0,1&#93;)$ 与 $\\begin{smallmatrix}a\\\\b\\end{smallmatrix}$ 与 $a \\$ b$';
assert.strictEqual(KBT.escapeMarkdownLinkText(matrixAndStar), matrixAndStarEscaped);
assert.strictEqual(KBT.unescapeMarkdownLinkText(matrixAndStarEscaped), matrixAndStar);
const parsedMatrix = KBT.parseMarkdownLinksFromText(
  `[${matrixAndStarEscaped}](${mathNoteUrl})`,
  { marginNoteOnly: true },
);
assert.strictEqual(parsedMatrix.length, 1);
assert.strictEqual(parsedMatrix[0].displayText, matrixAndStar);

// Unclosed $ falls back to plain text escaping
const unclosedDollar = '价格 $5 与 \\root';
const unclosedDollarEscaped = '价格 $5 与 \\\\root';
assert.strictEqual(KBT.escapeMarkdownLinkText(unclosedDollar), unclosedDollarEscaped);
assert.strictEqual(KBT.unescapeMarkdownLinkText(unclosedDollarEscaped), unclosedDollar);
const parsedUnclosed = KBT.parseMarkdownLinksFromText(
  `[${unclosedDollarEscaped}](${mathNoteUrl})`,
  { marginNoteOnly: true },
);
assert.strictEqual(parsedUnclosed.length, 1);
assert.strictEqual(parsedUnclosed[0].displayText, unclosedDollar);

// findMarkdownLinkClosingBracket handles math backslashes, unclosed $, and legacy \]
for (const sample of [
  `[$\\ker f$](${mathNoteUrl})`,
  `[$\\|x\\|$](${mathNoteUrl})`,
  `[价格 $5](${mathNoteUrl})`,
  `[旧 \\] 链](${mathNoteUrl})`,
]) {
  assert.strictEqual(
    KBT.findMarkdownLinkClosingBracket(sample, 1),
    sample.indexOf(`](${mathNoteUrl})`),
    `closing bracket index mismatch for ${sample}`,
  );
}

const webControllerSource = fs.readFileSync(
  path.join(rootDir, 'knowledgebaseWebController.js'),
  'utf8',
);
assert(
  webControllerSource.includes('.replace(/\\*/g, "&#42;")'),
  'WebController fallback must use the same asterisk entity encoding',
);

const commentManagerSource = fs.readFileSync(
  path.join(rootDir, 'scripts', 'comment-manager', 'actions-merge.js'),
  'utf8',
);
assert(
  commentManagerSource.includes(".replace(/\\*/g, '&#42;')"),
  'comment-manager link generation must use the same asterisk entity encoding',
);

console.log('markdown link escaping regression ok');
