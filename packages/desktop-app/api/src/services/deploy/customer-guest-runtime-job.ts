import type { ProviderInvocationRecord } from './provider-invocation-registry';
import type { CustomerGuestRuntimeJobObservation } from './customer-guest-supervisor-lifecycle';

/** Native observer supplies registered records and actual live process-tree snapshots.
 * These locators observe a job; they never authorize a session or select arbitrary code.
 */
export function observeCustomerRuntimeJob(
  records: readonly ProviderInvocationRecord[],
  employeeId: string,
  sessionId: string,
  generations: readonly { generationId: string; ownerPids: ReadonlySet<number> }[],
  isAlive: (pid: number) => boolean
): CustomerGuestRuntimeJobObservation {
  const active: { state: 'active'; jobId: string; generationId: string }[] = [];
  let matched = false;
  for (const { record } of records) {
    if (record.employeeId !== employeeId || record.sessionId !== sessionId) continue;
    matched = true;
    const pid = record.pid, owner = record.ownerProcessPid;
    if (!Number.isSafeInteger(pid) || (pid as number) <= 0 || !Number.isSafeInteger(owner) || (owner as number) <= 0 ||
        typeof record.streamId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(record.streamId) ||
        typeof record.startTime !== 'number' || !Number.isFinite(record.startTime) || record.startTime <= 0) return { state: 'unknown' };
    const owners = generations.filter(g => g.ownerPids.has(owner as number) && g.ownerPids.has(pid as number));
    if (isAlive(pid as number)) {
      if (owners.length !== 1) return { state: 'unknown' };
      active.push({ state: 'active', generationId: owners[0].generationId,
        jobId: `${record.streamId}:${record.startTime}:${owner}:${pid}` });
    } else if (generations.filter(g => g.ownerPids.has(owner as number)).length !== 1) {
      return { state: 'unknown' };
    }
  }
  if (active.length === 1) return active[0];
  if (active.length > 1 || !matched) return { state: 'unknown' };
  return { state: 'inactive' };
}
