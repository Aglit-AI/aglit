const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseSelectedDownloadArgs, writeSelectedEnvFile } = require('./selected-env-download');

test('scoped download rejects misspelled, partial, duplicate, and invalid options', () => {
  for (const args of [
    ['--key', 'GOOGLE_CLIENT_SECRET'],
    ['--keys', 'GOOGLE_CLIENT_SECRET'],
    ['--output', '/tmp/credential'],
    ['--keys', 'A', '--keys', 'B', '--output', '/tmp/credential'],
    ['--keys', 'A,$(echo bad)', '--output', '/tmp/credential'],
  ]) assert.throws(() => parseSelectedDownloadArgs(args));
  assert.equal(parseSelectedDownloadArgs([]), undefined);
  const result = spawnSync(process.execPath, [path.join(__dirname, 'env-manager.js'), 'download', 'dev', '--key', 'A'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout, /Downloading/);
});

test('writes only requested keys, exclusively, with private permissions', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selected-env-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const options = parseSelectedDownloadArgs(['--keys', 'GOOGLE_CLIENT_SECRET', '--output', path.join(dir, 'oauth.env')]);
  writeSelectedEnvFile(options, { GOOGLE_CLIENT_SECRET: 'test-only-value', UNRELATED_SECRET: 'must-not-copy' });
  assert.equal(fs.readFileSync(options.outputPath, 'utf8'), 'GOOGLE_CLIENT_SECRET="test-only-value"\n');
  if (process.platform !== 'win32') assert.equal(fs.statSync(options.outputPath).mode & 0o777, 0o600);
  assert.throws(() => writeSelectedEnvFile(options, { GOOGLE_CLIENT_SECRET: 'replacement' }));
  assert.match(fs.readFileSync(options.outputPath, 'utf8'), /test-only-value/);
});

test('missing selected keys leave no partial output and cannot resolve inherited keys', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selected-env-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const options = { selectedKeys: ['A', 'B'], outputPath: path.join(dir, 'env') };
  assert.throws(() => writeSelectedEnvFile(options, Object.assign(Object.create({ B: 'inherited' }), { A: 'present' })));
  assert.equal(fs.existsSync(options.outputPath), false);
});
