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
  files?: { id: string; name: string; size: number }[];
  supportsAdd?: boolean;
}

type PasswordAction = { action: 'reveal'; id: string } |
  { action: 'delete'; id: string } |
  { action: 'update'; id: string; password?: string; description?: string } |
  { action: 'create_credential'; website: string; username: string; password: string; description?: string } |
  { action: 'upload_file'; name: string; content: string } |
  { action: 'download_file'; id: string };

async function requestPasswords<T>(target: PasswordSource, signal: AbortSignal, body?: PasswordAction, enrollmentOnly = false) {
  const params = new URLSearchParams();
  if (target.teamId) params.set('teamId', target.teamId);
  const path = `/agents/${encodeURIComponent(target.employeeId)}/passwords${params.size ? '?' + params : ''}`;
  const method = body ? 'POST' : 'GET';
  const options = {
    signal: AbortSignal.any([signal, AbortSignal.timeout(target.deviceId && !body ? 60000 : 12000)]),
    remoteTunnelRetryLimit: 0,
    cache: 'no-store' as const,
  };
  const result = target.deviceId
    ? await requestScopedRemoteJson<T>({ deviceId: target.deviceId }, path, method, body, { ...options, enrollmentOnly })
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

async function readDeviceEmployeeId(device: TeamDevice, signal: AbortSignal, enrollmentOnly = false) {
  if (device.employeeId) return device.employeeId;
  // Older registrations omit the employee ID. Ask that specific verified
  // computer and leave owner verification to the protected password endpoint.
  const roster = await requestScopedRemoteJson<{ success?: boolean; agents?: { id?: string }[] }>(
    { deviceId: device.deviceId }, '/agents', 'GET', undefined, {
      signal, timeoutMs: 12000, cache: 'no-store', enrollmentOnly,
    },
  );
  if (roster?.success !== true || !Array.isArray(roster.agents) || roster.agents.length !== 1)
    throw Error('Employee identity unavailable');
  const employeeId = roster.agents[0]?.id;
  if (typeof employeeId !== 'string' || !employeeId.trim()) throw Error('Employee identity unavailable');
  return employeeId;
}

async function readTeamDevices(teamId: string, devices: TeamDevice[], canEdit: boolean, signal: AbortSignal, includeFiles = false) {
  const unavailableSources: string[] = [];
  const unsupportedSources: string[] = [];
  const rows: SourcedPassword[] = [];
  const sources: { deviceId: string; name: string }[] = [];
  for (let start = 0; start < devices.length; start += 4) {
    signal.throwIfAborted();
    const batch = devices.slice(start, start + 4);
    const results = await Promise.allSettled(batch.map(async device => {
      const employeeId = await readDeviceEmployeeId(device, signal);
      const result = await readSource({
        employeeId, deviceId: device.deviceId, teamId,
      }, signal, device.deviceName);
      const target = { employeeId, deviceId: device.deviceId, teamId };
      const files: SourcedPassword[] = (includeFiles && Array.isArray(result.files) ? result.files : [])
        .filter(file => file && typeof file.name === 'string' && /^[a-f0-9]{64}$/.test(file.id) &&
          Number.isSafeInteger(file.size) && file.size > 0 && file.size <= 64 * 1024)
        .map(file => ({ id: file.id, website: file.name, username: '', shared: true, canEdit: false,
          canDownload: canEdit, fileSize: file.size, source: device.deviceName, target }));
      return {
        rows: [...result.rows.filter(row => row.shared).map(row => ({
          ...row, canEdit: canEdit && row.canEdit, canDelete: canEdit && row.canDelete,
        })), ...files],
        supportsAdd: result.supportsAdd === true,
      };
    }));
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        rows.push(...result.value.rows);
        if (includeFiles && canEdit) {
          if (result.value.supportsAdd) sources.push({
            deviceId: batch[index].deviceId, name: batch[index].deviceName,
          });
          else unsupportedSources.push(batch[index].deviceName);
        }
      } else unavailableSources.push(batch[index].deviceName);
    });
  }
  signal.throwIfAborted();
  rows.sort((a, b) => a.website.localeCompare(b.website) || a.username.localeCompare(b.username) ||
    (a.source ?? '').localeCompare(b.source ?? ''));
  return { rows, incomplete: unavailableSources.length > 0, unavailableSources, unsupportedSources, sources };
}

async function resolveTeamPasswordDevices(roster: { deviceId: string; name: string }[], signal: AbortSignal) {
  if (!roster.length) return [];
  const { devices } = await loadRemoteDeviceInventory();
  signal.throwIfAborted();
  const byId = new Map(devices.map(device => [device.deviceId, device]));
  return roster.map(agent => ({
    deviceId: agent.deviceId, employeeId: byId.get(agent.deviceId)?.employeeId, deviceName: agent.name,
  }));
}

export async function listTeamPasswords(
  teamId: string,
  roster: { deviceId: string; name: string }[],
  canEdit: boolean,
  signal: AbortSignal,
) {
  return readTeamDevices(teamId, await resolveTeamPasswordDevices(roster, signal), canEdit, signal, true);
}

export async function countTeamPasswords(teamId: string, roster: { deviceId: string; name: string }[], signal: AbortSignal) {
  const devices = await resolveTeamPasswordDevices(roster, signal);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  let count = 0;
  let nextDevice = 0;
  let completed = 0;
  const readCounts = async () => {
    while (!deadline.aborted && nextDevice < devices.length) {
      const device = devices[nextDevice++];
      const { deviceId } = device;
      const attempt = AbortSignal.any([deadline, AbortSignal.timeout(4000)]);
      try {
        const employeeId = await readDeviceEmployeeId(device, attempt, true);
        const result = await requestPasswords<PasswordMetadata>({ deviceId, employeeId, teamId }, attempt, undefined, true);
        if (result.deviceId !== deviceId || result.teamId !== teamId || !Array.isArray(result.passwords)) continue;
        count += result.passwords.filter(row => row.shared).length;
        completed++;
      } catch {
        signal.throwIfAborted();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, devices.length) }, readCounts));
  signal.throwIfAborted();
  return { count, incomplete: completed !== devices.length };
}

export async function listAgentPasswords(target: PasswordSource, signal: AbortSignal) {
  const current = await readSource(target, signal);
  if (!current.teamId) return { rows: current.rows };
  const sources = current.supportsAdd ? [{ deviceId: current.deviceId, name: 'This employee' }] : [];
  try {
    const { devices } = await loadRemoteDeviceInventory();
    signal.throwIfAborted();
    const peers = devices.filter(device => device.deviceId !== current.deviceId &&
      (device.employeeTeam?.id ?? device.teamId) === current.teamId);
    const shared = await readTeamDevices(current.teamId, peers, true, signal);
    return { ...shared, sources, rows: [...current.rows, ...shared.rows] };
  } catch {
    signal.throwIfAborted();
    return { rows: current.rows, sources, incomplete: true };
  }
}

export async function revealSettingsPassword(row: SourcedPassword, signal: AbortSignal) {
  const result = await requestPasswords<{ success: true; password: string }>(
    row.target, signal, { action: 'reveal', id: row.id },
  );
  if (result.success !== true || typeof result.password !== 'string') throw Error('Password unavailable');
  return result.password;
}

export async function updateSettingsPassword(row: SourcedPassword, password: string | undefined, signal: AbortSignal, description?: string) {
  const result = await requestPasswords<{ success: true }>(
    row.target, signal, { action: 'update', id: row.id, password, description },
  );
  if (result.success !== true) throw Error('Password update unavailable');
}

export const maxPasswordFileBytes = 64 * 1024;

export async function deleteSettingsPassword(row: SourcedPassword, signal: AbortSignal) {
  const result = await requestPasswords<{ success: true }>(row.target, signal, { action: 'delete', id: row.id });
  if (result.success !== true) throw Error('Password deletion unavailable');
}

export async function saveAgentPassword(target: PasswordSource, sourceDeviceId: string, action: { website: string; username: string; password: string } | File, signal: AbortSignal) {
  if (action instanceof File) throw Error('Choose a password entry');
  const current = await readSource(target, signal);
  if (current.deviceId !== sourceDeviceId) throw Error('Password scope changed');
  if (!current.teamId || !current.supportsAdd) throw Error('Team administrator required');
  const result = await requestPasswords<{ success: true }>({ ...target, teamId: current.teamId }, signal, { action: 'create_credential', ...action });
  if (result.success !== true) throw Error('Save could not be confirmed.');
}

export async function saveTeamPassword(teamId: string, source: { deviceId: string; name: string },
  action: { website: string; username: string; password: string } | File, signal: AbortSignal) {
  const { devices } = await loadRemoteDeviceInventory();
  const current = devices.find(device => device.deviceId === source.deviceId);
  const employeeId = await readDeviceEmployeeId({ deviceId: source.deviceId,
    employeeId: current?.employeeId, deviceName: source.name }, signal);
  const target = { deviceId: source.deviceId, employeeId, teamId };
  let body: PasswordAction;
  if (action instanceof File) {
    if (action.size < 1 || action.size > maxPasswordFileBytes) throw Error('Choose a file between 1 byte and 64 KiB.');
    const bytes = new Uint8Array(await action.arrayBuffer());
    try {
      const chunks: string[] = [];
      for (let i = 0; i < bytes.length; i += 8192)
        chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
      body = { action: 'upload_file', name: action.name, content: btoa(chunks.join('')) };
    } finally {
      bytes.fill(0);
    }
  } else {
    body = { action: 'create_credential', ...action };
  }
  signal.throwIfAborted();
  const result = await requestPasswords<{ success: true }>(target, signal, body);
  if (result.success !== true) throw Error('Save could not be confirmed.');
}

export async function downloadTeamPasswordFile(row: SourcedPassword, signal: AbortSignal) {
  const result = await requestPasswords<{ success: true; name: string; content: string }>(
    row.target, signal, { action: 'download_file', id: row.id },
  );
  if (result.success !== true || result.name !== row.website || typeof result.content !== 'string' ||
      result.content.length > Math.ceil(maxPasswordFileBytes / 3) * 4) throw Error('File unavailable');
  const bytes = Uint8Array.from(atob(result.content), character => character.charCodeAt(0));
  if (bytes.length !== row.fileSize) throw Error('File changed');
  return new Blob([bytes], { type: 'application/octet-stream' });
}
