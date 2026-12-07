'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const source = fs.readFileSync(resolveRuntimePath('main.js'), 'utf8');
function method(name) {
  const marker = '  MNKnowledgeBaseClass.prototype.' + name + ' = ', start = source.indexOf(marker);
  assert(start >= 0);
  return source.slice(start, source.indexOf('\n  MNKnowledgeBaseClass.prototype.', start + marker.length));
}
(async function () {
  for (const changed of ['database', 'study', 'window']) {
    const currentWindow = {}, context = vm.createContext({ Promise, MNUtil: { dbFolder: '/original', currentNotebookId: 'book', currentWindow }, KnowledgeBaseUtils: { log() {} } });
    vm.runInContext('function MNKnowledgeBaseClass(){}\n' + ['enqueueSearchDataOperation', 'refreshSearchCardIndex', '_refreshSearchCardIndex'].map(method).join('\n') + '\nthis.Owner=MNKnowledgeBaseClass;', context);
    const owner = new context.Owner(); owner.window = currentWindow;
    let release, indexed = 0;
    owner._searchDataOperationQueue = new Promise(resolve => { release = resolve; });
    owner.resolveSearchIndexSource = () => { indexed++; throw Error('wrong database was reached'); };
    const result = owner.refreshSearchCardIndex('CARD', { expectedDbFolder: '/original', expectedNotebookId: 'book', showErrorHUD: false });
    if (changed === 'database') context.MNUtil.dbFolder = '/another';
    if (changed === 'study') context.MNUtil.currentNotebookId = 'another-book';
    if (changed === 'window') context.MNUtil.currentWindow = {};
    release();
    assert.equal((await result).success, false);
    assert.equal(indexed, 0, 'queued job must reject before resolving or writing any index');
  }
  console.log('Organization queued index: database, study set and window changes rejected before persistence');
})().catch(error => { console.error(error); process.exitCode = 1; });
