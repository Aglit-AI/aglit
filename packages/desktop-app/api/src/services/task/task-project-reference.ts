import type { Task } from '@aglit-ai/types';

type ProjectReference = NonNullable<Task['projectReference']>;
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;
const key = (workspaceId: string | undefined, id: string): string =>
  JSON.stringify([workspaceId ?? null, id]);

/**
 * Project ancestry is a response projection, never a persisted reparenting.
 * The caller supplies its authorized, unfiltered workspace catalogue so parents
 * outside the current date, status, kind or pagination window remain resolvable.
 * No device lookup or permission fallback is performed here.
 */
export function createTaskProjectResolver(
  authorizedTasks: readonly Task[],
  resolvedAliases: readonly { task: Task; identifier: string }[] = []
) {
  const canonical = new Map<string, Task | null>();
  const aliases = new Map<string, Task | null>();
  const add = (index: Map<string, Task | null>, task: Task, id: unknown) => {
    const identifier = text(id);
    if (!identifier) return;
    const identity = key(text(task.workspaceId), identifier);
    if (!index.has(identity)) index.set(identity, task);
    else if (index.get(identity)?.id !== task.id) index.set(identity, null);
  };
  for (const task of authorizedTasks) {
    add(canonical, task, task.id);
    const record = task as Record<string, unknown>;
    const managed = record.managedSource as Record<string, unknown> | undefined;
    const imported = record.importSource as Record<string, unknown> | undefined;
    for (const alias of [
      task.chatSessionId,
      task.ticketId,
      ...(Array.isArray(task.previousTicketIds) ? task.previousTicketIds : []),
      managed?.resourceId,
      imported?.taskId,
    ])
      add(aliases, task, alias);
  }
  const cached = new Map<Task, ProjectReference>();
  for (const { task, identifier } of resolvedAliases) add(aliases, task, identifier);
  const resolve = (task: Task): ProjectReference => {
    const previous = cached.get(task);
    if (previous) return previous;
    const workspaceId = text(task.workspaceId);
    let current = task;
    const seen = new Set<string>([task.id]);
    let parent: Pick<ProjectReference, 'parentId' | 'parentKind'> = {};
    let result: ProjectReference = { status: 'none' };
    // Bounded traversal protects the hot list path from malformed historic graphs.
    for (let depth = 0; depth < 64; depth++) {
      const parentReference = text(current.parentTaskId);
      if (!parentReference) {
        result = { status: 'none', ...parent };
        break;
      }
      const identity = key(workspaceId, parentReference);
      const next = canonical.has(identity) ? canonical.get(identity) : aliases.get(identity);
      if (!next || seen.has(next.id)) {
        result = { status: 'unavailable', ...parent };
        break;
      }
      if (depth === 0) {
        parent = { parentId: next.id, parentKind: next.kind === 'project' ? 'project' : 'task' };
      }
      if (next.kind === 'project') {
        result = {
          status: 'project',
          ...parent,
          projectId: next.id,
          projectName: next.name,
          ...(next.icon ? { projectIcon: next.icon } : {}),
          ...(next.projectColor ? { projectColor: next.projectColor } : {}),
        };
        break;
      }
      if (next.kind !== undefined && next.kind !== 'task') {
        result = { status: 'unavailable', ...parent };
        break;
      }
      seen.add(next.id);
      current = next;
      result = { status: 'unavailable', ...parent };
    }
    cached.set(task, result);
    return result;
  };
  return {
    resolve,
    project: (task: Task): Task => {
      const { projectReference: _storedReference, ...persisted } = task;
      return { ...persisted, projectReference: resolve(task) } as Task;
    },
  };
}
