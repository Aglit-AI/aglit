#!/usr/bin/env node
'use strict';
// Local deployment guards only. Official Lego owns all DNS01 provider operations.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const tls = require('node:tls');
const {spawnSync, execFileSync} = require('node:child_process');
const ROOT = path.join(os.homedir(), '.aglit-ai/development/private-dev-access');
const STATE = path.join(ROOT, 'private');
const LEGO = path.join(STATE, 'lego');
const LEASE = path.join(STATE, '.lego-renewal-lease');
const TOKEN = path.join(STATE, 'cloudflare-dns-token');
const TARGET = `gui/${process.getuid()}/ai.aglit.development.tls-gateway`;
const certPath = path.join(STATE, 'aglit.ai.crt');
const keyPath = path.join(STATE, 'aglit.ai.key');
function owner(file, directory = false) {
  const s = fs.lstatSync(file);
  if (s.isSymbolicLink() || s.uid !== process.getuid() || s.mode & 0o077 ||
      (directory ? !s.isDirectory() : !s.isFile() || s.nlink !== 1) || fs.realpathSync(file) !== file)
    throw Error('Private owner-only canonical state required');
}
function pair(certFile, keyFile) {
  owner(certFile); owner(keyFile);
  const cert = new crypto.X509Certificate(fs.readFileSync(certFile));
  if ((cert.subjectAltName || '').split(', ').sort().join('|') !== 'DNS:*.aglit.ai|DNS:aglit.ai' ||
      !cert.checkPrivateKey(crypto.createPrivateKey(fs.readFileSync(keyFile)))) throw Error('Exact wildcard pair required');
  const expires = Date.parse(cert.validTo);
  if (Date.parse(cert.validFrom) > Date.now() + 300000 || !Number.isFinite(expires)) throw Error('Invalid certificate validity');
  return {fingerprint: cert.fingerprint256, expiresAt: new Date(expires).toISOString(),
    due: expires - Date.now() <= 30 * 86400000, remainingDays: Math.floor((expires - Date.now()) / 86400000)};
}
function run(binary, args, options = {}) {
  const result = spawnSync(binary, args, {stdio: 'ignore', timeout: 30 * 60000, ...options});
  if (result.error || result.status !== 0) throw Error('Owned vendor/service operation failed');
}
function leaf(servername) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({host: '127.0.0.1', port: 58443, servername, rejectUnauthorized: true}, () => {
      const fingerprint = socket.getPeerCertificate().fingerprint256;
      socket.end(); resolve(fingerprint);
    });
    socket.setTimeout(8000, () => socket.destroy(Error('TLS verification timeout')));
    socket.once('error', reject);
  });
}
function replace(file, bytes) {
  const staged = path.join(path.dirname(file), path.basename(file) + '.' + crypto.randomBytes(8).toString('hex') + '.next');
  fs.writeFileSync(staged, bytes, {mode: 0o600, flag: 'wx'});
  fs.renameSync(staged, file);
}
async function main() {
  if (process.platform !== 'darwin' || !['--check', '--renew'].includes(process.argv[2]) || process.argv.length !== 3)
    throw Error('Use --check or --renew on original gateway host');
  process.umask(0o077);
  owner(ROOT, true); owner(STATE, true); owner(LEGO, true);
  const hostFile = path.join(STATE, 'renewal-host.json');
  owner(hostFile);
  const host = JSON.parse(fs.readFileSync(hostFile, 'utf8'));
  const hardware = execFileSync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {encoding: 'utf8', timeout: 10000});
  const uuid = hardware.match(/"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]+)"/)?.[1];
  if (host.version !== 1 || !uuid || uuid !== host.platformUuid) throw Error('Original renewal host required');
  const gatewayPath = path.join(ROOT, 'gateway.json'); owner(gatewayPath);
  const gateway = JSON.parse(fs.readFileSync(gatewayPath, 'utf8'));
  if (gateway.devCertFile !== certPath || gateway.devKeyFile !== keyPath || gateway.tlsPort !== 58443)
    throw Error('Owned gateway wildcard configuration required');
  const verifyStage = Number.isInteger(gateway.stagingPort);
  if (verifyStage && (gateway.stagingCertFile !== certPath || gateway.stagingKeyFile !== keyPath))
    throw Error('Enabled staging must use the same wildcard pair');
  const consoleCertificate = await require('./renew-console-certificate.cjs').refreshConsoleCertificate(process.argv[2], gateway);
  const current = pair(certPath, keyPath);
  const receipt = value => {
    const receiptPath = path.join(STATE, 'lego-renewal-receipt.json');
    try { fs.lstatSync(receiptPath); owner(receiptPath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    replace(receiptPath, Buffer.from(JSON.stringify({version: 1, at: new Date().toISOString(), ...value}, null, 2)));
    return value;
  };
  if (process.argv[2] === '--check') return {action: 'check', ...current, consoleCertificate};
  // Exit before credentials, provider setup, account network calls or gateway work.
  if (!current.due) return receipt({action: 'not-due', ...current, consoleCertificate});
  fs.mkdirSync(LEASE, {mode: 0o700}); // Never steal a prior/crashed lease.
  fs.writeFileSync(path.join(LEASE, 'owner.json'), JSON.stringify({pid: process.pid, at: new Date().toISOString()}), {mode: 0o600});
  let success = false;
  try {
    owner(TOKEN);
    const beforeLegacy = await leaf('console.aglit.app');
    run('/bin/launchctl', ['print', TARGET], {timeout: 10000});
    const cleanEnv = {HOME: os.homedir(), PATH: '/opt/homebrew/bin:/usr/bin:/bin', CF_DNS_API_TOKEN_FILE: TOKEN};
    run('/opt/homebrew/bin/lego', ['--log.level', 'error', 'run', '--path', LEGO,
      '--email', 'allen@aglit.ai', '--server', 'letsencrypt', '--key-type', 'RSA2048',
      '--cert.name', 'aglit.ai', '--domains', 'aglit.ai', '--domains', '*.aglit.ai',
      '--dns', 'cloudflare', '--renew-days', '30', '--ari-disable', '--force-cert-domains'], {env: cleanEnv});
    const nextCert = path.join(LEGO, 'certificates/aglit.ai.crt');
    const nextKey = path.join(LEGO, 'certificates/aglit.ai.key');
    const next = pair(nextCert, nextKey);
    if (next.due || Date.parse(next.expiresAt) <= Date.parse(current.expiresAt)) throw Error('Vendor returned no valid renewal');
    const oldCert = fs.readFileSync(certPath), oldKey = fs.readFileSync(keyPath);
    fs.writeFileSync(path.join(LEASE, 'previous.crt'), oldCert, {mode: 0o600, flag: 'wx'});
    fs.writeFileSync(path.join(LEASE, 'previous.key'), oldKey, {mode: 0o600, flag: 'wx'});
    // Running gateway keeps the old in-memory pair until both replacements exist.
    // The lease and backup survive a crash between the two atomic file renames.
    try {
      replace(keyPath, fs.readFileSync(nextKey)); replace(certPath, fs.readFileSync(nextCert));
      run('/bin/launchctl', ['kickstart', '-k', TARGET], {timeout: 10000});
      await new Promise(resolve => setTimeout(resolve, 1500));
      if (await leaf('dev.aglit.ai') !== next.fingerprint || await leaf('console.aglit.app') !== beforeLegacy ||
          verifyStage && await leaf('staging.aglit.ai') !== next.fingerprint)
        throw Error('New SNI or legacy verification failed');
    } catch {
      replace(keyPath, oldKey); replace(certPath, oldCert);
      run('/bin/launchctl', ['kickstart', '-k', TARGET], {timeout: 10000});
      await new Promise(resolve => setTimeout(resolve, 1500));
      if (await leaf('dev.aglit.ai') !== current.fingerprint || await leaf('console.aglit.app') !== beforeLegacy ||
          verifyStage && await leaf('staging.aglit.ai') !== current.fingerprint)
        throw Error('Rollback verification failed; private lease retained');
      throw Error('Renewal adoption failed; previous pair restored; private lease retained');
    }
    const result = receipt({action: 'renewed', ...next, legacyPreserved: true});
    success = true; return result;
  } finally {
    if (success) fs.rmSync(LEASE, {recursive: true});
    // Any failure retains only this task's lease for explicit recovery. Lego owns
    // TXT cleanup; never remove unrelated DNS records or retry unknown outcomes.
  }
}
if (require.main === module) main().then(result => console.log(JSON.stringify(result))).catch(() => {
  console.error('Private wildcard renewal failed; review owner-only state.'); process.exitCode = 1;
});
module.exports = {pair};
