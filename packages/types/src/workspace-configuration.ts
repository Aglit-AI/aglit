type Team = { id: string; name: string; taskIdPrefix: string; managerDeviceId: string; icDeviceIds: string[] };
type Assignment = { employeeId: string; agentId: string; primaryLaptopDeviceId?: string; additionalDeviceIds: string[] };
export type WorkspaceConfiguration = {
  workspaceId: string; slug: string; name: string; companyId: string; companyName: string;
  teams: Team[]; deviceAssignments: Assignment[];
};
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const keys = (value: Record<string, unknown>, required: string[], optional: string[] = []) =>
  required.every(key => Object.prototype.hasOwnProperty.call(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const text = (value: unknown): value is string => typeof value === 'string' && value === value.trim() && value.length > 0 && value.length <= 128;
const deviceId = (value: unknown): value is string => typeof value === 'string' && /^(?:[a-f0-9]{16}|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/.test(value);

/** Plain JSON is shared by workspace export and the access catalog. It contains no human grants. */
export function parseWorkspaceConfiguration(value: unknown): WorkspaceConfiguration {
  const fail = (): never => { throw new Error('Invalid workspace.json: use unique teams and employees, stable IDs, and known employee names.'); };
  if (!object(value) || !keys(value, ['workspaceId', 'slug', 'name', 'companyId', 'companyName', 'employees', 'teams']) ||
      !['workspaceId', 'slug', 'name', 'companyId', 'companyName'].every(key => text(value[key])) ||
      !/^[a-f0-9]{32}$/.test(String(value.workspaceId)) || !object(value.employees) ||
      !Object.keys(value.employees).length || Object.keys(value.employees).length > 100 ||
      !Array.isArray(value.teams) || !value.teams.length || value.teams.length > 100) return fail();
  const employees = new Map<string, Assignment>(), deviceIds = new Set<string>(), employeeIds = new Set<string>(), agentIds = new Set<string>();
  for (const [name, employee] of Object.entries(value.employees)) {
    if (!text(name) || !object(employee) || !keys(employee, ['agentId'], ['deviceId', 'employeeId', 'additionalDeviceIds']) ||
        !text(employee.agentId) || !/^[a-z0-9-]+$/.test(employee.agentId) || agentIds.has(employee.agentId) ||
        (employee.deviceId !== undefined && (!deviceId(employee.deviceId) || deviceIds.has(employee.deviceId))) ||
        (employee.employeeId !== undefined && (!text(employee.employeeId) || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(employee.employeeId))) ||
        (employee.deviceId === undefined && employee.employeeId === undefined) ||
        (employee.additionalDeviceIds !== undefined && (!Array.isArray(employee.additionalDeviceIds) ||
          employee.additionalDeviceIds.length > 10 || !employee.additionalDeviceIds.every(text) ||
          new Set(employee.additionalDeviceIds).size !== employee.additionalDeviceIds.length))) return fail();
    const employeeId = employee.employeeId ?? 'employee-' + employee.deviceId;
    if (typeof employeeId !== 'string' || employeeIds.has(employeeId)) return fail();
    if (typeof employee.deviceId === 'string') deviceIds.add(employee.deviceId);
    employeeIds.add(employeeId); agentIds.add(employee.agentId);
    employees.set(name, { employeeId, agentId: employee.agentId,
      ...(typeof employee.deviceId === 'string' ? {primaryLaptopDeviceId: employee.deviceId} : {}),
      additionalDeviceIds: (employee.additionalDeviceIds ?? []) as string[] });
  }
  const teamIds = new Set<string>(), assigned = new Set<string>(), teams: Team[] = [];
  for (const team of value.teams) {
    if (!object(team) || !keys(team, ['id', 'name', 'taskIdPrefix', 'manager', 'members']) ||
        !text(team.id) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(team.id) || !text(team.name) ||
        !text(team.taskIdPrefix) || !/^[A-Z0-9]{2,12}$/.test(team.taskIdPrefix) ||
        !text(team.manager) || !Array.isArray(team.members) || team.members.length > 49 || !team.members.every(text) || teamIds.has(team.id)) return fail();
    teamIds.add(team.id);
    const names = [team.manager, ...team.members] as string[];
    for (const name of names) { if (!employees.has(name) || assigned.has(name)) return fail(); assigned.add(name); }
    const managerDeviceId = employees.get(team.manager)!.primaryLaptopDeviceId;
    // Team task routing requires a real enrolled task host. Peripheral-only
    // employees stay in deviceAssignments without fabricating a task endpoint.
    if (managerDeviceId) teams.push({ id: team.id, name: team.name, taskIdPrefix: team.taskIdPrefix,
      managerDeviceId,
      icDeviceIds: (team.members as string[]).flatMap(name => {
        const host = employees.get(name)!.primaryLaptopDeviceId; return host ? [host] : [];
      }) });
  }
  if (assigned.size !== employees.size) return fail();
  return { workspaceId: value.workspaceId as string, slug: value.slug as string, name: value.name as string,
    companyId: value.companyId as string, companyName: value.companyName as string, teams,
    deviceAssignments: [...employees.values()] };
}
