'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');
const asar = require('@electron/asar');
const { FileMatcher, copyFiles } = require('app-builder-lib/out/fileMatcher');
const { stageMainRuntimeResources } = require('./build-electron-main');
const { validateMainFile, validateMainFromAsar } = require('./validate-electron-main-bundle');

for (const [skillName, exportName] of [
  ['agent-configuration', 'ROOT_AGENT_CONFIGURATION_SKILL'],
  ['employee-email-setup', 'ROOT_EMPLOYEE_EMAIL_SKILL'],
]) {
  const skillPath = `skills/${skillName}/SKILL.md`;
  const mainEntry = 'dist-electron/desktop-app/electron/main.js';
  const skillSource = path.resolve(__dirname, '../../root-workspace', skillPath);
  const moduleSource = path.resolve(__dirname, `../../root-workspace/${skillName}.cjs`);

  function temporaryDirectory(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-electron-resource-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  async function bundleConfiguration(dir) {
    const entry = path.join(dir, 'main.js');
    await esbuild.build({
      entryPoints: [moduleSource],
      outfile: entry,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      logLevel: 'silent',
    });
    return entry;
  }

  test(`${skillName}: inlined skill boots only with its sibling resource`, async t => {
    const dir = temporaryDirectory(t);
    const main = await bundleConfiguration(dir);
    assert.throws(() => require(main), { code: 'ENOENT' });
    assert.throws(() => validateMainFile(main), /runtime resource unavailable/);
    stageMainRuntimeResources(dir);
    validateMainFile(main);
    assert.deepEqual(fs.readFileSync(path.join(dir, skillPath)), fs.readFileSync(skillSource));
    assert.equal(require(main)[exportName].content, require(moduleSource)[exportName].content);
    t.after(() => {
      delete require.cache[main];
    });
    fs.writeFileSync(path.join(dir, skillPath), '');
    assert.throws(() => validateMainFile(main), /runtime resource .* is empty/);
  });

  test(`${skillName}: packaging preserves only the required Markdown resource`, async t => {
    const dir = temporaryDirectory(t);
    const config = require('../electron-builder.config.cjs');
    const resourceDir = path.posix.join(path.posix.dirname(mainEntry), `skills/${skillName}`);
    const fileSet = config.files.find(item => typeof item === 'object' && item.to === resourceDir);
    assert.ok(fileSet, 'required resource must have a packaging file set');
    const from = path.join(dir, fileSet.from);
    fs.mkdirSync(from, { recursive: true });
    stageMainRuntimeResources(path.join(dir, path.posix.dirname(mainEntry)));
    const resource = path.join(from, 'SKILL.md');
    const matcher = new FileMatcher(
      from,
      path.join(dir, 'packed', fileSet.to),
      x => x,
      fileSet.filter
    );
    const filter = matcher.createFilter();
    assert.equal(filter(resource, fs.statSync(resource)), true);
    const unrelated = path.join(from, 'unrelated.md');
    fs.writeFileSync(unrelated, 'unrelated');
    assert.equal(filter(unrelated, fs.statSync(unrelated)), false);
    await copyFiles([matcher], null, false);
    assert.equal(fs.existsSync(path.join(matcher.to, 'unrelated.md')), false);
    assert.deepEqual(
      fs.readFileSync(path.join(matcher.to, 'SKILL.md')),
      fs.readFileSync(skillSource)
    );
  });

  test(`${skillName}: archive rejects a missing sibling despite a dependency copy`, async t => {
    const dir = temporaryDirectory(t);
    const input = path.join(dir, 'input');
    const mainDir = path.join(input, path.posix.dirname(mainEntry));
    fs.mkdirSync(mainDir, { recursive: true });
    await bundleConfiguration(mainDir);
    stageMainRuntimeResources(mainDir);
    const dependencyResource = path.join(input, 'node_modules/@aglit-ai/root-workspace', skillPath);
    fs.mkdirSync(path.dirname(dependencyResource), { recursive: true });
    fs.copyFileSync(skillSource, dependencyResource);
    const archive = path.join(dir, 'app.asar');
    await asar.createPackageWithOptions(input, archive, {
      unpackDir: 'dist-electron/desktop-app/electron',
    });
    t.after(() => asar.uncache(archive));
    validateMainFromAsar(archive);
    validateMainFromAsar(archive, mainEntry.replace(/\//g, '\\'));
    const sibling = path.join(`${archive}.unpacked`, path.posix.dirname(mainEntry), skillPath);
    fs.rmSync(sibling);
    assert.throws(() => validateMainFromAsar(archive), /runtime resource unavailable/);
  });
}
