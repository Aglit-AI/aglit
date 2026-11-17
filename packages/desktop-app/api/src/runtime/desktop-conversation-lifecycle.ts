import { createSessionLifecycleService } from '@aglit-ai/runtime-api/node/conversations/session-lifecycle-state-service';
import { PathManager } from '../utils/path-manager';
import { randomUUID } from 'node:crypto';
import { taskSessionLifecycle, type TaskSessionLifecycle } from '../services/task/task-session-lifecycle';
export type * from '@aglit-ai/runtime-api/node/conversations/session-lifecycle-state-service';

const lifecycle = createSessionLifecycleService({
  getUserDataPath: () => PathManager.getUserDataPath(),
});

export const {
  onSessionTerminalState,
  readSessionTerminalReason,
  isSessionPersistentlyTerminal,
} = lifecycle;

export async function persistSessionTerminalState(...args: Parameters<typeof lifecycle.persistSessionTerminalState>) {
  const result = await lifecycle.persistSessionTerminalState(...args);
  const [sessionId, reason, options] = args;
  if (options?.employeeId) {
    const scope = { employeeId: options.employeeId, sessionId };
    if (!await taskSessionLifecycle<TaskSessionLifecycle | null>('get', scope))
      await taskSessionLifecycle('begin', { ...scope, turnId: randomUUID(), source: 'provider' });
    await taskSessionLifecycle('set', { ...scope, state: reason });
  }
  return result;
}

export async function clearSessionTerminalState(...args: Parameters<typeof lifecycle.clearSessionTerminalState>) {
  const result = await lifecycle.clearSessionTerminalState(...args);
  if (args[1]) {
    const scope = { employeeId: args[1], sessionId: args[0] };
    const previous = await taskSessionLifecycle<TaskSessionLifecycle | null>('get', scope);
    if (previous?.source !== 'codex' || !['running', 'awaiting_input'].includes(previous.state))
      await taskSessionLifecycle('begin', { ...scope, turnId: randomUUID(), source: 'provider' });
  }
  return result;
}

export async function clearCompletedSessionTerminalState(...args: Parameters<typeof lifecycle.clearCompletedSessionTerminalState>) {
  await lifecycle.clearCompletedSessionTerminalState(...args);
  if (args[1] && lifecycle.readSessionTerminalReason(...args) === null) {
    const scope = { employeeId: args[1], sessionId: args[0] };
    const previous = await taskSessionLifecycle<TaskSessionLifecycle | null>('get', scope);
    if (previous?.state === 'completed') await taskSessionLifecycle('begin', {
      ...scope, turnId: randomUUID(), source: 'provider',
    });
  }
}
