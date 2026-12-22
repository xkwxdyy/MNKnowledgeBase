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
const schemas = read('modules/KnowledgeBaseBridgeActionMessage.js').split('const ACTION_ALLOWED_PARAMS = Object.freeze({')[1].split('});')[0];
const broadcasts = main.split('onAddonBroadcast: async function')[1].split('Class members')[0];
const actual = {
  addonId: JSON.parse(read('mnaddon.json')).addonid,
  bridgeActions: Object.fromEntries([...schemas.matchAll(/(\w+): new Set\(\[([^\]]+)\]/g)].map(([, action, params]) =>
    [action, [...params.matchAll(/'([^']+)'/g)].map(m => m[1])])),
  broadcastActions: [...broadcasts.matchAll(/case ['"]([^'"]+)['"]:/g)].map(m => m[1]),
  bridgeRpc: keys(/\bbridgeRpc\w+/g),
  errors: keys(/\bBRIDGE_[A-Z][A-Z_0-9]+/g),
  proofKeys: [...read('modules/KnowledgeBaseProofMergeRecord.js').matchAll(/const (?:treeKey|restoreKey) = '([^']+)'/g)].map(m => m[1]),
  injections: [read('utils.js').match(/const kbBundledReferenceNoteIds = .*;/)[0],
    read('modules/KnowledgeBaseBridgeMergeSingleExcerpt.js').match(/const candidateStamp = .*;/)[0]],
  nativeClasses: [...host.matchAll(/JSB\.defineClass\(['"]([^'"]+)/g)].map(m => m[1]),
  frozenLegacy: ['knowledgebaseWebController'],
};
assert.equal(Object.keys(actual.bridgeActions).length, 21);
assert.equal(actual.nativeClasses.length, 3);
assert.deepEqual(actual, require('../../contracts/ipc-contract.json'));
const rpc = require('../../src/shared/bridge-rpc-protocol');
const guard = require('../../src/shared/mnutils-capability-guard');
const {chunks, meta} = rpc.planChunks('示例🔎', {maxChunkBytes: 4});
assert.equal(rpc.reassembleChunks(chunks.reverse(), meta), '示例🔎');
assert.equal(guard.probeMNUtils({}).MNUtil.available, false);
console.log('IPC and shared modules passed');
