import { getRuntimeAPI } from '../../api/runtime-api';
import { requestScopedRemoteJson } from '../../api/scoped-remote-request';
import { loadRemoteDeviceInventory } from '../../stores/remoteDeviceInventory';
import type { PasswordRow } from './password-list';

interface PasswordSource {
  employeeId: string;
  deviceId?: string;
  teamId?: string;
}

interface SourcedPassword extends PasswordRow {
  target: PasswordSource;
}

interface PasswordMetadata {
  deviceId: string;
  teamId?: string;
  passwords: PasswordRow[];
}

type PasswordAction = { action: 'reveal'; id: string } |
  { action: 'update'; id: string; password: string };

async function requestPasswords<T>(target: PasswordSource, signal: AbortSignal, body?: PasswordAction) {
  const params = new URLSearchParams();
  if (target.teamId) params.set('teamId', target.teamId);
  const path = `/agents/${encodeURIComponent(target.employeeId)}/passwords${params.size ? '?' + params : ''}`;
  const method = body ? 'POST' : 'GET';
  const options = {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    remoteTunnelRetryLimit: 0,
    cache: 'no-store' as const,
  };
  const result = target.deviceId
    ? await requestScopedRemoteJson<T>({ deviceId: target.deviceId }, path, method, body, options)
    : await getRuntimeAPI().fetchJson<T>(method, path, body, options);
  signal.throwIfAborted();
  return result;
}

async function readSource(target: PasswordSource, signal: AbortSignal, source?: string) {
  const result = await requestPasswords<PasswordMetadata>(target, signal);
  if (target.deviceId && result.deviceId !== target.deviceId ||
      target.teamId && result.teamId !== target.teamId ||
      !Array.isArray(result.passwords)) throw Error('Password scope changed');
  return {
    ...result,
    rows: result.passwords.map(row => ({ ...row, target, source })),
  };
}

interface TeamDevice {
  deviceId: string;
  employeeId?: string;
  deviceName: string;
}

async function readDeviceEmployeeId(device: TeamDevice, signal: AbortSignal) {
  if (device.employeeId) return device.employeeId;
  // Older registrations omit the employee ID. Ask that specific verified
  // computer and leave owner verification to the protected password endpoint.
  const roster = await requestScopedRemoteJson<{ success?: boolean; agents?: { id?: string }[] }>(
    { deviceId: device.deviceId }, '/agents', 'GET', undefined, {
      signal, timeoutMs: 12000, cache: 'no-store',
    },
  );
  if (roster?.success !== true || !Array.isArray(roster.agents) || roster.agents.length !== 1)
    throw Error('Employee identity unavailable');
  const employeeId = roster.agents[0]?.id;
  if (typeof employeeId !== 'string' || !employeeId.trim()) throw Error('Employee identity unavailable');
  return employeeId;
}

async function readTeamDevices(teamId: string, devices: TeamDevice[], canEdit: boolean, signal: AbortSignal) {
  const unavailableSources: string[] = [];
  const rows: SourcedPassword[] = [];
  for (let start = 0; start < devices.length; start += 4) {
    signal.throwIfAborted();
    const batch = devices.slice(start, start + 4);
    const results = await Promise.allSettled(batch.map(async device => {
      const employeeId = await readDeviceEmployeeId(device, signal);
      const result = await readSource({
        employeeId, deviceId: device.deviceId, teamId,
      }, signal, device.deviceName);
      return result.rows.filter(row => row.shared).map(row => ({
        ...row, canEdit: canEdit && row.canEdit,
      }));
    }));
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') rows.push(...result.value);
      else unavailableSources.push(batch[index].deviceName);
    });
  }
  signal.throwIfAborted();
  rows.sort((a, b) => a.website.localeCompare(b.website) || a.username.localeCompare(b.username) ||
    (a.source ?? '').localeCompare(b.source ?? ''));
  return { rows, incomplete: unavailableSources.length > 0, unavailableSources };
}

export async function listTeamPasswords(
  teamId: string,
  roster: { deviceId: string; name: string }[],
  canEdit: boolean,
  signal: AbortSignal,
) {
  if (!roster.length) return { rows: [], incomplete: false };
  const { devices } = await loadRemoteDeviceInventory();
  signal.throwIfAborted();
  const byId = new Map(devices.map(device => [device.deviceId, device]));
  return readTeamDevices(teamId, roster.map(agent => ({
    deviceId: agent.deviceId, employeeId: byId.get(agent.deviceId)?.employeeId, deviceName: agent.name,
  })), canEdit, signal);
}

export async function listAgentPasswords(target: PasswordSource, signal: AbortSignal) {
  const current = await readSource(target, signal);
  if (!current.teamId) return { rows: current.rows };
  try {
    const { devices } = await loadRemoteDeviceInventory();
    signal.throwIfAborted();
    const peers = devices.filter(device => device.deviceId !== current.deviceId &&
      (device.employeeTeam?.id ?? device.teamId) === current.teamId);
    const shared = await readTeamDevices(current.teamId, peers, true, signal);
    return { ...shared, rows: [...current.rows, ...shared.rows] };
  } catch {
    signal.throwIfAborted();
    return { rows: current.rows, incomplete: true };
  }
}

export async function revealSettingsPassword(row: SourcedPassword, signal: AbortSignal) {
  const result = await requestPasswords<{ success: true; password: string }>(
    row.target, signal, { action: 'reveal', id: row.id },
  );
  if (result.success !== true || typeof result.password !== 'string') throw Error('Password unavailable');
  return result.password;
}

export async function updateSettingsPassword(row: SourcedPassword, password: string, signal: AbortSignal) {
  const result = await requestPasswords<{ success: true }>(
    row.target, signal, { action: 'update', id: row.id, password },
  );
  if (result.success !== true) throw Error('Password update unavailable');
}
