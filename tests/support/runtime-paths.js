'use strict';

const fs = require('node:fs');
const path = require('node:path');
const payload = require('../../build/payload.json');

const repository = path.resolve(__dirname, '../..');
const sources = new Map(payload.map(({ source, target }) => [target, source]));

function resolveRuntimePath(logicalPath, rootDir = process.env.MNKB_TEST_ROOT || repository) {
  const source = sources.get(logicalPath);
  if (!source) throw new Error(`Unknown runtime path: ${logicalPath}`);
  const root = path.resolve(rootDir);
  // Candidate tests can point at an extracted package, which has a flat runtime layout.
  const sourceLayout = root === repository || fs.existsSync(path.join(root, 'src/mnaddon.json'));
  return path.join(root, sourceLayout ? source : logicalPath);
}

module.exports = { resolveRuntimePath };

// Source-slice regressions need the declarations in the host's load order.
// Expand only top-level imports, never conditional imports inside methods.
function readUtilsSource(rootDir) {
  const read = file => fs.readFileSync(resolveRuntimePath(file, rootDir), 'utf8');
  return read('utils.js').replace(/^if \(typeof JSB !== 'undefined'\) JSB\.require\('([\w]+)'\);$/gm,
    (_, name) => read(name + '.js').split('\nif (typeof module === "object" && module.exports)')[0]
      // Legacy slices start or stop at class declarations, inside the reload wrappers.
      .replace(/^var (\w+) = \1 \|\| class /gm, 'class ')
      .replace('var kbSearchConfig = kbSearchConfig || ', 'const kbSearchConfig = ')
      .replace(/^var Pangu = Pangu \|\| .*\n/, '')
      .replace(/\nreturn Pangu;\n\}\)\(\);$/, ''));
}
module.exports.readUtilsSource = readUtilsSource;

let progressScript;
module.exports.loadImportProgress = ctx => {
  if (!progressScript) {
    const utils = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');
    const methods = utils.slice(utils.indexOf('  static _getMNNotificationAPI()'), utils.indexOf('  static _safeNotificationId'));
    progressScript = new (require('node:vm').Script)('this.KnowledgeBaseUtils = class KnowledgeBaseUtils {\n' + methods + '\n}');
  }
  progressScript.runInContext(ctx);
};
