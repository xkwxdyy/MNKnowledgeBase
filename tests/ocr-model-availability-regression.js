const { resolveRuntimePath } = require('./support/runtime-paths.js');
const fs = require('./support/integration-fs.js');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const addonRoot = path.join(__dirname, '..');
const repositoryRoot = path.resolve(addonRoot, '..');
const utilsSource = fs.readFileSync(resolveRuntimePath('utils.js', addonRoot), 'utf8');
const toolbarSource = fs.readFileSync(
  path.join(repositoryRoot, 'mntoolbar', 'mntoolbar', 'xdyy_custom_actions_registry.js'),
  'utf8',
);

function loadKnowledgeBaseConfig(modelSource, host = {}) {
  const start = utilsSource.indexOf('class KnowledgeBaseConfig');
  const end = utilsSource.indexOf('\nclass HtmlMarkdownUtils', start);
  assert.notStrictEqual(start, -1, 'Cannot locate KnowledgeBaseConfig');
  assert.notStrictEqual(end, -1, 'Cannot locate KnowledgeBaseConfig end');
  const context = vm.createContext({
    ...host,
    console,
    Array,
    Object,
    String,
    JSON,
    ocrConfig: {
      modelSource(key) {
        return modelSource[key];
      },
    },
    KnowledgeBaseUtils: {
      addErrorLog(error) {
        throw error;
      },
    },
  });
  vm.runInContext(
    `${utilsSource.slice(0, utilsSource.indexOf('\nclass KnowledgeBaseIndexer'))}\n` +
      `${utilsSource.slice(start, end)}\nthis.KnowledgeBaseConfig = KnowledgeBaseConfig;`,
    context,
  );
  return context.KnowledgeBaseConfig;
}

const live = ['deepseek-flash-nothinking', 'qwen3.8-flash-nothinking', 'glm-5.3-flash-nothinking', 'gemini-flash-lite-latest-low', 'doubao-seed-2-0-mini-nothinking', 'glm-ocr', 'deepseek-ocr', 'qwen3.5-nothinking', 'custom-live-model']
const Config = loadKnowledgeBaseConfig({ freemodels: live, activatedmodels: [] })
assert.equal(Config.DEFAULT_EXCERPT_OCR_MODEL, 'deepseek-flash')
assert.equal(Config.DEFAULT_MARKDOWN_OCR_MODEL, 'doubao-seed-2-0-mini-nothinking')
assert.deepEqual(Array.from(Config.getAvailableOCRSources(1)), Array.from(Config.DIRECT_EXCERPT_OCR_SOURCES))
assert.deepEqual(Array.from(Config.getAvailableOCRSources(2)), Array.from(Config.MARKDOWN_EXCERPT_OCR_SOURCES))
assert.deepEqual(Array.from(loadKnowledgeBaseConfig({}).getAvailableOCRSources(1)), Array.from(Config.DIRECT_EXCERPT_OCR_SOURCES))
let saves = 0; Config.save = () => saves++
Config.config = { excerptOCRModel: 'gemini-3.5-flash-minimal', excerptOCRModelForMode1: 'removed-model', excerptOCRModelForMode2: 'Doc2X', researchOCRModel: 'gemini-3.5-flash-minimal', quickReadingOCRFallbackModel: 'glm-5.3-flashx-low' }
Config.migrateDefaultOCRModels()
assert.equal(Config.config.excerptOCRModel, 'deepseek-flash')
assert.equal(Config.config.excerptOCRModelForMode1, 'deepseek-flash')
assert.equal(Config.config.researchOCRModel, 'deepseek-flash')
assert.equal(Config.config.excerptOCRModelForMode2, 'doubao-seed-2-0-mini-nothinking')
assert.equal(Config.config.quickReadingOCRFallbackModel, 'qwen3.8-flash-nothinking')
assert.equal(Config.config.ocrExcerptPolicyVersion, 2)
assert.equal(saves, 1)
Config.migrateDefaultOCRModels(); assert.equal(saves, 1, 'migration is idempotent')
Config.config.excerptOCRModelForMode2 = 'Doc2X'
Config.config.excerptOCRModelForMode1 = 'custom-live-model'
Config.migrateDefaultOCRModels()
assert.equal(Config.config.excerptOCRModelForMode2, 'Doc2X', 'a manual Doc2X choice after migration must remain')
assert.equal(Config.config.excerptOCRModelForMode1, 'custom-live-model', 'custom live models remain selected')
assert.equal(Config.isLiveMNOCRSource('deepseek-flash'), true, 'official service does not depend on broker catalog')
assert.match(toolbarSource, /KnowledgeBaseConfig\.getAvailableOCRSources\(mode\)/)
console.log('OCR model availability and one-time short-excerpt policy migration passed')

async function checkToolbarModelSettings() {
  const messages = [], mirrored = [];
  let choice = 1, rejectWrite = false;
  let durable = {};
  const mnUtil = { showHUD: message => messages.push(message), userSelect: async () => choice };
  const config = loadKnowledgeBaseConfig({}, {
    MNUtil: mnUtil,
    MNLog: { error() {} },
    NSUserDefaults: { standardUserDefaults: () => ({ setObjectForKey(value, key) {
      assert.equal(key, 'MNKnowledgeBase_config');
      if (rejectWrite) throw new Error('synthetic defaults failure');
      durable = JSON.parse(value);
    } }) },
  });
  const direct = config.getAvailableOCRSources(1)[0];
  config.config = { ...config.defaultConfig, excerptOCRModelForMode3: 'chosen-concept-model' };
  config.migrateDefaultOCRModels = () => {};
  const state = {
    global: {},
    KnowledgeBaseConfig: config,
    MNUtil: mnUtil,
    toolbarConfig: { save(key) { mirrored.push([key, this.ocrSource]); } },
  };
  vm.runInNewContext(toolbarSource, state);
  const actions = state.global.customActions;
  await actions.kbExcerptOCRModelSettingForMode1({});
  assert.equal(durable.excerptOCRModelForMode1, direct);
  assert.equal(durable.excerptOCRModelForMode3, 'chosen-concept-model');
  assert.deepEqual(mirrored, [['MNToolbar_ocrSource', direct]]);
  const saved = JSON.stringify(config.config);
  const notices = messages.length;
  choice = 0;
  await actions.kbExcerptOCRModelSettingForMode1({});
  assert.equal(messages.length, notices);
  choice = 2;
  rejectWrite = true;
  await actions.kbExcerptOCRModelSettingForMode1({});
  assert.equal(JSON.stringify(config.config), saved);
  assert.equal(mirrored.length, 1);
  assert.equal(messages.slice(notices).some(message => message.includes('✅')), false);
  // The separate all-source action retains its existing link to concept extraction.
  rejectWrite = false;
  await actions.switchOCRSource({});
  assert.equal(durable.excerptOCRModelForMode3, durable.excerptOCRModelForMode1);
  assert.equal(mirrored.length, 2);
  assert.equal(messages.includes('保存知识库配置失败'), true);
}
checkToolbarModelSettings().catch(error => { console.error(error); process.exitCode = 1; });
