'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');
const { compilePipelineConfig } = require('./pipeline-config.cjs');
const { ancestors } = require('../../../scripts/deploy/cli-device-acceptance-report.cjs');

const file = path.resolve(__dirname, '../../cli/.aglit/pipelines.yaml');
const document = YAML.parseDocument(fs.readFileSync(file, 'utf8'), { uniqueKeys: true, maxAliasCount: 0 });
assert.equal(document.errors.length, 0);
const { nodes } = compilePipelineConfig(document.toJS({ maxAliasCount: 0 }));
const byKey = new Map(nodes.map(node => [node.key, node]));

for (const branch of ['mac', 'windows']) {
  test(`${branch} verifies Desktop and CLI staging before admitting production`, () => {
    const build = byKey.get(`${branch}/build`);
    const desktop = byKey.get(`${branch}/${branch === 'mac' ? 'staging-agle' : 'staging-windows'}`);
    const verifyDesktop = byKey.get(`${branch}/${branch === 'mac' ? 'verify-staging-agle' : 'verify-staging'}`);
    const cli = byKey.get(`${branch}/staging-cli`);
    const verifyCli = byKey.get(`${branch}/verify-cli-staging`);
    const paired = byKey.get('paired-cli-staging');
    const production = byKey.get(`${branch}/production`);

    assert.deepEqual(build.needs, []);
    assert.equal(build.packageSource, 'packages/desktop-app');
    assert.equal(desktop.employeeId, build.employeeId);
    assert.equal(verifyDesktop.employeeId, build.employeeId);
    for (const stage of [desktop, cli]) assert.equal(stage.command, 'deploy:staging');
    for (const workflow of [verifyDesktop, verifyCli]) assert.equal(workflow.command, 'deploy:staging-verify');
    assert.deepEqual(desktop.needs, [build.key]);
    assert.deepEqual(verifyDesktop.needs, [desktop.key]);
    assert.deepEqual(cli.needs, [verifyDesktop.key]);
    assert.deepEqual(verifyCli.needs, [cli.key]);
    assert.ok(paired.needs.includes(verifyCli.key));
    assert.ok(ancestors({ nodes }, production).some(node => node.key === paired.key));
    assert.equal(production.employeeId, build.employeeId);
    assert.equal(production.command, 'deploy');
    assert.equal(production.manualApproval, true);
    assert.equal(production.enabledByDefault, false);
  });
}
