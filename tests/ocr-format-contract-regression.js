'use strict';

const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('assert');
const fs = require('./support/integration-fs.js');
const path = require('path');
const vm = require('vm');

const repoRoot = path.resolve(__dirname, '..', '..');
const utilsSource = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');
const toolbarSource = fs.readFileSync(
  path.join(repoRoot, 'mntoolbar', 'mntoolbar', 'xdyy_custom_actions_registry.js'),
  'utf8',
);

const methodStart = utilsSource.indexOf('  static getOCRResultFormatViolation');
const methodEnd = utilsSource.indexOf('\n\n  static async OCRDirectlyToClipboard', methodStart);
assert.notStrictEqual(methodStart, -1, 'OCR format validator is missing');
assert.notStrictEqual(methodEnd, -1, 'OCR format validator boundary is missing');
const methodSource = utilsSource.slice(methodStart, methodEnd).replace(/^  static /, '');
const runtime = vm.runInNewContext(`({${methodSource}})`, { String, RegExp });

assert.strictEqual(
  runtime.getOCRResultFormatViolation('设 T 是算子\n且 T ≠ 0', 1),
  '',
  'direct OCR may preserve line breaks when it remains Unicode-only',
);
assert.match(
  runtime.getOCRResultFormatViolation(String.raw`设 $T$ 是算子`, 1),
  /直接 OCR/,
  'direct OCR must reject dollar-delimited Markdown math',
);
assert.match(
  runtime.getOCRResultFormatViolation(String.raw`设 \(T\) 是算子`, 1),
  /直接 OCR/,
  'direct OCR must reject parenthesized inline LaTeX math',
);
for (const formula of [
  String.raw`\bar{ab}`, String.raw`\hat{ab}`, String.raw`\tilde{ab}`,
  String.raw`\overline{ab}`, String.raw`\overline{\hat{ab}c}`,
  'U_σ^J A_{B_n} (1-z)²⁺ᵅ',
]) {
  assert.strictEqual(runtime.getOCRResultFormatViolation(formula, 1), '',
    'necessary grouped accent scope and script fallback must remain usable in direct OCR');
}
for (const formula of [
  String.raw`\frac{a}{b}`, String.raw`\sum_{n=1}^{N}a_n`,
  String.raw`\mathbb{R}`, String.raw`\infty`, String.raw`\[a+b\]`,
]) {
  assert.match(runtime.getOCRResultFormatViolation(formula, 1), /直接 OCR/,
    'allowing grouped accent fallback must not remove the existing direct-mode formula boundary');
}

assert.strictEqual(
  runtime.getOCRResultFormatViolation(String.raw`设 $T\in\mathcal{B}(H)$ 是算子`, 2),
  '',
  'Markdown OCR must allow dollar-delimited inline math',
);
assert.strictEqual(
  runtime.getOCRResultFormatViolation(String.raw`设 \(T\in\mathcal{B}(H)\) 是算子`, 2),
  '',
  'Markdown OCR must allow parenthesized inline math',
);
assert.match(
  runtime.getOCRResultFormatViolation(String.raw`$$T\in\mathcal{B}(H)$$`, 2),
  /单行行内公式/,
  'Markdown OCR must reject display math delimiters',
);
assert.match(
  runtime.getOCRResultFormatViolation(String.raw`\[T\in\mathcal{B}(H)\]`, 2),
  /单行行内公式/,
  'Markdown OCR must reject bracketed display math',
);

assert.match(toolbarSource, /const XDYY_DIRECT_OCR_TIMEOUT_SECONDS = 10/);
assert.match(
  toolbarSource,
  /mode === 1 \? \{ \.\.\._xdyy_directOCRManualOptions\(\) \} : \{ \.\.\._xdyy_ocrManualOptions\(\) \}/,
  'Markdown clipboard OCR must not inherit the direct OCR timeout helper',
);
assert.match(
  toolbarSource,
  /timeoutSeconds: mode === 1[\s\S]*?Number\(options && options\.timeoutSeconds\)/,
  'MNAI translated direct OCR must pass the direct OCR timeout',
);

console.log('OCR format contract regression ok');
