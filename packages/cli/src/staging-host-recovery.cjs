'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const origin = 'https://staging.aglit.ai';

function privatePath(file, directory = false) {
  const stat = fs.lstatSync(file);
  if ((directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) ||
      stat.uid !== process.getuid() || (stat.mode & 0o077) || fs.realpathSync(file) !== file)
    throw Error('Staging recovery requires an original owner-only ' + path.basename(file));
}

function privateJson(file) {
  privatePath(file);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

async function recoverStagingHost() {
  if (process.platform !== 'darwin') return;
  const home = os.homedir();
  const parent = path.join(home, '.aglit-ai');
  const state = path.join(parent, 'staging');
  const label = 'ai.aglit.staging.api';
  const plist = path.join(home, 'Library/LaunchAgents', label + '.plist');
  const recovery = path.join(home, 'Library/Application Support/Aglit Staging Host Recovery');
  if (fs.existsSync(state)) return;
  if (!fs.existsSync(recovery)) {
    if (fs.existsSync(plist)) throw Error('Staging host state and recovery snapshot are missing');
    return;
  }
  privatePath(recovery, true);
  const receipt = privateJson(path.join(recovery, 'recovery.json'));
  const hardware = execFileSync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'],
    { encoding: 'utf8', timeout: 10000 }).match(/"IOPlatformUUID"\s*=\s*"([A-F0-9-]+)"/)?.[1];
  if (!hardware || receipt.version !== 1 || receipt.hardwareUuid !== hardware ||
      !['a', 'b'].includes(receipt.slot) || !/^[a-f0-9]{64}$/.test(receipt.artifactSha256 || ''))
    throw Error('Staging recovery receipt does not match this host');

  const snapshot = path.join(recovery, 'snapshot');
  privatePath(snapshot, true);
  const release = path.join(snapshot, 'releases', receipt.slot);
  const manifest = path.join(release, 'manifest.json');
  const host = privateJson(path.join(snapshot, 'host.json'));
  const config = privateJson(path.join(snapshot, 'serverconfig.json'));
  privatePath(path.join(snapshot, 'auth.env'));
  privatePath(path.join(snapshot, 'server'), true);
  privatePath(path.join(snapshot, 'server/installation-keys.json'));
  if (fs.existsSync(path.join(snapshot, 'server/server.lock')))
    throw Error('Staging recovery requires a stopped-service snapshot');
  if (host.version !== 1 || host.hardwareUuid !== hardware || host.port !== 58987 ||
      config.publicOrigin !== origin || config.port !== 58988 ||
      digest(manifest) !== receipt.artifactSha256)
    throw Error('Staging recovery snapshot differs from the registered host or artifact');
  const artifact = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  const runtime = path.join(release, 'runtime.cjs');
  if (artifact.origin !== origin || digest(runtime) !== artifact.files?.['runtime.cjs'])
    throw Error('Staging recovery runtime differs from its manifest');
  require(runtime).manifestAt(release);
  const install = path.join(snapshot, 'server-install-' + receipt.slot);
  privatePath(install, true);
  const installed = privateJson(path.join(install, 'installation.json'));
  if (installed.sourceSha !== artifact.sourceSha || installed.artifactSha256 !== receipt.artifactSha256 ||
      installed.qualificationOnly !== true || digest(path.join(release, 'server.tgz')) !== installed.packageSha256 ||
      digest(path.join(install, 'package-lock.json')) !== installed.lockSha256)
    throw Error('Staging recovery server installation differs from its manifest');
  const packageRoot = path.join(install, 'node_modules/@aglit-ai/server');
  const cli = path.join(packageRoot, 'dist/cli.cjs');
  if (!installed.packageFiles?.['dist/cli.cjs'] || fs.realpathSync(packageRoot) !== packageRoot)
    throw Error('Original staging recovery server package required');
  for (const [name, expected] of Object.entries(installed.packageFiles)) {
    const file = path.join(packageRoot, name);
    if (!file.startsWith(packageRoot + path.sep) || fs.realpathSync(file) !== file ||
        !fs.lstatSync(file).isFile() || digest(file) !== expected)
      throw Error('Staging recovery server package differs from its installation receipt');
  }

  const job = 'gui/' + process.getuid() + '/' + label;
  privatePath(plist);
  const args = JSON.parse(execFileSync('/usr/bin/plutil', ['-extract', 'ProgramArguments', 'json', '-o', '-', plist],
    { encoding: 'utf8', timeout: 5000 }));
  if (args.length !== 3 || !path.isAbsolute(args[0]) || !fs.existsSync(args[0]) ||
      args[1] !== path.join(state, 'current/runtime.cjs') || args[2] !== path.join(state, 'current'))
    throw Error('Original staging LaunchAgent required for recovery');
  execFileSync(args[0], [cli, 'check', '--probe-auth', '--config', path.join(snapshot, 'serverconfig.json'),
    '--state-dir', path.join(snapshot, 'server'), '--secrets-file', path.join(snapshot, 'auth.env')],
    { cwd: install, env: { PATH: '/opt/homebrew/bin:/usr/bin:/bin', LANG: 'en_US.UTF-8' }, stdio: 'ignore', timeout: 60000 });
  execFileSync('/bin/launchctl', ['print', job], { stdio: 'pipe', timeout: 5000 });

  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(parent) !== parent) throw Error('Original staging parent directory required');
  const pending = fs.mkdtempSync(path.join(parent, '.staging-restore-'));
  try {
    fs.cpSync(snapshot, pending, { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true });
    fs.symlinkSync(path.join('releases', receipt.slot), path.join(pending, 'current'));
    if (fs.existsSync(state)) throw Error('Staging state appeared during recovery');
    fs.renameSync(pending, state);
  } finally {
    if (fs.existsSync(pending)) fs.rmSync(pending, { recursive: true });
  }
  execFileSync('/bin/launchctl', ['kickstart', '-k', job], { stdio: 'pipe', timeout: 15000 });

  const deadline = Date.now() + 45000;
  do {
    try {
      const options = { redirect: 'error', signal: AbortSignal.timeout(3000) };
      const revision = await fetch(origin + '/__aglit_staging_revision', options).then(response => response.json());
      const login = await fetch(origin + '/login', options);
      if (revision.artifactSha256 === receipt.artifactSha256 && login.status === 200 &&
          createHash('sha256').update(Buffer.from(await login.arrayBuffer())).digest('hex') === artifact.files['assets/index.html']) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 500));
  } while (Date.now() < deadline);
  throw Error('Staging snapshot restored on disk, but the hosted service did not become ready');
}

module.exports = { recoverStagingHost };
