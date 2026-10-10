import type { Task } from '@aglit-ai/types';

/** Called only after TaskTool has authorized the local task and resolved its accessible project. */
export function planTaskProjectAssignment(
  tasks: readonly Task[],
  root: Task,
  project: Task,
  authorizedWorkspaceId: string,
  now: string
): Task[] {
  if (
    !authorizedWorkspaceId ||
    project.kind !== 'project'
  ) {
    throw new Error('Project is outside the authorized workspace');
  }
  if (root.kind === 'project' || root.id === project.id) {
    throw new Error('Projects cannot be child tasks');
  }
  const byId = new Map(tasks.map(task => [task.id, task]));
  byId.set(root.id, root);
  byId.set(project.id, project);
  if (root.parentTaskId && root.parentTaskId !== project.id) {
    const previousParent = byId.get(root.parentTaskId);
    if (!previousParent || previousParent.kind !== 'project') {
      throw new Error('Preserve the existing task parent; assign its root to the project');
    }
  }
  const children = new Map<string, Task[]>();
  for (const task of tasks) {
    if (!task.parentTaskId) continue;
    const siblings = children.get(task.parentTaskId) ?? [];
    siblings.push(task);
    children.set(task.parentTaskId, siblings);
  }
  const pending = [root];
  const seen = new Set<string>();
  const updates: Task[] = [];
  while (pending.length > 0) {
    const task = pending.shift()!;
    if (seen.has(task.id)) throw new Error('Task parent cycle prevents project assignment');
    seen.add(task.id);
    if (task.kind === 'project' || (task as Task & { managedSource?: unknown }).managedSource) {
      throw new Error('Managed pointer references and projects cannot be adopted as child tasks');
    }
    if ('workspaceId' in task || (task.id === root.id && task.parentTaskId !== project.id)) {
      // This operation is planning metadata only. Do not normalize tickets, identity, schedules,
      // workflow definitions, evidence, notification recipients, or lifecycle state.
      const { workspaceId: _retiredWorkspaceId, ...definition } = task;
      updates.push({
        ...definition,
        ...(task.id === root.id ? { parentTaskId: project.id } : {}),
        updatedAt: now,
      });
    }
    pending.push(...(children.get(task.id) ?? []));
  }
  return updates;
}
