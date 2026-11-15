'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');
const { compilePipelineConfig } = require('./pipeline-config.cjs');
const { ancestors } = require('../../../scripts/deploy/cli-device-acceptance-report.cjs');

for (const branch of ['staging-mac', 'staging-windows']) {
  test(`${branch} verifies its own publication before independently held production`, () => {
    const file = path.resolve(__dirname, '../../cli/.aglit/pipelines.yaml');
    const document = YAML.parseDocument(fs.readFileSync(file, 'utf8'), { uniqueKeys: true, maxAliasCount: 0 });
    assert.equal(document.errors.length, 0);
    const { nodes } = compilePipelineConfig(document.toJS({ maxAliasCount: 0 }));
    const run = { nodes };
    const byKey = new Map(nodes.map(node => [node.key, node]));
    const key = name => `${branch}/${name}`;
    const build = byKey.get(key('build'));
    const ready = byKey.get(key('ready'));
    const publish = byKey.get(key('publish'));
    const verify = byKey.get(key('verify-staging'));
    const production = byKey.get(key('production'));

    assert.equal(nodes.length, ready ? 10 : 8);
    assert.deepEqual(build.needs, []);
    if (ready) {
      assert.deepEqual(ready.needs, [build.key]);
      assert.equal(ready.command, 'deploy:staging-check');
      assert.equal(ready.platform, 'darwin');
    }
    assert.deepEqual(publish.needs, [(ready ?? build).key]);
    assert.equal(publish.command, 'deploy:staging');
    assert.deepEqual(verify.needs, [publish.key]);
    assert.equal(verify.workflow, true);
    assert.equal(verify.command, 'deploy:staging-verify');
    assert.deepEqual(production.needs, [(ready ? build : verify).key]);
    assert.equal(production.command, 'deploy');
    assert.equal(production.manualApproval, true);
    assert.equal(production.enabledByDefault, false);
    for (const node of [build, publish, verify, production]) assert.equal(node.platform, 'darwin');

    const predecessors = ancestors(run, verify);
    assert.deepEqual(predecessors.filter(node => node.command === 'deploy:staging').map(node => node.key), [publish.key]);
    assert.ok(predecessors.every(node => node.branch === branch));
    assert.equal(predecessors.some(node => node.key === build.key), true);
    if (ready) assert.equal(predecessors.some(node => node.key === ready.key), true);

    // Dependency readiness does not open the manual gate.
    assert.equal(production.enabledByDefault, false);
  });
}
