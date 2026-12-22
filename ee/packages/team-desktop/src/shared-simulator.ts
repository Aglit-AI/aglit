// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import fs from 'node:fs';
import path from 'node:path';
import { matchRoute, RuntimeApiEndpoint, type RuntimeApiEndpointType } from '@aglit-ai/types';
import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';
import { getRestrictedTeamRole, getVerifiedRemoteWorkerEmail } from '../../../../packages/desktop-app/api/src/routers/remote-worker-api-gate';
import { getAuthenticatedRemoteChannel } from '../../../../packages/desktop-app/api/src/middleware/remote-channel-principal';
import type { RemoteAccessRequest } from '../../../../packages/desktop-app/api/src/middleware/remote-api-access-security-middleware';

const MAX_SHARE_CONFIG_BYTES = 8192;
const shareConfigByProfile = new Map<string, ReadonlySet<string>>();

function readShareConfig(profile: string): string[] {
  const file = path.join(profile, 'shared-simulators.json');
  if (fs.lstatSync(file).isSymbolicLink()) return [];
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_SHARE_CONFIG_BYTES ||
        (typeof process.getuid === 'function' && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
      return [];
    }
    const buffer = Buffer.alloc(MAX_SHARE_CONFIG_BYTES + 1);
    const length = fs.readSync(fd, buffer, 0, buffer.length, 0);
    if (!length || length > MAX_SHARE_CONFIG_BYTES) return [];
    const ids: unknown = JSON.parse(buffer.toString('utf8', 0, length));
    return Array.isArray(ids) && ids.every(id => typeof id === 'string' && /^[a-zA-Z0-9-]{1,128}$/.test(id)) ? ids : [];
  } finally {
    fs.closeSync(fd);
  }
}

/** One policy per running profile. Restarting Desktop to apply a policy change also ends its existing streams. */
export function sharedSimulatorDeviceIds(profile: string): ReadonlySet<string> {
  const cached = shareConfigByProfile.get(profile);
  if (cached) return cached;
  let ids: string[] = [];
  try {
    ids = readShareConfig(profile);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[Devices] Unable to read private shared-simulators.json');
    }
  }
  const configured = new Set(ids);
  shareConfigByProfile.set(profile, configured);
  return configured;
}

export function isAuthorizedSimulatorViewer(req: RemoteAccessRequest): boolean {
  const workerEmail = getVerifiedRemoteWorkerEmail(req);
  return !getRestrictedTeamRole(req) && workerEmail !== null &&
    workerEmail === req.remoteUser?.email?.trim().toLowerCase() &&
    getAuthenticatedRemoteChannel(req)?.kind === 'viewer';
}

export function isSharedSimulator(device: RegisteredDeviceDescriptor, hostDeviceId: string,
  sharedIds: ReadonlySet<string>): boolean {
  return sharedIds.has(device.deviceId) && device.runtime?.hostDeviceId === hostDeviceId &&
    (device.runtime.kind === 'ios_simulator' || device.runtime.kind === 'android_emulator');
}

const sharedSimulatorStreamEndpoints = new Set<RuntimeApiEndpointType>([
  RuntimeApiEndpoint.CONNECT_REMOTE_DESKTOP_WEB_RTC_HOST,
  RuntimeApiEndpoint.CREATE_REMOTE_DESKTOP_WEB_RTC_SESSION,
  RuntimeApiEndpoint.GET_REGISTERED_DEVICE_WEB_RTC_VIDEO,
  RuntimeApiEndpoint.GET_REGISTERED_DEVICE_WEB_RTC_FRAME,
  RuntimeApiEndpoint.SUBMIT_REMOTE_DESKTOP_WEB_RTC_INPUT,
]);

/** Keep shared simulator admission on the desktop signaling surface only. */
export function isDesktopWebRtcRequest(req: RemoteAccessRequest): boolean {
  const path = req.originalUrl.split('?')[0].replace(/^\/api(?=\/)/, '').replace(/\/$/, '');
  const match = matchRoute(req.method, path, 'remote');
  return !!match && sharedSimulatorStreamEndpoints.has(match.operationId);
}
