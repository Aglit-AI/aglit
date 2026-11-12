import { useEffect, useState } from 'react';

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
  const [lastExpiry, setLastExpiry] = useState(0);
  const now = Date.now();
  const capacity = record(employee.capacity);
  const observed = text(capacity?.observed_at);
  const captured = text(record(capacity?.device)?.metrics_captured_at);
  useEffect(() => {
    // Expire the displayed snapshot locally; never fetch or poll the employee catalogue.
    const nextExpiry = [observed, captured]
      .filter(value => isFresh(value))
      .map(value => Date.parse(value ?? '') + 30_001)
      .filter(expiry => Number.isFinite(expiry) && expiry > Date.now())
      .sort((a, b) => a - b)[0];
    if (nextExpiry === undefined) return;
    const timer = setTimeout(() => setLastExpiry(Date.now()), nextExpiry - Date.now());
    return () => clearTimeout(timer);
  }, [observed, captured, lastExpiry]);
  const available = capacity?.status === 'available' && isFresh(capacity.observed_at, now);
  const workload = readEmployeeWorkloadSummary(employee);
  const device = record(capacity?.device);
  const measured = available && isFresh(device?.metrics_captured_at, now);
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
    measured && typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
      ? `${Math.round(value)}%`
      : 'unknown';
  const measuredCount = (value: unknown) => (measured ? count(value) : null);
  const formatCount = (value: unknown) => measuredCount(value)?.toString() ?? 'unknown';
  const formatPair = (used: unknown, maximum: unknown) =>
    `${formatCount(used)}/${formatCount(maximum)}`;
  const freeBytes =
    measured &&
    typeof device?.disk_free_bytes === 'number' &&
    Number.isFinite(device.disk_free_bytes) &&
    device.disk_free_bytes >= 0
      ? `${(device.disk_free_bytes / 1024 ** 3).toFixed(1)} GB free`
      : 'free space unknown';
  const summary = [
    relationship === 'Direct report' ? 'IC' : relationship,
    workload.active !== null
      ? `${workload.active} running ${workload.active === 1 ? 'task' : 'tasks'}`
      : null,
    workload.queued !== null ? `${workload.queued} queued` : null,
    workload.paused !== null ? `${workload.paused} paused` : null,
    deviceList,
    measured ? `CPU ${percent(device?.cpu_percent)}` : null,
    measured ? `memory ${percent(device?.memory_percent)}` : null,
  ].filter(Boolean).join(' · ');
  const resourceSummary = [
    `disk ${percent(device?.disk_percent)} (${freeBytes})`,
    `providers ${formatPair(device?.active_provider_count, device?.max_concurrent_providers)}`,
    `slots ${formatCount(device?.available_provider_slots)}`,
    `sockets ${formatPair(device?.sockets_open, device?.sockets_max)}`,
    `proxy sockets ${formatPair(device?.proxy_sockets_open, device?.proxy_sockets_max)}`,
  ].join(' · ');
  const observedAt = text(capacity?.observed_at);
  return (
    <article className="min-w-0 rounded border border-border/70 bg-muted/25 px-2 py-1.5 text-[10px] leading-[14px]">
      <div className="flex min-w-0 items-center gap-1.5">
        <ChatParticipantAvatar name={name} compact />
        <h4 className="min-w-0 break-words text-[11px] font-semibold text-foreground">{name}</h4>
      </div>
      <p className="mt-1 break-words text-muted-foreground">{summary}.</p>
      {measured ? <p className="mt-1 break-words text-muted-foreground">{resourceSummary}.</p> : null}
      {observedAt ? (
        <p className="mt-1 break-words text-muted-foreground">
          {available ? 'Current snapshot' : 'Snapshot out of date'}
        </p>
      ) : null}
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
    return <p className="text-[10px] text-foreground">View employees on your computers</p>;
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
      {records(roster.unavailable_devices).map((device, index) => (
        <p key={index} className="text-[10px] text-muted-foreground">
          {text(device.device_name) ?? 'Another computer'}: connection unavailable.
        </p>
      ))}
      <p className="text-[10px] text-muted-foreground">
        Reported snapshots do not guarantee current availability or reserve capacity.
      </p>
    </section>
  );
}
