'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkDocsHygiene } = require('../scripts/check-docs-hygiene');

function makeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mnkb-docs-hygiene-'));
  fs.mkdirSync(path.join(dir, 'docs', 'archive'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Agents\nSee [test](TESTING.md).\n');
  fs.writeFileSync(path.join(dir, 'TESTING.md'), '# Testing\n');
  fs.writeFileSync(path.join(dir, 'docs', 'archive', 'old.md'), '[dead](./missing.md)\n');
  fs.writeFileSync(path.join(dir, '.ignore'), 'docs/archive/\n.tmp/\n');
  return dir;
}

function run() {
  const cleanDir = makeFixture();
  try {
    fs.writeFileSync(path.join(cleanDir, 'docs', 'Note (100%).md'), '# Note\n');
    fs.appendFileSync(path.join(cleanDir, 'AGENTS.md'), '[note](<docs/Note (100%).md> "read")\n');
    const res = checkDocsHygiene(cleanDir);
    assert.strictEqual(res.ok, true, `Expected clean fixture to pass: ${res.errors.join('; ')}`);
  } finally {
    fs.rmSync(cleanDir, { recursive: true, force: true });
  }

  const strayDir = makeFixture();
  try {
    fs.writeFileSync(path.join(strayDir, 'REVIEW_NOTES.md'), '# stray\n');
    const res = checkDocsHygiene(strayDir);
    assert.strictEqual(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('[root-md]')));
  } finally {
    fs.rmSync(strayDir, { recursive: true, force: true });
  }

  const forbiddenDir = makeFixture();
  try {
    fs.mkdirSync(path.join(forbiddenDir, 'docs', 'reviews'), { recursive: true });
    const res = checkDocsHygiene(forbiddenDir);
    assert.strictEqual(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('[forbidden-docs-dir]')));
  } finally {
    fs.rmSync(forbiddenDir, { recursive: true, force: true });
  }

  const brokenDir = makeFixture();
  try {
    fs.writeFileSync(path.join(brokenDir, 'TESTING.md'), 'See [bad](./nope.md)\n');
    const res = checkDocsHygiene(brokenDir);
    assert.strictEqual(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('[broken-link]')));
  } finally {
    fs.rmSync(brokenDir, { recursive: true, force: true });
  }

  const realRoot = path.resolve(__dirname, '..');
  const realRes = checkDocsHygiene(realRoot);
  assert.strictEqual(realRes.ok, true, `Real repo check failed:\n${realRes.errors.join('\n')}`);
  console.log('mnknowledgebase test-docs-hygiene: ALL PASSED.');
}

run();
