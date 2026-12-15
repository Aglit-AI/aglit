import type { ComputerMetricsSnapshot } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { evaluateProviderDispatchResourcePressure } from '../chat/resource-pressure';

/** A teammate whose own measured verdict is nominal, ranked for a handoff suggestion. */
export type SpareTeammate = { name: string; employeeId: string; cpuPercent: number | null; activeRuns: number | null };
export type OverloadDelegationReading = { teammates: SpareTeammate[]; known: boolean };

/**
 * Teammate capacity is a fan-out over the private channel, so it is never read on the
 * tool path. One refresh per employee runs in the background at most this often while
 * the host stays pressured; hints use the last completed read.
 */
const REFRESH_MS = 3 * 60_000;
const REFRESH_DEADLINE_MS = 30_000;
const SUGGESTED = 3;

type Entry = { readAt: number; known: boolean; spare: SpareTeammate[]; inFlight?: Promise<void> };
const cache = new Map<string, Entry>();

const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const spare = (entry: unknown): SpareTeammate | null => {
  const teammate = entry as { employee_id?: unknown; name?: unknown; capacity?: {
    status?: unknown; active_count?: unknown; device?: { load_status?: unknown; cpu_percent?: unknown } } };
  const capacity = teammate?.capacity;
  // Unknown or stale load is not idle: only a measured nominal verdict qualifies.
  if (typeof teammate?.employee_id !== 'string' || capacity?.status !== 'available' ||
      capacity.device?.load_status !== 'nominal') return null;
  const cpu = finite(capacity.device.cpu_percent);
  return {
    employeeId: teammate.employee_id,
    name: typeof teammate.name === 'string' && teammate.name.trim() ? teammate.name.trim() : teammate.employee_id,
    cpuPercent: cpu === null ? null : Math.round(cpu),
    activeRuns: finite(capacity.active_count),
  };
};

const refresh = (employeeId: string, sessionId: string | undefined, entry: Entry): void => {
  entry.inFlight = (async () => {
    const { listManagedEmployees } = await import('./employee-directory');
    const roster = await listManagedEmployees({ employeeId, sessionId,
      abortSignal: AbortSignal.timeout(REFRESH_DEADLINE_MS) } as ToolExecutionContext, true);
    entry.spare = (Array.isArray(roster.teammates) ? roster.teammates : [])
      .map(spare).filter((teammate): teammate is SpareTeammate => teammate !== null)
      .sort((a, b) => (a.activeRuns ?? Infinity) - (b.activeRuns ?? Infinity) ||
        (a.cpuPercent ?? Infinity) - (b.cpuPercent ?? Infinity))
      .slice(0, SUGGESTED);
    entry.known = true;
  })().catch(() => {
    // A failed read is unknown capacity, never "no teammate has room".
    entry.spare = [];
    entry.known = false;
  }).finally(() => {
    entry.readAt = Date.now();
    entry.inFlight = undefined;
  });
};

/**
 * Returns null unless this host's own overload verdict (the same one dispatch admission
 * uses, including a sustained run queue) is pressured. Never waits on the network.
 */
export function readOverloadDelegation(
  employeeId: string | undefined,
  sessionId: string | undefined,
  metrics: ComputerMetricsSnapshot,
  now = Date.now(),
): OverloadDelegationReading | null {
  if (!employeeId || !evaluateProviderDispatchResourcePressure(metrics, 'warn').pressured) return null;
  let entry = cache.get(employeeId);
  if (!entry) cache.set(employeeId, entry = { readAt: 0, known: false, spare: [] });
  if (!entry.inFlight && now - entry.readAt >= REFRESH_MS) refresh(employeeId, sessionId, entry);
  return { teammates: entry.spare, known: entry.known };
}
