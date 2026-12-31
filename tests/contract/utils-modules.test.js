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
const guard = require('../../src/shared/mnutils-capability-guard');
const host = {MNUtil: {isExtendNote() {return true;}}};
assert.equal(guard.requireCapabilities(host, ['MNUtil.isExtendNote']).ok, true);
assert.equal(guard.requireCapabilities({}, ['MNUtil.isExtendNote']).degraded, true);
assert.equal(guard.safeCall(() => {throw Error('unsupported');}), undefined);
const names = [...Object.values(expected).flat(), 'kbSearchConfig'];
const before = names.map(name => context[name]);
context.KnowledgeBaseSearcher.searchHistory.push('saved');
for (const file of Object.keys(expected)) context.JSB.require(file);
names.forEach((name, i) => assert.equal(context[name], before[i]));
assert.equal(context.KnowledgeBaseSearcher.searchHistory[0], 'saved');
assert.equal(context.Pangu.spacing('测试ABC测试'), '测试 ABC 测试');
console.log('Reload and capability checks passed');

if (process.platform === 'darwin') {
  const jsc = '/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc';
  const files = [...Object.keys(expected), 'mnutils-capability-guard'];
  const paths = Object.fromEntries(files.map(file => [file, resolveRuntimePath(file + '.js')]));
  const result = require('node:child_process').execFileSync(jsc, ['-e', `
    var paths = ${JSON.stringify(paths)};
    var loaded = [];
    var JSB = {require: function(name) { loaded.push(name); load(paths[name]); }};
    JSB.require('mnutils-capability-guard');
    load(${JSON.stringify(resolveRuntimePath('utils.js'))});
    if (loaded.length !== 9) throw Error('initial load');
    var keys = ${JSON.stringify([...names, 'MNSharedMNUtilsGuard'])};
    var first = keys.map(key => globalThis[key]);
    KnowledgeBaseSearcher.searchHistory.push('saved');
    Object.keys(paths).forEach(JSB.require);
    if (loaded.length !== 18 || keys.some((key, i) => !first[i] || first[i] !== globalThis[key]) ||
        SearchConfig.typePresets !== kbSearchConfig.typePresets ||
        KnowledgeBaseSearcher.searchHistory[0] !== 'saved' ||
        Pangu.spacing('测试ABC测试') !== '测试 ABC 测试' ||
        !MNSharedMNUtilsGuard.requireCapabilities({MNUtil: {isExtendNote() {}}}, ['MNUtil.isExtendNote']).ok)
      throw Error('reload mismatch');
    print('Apple JSC 9/9 twice');
  `], {encoding: 'utf8'});
  assert.match(result, /Apple JSC 9\/9 twice/);
  console.log(result.trim());
}
