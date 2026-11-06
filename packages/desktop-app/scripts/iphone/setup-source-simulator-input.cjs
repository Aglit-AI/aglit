#!/usr/bin/env node
'use strict';
// Explicit original-host setup; never boots a target or touches the USB bridge.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const { values } = parseArgs({ options: {
  udid: { type: 'string' }, 'developer-dir': { type: 'string' },
  idb: { type: 'string' }, companion: { type: 'string' },
  'while-booted': { type: 'boolean' },
} });
const run = (file, args, env) => execFileSync(file, args, {
  env, encoding: 'utf8', timeout: 15000, maxBuffer: 2 * 1024 * 1024,
});
async function main() {
  if (process.platform !== 'darwin' || !/^[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}$/.test(values.udid || ''))
    throw Error('Use --udid with an exact existing uppercase simulator UUID on its original Mac');
  for (const key of ['developer-dir', 'idb', 'companion'])
    if (!values[key] || !path.isAbsolute(values[key]) || !fs.existsSync(values[key]))
      throw Error('Supply installed absolute paths for --developer-dir, --idb and --companion');
  const env = { ...process.env, DEVELOPER_DIR: values['developer-dir'] };
  const inventory = JSON.parse(run('/usr/bin/xcrun', ['simctl', 'list', 'devices', 'available', '--json'], env));
  const matches = Object.entries(inventory.devices).flatMap(([runtimeId, devices]) =>
    devices.filter(device => device.udid === values.udid && device.isAvailable).map(device => ({ ...device, runtimeId })));
  if (matches.length !== 1 || matches[0].state !== 'Booted' ||
      !/^com\.apple\.CoreSimulator\.SimRuntime\.iOS-[0-9-]+$/.test(matches[0].runtimeId))
    throw Error('Reserve and start this existing simulator first; setup does not boot or create devices');
  const hostUuid = run('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'])
    .match(/"IOPlatformUUID" = "([^"]+)"/)?.[1];
  if (!hostUuid) throw Error('Original physical Mac identity unavailable');
  const root = path.join(os.homedir(), '.aglit-ai/ios-simulator-input');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(root);
  if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== process.getuid() ||
      (st.mode & 0o777) !== 0o700 || fs.realpathSync(root) !== root)
    throw Error('Private original-user simulator input directory required');
  const file = path.join(root, 'config.json'), endpoint = path.join(root, values.udid + '.sock');
  let config = { version: 1, hostUuid, developerDir: values['developer-dir'], idbPath: values.idb, companions: {} };
  if (fs.existsSync(file)) {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.uid !== process.getuid() || st.nlink !== 1 ||
        (st.mode & 0o777) !== 0o600 || st.size > 32768) throw Error('Private simulator configuration required');
    config = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (config.version !== 1 || config.hostUuid !== hostUuid ||
        config.developerDir !== values['developer-dir'] || config.idbPath !== values.idb ||
        !config.companions || typeof config.companions !== 'object' || Array.isArray(config.companions))
      throw Error('Preserve the existing original-host input configuration');
  }
  let child;
  try {
    if (!fs.existsSync(endpoint)) {
      const log = fs.openSync(path.join(root, values.udid + '.log'), 'a', 0o600);
      try {
        child = spawn(values.companion, ['--udid', values.udid, '--grpc-domain-sock', endpoint,
          '--terminate-offline', '1', ...(values['while-booted'] ? [] : ['--idle-shutdown-time', '1800'])],
          { env, detached: true, stdio: ['ignore', log, log] });
        let spawnError;
        child.on('error', error => { spawnError = error; });
        for (let attempt = 0; attempt < 100 && !fs.existsSync(endpoint); attempt++) {
          if (spawnError || child.exitCode !== null) throw Error('Simulator companion did not start');
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      } finally { fs.closeSync(log); }
    }
    const socket = fs.lstatSync(endpoint);
    if (!socket.isSocket() || socket.uid !== process.getuid()) throw Error('Original-user companion socket required');
    const described = JSON.parse(run(values.idb, ['--companion', endpoint, 'describe', '--json'], env));
    if (described.udid !== values.udid || String(described.target_type ?? described.type).toLowerCase() !== 'simulator' ||
        String(described.state).toLowerCase() !== 'booted' ||
        String(described.os_version).replace(/^iOS\s+/, '').replace(/\./g, '-') !==
          matches[0].runtimeId.slice('com.apple.CoreSimulator.SimRuntime.iOS-'.length))
      throw Error('Companion does not describe the exact reserved simulator/runtime');
    config.companions[values.udid] = { runtimeId: matches[0].runtimeId, endpoint };
    const temporary = file + '.' + process.pid;
    fs.writeFileSync(temporary, JSON.stringify(config, null, 2), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, file);
    child?.unref();
    console.log(JSON.stringify({ ok: true, udid: values.udid, runtimeId: matches[0].runtimeId,
      companionPid: child?.pid, configuration: file,
      companionLifetime: child ? (values['while-booted'] ? 'while_booted' : 'idle_30_minutes') : 'existing_unchanged',
      next: 'Use p1_employee discover_devices and attach_device to refresh the same registration. ' +
        (!child ? 'Existing companion lifetime is unchanged.' : values['while-booted']
          ? 'Companion stays available until this exact simulator stops.'
          : 'Companion exits when the simulator stops or after 30 minutes idle.') }));
  } catch (error) {
    child?.kill('SIGTERM');
    throw error;
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
