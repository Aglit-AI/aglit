import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { RuntimeApi, Task } from '@aglit-ai/types';
import { getDelegatedTaskAuthor } from '../chat/delegated-task-author';
import type {
  EmployeeDeviceAssignment,
  RegisteredDeviceDescriptor,
} from '@aglit-ai/types/device-registration';
import { getEmployeeDesktopLabel } from '@aglit-ai/types/device-registration';
import { parseEmployeeTaskDelegation } from '@aglit-ai/types/employee-task-delegation';
import type { FileStorageManager } from '../core/file-storage-manager';
import { readEmployeeTaskReference } from './employee-task-dispatch';
import {
  resolveEmployeeDeviceInventory,
  selectEmployeeInventoryAssignments,
  type RegisteredDeviceScope,
} from './registered-device-service';
import { getManagedWorkspaceAgent } from '../workspace/workspace-service';

const safeId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(value);
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** Metadata only. Called after consolidated chat authorization; media retains its own
 * target-device authorization. Neither reporting lines nor task IDs grant screen access. */
export async function listChatDesktopParticipants(
  storage: FileStorageManager,
  registry: unknown,
  assignments: readonly EmployeeDeviceAssignment[],
  scope: RegisteredDeviceScope & { sessionId: string },
  sessionTask?: Task | null
): Promise<RuntimeApi.ChatDesktopParticipant[]> {
  if (!safeId(scope.employeeId) || !safeId(scope.sessionId))
    throw new Error('Invalid chat participant scope');
  const own = resolveEmployeeDeviceInventory(
    registry,
    selectEmployeeInventoryAssignments(assignments, scope),
    scope
  );
  const participant = async (
    assignment: EmployeeDeviceAssignment,
    device: RegisteredDeviceDescriptor,
    sessionId: string
  ): Promise<RuntimeApi.ChatDesktopParticipant> => {
    const profile = await getManagedWorkspaceAgent(storage, scope.workspaceId, assignment.employeeId);
    if (!profile?.name) throw new Error('The code-owned participant profile is unavailable');
    return {
      employeeId: assignment.employeeId,
      deviceId: device.deviceId,
      sessionId,
      displayName: profile.name,
      desktopLabel: getEmployeeDesktopLabel(profile.name, device.platform),
      // Read the already cached asset. Listing participants must never capture a screen.
      thumbnailUri: `/remote-access/api/session-assets/root-agent/device-latest-frame/desktop/latest.png?${new URLSearchParams(
        {
          deviceId: device.deviceId,
          workspaceId: scope.workspaceId,
          captureMode: 'cached',
          devicePreviewVersion: String(Math.floor(Date.now() / 120_000)),
        }
      )}`,
      ...(device.platform ? { platform: device.platform } : {}),
      ...(device.icon ? { icon: device.icon } : {}),
    };
  };
  const primary = own.assignment.primaryLaptopDeviceId
    ? own.devices.find(device => device.deviceId === own.assignment.primaryLaptopDeviceId) : undefined;
  // Peripheral-only employees have no desktop participant or desktop preview.
  if (!primary) return [];
  const participants = new Map([
    [primary.deviceId, await participant(own.assignment, primary, scope.sessionId)],
  ]);
  // An employee's own task chat has an inbound manager, not an outbound receipt.
  // Reuse the persisted task binding; a reporting line alone does not add a participant.
  if (
    sessionTask?.delegatedExecution?.role === 'employee' &&
    sessionTask.workspaceId === scope.workspaceId &&
    sessionTask.chatSessionId === scope.sessionId &&
    sessionTask.delegatedExecution.employeeId === scope.employeeId &&
    sessionTask.delegatedExecution.employeeDeviceId === scope.primaryLaptopDeviceId
  ) {
    const author = await getDelegatedTaskAuthor(sessionTask, storage);
    const manager = assignments.find(entry => entry.employeeId === author?.id);
    if (manager?.primaryLaptopDeviceId) {
      const managerScope = {
        workspaceId: scope.workspaceId,
        employeeId: manager.employeeId,
        primaryLaptopDeviceId: manager.primaryLaptopDeviceId,
      };
      const inventory = resolveEmployeeDeviceInventory(
        registry,
        selectEmployeeInventoryAssignments(assignments, managerScope),
        managerScope
      );
      const device = inventory.devices.find(
        entry => entry.deviceId === manager.primaryLaptopDeviceId
      )!;
      const employeeParticipant = participants.get(primary.deviceId)!;
      participants.clear();
      participants.set(
        device.deviceId,
        await participant(manager, device, sessionTask.delegatedExecution.originSessionId)
      );
      participants.set(primary.deviceId, employeeParticipant);
    }
  }
  const directory = path.join(
    storage.userDataPath,
    'employee-task-delegation',
    'outbound',
    scope.employeeId
  );
  let filenames: string[];
  try {
    filenames = await fs.readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [...participants.values()];
    throw error;
  }
  const references = await Promise.all(
    filenames
      .filter(name => /^et-[a-f0-9]{40}\.json$/.test(name))
      .map(name => readEmployeeTaskReference(storage, scope.employeeId, name.slice(0, -5)))
  );
  // Progress reports must not reorder thumbnails or silently switch the default
  // selected desktop. Order by confirmed delegation, not the latest report.
  references.sort(
    (a, b) =>
      (a.creationIntent?.confirmedAt ?? a.updatedAt).localeCompare(
        b.creationIntent?.confirmedAt ?? b.updatedAt
      ) || a.delegation.employeeTaskId.localeCompare(b.delegation.employeeTaskId)
  );
  for (const reference of references) {
    const delegation = parseEmployeeTaskDelegation(reference.delegation);
    if (
      delegation.originSessionId !== scope.sessionId ||
      delegation.sourceDeviceId !== scope.primaryLaptopDeviceId ||
      delegation.managerEmployeeId !== own.assignment.employeeId
    )
      continue;
    // Confirmed history remains part of this conversation after a reporting-line
    // change. This discovers source metadata only; every history/media/input read
    // still requires its normal current device/workspace authorization.
    const assignment = assignments.find(
      entry =>
        entry.employeeId === delegation.employeeId &&
        entry.employeeId === delegation.employeeId &&
        entry.primaryLaptopDeviceId === delegation.targetDeviceId
    );
    if (!assignment?.primaryLaptopDeviceId || !reference.creationIntent?.confirmedAt) continue;
    const result = reference.latestResult;
    const run = record(result?.run);
    const nestedRun = record(run?.run);
    const sessionId =
      result?.sessionId ??
      result?.selectedChatSessionId ??
      nestedRun?.chatSessionId ??
      run?.chatSessionId ??
      record(result?.task)?.chatSessionId;
    if (!safeId(sessionId)) continue;
    const employeeScope = {
      workspaceId: scope.workspaceId,
      employeeId: assignment.employeeId,
      primaryLaptopDeviceId: assignment.primaryLaptopDeviceId,
    };
    const employee = resolveEmployeeDeviceInventory(
      registry,
      selectEmployeeInventoryAssignments(assignments, employeeScope),
      employeeScope
    );
    const device = employee.devices.find(
      entry => entry.deviceId === assignment.primaryLaptopDeviceId
    )!;
    const employeeParticipant = await participant(assignment, device, sessionId);
    employeeParticipant.isActive = reference.handoff?.admission_status === 'running';
    // Retain every confirmed employee; a later delegation on the same device
    // replaces its session and moves it last for the default desktop choice.
    participants.delete(device.deviceId);
    participants.set(device.deviceId, employeeParticipant);
  }
  return [...participants.values()];
}
