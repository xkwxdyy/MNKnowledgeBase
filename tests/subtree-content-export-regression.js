const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('assert');
const fs = require('./support/integration-fs.js');
const path = require('path');

const addonRoot = path.join(__dirname, '..');
const repoRoot = path.join(addonRoot, '..');
const mainSource = fs.readFileSync(resolveRuntimePath('main.js', addonRoot), 'utf8');
const actionSource = fs.readFileSync(
  path.join(repoRoot, 'mntoolbar', 'mntoolbar', 'xdyy_custom_actions_registry.js'),
  'utf8',
);
const menuSource = fs.readFileSync(
  path.join(repoRoot, 'mntoolbar', 'mntoolbar', 'xdyy_menu_registry.js'),
  'utf8',
);

const vm = require('node:vm');
const helpers = mainSource.slice(
  mainSource.indexOf('  const SUBTREE_EXPORT_SCHEMA'),
  mainSource.indexOf('  MNKnowledgeBaseClass.prototype.buildSubtreeExportPayload ='),
);
const context = vm.createContext({});
vm.runInContext(helpers, context);

const oneImage = `data:image/jpeg;base64,${'A'.repeat(160)}`;
const warnings = [];
const budget = { usedMediaChars: 0, includedMediaCount: 0 };
const bounded = context.subtreeExportApplyMediaBudget(
  `[image](${oneImage})`,
  budget,
  warnings,
);
assert.ok(bounded.includes(oneImage), 'media within budget should remain embedded');
assert.strictEqual(warnings.length, 0);
assert.strictEqual(budget.includedMediaCount, 1);

const rawBase64 = 'C'.repeat(160);
const rawWarnings = [];
const rawBudget = { usedMediaChars: 0, includedMediaCount: 0 };
const normalizedRaw = context.subtreeExportApplyMediaBudget(
  `[image](${rawBase64})`,
  rawBudget,
  rawWarnings,
);
assert.match(normalizedRaw, /data:image\/jpeg;base64,/);
assert.strictEqual(rawWarnings.length, 0);
assert.strictEqual(rawBudget.includedMediaCount, 1);

const oversized = `data:image/jpeg;base64,${'B'.repeat(4 * 1024 * 1024)}`;
const oversizedWarnings = [];
const oversizedResult = context.subtreeExportApplyMediaBudget(
  `[image](${oversized})`,
  { usedMediaChars: 0, includedMediaCount: 0 },
  oversizedWarnings,
);
assert.match(oversizedResult, /图片已省略/);
assert.strictEqual(oversizedWarnings.length, 1);

assert.match(mainSource, /mnknowledgebase\.subtree-export\.v1/);
assert.match(mainSource, /exportSubtreeContext/);
assert.match(mainSource, /KnowledgeBaseUtils\.writeTextFile\(exportPath, content\)/);
assert.match(mainSource, /MNUtil\.copy\(content\)/);
assert.match(mainSource, /objectAtIndex/);
assert.match(actionSource, /exportSubtreeMarkdown/);
assert.match(actionSource, /format=markdown/);
assert.match(actionSource, /exportSubtreeJSON/);
assert.match(actionSource, /format=json/);
assert.match(menuSource, /子树内容导出/);
assert.match(menuSource, /exportSubtreeMarkdown/);
assert.match(menuSource, /exportSubtreeJSON/);

console.log('subtree content export regression ok');
