import type { Task } from '@aglit-ai/types';

type ParentReference = NonNullable<Task['parentTaskReference']>;
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

/**
 * Parent metadata is a response projection, never a persisted reparenting.
 * The caller supplies its authorized, unfiltered workspace catalogue so parents
 * outside the current date, status, kind or pagination window remain resolvable.
 * No device lookup or permission fallback is performed here.
 */
export function createTaskParentResolver(
  authorizedTasks: readonly Task[],
  resolvedAliases: readonly { task: Task; identifier: string }[] = []
) {
  const canonical = new Map<string, Task | null>();
  const aliases = new Map<string, Task | null>();
  const add = (index: Map<string, Task | null>, task: Task, id: unknown) => {
    const identifier = text(id);
    if (!identifier) return;
    const identity = identifier;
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
  for (const { task, identifier } of resolvedAliases) add(aliases, task, identifier);
  const resolve = (task: Task): ParentReference | undefined => {
    const identifier = text(task.parentTaskId);
    if (!identifier) return undefined;
    const parent = canonical.has(identifier) ? canonical.get(identifier) : aliases.get(identifier);
    if (!parent || parent.id === task.id || parent.kind === 'chat') return undefined;
    return {
      parentId: parent.id,
      parentName: parent.name,
      ...(parent.projectColor ? { parentColor: parent.projectColor } : {}),
    };
  };
  return {
    resolve,
    project: (task: Task): Task => {
      const { parentTaskReference: _storedReference, ...persisted } = task;
      return { ...persisted, parentTaskReference: resolve(task) };
    },
  };
}
