import { EmployeeCapacityPreview } from './EmployeeCapacityPreview';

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

const isFresh = (value: unknown, now = Date.now()): boolean => {
  const timestamp = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) && now - timestamp <= 30_000 && timestamp - now <= 5000;
};
const hasCurrentCapacity = (capacity: Record<string, unknown> | null): boolean =>
  capacity?.status === 'available' && isFresh(capacity.observed_at);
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
  const available = hasCurrentCapacity(capacity) && capacity?.incomplete !== true;
  if (!capacity || !available) return { active: null, queued: null, paused: null, total: null };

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
      const payload = value.replace(/\s*\[Tool Execution ID: [^\]]+\]\s*$/u, '').trim();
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
    data.text,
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
  const name = text(employee.name) ?? 'Employee name unavailable';
  const devices = records(employee.registered_devices ?? employee.devices)
    .map(device => text(device.displayName)).filter(Boolean);
  return (
    <article className="min-w-0 rounded border tool-preview-border tool-preview-raised px-2 py-2 text-[10px] leading-[14px]">
      <div className="flex min-w-0 items-center gap-1.5">
        <ChatParticipantAvatar name={name} compact />
        <h4 className="min-w-0 break-words text-[11px] font-semibold tool-preview-text">{name}</h4>
        <span className="ml-auto shrink-0 tool-preview-secondary">{relationship}</span>
      </div>
      {devices.length ? <p className="mt-1 break-words tool-preview-secondary">{devices.join(' · ')}</p> : null}
      <div className="mt-2"><EmployeeCapacityPreview capacity={employee.capacity} /></div>
    </article>
  );
}

export function EmployeeRosterPreview({
  result,
  metadata,
  response,
}: {
  result?: unknown;
  metadata?: unknown;
  response: boolean;
}) {
  if (!response)
    return <p className="text-[10px] tool-preview-text">View employees on your computers</p>;
  const roster = readEmployeeRoster(result) ?? readEmployeeRoster(metadata);
  if (!roster)
    return (
      <p className="text-[10px] tool-preview-secondary">Employee roster details unavailable.</p>
    );
  const entries = readEmployeeRosterEntries(roster);
  return (
    <section aria-label="Employee roster" className="w-full min-w-0 space-y-1">
      <h3 className="text-[11px] font-semibold tool-preview-text">Employee roster</h3>
      {entries.length ? (
        <div className="min-w-0 space-y-1">
          {entries.map(({ employee, relationship }, index) => (
            <EmployeeCard key={index} employee={employee} relationship={relationship} />
          ))}
        </div>
      ) : (
        <p className="text-[10px] tool-preview-secondary">No employee assignments reported.</p>
      )}
      {records(roster.unavailable_devices).map((device, index) => (
        <p key={index} className="text-[10px] tool-preview-secondary">
          {text(device.device_name) ?? 'Another computer'}: connection unavailable.
        </p>
      ))}
      <p className="text-[10px] tool-preview-secondary">
        Reported snapshots do not guarantee current availability or reserve capacity.
      </p>
    </section>
  );
}
