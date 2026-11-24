'use strict';
// Staging lane for one agent: build this commit's Staging extension (Staging
// native host names, commit-count version), install it into the device's managed
// unpacked copy, reload it in Chrome and confirm the live extension runs it.
// The Chrome extension Pipeline runs this on every agent before Production.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { execFileSync, spawn } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '../../..');
const windows = process.platform === 'win32';
const userData = process.env.AGLIT_STAGING_USER_DATA || (windows
  ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming'), 'Aglit Computer Use (Staging)', 'Aglit AI (Staging)')
  : path.join(os.homedir(), 'Library/Application Support/Aglit Computer Use (Staging)/Aglit AI (Staging)'));

function frame(message) {
  const data = Buffer.from(JSON.stringify(message)), header = Buffer.alloc(4);
  header.writeUInt32LE(data.length);
  return Buffer.concat([header, data]);
}

// Ask the live extension, through its native bridge, which build it is running.
async function liveExtension(bridge) {
  const connection = await bridge.resolveConnection(userData);
  const session = `staging-update-${process.pid}`;
  const messages = [
    { jsonrpc: '2.0', id: 'auth', method: 'aglit.authenticate', params: { token: connection.token } },
    { jsonrpc: '2.0', id: 'info', method: 'getInfo', params: { session_id: session, turn_id: session } },
  ];
  const replies = await new Promise((resolve, reject) => {
    const socket = net.connect(connection.socketPath), received = [];
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(() => { socket.destroy(); reject(Error('Browser bridge did not answer')); }, 5000);
    socket.on('connect', () => messages.forEach(message => socket.write(frame(message))));
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
        const size = buffer.readUInt32LE(0);
        received.push(JSON.parse(buffer.subarray(4, 4 + size)));
        buffer = buffer.subarray(4 + size);
      }
      if (received.length === messages.length) { clearTimeout(timer); socket.end(); resolve(received); }
    });
    socket.on('error', error => { clearTimeout(timer); reject(error); });
  });
  const info = replies.find(reply => reply.id === 'info');
  if (!info?.result) throw Error(info?.error?.message || 'Browser bridge returned no extension info');
  return info.result;
}

// The executable of the Chrome process the bridge is connected to, if any.
function runningChrome() {
  try {
    const { browserPid } = JSON.parse(fs.readFileSync(path.join(userData, 'open-browser-use', 'connection.json'), 'utf8'));
    if (!Number.isSafeInteger(browserPid) || browserPid <= 0) return undefined;
    if (windows) {
      const executable = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${browserPid}").ExecutablePath`],
      { encoding: 'utf8', timeout: 10000, windowsHide: true }).trim();
      return /\\chrome\.exe$/i.test(executable) ? executable : undefined;
    }
    const executable = execFileSync('/bin/ps', ['-p', String(browserPid), '-o', 'comm='], { encoding: 'utf8', timeout: 1500 }).trim();
    const bundle = executable.replace(/\/Contents\/MacOS\/Google Chrome$/, '');
    return bundle !== executable && bundle.endsWith('/Google Chrome.app') ? bundle : undefined;
  } catch { return undefined; }
}

function installedWindowsChrome() {
  const candidates = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
    .filter(Boolean).map(root => path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  const found = candidates.find(file => fs.existsSync(file));
  if (!found) throw Error('Google Chrome is not installed on this agent');
  return found;
}

// Open the page in the Chrome the bridge is connected to; a machine can have several installs.
function openInChrome(bridge, page) {
  if (windows) {
    // An existing Chrome for the same user receives the URL and opens a tab.
    spawn(runningChrome() || installedWindowsChrome(), [page], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
    return;
  }
  execFileSync('/usr/bin/open', ['-a', runningChrome() || bridge.resolveMacChromeBundle(), page], { timeout: 10000 });
}

// The installed Staging runtime reports the macOS Chrome profile consent in its browser status.
function consentBlocked() {
  const cli = windows ? 'aglit-staging.cmd' : path.join(os.homedir(), '.local/bin/aglit-staging');
  try {
    const status = JSON.parse(execFileSync(cli, ['browser', 'status', '--json'],
      { encoding: 'utf8', timeout: 20000, windowsHide: true, shell: windows }));
    return status?.errorCode === 'BROWSER_PROFILE_ACCESS_DENIED';
  } catch { return false; }
}

async function main() {
  if (!['darwin', 'win32'].includes(process.platform)) throw Error('Staging extension updates run on macOS and Windows agents');
  if (!fs.existsSync(path.join(userData, 'deploy/chrome-extension-managed/metadata.json')))
    throw Error('This agent has no managed Staging extension yet. Run `aglit-staging browser setup` on it once, then retry.');
  const revision = process.env.AGLIT_PIPELINE_SOURCE_COMMIT || 'HEAD';

  const work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'aglit-staging-extension-'));
  try {
    // The same builder the Staging Desktop package uses for its bundled extension.
    const built = path.join(work, 'extension');
    const version = require(path.join(repoRoot, 'scripts/deploy/managed-chrome-extension-version.cjs'))
      .stageManagedExtension({ repoRoot, destination: built, revision, environment: 'staging' });
    const bridge = require(path.join(built, 'open-browser-use-native-host.cjs'));
    const prepared = require(path.join(built, 'managed-unpacked.cjs')).prepare(built, userData, true);
    if (prepared.version !== version) throw Error(`Prepared ${prepared.version}, expected ${version}`);
    console.log(`Installed Staging extension ${version} for ${prepared.extensionId} at ${prepared.path}`);

    let current;
    try { current = await liveExtension(bridge); } catch {}
    if (current?.metadata?.extensionId === prepared.extensionId && current.version === version) {
      console.log(`Chrome is already running Staging extension ${version}`);
      return;
    }
    // The extension's private update page reloads it when the files on disk changed.
    const page = `chrome-extension://${prepared.extensionId}/managed-update.html?id=${prepared.extensionId}&version=${encodeURIComponent(version)}`;
    openInChrome(bridge, page);

    let last = 'not connected';
    for (const deadline = Date.now() + 90000; Date.now() < deadline;) {
      try {
        const live = await liveExtension(bridge);
        if (live.metadata?.extensionId !== prepared.extensionId)
          throw Error(`Chrome is connected to extension ${live.metadata?.extensionId}, not the managed ${prepared.extensionId}`);
        if (live.version === version) { console.log(`Chrome is running Staging extension ${version}`); return; }
        last = `Chrome is running ${live.version}`;
      } catch (error) { last = error.message; }
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
    // A disconnected bridge can be a macOS Files & Folders denial; name it as the blocker.
    if (consentBlocked()) throw Error(`BROWSER_PROFILE_ACCESS_DENIED: Chrome did not load Staging extension ${version} (${last}). ` +
      'The only blocker is macOS consent: a person must allow Google Chrome for the named Aglit app/helper in ' +
      'System Settings → Privacy & Security → Files & Folders, then retry this step.');
    throw Error(`Chrome did not load Staging extension ${version} (${last}). If this agent loaded the extension from ` +
      `another folder, load ${prepared.path} in chrome://extensions once.`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.message); process.exit(1); });
