#!/usr/bin/env node
// Invoked by the existing model-proxy deploy path, only for an explicitly
// configured new instance. Credentials live outside versioned releases.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const xml = value =>
  String(value).replace(
    /[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]
  );
export const buildGlmSidecarPlist = ({
  label,
  node,
  launcher,
  python,
  tokenFile,
  keyFile,
  account,
  port,
  logDir,
}) => {
  const env = {
    AGLIT_GLM_PYTHON: python,
    CLOUDFLARE_GLM_TOKEN_FILE: tokenFile,
    MODEL_PROXY_GLM_FALLBACK_API_KEY_FILE: keyFile,
    CLOUDFLARE_ACCOUNT_ID: account,
    AGLIT_GLM_PORT: String(port),
    PATH: `${dirname(node)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`,
  };
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>
<key>Label</key><string>${xml(label)}</string><key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>30</integer>
<key>ProgramArguments</key><array>${[node, launcher, '--serve'].map(v => `<string>${xml(v)}</string>`).join('')}</array>
<key>EnvironmentVariables</key><dict>${Object.entries(env)
    .map(([k, v]) => `<key>${xml(k)}</key><string>${xml(v)}</string>`)
    .join('')}</dict>
<key>StandardOutPath</key><string>${xml(join(logDir, 'glm.log'))}</string>
<key>StandardErrorPath</key><string>${xml(join(logDir, 'glm.err.log'))}</string>
</dict></plist>\n`;
};

async function provision() {
  if (process.platform !== 'darwin')
    throw new Error('Managed GLM sidecar requires the macOS Mike host.');
  const [serviceDir, label, portValue, account, gatewayPlist] = process.argv.slice(2);
  const port = Number(portValue);
  if (
    !serviceDir?.startsWith('/') ||
    !/^[a-zA-Z0-9.-]+$/.test(label || '') ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    !/^[a-f0-9]{32}$/i.test(account || '') ||
    !gatewayPlist?.startsWith('/')
  )
    throw new Error('Invalid sidecar provisioning arguments.');
  const run = (cmd, args) => {
    const r = spawnSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.status !== 0) throw new Error(`GLM provisioning step failed: ${cmd}; output withheld.`);
    return r;
  };
  const service = `gui/${process.getuid()}/${label}`;
  if (spawnSync('/bin/launchctl', ['print', service], { stdio: 'ignore' }).status === 0) {
    throw new Error('GLM sidecar label already exists; do not replace an active service.');
  }
  if (
    spawnSync('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { stdio: 'ignore' })
      .status === 0
  ) {
    throw new Error('GLM sidecar listener is occupied.');
  }
  const runtime = join(serviceDir, 'runtime', 'glm');
  const tokenFile = join(runtime, 'cloudflare-token');
  const tokenStat = statSync(tokenFile);
  if (
    !tokenStat.isFile() ||
    (tokenStat.mode & 0o077) !== 0 ||
    !readFileSync(tokenFile, 'utf8').trim()
  ) {
    throw new Error('A nonempty owner-only Cloudflare inference credential is required.');
  }
  mkdirSync(runtime, { recursive: true, mode: 0o700 });
  const keyFile = join(runtime, 'sidecar-key');
  if (!existsSync(keyFile))
    writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  if ((statSync(keyFile).mode & 0o077) !== 0) throw new Error('Sidecar key must be owner-only.');
  const python = [
    join(homedir(), '.local', 'bin', 'python3'),
    '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3',
    '/usr/bin/python3',
  ].find(
    candidate =>
      existsSync(candidate) &&
      spawnSync(
        candidate,
        ['-c', 'import sys; sys.exit(0 if (3, 10) <= sys.version_info[:2] < (3, 15) else 1)'],
        { stdio: 'ignore' }
      ).status === 0
  );
  if (!python) throw new Error('Python 3.10–3.14 is required for the pinned GLM dependencies.');
  const venv = join(runtime, 'venv');
  if (!existsSync(join(venv, 'bin', 'python'))) run(python, ['-m', 'venv', venv]);
  const venvPython = join(venv, 'bin', 'python');
  run(venvPython, [
    '-m',
    'pip',
    'install',
    '--disable-pip-version-check',
    'litellm[proxy]==1.101.0',
    'prisma==0.15.0',
  ]);
  const release = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const logDir = join(serviceDir, 'logs');
  mkdirSync(logDir, { recursive: true });
  const plist = join(homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
  if (existsSync(plist)) throw new Error('Sidecar launch configuration already exists.');
  writeFileSync(
    plist,
    buildGlmSidecarPlist({
      label,
      node: process.execPath,
      launcher: join(release, 'scripts', 'tools', 'codex-cloudflare-glm.mjs'),
      python: venvPython,
      tokenFile,
      keyFile,
      account,
      port,
      logDir,
    }),
    { mode: 0o600, flag: 'wx' }
  );
  let started = false;
  try {
    run('/bin/launchctl', ['bootstrap', `gui/${process.getuid()}`, plist]);
    started = true;
    const base = `http://127.0.0.1:${port}/v1`;
    const key = readFileSync(keyFile, 'utf8').trim();
    let ready = false;
    for (let i = 0; i < 50; i++) {
      try {
        const r = await fetch(`${base}/models`, {
          headers: { authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(1000),
        });
        await r.arrayBuffer();
        if (r.ok) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise(r => setTimeout(r, 1000));
    }
    if (!ready) throw new Error('GLM sidecar did not become ready.');
    const denied = await fetch(`${base}/models`, { signal: AbortSignal.timeout(3000) });
    await denied.arrayBuffer();
    if (![401, 403].includes(denied.status))
      throw new Error('GLM sidecar authentication gate failed.');
    run(python, [
      '-c',
      `import plistlib,sys\np=sys.argv[1]\nwith open(p,'rb') as f: d=plistlib.load(f)\ne=d.setdefault('EnvironmentVariables',{})\ne['MODEL_PROXY_GLM_FALLBACK_BASE_URL']=sys.argv[2]\ne['MODEL_PROXY_GLM_FALLBACK_API_KEY_FILE']=sys.argv[3]\nwith open(p,'wb') as f: plistlib.dump(d,f)`,
      gatewayPlist,
      base,
      keyFile,
    ]);
    console.log('Private GLM sidecar ready; gateway credential file configured.');
  } catch (error) {
    if (started) spawnSync('/bin/launchctl', ['bootout', service], { stdio: 'ignore' });
    throw error;
  }
}
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  provision().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
