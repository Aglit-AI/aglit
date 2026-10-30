#!/usr/bin/env node

/**
 * Keeps host-connected iPhones in a warm automation state.
 *
 * The bridge owns user-facing control; this watchdog handles the boring host
 * maintenance loop: detect configured USB devices, mount the developer image
 * whenever the phone is unlocked, and try one configured-passcode recovery when
 * a previously warm phone is locked.
 */

const http = require('node:http');

const bridgeUrl = (process.env.AGLIT_HOST_IOS_BRIDGE_URL || '').replace(/\/$/, '');
if (!bridgeUrl) {
  throw new Error('AGLIT_HOST_IOS_BRIDGE_URL is required for the host iOS watchdog.');
}
const intervalMs = Number.parseInt(process.env.AGLIT_HOST_IOS_WATCHDOG_INTERVAL_MS || '30000', 10);
const bundleId = (process.env.AGLIT_HOST_IOS_WATCHDOG_BUNDLE_ID || '').trim();
const configuredDevices = parseConfiguredDevices();
const lockedNoticeByUdid = new Map();
const unlockAttemptByUdid = new Map();
const globalPasscode = (process.env.AGLIT_IOS_DEVICE_PASSCODE || '').trim();
const unlockCooldownMs = Number.parseInt(
  process.env.AGLIT_HOST_IOS_WATCHDOG_UNLOCK_COOLDOWN_MS || '300000',
  10
);
const token = process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN || '';
const tunnelRecoveryByUdid = new Map();
const tunneldPort = Number(process.env.AGLIT_IOS_TUNNELD_PORT || 49151);
if (!Number.isInteger(tunneldPort) || tunneldPort < 1 || tunneldPort > 65535) {
  throw new Error('Invalid AGLIT_IOS_TUNNELD_PORT.');
}

async function ensureDeviceTunnel(udid) {
  // Only recover explicitly configured phones attached to this bridge. Never
  // clear other tunnels or restart the shared root daemon.
  if (!configuredDevices.some(device => device.udid === udid)) return;
  const origin = `http://127.0.0.1:${tunneldPort}`;
  const read = async pathname => {
    const response = await fetch(`${origin}${pathname}`, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`tunneld HTTP ${response.status}`);
    return response.json();
  };
  const tunnels = await read('/');
  if (Array.isArray(tunnels[udid]) && tunnels[udid].length > 0) return;
  const now = Date.now();
  if (now - (tunnelRecoveryByUdid.get(udid) || 0) < 60000) return;
  tunnelRecoveryByUdid.set(udid, now);
  console.log(`[host-ios-watchdog] Restoring missing USB tunnel for ${udid}.`);
  await read(`/start-tunnel?udid=${encodeURIComponent(udid)}&connection_type=usbmux`);
  const restored = await read('/');
  if (!Array.isArray(restored[udid]) || restored[udid].length === 0) {
    throw new Error(`USB tunnel still unavailable for ${udid}`);
  }
  console.log(`[host-ios-watchdog] USB tunnel restored for ${udid}.`);
}

function parseConfiguredDevices() {
  const raw = process.env.AGLIT_HOST_IOS_WATCHDOG_IOS_DEVICES_JSON || '[]';
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter(device => device && typeof device === 'object')
      : [];
  } catch {
    return [];
  }
}

function request(method, pathname, body, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, bridgeUrl);
    const payload = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request(
      url,
      {
        method,
        timeout: timeoutMs,
        headers: {
          ...(payload
            ? {
                'content-type': 'application/json',
                'content-length': String(payload.length),
              }
            : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
      },
      res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', chunk => {
          text += chunk;
        });
        res.on('end', () => {
          let parsed;
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = { ok: false, error: text };
          }
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error(parsed.error || `HTTP ${res.statusCode}`));
            return;
          }
          resolve(parsed);
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error(`Timed out after ${timeoutMs}ms`)));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function findConfig(device) {
  return (
    configuredDevices.find(
      entry =>
        entry.udid === device.udid ||
        (entry.name && device.name && String(entry.name) === String(device.name))
    ) || {}
  );
}

function getPasscode(config) {
  return String(config.passcode || config.unlockPasscode || globalPasscode || '').trim();
}

async function warmDevice(device) {
  const config = findConfig(device);
  const udid = device.udid;
  if (!udid) return;
  let unlockedThisTick = false;
  if (String(device.passwordProtected).toLowerCase() === 'true') {
    const passcode = getPasscode(config);
    if (passcode) {
      const lastAttempt = unlockAttemptByUdid.get(udid) || 0;
      const now = Date.now();
      if (now - lastAttempt < Math.max(unlockCooldownMs, 30000)) {
        return;
      }
      unlockAttemptByUdid.set(udid, now);
      const unlock = await request(
        'POST',
        '/mobile-action',
        { udid, action: 'unlock', passcode },
        45000
      );
      if (!unlock.ok) {
        console.warn(
          `[host-ios-watchdog] passcode unlock failed for ${udid}: ${
            unlock.error || JSON.stringify(unlock).slice(0, 500)
          }`
        );
        return;
      }
      console.log(
        `[host-ios-watchdog] passcode unlock succeeded for ${udid}; continuing warm probe.`
      );
      unlockedThisTick = true;
    } else {
      const lastNotice = lockedNoticeByUdid.get(udid) || 0;
      const now = Date.now();
      if (now - lastNotice > 5 * 60 * 1000) {
        lockedNoticeByUdid.set(udid, now);
        console.warn(
          `[host-ios-watchdog] ${udid} is locked; set AGLIT_IOS_DEVICE_PASSCODE or a configured device passcode to allow automatic recovery.`
        );
      }
      return;
    }
  }
  if (String(device.passwordProtected).toLowerCase() === 'true' && !unlockedThisTick) {
    const lastNotice = lockedNoticeByUdid.get(udid) || 0;
    const now = Date.now();
    if (now - lastNotice > 5 * 60 * 1000) {
      lockedNoticeByUdid.set(udid, now);
      console.warn(
        `[host-ios-watchdog] ${udid} is locked; manual unlock is required before the watchdog can keep it warm.`
      );
    }
    return;
  }
  lockedNoticeByUdid.delete(udid);
  unlockAttemptByUdid.delete(udid);

  await ensureDeviceTunnel(udid);

  // The /devices tick above is the lightweight USB liveness probe. Do not use
  // screenshots as a keepalive: CoreDevice capture can occupy the serialized
  // per-phone action gate for 30 seconds and starve real taps/presses while also
  // creating unnecessary device/host load.
  const shouldLaunchOnWarm = config.launchOnWarm === true || config.keepAppLaunched === true;
  const targetBundleId = shouldLaunchOnWarm ? String(config.bundleId || bundleId || '').trim() : '';
  if (targetBundleId) {
    const launch = await request('POST', '/launch', { udid, bundleId: targetBundleId }, 45000);
    if (!launch.ok) {
      console.warn(
        `[host-ios-watchdog] warm launch failed for ${udid}: ${
          launch.error || JSON.stringify(launch).slice(0, 500)
        }`
      );
    }
  }
}

async function tick() {
  try {
    const status = await request('GET', '/devices', null, 15000);
    const devices = Array.isArray(status.devices) ? status.devices : [];
    const selected =
      configuredDevices.length > 0
        ? devices.filter(device => configuredDevices.some(config => config.udid === device.udid))
        : devices;
    for (const device of selected) {
      await warmDevice(device);
    }
  } catch (error) {
    console.warn(`[host-ios-watchdog] tick failed: ${error.message || error}`);
  }
}

function startWatchdog() {
  let stopped = false;
  let timer = null;
  const schedule = async () => {
    await tick();
    if (!stopped) timer = setTimeout(schedule, Math.max(intervalMs, 5000));
  };
  schedule();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

if (require.main === module) {
  console.log(`[host-ios-watchdog] Watching ${bridgeUrl} every ${intervalMs}ms.`);
  startWatchdog();
}

module.exports = { request, startWatchdog, tick, ensureDeviceTunnel };
