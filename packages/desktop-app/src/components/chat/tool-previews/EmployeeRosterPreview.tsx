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

export type EmployeeWorkloadSummary = {
  active: number | null;
  queued: number | null;
  paused: number | null;
  total: number | null;
};

export function readEmployeeWorkloadSummary(
  employee: Record<string, unknown>
): EmployeeWorkloadSummary {
  const capacity = record(employee.capacity);
  const available = capacity?.status === 'available' && capacity.incomplete !== true;
  if (!available) return { active: null, queued: null, paused: null, total: null };

  const active = count(capacity.active_count);
  const queued = count(capacity.queued_count);
  const paused = count(capacity.paused_count);
  const knownCounts = [active, queued, paused].filter((value): value is number => value !== null);
  return {
    active,
    queued,
    paused,
    total: knownCounts.length === 3 ? knownCounts.reduce((sum, value) => sum + value, 0) : null,
  };
}

export function readEmployeeRosterEntries(roster: Record<string, unknown>) {
  return [
    ...records([roster.self]).map(employee => ({ employee, relationship: 'Self' })),
    ...records([roster.manager]).map(employee => ({ employee, relationship: 'Manager' })),
    ...records(roster.employees).map(employee => ({ employee, relationship: 'Direct report' })),
    ...records(roster.teammates).map(employee => ({ employee, relationship: 'Teammate' })),
  ];
}

export function readEmployeeRoster(value: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 4) return null;
  if (typeof value === 'string') {
    try {
      const prefix = 'Tool execution successful:';
      const payload = value.trim();
      return readEmployeeRoster(
        JSON.parse(payload.startsWith(prefix) ? payload.slice(prefix.length).trim() : payload),
        depth + 1
      );
    } catch {
      return null;
    }
  }
  const data = record(value);
  if (!data) return null;
  if (
    (data.action === 'list' || data.action === 'list_employees') &&
    data.success === true &&
    Array.isArray(data.employees)
  )
    return data;
  const candidates = [
    data.employeeRoster,
    record(data._meta)?.result,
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
  const workload = readEmployeeWorkloadSummary(employee);
  const device = record(capacity?.device);
  const slots = available ? count(device?.available_provider_slots) : null;
  const maximum = available ? count(device?.max_concurrent_providers) : null;
  const timestamp = observed(capacity?.observed_at);
  const snapshotTasks = available && Array.isArray(capacity?.tasks) ? capacity.tasks : null;
  const tasks = records(snapshotTasks ?? employee.delegated_tasks);
  const devices = records(employee.registered_devices);
  return (
    <article className="min-w-0 rounded-xl border border-border bg-muted/20 p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="min-w-0 break-words text-sm font-semibold text-foreground">
          {text(employee.name) ?? 'Employee name unavailable'}
        </h4>
        <span className="text-xs text-muted-foreground">{relationship}</span>
      </div>
      <p className="mt-1 line-clamp-3 break-words text-xs text-foreground">
        {text(employee.description) ?? 'Role not provided'}
      </p>
      <div className="mt-3 flex flex-wrap gap-1.5" aria-label="Workload summary">
        {workload.total !== null ? (
          <>
            <span className="rounded-md bg-muted px-2 py-1 text-xs font-medium text-foreground">
              {workload.total} {workload.total === 1 ? 'task' : 'tasks'}
            </span>
            <span className="rounded-md bg-emerald-500/10 px-2 py-1 text-xs text-emerald-700 dark:text-emerald-300">
              {workload.active} active
            </span>
            <span className="rounded-md bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:text-amber-300">
              {workload.queued} queued
            </span>
            <span className="rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">
              {workload.paused} paused
            </span>
          </>
        ) : (
          <span className="rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">
            Workload unknown
          </span>
        )}
      </div>
      <div className="mt-3 space-y-1 text-xs text-foreground">
        {devices.length ? (
          devices.map((assigned, index) => (
            <p key={index} className="break-words">
              {text(assigned.displayName) ?? 'Device name unavailable'}
              <span className="text-muted-foreground">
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
          <p className="text-muted-foreground">Device details unavailable</p>
        )}
        <p>
          {slots !== null && timestamp
            ? `Capacity snapshot: ${slots}${maximum !== null ? ` of ${maximum}` : ''} slots available`
            : available && timestamp
              ? 'No task slot limit'
              : 'Capacity unknown'}
        </p>
        <p className="text-muted-foreground">
          {timestamp ? `Observed ${timestamp} · not live` : 'Freshness unknown'}
        </p>
      </div>
      <div className="mt-3 border-t border-border pt-2">
        <p className="text-xs font-medium text-muted-foreground">Task summaries</p>
        {tasks.length ? (
          <ul className="mt-1 space-y-2">
            {tasks.slice(0, 3).map((task, index) => {
              const status = text(records(task.runs)[0]?.state) ?? text(task.status);
              const updated = observed(task.status_updated_at);
              return (
                <li key={index} className="break-words text-xs text-foreground">
                  <span className="line-clamp-2">{text(task.name) ?? 'Task name unavailable'}</span>
                  <span className="text-muted-foreground">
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
              <li className="text-xs text-muted-foreground">
                {tasks.length - 3} more task summaries
              </li>
            )}
          </ul>
        ) : (
          <p className="mt-1 text-xs text-muted-foreground">
            No work reported · current workload unknown
          </p>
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
  if (!response) return <p className="text-sm text-foreground">View manager and direct reports</p>;
  if (isError)
    return (
      <p role="alert" className="text-sm text-destructive">
        Employee roster unavailable.
      </p>
    );
  const roster = readEmployeeRoster(result) ?? readEmployeeRoster(metadata);
  if (!roster)
    return <p className="text-sm text-muted-foreground">Employee roster details unavailable.</p>;
  const entries = readEmployeeRosterEntries(roster);
  return (
    <section aria-label="Employee roster" className="w-full min-w-0 space-y-3">
      <h3 className="text-sm font-semibold text-foreground">Employee roster</h3>
      {entries.length ? (
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          {entries.map(({ employee, relationship }, index) => (
            <EmployeeCard key={index} employee={employee} relationship={relationship} />
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">No employee assignments reported.</p>
      )}
      <p className="text-xs text-muted-foreground">
        Reported snapshots do not guarantee current availability or reserve capacity.
      </p>
    </section>
  );
}
