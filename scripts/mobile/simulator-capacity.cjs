#!/usr/bin/env node
'use strict';
/**
 * Per-device simulator/emulator capacity. Every simulator holds 1–2 GB and its
 * own build/Metro processes, and our devices have 16 GB, so booting one per chat
 * pushes a device into swap and makes every assigned workload unstable.
 *
 *   node scripts/mobile/simulator-capacity.cjs status   # JSON: what is running
 *   node scripts/mobile/simulator-capacity.cjs check    # exit 0 if one more may boot
 *
 * `check` exits 3 when the device is at capacity and lists the running ones to
 * reuse (after checking docs/operations/device-reservations.md). It never stops
 * anything. Cap: AGLIT_MAX_SIMULATORS (default 2). Agle defaults to 0, per the
 * standing policy, unless AGLIT_ALLOW_AGLE_SIMULATOR=1 (Allen authorized it).
 */
const os = require('node:os');
const { execFileSync } = require('node:child_process');

function run(command, args) {
  try {
    return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 });
  } catch {
    return '';
  }
}

function iosSimulators() {
  if (process.platform !== 'darwin') return [];
  let devices = [];
  try {
    const listed = JSON.parse(run('xcrun', ['simctl', 'list', 'devices', 'booted', '-j']) || '{}').devices || {};
    devices = Object.entries(listed).flatMap(([runtime, items]) => items
      .filter(item => item.state === 'Booted')
      .map(item => ({ kind: 'ios', id: item.udid, name: item.name, runtime: runtime.split('.').pop() })));
  } catch { /* fall through to the process view */ }
  // simctl only sees the caller's device set; count launchd_sim processes too.
  const seen = new Set(devices.map(item => item.id));
  for (const line of run('ps', ['-Ao', 'command=']).split('\n')) {
    const match = /launchd_sim\b.*\/Devices\/([0-9A-F-]{36})\//i.exec(line);
    if (match && !seen.has(match[1])) {
      seen.add(match[1]);
      devices.push({ kind: 'ios', id: match[1], name: 'unlisted device set' });
    }
  }
  return devices;
}

function androidEmulators() {
  const ps = process.platform === 'win32'
    ? run('wmic', ['process', 'get', 'CommandLine'])
    : run('ps', ['-Ao', 'command=']);
  return ps.split(/\r?\n/)
    .filter(line => /qemu-system[^\s]*\b|emulator64-|\bemulator\b.*-avd\b/.test(line) && /-avd\s+\S+/.test(line))
    .map(line => ({ kind: 'android', id: /-avd\s+(\S+)/.exec(line)[1] }))
    .filter((item, index, all) => all.findIndex(other => other.id === item.id) === index);
}

function capacity() {
  const host = os.hostname();
  const agle = /^agle(?:-\d+)?(?:\.|$)/i.test(host);
  const configured = Number.parseInt(process.env.AGLIT_MAX_SIMULATORS ?? '', 10);
  let max = Number.isSafeInteger(configured) && configured >= 0 ? configured : 2;
  if (agle && process.env.AGLIT_ALLOW_AGLE_SIMULATOR !== '1') max = 0;
  const running = [...iosSimulators(), ...androidEmulators()];
  return { host, max, running, available: Math.max(0, max - running.length) };
}

if (require.main === module) {
  const command = process.argv[2] || 'status';
  const state = capacity();
  if (command === 'status') {
    process.stdout.write(JSON.stringify(state, null, 2) + '\n');
  } else if (command === 'check') {
    if (state.available > 0) {
      process.stdout.write(`ok: ${state.running.length}/${state.max} simulators running on ${state.host}\n`);
    } else {
      process.stderr.write(`At capacity: ${state.running.length}/${state.max} simulators/emulators on ${state.host}.\n` +
        (state.max === 0 ? 'Agle keeps simulators off unless Allen authorizes one (AGLIT_ALLOW_AGLE_SIMULATOR=1).\n' : '') +
        'Reuse a running one after checking docs/operations/device-reservations.md, or use another device. Do not stop another task\'s runtime.\n' +
        state.running.map(item => `  ${item.kind} ${item.id}${item.name ? ` (${item.name})` : ''}\n`).join(''));
      process.exitCode = 3;
    }
  } else {
    process.stderr.write('Usage: simulator-capacity.cjs status|check\n');
    process.exitCode = 2;
  }
}

module.exports = { capacity, iosSimulators, androidEmulators };
