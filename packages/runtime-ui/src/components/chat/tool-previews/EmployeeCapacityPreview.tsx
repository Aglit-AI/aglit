import { useEffect, useState } from 'react';

type Data = Record<string, unknown>;
const record = (value: unknown): Data | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Data : null;
const number = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const percent = (value: unknown): string => {
  const measurement = number(value);
  return measurement !== null && measurement <= 100 ? `${Number(measurement.toFixed(1))}%` : 'Unknown';
};
const count = (value: unknown): string => {
  const n = number(value);
  return n !== null && Number.isInteger(n) ? String(n) : 'Unknown';
};

/** Display the audited snapshot, including historical measurements, without claiming live availability. */
export function EmployeeCapacityPreview({ capacity: value }: { capacity: unknown }) {
  const capacity = record(value);
  const device = record(capacity?.device);
  const pressure = record(device?.resource_pressure);
  const observed = typeof capacity?.observed_at === 'string' ? capacity.observed_at : '';
  const captured = typeof device?.metrics_captured_at === 'string' ? device.metrics_captured_at : observed;
  const [, refresh] = useState(0);
  const timestamp = Math.min(Date.parse(observed), Date.parse(captured));
  const fresh = Number.isFinite(timestamp) && Date.now() - timestamp <= 30_000 && timestamp <= Date.now() + 5000;
  useEffect(() => {
    if (!Number.isFinite(timestamp)) return;
    const remaining = timestamp + 30_001 - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(() => refresh(n => n + 1), remaining);
    return () => clearTimeout(timer);
  }, [timestamp]);
  if (!capacity || capacity.status !== 'available') {
    return <p className="text-[10px] leading-[14px] tool-preview-secondary">Resource snapshot unavailable.</p>;
  }
  const pressured = pressure?.pressured === true || device?.load_status === 'pressured';
  const bytes = number(device?.disk_free_bytes);
  const tasksKnown = capacity.incomplete !== true;
  const providers = count(device?.active_provider_count);
  const ceiling = number(device?.max_concurrent_providers);
  const slots = number(device?.available_provider_slots);
  const metrics = [
    { label: 'CPU', value: percent(device?.cpu_percent) },
    { label: 'Memory', value: percent(device?.memory_percent) },
    { label: 'Free disk', value: bytes === null ? 'Unknown' : `${(bytes / 1e9).toFixed(bytes < 10e9 ? 1 : 0)} GB` },
  ];
  return (
    <div className="min-w-0 space-y-0.5 text-[10px] leading-[14px]" data-employee-capacity>
      <dl className="flex flex-wrap gap-x-3 gap-y-0.5">
        {metrics.map(metric => (
          <div key={metric.label} className="flex items-baseline gap-1 whitespace-nowrap">
            <dt className="tool-preview-secondary">{metric.label}</dt>
            <dd className="text-[11px] font-semibold tabular-nums">{metric.value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className={pressured ? 'font-medium tool-preview-text-warning' : 'tool-preview-secondary'}>
          {pressured ? 'High resource use' : device?.load_status === 'nominal' ? 'Normal resource use' : 'Resource status unknown'}
        </span>
        <span className="tool-preview-secondary">
          {fresh ? 'Just captured' : 'Saved snapshot'}
          {observed && Number.isFinite(Date.parse(observed))
            ? ` · ${new Date(observed).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
            : ''}
        </span>
      </div>
      <p className="break-words tool-preview-secondary">
        {tasksKnown ? `${count(capacity.active_count)} running · ${count(capacity.queued_count)} queued` : 'Task counts incomplete'}
        {providers !== 'Unknown' ? ` · ${providers} active providers` : ''}
      </p>
      {ceiling !== null || slots !== null ? <p className="tool-preview-secondary">
        {slots !== null ? `${slots} provider slots available` : 'Available provider slots unknown'}
        {ceiling !== null ? ` · limit ${ceiling}` : ''}
      </p> : null}
    </div>
  );
}
