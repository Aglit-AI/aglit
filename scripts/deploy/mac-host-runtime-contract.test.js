const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const deployScript = fs.readFileSync(
  path.join(__dirname, 'deploy-remote-mac-app.sh'),
  'utf8'
);

test('guest payload HTTP gateway is not the host iOS bridge bind', () => {
  assert.match(
    deployScript,
    /HOST_FANOUT_HTTP_GATEWAY="\$\{AGLIT_MANAGED_MAC_HTTP_GATEWAY:-\}"/
  );
  assert.doesNotMatch(
    deployScript,
    /HOST_FANOUT_HTTP_GATEWAY="\$\{AGLIT_HOST_IOS_BRIDGE_BIND:-\}"/
  );
});

test('physical Mac host runtimes do not require privileged process renicing', () => {
  const start = deployScript.indexOf('deploy_host_runtime_targets() {');
  const end = deployScript.indexOf('\ndeploy_host_runtime_targets\n', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);

  const hostRuntimeDeploy = deployScript.slice(start, end);
  assert.equal(
    (hostRuntimeDeploy.match(/'AGLIT_MANAGED_APP_RENICE': '0'/g) || []).length,
    2
  );
  assert.equal(
    (hostRuntimeDeploy.match(/'AGLIT_MANAGED_APP_NICE': '0'/g) || []).length,
    2
  );
  assert.equal((hostRuntimeDeploy.match(/'Nice': 0/g) || []).length, 2);
  assert.doesNotMatch(hostRuntimeDeploy, /'Nice': -20/);
});
