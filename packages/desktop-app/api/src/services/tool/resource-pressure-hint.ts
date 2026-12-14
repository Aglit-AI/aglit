import type { CallToolResult, ComputerMetricsSnapshot } from '@aglit-ai/types';
import type { OverloadDelegationReading } from '../devices/teammate-capacity-hint';

/** Lower than the dispatch guard: this only asks the agent to clean up, it never blocks work. */
const CPU_PERCENT = 80;
const MEMORY_PERCENT = 80;
const SWAP_PERCENT = 70;
/** Repeat at most this often per chat while the host stays hot. */
const COOLDOWN_MS = 2 * 60_000;

export const RESOURCE_PRESSURE_CLEANUP_HINT =
  'Resource pressure on this computer: {reading}. Before your next heavy step, close browser tabs this task opened and no longer needs, ' +
  'stop this task\'s idle live streams, captures, terminals, dev servers, watchers and temporary helpers through their normal controls, ' +
  'and avoid starting new builds or browsers until they are needed. Preserve the user\'s and other tasks\' tabs, open desktop views, ' +
  'active work, pending approvals and sign-ins. Do not mention this check unless it changes the outcome.';

/**
 * Cleanup alone cannot relieve a host that is overloaded by the work itself. On the
 * dispatch overload verdict, also point at teammates whose own verdict is nominal.
 */
const OVERLOAD_DELEGATION_HINT =
  'This computer is overloaded. Keep here only the steps that need it: its attached phones or equipment, ' +
  'its signed-in sessions, or files that exist only here. Hand other pieces of this work (renders, builds, ' +
  'research, drafting, browser work with test accounts) to a teammate with spare capacity: p1_employee ' +
  'action=create with that employee_id, a clear scope, inputs and acceptance checks. Verify it starts, then ' +
  'continue here instead of waiting. Respect the teammate\'s reservations and placement rules, keep this ' +
  'task, its history and approvals here, and use reassign_task only for a whole task that needs nothing on this computer.';

const teammateText = (delegation: OverloadDelegationReading): string => {
  if (!delegation.known)
    return 'Check teammate capacity with p1_employee action=list include_capacity=true before choosing one.';
  if (!delegation.teammates.length)
    return 'No teammate currently reports a nominal load: finish the smallest necessary steps here and do not start new heavy work.';
  return 'Teammates reporting a nominal load now: ' + delegation.teammates.map(teammate =>
    `${teammate.name} (employee_id ${teammate.employeeId}` +
    (teammate.cpuPercent !== null ? `, CPU ${teammate.cpuPercent}%` : '') +
    (teammate.activeRuns !== null ? `, ${teammate.activeRuns} active task runs` : '') + ')').join('; ') + '.';
};

const lastHintAt = new Map<string, number>();

const describe = (metrics: ComputerMetricsSnapshot): string | null => {
  const { cpuPercent, memoryPercent, memoryPressureLevel, swapUsedBytes, swapTotalBytes } = metrics.system;
  const swapPercent = typeof swapUsedBytes === 'number' && typeof swapTotalBytes === 'number' && swapTotalBytes > 0
    ? Math.round((swapUsedBytes / swapTotalBytes) * 100) : null;
  const reasons: string[] = [];
  if (typeof cpuPercent === 'number' && cpuPercent >= CPU_PERCENT) reasons.push(`CPU ${Math.round(cpuPercent)}%`);
  if (typeof memoryPercent === 'number' && memoryPercent >= MEMORY_PERCENT) reasons.push(`memory ${Math.round(memoryPercent)}%`);
  if (memoryPressureLevel === 'warn' || memoryPressureLevel === 'critical') reasons.push(`kernel memory pressure ${memoryPressureLevel}`);
  if (typeof swapPercent === 'number' && swapPercent >= SWAP_PERCENT) reasons.push(`swap ${swapPercent}%`);
  return reasons.length ? reasons.join(', ') : null;
};

/** Appends a cleanup reminder to the next tool result while the host is hot, throttled per chat. */
export const attachResourcePressureHint = (
  result: CallToolResult,
  sessionKey: string,
  readMetrics: () => ComputerMetricsSnapshot | null | undefined,
  now = Date.now(),
  readDelegation?: (metrics: ComputerMetricsSnapshot) => OverloadDelegationReading | null
): CallToolResult => {
  const last = lastHintAt.get(sessionKey);
  if (last !== undefined && now - last < COOLDOWN_MS) return result;
  let metrics: ComputerMetricsSnapshot | null | undefined;
  try { metrics = readMetrics(); } catch { return result; }
  let delegation: OverloadDelegationReading | null = null;
  try { delegation = metrics && readDelegation ? readDelegation(metrics) : null; } catch { delegation = null; }
  // The run-queue verdict can be pressured while CPU and memory percentages read normal.
  const reading = metrics ? describe(metrics) ?? (delegation ? 'run queue above two runnable tasks per core' : null) : null;
  if (!reading) return result;
  lastHintAt.set(sessionKey, now);
  if (lastHintAt.size > 500) lastHintAt.delete(lastHintAt.keys().next().value as string);
  const existing = typeof result._meta?.x_aglit_ai_hint === 'string' ? result._meta.x_aglit_ai_hint : '';
  return { ...result, _meta: { ...result._meta,
    x_aglit_ai_hint: [existing, RESOURCE_PRESSURE_CLEANUP_HINT.replace('{reading}', reading),
      delegation ? `${OVERLOAD_DELEGATION_HINT} ${teammateText(delegation)}` : ''].filter(Boolean).join('\n\n'),
  } };
};

export const resetResourcePressureHintsForTest = (): void => lastHintAt.clear();
