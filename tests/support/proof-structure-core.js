'use strict';

const fs = require('node:fs');
const vm = require('node:vm');
const { resolveRuntimePath } = require('./runtime-paths.js');

// Supply the production dependency the same way the proof workbench HTML does.
const order = require(resolveRuntimePath('KnowledgeBaseProofOrder.js'));
const filename = resolveRuntimePath('scripts/proof-structure-workbench/core.js');
const source = fs.readFileSync(filename, 'utf8');
const load = vm.compileFunction(`${source}\nreturn window.ProofStructureCore;`,
  ['window', 'KnowledgeBaseProofOrder', 'module'], { filename });

module.exports = load({}, order);
