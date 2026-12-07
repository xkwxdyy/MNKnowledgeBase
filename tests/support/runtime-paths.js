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
