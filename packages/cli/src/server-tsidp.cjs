'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const VERSION = '0.0.20';
const RELEASE = 'https://github.com/tailscale/tsidp/releases/download/v' + VERSION + '/';

function privateDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw Error('Managed tsidp requires an owner-only directory.');
  return fs.realpathSync(directory);
}
function readPrivate(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw Error('Managed tsidp requires owner-only regular files.');
  return fs.readFileSync(file, 'utf8');
}
function save(file, value) {
  if (fs.existsSync(file)) throw Error('Existing managed tsidp state was preserved.');
  fs.writeFileSync(file, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 });
}
async function download(url, limit) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok || !response.body) throw Error('Could not download the pinned official tsidp release.');
  const chunks = []; let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > limit) throw Error('Official tsidp download exceeded its size limit.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function install(directory) {
  if (!['darwin', 'linux', 'freebsd'].includes(process.platform) || !['arm64', 'x64'].includes(process.arch))
    throw Error('Managed tsidp requires a supported Unix computer.');
  directory = privateDirectory(directory);
  const binary = path.join(directory, 'tsidp-' + VERSION);
  const receipt = binary + '.json';
  if (fs.existsSync(binary) || fs.existsSync(receipt)) {
    const saved = JSON.parse(readPrivate(receipt));
    const stat = fs.lstatSync(binary);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || stat.mode & 0o077)
      throw Error('Managed tsidp binary must be private and owned by this account.');
    // Binary bytes must be hashed directly rather than decoded as text.
    const hash = crypto.createHash('sha256').update(fs.readFileSync(binary)).digest('hex');
    if (saved.version !== VERSION || saved.sha256 !== hash) throw Error('Managed tsidp binary differs from its installation receipt.');
    return binary;
  }
  const architecture = process.arch === 'x64' ? 'amd64' : 'arm64';
  const archiveName = 'tsidp_' + VERSION + '_' + process.platform + '_' + architecture + '.tar.gz';
  const checksums = (await download(RELEASE + 'tsidp_' + VERSION + '_checksums.txt', 256 * 1024)).toString('utf8');
  const expected = checksums.split('\n').map(line => line.trim().split(/\s+/))
    .find(parts => parts[1] === archiveName)?.[0];
  if (!/^[a-f0-9]{64}$/.test(expected ?? '')) throw Error('Official tsidp checksum is missing.');
  const bytes = await download(RELEASE + archiveName, 64 * 1024 * 1024);
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== expected) throw Error('Official tsidp checksum did not match.');
  const archive = path.join(directory, '.download-' + crypto.randomUUID() + '.tar.gz');
  try {
    fs.writeFileSync(archive, bytes, { flag: 'wx', mode: 0o600 });
    const extracted = spawnSync('tar', ['-xOzf', archive, 'tsidp'], { maxBuffer: 128 * 1024 * 1024, timeout: 15000 });
    if (extracted.error || extracted.status !== 0 || !extracted.stdout.length) throw Error('Could not extract the verified tsidp binary.');
    fs.writeFileSync(binary, extracted.stdout, { flag: 'wx', mode: 0o700 });
    save(receipt, { version: VERSION, archiveSha256: expected, sha256: crypto.createHash('sha256').update(extracted.stdout).digest('hex') });
    return binary;
  } finally { fs.rmSync(archive, { force: true }); }
}
function configuration(directory) {
  directory = privateDirectory(directory);
  const file = path.join(directory, 'instance.json');
  if (!fs.existsSync(file)) save(file, { version: 1, hostname: 'aglit-auth-' + crypto.randomBytes(6).toString('hex') });
  const instance = JSON.parse(readPrivate(file));
  if (instance.version !== 1 || !/^aglit-auth-[a-f0-9]{12}$/.test(instance.hostname)) throw Error('Invalid managed tsidp identity.');
  return instance;
}
async function start(directory, onOutput = () => {}) {
  directory = privateDirectory(directory);
  const binary = await install(directory), instance = configuration(directory);
  const child = spawn(binary, ['-dir', path.join(directory, 'state'), '-hostname', instance.hostname], {
    env: { PATH: process.env.PATH || '/usr/bin:/bin', HOME: process.env.HOME, LANG: 'en_US.UTF-8', TAILSCALE_USE_WIP_CODE: '1' },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  const output = chunk => onOutput(String(chunk));
  child.stdout.on('data', output); child.stderr.on('data', output);
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  let stopped = false;
  async function stop() {
    if (stopped) return; stopped = true;
    if (child.exitCode !== null || child.signalCode) return;
    child.kill('SIGTERM');
    await new Promise(resolve => {
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }
  return { child, hostname: instance.hostname, stop };
}
function validateIssuer(issuer) {
  const url = new URL(issuer);
  if (url.protocol !== 'https:' || url.origin !== issuer || !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(url.hostname))
    throw Error('Managed tsidp requires its exact private HTTPS tailnet origin.');
  return url.origin;
}
async function registerClient(issuer, redirectUri) {
  issuer = validateIssuer(issuer);
  const callback = new URL(redirectUri);
  if (callback.protocol !== 'https:' || callback.username || callback.password || callback.search || callback.hash)
    throw Error('An exact HTTPS OIDC callback is required.');
  const discovery = await fetch(issuer + '/.well-known/openid-configuration', { redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!discovery.ok) throw Error('Managed tsidp discovery is not ready.');
  const metadata = await discovery.json();
  if (metadata.issuer !== issuer || metadata.registration_endpoint !== issuer + '/register') throw Error('Managed tsidp discovery origin did not match.');
  // A registration POST is submitted once; an uncertain response is not replayed.
  const response = await fetch(metadata.registration_endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'Aglit', redirect_uris: [redirectUri], grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'client_secret_basic' }),
  });
  if (response.status === 403) {
    const error = Error('Tailnet administrator must allow tsidp client registration for this operator; no policy was changed.');
    error.code = 'TSIDP_REGISTRATION_DENIED';
    throw error;
  }
  if (!response.ok) throw Error('tsidp client registration was not confirmed; inspect the original instance before retrying.');
  const client = await response.json();
  if (typeof client.client_id !== 'string' || !client.client_id || typeof client.client_secret !== 'string' || !client.client_secret)
    throw Error('tsidp did not return a complete confidential client.');
  return { clientId: client.client_id, clientSecret: client.client_secret, issuer };
}
async function waitReady(service, issuer, timeoutMs = 30000) {
  issuer = validateIssuer(issuer);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (service.child.exitCode !== null || service.child.signalCode) throw Error('Managed tsidp exited before readiness. Existing state was retained.');
    try {
      const response = await fetch(issuer + '/.well-known/openid-configuration', { redirect: 'error', signal: AbortSignal.timeout(2000) });
      if (response.ok && (await response.json()).issuer === issuer) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw Error('Managed tsidp is awaiting enrollment, MagicDNS or HTTPS. State was retained; no login was configured.');
}
async function configure(profile, publicOrigin, providerId) {
  const origin = new URL(publicOrigin);
  if (origin.protocol !== 'https:' || origin.origin !== publicOrigin || !/^[a-z][a-z0-9-]{0,47}$/.test(providerId))
    throw Error('Choose an exact HTTPS application origin and lowercase provider ID before managed setup.');
  process.stdout.write('Tailscale login requires a user-owned device and a signed email_verified claim. The tailnet administrator must explicitly assert that claim only for upstream-verified identities; tagged devices cannot sign in as users.\n');
  const parent = privateDirectory(path.dirname(profile));
  const directory = privateDirectory(path.join(parent, 'tsidp'));
  const clientFile = path.join(directory, 'client.json');
  const callback = publicOrigin + '/auth/providers/' + providerId + '/callback';
  if (fs.existsSync(clientFile)) {
    const saved = JSON.parse(readPrivate(clientFile));
    if (saved.callback !== callback || saved.version !== 1) throw Error('Managed identity callback changed. Register a separate client explicitly; existing credentials were preserved.');
    return saved.client;
  }
  const pending = path.join(directory, 'registration-pending.json');
  if (fs.existsSync(pending)) throw Error('An earlier tsidp registration is unresolved. Inspect the original instance before registering another client.');
  const status = spawnSync('tailscale', ['status', '--json'], { encoding: 'utf8', timeout: 5000, maxBuffer: 1024 * 1024 });
  let tailnet;
  try { const value = JSON.parse(status.stdout); if (status.status === 0 && value.BackendState === 'Running') tailnet = value.MagicDNSSuffix; } catch {}
  if (!/^[a-z0-9-]+\.ts\.net$/.test(tailnet ?? '')) throw Error('Connect this computer to the intended Tailscale network before managed login setup.');
  const instance = configuration(directory);
  const issuer = validateIssuer('https://' + instance.hostname + '.' + tailnet);
  process.stdout.write('Starting a dedicated private tsidp identity. Complete its first-time Tailscale enrollment when prompted.\n');
  process.stdout.write('Client registration requires a scoped tailscale.com/cap/tsidp grant with allow_dcr: true from this computer to ' + instance.hostname + '. No policy or public endpoint is created automatically.\n');
  const shownEnrollments = new Set();
  let outputBuffer = '';
  const service = await start(directory, text => {
    // Only the normal enrollment URL is shown. Never forward upstream request/token logs.
    outputBuffer = (outputBuffer + text).slice(-8192);
    for (const url of outputBuffer.match(/https:\/\/login\.tailscale\.com\/a\/[a-zA-Z0-9]+(?=\s|$)/g) ?? []) {
      if (!shownEnrollments.has(url)) process.stdout.write('Enroll the Aglit identity provider: ' + url + '\n');
      shownEnrollments.add(url);
    }
  });
  const interrupt = () => { void service.stop(); };
  process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
  try {
    await waitReady(service, issuer, 5 * 60 * 1000);
    save(pending, { version: 1, issuer, callback, startedAt: new Date().toISOString() });
    let client;
    try { client = await registerClient(issuer, callback); }
    catch (error) {
      // A definite authorization denial creates no client; only uncertain outcomes stay blocked.
      if (error.code === 'TSIDP_REGISTRATION_DENIED') fs.unlinkSync(pending);
      throw error;
    }
    save(clientFile, { version: 1, callback, client });
    fs.unlinkSync(pending);
    return client;
  } finally {
    process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
    await service.stop();
  }
}
module.exports = { VERSION, install, configuration, start, waitReady, configure, validateIssuer, registerClient, readPrivate, save, privateDirectory };
