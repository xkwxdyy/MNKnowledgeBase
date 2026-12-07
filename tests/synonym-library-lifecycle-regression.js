const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const utilsSource = fs.readFileSync(resolveRuntimePath('utils.js', root), 'utf8');
const bundledPath = resolveRuntimePath('resources/search/mnkb-synonym-library.json', root);
const bundledPayload = JSON.parse(fs.readFileSync(bundledPath, 'utf8'));
const buildSource = fs.readFileSync(path.join(root, 'build/payload.json'), 'utf8');
const mathCore = require(resolveRuntimePath('scripts/search/math-term-search-core.js', root));
assert.strictEqual(bundledPayload.groups.length, 124, 'legacy synonym groups must be migrated into the local library');

const classStart = utilsSource.indexOf('class SynonymManager');
const classEnd = utilsSource.indexOf('// 排除词管理器', classStart);
assert.ok(classStart >= 0 && classEnd > classStart, 'SynonymManager source must be present');

const files = new Map();
const logs = [];
let libraryReads = 0;
const context = {
  console,
  KnowledgeBaseSynonymPhrase: require(resolveRuntimePath('KnowledgeBaseSynonymPhrase.js')),
  String,
  Number,
  Set,
  Array,
  Math,
  KnowledgeBaseConfig: { mainPath: '/addon' },
  MNUtil: {
    dbFolder: '/db',
    isfileExists(filePath) {
      return files.has(filePath);
    },
    readJSON(filePath) {
      libraryReads++;
      return files.get(filePath) || null;
    },
    writeJSON(filePath, payload) {
      files.set(filePath, payload);
    },
  },
  KnowledgeBaseUtils: {
    emitRuntimeLog(level, payload) {
      logs.push({ level, payload });
    },
  },
  kbSearchConfig: {
    synonymGroups: [
      { id: 'builtin-only', words: ['内置词', 'builtin'] },
      { id: 'override-me', words: ['旧词', 'old'] },
    ],
  },
};
vm.createContext(context);
const patternStart = utilsSource.indexOf('  static compilePattern(');
const patternEnd = utilsSource.indexOf('  static generatePartialReplacements(', patternStart);
vm.runInContext('this.KnowledgeBaseTemplate = class {' + utilsSource.slice(patternStart, patternEnd) + '}', context);
vm.runInContext(`${utilsSource.slice(classStart, classEnd)}\nthis.SynonymManager = SynonymManager;`, context);
const manager = context.SynonymManager;

const bundledFilePath = '/addon/resources/search/mnkb-synonym-library.json';
const userFilePath = '/db/data/mnkb-synonym-library.json';
files.set(bundledFilePath, bundledPayload);
files.set(userFilePath, {
  $schema: 'mnkb.synonym-library.v1',
  version: 1,
  revision: 7,
  groups: [
    { id: 'override-me', words: ['新词', 'new'] },
    {
      id: 'context-sot',
      words: ['SOT', '强算子收敛'],
      contextTriggers: ['收敛'],
    },
    { id: 'disabled', words: ['不应', '出现'], enabled: false },
  ],
});

assert.ok(manager.expandKeyword('新词').includes('new'), 'first expansion must initialize the library and index together');
const coldReads = libraryReads;
for (let i = 0; i < 20; i++) manager.expandKeyword('新词');
assert.equal(libraryReads, coldReads, 'warm lookups should not reread either file');
context.MNUtil.dbFolder = '/second-db';
files.set('/second-db/data/mnkb-synonym-library.json', {version: 1, groups: [
  {id: 'db-specific', words: ['第二词库', 'second-database']},
]});
assert.ok(manager.expandKeyword('第二词库').includes('second-database'));
assert.ok(!manager.expandKeyword('新词').includes('new'), 'switching databases must retire the previous index');
context.MNUtil.dbFolder = '/db';
assert.ok(manager.getSynonymRevision().includes('user-7'));
const loaded = manager.reloadLibrary();
assert.ok(loaded.groups.some((group) => group.id === 'builtin-only'));
assert.strictEqual(loaded.groups.find((group) => group.id === 'override-me').words[0], '新词');
const closedSubset = loaded.groups.find((group) => group.words.join('|') === '闭集|闭子集');
assert.deepStrictEqual(closedSubset.contextTriggers, ['子集']);
assert.ok(manager.getSynonymRevision().includes('user-7'));
assert.ok(manager.expandKeyword('1').includes('一'), 'legacy fixed numeric synonyms must be in the local library');
assert.ok(manager.expandKeyword('凸开集').includes('开凸集'), 'legacy pattern synonyms must remain query-expandable');
assert.ok(mathCore.augmentQueryWithSynonyms('凸开集', [
  { words: ['凸{{}}集', '{{}}凸集'], patternMode: true },
]).includes('开凸集'));

assert.deepStrictEqual(manager.expandKeyword('SOT', true), ['SOT']);
const sotExpansion = manager.expandKeyword('SOT', true, { context: 'SOT 收敛' });
assert.ok(sotExpansion.includes('SOT'));
assert.ok(sotExpansion.includes('强算子收敛'));
assert.ok(sotExpansion.includes('strong operator convergence'));
assert.ok(
  manager.expandKeyword('SOT 收敛', true, { context: 'SOT 收敛' }).includes('强算子收敛'),
  'multi-word aliases must expand when the full alias is used as a query term',
);
assert.ok(!manager.expandKeyword('新词', false).includes('新词'));
assert.deepStrictEqual(manager.expandKeyword('不应', true), ['不应']);

assert.strictEqual(manager.normalizeLibraryPayload({ $schema: 'wrong', version: 1, groups: [{ words: ['a', 'b'] }] }).groups.length, 0);
assert.strictEqual(manager.normalizeLibraryPayload({ $schema: 'mnkb.synonym-library.v1', version: 2, groups: [{ words: ['a', 'b'] }] }).groups.length, 0);
assert.strictEqual(logs.length, 0, 'valid local files should not emit load warnings');
assert.match(buildSource, /resources\/search\/mnkb-synonym-library\.json/);

const linearCombExpansion = manager.expandKeyword('线性组合', true);
assert.ok(linearCombExpansion.includes('span'), '线性组合 should expand to span');
assert.ok(linearCombExpansion.includes('线性张成'), '线性组合 should expand to 线性张成');
assert.ok(linearCombExpansion.includes('线性扩张'), '线性组合 should expand to 线性扩张');
['span', 'Span'].forEach((term) => {
  const expanded = manager.expandKeyword(term, true);
  assert.ok(expanded.includes('线性组合'), `${term} should expand to 线性组合`);
  assert.ok(expanded.includes('线性张成'), `${term} should expand to 线性张成`);
});
const augLinearComb = mathCore.augmentQueryWithSynonyms('线性组合', loaded.groups);
assert.ok(augLinearComb.includes('span') && augLinearComb.includes('线性张成'));
const augSpan = mathCore.augmentQueryWithSynonyms('span', loaded.groups);
assert.ok(augSpan.includes('线性组合'));

const casePairGroup = manager.normalizeGroup({ id: 'case-pair', words: ['A', 'a', 'alpha'], caseSensitive: true }, 'user');
assert.deepStrictEqual(Array.from(casePairGroup.words), ['A', 'a', 'alpha'], 'caseSensitive group should keep distinct-case variants');
const caseInsensitiveGroup = manager.normalizeGroup({ id: 'case-pair-off', words: ['A', 'a', 'alpha'], caseSensitive: false }, 'user');
assert.deepStrictEqual(Array.from(caseInsensitiveGroup.words), ['A', 'alpha'], 'case-insensitive group should deduplicate case variants');

const oldLibrary = files.get(userFilePath);
files.set(userFilePath, {version: 1, groups: [
  {words: ['lower', 'specific'], caseSensitive: true},
  {words: ['Off{{}}', 'disabled{{}}'], patternMode: true, enabled: false},
  {words: ['Pow{2}{{}}', 'square{{}}', 'quadratic'], caseSensitive: true, patternMode: true},
]});
manager.reloadLibrary();
assert.deepEqual(Array.from(manager.expandKeyword('LOWER')), ['LOWER']);
assert.deepEqual(Array.from(manager.expandKeyword('OffX')), ['OffX']);
assert.deepEqual(Array.from(manager.expandKeyword('pow{2}x')), ['pow{2}x']);
assert.deepEqual(Array.from(manager.expandKeyword('Pow{2}x', false)).sort(), ['quadratic', 'squarex']);
assert.deepEqual(Array.from(manager.expandKeyword('quadratic')), ['quadratic']);
files.set(userFilePath, oldLibrary);
manager.reloadLibrary();

const searchStart = utilsSource.indexOf('class KnowledgeBaseSearcher');
const searchEnd = utilsSource.indexOf('\nclass ', searchStart + 1);
vm.runInContext(utilsSource.slice(searchStart, searchEnd) + '\nthis.Searcher = KnowledgeBaseSearcher;', context);
const query = context.Searcher.parseSearchQuery('strong operator convergence 紧致性');
const expandedMap = context.Searcher.buildSynonymExpansionMap(query);
assert(expandedMap.get('strong').includes('strong operator convergence'));
assert.deepEqual(Array.from(expandedMap.get('紧致性')).filter(word => word === 'strong operator convergence'), []);
assert.equal(context.Searcher.matchesQuery('强算子收敛', query, expandedMap), false);
assert.equal(context.Searcher.matchesQuery('强算子收敛 紧致性', query, expandedMap), true);
console.log('synonym-library-lifecycle-regression: ok');
