const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

// Protected OS bootstrap, not ordinary app input. No new listener or saved secret.
async function authorizeXCTest(udid, credentialBytes) {
  let submitted = false;
  let inputStarted = false;
  let credentialEntryStarted = false;
  let credential = '';
  const bootstrapController = new AbortController();
  try {
    if (process.platform !== 'darwin' || !/^(?:[0-9a-f]{8}-?[0-9a-f]{16}|[0-9a-f]{40})$/i.test(udid || ''))
      throw Error('An exact iPhone UDID on its original Mac is required');
    credential = credentialBytes.toString('utf8').trim();
    if (!/^(?:[0-9]{4}|[0-9]{6})$/.test(credential))
      throw Error('Supply one four- or six-digit device passcode through stdin, never argv');
    const file = path.join(os.homedir(), 'Library/LaunchAgents/ai.aglit.host-ios-bridge.plist');
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o022) || stat.size > 65536)
      throw Error('Original owner-controlled Host bridge configuration required');
    const plist = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', '-'],
      { input: fs.readFileSync(file), encoding: 'utf8', timeout: 3000, maxBuffer: 100000 });
    if (plist.status !== 0) throw Error('Original Host bridge configuration unavailable');
    const config = JSON.parse(plist.stdout);
    const env = config.EnvironmentVariables || {};
    const port = Number(env.AGLIT_HOST_IOS_BRIDGE_PORT);
    if (config.Label !== 'ai.aglit.host-ios-bridge' || env.AGLIT_HOST_IOS_BRIDGE_BIND !== '127.0.0.1' ||
        !Number.isInteger(port) || port < 1 || port > 65535 || !config.ProgramArguments?.includes(
          path.join(os.homedir(), 'Library/Application Support/Aglit AI/host-ios-bridge/host-ios-device-bridge.js')))
      throw Error('Original loopback Host bridge required');
    const origin = `http://127.0.0.1:${port}`;
    const headers = env.AGLIT_HOST_IOS_BRIDGE_TOKEN ? { authorization: `Bearer ${env.AGLIT_HOST_IOS_BRIDGE_TOKEN}` } : {};
    const json = async (pathname, body, timeoutMs = 45000, signal) => {
      const response = await fetch(origin + pathname, { method: body ? 'POST' : 'GET',
        headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) });
      if (!response.ok) throw Error('Original Host bridge request failed');
      return response.json();
    };
    const status = await json('/status');
    if (status.deviceDiagnostics?.host !== os.hostname() ||
        !status.devices?.some(device => device.udid === udid && String(device.trustedHostAttached) === 'true'))
      throw Error('Exact trusted USB iPhone on this original host required');
    const python = status.deviceDiagnostics?.pymobiledevice3;
    // Match the executable recorded by install-host-ios-device-bridge in the
    // verified LaunchAgent, never an override from this process's environment.
    const installed = env.PYMOBILEDEVICE3_BIN || env.AGLIT_PYMOBILEDEVICE3 ||
      '/opt/aglit-ios-tools/venv/bin/pymobiledevice3';
    if (python !== installed || !path.isAbsolute(installed) || path.basename(installed) !== 'pymobiledevice3')
      throw Error('Original installed CoreDevice client required');
    const executable = fs.statSync(installed);
    if (!executable.isFile() || ![0, process.getuid()].includes(executable.uid) || (executable.mode & 0o022))
      throw Error('Original installed CoreDevice client required');
    const ffmpeg = require('@ffmpeg-installer/ffmpeg').path;
    const detector = path.join(__dirname, 'iphone-auth-screen.swift');
    const warm = spawnSync('/usr/bin/swift', [detector, '--warmup'], { encoding: 'utf8', timeout: 45000, maxBuffer: 100000 });
    if (warm.status !== 0) throw Error('Native protected-screen inspection unavailable');
    const inspect = async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      let reader;
      try {
        const response = await fetch(`${origin}/device-video?udid=${encodeURIComponent(udid)}`, { headers, signal: controller.signal });
        if (!response.ok || !response.body) throw Error('Fresh native phone frame unavailable');
        reader = response.body.getReader();
        let pending = Buffer.alloc(0), keyFrame;
        while (!keyFrame) {
          const chunk = await reader.read();
          if (chunk.done) throw Error('Native phone video ended');
          pending = Buffer.concat([pending, Buffer.from(chunk.value)]);
          if (pending.length > 20 * 1024 * 1024) throw Error('Native phone frame exceeded its limit');
          while (pending.length >= 16) {
            const length = pending.readUInt32BE(0), kind = pending[4];
            if (length > 16 * 1024 * 1024 || pending[5] !== 1 || pending.readUInt16BE(6) !== 0)
              throw Error('Invalid native phone video packet');
            if (pending.length < 16 + length) break;
            if (kind === 2) keyFrame = Buffer.from(pending.subarray(16, 16 + length));
            if (kind === 5) throw Error('Native phone video failed');
            pending = pending.subarray(16 + length);
            if (keyFrame) break;
          }
        }
        const capturedAt = Date.now();
        const decoded = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'h264', '-i', 'pipe:0',
          '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1'],
          { input: keyFrame, timeout: 10000, maxBuffer: 20 * 1024 * 1024 });
        if (decoded.status !== 0) throw Error('Native protected frame could not be decoded');
        const result = spawnSync('/usr/bin/swift', [detector], { input: decoded.stdout, encoding: 'utf8', timeout: 10000, maxBuffer: 100000 });
        return result.status === 0 && result.stdout.trim() === 'xctest-passcode' && Date.now() - capturedAt < 15000;
      } finally {
        clearTimeout(timer);
        controller.abort();
        await reader?.cancel().catch(() => {});
      }
    };
    // Only a read starts/attaches the original driver; no passcode goes through
    // app text input, generic tool history, server logs or subprocess argv.
    let bootstrapped;
    const bootstrap = json('/mobile-action', { action: 'source', udid, timeoutMs: 60000 }, 65000,
      bootstrapController.signal).then(value => { bootstrapped = value; }).catch(() => {});
    const until = Date.now() + 60000;
    let matches = false;
    while (Date.now() < until) {
      if (bootstrapped?.ok && bootstrapped.source) return { ok: true, verified: true, credentialSubmitted: false, alreadyReady: true };
      if (await inspect()) { matches = true; break; }
      await delay(1000);
    }
    if (!matches) throw Error('XCTest passcode screen was not verified; no credential input sent');
    const send = usage => {
      const result = spawnSync(python, ['developer', 'core-device', 'hid', 'raw-button', '0x07', usage, '--tunnel', udid],
        { timeout: 6000, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 100000 });
      if (result.status !== 0) throw Error('Native credential input outcome is unknown; it was not replayed');
    };
    inputStarted = true;
    for (let i = 0; i < 6; i++) send('0x2a'); // Clear this inspected secure field.
    if (!await inspect()) throw Error('Protected screen changed while clearing; no passcode submitted');
    // Fixed numeric passcodes submit themselves. Never send Return into the app
    // that may become foreground immediately after successful authorization.
    credentialEntryStarted = true;
    for (const digit of credential) send(digit === '0' ? '0x27' : `0x${(Number(digit) - 1 + 0x1e).toString(16)}`);
    submitted = true;
    credential = '';
    credentialBytes.fill(0);
    await bootstrap;
    const verified = await json('/mobile-action', { action: 'source', udid, timeoutMs: 45000 }, 50000);
    return { ok: Boolean(verified.ok && verified.source), verified: Boolean(verified.ok && verified.source), credentialSubmitted: true };
  } catch (error) {
    // No raw native stdout/stderr, OCR, image, credential or per-key diagnostics.
    const allowed = ['An exact iPhone UDID', 'Supply one four-', 'Original ', 'Exact trusted ', 'Native ', 'Fresh native ', 'XCTest passcode ', 'Protected screen '];
    const message = String(error.message || '');
    return { ok: false, verified: false, credentialSubmitted: submitted, inputStarted, credentialEntryStarted,
      error: allowed.some(prefix => message.startsWith(prefix)) ? message : 'Protected iPhone authorization failed; inspect the device before any new attempt' };
  } finally {
    bootstrapController.abort();
    credential = '';
    credentialBytes.fill(0);
  }
}

async function main() {
  const udid = process.argv[3];
  if (process.argv.length !== 4 || process.stdin.isTTY) throw Error('Usage: host-ios-device-client.js authorize-xctest <exact-udid>; supply passcode through protected stdin');
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > 64) throw Error('Credential input exceeded its limit');
    chunks.push(chunk);
  }
  const result = await authorizeXCTest(udid, Buffer.concat(chunks));
  for (const chunk of chunks) chunk.fill(0);
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
}
module.exports = { authorizeXCTest, main };
