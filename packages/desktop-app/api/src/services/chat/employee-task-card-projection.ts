import path from 'node:path';
import { promises as fs } from 'node:fs';
import type { EmployeeTaskCard } from '@aglit-ai/types';
import type { EmployeeDeviceAssignment } from '@aglit-ai/types/generated/runtime-api-types';
import {
  parseEmployeeTaskDelegation,
  resolveEmployeeDelegationAssignments,
} from '@aglit-ai/types/employee-task-delegation';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { EmployeeTaskReference } from '../devices/employee-task-dispatch';
import { resolveEmployeeHandoffState } from '../devices/employee-task-handoff-state';

export type EmployeeCardScope = {
  agentId: string;
  sessionId: string;
  workspaceId: string;
  deviceId: string;
};
const timestamp = (value: unknown): string | null =>
  typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;

/** Project actual local receipts, never manufactured tool executions or remote requests. */
export function projectEmployeeTaskCards(
  references: EmployeeTaskReference[],
  scope: EmployeeCardScope,
  assignments: EmployeeDeviceAssignment[]
): EmployeeTaskCard[] {
  const cards = new Map<string, EmployeeTaskCard>();
  for (const reference of references) {
    try {
      const delegation = parseEmployeeTaskDelegation(reference.delegation);
      if (
        delegation.originSessionId !== scope.sessionId ||
        delegation.workspaceId !== scope.workspaceId ||
        delegation.sourceDeviceId !== scope.deviceId
      )
        continue;
      const ownership = resolveEmployeeDelegationAssignments(delegation, assignments);
      if (!ownership || ownership.manager.agentId !== scope.agentId) continue;
      const saved = reference.handoff;
      if (
        saved &&
        (saved.employee_id !== delegation.employeeId || saved.task_id !== delegation.employeeTaskId)
      )
        continue;
      const task = reference.latestResult?.task as
        | { name?: string; createdAt?: string }
        | undefined;
      const handoff = saved ?? {
        employee_id: delegation.employeeId,
        employee_name: reference.employeeDisplayName,
        task_id: delegation.employeeTaskId,
        task_name: task?.name,
        ...resolveEmployeeHandoffState('get', reference.latestResult ?? {}, false),
      };
      if (!handoff.employee_name || !timestamp(reference.updatedAt)) continue;
      const card: EmployeeTaskCard = {
        handoff,
        createdAt: timestamp(reference.createdAt) ?? timestamp(task?.createdAt),
        updatedAt: reference.updatedAt,
      };
      const prior = cards.get(handoff.task_id);
      if (!prior || prior.updatedAt < card.updatedAt) cards.set(handoff.task_id, card);
    } catch {
      // Invalid or foreign receipts cannot widen the authenticated session scope.
    }
  }
  return [...cards.values()].sort(
    (a, b) =>
      (a.createdAt ?? '').localeCompare(b.createdAt ?? '') ||
      a.handoff.task_id.localeCompare(b.handoff.task_id)
  );
}

export async function loadEmployeeTaskCards(
  sessionPath: string,
  storage: FileStorageManager,
  workspaceId: string | undefined
): Promise<EmployeeTaskCard[]> {
  if (!workspaceId) return [];
  const sessionId = path.basename(sessionPath);
  const agentId = path.basename(path.dirname(path.dirname(sessionPath)));
  if (
    path.resolve(storage.userDataPath, 'agents', agentId, 'sessions', sessionId) !==
    path.resolve(sessionPath)
  )
    return [];
  const { getManagedWorkspaceDeviceAssignments } = await import('../workspace/workspace-service');
  const { getDeviceId } = await import('../remote/remote-access-service');
  const deviceId =
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
    process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
    getDeviceId();
  const assignments = await getManagedWorkspaceDeviceAssignments(storage, workspaceId);
  if (
    !assignments.some(item => item.agentId === agentId && item.primaryLaptopDeviceId === deviceId)
  )
    return [];
  const directory = path.join(
    storage.userDataPath,
    'employee-task-delegation',
    'outbound',
    agentId
  );
  let filenames: string[];
  try {
    filenames = await fs.readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const references: EmployeeTaskReference[] = [];
  for (const filename of filenames.filter(name => /^et-[a-f0-9]{40}\.json$/.test(name))) {
    try {
      const reference = JSON.parse(
        await fs.readFile(path.join(directory, filename), 'utf8')
      ) as EmployeeTaskReference;
      if (`${reference.delegation?.employeeTaskId}.json` === filename) references.push(reference);
    } catch {
      /* An incomplete receipt does not hide other authorized cards. */
    }
  }
  return projectEmployeeTaskCards(
    references,
    { agentId, sessionId, workspaceId, deviceId },
    assignments
  );
}
