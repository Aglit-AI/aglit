import type { P1ChatConversationSummary } from '@aglit-ai/types';

export type TaskProjectGroup = {
  id: string;
  name: string;
  color: string;
  summaries: P1ChatConversationSummary[];
};

type Project = { id: string; name: string; projectColor?: string };

export function groupTasksByProject(
  summaries: P1ChatConversationSummary[],
  projects: Project[],
  organizeByProjects: boolean
): TaskProjectGroup[] {
  if (!organizeByProjects) {
    return [{ id: 'all', name: 'All tasks', color: '#9ca3af', summaries }];
  }
  const groups = new Map<string, TaskProjectGroup>();
  for (const project of projects) {
    groups.set(project.id, {
      id: project.id,
      name: project.name,
      color: /^#[0-9A-Fa-f]{6}$/.test(project.projectColor ?? '')
        ? project.projectColor!
        : '#6366f1',
      summaries: [],
    });
  }
  for (const summary of summaries) {
    const context = summary.sessionContext as Record<string, unknown> | undefined;
    const task = context?.task as Record<string, unknown> | undefined;
    const parentId =
      typeof task?.parentTaskId === 'string' && task.parentTaskId.trim()
        ? task.parentTaskId.trim()
        : undefined;
    // Hydrated by the authorized task list/get boundary. A raw parent may be a
    // normal Task or session alias; it is never evidence of a missing Project.
    const reference = task?.projectReference as Record<string, unknown> | undefined;
    const projectId =
      reference?.status === 'project' &&
      typeof reference.projectId === 'string' &&
      reference.projectId.trim()
        ? reference.projectId.trim()
        : undefined;
    const projectName =
      typeof reference?.projectName === 'string' && reference.projectName.trim()
        ? reference.projectName.trim()
        : undefined;
    const knownProject = projects.find(project => project.id === (projectId ?? parentId));
    const id =
      reference?.status === 'none'
        ? 'unassigned'
        : reference?.status === 'unavailable'
          ? 'unavailable'
          : projectId && (projectName || knownProject)
            ? projectId
            : knownProject
              ? knownProject.id
              : parentId || reference?.status === 'project'
                ? 'loading'
                : 'unassigned';
    if (!groups.has(id)) {
      groups.set(id, {
        id,
        name:
          id === 'unassigned'
            ? 'No Project'
            : id === 'unavailable'
              ? 'Project unavailable'
              : id === 'loading'
                ? 'Project loading'
                : projectName!,
        color: /^#[0-9A-Fa-f]{6}$/.test(String(reference?.projectColor ?? ''))
          ? String(reference!.projectColor)
          : projectId && id === projectId
            ? '#6366f1'
            : '#9ca3af',
        summaries: [],
      });
    }
    if (projectId && id === projectId && projectName) {
      groups.get(id)!.name = projectName;
      if (/^#[0-9A-Fa-f]{6}$/.test(String(reference?.projectColor ?? ''))) {
        groups.get(id)!.color = String(reference!.projectColor);
      }
    }
    groups.get(id)!.summaries.push(summary);
  }
  return [...groups.values()].filter(group => group.summaries.length > 0);
}
