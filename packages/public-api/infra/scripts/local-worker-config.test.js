'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { prepareLocalWorkerConfig } = require('./local-worker-config');

const release = '[build]\ncommand = "node ../../scripts/deploy/verify-public-api-release-source.cjs"\n[[durable_objects.bindings]]\nname = "ACCESS"\n';

test('isolated config keeps bindings and remote mode retains publication provenance', () => {
  assert.equal(prepareLocalWorkerConfig(release, false), release);
  const local = prepareLocalWorkerConfig(release, true);
  assert.ok(!local.includes('command ='));
  assert.ok(local.includes('[[durable_objects.bindings]]\nname = "ACCESS"'));
  assert.equal(prepareLocalWorkerConfig(local, true), local);
  const otherBuild = release.replace('verify-public-api-release-source.cjs', 'compile-worker.cjs');
  assert.equal(prepareLocalWorkerConfig(otherBuild, true), otherBuild);
});

test('local startup writes separate public/proxy configs without mutating source; remote retains guard', () => {
  const script = fs.readFileSync(path.join(__dirname, 'dev-local.js'), 'utf8');
  const from = script.indexOf('function resolveWorkerConfigPath(');
  const to = script.indexOf('function loadEnvFile(', from);
  for (const isolated of [true, false]) {
    const writes = new Map();
    const context = vm.createContext({
      __dirname, path, prepareLocalWorkerConfig,
      isolateLocalKv: isolated, isProdMode: !isolated, useRemoteKv: false,
      resolveRemoteAccessAssetsDir: () => 'remote-access-dev-dist',
      fs: { readFileSync: () => release, writeFileSync: (file, body) => writes.set(file, body) },
    });
    vm.runInContext(script.slice(from, to), context);
    for (const worker of [{name:'public-api',config:'wrangler.toml'}, {name:'subdomain-proxy',config:'wrangler-subdomain-proxy.toml'}]) {
      const output = context.resolveWorkerConfigPath(worker);
      if (isolated) {
        assert.ok(output.endsWith('.dev.toml'));
        assert.equal(writes.get(output), prepareLocalWorkerConfig(release, true));
      } else {
        assert.ok(output.endsWith(worker.config));
        assert.equal(writes.size, 0);
      }
    }
  }
});