import { AsyncLocalStorage } from 'node:async_hooks';
import type { MessageOrigin } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../tool/tool-provider-types';

export type TaskLifecycleActor = {
  kind: 'user' | 'agent';
  label: string;
  /** Authenticated human caller, never the task requester or device owner. */
  userEmail?: string;
  origin?: MessageOrigin;
};

// Internal execution context only. Never accepted from task/tool payloads.
const actors = new AsyncLocalStorage<TaskLifecycleActor | undefined>();
const verifiedSources = new WeakMap<TaskLifecycleActor, MessageOrigin>();

/** Presentation provenance, not authorization: the destination route still enforces access. */
export function getVerifiedTaskLifecycleSource(
  actor: TaskLifecycleActor | undefined
): MessageOrigin | undefined {
  return actor ? verifiedSources.get(actor) : undefined;
}

/** Context is installed by the authenticated execution boundary, never tool arguments. */
export async function resolveTaskLifecycleActor(
  context: ToolExecutionContext | undefined,
  getAgentLabel: (employeeId: string) => Promise<string | undefined>
): Promise<TaskLifecycleActor | undefined> {
  if (!context) return undefined;
  const browserUserEmail = context.metadata?.taskLifecycleUserEmail;
  const remoteAuth = context.metadata?.remoteAuth;
  const userEmail =
    remoteAuth && typeof remoteAuth === 'object' && 'userEmail' in remoteAuth
      ? remoteAuth.userEmail
      : undefined;
  if (
    !context.employeeTaskDelegation &&
    (context.metadata?.userInitiated === true ||
      (typeof browserUserEmail === 'string' && browserUserEmail.trim() === userEmail)) &&
    typeof userEmail === 'string' &&
    userEmail.trim()
  ) {
    return { kind: 'user', label: 'User', userEmail: userEmail.trim() };
  }
  if (
    !context.employeeTaskDelegation &&
    (!context.employeeId || context.metadata?.localSdkOperator === true)
  )
    return undefined;

  // The retired manager-delegation envelope cannot establish an actor.
  if (context.employeeTaskDelegation || !context.employeeId) return undefined;
  try {
    const label = await getAgentLabel(context.employeeId);
    if (!label) return undefined;
    const actor: TaskLifecycleActor = { kind: 'agent', label };
    const { resolveMessageOrigin } = await import('./message-origin-runtime');
    const origin = await resolveMessageOrigin(context);
    if (!origin || origin.employeeId !== context.employeeId || origin.sessionId !== context.sessionId)
      return actor;
    const frozenOrigin = Object.freeze({ ...origin });
    const verified = Object.freeze({ ...actor, origin: frozenOrigin });
    verifiedSources.set(verified, frozenOrigin);
    return verified;
  } catch {
    return undefined;
  }
}

export const getTaskLifecycleActor = () => actors.getStore();
export const withTaskLifecycleActor = <T>(actor: TaskLifecycleActor | undefined, run: () => T): T =>
  actors.run(actor, run);
