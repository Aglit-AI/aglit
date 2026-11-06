import { AsyncLocalStorage } from 'node:async_hooks';
import type { MessageOrigin } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../tool/tool-provider-types';

export type TaskLifecycleActor = {
  kind: 'user' | 'agent';
  label: string;
  origin?: MessageOrigin;
};

// Internal execution context only. Never accepted from task/tool payloads.
const actors = new AsyncLocalStorage<TaskLifecycleActor | undefined>();
const verifiedSources = new WeakMap<
  TaskLifecycleActor,
  { sourceTeamId: string; targetTeamId: string; origin: MessageOrigin }
>();

/** Presentation provenance, not authorization: the destination route still enforces access. */
export function getVerifiedTaskLifecycleSource(
  actor: TaskLifecycleActor | undefined
): MessageOrigin | undefined {
  const source = actor && verifiedSources.get(actor);
  return source && source.sourceTeamId && source.sourceTeamId === source.targetTeamId
    ? source.origin
    : undefined;
}

/** Context is installed by the authenticated execution boundary, never tool arguments. */
export async function resolveTaskLifecycleActor(
  context: ToolExecutionContext | undefined,
  getAgentLabel: (employeeId: string) => Promise<string | undefined>
): Promise<TaskLifecycleActor | undefined> {
  if (!context) return undefined;
  const remoteAuth = context.metadata?.remoteAuth;
  const userEmail =
    remoteAuth && typeof remoteAuth === 'object' && 'userEmail' in remoteAuth
      ? remoteAuth.userEmail
      : undefined;
  if (
    !context.employeeTaskDelegation &&
    context.metadata?.userInitiated === true &&
    typeof userEmail === 'string' &&
    userEmail.trim()
  ) {
    return { kind: 'user', label: 'User' };
  }
  if (
    !context.employeeTaskDelegation &&
    (!context.employeeId || context.metadata?.localSdkOperator === true)
  )
    return undefined;

  try {
    const { container } = await import('tsyringe');
    const { FileStorageManager } = await import('../core/file-storage-manager');
    const { requireConfiguredTeamId } =
      await import('../tool/first-party-providers/system/tools/workspace-scope');
    const storage = container.resolve(FileStorageManager);
    const teamId = await requireConfiguredTeamId(storage);
    let actor: TaskLifecycleActor;
    if (context.employeeTaskDelegation) {
      const scope = context.employeeTaskDelegation;
      // Historical signed requests without a source stay unattributed; never substitute receiver.
      if (!scope.senderOrigin || scope.senderOrigin.sessionId !== scope.originSessionId)
        return undefined;
      const { getEmployeeCoordinationAuthor } = await import('./delegated-task-author');
      const author = await getEmployeeCoordinationAuthor(scope, storage);
      if (!author.origin) return undefined;
      actor = {
        kind: 'agent',
        label: author.origin.ticketId ?? author.origin.title,
        origin: author.origin,
      };
    } else {
      const employeeId = context.employeeId;
      if (!employeeId) return undefined;
      const label = await getAgentLabel(employeeId);
      if (!label) return undefined;
      actor = { kind: 'agent', label };
      const { resolveMessageOrigin } = await import('./message-origin-runtime');
      const origin = await resolveMessageOrigin(context);
      if (!origin) return actor;
      const { getManagedWorkspaceDeviceAssignments } =
        await import('../workspace/workspace-service');
      const assignments = await getManagedWorkspaceDeviceAssignments(storage, teamId);
      const exact = assignments.filter(
        entry => entry.employeeId === origin.employeeId && entry.primaryLaptopDeviceId === origin.deviceId
      );
      if (
        exact.length !== 1 ||
        origin.employeeId !== employeeId ||
        origin.sessionId !== context.sessionId
      )
        return actor;
      actor = { ...actor, origin };
    }
    // Reject a configuration change during resolution instead of mixing two team snapshots.
    const targetTeamId = await requireConfiguredTeamId(storage);
    if (targetTeamId !== teamId || !actor.origin) return undefined;
    const origin = Object.freeze({ ...actor.origin });
    actor = Object.freeze({ ...actor, origin });
    verifiedSources.set(actor, { sourceTeamId: teamId, targetTeamId, origin });
    return actor;
  } catch {
    // Missing, ambiguous, or conflicting provenance must never produce a source link.
    return undefined;
  }
}
export const getTaskLifecycleActor = () => actors.getStore();
export const withTaskLifecycleActor = <T>(actor: TaskLifecycleActor | undefined, run: () => T): T =>
  actors.run(actor, run);
