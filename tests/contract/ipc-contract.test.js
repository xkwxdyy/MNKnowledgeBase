'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../../src');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const modules = fs.readdirSync(path.join(root, 'modules')).filter(n => n.endsWith('.js')).sort();
const bridge = modules.filter(n => n.startsWith('KnowledgeBaseBridge')).map(n => read('modules/' + n)).join('\n');
const main = read('main.js');
const host = [main, read('knowledgebaseWebController.js'), ...modules.map(n => read('modules/' + n))].join('\n');
const keys = pattern => [...new Set(bridge.match(pattern))].sort();
const actionSource = read('modules/KnowledgeBaseBridgeActionMessage.js');
const schemas = require('node:vm').runInNewContext(
  actionSource.slice(actionSource.indexOf('const excerptActions'), actionSource.indexOf('const withoutFragment')) +
  'Object.fromEntries(Object.entries(ACTION_ALLOWED_PARAMS).map(([key, params]) => [key, [...params]]))');
const broadcasts = main.split('onAddonBroadcast: async function')[1].split('Class members')[0];
const actual = {
  addonId: JSON.parse(read('mnaddon.json')).addonid,
  bridgeActions: JSON.parse(JSON.stringify(schemas)),
  broadcastActions: [...broadcasts.matchAll(/case ['"]([^'"]+)['"]:/g)].map(m => m[1]),
  bridgeRpc: keys(/\bbridgeRpc\w+/g),
  errors: [...new Set(host.match(/\bBRIDGE_[A-Z][A-Z_0-9]*[A-Z0-9]\b/g))].sort(),
  proofKeys: [...read('modules/KnowledgeBaseProofMergeRecord.js').matchAll(/const (?:treeKey|restoreKey) = '([^']+)'/g)].map(m => m[1]),
  injections: [read('utils.js').match(/const kbBundledReferenceNoteIds = .*;/)[0],
    read('modules/KnowledgeBaseBridgeMergeSingleExcerpt.js').match(/const candidateStamp = .*;/)[0]],
  nativeClasses: [...host.matchAll(/JSB\.defineClass\(['"]([^'"]+)/g)].map(m => m[1]),
  frozenLegacy: ['knowledgebaseWebController'],
};
assert.equal(Object.keys(actual.bridgeActions).length, 21);
assert.equal(actual.nativeClasses.length, 3);
assert.deepEqual(actual, require('../../contracts/ipc-contract.json'));
console.log('IPC contract passed');
