import type { Task } from '@aglit-ai/types';
import type { components } from '@aglit-ai/types/generated/desktop-api-types';
import type { FileStorageManager } from '../core/file-storage-manager';
import { getConfiguredTeamId } from '../tool/first-party-providers/system/tools/workspace-scope';

export type AcceptanceEvidence = components['schemas']['DelegatedAcceptanceEvidence'];
const DATABASE = 'canonical-work-progress';
export const receivedEvidenceKey = (taskId: string) =>
  JSON.stringify(['employee-acceptance', taskId]);
const date = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 64 && Number.isFinite(Date.parse(value));
function exact(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(key => !keys.includes(key)) ||
    keys.some(key => !(key in value))
  )
    throw new Error('Invalid acceptance evidence fields');
}
const identityKeys = [
  'teamId',
  'taskId',
  'employeeId',
  'deviceId',
  'managerEmployeeId',
  'sessionId',
  'runId',
];

/** Called only with a response obtained through the existing authenticated signed delegation.
 * Routing IDs never establish authority: the persisted manager record and configured team bind it.
 */
export function validateAcceptanceEvidence(
  value: unknown,
  task: Task,
  teamId: string | null,
  runId?: string,
  sessionId?: string
): AcceptanceEvidence {
  exact(value, [...identityKeys, 'observedAt', 'scope', 'items']);
  if (
    identityKeys.some(
      key =>
        typeof value[key] !== 'string' ||
        !(value[key] as string).trim() ||
        (value[key] as string).length > 256
    ) ||
    !date(value.observedAt)
  )
    throw new Error('Invalid acceptance evidence identity');
  const owner = task.delegatedExecution;
  if (
    !teamId ||
    task.kind === 'project' ||
    value.teamId !== teamId ||
    value.taskId !== task.id ||
    owner?.role !== 'manager' ||
    owner.taskId !== task.id ||
    value.employeeId !== owner.employeeId ||
    value.deviceId !== owner.employeeDeviceId ||
    value.managerEmployeeId !== owner.managerEmployeeId ||
    (task.sequence?.tool?.config as { employeeId?: string } | undefined)?.employeeId !== owner.managerEmployeeId ||
    !owner.runId ||
    !owner.sessionId ||
    value.runId !== owner.runId ||
    value.sessionId !== owner.sessionId ||
    value.runId !== runId ||
    value.sessionId !== sessionId
  )
    throw new Error('Acceptance evidence does not match authenticated delegation');
  const scope = value.scope;
  exact(scope, ['taskId', 'revision', 'capturedAt', 'basis', 'itemIds', 'sessionId', 'employeeId']);
  if (
    scope.taskId !== task.id ||
    scope.employeeId !== value.employeeId ||
    scope.sessionId !== value.sessionId ||
    scope.basis !== 'original_acceptance_todos' ||
    !date(scope.capturedAt) ||
    scope.revision !== scope.capturedAt ||
    !date(task.createdAt) ||
    Date.parse(scope.capturedAt) < Date.parse(task.createdAt) ||
    Date.parse(value.observedAt) < Date.parse(scope.capturedAt) ||
    !Array.isArray(scope.itemIds) ||
    scope.itemIds.length > 1000 ||
    new Set(scope.itemIds).size !== scope.itemIds.length ||
    scope.itemIds.some(id => typeof id !== 'string' || !id.trim() || id.length > 256)
  )
    throw new Error('Invalid immutable acceptance scope');
  if (
    !Array.isArray(value.items) ||
    value.items.length !== scope.itemIds.length ||
    value.items.length > 1000
  )
    throw new Error('Incomplete acceptance evidence');
  const seen = new Set<string>();
  for (const item of value.items) {
    exact(item, ['id', 'status', 'updatedAt']);
    if (
      typeof item.id !== 'string' ||
      !scope.itemIds.includes(item.id) ||
      seen.has(item.id) ||
      typeof item.status !== 'string' ||
      !['pending', 'in_progress', 'processing', 'completed', 'cancelled'].includes(
        item.status
      ) ||
      !date(item.updatedAt) ||
      Date.parse(item.updatedAt) > Date.parse(value.observedAt)
    )
      throw new Error('Invalid original acceptance item');
    seen.add(item.id);
  }
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > 256 * 1024)
    throw new Error('Acceptance evidence exceeds byte bound');
  return value as unknown as AcceptanceEvidence;
}

const locks = new WeakMap<FileStorageManager, Map<string, Promise<void>>>();
/** Validate all input and the existing immutable scope/replay before the first write. */
export async function recordAcceptanceEvidence(
  storage: FileStorageManager,
  task: Task,
  value: unknown,
  runId?: string,
  sessionId?: string
): Promise<void> {
  const teamId = (await getConfiguredTeamId(storage)) ?? null;
  const incoming = validateAcceptanceEvidence(value, task, teamId, runId, sessionId);
  if (Date.parse(incoming.observedAt) > Date.now() + 5 * 60 * 1000)
    throw new Error('Acceptance observation is in the future');
  let owners = locks.get(storage);
  if (!owners) {
    owners = new Map();
    locks.set(storage, owners);
  }
  const key = receivedEvidenceKey(task.id);
  const prior = owners.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const chain = prior.then(() => gate);
  owners.set(key, chain);
  await prior;
  try {
    const existing = await storage.get<AcceptanceEvidence>(DATABASE, key);
    if (existing) {
      // The stored snapshot may belong to the previous run of this same session.
      // Incoming evidence must match the persisted current run (validated above);
      // only the historical run binding changes when validating the prior snapshot.
      validateAcceptanceEvidence(existing, {
        ...task,
        delegatedExecution: { ...task.delegatedExecution!, runId: existing.runId },
      }, teamId, existing.runId, sessionId);
      if (JSON.stringify(existing.scope) !== JSON.stringify(incoming.scope))
        throw new Error('Original acceptance scope is immutable');
      if (JSON.stringify(existing) === JSON.stringify(incoming)) return;
      if (Date.parse(incoming.observedAt) <= Date.parse(existing.observedAt))
        throw new Error('Conflicting or stale acceptance replay');
      const states = new Map(existing.items.map(item => [item.id, item]));
      for (const item of incoming.items) {
        const old = states.get(item.id)!;
        if (
          Date.parse(item.updatedAt) < Date.parse(old.updatedAt) ||
          (item.updatedAt === old.updatedAt && item.status !== old.status)
        )
          throw new Error('Conflicting or stale original item replay');
      }
    }
    await storage.put(DATABASE, key, incoming);
  } finally {
    release();
    if (owners.get(key) === chain) owners.delete(key);
  }
}
