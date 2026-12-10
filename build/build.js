#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const root = path.resolve(__dirname, '..');
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed: ${String(result.stderr || result.stdout).trim()}`);
  return result.stdout;
}
function validateRelativePath(name) {
  if (typeof name !== 'string' || !name || /[\\:*?\[\]\x00-\x1f\x7f]/.test(name) ||
      name.startsWith('-') || name.split('/').some(part => !part || part.startsWith('.'))) {
    throw new Error('Invalid runtime payload path');
  }
  return name;
}
function resolvePayloadSource(source) {
  if (!validateRelativePath(source).startsWith('src/')) throw new Error('Runtime payload sources must be under src/');
  const file = path.join(root, source);
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() || fs.realpathSync(file) !== file) {
    throw new Error(`Runtime payload must be a regular local file: ${source}`);
  }
  return file;
}
function loadPayloadEntries() {
  const entries = JSON.parse(fs.readFileSync(path.join(__dirname, 'payload.json'), 'utf8'));
  if (!Array.isArray(entries) || !entries.length) throw new Error('Runtime payload must contain file mappings');
  const sources = new Set();
  const targets = new Set();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') throw new Error('Invalid runtime payload entry');
    const { source, target } = entry;
    resolvePayloadSource(source);
    validateRelativePath(target);
    if (sources.has(source) || targets.has(target)) throw new Error('Runtime payload sources and targets must be unique');
    sources.add(source);
    targets.add(target);
  }
  for (const required of ['main.js', 'utils.js', 'mnaddon.json', 'logo.png', 'book-reading-library.html', 'styles/workbench-tokens.css']) {
    if (!targets.has(required)) throw new Error(`Missing runtime entry: ${required}`);
  }
  return entries;
}
function loadPayload() {
  return loadPayloadEntries().map(entry => entry.target);
}
const referenceMarker = 'const kbBundledReferenceNoteIds = {};';
const mergeModule = 'KnowledgeBaseBridgeMergeSingleExcerpt.js';
const buildMarker = 'const candidateStamp = null;';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function personalStamp(entries, references, nonce) {
  const content = new Map(entries.map(entry => [entry.target, readRuntimeContent(entry, references, entries)]));
  const payload = Array.from(content.keys()).sort().map(name => [name, hash(content.get(name))]);
  const fingerprint = hash(JSON.stringify([nonce, payload]));
  const script = content.get(mergeModule)?.toString('utf8');
  if (!script || script.split(buildMarker).length !== 2) throw new Error('Candidate fingerprint marker changed');
  content.set(mergeModule, Buffer.from(script.replace(buildMarker,
    `const candidateStamp = ${JSON.stringify({nonce,fingerprint})};`)));
  return {content,fingerprint};
}

function readCandidateNonce(artifact) {
  const script = run('unzip', ['-p', artifact, mergeModule]);
  const entries = [...script.matchAll(/^  const candidateStamp = \{"nonce":"([a-f0-9]{64})","fingerprint":"[a-f0-9]{64}"\};$/gm)];
  if (entries.length !== 1) throw new Error('Personal candidate fingerprint is missing or malformed');
  return entries[0][1];
}
function loadReferences(profile) {
  const references = JSON.parse(fs.readFileSync(profile, 'utf8'));
  if (!references || Array.isArray(references) || typeof references !== 'object' || !Object.keys(references).length) throw new Error('Reference profile must be a nonempty object');
  const maps = ['templates', 'htmlCommentTemplates', 'roots'];
  const lists = ['rootScopes', 'mathTermSourceNoteIds'];
  const scalars = ['keywordTemplateNoteId', 'simpleClassificationTemplateNoteId', 'relatedLinksTemplateNoteId', 'searchBoardId'];
  for (const [key, value] of Object.entries(references)) {
    if (lists.includes(key)) {
      if (!value || Array.isArray(value) || typeof value !== 'object' || Object.values(value).some(ids =>
        !Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id.trim()))) throw new Error(`Invalid reference list map: ${key}`);
      if (key === 'rootScopes' && Object.keys(value).some(name => !['researchProcessRootIds', 'literatureClassificationRootIds', 'circularScanRootIds'].includes(name))) throw new Error('Invalid root scope');
    } else if (maps.includes(key)) {
      if (!value || Array.isArray(value) || typeof value !== 'object' || Object.values(value).some(id => typeof id !== 'string' || !id.trim())) throw new Error(`Invalid reference map: ${key}`);
    } else if (!scalars.includes(key) || typeof value !== 'string' || !value.trim()) {
      throw new Error(`Invalid reference key: ${key}`);
    }
  }
  return references;
}
function requirePersonalReferences(references) {
  if (!references?.templates?.['定义'] || !references?.roots?.defaultKnowledgeBase ||
      !Object.values(references?.mathTermSourceNoteIds || {}).some(ids => ids.length > 0)) {
    throw new Error('Personal package requires a definition template, default knowledge root and terminology bindings');
  }
}
function runtimeContent(file, references) {
  const entries = loadPayloadEntries();
  const entry = entries.find(entry => entry.target === file || entry.source === file);
  if (!entry) throw new Error(`Unknown runtime payload path: ${file}`);
  return readRuntimeContent(entry, references, entries);
}
function readRuntimeContent({ source, target }, references, entries) {
  const content = fs.readFileSync(path.join(root, source));
  if (!references) return content;
  const corpusJSON = 'resources/search/math-term-corpus.runtime.json';
  const corpusJS = 'resources/search/math-term-corpus.runtime.js';
  if ((target === corpusJSON || target === corpusJS) && references.mathTermSourceNoteIds) {
    const jsonEntry = entries.find(entry => entry.target === corpusJSON);
    if (!jsonEntry) throw new Error(`Missing runtime entry: ${corpusJSON}`);
    const corpus = JSON.parse(fs.readFileSync(path.join(root, jsonEntry.source), 'utf8'));
    const bindings = references.mathTermSourceNoteIds;
    const matched = new Set();
    for (const concept of corpus.concepts) for (const sense of concept.senses) {
      if (Object.prototype.hasOwnProperty.call(bindings, sense.id)) {
        sense.sourceNoteIds = bindings[sense.id];
        matched.add(sense.id);
      }
    }
    if (matched.size !== Object.keys(bindings).length) throw new Error('Personal terminology bindings no longer match the corpus');
    if (target === corpusJSON) return Buffer.from(JSON.stringify(corpus, null, 2) + '\n');
    const script = content.toString('utf8');
    const start = script.indexOf('  const runtime = '), end = script.indexOf(';\n', start);
    if (start < 0 || end < 0) throw new Error('Terminology runtime marker changed');
    return Buffer.from(script.slice(0, start) + '  const runtime = ' + JSON.stringify(corpus) + script.slice(end));
  }
  if (target !== 'utils.js') return content;
  const script = content.toString('utf8');
  if (script.split(referenceMarker).length !== 2) throw new Error('Reference injection marker changed');
  const { mathTermSourceNoteIds, ...runtimeReferences } = references;
  return Buffer.from(script.replace(referenceMarker, () => `const kbBundledReferenceNoteIds = ${JSON.stringify(runtimeReferences)};`));
}
function parseAddonManifest(bytes, origin) {
  const error = `Invalid ${origin} mnaddon.json`;
  let manifest;
  try {
    manifest = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error(`${error}: expected valid JSON`);
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`${error}: expected a JSON object`);
  }
  if (typeof manifest.addonid !== 'string' || !manifest.addonid.trim()) {
    throw new Error(`${error}: expected a nonempty addonid`);
  }
  if (typeof manifest.version !== 'string' || !/^[A-Za-z0-9._-]+$/.test(manifest.version)) {
    throw new Error(`${error}: expected a valid version`);
  }
  return manifest;
}
function verify(artifact, references = null) {
  const payloadEntries = loadPayloadEntries();
  const files = payloadEntries.map(entry => entry.target);
  run('unzip', ['-tq', artifact]);
  const entries = run('unzip', ['-Z1', artifact]).replace(/\r?\n$/, '').split(/\r?\n/);
  if (entries.some(file => /(?:^|\/)(?:\.agents|\.codex|skills|SKILL\.md)(?:\/|$)/i.test(file))) throw new Error('Archive includes development skills');
  if (JSON.stringify(entries.slice().sort()) !== JSON.stringify(files.slice().sort())) throw new Error('Archive entries differ from the runtime payload');
  const stamped = references && personalStamp(payloadEntries, references, readCandidateNonce(artifact));
  for (const entry of payloadEntries) {
    const packed = run('unzip', ['-p', artifact, entry.target], { encoding: null, maxBuffer: 32 * 1024 * 1024 });
    const expected = stamped ? stamped.content.get(entry.target) : readRuntimeContent(entry, references, payloadEntries);
    if (entry.target === 'mnaddon.json') {
      const sourceManifest = parseAddonManifest(expected, 'source');
      const archiveManifest = parseAddonManifest(packed, 'archive');
      if (archiveManifest.addonid !== sourceManifest.addonid || archiveManifest.version !== sourceManifest.version) {
        throw new Error('Archive mnaddon.json identity or version differs from source');
      }
    }
    if (!packed.equals(expected)) throw new Error(`Archive differs from source: ${entry.target}`);
  }
  return { files: files.length, sourceParity: !references, configuredPayloadParity: true, personalReferences: !!references,
    archiveIntegrity: true, ...(stamped && {candidateFingerprint: stamped.fingerprint}) };
}
function pack(references = null) {
  const entries = loadPayloadEntries();
  const manifestEntry = entries.find(entry => entry.target === 'mnaddon.json');
  const manifestBytes = readRuntimeContent(manifestEntry, null, entries);
  const manifest = parseAddonManifest(manifestBytes, 'source');
  const destination = path.join(root, 'dist');
  fs.mkdirSync(destination, { recursive: true });
  const suffix = references ? '_personal' : '';
  const artifact = path.join(destination, `mnknowledgebase_v${manifest.version.replace(/\./g, '_')}${suffix}.mnaddon`);
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'mnkb-pack-'));
  try {
    const candidate = path.join(temporary, 'package.zip');
    const payload = path.join(temporary, 'payload');
    const stamped = references && personalStamp(entries, references, randomBytes(32).toString('hex'));
    for (const entry of entries) {
      const target = path.join(payload, entry.target);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const content = stamped ? stamped.content.get(entry.target) : readRuntimeContent(entry, null, entries);
      fs.writeFileSync(target, content);
    }
    run('zip', ['-q', '-X', candidate, ...entries.map(entry => entry.target)], { cwd: payload });
    const result = verify(candidate, references);
    fs.copyFileSync(candidate, artifact);
    fs.writeFileSync(path.join(destination, `verification${suffix}.json`), JSON.stringify({ artifact: path.basename(artifact), addonid: manifest.addonid, version: manifest.version, ...result }, null, 2) + '\n');
    console.log(JSON.stringify({ artifact: path.relative(root, artifact), ...result }));
    return artifact;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    const personalIndex = args.indexOf('--personal');
    if (personalIndex !== -1) args.splice(personalIndex, 1);
    const profileIndex = args.indexOf('--references');
    let profile = path.join(root, 'reference-note-ids.local.json');
    if (profileIndex !== -1) {
      if (!args[profileIndex + 1]) throw new Error('Missing reference profile path');
      profile = path.resolve(args[profileIndex + 1]);
      args.splice(profileIndex, 2);
    }
    const publicIndex = args.indexOf('--public');
    if (publicIndex !== -1) {
      if (profileIndex !== -1 || personalIndex !== -1) throw new Error('Cannot combine public and personal packaging options');
      args.splice(publicIndex, 1);
    }
    let references = null;
    if (publicIndex === -1) {
      if (!fs.existsSync(profile)) {
        throw new Error(
          `Reference profile does not exist: ${profile}. ` +
          'For a personal build in a separate worktree or clone, copy reference-note-ids.local.json from your main checkout or pass --references <path>. ' +
          'For an unconfigured public build, explicitly pass --public.'
        );
      }
      references = loadReferences(profile);
      requirePersonalReferences(references);
    }
    if (args[0] === '--verify' && args.length === 2) console.log(JSON.stringify(verify(path.resolve(args[1]), references)));
    else if (args.length === 0) pack(references);
    else throw new Error('Usage: node build/build.js [--public | [--personal] [--references <profile>]] [--verify <artifact>]');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
module.exports = { validateRelativePath, loadPayloadEntries, resolvePayloadSource, loadPayload, loadReferences, runtimeContent, verify, pack };
