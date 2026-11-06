import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { readCustomerGuestLocalOwner } from '../user/customer-guest-local-owner';
import { hostPhoneBridgeConfiguration } from './host-phone-bridge';

const { readComputerUseDevelopment } = require('../../../../shared/computer-use-development.cjs');
const simulator = require('../../../../scripts/iphone/host-ios-simulators.js');
type Configuration = { version: 1; hostUuid: string; developerDir: string; idbPath: string;
  companions: Record<string, { runtimeId: string; endpoint: string }> };
type Connection = { hostDeviceId?: string; bridgeUrl: string; udid?: string; simulatorRuntimeId?: string };
let physicalHostUuid: string | undefined;

/** Source-native adapter behind the existing admitted registry/session boundary.
 * No new listener, credentials, routing identifiers or physical-phone fallback. */
export function localSimulatorAdapter(connection: Connection) {
  if (process.platform !== 'darwin' || !readComputerUseDevelopment() || readCustomerGuestLocalOwner() ||
      connection.hostDeviceId !== getLocalSessionDeviceId()) return null;
  const origin = new URL(connection.bridgeUrl);
  const configured = hostPhoneBridgeConfiguration().bridgeUrl;
  if (!configured || origin.origin !== new URL(configured).origin ||
      !['127.0.0.1', '[::1]'].includes(origin.hostname) || origin.pathname !== '/' ||
      origin.username || origin.password || origin.search || origin.hash) return null;
  const file = path.join(os.homedir(), '.aglit-ai/ios-simulator-input/config.json');
  if (fs.existsSync(path.dirname(file))) {
    const parent = fs.lstatSync(path.dirname(file));
    if (!parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== process.getuid?.() ||
        (parent.mode & 0o777) !== 0o700) throw Error('Private simulator input directory required');
  }
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  let config: Configuration;
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.uid !== process.getuid?.() || st.nlink !== 1 || (st.mode & 0o777) !== 0o600 ||
        st.size < 1 || st.size > 32768 || fs.realpathSync(file) !== file)
      throw Error('Private original-host simulator configuration required');
    config = JSON.parse(fs.readFileSync(fd, 'utf8'));
    const named = fs.lstatSync(file);
    if (named.ino !== st.ino || named.dev !== st.dev || named.mtimeMs !== st.mtimeMs ||
        named.ctimeMs !== st.ctimeMs || named.size !== st.size)
      throw Error('Simulator configuration changed');
  } finally { fs.closeSync(fd); }
  physicalHostUuid ??= String(execFileSync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'],
    { encoding: 'utf8', timeout: 2000, maxBuffer: 65536 })).match(/"IOPlatformUUID" = "([^"]+)"/)?.[1];
  if (config.version !== 1 || !physicalHostUuid || config.hostUuid !== physicalHostUuid ||
      typeof config.developerDir !== 'string' || !path.isAbsolute(config.developerDir) ||
      !fs.existsSync(path.join(config.developerDir, 'usr/bin/simctl')) ||
      typeof config.idbPath !== 'string' || !path.isAbsolute(config.idbPath) || !fs.existsSync(config.idbPath) ||
      !config.companions || typeof config.companions !== 'object' || Array.isArray(config.companions))
    throw Error('Simulator configuration does not match this original host');
  for (const [udid, entry] of Object.entries(config.companions)) {
    if (!/^[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}$/.test(udid) || !entry ||
        !/^com\.apple\.CoreSimulator\.SimRuntime\.iOS-[0-9-]+$/.test(entry.runtimeId) ||
        entry.endpoint !== path.join(path.dirname(file), udid + '.sock'))
      throw Error('Invalid original-host simulator companion');
  }
  if (connection.udid && config.companions[connection.udid]?.runtimeId !== connection.simulatorRuntimeId)
    return null;
  return {
    list: () => simulator.listSimulators(config),
    screenshot: () => simulator.screenshot({ udid: connection.udid, runtimeId: connection.simulatorRuntimeId }, config),
    action: (action: string, args: Record<string, unknown>) => simulator.action(
      { ...args, action, udid: connection.udid, runtimeId: connection.simulatorRuntimeId }, config),
  };
}
