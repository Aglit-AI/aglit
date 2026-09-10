import path from 'node:path';
import type { ToolExecutionRecord } from '@aglit-ai/types';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { EmployeeTaskReference } from '../devices/employee-task-dispatch';

const record = (value: unknown): Record<string, any> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : undefined;

/** Enrich authenticated history from local receipts only; never poll or start employee work. */
export async function hydrateEmployeeTaskCards(
  executions: ToolExecutionRecord[], sessionPath: string, storage: FileStorageManager,
  readReference: (agentId: string, taskId: string) => Promise<EmployeeTaskReference> = async (agentId, taskId) => {
    const { readEmployeeTaskReference } = await import('../devices/employee-task-dispatch');
    return readEmployeeTaskReference(storage, agentId, taskId);
  }
): Promise<void> {
  const sessionId = path.basename(sessionPath);
  const agentId = path.basename(path.dirname(path.dirname(sessionPath)));
  if (path.resolve(storage.userDataPath, 'agents', agentId, 'sessions', sessionId) !== path.resolve(sessionPath)) return;
  const receipts = new Map<string, EmployeeTaskReference | null>();
  for (const execution of executions) {
    const meta = { ...record(execution.metadata), ...record(record(execution.result)?._meta), ...record(execution._meta) };
    const reference = record(meta.employeeTask);
    const scope = record(reference?.delegation);
    const taskId = scope?.employeeTaskId;
    if (typeof taskId !== 'string' || !/^et-[a-f0-9]{40}$/.test(taskId) || scope?.originSessionId !== sessionId) continue;
    if (!receipts.has(taskId)) {
      try { receipts.set(taskId, await readReference(agentId, taskId)); }
      catch { receipts.set(taskId, null); }
    }
    const latest = receipts.get(taskId);
    if (!latest || latest.updatedAt < String(reference?.updatedAt ?? '')) continue;
    if (['originSessionId', 'employeeTaskId', 'employeeId', 'managerEmployeeId', 'workspaceId', 'sourceDeviceId', 'targetDeviceId', 'agentId']
      .some(key => !scope?.[key] || scope[key] !== (latest.delegation as unknown as Record<string, unknown>)[key])) continue;
    execution._meta = { ...meta, employeeTask: latest };
  }
}
