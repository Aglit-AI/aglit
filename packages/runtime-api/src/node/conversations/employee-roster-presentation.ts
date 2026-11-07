const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const rows = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.map(record) : [];
const pick = (value: unknown, keys: string[]) => {
  const source = record(value);
  return Object.fromEntries(
    keys.flatMap(key => {
      const item = source[key];
      return item === null ||
        (typeof item === 'string' && item.length <= 8000) ||
        typeof item === 'boolean' ||
        (typeof item === 'number' && Number.isFinite(item))
        ? [[key, item]]
        : [];
    })
  );
};
const tasks = (value: unknown) =>
  rows(value).map(task => ({
    ...pick(task, ['name', 'status', 'status_updated_at']),
    runs: rows(task.runs).map(run => pick(run, ['state'])),
  }));
const employee = (value: unknown) => {
  const source = record(value);
  const capacity = record(source.capacity);
  return {
    ...pick(source, ['name', 'description']),
    registered_devices: rows(source.registered_devices).map(device =>
      pick(device, ['displayName', 'availability', 'kind', 'platform'])
    ),
    delegated_tasks: tasks(source.delegated_tasks),
    ...(source.capacity
      ? {
          capacity: {
            ...pick(capacity, [
              'status',
              'incomplete',
              'observed_at',
              'active_count',
              'queued_count',
              'paused_count',
            ]),
            device: pick(capacity.device, [
              'active_provider_count',
              'available_provider_slots',
              'max_concurrent_providers',
              'cpu_percent',
              'memory_percent',
              'disk_percent',
              'disk_free_bytes',
              'sockets_open',
              'sockets_max',
              'proxy_sockets_open',
              'proxy_sockets_max',
              'metrics_captured_at',
            ]),
            ...(Array.isArray(capacity.tasks) ? { tasks: tasks(capacity.tasks) } : {}),
          },
        }
      : {}),
  };
};

/** Keep roster display data outside truncated tool text; omit IDs, icons and nested results. */
export function projectEmployeeRosterPresentation(meta: unknown): Record<string, unknown> {
  const result = record(record(meta).result);
  if (
    (result.action !== 'list' && result.action !== 'list_employees') ||
    result.success !== true ||
    !Array.isArray(result.employees)
  )
    return {};
  return {
    employeeRoster: {
      action: result.action,
      success: true,
      ...(result.self ? { self: employee(result.self) } : {}),
      ...(result.manager ? { manager: employee(result.manager) } : {}),
      employees: result.employees.map(employee),
      ...(Array.isArray(result.teammates) ? { teammates: result.teammates.map(employee) } : {}),
    },
  };
}
