const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { validateRelativePath, loadPayloadEntries, resolvePayloadSource, loadPayload, loadReferences, runtimeContent } = require('../build/build.js');
const { resolveRuntimePath } = require('./support/runtime-paths.js');
for (const invalid of ['', '../private.js', '/private.js', 'scripts/../private.js', '.tmp/key.json', 'scripts\\private.js', 'C:/private.js', 'scripts/*.js', '-@', 'file\n.js']) {
  assert.throws(() => validateRelativePath(invalid));
}
const files = loadPayload();
const entries = loadPayloadEntries();
assert.equal(entries.length, 127);
assert.deepEqual(files, entries.map(({ target }) => target));
const sourceByTarget = new Map(entries.map(({ target, source }) => [target, source]));
for (const [target, source] of Object.entries({
  'mnutils-capability-guard.js': 'src/shared/mnutils-capability-guard.js',
  'KnowledgeBasePangu.js': 'src/modules/KnowledgeBasePangu.js',
  'KnowledgeBaseProofParser.js': 'src/modules/KnowledgeBaseProofParser.js',
  'KnowledgeBaseClassUtils.js': 'src/modules/KnowledgeBaseClassUtils.js',
  'KnowledgeBaseHtmlMarkdownUtils.js': 'src/modules/KnowledgeBaseHtmlMarkdownUtils.js',
  'KnowledgeBaseProofMergeFoldSession.js': 'src/modules/KnowledgeBaseProofMergeFoldSession.js',
  'KnowledgeBaseSearchPolicies.js': 'src/modules/KnowledgeBaseSearchPolicies.js',
  'KnowledgeBaseSearcher.js': 'src/modules/KnowledgeBaseSearcher.js',
  'KnowledgeBaseIndexer.js': 'src/modules/KnowledgeBaseIndexer.js',
  'KnowledgeBaseBatchCompiler.js': 'src/modules/KnowledgeBaseBatchCompiler.js',
  'KnowledgeBaseProofBatchRules.js': 'src/modules/KnowledgeBaseProofBatchRules.js',
  'KnowledgeBaseProofBatchReviser.js': 'src/modules/KnowledgeBaseProofBatchReviser.js',
  'KnowledgeBaseRecentNotesQuery.js': 'src/modules/KnowledgeBaseRecentNotesQuery.js',
  'mnaddon.json': 'src/mnaddon.json',
  'KnowledgeBaseBridgeMergeSingleExcerpt.js': 'src/modules/KnowledgeBaseBridgeMergeSingleExcerpt.js',
  'KnowledgeBaseExcerptWorkflow.js': 'src/modules/KnowledgeBaseExcerptWorkflow.js',
  'KnowledgeBaseBridgeTemplateResult.js': 'src/modules/KnowledgeBaseBridgeTemplateResult.js',
  'KnowledgeBaseHandwritingOCR.js': 'src/modules/KnowledgeBaseHandwritingOCR.js',
  'book-reading-library.html': 'src/web/book-reading-library.html',
  'scripts/book-reading-library.js': 'src/web/scripts/book-reading-library.js',
  'styles/workbench-tokens.css': 'src/web/styles/workbench-tokens.css',
  'logo.png': 'src/assets/logo.png',
  'resources/search/mnkb-synonym-library.json': 'src/resources/search/mnkb-synonym-library.json',
})) assert.equal(sourceByTarget.get(target), source);
assert(files.includes('KnowledgeBaseHandwritingOCR.js'));
assert(files.includes('KnowledgeBaseReviewQueue.js'));
assert(files.includes('scripts/proof-structure-workbench/vendor/marked.js'));
assert(files.includes('scripts/proof-structure-workbench/vendor/mathjax-tex-svg.js'));
assert(files.every(file => !/^(tests|docs|mncardbox|MEMORY|Resources|node_modules|artifacts)\//.test(file)));
assert(!files.includes('KnowledgeBaseReadOnlyStore.js'));
assert(!files.includes('KnowledgeBaseExcerptTarget.js'));
const excerptModules = ['KnowledgeBaseBridgeMergeSingleExcerpt','KnowledgeBaseExcerptWorkflow',
  'KnowledgeBaseBridgeResults','KnowledgeBaseReviewDueQuery','KnowledgeBaseRecentNotesQuery','KnowledgeBaseBatchCompiler','KnowledgeBaseBridgeCardCommands'];
for (const removed of ['KnowledgeBaseReadOnlyStore','KnowledgeBaseExcerptTarget'])
  assert(!files.includes(removed + '.js'));
assert(files.lastIndexOf('KnowledgeBaseBridgeMergeSingleExcerpt.js') <
  files.lastIndexOf('KnowledgeBaseExcerptWorkflow.js'));
const mainScript = fs.readFileSync(resolveRuntimePath('main.js'),'utf8');
const requireAt = name => mainScript.indexOf("JSB.require('" + name + "')");
assert(requireAt('mnutils-capability-guard') >= 0);
assert.equal(requireAt('KnowledgeBaseReadOnlyStore'),-1);
assert.equal(requireAt('KnowledgeBaseExcerptTarget'),-1);
assert(excerptModules.every(name => requireAt(name) >= 0));
const manifest = require('./manifest.json');
const listed = [...manifest.offline, ...manifest.integration, ...manifest.browser].sort();
const actual = fs.readdirSync(__dirname).filter(file =>
  file.endsWith('-regression.js') || file.endsWith('.browser.mjs') || /^test-.*\.js$/.test(file) || file.endsWith('.test.js')).concat(fs.readdirSync(path.join(__dirname, 'contract'))
    .filter(file => file.endsWith('.test.js')).map(file => 'contract/' + file)).sort();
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
  const repository = path.join(__dirname, '..');
  const originals = new Map(entries.map(({ source }) => [source, fs.readFileSync(resolvePayloadSource(source))]));
  for (const [file, contents] of [...originals, ...['build/build.js', 'build/payload.json'].map(file => [file, fs.readFileSync(path.join(repository, file))])]) {
    const destination = path.join(copy, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, contents);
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

  const payloadManifest = path.join(copy, 'build/payload.json');
  const unpackedRoot = path.join(temporary, 'unpacked');
  const first = entries[0];
  const withFirst = change => [{ ...first, ...change }, ...entries.slice(1)];
  fs.symlinkSync('main.js', path.join(copy, 'src/link.js'));
  fs.symlinkSync('modules', path.join(copy, 'src/module-link'));
  for (const [mapping, error] of [
    [withFirst({ source: 'build/build.js' }), /must be under src/],
    [withFirst({ source: 'src/modules' }), /regular local file/],
    [withFirst({ source: 'src/not-present.js' }), /regular local file/],
    [withFirst({ source: 'src/link.js' }), /regular local file/],
    [withFirst({ source: first.source.replace('/modules/', '/module-link/') }), /regular local file/],
    [withFirst({ source: entries[1].source }), /must be unique/],
    [withFirst({ target: entries[1].target }), /must be unique/],
    [withFirst({ target: 'scripts/../escape.js' }), /Invalid runtime payload path/],
    [entries.filter(entry => entry.target !== 'main.js'), /Missing runtime entry: main\.js/],
  ]) {
    fs.writeFileSync(payloadManifest, JSON.stringify(mapping));
    const result = build('--public');
    assert.equal(result.status, 1, result.stdout || result.stderr);
    assert.match(result.stderr, error);
    assert.equal(fs.existsSync(dist), false);
  }
  fs.copyFileSync(path.join(repository, 'build/payload.json'), payloadManifest);

  const publicBuild = build('--public');
  assert.equal(publicBuild.status, 0, publicBuild.stderr);
  const { artifact, personalReferences } = JSON.parse(publicBuild.stdout);
  assert.equal(personalReferences, false);
  const unpacked = spawnSync('unzip', ['-q', path.join(copy, artifact), '-d', unpackedRoot], { encoding: 'utf8' });
  assert.ifError(unpacked.error);
  assert.equal(unpacked.status, 0, unpacked.stderr);
  for (const { target, source } of entries) {
    assert(fs.readFileSync(resolveRuntimePath(target, unpackedRoot)).equals(originals.get(source)), target);
    assert.equal(resolveRuntimePath(target, copy), path.join(copy, source));
  }
  assert.equal(fs.existsSync(path.join(unpackedRoot, 'src')), false);
  assert.match(fs.readFileSync(path.join(unpackedRoot, 'utils.js'), 'utf8'), /const kbBundledReferenceNoteIds = \{\};/);

  fs.copyFileSync(profile, path.join(copy, localProfile));
  for (const args of [[], ['--personal', '--references', localProfile]]) {
    const result = build(...args);
    assert.equal(result.status, 1, result.stdout || result.stderr);
    assert.match(result.stderr, /Personal package requires/);
  }
  assert.deepEqual(fs.readdirSync(dist).filter(file => file.endsWith('.mnaddon')), [path.basename(artifact)]);
  const publicVerify = build('--public', '--verify', artifact);
  assert.equal(publicVerify.status, 0, publicVerify.stderr);
  assert.equal(JSON.parse(publicVerify.stdout).sourceParity, true);

  const archiveWithManifest = (name, manifestBytes, mainBytes) => {
    const candidate = path.join(temporary, name);
    fs.copyFileSync(path.join(copy, artifact), candidate);
    const changed = ['mnaddon.json'];
    fs.writeFileSync(path.join(unpackedRoot, 'mnaddon.json'), manifestBytes);
    if (mainBytes) {
      changed.push('main.js');
      fs.writeFileSync(path.join(unpackedRoot, 'main.js'), mainBytes);
    }
    const zip = spawnSync('zip', ['-q', '-X', candidate, ...changed], { cwd: unpackedRoot, encoding: 'utf8' });
    assert.ifError(zip.error);
    assert.equal(zip.status, 0, zip.stderr);
    return candidate;
  };
  const manifestSource = sourceByTarget.get('mnaddon.json');
  const mainSource = sourceByTarget.get('main.js');
  const manifestBytes = originals.get(manifestSource);
  const mainBytes = originals.get(mainSource);
  const swapped = entries.map(entry => {
    if (entry.target === 'main.js') return { ...entry, source: manifestSource };
    if (entry.target === 'mnaddon.json') return { ...entry, source: mainSource };
    return entry;
  });
  // Give the verifier an archive that matches every byte of the incorrect mapping.
  const swappedArtifact = archiveWithManifest('swapped.mnaddon', mainBytes, manifestBytes);
  fs.writeFileSync(payloadManifest, JSON.stringify(swapped));
  const swappedBuild = build('--public');
  const swappedVerify = build('--public', '--verify', swappedArtifact);
  assert.deepEqual([swappedBuild.status, swappedVerify.status], [1, 1], 'Build and verify must reject the swapped manifest');
  assert.match(swappedBuild.stderr, /Invalid source mnaddon\.json: expected valid JSON/);
  assert.match(swappedVerify.stderr, /Invalid source mnaddon\.json: expected valid JSON/);
  fs.copyFileSync(path.join(repository, 'build/payload.json'), payloadManifest);

  const validManifest = JSON.parse(manifestBytes);
  for (const [contents, error] of [
    [mainBytes, /Invalid archive mnaddon\.json: expected valid JSON/],
    [JSON.stringify([]), /Invalid archive mnaddon\.json: expected a JSON object/],
    [JSON.stringify({ ...validManifest, addonid: '  ' }), /Invalid archive mnaddon\.json: expected a nonempty addonid/],
    [JSON.stringify({ ...validManifest, version: 1 }), /Invalid archive mnaddon\.json: expected a valid version/],
    [JSON.stringify({ ...validManifest, version: '1/2' }), /Invalid archive mnaddon\.json: expected a valid version/],
    [JSON.stringify({ ...validManifest, addonid: 'fixture.different-addon' }), /Archive mnaddon\.json identity or version differs from source/],
    [JSON.stringify({ ...validManifest, version: '0.0.0' }), /Archive mnaddon\.json identity or version differs from source/],
  ]) {
    const candidate = archiveWithManifest('invalid-manifest.mnaddon', contents);
    const invalidVerify = build('--public', '--verify', candidate);
    assert.equal(invalidVerify.status, 1, invalidVerify.stdout || invalidVerify.stderr);
    assert.match(invalidVerify.stderr, error);
  }

  const corpusJSON = 'resources/search/math-term-corpus.runtime.json';
  const corpusJS = 'resources/search/math-term-corpus.runtime.js';
  const sense = JSON.parse(originals.get(sourceByTarget.get(corpusJSON))).concepts[0].senses[0].id;
  const personal = {
    ...references,
    roots: { defaultKnowledgeBase: 'marginnote4app://note/fixture-root' },
    mathTermSourceNoteIds: { [sense]: ['fixture-source'] },
  };
  fs.writeFileSync(path.join(copy, localProfile), JSON.stringify(personal));
  const personalBuild = build('--personal', '--references', localProfile);
  assert.equal(personalBuild.status, 0, personalBuild.stderr);
  const personalResult = JSON.parse(personalBuild.stdout);
  assert.equal(personalResult.personalReferences, true);
  assert.equal(personalResult.files, entries.length);
  assert.match(personalResult.candidateFingerprint, /^[a-f0-9]{64}$/);
  const personalVerify = build('--personal', '--references', localProfile, '--verify', personalResult.artifact);
  assert.equal(personalVerify.status, 0, personalVerify.stderr);
  assert.equal(JSON.parse(personalVerify.stdout).configuredPayloadParity, true);
  assert.equal(JSON.parse(personalVerify.stdout).candidateFingerprint, personalResult.candidateFingerprint);
  const mismatchedVerify = build('--public', '--verify', personalResult.artifact);
  assert.equal(mismatchedVerify.status, 1);
  assert.match(mismatchedVerify.stderr, /Archive differs from source/);

  for (const { source, target } of entries) {
    const original = originals.get(source);
    assert(runtimeContent(target).equals(original), target);
    const expected = runtimeContent(target, personal);
    assert(runtimeContent(source, personal).equals(expected), source);
    assert.equal(expected.equals(original), !['utils.js', corpusJSON, corpusJS].includes(target), target);
    assert(fs.readFileSync(path.join(copy, source)).equals(original), `Packaging changed ${source}`);
  }
  for (const invalid of [null, [], {}, { password: 'secret' }, { templates: [] }, { templates: { '定义': '' } }]) {
    fs.writeFileSync(profile, JSON.stringify(invalid));
    assert.throws(() => loadReferences(profile));
  }
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
console.log('standalone payload and test manifest: ok');
