import type { CreateTaskRequest, Task } from '@aglit-ai/types';

export const DEVICE_MAINTENANCE_KEY_PREFIX = 'daily-device-maintenance:';

export type DeviceMaintenanceOwner = {
  deviceId: string;
  workspaceId: string;
  agentId: string;
  agentName: string;
};

/** A code-owned identity, never a daily/hourly report policy or caller role claim. */
export function isDeviceMaintenanceTask(
  task: Pick<Task, 'source' | 'isSystemTask' | 'systemTaskKey'>
): boolean {
  return (
    task.source === 'system' &&
    task.isSystemTask === true &&
    typeof task.systemTaskKey === 'string' &&
    task.systemTaskKey.startsWith(DEVICE_MAINTENANCE_KEY_PREFIX) &&
    task.systemTaskKey.length > DEVICE_MAINTENANCE_KEY_PREFIX.length
  );
}

const maintenanceObjective = `Perform the daily computer cleanup on this owning desktop device. Read aglit-computer-cleanup when available. This task authorizes only routine, guarded maintenance; preserve native approvals and every user pause.

Measure free bytes, CPU and swap before and after. Persist a timestamped nonsecret daily allocation ledger outside Git and compare the previous pass. Measure only bounded provenance-known worktrees/dependencies/build outputs, managed generations/pins, Git object statistics, known diagnostic logs/recording artifacts and supported OS staging/swap/APFS metadata. Missing categories remain unknown. Trace the largest newly growing allocation to its writer with bounded file-open/recent-log evidence, repair proven retention/lifecycle causes and report residual unexplained loss. An available update is not proof of a download; Git deletions retain historical objects. Do not scan all user data/caches or perform speculative purges/history rewriting. Verify the installed collector's latest marker/output instead of repeating stale failure claims.

Read canonical task/run/provider ownership and user activity. Recheck immediately before each mutation. Missing, stale or ambiguous ownership means preserve and report a skip. Do not count this maintenance run itself as other active work; all other providers, releases, commands, pending approvals and user interactions still count.

First enumerate every registered worktree of the exact owning repository with registered-worktree-census.py or mandatory git worktree list --porcelain fallback. Retain a row for every registration, including missing, locked, inaccessible and timed-out paths. Verify actual checkout-local sparse rules and materialized media; inherited sparse flags alone are insufficient. Unknown allocation, owner, run or pin fields remain protected, never omitted.

Clean only merged, Git-clean, inactive worktrees with completed canonical owners. Preserve dirty, staged, untracked, protected ignored content, paused/active/unknown owners and release sources. Use non-force Git operations, preserve recoverable commits and remote refs, and never rewrite history or delete remote branches. Use sparse worktrees and keep generated artifacts outside source.

Count and measure the exact owning project's packages/desktop-app/dist-dev-electron/generations compiler payload with a bounded ledger even when the checkout is protected; report it separately from managed deployment bundles. Do not extrapolate partial file measurements into exclusive reclaim or a daily growth rate. Use the supported owning-platform generation-retention collector, including fresh final process/open-file/mapping/controller and durable-pin checks. Inspect actual failures instead of bypassing guards; prove native Windows file, mapping, exact cwd and junction protection before collection. Use small serial bounded batches and retain every deferred disposition. Preserve current and required rollback generations, active sessions/providers, peer pins, deployment/build leases and unknown pins. Never independently delete generation directories or runtime/session/user data; preserve the original release owner's genuine pause.

Close only verified unused task-owned browser tabs and terminal PTYs through their exact native lifecycle controls. Preserve user/unknown tabs, profiles, credentials, unsaved edits, active commands and sessions with pending interaction. Stop only exact owned idle captures/dev tools through supported lifecycle; never broad pkill or foreground takeover.

Inspect system dialogs in the background with scoped desktop controls. Dismiss only verified obsolete task-owned informational dialogs using their observed safe dismissal control. Preserve credential/security/permission/unsaved-work/reboot dialogs and every pending tool approval. Do not blindly click OK, Allow or Install.

Check OS update availability through the supported managed update path. Routine system/security installation requires a fresh complete idle check: no other active work, user activity, pending approval/input or release, sufficient disk headroom and an explicitly authorized routine update. Preserve credentials and native approvals. Defer major OS upgrades and unsafe reboot; never install all updates blindly. If the platform lacks a supported capability, report that exact gap instead of claiming success.

Return a concise audit with before/after free bytes, net filesystem delta (not assumed reclaimed allocation), exact item counts, original evidence and skipped reasons. A clean exit is not proof of CPU recovery; report sustained-resource limits honestly.`;

export function buildDefaultDeviceMaintenanceTask(
  owner: DeviceMaintenanceOwner,
  timezone: string,
  now: Date = new Date()
): CreateTaskRequest {
  if (
    !owner ||
    ['deviceId', 'workspaceId', 'agentId', 'agentName'].some(
      key =>
        typeof owner[key as keyof DeviceMaintenanceOwner] !== 'string' ||
        !owner[key as keyof DeviceMaintenanceOwner].trim()
    )
  ) {
    throw new Error('Registered device and owning agent identity required');
  }
  const localDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  return {
    name: `${owner.agentName.trim()} Device Cleanup`,
    workspaceId: owner.workspaceId.trim(),
    description:
      'Guarded daily cleanup of inactive owned resources; check routine OS updates and install only at an authorized idle boundary.',
    source: 'system',
    isSystemTask: true,
    systemTaskKey: `${DEVICE_MAINTENANCE_KEY_PREFIX}${owner.deviceId.trim()}`,
    status: 'active',
    priority: 'p2',
    complexity: 'low',
    trigger: [
      {
        type: 'time',
        frequency: 'daily',
        startDate: localDate,
        timeOfDay: '03:00',
        timezone,
        runOnNextAvailability: true,
      },
    ],
    sequence: {
      tool: {
        id: 'daily-device-maintenance',
        type: 'call-tool',
        label: 'Maintain this computer',
        config: {
          toolId: 'p1_chat',
          agentId: owner.agentId.trim(),
          arguments: {
            action: 'send_message',
            message: maintenanceObjective,
            create_session_id: '{{workflow.sessionId}}',
          },
          metadata: { taskExecution: { autoApproveTools: false } },
        },
      },
    },
  };
}

type RegistryTaskService = {
  listTasks(options: {
    includeLatestRuns: false;
    includeFastRunState: false;
    includeSessionMetadata: false;
  }): Promise<Task[]>;
  createTask(payload: CreateTaskRequest): Promise<Task>;
};
const seedInFlight = new WeakMap<RegistryTaskService, Map<string, Promise<Task>>>();

/** Invoke only under the existing elected scheduler lease. Never rewrites a user's task. */
export async function ensureDefaultDeviceTasks(
  service: RegistryTaskService,
  owner: DeviceMaintenanceOwner,
  timezone: string,
  now = new Date()
): Promise<Task> {
  const definition = buildDefaultDeviceMaintenanceTask(owner, timezone, now);
  const key = definition.systemTaskKey!;
  let seeds = seedInFlight.get(service);
  if (!seeds) {
    seeds = new Map();
    seedInFlight.set(service, seeds);
  }
  const pending = seeds.get(key);
  if (pending) return pending;
  const operation = (async () => {
    const tasks = await service.listTasks({
      includeLatestRuns: false,
      includeFastRunState: false,
      includeSessionMetadata: false,
    });
    const existing = tasks.find(task => task.isSystemTask === true && task.systemTaskKey === key);
    // Keep paused/completed defaults, customized schedules, original chat and user edits.
    return existing ?? service.createTask(definition);
  })();
  seeds.set(key, operation);
  try {
    return await operation;
  } finally {
    seeds.delete(key);
  }
}
