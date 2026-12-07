'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');
const fixed = require(resolveRuntimePath('KnowledgeBaseOCRPostprocess.js'));
let fixedMath = true;
const context = vm.createContext({
  KnowledgeBaseOCRPostprocess: { ...fixed, enabled: () => fixedMath },
});
vm.runInContext(
  source.slice(source.indexOf('const kbOCRConfig = {'), source.indexOf('\nclass KnowledgeBaseTemplate')) + '\n' +
  source.slice(source.indexOf('class KnowledgeBaseNetwork'), source.indexOf('\nclass KnowledgeBaseConfig')) + '\n' +
  'this.Network = KnowledgeBaseNetwork;', context,
);
const { Network } = context;
const cases = [
  ['证明 (1)⇒(2): 若 A 有界，则结论成立。', '证明 (1)⇒(2): 若 A 有界, 则结论成立'],
  ['# **证明** (1)⇒(2): **设** A* 与 A_{B_{n}} 有界。', '证明 (1)⇒(2): 设 A* 与 A_{B_{n}} 有界'],
  ['充分性计数 (命题 1.9 与命题 1.10): 分别算出这两种特殊配置下的 q(B), 再配合一般下界 q(B)≥2 (推论 4.22) 闭合分类',
   '充分性计数: 分别算出这两种特殊配置下的 q(B), 再配合一般下界 q(B)≥2 闭合分类'],
  ['定理 1.7（素数阶分类；T-01）．设 p≥5 为素数，B 为 p 阶有限 Blaschke 积。',
   '设 p≥5 为素数, B 为 p 阶有限 Blaschke 积'],
  ['命题 1.9（唯一临界点；T-03）．设 n≥2，B 为 n 阶有限 Blaschke 积。若 B 恰有一个临界点，则 q(B)=n。',
   '设 n≥2, B 为 n 阶有限 Blaschke 积. 若 B 恰有一个临界点, 则 q(B)=n'],
  ['引理 2.3（正算子的强极限仍为正）．若 Aₙ≥0 且 Aₙ→A（SOT），则 A≥0。', '若 Aₙ≥0 且 Aₙ→A (SOT), 则 A≥0'],
  ['设 p≥5 为素数，B 为 p 阶有限 Blaschke 积，（素数阶分类；T-01）。', '设 p≥5 为素数, B 为 p 阶有限 Blaschke 积'],
  ['设 p≥5 为素数，B 为 p 阶有限 Blaschke 积；素数阶分类；T-01', '设 p≥5 为素数, B 为 p 阶有限 Blaschke 积'],
  ['若 Aₙ≥0 且 Aₙ→A（SOT），则 A≥0；正算子的强极限仍为正。', '若 Aₙ≥0 且 Aₙ→A (SOT), 则 A≥0'],
  ['根据命题 2.3，算子 T 是紧算子。', '算子 T 是紧算子'],
  ['紧性判据（见命题 2.3；仅适用于有限维情形）：有界集的闭包是紧集。', '紧性判据 (仅适用于有限维情形): 有界集的闭包是紧集'],
  ['下界估计（推论 4.22，文献 [1]）：q(B)≥2。', '下界估计 (文献 [1]): q(B)≥2'],
  ['分别讨论两种配置（Proposition 1.9 and Lemma 1.10）。', '分别讨论两种配置'],
  ['结论成立，见定理 A.1。', '结论成立'],
  ['相关背景参见 [1]、[2] 和 [5, p. 15, Proposition]。', '相关背景参见 [1], [2] 和 [5, p. 15, Proposition]'],
  ['取单位圆盘（半径为 1），令 q(B)=(p+1)/2。', '取单位圆盘 (半径为 1), 令 q(B)=(p+1)/2'],
  ['设 x=1.25，且 x∈(0,2)，则 f(x)≥0。', '设 x=1.25, 且 x∈(0,2), 则 f(x)≥0'],
  ['设 f: X→Y，且 f（x）=x。', '设 f: X→Y, 且 f(x)=x'],
  ['称为“紧性”，参见 [1]。', '称为"紧性", 参见 [1]'],
  ['若 A≥0，则 A 的极限仍为正，且极限属于闭锥。', '若 A≥0, 则 A 的极限仍为正, 且极限属于闭锥'],
  ['定理 2.1（n≥2）若 n≥2，则 q(B)≥2。', '(n≥2) 若 n≥2, 则 q(B)≥2'],
  ['定理 1.7（素数阶分类；T-01；文献 [1]）．设 p≥5 为素数。', '(文献 [1]) 设 p≥5 为素数'],
  ['设 p≥5 为素数，（素数阶分类；T-01；文献 [1]）。', '设 p≥5 为素数, (文献 [1])'],
  ['设 p≥5 为素数，（素数阶分类；T-01；仅适用于有限维情形）。', '设 p≥5 为素数, (仅适用于有限维情形)'],
  ['设 T 有界，则 f(T-01)≥0。', '设 T 有界, 则 f(T-01)≥0'],
  ['取有序对 (a,)，则结论成立。', '取有序对 (a,), 则结论成立'],
  ['取 x∈[0,1)，则 f(x)≥0。', '取 x∈[0,1), 则 f(x)≥0'],
  ['结论成立（命题 1.9、1.10 及 1.11）。', '结论成立'],
  ['结论成立（推论 2.1-2.3）。', '结论成立'],
  ['结论成立（定理 (A.1)）。', '结论成立'],
  ['Every closed operator is bounded (Closed graph theorem).', 'Every closed operator is bounded'],
  ['若 T 紧，则 T 有界，（紧性判据）。', '若 T 紧, 则 T 有界'],
  ['定理 1.7（素数阶分类；T-01；文献 [1, 2]）．设 p≥5 为素数。', '(文献 [1, 2]) 设 p≥5 为素数'],
  ['设 p≥5，则 q(B)=2；T-01。', '设 p≥5, 则 q(B)=2'],
  ['设 T 有界（n≥2；T-01），则结论成立。', '设 T 有界 (n≥2), 则结论成立'],
  ['取 x=.5，且 x₁,...,xₙ≥0。', '取 x=.5, 且 x₁, ..., xₙ≥0'],
  ['Theorem 2.1 (Closed graph theorem): Every closed operator is bounded.', 'Every closed operator is bounded'],
  ['定理 2.1（f(x) 的紧性判据；T-02）若 f(x)≥0，则结论成立。', '若 f(x)≥0, 则结论成立'],
  ['定理（紧性判据）若 T 紧，则 T 有界。', '若 T 紧, 则 T 有界'],
];
for (const enabled of [true, false]) {
  fixedMath = enabled;
  for (const [input, expected] of cases) {
    const actual = Network.postProcessOCRResult(input, { normalizeTitlePunctuation: true });
    assert.equal(actual, expected, `fixed=${enabled}: ${input}`);
    assert.equal(Network.postProcessOCRResult(actual, { normalizeTitlePunctuation: true }), expected, 'cleanup must be idempotent: ' + input);
  }
}
for (const prefix of ['定理 2.1', '定理（A.1）', '引理 ① ② ③', '2.1 定理', '(2.1) 定理', '（2.1）定理', 'Theorem 2.1', 'A.1 Theorem', '(2.1) Corollary.']) {
  for (const label of ['（紧性判据）', '(Compactness criterion)', '（f(x) 的紧性判据；T-01）']) {
    assert.equal(Network.postProcessOCRResult(`${prefix} ${label}. 若 T 紧，则 T 有界。`, { normalizeTitlePunctuation: true }), '若 T 紧, 则 T 有界', 'heading layout: ' + prefix + label);
  }
}
fixedMath = true;
for (const value of [
  '$f(x,y)=x+y$', '$A=\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}$',
  '$f^{(k)}(x)$', '$x_{i,j}$', String.raw`\text{设 $x$ 有界}`, '$f（x）$', 'Ũ_{σ,act}⁽ᵃ⁾', 'f⁽ᵏ⁾(x)', 'q(B)', '[1]', '"紧性"',
]) assert.equal(Network.postProcessOCRResult(value, { normalizeTitlePunctuation: true }), value, 'formula/citation/closing delimiters must survive: ' + value);
assert.equal(Network.postProcessOCRResult('正文; 别名', { normalizeTitlePunctuation: true, preserveTitleLinkSeparator: true }), '正文; 别名', 'explicit caller-supplied title variants must remain supported');
context.KnowledgeBaseTemplate = { types: { '命题': { colorIndex: 2 } } };
const titleOptions = Network.buildOCRPostProcessOptions({ colorIndex: 2 });
assert.equal(titleOptions.disableTheoremHeadingCleanup, false);
assert.equal(titleOptions.normalizeTitlePunctuation, true, 'shared options must also normalize direct-to-clipboard OCR');
assert.equal(Network.postProcessOCRResult('定理 2.1（紧性判据）。若 T 紧，则 T 有界。', titleOptions), '若 T 紧, 则 T 有界');
assert.equal(Network.buildOCRPostProcessOptions({ colorIndex: 9 }).disableTheoremHeadingCleanup, true, 'existing card-type heading policy must remain intact');
assert.equal(Network.buildOCRPostProcessOptions({ colorIndex: 9 }, { forceTheoremHeadingCleanup: true }).disableTheoremHeadingCleanup, false, 'quick reading must retain its explicit heading override');
for (const prompt of [Network.OCRDirectlyPrompt, Network.OCRDirectlyNoTransPrompt, Network.OCRToMarkdownPrompt, Network.OCRToMarkdownNoTransPrompt]) {
  assert.match(prompt, /编号引用/);
  assert.match(prompt, /定位标签/);
  assert.match(prompt, /西文标点/);
  assert.doesNotMatch(prompt, /保留括号中的定理名称|则 A≥0; 正算子的强极限仍为正/);
}
console.log(`OCR title cleanup passed: ${cases.length * 2} mode/case combinations, idempotence, math/citation boundaries and prompts`);
