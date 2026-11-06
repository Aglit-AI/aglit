import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Task } from '@aglit-ai/types';
import type { components } from '@aglit-ai/types/generated/desktop-api-types';
import type { FileStorageManager } from '../core/file-storage-manager';
import { getConfiguredTeamId } from '../tool/first-party-providers/system/tools/workspace-scope';
import { getTaskDefinitionEmployeeId } from './task-definition-contract';
import { receivedEvidenceKey, validateAcceptanceEvidence, type AcceptanceEvidence } from './delegated-acceptance-evidence';

export type ProgressMeasure = components['schemas']['ProgressMeasure'];
export type WorkProgress = components['schemas']['WorkProgress'];
const DATABASE = 'canonical-work-progress';
const MAX_TODO_BYTES = 256 * 1024;
const MAX_SCOPE_ITEMS = 1000;
const EXCLUDED = new Set(['cancelled', 'duplicate', 'wont_do', 'not_reproducible', 'other']);
type Todo = { id?: string; type?: string; status?: string; updatedAt?: string };
export type OriginalProgressScope = components['schemas']['CanonicalProgressScope'];
export type DeliveryAcceptance = components['schemas']['CanonicalDeliveryReview'];
const key = (task: Task) => JSON.stringify([task.id]);

/** Read old keys only through server configuration; new evidence has no workspace field. */
function progressLedger(storage: FileStorageManager) {
  let configuredTeam: ReturnType<typeof getConfiguredTeamId> | undefined;
  return async <T>(parts: string[], legacyPosition = 0): Promise<T | null> => {
    let record = await storage.get<T>(DATABASE, JSON.stringify(parts));
    if (!record) {
      configuredTeam ??= getConfiguredTeamId(storage);
      const teamConfigurationId = await configuredTeam;
      if (teamConfigurationId) {
        const legacyParts = [...parts];
        legacyParts.splice(legacyPosition, 0, teamConfigurationId);
        record = await storage.get<T>(DATABASE, JSON.stringify(legacyParts));
      }
    }
    if (record && typeof record === 'object' && !Array.isArray(record)) {
      const { workspaceId: retired, ...value } = record as Record<string, unknown>;
      void retired;
      return value as T;
    }
    return record;
  };
}
const validDate = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value));
const validScope = (
  task: Task,
  scope: OriginalProgressScope | null
): scope is OriginalProgressScope =>
  !!scope &&
  scope.taskId === task.id &&
  typeof scope.revision === 'string' &&
  !!scope.revision &&
  validDate(scope.capturedAt) &&
  Array.isArray(scope.itemIds) &&
  scope.itemIds.length <= MAX_SCOPE_ITEMS &&
  new Set(scope.itemIds).size === scope.itemIds.length &&
  scope.itemIds.every(id => typeof id === 'string' && !!id);

export const measure = (
  basis: ProgressMeasure['basis'],
  asOf: string,
  completed: number | null = null,
  total: number | null = null,
  reason: string | null = 'canonical_evidence_unavailable',
  sourceAsOf: string | null = null,
  scopeRevision: string | null = null
): ProgressMeasure => ({
  percentageComplete:
    reason === null && completed !== null && total !== null && total > 0
      ? Math.round((completed / total) * 10000) / 100
      : null,
  completed,
  total,
  basis,
  reason: total === 0 && reason === null ? 'empty_original_scope' : reason,
  asOf,
  sourceAsOf,
  scopeRevision,
});

export const unavailableProgress = (task: Task, asOf: string, reason: string): WorkProgress => ({
  ...measure(
    task.kind === 'project' ? 'accepted_canonical_deliverables' : 'original_acceptance_todos',
    asOf,
    null,
    null,
    reason
  ),
  implementation: measure('implementation', asOf),
  review: measure('review', asOf, null, null, 'manager_acceptance_unavailable'),
  deployment: measure('deployment', asOf, null, null, 'deployment_evidence_unavailable'),
});

/** Pure canonical projection: frozen identity set; later additions cannot shrink or expand it. */
export function projectAcceptanceTodos(
  task: Task,
  scope: OriginalProgressScope,
  todos: Todo[],
  asOf: string
): WorkProgress {
  if (!validScope(task, scope) || scope.basis !== 'original_acceptance_todos') {
    return unavailableProgress(task, asOf, 'original_acceptance_scope_unavailable');
  }
  const ids = new Set(scope.itemIds);
  const byId = new Map<string, Todo>();
  for (const todo of todos) {
    if (!todo.id || !ids.has(todo.id) || (todo.type && todo.type !== 'todo')) continue;
    if (byId.has(todo.id)) return unavailableProgress(task, asOf, 'ambiguous_original_items');
    byId.set(todo.id, todo);
  }
  const sourceAsOf = [...byId.values()]
    .map(todo => todo.updatedAt)
    .filter(validDate)
    .concat(scope.capturedAt)
    .sort((a, b) => Date.parse(a) - Date.parse(b))
    .at(-1)!;
  const missing = byId.size !== ids.size;
  const invalidState = [...byId.values()].some(
    todo =>
      !['pending', 'in_progress', 'processing', 'completed', 'cancelled'].includes(
        String(todo.status)
      )
  );
  const completed = EXCLUDED.has(String(task.resolution))
    ? 0
    : [...byId.values()].filter(todo => todo.status === 'completed').length;
  const main = measure(
    'original_acceptance_todos',
    asOf,
    missing || invalidState ? null : completed,
    ids.size,
    missing ? 'original_items_missing' : invalidState ? 'original_item_state_unavailable' : null,
    sourceAsOf,
    scope.revision
  );
  return {
    ...main,
    implementation: { ...main, basis: 'implementation' },
    review: measure(
      'review',
      asOf,
      null,
      ids.size,
      'manager_acceptance_unavailable',
      null,
      scope.revision
    ),
    deployment: measure(
      'deployment',
      asOf,
      null,
      ids.size,
      'deployment_evidence_unavailable',
      null,
      scope.revision
    ),
  };
}

/** Manager acceptance is explicit evidence, independent of terminal task/run labels. */
export function projectAcceptedDeliverables(
  project: Task,
  scope: OriginalProgressScope,
  children: Task[],
  acceptance: DeliveryAcceptance[],
  asOf: string
): WorkProgress {
  if (!validScope(project, scope) || scope.basis !== 'accepted_canonical_deliverables') {
    return unavailableProgress(project, asOf, 'original_delivery_scope_unavailable');
  }
  const ids = new Set(scope.itemIds);
  const canonical = new Map<string, Task>();
  for (const child of children) {
    if (
      !ids.has(child.id) ||
      child.parentTaskId !== project.id ||
      child.delegatedExecution?.role === 'employee'
    )
      continue;
    if (canonical.has(child.id))
      return unavailableProgress(project, asOf, 'ambiguous_canonical_deliverables');
    canonical.set(child.id, child);
  }
  const records = new Map<string, DeliveryAcceptance>();
  for (const entry of acceptance) {
    if (
      !ids.has(entry.taskId) ||
      !entry.acceptedByEmployeeId ||
      entry.acceptedByEmployeeId !== getTaskDefinitionEmployeeId(project) ||
      !entry.evidenceId ||
      !validDate(entry.acceptedAt) ||
      !['pending', 'accepted', 'rejected'].includes(entry.decision)
    )
      continue;
    if (records.has(entry.taskId))
      return unavailableProgress(project, asOf, 'ambiguous_acceptance_evidence');
    records.set(entry.taskId, entry);
  }
  const delivered = [...canonical.values()].filter(
    child =>
      !EXCLUDED.has(String(child.resolution)) && records.get(child.id)?.decision === 'accepted'
  );
  const evidenceUnavailable = canonical.size !== ids.size || records.size !== ids.size;
  const sourceAsOf = [...records.values()]
    .map(entry => entry.acceptedAt)
    .concat(scope.capturedAt)
    .sort((a, b) => Date.parse(a) - Date.parse(b))
    .at(-1)!;
  // A removed/cancelled item stays in the original denominator and earns no delivery credit.
  const main = measure(
    'accepted_canonical_deliverables',
    asOf,
    evidenceUnavailable ? null : EXCLUDED.has(String(project.resolution)) ? 0 : delivered.length,
    ids.size,
    evidenceUnavailable ? 'canonical_delivery_evidence_unavailable' : null,
    sourceAsOf,
    scope.revision
  );
  const deployed = EXCLUDED.has(String(project.resolution))
    ? 0
    : delivered.filter(child => {
        const entry = records.get(child.id)!;
        return (
          entry.deploymentState === 'deployed' &&
          validDate(entry.deployedAt) &&
          !!entry.deploymentEvidenceId
        );
      }).length;
  const deploymentKnown =
    !evidenceUnavailable &&
    ids.size > 0 &&
    [...canonical.values()].every(child => {
      if (EXCLUDED.has(String(child.resolution))) return true;
      const entry = records.get(child.id)!;
      return (
        validDate(entry.deploymentRecordedAt) &&
        !!entry.deploymentEvidenceId &&
        (entry.deploymentState === 'not_deployed' ||
          (entry.deploymentState === 'deployed' && validDate(entry.deployedAt)))
      );
    });
  const deploymentSourceAsOf =
    [...records.values()]
      .map(entry => entry.deploymentRecordedAt)
      .filter(validDate)
      .sort((a, b) => Date.parse(a) - Date.parse(b))
      .at(-1) ?? null;
  return {
    ...main,
    implementation: measure(
      'implementation',
      asOf,
      null,
      ids.size,
      'implementation_evidence_unavailable',
      null,
      scope.revision
    ),
    review: { ...main, basis: 'review' },
    deployment: measure(
      'deployment',
      asOf,
      deploymentKnown ? deployed : null,
      ids.size,
      deploymentKnown ? null : 'deployment_evidence_unavailable',
      deploymentSourceAsOf,
      scope.revision
    ),
  };
}

// Serialize original-scope claims and evidence writes in the owning runtime. Reads are
// conservative if interrupted writes leave an incomplete ledger; they never invent zero.
const locks = new WeakMap<FileStorageManager, Map<string, Promise<void>>>();
async function serialized<T>(
  storage: FileStorageManager,
  lockKey: string,
  work: () => Promise<T>
): Promise<T> {
  let ownerLocks = locks.get(storage);
  if (!ownerLocks) {
    ownerLocks = new Map();
    locks.set(storage, ownerLocks);
  }
  const prior = ownerLocks.get(lockKey) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const chain = prior.then(() => gate);
  ownerLocks.set(lockKey, chain);
  await prior;
  try {
    return await work();
  } finally {
    release();
    if (ownerLocks.get(lockKey) === chain) ownerLocks.delete(lockKey);
  }
}

export type ProjectProgressMutation = {
  operation: 'declare_scope' | 'review' | 'deployment';
  evidenceId: string;
  deliverableIds?: string[];
  deliverableId?: string;
  decision?: DeliveryAcceptance['decision'];
  deploymentState?: DeliveryAcceptance['deploymentState'];
};

/** Called after authenticated manager/team authorization, never from GET or run status. */
export async function recordProjectProgress(
  storage: FileStorageManager,
  project: Task,
  authenticatedManagerEmployeeId: string,
  mutation: ProjectProgressMutation,
  getScopedTask: (id: string) => Promise<Task | null>,
  now = new Date().toISOString()
): Promise<void> {
  if (
    project.kind !== 'project' ||
    project.delegatedExecution?.role === 'employee' ||
    !authenticatedManagerEmployeeId ||
    getTaskDefinitionEmployeeId(project) !== authenticatedManagerEmployeeId
  ) {
    throw new Error('Canonical project owner authorization is required');
  }
  if (!mutation.evidenceId?.trim() || mutation.evidenceId.length > 2048 || !validDate(now)) {
    throw new Error('A bounded audited evidence reference is required');
  }
  await serialized(storage, key(project), async () => {
    const read = progressLedger(storage);
    const existing = await read<OriginalProgressScope>([project.id]);
    if (mutation.operation === 'declare_scope') {
      const ids = mutation.deliverableIds;
      if (
        !Array.isArray(ids) ||
        ids.length > 100 ||
        new Set(ids).size !== ids.length ||
        ids.some(id => typeof id !== 'string' || !id.trim()) ||
        mutation.deliverableId ||
        mutation.decision ||
        mutation.deploymentState
      )
        throw new Error('Invalid original delivery scope');
      if (existing) {
        if (
          existing.basis === 'accepted_canonical_deliverables' &&
          existing.scopeEvidenceId === mutation.evidenceId &&
          JSON.stringify(existing.itemIds) === JSON.stringify(ids)
        )
          return;
        throw new Error('Original delivery scope is immutable');
      }
      // Verify the whole bounded scope before any side effect.
      for (const id of ids) {
        const child = await getScopedTask(id);
        if (
          !child ||
          child.id !== id ||
          child.parentTaskId !== project.id ||
          child.kind === 'project' ||
          child.delegatedExecution?.role === 'employee'
        )
          throw new Error('Deliverable is not canonical in this authorized project');
      }
      for (const id of ids) {
        await storage.put(
          DATABASE,
          JSON.stringify(['acceptance', project.id, id]),
          {
            taskId: id,
            acceptedByEmployeeId: authenticatedManagerEmployeeId,
            acceptedAt: now,
            evidenceId: mutation.evidenceId,
            decision: 'pending',
          } satisfies DeliveryAcceptance
        );
      }
      await storage.put(DATABASE, key(project), {
        taskId: project.id,
        capturedAt: now,
        revision: now,
        basis: 'accepted_canonical_deliverables',
        itemIds: ids,
        scopeEvidenceId: mutation.evidenceId,
        capturedByEmployeeId: authenticatedManagerEmployeeId,
      } satisfies OriginalProgressScope);
      return;
    }
    if (
      !validScope(project, existing) ||
      existing.basis !== 'accepted_canonical_deliverables' ||
      !mutation.deliverableId ||
      !existing.itemIds.includes(mutation.deliverableId) ||
      mutation.deliverableIds
    ) {
      throw new Error('An original in-scope deliverable is required');
    }
    const child = await getScopedTask(mutation.deliverableId);
    if (
      !child ||
      child.parentTaskId !== project.id ||
      child.delegatedExecution?.role === 'employee' ||
      EXCLUDED.has(String(child.resolution))
    ) {
      throw new Error('Excluded or noncanonical deliverables cannot earn delivery credit');
    }
    const recordKey = JSON.stringify([
      'acceptance',
      project.id,
      mutation.deliverableId,
    ]);
    const prior = await read<DeliveryAcceptance>(['acceptance', project.id, mutation.deliverableId], 1);
    if (!prior || prior.taskId !== child.id)
      throw new Error('Canonical review ledger is unavailable');
    if (mutation.operation === 'review') {
      if (
        !['pending', 'accepted', 'rejected'].includes(String(mutation.decision)) ||
        mutation.deploymentState
      ) {
        throw new Error('An explicit review decision is required');
      }
      await storage.put(DATABASE, recordKey, {
        taskId: child.id,
        acceptedByEmployeeId: authenticatedManagerEmployeeId,
        acceptedAt: now,
        evidenceId: mutation.evidenceId,
        decision: mutation.decision!,
      } satisfies DeliveryAcceptance);
    } else if (mutation.operation === 'deployment') {
      if (
        prior.decision !== 'accepted' ||
        mutation.decision ||
        !['deployed', 'not_deployed'].includes(String(mutation.deploymentState))
      ) {
        throw new Error(
          'Deployment evidence requires accepted delivery and an explicit deployment state'
        );
      }
      await storage.put(DATABASE, recordKey, {
        ...prior,
        deploymentState: mutation.deploymentState,
        deploymentRecordedAt: now,
        ...(mutation.deploymentState === 'deployed'
          ? { deployedAt: now }
          : { deployedAt: undefined }),
        deploymentEvidenceId: mutation.evidenceId,
      } satisfies DeliveryAcceptance);
    } else throw new Error('Unknown project progress operation');
  });
}

async function readTodoFile(sessionPath: string): Promise<{
  items: Todo[];
  originalAcceptance?: { itemIds: string[]; capturedAt: string };
} | null> {
  const filename = path.join(sessionPath, 'todo-list.json');
  let handle;
  try {
    handle = await fs.open(filename, 'r');
    if ((await handle.stat()).size > MAX_TODO_BYTES) return null;
    const buffer = Buffer.alloc(MAX_TODO_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > MAX_TODO_BYTES) return null;
    const parsed = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
    return Array.isArray(parsed?.items) &&
      parsed.items.every(
        (item: unknown) => !!item && typeof item === 'object' && !Array.isArray(item)
      )
      ? parsed
      : null;
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/** Called only at the existing task-bound todo mutation boundary; GET never creates a baseline. */
export async function captureOriginalAcceptanceScope(
  storage: FileStorageManager,
  task: Task,
  sessionId: string,
  employeeId: string,
  sessionPath: string
): Promise<void> {
  if (task.kind === 'project' || task.delegatedExecution?.role === 'manager')
    return;
  await serialized(
    storage,
    JSON.stringify(['capture', employeeId, sessionId]),
    async () => {
      const read = progressLedger(storage);
      const existing = await read<OriginalProgressScope>([task.id]);
      if (existing) return;
      const file = await readTodoFile(sessionPath);
      const baseline = file?.originalAcceptance;
      if (!baseline || !validDate(baseline.capturedAt) || !Array.isArray(baseline.itemIds)) return;
      // An old session checklist cannot become a new task's original acceptance scope.
      if (
        !validDate(task.createdAt) ||
        Date.parse(baseline.capturedAt) < Date.parse(task.createdAt)
      )
        return;
      const sessionKey = JSON.stringify(['session-owner', employeeId, sessionId]);
      const claimedTaskId = await read<string>(['session-owner', employeeId, sessionId], 1);
      if (claimedTaskId && claimedTaskId !== task.id) return;
      const scope: OriginalProgressScope = {
        taskId: task.id,
        revision: baseline.capturedAt,
        capturedAt: baseline.capturedAt,
        basis: 'original_acceptance_todos',
        itemIds: baseline.itemIds,
        sessionId,
        employeeId,
      };
      if (validScope(task, scope)) {
        await storage.put(DATABASE, sessionKey, task.id);
        await storage.put(DATABASE, key(task), scope);
      }
    }
  );
}

/** Per-page bounded reads; no employee/device fan-out, run scans, or timeline hydration. */
export async function attachCanonicalProgress(
  storage: FileStorageManager,
  tasks: Task[],
  resolveSession: (sessionId: string, employeeId: string) => string,
  getScopedTask: (taskId: string) => Promise<Task | null>,
  asOf = new Date().toISOString(),
  evidenceRun?: { id: string; chatSessionId?: string }
): Promise<Task[]> {
  if (tasks.length > 100) throw new Error('Canonical progress pages are limited to 100 tasks');
  const result: Task[] = [];
  let remainingDeliverableReads = 100;
  const read = progressLedger(storage);
  for (const task of tasks) {
    let acceptanceEvidence: AcceptanceEvidence | undefined;
    const scope = await read<OriginalProgressScope>([task.id]);
    let progress = unavailableProgress(
      task,
      asOf,
      task.kind === 'project'
        ? 'original_delivery_scope_unavailable'
        : 'original_acceptance_scope_unavailable'
    );
    if (task.kind !== 'project' && task.delegatedExecution?.role === 'manager') {
      const received = await storage.get<AcceptanceEvidence>(DATABASE, receivedEvidenceKey(task.id));
      if (received) {
        try {
          validateAcceptanceEvidence(received, task, (await getConfiguredTeamId(storage)) ?? null,
            task.delegatedExecution.runId, task.delegatedExecution.sessionId);
          progress = projectAcceptanceTodos(task, received.scope, received.items, asOf);
        } catch {
          progress = unavailableProgress(task, asOf, 'delegated_acceptance_evidence_unavailable');
        }
      }
    } else if (validScope(task, scope)) {
      if (task.kind === 'project' && scope.basis === 'accepted_canonical_deliverables') {
        if (new Set(scope.itemIds).size > remainingDeliverableReads) {
          progress = unavailableProgress(task, asOf, 'delivery_scope_exceeds_read_bound');
        } else {
          remainingDeliverableReads -= new Set(scope.itemIds).size;
          const children: Task[] = [];
          const evidence: DeliveryAcceptance[] = [];
          for (const id of new Set(scope.itemIds)) {
            const child = await getScopedTask(id);
            if (child) children.push(child);
            const record = await read<DeliveryAcceptance>(['acceptance', task.id, id], 1);
            if (record) evidence.push(record);
          }
          progress = projectAcceptedDeliverables(task, scope, children, evidence, asOf);
        }
      } else if (scope.basis === 'original_acceptance_todos' && scope.sessionId && scope.employeeId) {
        const file = await readTodoFile(resolveSession(scope.sessionId, scope.employeeId));
        progress = file
          ? projectAcceptanceTodos(task, scope, file.items, asOf)
          : unavailableProgress(task, asOf, 'original_acceptance_evidence_unavailable');
        const execution = task.delegatedExecution;
        const teamId = evidenceRun && await getConfiguredTeamId(storage);
        if (file && teamId && execution?.role === 'employee' &&
            getTaskDefinitionEmployeeId(task) === execution.employeeId &&
            scope.employeeId === execution.employeeId &&
            evidenceRun?.chatSessionId === scope.sessionId &&
            (progress.reason === null || progress.reason === 'empty_original_scope')) {
          const ids = new Set(scope.itemIds);
          const candidate = {
            teamId, taskId: task.id, employeeId: execution.employeeId,
            deviceId: execution.employeeDeviceId, managerEmployeeId: execution.managerEmployeeId,
            sessionId: scope.sessionId, runId: evidenceRun.id, observedAt: asOf,
            scope,
            items: file.items.filter(item => item.id && ids.has(item.id)).map(item => ({
              id: item.id!, status: item.status!, updatedAt: item.updatedAt ?? scope.capturedAt,
            })),
          };
          // Apply the same contract locally before exporting a signed response.
          try {
            acceptanceEvidence = validateAcceptanceEvidence(candidate, {
              ...task,
              sequence: { ...task.sequence, tool: { ...task.sequence.tool,
                config: { ...task.sequence.tool.config, employeeId: execution.managerEmployeeId } } },
              delegatedExecution: { ...execution, role: 'manager',
                runId: evidenceRun.id, sessionId: scope.sessionId },
            }, teamId, evidenceRun.id, scope.sessionId);
          } catch { /* Incomplete legacy evidence remains unavailable, never repaired by GET. */ }
        }
      }
    }
    const { acceptanceEvidence: ignored, ...definition } = task;
    void ignored;
    result.push({ ...definition, percentageComplete: progress.percentageComplete, progress,
      ...(acceptanceEvidence ? { acceptanceEvidence } : {}) });
  }
  return result;
}
