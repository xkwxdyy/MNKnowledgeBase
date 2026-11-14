'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = process.env.MNKB_TEST_ROOT || path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'utils.js'), 'utf8');
let fixed = false;
const copied = [], hud = [];
const context = vm.createContext({
  KnowledgeBaseConfig: { config: { excerptOCRModel: 'fixture' }, getConfig: () => fixed },
  KnowledgeBaseUtils: { log() {}, addErrorLog(error) { throw error; } },
  MNUtil: { getCurrentSelection: () => ({ image: 'fixture-image' }), copy: text => copied.push(text), showHUD: text => hud.push(text), stopHUD: async () => {} },
  MNNote: { getFocusNote: () => null },
});
vm.runInContext(fs.readFileSync(path.join(root, 'KnowledgeBaseOCRPostprocess.js'), 'utf8') + '\n' +
  source.slice(source.indexOf('const kbOCRConfig = {'), source.indexOf('\nclass KnowledgeBaseTemplate')) + '\n' +
  source.slice(source.indexOf('class KnowledgeBaseNetwork'), source.indexOf('\nclass KnowledgeBaseConfig')) + '\nthis.N = KnowledgeBaseNetwork;', context);
const N = context.N, formatter = context.KnowledgeBaseOCRPostprocess;
const normalize = text => formatter.normalizeScripts(text, N.normalizeQuickReadingScript.bind(N));
const options = { disableTheoremHeadingCleanup: true, normalizeTitlePunctuation: true };

const cases = [
  ['ℤ_p^x ℤ_{p}^{x}', 'ℤₚˣ ℤₚˣ'],
  ['ℤ _ p ^ x', 'ℤₚˣ'],
  ['M_B M_{B} MB M_B^2', 'M_B M_{B} MB M_B²'],
  ['M_H M_K M_b M_β', 'M_H M_K M_b Mᵦ'],
  ['x^T x^J x^{AB} x^α a_β a_γ a_ρ a_φ a_χ', 'xᵀ xᴶ xᴬᴮ xᵅ aᵦ aᵧ aᵨ aᵩ aᵪ'],
  ['x^C x^{AC} x^q x_{q} x_{n≠0}', 'x^C x^{AC} x^q x_{q} x_{n≠0}'],
  ['x_{i_j} x_i_j x_i _j x_{i}_j x^{m_j}', 'x_{i_j} x_i_j x_i _j x_{i}_j x^{m_j}'],
  ['x_12 x^mn P_inv x_n² x_nˣ', 'x_12 x^mn P_inv x_n² x_nˣ'],
  ['x_{n^2', 'x_{n^2'],
  ['x_i_? x_i^ x_{i}_', 'x_i_? x_i^ x_{i}_'],
  ['Ũ_p^2 ə_i a_ə 𝕫_p^x', 'Ũₚ² əᵢ aₔ 𝕫ₚˣ'],
  ['_{i_j} ^{2}', '_{i_j} ^{2}'],
  [String.raw`x\_p x\^2 x_{p\}x}`, String.raw`x\_p x\^2 x_{p\}x}`],
  ['`a_p` ``x^2``', '`a_p` ``x^2``'],
  ['https://example.test/a_p?q=x^2', 'https://example.test/a_p?q=x^2'],
];
for (const enabled of [false, true]) {
  fixed = enabled;
  for (const quickReadingPlainText of [false, true]) for (const [input, expected] of cases) {
    const opts = { ...options, quickReadingPlainText };
    const actual = N.postProcessOCRResult(input, opts);
    assert.equal(actual, expected, `fixed=${enabled}, quick=${quickReadingPlainText}: ${input}`);
    assert.equal(N.postProcessOCRResult(actual, opts), expected, 'formatting must be idempotent: ' + input);
  }
}
for (const input of [String.raw`\text{file_p}`, String.raw`\text{a_{b} x^2}`, '$M_B$', '$$ℤ_p^x$$', String.raw`\(ℤ_p^x\)`, String.raw`\[M_B\]`, '$unclosed x_p']) {
  assert.equal(normalize(input), input, 'formula and text literals must retain their contents: ' + input);
}
fixed = false;
assert.equal(N.postProcessOCRResult(String.raw`\text{file_p} a_p`, { ...options, quickReadingPlainText: true }), 'file_p aₚ');
assert.equal(N.normalizeQuickReadingPlainOCRResult(String.raw`\bar{ab} x_{i_j} M_{B} x^{q}`), String.raw`\bar{ab} x_{i_j} M_{B} x^{q}`);
assert.equal(N.normalizeQuickReadingPlainOCRResult(String.raw`\bar{x} x_\theta`), 'x̄ x_θ');
assert.equal(N.postProcessOCRResult(String.raw`\(M_B\) $ℤ_p^x$`, { ...options, normalizeMarkdownTitle: true }), '$M_B$ $ℤ_p^x$');
const sentinelText = '\uE1000\uE101 `a_p` $M_B$ https://example.test/x_p ℤ_p^x';
assert.equal(normalize(sentinelText), sentinelText.replace('ℤ_p^x', 'ℤₚˣ'), 'literal placeholders must not collide with input');
const allUpper = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
for (const letter of allUpper) {
  assert.equal(normalize('M_' + letter), 'M_' + letter, 'uppercase subscripts must never be replaced with lowercase or Greek glyphs');
  assert.equal(normalize('M_{' + letter + '}'), 'M_{' + letter + '}');
}
for (const base of ['x', 'ℤ', '𝕫', 'Ũ']) for (const index of ['p', 'i_j', 'B', '{n+1}', '{B}', '{i_j}', '12', 'n²']) {
  for (const power of ['x', 'T', 'q', '{AB}', '{m_j}']) {
    const input = base + '_' + index + '^' + power;
    const once = normalize(input);
    assert.equal(normalize(once), once, 'mixed scopes must remain stable: ' + input);
  }
}
for (const prompt of [N.OCRCorrectionRules, N.OCRScriptFallbackRules, N.OCRDirectlyPrompt, N.OCRDirectlyNoTransPrompt, N.OCRToMarkdownPrompt, N.OCRToMarkdownNoTransPrompt, formatter.visionPrompt, formatter.recognitionPrompt('', 1), formatter.requestBody([], '', { mode: 1 }).messages[0].content]) {
  assert.match(prompt, /M_B/);
  assert.match(prompt, /MB/);
  assert.match(prompt, /原图/);
}

(async () => {
  const draft = 'M_B ℤ_p^x';
  N.OCR = async () => draft;
  assert.equal(await N.OCRDirectlyToClipboard({ mode: 1 }), 'M_B ℤₚˣ');
  N.OCR = async () => String.raw`\(M_B\)`;
  assert.equal(await N.OCRDirectlyToClipboard({ mode: 2 }), '$M_B$');
  assert.deepEqual(copied, ['M_B ℤₚˣ', '$M_B$']);
  assert.deepEqual(hud, [], 'successful OCR must remain silent');
  console.log('OCR script scope: entry modes, unsupported uppercase indices, literals, nested scopes, prompts and clipboard passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
