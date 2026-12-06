const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { validateRelativePath, loadPayload, loadReferences, runtimeContent } = require('../build/build.js');
for (const invalid of ['', '../private.js', '/private.js', 'scripts/../private.js', '.tmp/key.json', 'scripts\\private.js']) {
  assert.throws(() => validateRelativePath(invalid));
}
const files = loadPayload();
assert(files.includes('KnowledgeBaseHandwritingOCR.js'));
assert(files.includes('scripts/proof-structure-workbench/vendor/marked.js'));
assert(files.includes('scripts/proof-structure-workbench/vendor/mathjax-tex-svg.js'));
assert(files.every(file => !/^(tests|docs|mncardbox|MEMORY|Resources|node_modules|artifacts)\//.test(file)));
const manifest = require('./manifest.json');
const listed = [...manifest.offline, ...manifest.integration, ...manifest.browser].sort();
const actual = fs.readdirSync(__dirname).filter(file =>
  file.endsWith('-regression.js') || file.endsWith('.browser.mjs') || /^test-.*\.js$/.test(file)).sort();
assert.deepEqual(listed, actual, 'Every retained regression must have an explicit suite');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'mnkb-reference-profile-test-'));
try {
  const profile = path.join(temporary, 'references.json');
  const references = { templates: { '定义': 'fixture-definition' } };
  fs.writeFileSync(profile, JSON.stringify(references));
  assert.deepEqual(loadReferences(profile), references);
  const personalCommand = require('../package.json').scripts['pack:personal'];
  assert.equal(personalCommand, 'node build/build.js --personal --references reference-note-ids.local.json');

  const copy = path.join(temporary, 'standalone');
  const source = path.join(__dirname, '..');
  for (const file of [...files, 'build/build.js', 'build/payload.json']) {
    const target = path.join(copy, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(source, file), target);
  }
  const build = (...args) => spawnSync(process.execPath, ['build/build.js', ...args], { cwd: copy, encoding: 'utf8' });
  const localProfile = 'reference-note-ids.local.json';
  const dist = path.join(copy, 'dist');
  for (const args of [[], ['--personal', '--references', localProfile]]) {
    const result = build(...args);
    assert.equal(result.status, 1, result.stdout || result.stderr);
    assert.match(result.stderr, /Reference profile does not exist: .*reference-note-ids\.local\.json/);
    assert.match(result.stderr, /copy reference-note-ids\.local\.json/);
    assert.match(result.stderr, /--references <path>/);
    assert.match(result.stderr, /--public/);
    assert.equal(fs.existsSync(dist), false);
  }

  const publicBuild = build('--public');
  assert.equal(publicBuild.status, 0, publicBuild.stderr);
  const { artifact, personalReferences } = JSON.parse(publicBuild.stdout);
  assert.equal(personalReferences, false);
  const unpacked = spawnSync('unzip', ['-p', path.join(copy, artifact), 'utils.js'], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.ifError(unpacked.error);
  assert.equal(unpacked.status, 0, unpacked.stderr);
  assert.match(unpacked.stdout, /const kbBundledReferenceNoteIds = \{\};/);

  fs.copyFileSync(profile, path.join(copy, localProfile));
  for (const args of [[], ['--personal', '--references', localProfile]]) {
    const result = build(...args);
    assert.equal(result.status, 1, result.stdout || result.stderr);
    assert.match(result.stderr, /Personal package requires/);
  }
  assert.deepEqual(fs.readdirSync(dist).filter(file => file.endsWith('.mnaddon')), [path.basename(artifact)]);
  const publicVerify = build('--public', '--verify', artifact);
  assert.equal(publicVerify.status, 0, publicVerify.stderr);

  const original = fs.readFileSync(path.join(__dirname, '../utils.js'));
  assert(runtimeContent('utils.js', null).equals(original));
  const configured = runtimeContent('utils.js', references).toString();
  assert(configured.includes('const kbBundledReferenceNoteIds = ' + JSON.stringify(references) + ';'));
  assert.equal(fs.readFileSync(path.join(__dirname, '../utils.js')).equals(original), true, 'personal packaging must not edit public source');
  assert(runtimeContent('main.js', references).equals(fs.readFileSync(path.join(__dirname, '../main.js'))));
  for (const invalid of [null, [], {}, { password: 'secret' }, { templates: [] }, { templates: { '定义': '' } }]) {
    fs.writeFileSync(profile, JSON.stringify(invalid));
    assert.throws(() => loadReferences(profile));
  }
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
console.log('standalone payload and test manifest: ok');
