'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const esbuild = require('esbuild');

// Desktop's main entry runs outside app.asar. Its browser SDK must remain
// usable there without resolving a sibling archive as a Node module parent.
test('packaged browser service reaches its SDK transport without external package resolution', async () => {
  const source = path.resolve(__dirname, '../../api/src/services/core/open-browser-use-service.ts');
  const result = await esbuild.build({
    entryPoints: [source], bundle: true, platform: 'node', format: 'cjs', target: 'node22', write: false,
    plugins: [{ name: 'browser-service-fixture', setup(build) {
      build.onResolve({ filter: /^(\.\.\/\.\.\/utils\/(path-manager|browser-extension-runtime)|\.\/open-browser-use-worker)$/ }, args => ({ path: args.path, namespace: 'fixture' }));
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents:
        args.path.endsWith('path-manager') ? 'exports.PathManager={getUserDataPath:()=>"fixture-profile"};' :
        args.path.endsWith('browser-extension-runtime') ? 'exports.browserExtensionRuntime=()=>({host:{resolveConnection:async()=>({socketPath:"fixture-socket",token:"fixture-token"})}});' :
        'exports.OPEN_BROWSER_WORKER_SOURCE="";', loader: 'js' }));
    } }],
  });
  const module = { exports: {} };
  vm.runInNewContext(result.outputFiles[0].text, {
    module, exports: module.exports, Buffer, process, console,
    require(name) {
      if (name === 'node:net') return { createConnection() { throw new Error('SDK transport reached'); } };
      if (name === 'open-browser-use-sdk') throw new Error('Packaged dependency escaped bundle');
      return require(name);
    },
  }, { filename: '/fixture/app.asar.unpacked/main.cjs' });
  const service = new module.exports.OpenBrowserUseService();
  const invocation = { assertAdmitted: async () => {} };
  await assert.rejects(service.connectNew({ active: invocation }, invocation), /SDK transport reached/);
});
