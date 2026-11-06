type ManagerTeam = { id: string; managerDeviceId: string };
type AgentAssignment = { employeeId: string; primaryLaptopDeviceId?: string };
type RetiredTask = { id: string; source: { slug: string }; reason: 'wrong_owner' | 'retired' };

/** An installation marker is a device restriction, so malformed markers deny installation. */
export function shouldInstallManagerTask(input: {
  task: Record<string, unknown>;
  localDeviceId: string | undefined;
  teams: readonly ManagerTeam[];
  assignments: readonly AgentAssignment[];
  selectedAgents: ReadonlySet<string> | null;
}): boolean {
  if (!Object.prototype.hasOwnProperty.call(input.task, 'installOnManager')) return true;
  const marker = input.task.installOnManager;
  if (!marker || typeof marker !== 'object' || Array.isArray(marker)) return false;
  const record = marker as Record<string, unknown>;
  const teamId = typeof record.teamId === 'string' ? record.teamId.trim() : '';
  const employeeId = typeof record.employeeId === 'string' ? record.employeeId.trim() : '';
  const localDeviceId = input.localDeviceId?.trim();
  if (
    !teamId ||
    !employeeId ||
    !localDeviceId ||
    (input.selectedAgents && !input.selectedAgents.has(employeeId))
  )
    return false;
  const team = input.teams.find(entry => entry.id === teamId);
  const assignment = input.assignments.find(entry => entry.employeeId === employeeId);
  return Boolean(
    team &&
    assignment &&
    typeof assignment.primaryLaptopDeviceId === 'string' &&
    team.managerDeviceId === assignment.primaryLaptopDeviceId &&
    localDeviceId === team.managerDeviceId
  );
}

/** Match only a package-owned stable ID; names and categories do not prove provenance. */
export function findRetiredPackageTaskCopy<T extends RetiredTask>(
  task: Record<string, unknown>,
  retiredTasks: readonly T[],
  parsePackageSlug: (sourceUrl: string) => string | null
): T | null {
  const managed =
    task.managedSource &&
    typeof task.managedSource === 'object' &&
    !Array.isArray(task.managedSource)
      ? (task.managedSource as Record<string, unknown>)
      : null;
  const imported =
    task.importSource && typeof task.importSource === 'object' && !Array.isArray(task.importSource)
      ? (task.importSource as Record<string, unknown>)
      : null;
  const managedSlug = typeof managed?.slug === 'string' ? managed.slug.trim() : '';
  const sourceUrl = typeof imported?.sourceUrl === 'string' ? imported.sourceUrl.trim() : '';
  const sourceSlug = managedSlug || (sourceUrl ? parsePackageSlug(sourceUrl) : null);
  const managedId = typeof managed?.resourceId === 'string' ? managed.resourceId.trim() : '';
  const importedId = typeof imported?.taskId === 'string' ? imported.taskId.trim() : '';
  const resourceId = managedId || importedId;
  if (!sourceSlug || !resourceId) return null;
  return (
    retiredTasks.find(entry => entry.source.slug === sourceSlug && entry.id === resourceId) ?? null
  );
}
