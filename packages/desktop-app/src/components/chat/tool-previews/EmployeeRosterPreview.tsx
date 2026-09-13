const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;
const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
const observed = (value: unknown): string | null => {
  const timestamp = text(value);
  return timestamp && Number.isFinite(Date.parse(timestamp))
    ? new Date(timestamp).toLocaleString()
    : null;
};
const records = (value: unknown) =>
  Array.isArray(value)
    ? value.map(record).filter((entry): entry is Record<string, unknown> => entry !== null)
    : [];
const stateLabels: Record<string, string> = {
  running: 'In progress',
  starting: 'Starting',
  waiting: 'Waiting',
  queued: 'Queued',
  pending: 'Pending',
  paused: 'Paused',
  completed: 'Completed',
  succeeded: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  active: 'Open task',
  draft: 'Draft',
};

export function readEmployeeRoster(value: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 4) return null;
  if (typeof value === 'string') {
    try {
      return readEmployeeRoster(JSON.parse(value), depth + 1);
    } catch {
      return null;
    }
  }
  const data = record(value);
  if (!data) return null;
  if (data.action === 'list_employees' && data.success === true && Array.isArray(data.employees))
    return data;
  const candidates = [
    data.result,
    data.data,
    data.structuredContent,
    ...records(data.content)
      .filter(block => block.type === 'text')
      .map(block => block.text),
  ];
  for (const candidate of candidates) {
    const roster = readEmployeeRoster(candidate, depth + 1);
    if (roster) return roster;
  }
  return null;
}

function EmployeeCard({
  employee,
  relationship,
}: {
  employee: Record<string, unknown>;
  relationship: string;
}) {
  const capacity = record(employee.capacity);
  const available = capacity?.status === 'available' && capacity.incomplete !== true;
  const device = record(capacity?.device);
  const slots = available ? count(device?.available_provider_slots) : null;
  const maximum = available ? count(device?.max_concurrent_providers) : null;
  const timestamp = observed(capacity?.observed_at);
  const snapshotTasks = available && Array.isArray(capacity?.tasks) ? capacity.tasks : null;
  const tasks = records(snapshotTasks ?? employee.delegated_tasks);
  const devices = records(employee.registered_devices);
  return (
    <article className="min-w-0 rounded-xl border border-slate-700/60 bg-slate-900/40 p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="min-w-0 break-words text-sm font-semibold text-slate-100">
          {text(employee.name) ?? 'Employee name unavailable'}
        </h4>
        <span className="text-xs text-slate-400">{relationship}</span>
      </div>
      <p className="mt-1 line-clamp-3 break-words text-xs text-slate-300">
        {text(employee.description) ?? 'Role not provided'}
      </p>
      <div className="mt-3 space-y-1 text-xs text-slate-300">
        {devices.length ? (
          devices.map((assigned, index) => (
            <p key={index} className="break-words">
              {text(assigned.displayName) ?? 'Device name unavailable'}
              <span className="text-slate-400">
                {' '}
                ·{' '}
                {assigned.availability === 'online'
                  ? 'Last observed online'
                  : assigned.availability === 'offline'
                    ? 'Last observed offline'
                    : 'Availability unknown'}
              </span>
            </p>
          ))
        ) : (
          <p className="text-slate-400">Device details unavailable</p>
        )}
        <p>
          {slots !== null && timestamp
            ? `Capacity snapshot: ${slots}${maximum !== null ? ` of ${maximum}` : ''} slots available`
            : 'Capacity unknown'}
        </p>
        <p className="text-slate-500">
          {timestamp ? `Observed ${timestamp} · not live` : 'Freshness unknown'}
        </p>
      </div>
      <div className="mt-3 border-t border-slate-700/50 pt-2">
        <p className="text-xs font-medium text-slate-400">Last reported work</p>
        {tasks.length ? (
          <ul className="mt-1 space-y-2">
            {tasks.slice(0, 3).map((task, index) => {
              const status = text(records(task.runs)[0]?.state) ?? text(task.status);
              const updated = observed(task.status_updated_at);
              return (
                <li key={index} className="break-words text-xs text-slate-300">
                  <span className="line-clamp-2">{text(task.name) ?? 'Task name unavailable'}</span>
                  <span className="text-slate-500">
                    {status ? (stateLabels[status] ?? 'Status unknown') : 'Status unknown'}
                    {updated
                      ? ` · observed ${updated}`
                      : snapshotTasks
                        ? ''
                        : ' · freshness unknown'}
                  </span>
                </li>
              );
            })}
            {tasks.length > 3 && (
              <li className="text-xs text-slate-500">{tasks.length - 3} more reported tasks</li>
            )}
          </ul>
        ) : (
          <p className="mt-1 text-xs text-slate-500">No work reported · current workload unknown</p>
        )}
      </div>
    </article>
  );
}

export function EmployeeRosterPreview({
  result,
  metadata,
  isError,
  response,
}: {
  result?: unknown;
  metadata?: unknown;
  isError?: boolean;
  response: boolean;
}) {
  if (!response) return <p className="text-sm text-slate-300">View manager and direct reports</p>;
  if (isError)
    return (
      <p role="alert" className="text-sm text-red-300">
        Employee roster unavailable.
      </p>
    );
  const roster = readEmployeeRoster(result) ?? readEmployeeRoster(metadata);
  if (!roster)
    return <p className="text-sm text-slate-400">Employee roster details unavailable.</p>;
  const entries = [
    ...records([roster.self]).map(employee => ({ employee, relationship: 'Self' })),
    ...records([roster.manager]).map(employee => ({ employee, relationship: 'Manager' })),
    ...records(roster.employees).map(employee => ({ employee, relationship: 'Direct report' })),
  ];
  return (
    <section aria-label="Employee roster" className="w-full min-w-0 space-y-3">
      <h3 className="text-sm font-semibold text-slate-100">Employee roster</h3>
      {entries.length ? (
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          {entries.map(({ employee, relationship }, index) => (
            <EmployeeCard key={index} employee={employee} relationship={relationship} />
          ))}
        </div>
      ) : (
        <p className="text-sm text-slate-400">No employee assignments reported.</p>
      )}
      <p className="text-xs text-slate-500">
        Reported snapshots do not guarantee current availability or reserve capacity.
      </p>
    </section>
  );
}
