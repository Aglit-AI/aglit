import path from 'node:path';
import { statfs } from 'node:fs/promises';
import { app } from 'electron';
import { container } from 'tsyringe';
import { readPipelineHealth, type PipelineHealth } from '@aglit-ai/pipeline-app/device-health';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { FileStorageManager } from '../core/file-storage-manager';
import { SystemSettingsService } from '../system-settings-service';
import { ComputerMetricsService } from '../core/computer-metrics-service';
import { TaskService } from '../task/task-service';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { customerPhoneScope } from './customer-phone-scope';
import { resolveEmployeeDeviceInventory } from './registered-device-service';
import { executePrivateEmployeeTool, privateEmployeeDevices, privateEmployeeRoster } from './private-employee-tools';

type Issue = 'offline' | 'unavailable' | 'low_disk' | 'stale_lease' | 'stuck_step' | 'version_behind';
type Profile = 'production' | 'staging' | 'dev';
type FleetDevice = {
  device_id: string;
  name: string;
  availability: 'online' | 'offline' | 'unavailable' | 'unknown';
  issues: Issue[];
  last_heartbeat?: string;
  profile?: Profile;
  version?: string;
  anywhere_access?: 'enabled' | 'disabled' | 'unknown';
  signed_in_accounts?: string[];
  metrics?: { cpu_percent?: number; memory_used_bytes?: number; memory_total_bytes?: number;
    disk_used_bytes?: number; disk_total_bytes?: number };
  tasks?: { running: number; queued: number };
  free_disk_bytes?: number;
  last_error?: string;
  controller_lease?: PipelineHealth['lease'];
  staging_pipelines?: Omit<PipelineHealth, 'lease' | 'lastError'>;
};
type Registration = Awaited<ReturnType<typeof privateEmployeeDevices>>[number];
type FleetSnapshot = {
  success: true;
  action: 'fleet_health';
  observed_at: string;
  partial: boolean;
  devices: FleetDevice[];
};

const LOW_DISK_BYTES = 50_000_000_000;
// One pass over the fleet should answer within ~12s: roster and health reads each
// get a short per-device budget and run in parallel, so an unreachable computer
// costs one timeout instead of holding a slot in a queue of four.
const ROSTER_TIMEOUT_MS = 5_000;
const PEER_TIMEOUT_MS = 6_000;
const PEER_CONCURRENCY = 16;

async function signedInAccounts(storage: FileStorageManager) {
  const stored = await storage.get<{ userSessions?: Record<string, { session?: { isActive?: boolean }; user?: { email?: unknown } }> }>('oauth', 'sessions')
    .catch(() => null);
  const emails = Object.values(stored?.userSessions ?? {}).filter(entry => entry?.session?.isActive)
    .map(entry => typeof entry.user?.email === 'string' ? entry.user.email.trim().toLowerCase() : '').filter(Boolean);
  return [...new Set(emails)].slice(0, 20);
}

function lastHeartbeat(device?: Registration) {
  const value = device?.lastSeen;
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : undefined;
}

function compareVersions(left: string, right: string) {
  return left.localeCompare(right, 'en', { numeric: true });
}

const finite = (value: number | null | undefined) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

function localMetrics(): FleetDevice['metrics'] {
  try {
    const { system } = container.resolve(ComputerMetricsService).getMetrics();
    return {
      cpu_percent: finite(system.cpuPercent), memory_used_bytes: finite(system.memoryUsedBytes),
      memory_total_bytes: finite(system.memoryTotalBytes), disk_used_bytes: finite(system.diskUsedBytes),
      disk_total_bytes: finite(system.diskTotalBytes),
    };
  } catch { return undefined; }
}

// Same rule as the Tasks page: an active run that is starting or running is In Progress; waiting is Queued.
async function localTaskCounts(): Promise<FleetDevice['tasks']> {
  const tasks = await container.resolve(TaskService).listTasks({ includeLatestRuns: false, includeFastRunState: true });
  let running = 0, queued = 0;
  for (const task of tasks) {
    const execution = task.latestRunExecution;
    if (execution?.isActive && (execution.state === 'starting' || execution.state === 'running')) running += 1;
    else if (execution?.state === 'waiting') queued += 1;
  }
  return { running, queued };
}

async function readLocalFleetHealth(storage: FileStorageManager, context: ToolExecutionContext, name?: string) {
  const employeeId = context.employeeId;
  const deviceId = getLocalSessionDeviceId();
  if (!employeeId || !deviceId || !app) throw Error('Original native device is unavailable');
  const desktopEnvironment = require('../../../../shared/desktop-environment.cjs');
  const packaged = desktopEnvironment.packagedDescriptor()?.environment;
  const profile: Profile = packaged ?? (app.isPackaged ? 'production' : 'dev');
  const staging = desktopEnvironment.descriptor('staging');
  const stagingRoot = profile === 'staging' ? path.join(storage.userDataPath, 'pipelines') :
    path.join(app.getPath('appData'), staging.productName, staging.profileName, 'pipelines');
  const currentRoot = profile === 'staging' ? stagingRoot : profile === 'production' && process.argv.includes('--computer-use')
    ? path.join(app.getPath('home'), '.aglit-ai', 'pipelines', 'device') : path.join(storage.userDataPath, 'pipelines');
  const stagingHealth = readPipelineHealth(stagingRoot);
  const currentHealth = currentRoot === stagingRoot ? stagingHealth : readPipelineHealth(currentRoot);
  const [catalog, current, disk, config, scope, accounts, tasks] = await Promise.all([
    stagingHealth, currentHealth,
    statfs(storage.userDataPath).catch(() => undefined),
    container.resolve(SystemSettingsService).getSettings().catch(() => undefined),
    customerPhoneScope(storage, employeeId).catch(() => null),
    signedInAccounts(storage),
    localTaskCounts().catch(() => undefined),
  ]);
  if (scope) await scope.scope.assertCurrent();
  context.abortSignal?.throwIfAborted();
  const assigned = scope ? resolveEmployeeDeviceInventory(scope.registry, scope.assignments, scope.scope).devices : [];
  const { lease: stagingLease, lastError: stagingError, ...stagingPipelines } = catalog;
  const issues: Issue[] = [];
  const freeDisk = disk ? disk.bavail * disk.bsize : undefined;
  if (freeDisk !== undefined && freeDisk < LOW_DISK_BYTES) issues.push('low_disk');
  if (current.catalogStatus === 'available' && current.lease === 'unheld') issues.push('stale_lease');
  if (catalog.steps.some(step => step.status === 'interrupted' || step.waitReason?.startsWith('Blocked:')))
    issues.push('stuck_step');
  const row: FleetDevice = {
    device_id: deviceId, name: assigned.find(device => device.deviceId === deviceId)?.displayName ?? name ?? 'This computer',
    availability: 'online', profile, version: app.getVersion(), free_disk_bytes: freeDisk,
    anywhere_access: config ? config.enableAnywhereAccess ? 'enabled' : 'disabled' : 'unknown', signed_in_accounts: accounts,
    metrics: localMetrics(), tasks,
    controller_lease: profile === 'staging' ? stagingLease : current.lease, staging_pipelines: stagingPipelines, issues,
    last_error: catalog.catalogStatus === 'unavailable' ? 'Staging Pipeline catalog could not be read' :
      stagingError ?? current.lastError,
  };
  const peripherals: FleetDevice[] = assigned.filter(device => device.deviceId !== deviceId).map(device => ({
    device_id: device.deviceId, name: device.displayName,
    availability: device.availability === 'online' || device.availability === 'offline' ? device.availability : 'unknown',
    issues: device.availability === 'offline' ? ['offline'] : [],
  }));
  return { devices: [row, ...peripherals], partial: !scope || catalog.catalogStatus === 'unavailable' ||
    (catalog.catalogStatus === 'available' && catalog.incomplete) };
}

function receivedSnapshot(value: unknown, deviceId: string): FleetSnapshot {
  const snapshot = value as FleetSnapshot | undefined;
  if (snapshot?.success !== true || snapshot.action !== 'fleet_health' || typeof snapshot.partial !== 'boolean' ||
      !Array.isArray(snapshot.devices) || snapshot.devices.length > 160 ||
      snapshot.devices.filter(device => device?.device_id === deviceId && device.availability === 'online').length !== 1 ||
      snapshot.devices.some(device => !device || typeof device.device_id !== 'string' || typeof device.name !== 'string' ||
        !Array.isArray(device.issues))) throw Error('Private device health response did not match enrolled device');
  return snapshot;
}

export async function readFleetHealth(localOnly: boolean, context?: ToolExecutionContext): Promise<FleetSnapshot> {
  if (!context?.employeeId || context.employeeTaskDelegation) throw Error('Original employee session required');
  const storage = container.resolve(FileStorageManager);
  const observed_at = new Date().toISOString();
  const envelope = { success: true, action: 'fleet_health', observed_at } as const;
  if (localOnly) return { ...envelope, ...await readLocalFleetHealth(storage, context) };

  const [roster, registrations] = await Promise.all([
    privateEmployeeRoster(storage, context, undefined, undefined, { timeoutMs: ROSTER_TIMEOUT_MS, concurrency: PEER_CONCURRENCY }),
    privateEmployeeDevices(storage, context.abortSignal).catch(() => undefined),
  ]);
  const registrationById = new Map(registrations?.map(device => [device.deviceId, device] as const));
  const devices = new Map<string, FleetDevice>();
  let partial = !registrations || roster.unavailable.length > 0;
  const put = (device: FleetDevice) => {
    if (devices.get(device.device_id)?.profile && !device.profile) return;
    devices.set(device.device_id, { ...device, last_heartbeat: lastHeartbeat(registrationById.get(device.device_id)) });
  };
  const unavailable = (deviceId: string, name: string, last_error: string) => {
    if (!deviceId) return;
    const registration = registrationById.get(deviceId);
    const availability = registration?.isHealthy === false ? 'offline' : registration?.isHealthy === true ? 'online' : 'unavailable';
    put({ device_id: deviceId, name: registration?.deviceName ?? name, availability,
      issues: availability === 'offline' ? ['offline', 'unavailable'] : ['unavailable'], last_error });
  };
  for (const entry of roster.unavailable) unavailable(entry.device_id, entry.device_name ?? 'Enrolled computer', 'Signed device inventory is unavailable');
  const owners = [...new Map(roster.employees.map(owner => [owner.deviceId, owner] as const)).values()];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PEER_CONCURRENCY, owners.length) }, async () => {
    while (next < owners.length) {
      const owner = owners[next++];
      const name = registrationById.get(owner.deviceId)?.deviceName ?? owner.name;
      try {
        if (owner.local) {
          const local = await readLocalFleetHealth(storage, context, name);
          local.devices.forEach(put);
          partial ||= local.partial;
        } else if (registrationById.get(owner.deviceId)?.isHealthy === false) {
          // The relay already reports this computer offline; asking it would only wait out the timeout.
          partial = true;
          unavailable(owner.deviceId, name, 'Computer is offline');
        } else {
          const timeout = AbortSignal.timeout(PEER_TIMEOUT_MS);
          const abortSignal = context.abortSignal ? AbortSignal.any([context.abortSignal, timeout]) : timeout;
          const reply = await executePrivateEmployeeTool(storage, owner, 'p1_employee',
            { action: 'fleet_health', local_only: true }, { ...context, abortSignal });
          if (reply.isError) throw Error('Private health read unavailable');
          const remote = receivedSnapshot(reply._meta?.result ?? reply.structuredContent, owner.deviceId);
          remote.devices.forEach(put);
          partial ||= remote.partial;
        }
      } catch {
        context.abortSignal?.throwIfAborted();
        partial = true;
        unavailable(owner.deviceId, name, 'Signed runtime health read is unavailable');
      }
    }
  }));
  for (const registration of registrations ?? []) {
    if (devices.has(registration.deviceId)) continue;
    partial = true;
    unavailable(registration.deviceId, 'Enrolled computer', 'Signed runtime health read is unavailable');
  }
  const rows = Array.from(devices.values());
  const newestByProfile = new Map<Profile, string>();
  for (const { profile, version } of rows) {
    if (!profile || !version) continue;
    const newest = newestByProfile.get(profile);
    if (!newest || compareVersions(version, newest) > 0) newestByProfile.set(profile, version);
  }
  for (const row of rows) {
    const newest = row.profile && newestByProfile.get(row.profile);
    if (newest && row.version && compareVersions(row.version, newest) < 0) row.issues.push('version_behind');
  }
  return { ...envelope, partial, devices: rows.sort((left, right) =>
    left.name.localeCompare(right.name) || left.device_id.localeCompare(right.device_id)) };
}
