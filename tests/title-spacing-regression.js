const { resolveRuntimePath } = require('./support/runtime-paths.js');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const source = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');
const end = source.indexOf('\nclass KnowledgeBaseIndexer');
assert.notStrictEqual(end, -1, 'Cannot locate KnowledgeBaseTemplate in utils.js');

let panguCallCount = 0;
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
  Pangu: {
    spacing(text) {
      panguCallCount += 1;
      return String(text)
        .replace(/([\u3400-\u9fff])([A-Za-z0-9])/g, '$1 $2')
        .replace(/([A-Za-z0-9])([\u3400-\u9fff])/g, '$1 $2');
    },
  },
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
  KnowledgeBaseIndexer: {
    addToIncrementalIndex() {},
    cleanHighlightMarkers(text) {
      return String(text || '');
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

assert.strictEqual(
  KBT.normalizeTitleSpaces('算子A  +  B = C ⊗ D × E · F'),
  '算子 A+B=C⊗D×E·F',
  'title normalization must keep Pangu CJK spacing while compacting common math operators',
);
assert.strictEqual(panguCallCount, 1, 'the canonical title normalizer must invoke Pangu exactly once');

assert.strictEqual(
  KBT.normalizeTitleSpaces('sin (x) + cos （y）'),
  'sin (x)+cos （y）',
  'title normalization must preserve existing function spaces while compacting math operators',
);

assert.strictEqual(
  KBT.normalizeTitleSpaces('条件* 说明，A * B × C'),
  '条件* 说明，A * B×C',
  'ASCII asterisks are not multiplication operators and must preserve surrounding spaces',
);

assert.strictEqual(
  KBT.normalizeTitleSpaces('|x| 后文'),
  '|x| 后文',
  'an absolute-value delimiter must preserve the following word boundary',
);

assert.strictEqual(
  KBT.normalizeTitleSpaces('A | B'),
  'A | B',
  'ASCII vertical bars are delimiters and must preserve surrounding spaces',
);

assert.strictEqual(
  KBT.normalizeTitleSpaces('【命题 >> 空间A + B】C > D'),
  '【命题 >> 空间 A+B】C>D',
  'math operator compaction must preserve spaces around the title-prefix >> separator',
);

KBT.getNoteType = () => '作者';
KBT.noteTypeCache = new Map();
const madeNote = {
  title: '空间A + B = C',
};
KBT.changeTitle(madeNote);
assert.strictEqual(
  madeNote.title,
  '空间 A+B=C',
  'make-card title processing must use the canonical title normalizer',
);

context.MNNote = {
  clone() {
    return { noteTitle: '' };
  },
};
KBT.types = {
  归类: {
    templateNoteId: 'CLASSIFICATION-TEMPLATE',
  },
};
KBT.linkParentNote = () => {};
const parentNote = {
  addChild() {},
};
const createdNote = KBT.createClassificationNoteAsChildNote(
  parentNote,
  '空间A + B = C ⊗ D',
  '命题',
);
assert.strictEqual(
  createdNote.noteTitle,
  '“空间 A+B=C⊗D”相关命题',
  'AddTemplate-created classification titles must use the same canonical spacing as make-card',
);

const parentClassification = {
  title: '“空间 A+B”相关命题',
  type: '归类',
};
createdNote.title = createdNote.noteTitle;
createdNote.type = '归类';
KBT.getNoteType = note => note.type;
assert.strictEqual(
  KBT.getRelativeClassificationContentDisplayText(parentClassification, createdNote),
  '=C⊗D',
  'consistent AddTemplate spacing must preserve incremental-title truncation for inline links',
);

const vonNeumannBase = 'Tₐ=Σᵢ₌₁ⁿaᵢSᵢ ｜T_c=Σᵢ₌₁ⁿ cᵢSᵢ, cᵢ=|aᵢ| ｜① aᵢ≠0 ② |aᵢ|≠|aⱼ|, ∀i≠j)｜T_c 生成的单位 von Neumann 代数 𝒲*(T_c)';
const vonNeumannParent = {
  title: `“${vonNeumannBase}”相关命题`,
  type: '归类',
};
const vonNeumannChild = {
  title: `“${vonNeumannBase} 的基本性质”相关命题`,
  type: '归类',
};
assert.strictEqual(
  KBT.getRelativeClassificationContentDisplayText(vonNeumannParent, vonNeumannChild),
  '基本性质',
  'a connector after whitespace must not force the inline title back to the nearest hierarchy segment',
);

const mathContinuationParent = {
  title: '“B 关于 {V_s} 的终衍分支 Ω⊂B^-1(V_s0)｜∂V_s”相关命题',
  type: '归类',
};
const mathContinuationChild = {
  title: '“B 关于 {V_s} 的终衍分支 Ω⊂B^-1(V_s0)｜∂V_s (s0<s<1) 的基本性质”相关命题',
  type: '归类',
};
assert.strictEqual(
  KBT.getRelativeClassificationContentDisplayText(mathContinuationParent, mathContinuationChild),
  '∂V_s (s0<s<1) 的基本性质',
  'a mathematical continuation must retain the nearest hierarchy segment for context',
);

const changeTitleStart = source.indexOf('static changeTitle(');
const changeTitleEnd = source.indexOf('\n  static getDiagnosticNoteBrief', changeTitleStart);
assert.doesNotMatch(
  source.slice(changeTitleStart, changeTitleEnd),
  /Pangu\.spacing/,
  'changeTitle must not maintain a second, divergent Pangu spacing path',
);

// Exercise the production Pangu rules; the lightweight mock above cannot detect bracket insertion.
const panguStart = source.indexOf('const CJK =');
const panguEnd = source.indexOf('\nclass KnowledgeBaseClassUtils', panguStart);
assert(panguStart >= 0 && panguEnd > panguStart, 'Cannot locate production Pangu');
vm.runInContext(source.slice(panguStart, panguEnd) + '\nthis.actualPangu = Pangu;', context);
context.Pangu = context.actualPangu;
for (const title of [
  'cyc(σ)', 'customFunction(x)', 'sin(x)', 'f(x)', 'C[a]', 'family{x}',
  '(x)cyc', '[x]customFunction', '{x}family', 'σ(x)',
  'cyc (σ)', 'sin (x)', 'f (x)', 'customFunction （x）',
]) {
  assert.strictEqual(context.actualPangu.spacing(title), title, 'Pangu must preserve letter/bracket spacing: ' + title);
  assert.strictEqual(KBT.normalizeTitleSpaces(title), title, 'make-card titles must preserve letter/bracket spacing: ' + title);
}
assert.strictEqual(context.actualPangu.spacing('2(x)'), '2 (x)', 'numeric bracket spacing remains unchanged');
assert.strictEqual(context.actualPangu.spacing('(x)2'), '(x) 2', 'numeric bracket spacing remains unchanged');
assert.strictEqual(context.actualPangu.spacing('条件(x)成立'), '条件 (x) 成立', 'CJK bracket spacing remains unchanged');
assert.strictEqual(context.actualPangu.spacing('{ x }'), '{x}', 'ordinary set padding remains removable');
assert.strictEqual(context.actualPangu.spacing('{ { { x } } }'), '{ { {x} } }', 'padding between matching braces prevents title-link syntax');
for (const [title, expected] of [
  ['⟨·, ·⟩', '⟨·, ·⟩'],
  ['⟨·,·⟩', '⟨·, ·⟩'],
  ['⟨x, ·⟩', '⟨x, ·⟩'],
  ['f(·, ·, z)', 'f(·, ·, z)'],
  ['⟨x, a · b⟩', '⟨x, a·b⟩'],
]) {
  assert.strictEqual(KBT.normalizeTitleSpaces(title), expected, 'dot spacing must follow its role: ' + title);
  assert.strictEqual(KBT.normalizeTitleSpaces(expected), expected, 'dot spacing must be stable: ' + expected);
}
madeNote.title = 'cyc(σ)';
KBT.getNoteType = () => '作者';
KBT.changeTitle(madeNote);
assert.strictEqual(madeNote.title, 'cyc(σ)', 'the actual make-card title path must preserve cyc(σ)');

// Repeated proposition-prefix reconstruction must use the same production bracket rules.
KBT.getNoteType = note => note.type;
KBT.getReadingClassificationParentNote = () => null;
KBT.getFirstClassificationParentNote = note => note.parentNote;

const innerProductParent = {
  noteId: 'INNER-PRODUCT-PARENT',
  type: '归类',
  title: '“复内积空间 H 上复内积 ⟨·, ·⟩ 的基本性质”相关命题',
  comments: [{ type: 'HtmlComment', text: '包含' }],
  replaceWithMarkdownComment(text, index) {
    this.comments[index] = { type: 'markdownComment', text };
  },
};
const innerProductChild = {
  noteId: 'INNER-PRODUCT-CHILD',
  noteURL: 'marginnote4app://note/INNER-PRODUCT-CHILD',
  type: '命题',
  title: '共轭对称性',
  parentNote: innerProductParent,
};
innerProductParent.comments.push({
  type: 'markdownComment',
  text: `- [·⟩ 的基本性质｜共轭对称性](${innerProductChild.noteURL})`,
});
KBT.changeTitle(innerProductChild);
const innerProductPrefix = '复内积空间 H 上复内积 ⟨·, ·⟩ 的基本性质';
assert.strictEqual(innerProductChild.title, `【命题 >> ${innerProductPrefix}】共轭对称性`);
assert.strictEqual(
  innerProductParent.comments[1].text,
  `- [共轭对称性](${innerProductChild.noteURL})`,
  'making a child card must repair a previously truncated contain link',
);
const repairedInnerProductLink = innerProductParent.comments[1];
KBT.changeTitle(innerProductChild);
assert.strictEqual(innerProductParent.comments.length, 2);
assert.strictEqual(innerProductParent.comments[1], repairedInnerProductLink, 'repeated make must not rewrite the correct link');

innerProductChild.title = `【命题 >> ${innerProductPrefix.replace(', ·', ',·')}｜额外条件】共轭对称性`;
KBT.changeTitle(innerProductChild);
assert.strictEqual(innerProductChild.title, `【命题 >> ${innerProductPrefix}｜额外条件】共轭对称性`);
assert.strictEqual(innerProductParent.comments.length, 2);
assert.strictEqual(innerProductParent.comments[1].text, `- [额外条件｜共轭对称性](${innerProductChild.noteURL})`);

KBT.syncClassificationContainInlineLinksForNote = () => {};
const borelPrefix = '广义实数系 ℝ̄ 上的广义 Borel σ 代数 ℬ(ℝ̄)=σ(ℬ∪{±∞}) 的生成集';
const borelParent = { type: '归类', title: `“${borelPrefix}”相关命题` };
for (const [body, expectedNestedSets] of [
  ['在 ℝ̄ 中, 下列各族分别生成 ℬ(ℝ̄)：① {(a, +∞]: a∈ℝ}∪{ {-∞} } ② {[a, +∞]: a∈ℝ}∪{ {-∞} } ③ {(-∞, b): b∈ℝ}∪{ {+∞} } ④ {(-∞, b]: b∈ℝ}∪{ {+∞} }', ['{ {-∞} }', '{ {-∞} }', '{ {+∞} }', '{ {+∞} }']],
  ['在 ℝ̄ 上令 𝒥={[-∞, x): x∈ℝ}, 则 σ(𝒥)=ℬ(ℝ̄)=σ(ℬ(ℝ)∪{ {-∞}, {+∞} })', ['{ {-∞}, {+∞} }']],
]) {
  const child = {
    type: '命题',
    title: `【命题 >> 旧归类】${body}`,
    get noteTitle() { return this.title; },
    set noteTitle(title) { this.title = title; },
    parentNote: borelParent,
  };
  for (let pass = 0; pass < 2; pass++) {
    KBT.changeTitle(child, true);
    assert(child.title.startsWith(`【命题 >> ${borelPrefix}】`), 'forced prefix update must use the current classification');
    assert.doesNotMatch(child.title, /\{\{|\}\}/, 'forced prefix update must not introduce title-link delimiters');
    for (const nestedSet of new Set(expectedNestedSets)) {
      assert.strictEqual(
        child.title.split(nestedSet).length - 1,
        expectedNestedSets.filter(value => value === nestedSet).length,
        'forced prefix update must preserve the nested-set notation',
      );
    }
  }
}
const compactAGLContext = 'ℤₚ 上的非恒等仿射置换 σ: x↦x+b∈AGL(1, p) (b≠0) 的基本性质';
for (const forced of [false, true]) {
  for (const parentSpaced of [false, true]) {
    const expectedContext = parentSpaced ? compactAGLContext.replace('AGL(', 'AGL (') : compactAGLContext;
    const parent = { type: '归类', title: `“${expectedContext}”相关命题` };
    // Existing letter/bracket spacing is input, and must not be rewritten by ordinary make.
    const child = { type: '命题', title: `【命题 >> ${expectedContext}】σ 是一个完整的 p-循环`, parentNote: parent };
    for (let pass = 0; pass < 3; pass++) {
      KBT.changeTitle(parent);
      KBT.changeTitle(child, forced);
      assert.strictEqual(parent.title, `“${expectedContext}”相关命题`, 'classification bracket spacing must stay unchanged');
      assert.strictEqual(child.title, `【命题 >> ${expectedContext}】σ 是一个完整的 p-循环`, 'repeated proposition make must preserve chosen bracket spacing');
    }
  }
}

const preservedParent = { type: '归类', title: `“${compactAGLContext}”相关命题` };
const preserved = { type: '命题', title: `【命题 >> ${compactAGLContext.replace('AGL(1, p)', 'AGL(1,p)')}｜额外条件 b=1】结论`, parentNote: preservedParent };
KBT.changeTitle(preserved);
assert(preserved.title.includes('｜额外条件 b=1】'), 'formatting-only prefix differences must preserve extra conditions');
for (const [oldCall, parentCall] of [['AGL (1,p)', 'AGL(1, p)'], ['AGL(1,p)', 'AGL (1, p)']]) {
  const parent = { type: '归类', title: `“${compactAGLContext.replace('AGL(1, p)', parentCall)}”相关命题` };
  const child = { type: '命题', title: `【命题 >> ${compactAGLContext.replace('AGL(1, p)', oldCall)}｜额外条件 b=1】结论`, parentNote: parent };
  KBT.changeTitle(child);
  assert(child.title.includes('｜额外条件 b=1】'), 'legacy bracket-space differences must preserve additional conditions');
  assert(child.title.includes(oldCall.replace('1,p', '1, p')), 'comparison must not overwrite the chosen bracket spacing');
}
const oldTitle = preserved.title;
KBT.changeTitle(preserved);
assert.strictEqual(preserved.title, oldTitle, 'preserved context must remain stable across repeated make');
preserved.parentNote = { type: '归类', title: '“另一种结构”相关命题' };
KBT.changeTitle(preserved);
assert.strictEqual(preserved.title, '【命题 >> 另一种结构】结论', 'a genuine classification change must still replace the old prefix');

const stableExamples = ['中 文 字', '中  文 字', 'f( x ) g( y )', 'f( ( x ) )', '【命题 >> 中 文 字｜AGL(1,p)】f( x ) g( y )'];
const tokens = ['中', '文', 'A', 'b', '1', '2', '(', ')', '[', ']', '+', ',', ';', 'σ', ' ', '  ', '\t', '\u00a0'];
for (const x of tokens) for (const y of tokens) for (const z of ['中', 'A', '(x)', ' 文 字']) stableExamples.push(x + y + z);
for (const title of stableExamples) {
  const once = KBT.normalizeTitleSpaces(title);
  assert.strictEqual(KBT.normalizeTitleSpaces(once), once, 'spacing must be idempotent: ' + JSON.stringify(title));
}
assert.strictEqual(KBT.normalizeTitleSpaces('f( ( x ) )'), 'f((x))', 'nested bracket padding must be cleaned in one pass');

const networkStart = source.indexOf('class KnowledgeBaseNetwork');
const networkEnd = source.indexOf('\nclass KnowledgeBaseConfig', networkStart);
vm.runInContext(source.slice(networkStart, networkEnd) + '\nthis.Network = KnowledgeBaseNetwork;', context);
for (const title of ['AGL(1,p)', 'AGL (1,p)', 'cyc(σ)', 'customFunction(x)', 'sin (x)']) {
  assert.strictEqual(context.Network.normalizeOCRTitlePrefixNumberSpacing(title), title, 'OCR number spacing must preserve letter/bracket input');
}
for (const title of ['①②③', 'x①②③y', '【命题 >> AGL(1,p)】①②③x']) {
  const once = context.Network.normalizeOCRTitlePrefixNumberSpacing(title);
  assert.strictEqual(context.Network.normalizeOCRTitlePrefixNumberSpacing(once), once, 'OCR number spacing must be idempotent');
}
assert.strictEqual(context.Network.normalizeOCRTitlePrefixNumberSpacing('①②③'), '① ② ③', 'all adjacent circled numbers must be separated in one pass');

console.log('title spacing regression ok');
