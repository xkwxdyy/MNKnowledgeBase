'use strict';
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const root = process.env.MNKB_TEST_ROOT || path.resolve(__dirname, '..');
const result = spawnSync('python3', ['-B', path.join(root, 'tests/organization-plan-cli-regression.py')], { cwd: root, encoding: 'utf8', timeout: 20000, env: process.env });
if (result.error || result.status !== 0) throw result.error || Error(result.stderr || result.stdout);
process.stdout.write(result.stdout + result.stderr);
