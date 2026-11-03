'use strict';
// Runs the unmodified upstream policy engine with synthetic users/nodes only.
// No production registration, system Tailscale state or employee identity is used.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const yaml = require('../../sync/types-tooling.cjs').load('yaml');

const port = () => new Promise((resolve, reject) => {
  const server = net.createServer(); server.once('error', reject);
  server.listen(0, '127.0.0.1', () => { const value = server.address().port; server.close(error => error ? reject(error) : resolve(value)); });
});
async function main() {
  const { values } = parseArgs({ options: { binary: { type: 'string' }, 'upstream-config': { type: 'string' } }, strict: true });
  if (!values.binary || !values['upstream-config']) throw Error('Use --binary VERIFIED_HEADSCALE --upstream-config MATCHING_RELEASE_CONFIG');
  const binary = fs.realpathSync(values.binary);
  const version = spawnSync(binary, ['version'], { encoding: 'utf8', timeout: 5000 });
  if (version.status !== 0 || !version.stdout.includes('v0.29.7')) throw Error('This evaluation is pinned to upstream Headscale v0.29.7');
  const parent = path.join(os.homedir(), '.aglit-ai/pipelines/development/headscale-evaluation');
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const root = fs.mkdtempSync(path.join(parent, 'run-')); fs.chmodSync(root, 0o700);
  const socketDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-')); fs.chmodSync(socketDirectory, 0o700);
  // macOS's UNIX socket pathname limit is small; use a private short directory.
  const socketPath = path.join(socketDirectory, 's');
  if (Buffer.byteLength(socketPath) > 100) throw Error('Temporary directory path too long for an isolated Headscale socket');
  const cfg = yaml.parse(fs.readFileSync(values['upstream-config'], 'utf8'));
  cfg.server_url = 'http://127.0.0.1:' + await port(); cfg.listen_addr = new URL(cfg.server_url).host;
  cfg.metrics_listen_addr = '127.0.0.1:' + await port(); cfg.grpc_listen_addr = '127.0.0.1:' + await port();
  cfg.unix_socket = socketPath; cfg.unix_socket_permission = '0600'; cfg.disable_check_updates = true;
  cfg.noise.private_key_path = path.join(root, 'noise.key'); cfg.database.sqlite.path = path.join(root, 'db.sqlite');
  cfg.dns.magic_dns = false; cfg.dns.override_local_dns = false; cfg.dns.nameservers = { global: [], split: {} };
  cfg.derp.server.enabled = false; cfg.derp.urls = []; cfg.derp.paths = [path.join(root, 'derp.yaml')]; cfg.derp.auto_update_enabled = false;
  // A nonempty map is required even for policy-only evaluation. No real clients
  // are enrolled and this intentionally nonfunctional relay is never contacted.
  fs.writeFileSync(cfg.derp.paths[0], 'regions:\n  999:\n    regionid: 999\n    regioncode: fixture\n    regionname: Policy evaluation only\n    nodes:\n      - name: fixture\n        regionid: 999\n        hostname: relay.invalid\n        ipv4: 127.0.0.1\n        stunport: -1\n        derpport: 443\n', { mode: 0o600 });
  const policy = require('./owner-policy.cjs').ownerSshPolicy(['alice', 'bob']);
  cfg.policy = { mode: 'file', path: path.join(root, 'policy.json') };
  fs.writeFileSync(cfg.policy.path, JSON.stringify(policy), { mode: 0o600 });
  const config = path.join(root, 'config.yaml'); fs.writeFileSync(config, yaml.stringify(cfg), { mode: 0o600 });
  const command = (args, expectSuccess = true) => {
    const result = spawnSync(binary, ['-c', config, '-o', 'json', ...args], { encoding: 'utf8', timeout: 7000, maxBuffer: 128 * 1024 });
    if (result.error || result.signal || (expectSuccess && result.status !== 0)) throw Error('Upstream command failed: ' + args.slice(0, 2).join(' ') + '\n' + result.stderr + result.stdout);
    return result;
  };
  command(['configtest']);
  let log = ''; const child = spawn(binary, ['-c', config, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const capture = bytes => { log = (log + bytes).slice(-32768); };
  child.stdout.on('data', capture); child.stderr.on('data', capture);
  let spawnError; child.on('error', error => { spawnError = error; });
  try {
    let ready = false;
    for (let i = 0; i < 50; i++) {
      if (spawnError || child.exitCode !== null) throw spawnError || Error('Headscale exited before readiness');
      try { const response = await fetch(cfg.server_url + '/health', { signal: AbortSignal.timeout(500) }); await response.body?.cancel(); if (response.ok) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!ready) throw Error('Isolated Headscale did not become ready');
    for (const user of ['alice', 'bob']) command(['users', 'create', user]);
    for (const [user, name] of [['alice', 'alice-one'], ['alice', 'alice-two'], ['bob', 'bob-one']]) {
      const id = 'hskey-authreq-' + crypto.randomBytes(18).toString('base64url');
      command(['debug', 'create-node', '--name', name, '--user', user, '--key', id]);
      command(['auth', 'register', '--user', user, '--auth-id', id]);
    }
    const nodes = JSON.parse(command(['nodes', 'list']).stdout);
    const address = name => { const node = nodes.find(value => value.name === name); const ip = node?.ip_addresses?.find(value => !value.includes(':')); if (!ip) throw Error('Fixture address missing'); return ip; };
    const alice = address('alice-one'), own = address('alice-two'), other = address('bob-one');
    // These are evaluated by Headscale itself against its live fixture database.
    policy.tests = [
      { src: alice, proto: 'tcp', accept: [own + ':22'], deny: [other + ':22', own + ':80', own + ':443'] },
      { src: other, proto: 'tcp', deny: [alice + ':22', own + ':22'] },
      { src: alice, proto: 'udp', deny: [own + ':22'] },
    ];
    fs.writeFileSync(cfg.policy.path, JSON.stringify(policy), { mode: 0o600 });
    command(['policy', 'check', '--file', cfg.policy.path]);
    const invalid = path.join(root, 'invalid.json');
    fs.writeFileSync(invalid, JSON.stringify({ ...policy, tests: [{ src: alice, proto: 'tcp', accept: [other + ':22'] }] }), { mode: 0o600 });
    const negative = command(['policy', 'check', '--file', invalid], false);
    if (negative.status === 0) throw Error('Upstream policy assertions did not catch cross-owner access');
    const results = { headscale: 'v0.29.7', scope: 'real upstream policy engine; synthetic nodes, no client/relay traffic',
      same_owner_tcp_22: 'allowed', cross_owner_tcp_22: 'denied', other_tcp_ports: 'denied', udp_22: 'denied', intentionally_wrong_assertion: 'rejected', artifacts: root };
    fs.writeFileSync(path.join(root, 'results.json'), JSON.stringify(results, null, 2) + '\n', { mode: 0o600 });
    console.log(JSON.stringify(results, null, 2));
  } finally {
    if (child.exitCode === null && !spawnError) {
      child.kill('SIGTERM');
      await new Promise(resolve => { const kill = setTimeout(() => child.kill('SIGKILL'), 2000); child.once('exit', () => { clearTimeout(kill); resolve(); }); });
    }
    fs.writeFileSync(path.join(root, 'headscale.log'), log, { mode: 0o600 });
    fs.rmSync(socketDirectory, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
