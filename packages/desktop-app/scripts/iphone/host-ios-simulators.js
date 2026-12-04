'use strict';

// Runs behind the authenticated original-host bridge or admitted source-native adapter. Inventory
// never boots, creates, installs or erases a runtime. Input addresses an existing
// companion explicitly, avoiding idb's implicit companion startup by UDID.
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const { existsSync, lstatSync, realpathSync } = require('node:fs');
const { isIPv4 } = require('node:net');
const os = require('node:os');
const path = require('node:path');
const runFile = promisify(execFile);
const uuid = /^[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}$/i;
const runtimePattern = /^com\.apple\.CoreSimulator\.SimRuntime\.iOS-[0-9-]+$/;
const run = (file, args, options = {}) => runFile(file, args, {
  timeout: 10000, maxBuffer: 2 * 1024 * 1024, ...options,
});

// Shared demo bridges expose only the assigned guest and its dedicated
// simulator. Keep this optional for existing loopback development bridges.
function simulatorGuestScope({ bind, guest, token, simulatorIds }) {
  if (!guest) return undefined;
  const privateIPv4 = address => isIPv4(address) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(address);
  const ipv4 = address => address.split('.').reduce((value, part) => (value << 8) | Number(part), 0);
  if (!privateIPv4(bind) || !privateIPv4(guest) || bind === guest ||
      typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]{32,4096}$/.test(token)) {
    throw new Error('An authenticated simulator bridge requires its original private VM interface and guest address');
  }
  const matching = Object.entries(os.networkInterfaces()).filter(([name, addresses]) =>
    /^bridge[0-9]+$/.test(name) && addresses.some(info =>
      info.family === 'IPv4' && info.address === bind && !info.internal &&
      (ipv4(bind) & ipv4(info.netmask)) === (ipv4(guest) & ipv4(info.netmask))));
  if (matching.length !== 1) throw new Error('The simulator bridge must bind to the original private VM network');
  const ids = String(simulatorIds || '').split(',');
  if (ids.length > 16 || ids.some(id => !uuid.test(id)) || new Set(ids.map(id => id.toUpperCase())).size !== ids.length) {
    throw new Error('Select the exact simulator IDs to share with this guest');
  }
  return { guest, allowedUdids: new Set(ids.map(id => id.toUpperCase())) };
}

function privateSocket(endpoint) {
  if (typeof endpoint !== 'string' || !path.isAbsolute(endpoint) || endpoint.length > 103) return false;
  try {
    const directory = path.dirname(endpoint);
    const parent = lstatSync(directory), socket = lstatSync(endpoint);
    return parent.isDirectory() && parent.uid === process.getuid() && (parent.mode & 0o077) === 0 &&
      realpathSync(directory) === directory && socket.isSocket() && socket.uid === process.getuid();
  } catch (error) { if (['ENOENT', 'ENOTDIR'].includes(error.code)) return false; throw error; }
}

function companion(udid, configuration) {
  if (configuration) {
    const entry = configuration.companions[udid];
    if (!entry) return null;
    try {
      const st = lstatSync(entry.endpoint);
      if (!st.isSocket() || st.uid !== process.getuid()) return null;
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    return { file: configuration.idbPath, endpoint: entry.endpoint };
  }
  const file = process.env.AGLIT_IOS_SIMULATOR_IDB_PATH;
  const configured = JSON.parse(process.env.AGLIT_IOS_SIMULATOR_COMPANIONS || '{}');
  if (!configured || typeof configured !== 'object' || Array.isArray(configured))
    throw Error('Invalid original-host simulator companion configuration');
  const endpoint = configured[udid];
  const loopback = typeof endpoint === 'string' && /^127\.0\.0\.1:[0-9]{1,5}$/.test(endpoint) &&
    Number(endpoint.split(':')[1]) >= 1 && Number(endpoint.split(':')[1]) <= 65535;
  if (!file || !path.isAbsolute(file) || !existsSync(file) || (!loopback && !privateSocket(endpoint))) return null;
  return { file, endpoint };
}

const options = configuration => configuration ? { env: { ...process.env, DEVELOPER_DIR: configuration.developerDir } } : {};

async function listSimulators(configuration, allowedUdids) {
  if (process.platform !== 'darwin') return { ok: true, devices: [] };
  const { stdout } = await run('/usr/bin/xcrun', ['simctl', 'list', 'devices', 'available', '--json'], options(configuration));
  const inventory = JSON.parse(stdout);
  if (!inventory.devices || typeof inventory.devices !== 'object') throw Error('Invalid simulator inventory');
  const devices = [];
  for (const [runtimeId, entries] of Object.entries(inventory.devices)) {
    if (!runtimePattern.test(runtimeId) || !Array.isArray(entries)) continue;
    for (const device of entries) {
      if (!uuid.test(device.udid) || device.isAvailable !== true ||
          typeof device.name !== 'string' || !['Booted', 'Shutdown'].includes(device.state)) continue;
      const udid = device.udid.toUpperCase();
      if (allowedUdids && !allowedUdids.has(udid)) continue;
      devices.push({ udid, runtimeId,
        name: device.name.slice(0, 100), state: device.state,
        kind: /iPad/i.test(device.deviceTypeIdentifier || '') ? 'tablet' : 'phone',
        capabilities: ['screen_view', ...(companion(device.udid.toUpperCase(), configuration)
          ? ['pointer_input', 'text_input', 'hardware_buttons'] : [])] });
    }
  }
  if (devices.length > 128 || new Set(devices.map(device => device.udid)).size !== devices.length)
    throw Error('Ambiguous simulator inventory');
  return { ok: true, devices };
}

function validate(payload, fields) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).some(key => !fields.includes(key)) ||
      typeof payload.udid !== 'string' || !uuid.test(payload.udid) ||
      typeof payload.runtimeId !== 'string' || !runtimePattern.test(payload.runtimeId))
    throw Error('Invalid simulator request');
  for (const key of ['x', 'y', 'startX', 'startY', 'endX', 'endY', 'duration',
    'coordinateSpaceWidth', 'coordinateSpaceHeight']) {
    if (payload[key] !== undefined && (typeof payload[key] !== 'number' || !Number.isFinite(payload[key]) ||
        payload[key] < 0 || (key === 'duration' && payload[key] > 5))) throw Error('Invalid simulator geometry');
  }
  if (fields.includes('action') && !['tap', 'swipe', 'type', 'press'].includes(payload.action))
    throw Error('Unsupported simulator action');
  if (payload.text !== undefined && (typeof payload.text !== 'string' || payload.text.length > 10000))
    throw Error('Invalid simulator text');
}

async function target(payload, configuration, allowedUdids) {
  const device = (await listSimulators(configuration, allowedUdids)).devices.find(device =>
    device.udid === payload.udid && device.runtimeId === payload.runtimeId);
  if (!device || device.state !== 'Booted') throw Error('Start the registered simulator on its original host first');
  return device;
}

async function screenshot(payload, configuration, allowedUdids) {
  validate(payload, ['udid', 'runtimeId']);
  await target(payload, configuration, allowedUdids);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-simulator-frame-'));
  const file = path.join(directory, 'frame.png');
  try {
    await run('/usr/bin/xcrun', ['simctl', 'io', payload.udid, 'screenshot', '--type=png', file], options(configuration));
    const frame = await fs.readFile(file);
    if (frame.length > 16 * 1024 * 1024 || frame.length < 24 ||
        frame.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw Error('Invalid simulator frame');
    await target(payload, configuration, allowedUdids);
    return { ok: true, pngBase64: frame.toString('base64') };
  } finally {
    await fs.rm(file, { force: true });
    await fs.rmdir(directory);
  }
}

async function action(payload, configuration, allowedUdids) {
  validate(payload, ['udid', 'runtimeId', 'action', 'text', 'x', 'y', 'startX', 'startY', 'endX', 'endY',
    'duration', 'button', 'coordinateSpaceWidth', 'coordinateSpaceHeight']);
  await target(payload, configuration, allowedUdids);
  const configured = companion(payload.udid, configuration);
  if (!configured) throw Error('Simulator input requires its existing original-host companion');
  const invoke = async (args, overrides) => {
    try { return await run(configured.file, ['--companion', configured.endpoint, ...args], { ...options(configuration), ...overrides }); }
    catch { throw Error('Simulator input failed; inspect its visible outcome before trying again'); }
  };
  const description = JSON.parse((await invoke(['describe', '--json'])).stdout);
  if (String(description.udid).toUpperCase() !== payload.udid ||
      String(description.type ?? description.target_type).toLowerCase() !== 'simulator' ||
      String(description.state).toLowerCase() !== 'booted' ||
      String(description.os_version).replace(/^iOS\s+/, '').replace(/\./g, '-') !==
        payload.runtimeId.slice('com.apple.CoreSimulator.SimRuntime.iOS-'.length)) throw Error('Simulator companion identity changed');
  const width = Number(description.screen_dimensions?.width_points);
  const height = Number(description.screen_dimensions?.height_points);
  const point = (x, y) => {
    const sourceWidth = Number(payload.coordinateSpaceWidth), sourceHeight = Number(payload.coordinateSpaceHeight);
    if (![x, y, width, height, sourceWidth, sourceHeight].every(Number.isFinite) ||
        Math.min(width, height, sourceWidth, sourceHeight) <= 0 || x < 0 || y < 0 || x > sourceWidth || y > sourceHeight ||
        Math.abs(sourceWidth / sourceHeight - width / height) > 0.01)
      throw Error('Simulator input requires current screen geometry');
    return [String(Math.min(width - 1, Math.round(x * width / sourceWidth))),
      String(Math.min(height - 1, Math.round(y * height / sourceHeight)))];
  };
  let args;
  if (payload.action === 'tap') args = ['ui', 'tap', ...point(payload.x, payload.y)];
  else if (payload.action === 'swipe') {
    // A completed viewer drag supplies endpoints. Give its touch sequence a
    // duration so the simulator has time to recognize it as a gesture.
    args = ['ui', 'swipe', ...point(payload.startX, payload.startY),
      ...point(payload.endX, payload.endY), '--duration', String(payload.duration || 0.35)];
  }
  else if (payload.action === 'type' && typeof payload.text === 'string' && payload.text.length <= 10000) {
    const keys = { '\n': '40', '\t': '43', '\uE003': '42' };
    args = /^\uE003{2,32}$/.test(payload.text)
      ? ['ui', 'key-sequence', ...Array(payload.text.length).fill(keys['\uE003'])]
      : keys[payload.text] ? ['ui', 'key', keys[payload.text]] : ['ui', 'text', '--', payload.text];
  } else if (payload.action === 'press') {
    const buttons = { home: 'HOME', lock: 'LOCK', 'volume-up': 'VOLUME_UP', 'volume-down': 'VOLUME_DOWN' };
    if (!buttons[payload.button]) throw Error('Unsupported simulator button');
    args = ['ui', 'button', buttons[payload.button]];
  } else throw Error('Unsupported simulator action');
  await target(payload, configuration, allowedUdids);
  // Cold SimulatorKit/dtuhid initialization can exceed five seconds. One
  // bounded attempt; never replay a mutation after an unknown timeout.
  await invoke(args, { timeout: 45000 });
  return { ok: true };
}

module.exports = { listSimulators, screenshot, action, simulatorGuestScope };
