import { ChatParticipantAvatar } from '../shared/ChatParticipantAvatar';

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;
const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
const records = (value: unknown) =>
  Array.isArray(value)
    ? value.map(record).filter((entry): entry is Record<string, unknown> => entry !== null)
    : [];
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
  const name = text(employee.name) ?? 'Employee name unavailable';
  const devices = [
    ...new Set(
      records(employee.registered_devices).map(assigned =>
        assigned.platform === 'ios'
          ? 'iPhone'
          : assigned.platform === 'android'
            ? 'Android'
            : assigned.kind === 'laptop'
              ? 'laptop'
              : (text(assigned.displayName) ?? 'unnamed device')
      )
    ),
  ];
  const deviceList =
    devices.length > 1
      ? `${devices.slice(0, -1).join(', ')} and ${devices[devices.length - 1]}`
      : devices[0];
  const percent = (value: unknown) =>
    available && typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
      ? `${Math.round(value)}%`
      : 'unknown';
  const summary = [
    relationship === 'Direct report' ? 'IC' : relationship,
    workload.active !== null
      ? `${workload.active} running ${workload.active === 1 ? 'task' : 'tasks'}`
      : 'workload unknown',
    ...(workload.queued ? [`${workload.queued} queued`] : []),
    deviceList ? `has ${deviceList}` : 'devices unknown',
    `CPU ${percent(device?.cpu_percent)}`,
    `memory ${percent(device?.memory_percent)}`,
  ].join(', ');
  return (
    <article className="min-w-0 py-1.5 text-[10px] leading-[14px]">
      <div className="flex min-w-0 items-center gap-1.5">
        <ChatParticipantAvatar name={name} compact />
        <h4 className="min-w-0 break-words text-[11px] font-semibold text-foreground">{name}</h4>
      </div>
      <p className="mt-1 break-words text-muted-foreground">{summary}.</p>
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
  if (!response)
    return <p className="text-[10px] text-foreground">View manager and direct reports</p>;
  if (isError)
    return (
      <p role="alert" className="text-[10px] text-destructive">
        Employee roster unavailable.
      </p>
    );
  const roster = readEmployeeRoster(result) ?? readEmployeeRoster(metadata);
  if (!roster)
    return (
      <p className="text-[10px] text-muted-foreground">Employee roster details unavailable.</p>
    );
  const entries = readEmployeeRosterEntries(roster);
  return (
    <section aria-label="Employee roster" className="w-full min-w-0 space-y-1">
      <h3 className="text-[11px] font-semibold text-foreground">Employee roster</h3>
      {entries.length ? (
        <div className="min-w-0 space-y-1">
          {entries.map(({ employee, relationship }, index) => (
            <EmployeeCard key={index} employee={employee} relationship={relationship} />
          ))}
        </div>
      ) : (
        <p className="text-[10px] text-muted-foreground">No employee assignments reported.</p>
      )}
      <p className="text-[10px] text-muted-foreground">
        Reported snapshots do not guarantee current availability or reserve capacity.
      </p>
    </section>
  );
}
