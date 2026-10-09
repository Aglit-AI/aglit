const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, 'deploy-remote-mac-app.sh'), 'utf8');
const launchers = [...source.matchAll(/def ensure_vm_launcher_display\(vm_name\):([\s\S]*?)\ndef assert_guest_display_capture_ready/g)];
const healthChecks = [...source.matchAll(/def assert_vm_launcher_loaded\(vm_name\):[\s\S]*?(?=\ndef ensure_vm_display)/g)];
assert.equal(launchers.length, 2);
assert.equal(healthChecks.length, 2);

for (let index = 0; index < 2; index++) {
  for (const populated of [false, true]) {
    test(`launcher ${index + 1} passes ${populated ? 'populated' : 'empty'} optional arguments under macOS Bash nounset`, () => {
      const invocation = launchers[index][1].split('\n').find(line => line.includes('"$tart_bin" run '))
        .replaceAll('{{', '{').replaceAll('}}', '}').replaceAll('{vm_name}', 'test-vm');
      const directory = fs.mkdtempSync('/tmp/aglit-launcher-arguments-');
      try {
        const script = `set -euo pipefail
tart() { printf '%s\\n' "$@"; }
tart_bin=tart
vm_name=test-vm
log_dir=${JSON.stringify(directory)}
tart_run_args=(${populated ? '--net-softnet "space argument"' : ''})
${invocation}
wait "$!"
`;
        const result = spawnSync('/bin/bash', ['-c', script], { encoding: 'utf8', timeout: 3000 });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(fs.readFileSync(path.join(directory, 'test-vm-vm-launcher.log'), 'utf8'),
          populated ? 'run\n--net-softnet\nspace argument\ntest-vm\n' : 'run\ntest-vm\n');
      } finally { fs.rmSync(directory, { recursive: true, force: true }); }
    });
  }

  test(`launcher ${index + 1} keeps a live Tart child running without the retired reserve helper`, () => {
    const loop = launchers[index][1].match(/  while kill -0 "\$tart_pid"[\s\S]*?\n  done/)[0];
    const script = `set -eu
checks=0
kill() { checks=$((checks + 1)); (( checks < 3 )); }
sleep() { :; }
tart() { printf unexpected-stop; }
tart_bin=tart
tart_pid=123
vm_name=tahoe-base
log_dir=/invalid
${loop.replaceAll('{vm_name}', 'tahoe-base')}
`;
    const result = spawnSync('bash', ['-c', script], { encoding: 'utf8', timeout: 3000 });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
  });

  for (const state of ['missing', 'waiting', 'running', 'timeout']) {
    test(`deploy path ${index + 1} handles ${state} startup service before guest operations`, () => {
      const fixture = `import os, re, subprocess
from types import SimpleNamespace
calls = []
state = ${JSON.stringify(state)}
def fake_run(command, **kwargs):
    calls.append(command)
    assert command == ['launchctl', 'print', f'gui/{os.getuid()}/ai.aglit.tahoe-base-vm']
    assert kwargs == dict(capture_output=True, text=True, timeout=15)
    if state == 'timeout':
        raise subprocess.TimeoutExpired(command, 15)
    return SimpleNamespace(returncode=1 if state == 'missing' else 0,
                           stdout=f'service = {{\\n\\tstate = {state}\\n}}')
subprocess.run = fake_run
def tart_get(name): return {'Running': True}
def run(command, **kwargs): calls.append(command)
def tart_shell(*args, **kwargs): raise AssertionError('unexpected fallback')
tart = 'tart'
GUEST_METADATA_TIMEOUT_SECONDS = 15
${healthChecks[index][0]}
try:
    ensure_vm_running('tahoe-base')
except (RuntimeError, subprocess.TimeoutExpired):
    assert state != 'running'
    assert len(calls) == 1, calls
else:
    assert state == 'running'
    assert len(calls) == 2, calls
    assert calls[1] == ['tart', 'exec', 'tahoe-base', '/bin/sh', '-lc', 'true']
`;
      const result = spawnSync('python3', ['-c', fixture], { encoding: 'utf8', timeout: 3000 });
      assert.equal(result.status, 0, result.stderr);
    });
  }
}
