'use strict';
// Run with Node 24+ and --experimental-vm-modules. The whole real tool is loaded;
// only DI/BaseTool, clock delay and updater/native I/O are explicit doubles.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {stripTypeScriptTypes} = require('node:module');
assert.equal(typeof vm.SourceTextModule, 'function', 'Use --experimental-vm-modules');
const baseline = process.argv.includes('--baseline');
assert(process.argv.slice(2).every(arg => arg === '--baseline'));
const filename = path.resolve(__dirname, '../../packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/update-system-tool.ts');
const source = stripTypeScriptTypes(fs.readFileSync(filename, 'utf8'), {mode: 'strip', sourceUrl: filename});
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-manual-check-'));
const archive = path.join(directory, 'pending.zip');
fs.writeFileSync(archive, 'owned pending archive fixture', {mode: 0o600, flag: 'wx'});
const fd = fs.openSync(archive, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
const held = fs.fstatSync(fd), originalBytes = fs.readFileSync(fd);
let passed = 0;

async function toolFor(service) {
  const context = vm.createContext({console, setTimeout: callback => setTimeout(callback, 0)});
  class BaseTool {
    logExecution() {}
    createSuccessResult(value) { return {isError: false, structuredContent: value}; }
    createErrorResult(message) { return {isError: true, message}; }
  }
  const module = new vm.SourceTextModule(source, {context, identifier: filename});
  await module.link(specifier => {
    if (specifier === 'tsyringe') return new vm.SyntheticModule(['container'], function () {
      this.setExport('container', {resolve() { if (!service) throw Error('fixture-no-service'); return service; }});
    }, {context});
    assert.equal(specifier, '../../base-tool');
    return new vm.SyntheticModule(['BaseTool'], function () { this.setExport('BaseTool', BaseTool); }, {context});
  });
  await module.evaluate();
  return new module.namespace.UpdateSystemTool();
}

async function check(name, initial, change, expectedCalls, expectedVersion, expectedDownloaded) {
  const state = {...initial}, calls = {check: 0, download: 0, install: 0};
  const pending = initial.updateDownloaded ? {archive, version: initial.version} : null;
  const service = {
    pending,
    getUpdateStatus: () => ({...state}),
    async checkForUpdates() { calls.check++; if (change) await change(state); },
    async downloadUpdate() { calls.download++; },
    installUpdate() { calls.install++; return true; },
  };
  const result = await (await toolFor(service)).execute({action: 'update', updateAction: 'check'});
  assert.equal(calls.check, expectedCalls, name);
  assert.equal(calls.download, 0, name);
  assert.equal(calls.install, 0, name);
  assert.equal(service.pending, pending, name);
  assert.equal(fs.readFileSync(archive).equals(originalBytes), true, name);
  const after = fs.fstatSync(fd);
  assert.equal(after.dev, held.dev); assert.equal(after.ino, held.ino); assert.equal(after.size, held.size);
  if (expectedVersion === 'error') assert.equal(result.isError, true, name);
  else {
    assert.equal(result.isError, false, name);
    assert.equal(result.structuredContent.availableVersion, expectedVersion, name);
    assert.equal(result.structuredContent.updateDownloaded, expectedDownloaded, name);
  }
  passed++;
}

void (async () => {
  try {
    const idle = {isChecking: false, isDownloading: false, updateDownloaded: false};
    const downloaded = {...idle, updateDownloaded: true, version: '5.0.14275'};
    // D intentionally reports the pending version until a newer download verifies.
    // Checking must still reach its service once; this tool performs no transfer.
    await check('older pending with newer public offer', downloaded, state => { state.offeredVersion = '5.0.14929'; }, baseline ? 0 : 1, '5.0.14275', true);
    await check('same pending offer', downloaded, null, baseline ? 0 : 1, '5.0.14275', true);
    await check('new offer without pending archive', idle, state => { state.version = '5.0.14929'; }, 1, '5.0.14929', false);
    await check('existing check stays owned', {...idle, isChecking: true}, null, 0, undefined, false);
    await check('disabled service reports no offer', idle, null, 1, undefined, false);
    await check('failed service check is reported', idle, () => { throw Error('fixture-offline'); }, 1, 'error');
    const absent = await (await toolFor(null)).execute({action: 'update', updateAction: 'check'});
    assert.equal(absent.isError, true); assert.match(absent.message, /service is not available/); passed++;
    const invalid = await (await toolFor({})).execute({action: 'update', updateAction: 'unknown'});
    assert.equal(invalid.isError, true); passed++;
    console.log(JSON.stringify({passed, baseline, realToolModule: true, pendingArchiveUnchanged: true, explicitDownloadInstallCalls: 0,
      boundariesDoubled: ['DI/BaseTool', 'timer delay', 'updater/native service'], nativeDeviceActions: 0}));
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(archive);
    fs.rmdirSync(directory);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
