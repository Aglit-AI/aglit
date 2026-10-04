'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const asar = require('@electron/asar');

test('standalone storage worker resolves its helpers outside app.asar', async t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-storage-package-'));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const relativeCore = 'dist-electron/desktop-app/api/src/services/core';
  const sourceCore = path.resolve(__dirname, '../api/src/services/core');
  const workerName = 'sqlite-storage-worker.cjs';
  const workerSource = fs.readFileSync(path.join(sourceCore, workerName), 'utf8');
  const helpers = [...workerSource.matchAll(/require\(['"](\.\/[^'"]+\.cjs)['"]\)/g)]
    .map(match => match[1]);
  assert.ok(helpers.length > 0);
  const input = path.join(temporary, 'input');
  const core = path.join(input, relativeCore);
  fs.mkdirSync(core, { recursive: true });
  for (const name of [workerName, ...helpers]) {
    fs.copyFileSync(path.join(sourceCore, name), path.join(core, name));
  }
  const config = require('../electron-builder.config.cjs');
  const patterns = config.asarUnpack.filter(pattern => pattern.startsWith(relativeCore + '/'));
  const archive = path.join(temporary, 'app.asar');
  await asar.createPackageWithOptions(input, archive, {
    unpack: `{${patterns.map(pattern => path.join(input, pattern)).join(',')}}`,
  });
  t.after(() => asar.uncache(archive));
  const worker = path.join(`${archive}.unpacked`, relativeCore, workerName);
  assert.ok(fs.existsSync(worker));
  const standaloneRequire = createRequire(worker);
  for (const helper of helpers) {
    assert.equal(
      standaloneRequire.resolve(helper),
      fs.realpathSync(path.resolve(path.dirname(worker), helper))
    );
  }
});
