const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

test('native bootstrap resolves the exact account and sends only its configuration over SSH', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'windows-native-bootstrap-'));
  try {
    const scripts = path.join(root, 'scripts/deploy');
    fs.mkdirSync(scripts, { recursive: true });
    for (const name of ['bootstrap-remote-windows-host.sh', 'bootstrap-managed-windows-host.ps1',
      'ensure-managed-windows-host-ssh.ps1', 'managed-device-registry.mts',
      'managed-device-identity-secrets.mjs', 'managed-device-gcloud-auth.mjs']) {
      fs.copyFileSync(path.join(__dirname, name), path.join(scripts, name));
    }
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    const identityRoot = path.join(root, 'identities');
    const identityPath = path.join(identityRoot, 'native-test');
    fs.mkdirSync(identityPath, { recursive: true });
    fs.writeFileSync(path.join(identityPath, 'app-rsa-key.pem'), privateKey, { mode: 0o600 });
    const registryPath = path.join(root, 'packages/public-api/src/worker/managed-device-registry.json');
    fs.mkdirSync(path.dirname(registryPath), { recursive: true });
    const device = { deviceId: 'native-test', deviceName: 'Native Test', tags: [], platform: 'win',
      rolloutEnabled: true, runtimeTarget: 'host', dns: 'native-test.invalid', workspaces: [],
      deviceIdentity: { publicKey, publicKeyFingerprint: crypto.createHash('sha256')
        .update(crypto.createPublicKey(publicKey).export({ type: 'spki', format: 'der' })).digest('hex') } };
    fs.writeFileSync(registryPath, JSON.stringify([device]));
    const bin = path.join(root, 'bin'), capture = path.join(root, 'ssh.json');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'ssh'), `#!${process.execPath}\nconst fs=require('node:fs');fs.writeFileSync(process.env.CAPTURE,JSON.stringify({args:process.argv.slice(2),source:fs.readFileSync(0,'utf8')}));\n`, { mode: 0o755 });
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, CAPTURE: capture,
      AGLIT_MANAGED_DEVICE_IDENTITY_ROOT: identityRoot, AGLIT_MANAGED_DEVICE_IDENTITY_SECRET_RESTORE: '0' };
    const run = args => spawnSync('bash', [path.join(scripts, 'bootstrap-remote-windows-host.sh'), ...args], { env, encoding: 'utf8' });
    const result = run(['--device-id', 'native-test', '--wifi-profile', "Allen's network"]);
    assert.equal(result.status, 0, result.stderr);
    const request = JSON.parse(fs.readFileSync(capture, 'utf8'));
    assert.ok(request.args.includes('aglit@native-test.invalid'));
    assert.ok(!request.args.join(' ').includes(privateKey));
    const encoded = request.source.match(/FromBase64String\('([^']+)'\)/)[1];
    const config = JSON.parse(Buffer.from(encoded, 'base64').toString());
    assert.equal(config.ManagedDeviceId, 'native-test');
    assert.equal(config.HostUser, 'aglit');
    assert.equal(config.WifiProfileName, "Allen's network");
    assert.equal(Buffer.from(config.ManagedDevicePrivateKeyBase64, 'base64').toString(), privateKey);

    fs.rmSync(capture);
    device.runtimeTarget = 'vm'; device.vmName = 'Existing Test';
    fs.writeFileSync(registryPath, JSON.stringify([device]));
    const rejected = run(['--device-id', 'native-test']);
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /requires a registered host runtime/);
    assert.equal(fs.existsSync(capture), false, 'non-native target must have no SSH side effects');
    assert.notEqual(run(['--device-id', 'native-test', '--unexpected']).status, 0);
    assert.equal(fs.existsSync(capture), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
