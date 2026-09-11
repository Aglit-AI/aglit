const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { spawnSync } = require('node:child_process');

const deployScript = fs.readFileSync(path.join(__dirname, 'deploy-remote-mac-app.sh'), 'utf8');

test('normal fleet selection cannot enter interrupting physical-host installation', () => {
  const start = deployScript.indexOf('# Physical-host installation still stops');
  const end = deployScript.indexOf('GUEST_IOS_DEVICE_TARGET_COUNT=', start);
  assert.ok(start > 0 && end > start);
  assert.ok(
    end < deployScript.indexOf('disable_remote_physical_host_managed_runtime_for_vm_target()')
  );
  const guard = deployScript.slice(start, end);
  for (const hostCount of ['1', '2']) {
    const result = spawnSync('bash', ['-c', guard + '\nprintf reached-host-mutation'], {
      encoding: 'utf8',
      env: { ...process.env, HOST_TARGET_COUNT: hostCount, ALLOW_ACTIVE_WEBRTC_PROMOTION: '0' },
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /refusing normal rollout before host mutations/);
  }
  for (const [hostCount, maintenance] of [
    ['0', '0'],
    ['1', '1'],
  ]) {
    const result = spawnSync('bash', ['-c', guard + '\nprintf reached-authorized-path'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOST_TARGET_COUNT: hostCount,
        ALLOW_ACTIVE_WEBRTC_PROMOTION: maintenance,
      },
    });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, 'reached-authorized-path');
  }
});

test('guest payload HTTP gateway is not the host iOS bridge bind', () => {
  assert.match(deployScript, /HOST_FANOUT_HTTP_GATEWAY="\$\{AGLIT_MANAGED_MAC_HTTP_GATEWAY:-\}"/);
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
  assert.equal((hostRuntimeDeploy.match(/'AGLIT_MANAGED_APP_RENICE': '0'/g) || []).length, 2);
  assert.equal((hostRuntimeDeploy.match(/'AGLIT_MANAGED_APP_NICE': '0'/g) || []).length, 2);
  assert.equal((hostRuntimeDeploy.match(/'Nice': 0/g) || []).length, 2);
  assert.doesNotMatch(hostRuntimeDeploy, /'Nice': -20/);
});
