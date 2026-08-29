#!/usr/bin/env node

/**
 * Launches the Aglit iOS app on a host-connected physical iPhone.
 *
 * This is intentionally desktop-owned runtime glue. It talks to the host iOS
 * bridge and never starts Metro, Simulator, or xcodebuild inside the VM.
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const clientPath = path.join(__dirname, 'host-ios-device-client.js');
const nodeBin = process.execPath;
const requestedUdid = (
  process.env.AGLIT_IOS_DEVICE_UDID ||
  process.env.EXPO_IOS_DEVICE ||
  ''
).trim();
const managedIosDevice = resolveManagedIosDeviceConfig(requestedUdid);
const bundleId = (
  process.env.AGLIT_IOS_BUNDLE_ID ||
  managedIosDevice?.bundleId ||
  'ai.aglit.mobile'
).trim();
const passcode = (process.env.AGLIT_IOS_DEVICE_PASSCODE || managedIosDevice?.passcode || '').trim();

function readManagedDeviceRegistry() {
  const candidates = [
    path.resolve(
      __dirname,
      '..',
      '..',
      '..',
      '..',
      'packages',
      'public-api',
      'src',
      'worker',
      'managed-device-registry.json'
    ),
    path.resolve(
      process.cwd(),
      'packages',
      'public-api',
      'src',
      'worker',
      'managed-device-registry.json'
    ),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
        return Array.isArray(parsed) ? parsed : [];
      }
    } catch {
      // Ignore malformed optional registry and fall back to env/defaults.
    }
  }
  return [];
}

function resolveManagedIosDeviceConfig(requestedDevice) {
  const managedDeviceId = (process.env.AGLIT_MANAGED_DEVICE_ID || '6274c588cc041450').trim();
  const registry = readManagedDeviceRegistry();
  const managedDevice =
    registry.find(entry => entry?.deviceId === managedDeviceId) ||
    registry.find(entry => entry?.deviceName === 'Agle') ||
    null;
  const iosDevices = Array.isArray(managedDevice?.iosDevices) ? managedDevice.iosDevices : [];
  const requested = String(requestedDevice || '').trim();
  return (
    (requested
      ? iosDevices.find(device => device?.udid === requested || device?.name === requested)
      : iosDevices[0]) || null
  );
}

function runClient(args, options = {}) {
  const result = spawnSync(nodeBin, [clientPath, ...args], {
    cwd: path.resolve(__dirname, '..', '..', '..'),
    encoding: 'utf8',
    ...options,
  });
  if (result.status !== 0) {
    const message = result.stderr.trim() || result.stdout.trim() || `${args.join(' ')} failed`;
    throw new Error(message);
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    return { ok: true, stdout: result.stdout };
  }
}

function resolveDevice() {
  const status = runClient(['status']);
  const devices = Array.isArray(status.devices) ? status.devices : [];
  const device =
    (requestedUdid
      ? devices.find(
          candidate => candidate.udid === requestedUdid || candidate.name === requestedUdid
        )
      : devices[0]) || null;
  if (!device?.udid) {
    throw new Error(
      requestedUdid
        ? `Host iOS bridge did not return requested iPhone ${requestedUdid}.`
        : 'Host iOS bridge did not return a connected iPhone.'
    );
  }
  return { status, device };
}

function main() {
  const { status, device } = resolveDevice();
  const udid = device.udid;

  if (String(device.passwordProtected).toLowerCase() === 'true') {
    try {
      runClient(
        passcode ? ['mobile-action', udid, 'unlock', passcode] : ['mobile-action', udid, 'unlock']
      );
    } catch (error) {
      console.warn(
        `[host-iphone-launch] Unlock failed; continuing to launch app: ${error.message}`
      );
    }
  } else {
    try {
      runClient(['mobile-action', udid, 'wake']);
    } catch (error) {
      console.warn(`[host-iphone-launch] Wake failed; continuing to launch app: ${error.message}`);
    }
  }

  const launch = runClient(['launch', udid, bundleId]);
  if (!status.bindHost || !status.port) {
    throw new Error('Host iOS bridge status did not return its exact bound endpoint.');
  }
  const streamUrl = `http://${status.bindHost}:${status.port}/control?udid=${encodeURIComponent(udid)}&fps=1`;
  process.stdout.write(
    `${JSON.stringify(
      {
        ok: launch.ok !== false,
        device,
        bundleId,
        launch,
        controlUrl: streamUrl,
      },
      null,
      2
    )}\n`
  );
}

try {
  main();
} catch (error) {
  console.error(`[host-iphone-launch] ${error.message || error}`);
  process.exit(1);
}
