'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {resolveRuntimePath} = require('../support/runtime-paths');
const load = name => fs.readFileSync(resolveRuntimePath(name + '.js'), 'utf8');
const expected = {
  KnowledgeBaseIndexer: ['KnowledgeBaseIndexer'],
  KnowledgeBaseSearcher: ['KnowledgeBaseSearcher'],
  KnowledgeBaseSearchPolicies: ['SearchConfig', 'SynonymManager', 'ExclusionManager'],
  KnowledgeBaseProofMergeFoldSession: ['ProofMergeCheckFoldSession'],
  KnowledgeBaseHtmlMarkdownUtils: ['HtmlMarkdownUtils'],
  KnowledgeBasePangu: ['Pangu'],
  KnowledgeBaseClassUtils: ['KnowledgeBaseClassUtils'],
  KnowledgeBaseProofParser: ['ProofParser'],
};
const loaded = [];
const context = vm.createContext({ JSB: { require(name) {
  loaded.push(name);
  vm.runInContext(load(name), context, {filename: name});
}}});
vm.runInContext(load('utils'), context);
assert.deepEqual(loaded, Object.keys(expected));
for (const [file, names] of Object.entries(expected)) {
  const api = require(resolveRuntimePath(file + '.js'));
  for (const name of names) {
    const native = vm.runInContext(name, context);
    const exported = names.length === 1 ? api : api[name];
    assert.equal(native.name, name);
    assert.deepEqual(Object.getOwnPropertyNames(native), Object.getOwnPropertyNames(exported));
    assert.deepEqual(Object.getOwnPropertyNames(native.prototype), Object.getOwnPropertyNames(exported.prototype));
  }
}
assert.equal(vm.runInContext('SearchConfig.typePresets === kbSearchConfig.typePresets', context), true);
console.log('8 modules and 10 class interfaces passed');
