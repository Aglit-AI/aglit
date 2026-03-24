import type { AglitWorkspace } from '@/components/aglit/aglitWorkspaceModel';

import {
  buildManagedSourceStableKey,
  matchesWorkspace,
  resolveManagedTaskSource,
} from './aglitWorkspace';

type WorkspaceTaskResourceInput = {
  id: string;
  originalId: string;
};

const normalizeId = (value: string | null | undefined): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

export const resolveWorkspaceTaskFromResource = <T extends { id: string }>(
  tasks: readonly T[],
  workspace: Pick<
    AglitWorkspace,
    'kind' | 'id' | 'workspaceId' | 'slug' | 'companyId' | 'organizationId' | 'teamId'
  >,
  resource: WorkspaceTaskResourceInput
): T | null => {
  const normalizedResourceId = normalizeId(resource.id);
  const normalizedOriginalId = normalizeId(resource.originalId);

  if (!normalizedResourceId && !normalizedOriginalId) {
    return null;
  }

  const exactTask = tasks.find(task => normalizeId(task.id) === normalizedResourceId) ?? null;
  if (exactTask) {
    return exactTask;
  }

  const stableKey = buildManagedSourceStableKey(
    {
      workspaceId:
        workspace.kind === 'reference'
          ? workspace.workspaceId?.trim() || workspace.id.trim()
          : undefined,
      slug: workspace.slug,
      companyId: workspace.companyId,
      organizationId: workspace.organizationId,
      teamId: workspace.teamId,
      resourceType: 'task',
      originalId: resource.originalId,
      resourceId: resource.id,
    },
    resource.id
  );

  for (const task of tasks) {
    const source = resolveManagedTaskSource(task);
    if (!matchesWorkspace(source, workspace as AglitWorkspace)) {
      continue;
    }
    if (normalizeId(source?.resourceId) === normalizedResourceId) {
      return task;
    }
    if (normalizeId(source?.originalId) === normalizedOriginalId) {
      return task;
    }
    if (stableKey && buildManagedSourceStableKey(source, task.id) === stableKey) {
      return task;
    }
  }

  return null;
};
