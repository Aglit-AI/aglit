import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { FleetOperationsFailure, FleetOperationsHealth, FleetOperationsMetric, FleetOperationsPoint, FleetOperationsService } from '@aglit-ai/types';
import { executeTool } from '../../hooks/useToolsAPI';
import { DialogTabs } from '../DialogTabs';
import { useTaskQueryIdentity } from '../../hooks/useTaskQueryIdentity';
import { OperationsTimeSeries } from './OperationsTimeSeries';

const items = [
  { id: 'services', label: 'Services' }, { id: 'streams', label: 'Streams' },
  { id: 'chat', label: 'Chat' }, { id: 'tasks', label: 'Tasks' },
  { id: 'notifications', label: 'Notifications' }, { id: 'relay', label: 'Relay' },
  { id: 'tools', label: 'Tools' }, { id: 'host', label: 'Host' }, { id: 'errors', label: 'Errors' },
];
const features: Record<string, { operation: string; description: string }> = {
  streams: { operation: 'stream_first_frame', description: 'Open the live viewer → first live frame ready to display.' },
  chat: { operation: 'chat_first_text', description: 'Submit a new turn → first assistant text ready to display.' },
  tasks: { operation: 'tasks_load', description: 'Task list load and task actions through device confirmation.' },
  notifications: { operation: 'notification_count', description: 'Open Notifications → confirmed action count, including zero.' },
};
const relayNames: Record<string, string> = {
  relay_roundtrip: 'Browser to response headers', relay_upstream: 'Public API forwarding',
  relay_gateway: 'Public API dispatch',
};
const names: Record<string, string> = {
  ...relayNames,
  tasks_load: 'Task list load', task_complete: 'Complete task', task_cancel: 'Cancel task',
};
const descriptions: Record<string, string> = {
  services: 'One-minute health checks from Agle. Errors count failed probes.',
  relay: 'Request timing to response headers. Forwarding includes the device’s time to respond.',
  tools: 'Tool execution by action, excluding explicit waits.',
};
const outcome: Record<FleetOperationsService['outcome'], string> = {
  healthy: 'Healthy', unhealthy: 'Degraded', http_error: 'HTTP error', network_error: 'Unreachable', timeout: 'Timed out',
};
const muted = 'text-neutral-600 dark:text-neutral-400';
const card = 'rounded-xl border border-neutral-200 bg-white dark:border-neutral-700 dark:bg-neutral-900';
const date = (at: number) => new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const rate = (value: number) => new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(value);
const duration = (ms?: number) => ms == null ? '—' : ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(2) + ' s';
const size = (bytes?: number) => bytes == null ? undefined : (bytes / 1024 ** 3).toFixed(1) + ' GiB';

const metricFor = ({ category, environment, operation, variant }: FleetOperationsService): FleetOperationsMetric =>
  ({ category, environment, operation, variant });
const metricKey = (row: FleetOperationsService) => JSON.stringify(metricFor(row));
const relayVariantLabels: Record<string, string> = {
  device_auth: 'Device session auth', stream_connect: 'Create stream session', stream_offer: 'Send stream offer',
};
const metricLabel = (row: FleetOperationsService) =>
  [names[row.operation] ?? row.operation, row.environment, row.variant && (relayVariantLabels[row.variant] ?? row.variant)]
    .filter(Boolean).join(' · ');
const historyQueryOptions = { staleTime: 45_000, gcTime: 10 * 60_000, retry: false, refetchOnWindowFocus: false } as const;

async function readHistory(deviceId: string | undefined, signal: AbortSignal, metric?: FleetOperationsMetric) {
  const reply = await executeTool({
    toolName: 'p1_employee',
    deviceId,
    args: { action: 'fleet_health', operations_only: true, ...(metric ? { operations_metric: metric } : {}) },
    persistExecution: false,
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    x_aglit_ai_tool_reason: 'Read operational performance metrics',
  });
  if (!reply.success || !reply.data?.operations || (metric && !reply.data.operations.series)) {
    throw new Error('System metrics unavailable');
  }
  return reply.data.operations;
}

function ErrorHeatmap({ data, at }: { data: FleetOperationsPoint[]; at: number }) {
  const hourMs = 3_600_000;
  const first = Math.floor((at - 24 * hourMs) / hourMs) * hourMs;
  const buckets = new Map(data.map(point => [point.bucket_start, point]));
  return <figure className="min-w-0 rounded-lg border border-[var(--aglit-line-soft)] p-2.5">
    <figcaption className="mb-2 flex flex-wrap items-center justify-between gap-1 px-1 text-xs">
      <span className="font-medium">Hourly error heatmap</span>
      <span className={muted}>No samples · No errors · Higher error rate</span>
    </figcaption>
    <ol className="grid grid-cols-[repeat(25,minmax(0,1fr))] gap-0.5" aria-label="Hourly error heatmap">
      {Array.from({ length: 25 }, (_, index) => {
        const time = first + index * hourMs;
        const point = buckets.get(time);
        const errorRate = point ? point.errors / point.samples : 0;
        const detail = date(time) + (point ? ' · ' + point.errors + ' of ' + point.samples + ' failed' : ' · No samples');
        return <li key={time} title={detail} aria-label={detail}
          className="h-3 rounded-sm border border-[var(--aglit-line-soft)]"
          style={{ backgroundColor: point ? errorRate
            ? `color-mix(in srgb, var(--aglit-color-danger) ${Math.max(18, errorRate * 100)}%, transparent)`
            : 'var(--aglit-color-surface)' : 'transparent' }} />;
      })}
    </ol>
  </figure>;
}

function RecentFailures({ rows }: { rows: FleetOperationsFailure[] }) {
  if (!rows.length) return <p className={'py-4 text-sm ' + muted}>No failures were recorded in this window.</p>;
  return <div className={card}>
    <table className="w-full table-fixed text-left text-xs">
      <thead className="border-b border-neutral-200 dark:border-neutral-700"><tr>
        <th scope="col" className="w-[46%] px-3 py-2">Operation</th>
        <th scope="col" className="px-1 py-2">Result</th>
        <th scope="col" className="px-2 py-2 text-right">Last seen</th>
      </tr></thead>
      <tbody>{rows.map((row, index) =>
        <tr key={row.observed_at + '/' + index} className="border-b border-neutral-100 align-top last:border-0 dark:border-neutral-800">
          <th scope="row" className="break-words px-3 py-2 font-medium">
            {names[row.operation] ?? row.operation}
            <span className={'block font-normal ' + muted}>
              {row.category === 'feature' ? 'Browser' : row.category === 'tool' ? 'Device tool' : 'Service probe'}
              {' · ' + row.environment + (row.variant ? ' · ' + row.variant : '')}
            </span>
          </th>
          <td className="px-1 py-2">
            {row.outcome === 'http_error' && row.status ? 'HTTP ' + row.status : <>
              {row.outcome === 'unhealthy' && row.category !== 'service' ? 'Failed' : outcome[row.outcome]}
              {row.status ? ' · HTTP ' + row.status : ''}
            </>}
            {row.occurrences != null && <span className={'block tabular-nums ' + muted}>
              {row.occurrences.toLocaleString()} {row.occurrences === 1 ? 'occurrence' : 'occurrences'}
            </span>}
          </td>
          <td className="px-2 py-2 text-right tabular-nums">{date(row.observed_at)}</td>
        </tr>
      )}</tbody>
    </table>
  </div>;
}

function MetricHistory({ data, at }: { data: FleetOperationsPoint[]; at: number }) {
  const countLabel = (point: FleetOperationsPoint) =>
    point.samples.toLocaleString() + (point.samples === 1 ? ' sample' : ' samples');
  return <div className="space-y-2">
    <div className="grid gap-2 sm:grid-cols-2">
    <OperationsTimeSeries label="p99 latency" observedAt={at} format={duration}
      points={data.flatMap(point => point.p99_ms == null ? [] :
        [{ at: point.bucket_start, value: point.p99_ms, detail: countLabel(point) }])} />
    <OperationsTimeSeries label="Error rate" observedAt={at} format={rate} tone="danger"
      points={data.map(point => ({ at: point.bucket_start, value: point.errors / point.samples, detail: countLabel(point) }))} />
    </div>
    <ErrorHeatmap data={data} at={at} />
  </div>;
}

function HostHistory({ hosts, observedAt }: { hosts: FleetOperationsHealth['hosts']; observedAt: number }) {
  const [host, setHost] = useState('');
  const [metric, setMetric] = useState('memory_free_percent');
  const names = [...new Set(hosts.map(row => row.host))];
  const metrics = [
    { key: 'memory_free_percent', label: 'Memory available', format: (value: number) => rate(value / 100) },
    { key: 'swap_used_bytes', label: 'Swap used', format: (value: number) => size(value)! },
    { key: 'free_disk_bytes', label: 'Disk free', format: (value: number) => size(value)! },
    { key: 'api_rss_bytes', label: 'API memory', format: (value: number) => size(value)! },
    { key: 'load_1m', label: '1-minute load', format: (value: number) => value.toFixed(1) },
  ] as const;
  const selected = names.includes(host) ? host : names[0];
  const display = metrics.find(entry => entry.key === metric) ?? metrics[0];
  const byHour = new Map<number, number>();
  for (const row of hosts) {
    const at = Math.floor(row.observed_at / 3_600_000) * 3_600_000;
    const value = row[display.key];
    if (row.host === selected && value != null && !byHour.has(at)) byHour.set(at, value);
  }
  const field = 'min-w-0 max-w-full rounded-md border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] px-2 py-1.5';
  return <div className="space-y-2">
    <div className="flex flex-wrap gap-2 text-xs">
      <select aria-label="History host" value={selected} onChange={event => setHost(event.target.value)} className={field}>
        {names.map(name => <option key={name}>{name}</option>)}
      </select>
      <select aria-label="Host metric" value={display.key} onChange={event => setMetric(event.target.value)} className={field}>
        {metrics.map(entry => <option key={entry.key} value={entry.key}>{entry.label}</option>)}
      </select>
    </div>
    <OperationsTimeSeries label={display.label} observedAt={observedAt} format={display.format}
      points={[...byHour].map(([at, value]) => ({ at, value }))} />
  </div>;
}

function MetricsTable({ rows, services, observedAt, inspect }: { rows: FleetOperationsService[]; services: boolean; observedAt: number; inspect: (at: number) => void }) {
  if (!rows.length) return <p className={'py-4 text-sm ' + muted}>No observations in this window.</p>;
  return <div className={card}>
    <table className="w-full table-fixed text-left text-sm">
      <thead className="border-b border-neutral-200 text-xs dark:border-neutral-700"><tr>
        <th scope="col" className="w-[44%] px-3 py-2">{services ? 'Service' : 'Measurement'}</th>
        <th scope="col" className="px-1 py-2 text-right" title="99th percentile of successful observations">p99</th>
        <th scope="col" className="px-1 py-2 text-right">Error rate</th>
        <th scope="col" className="px-2 py-2 text-right">Samples</th>
      </tr></thead>
      <tbody>{rows.map(row => {
        const stale = services && observedAt - row.last_at > 180_000;
        const scope = row.environment + (row.variant ? ' · ' + row.variant : '');
        return <tr key={[row.category, row.environment, row.operation, row.variant].join('/')} className="border-b border-neutral-100 align-top last:border-0 dark:border-neutral-800">
          <th scope="row" className="break-words px-3 py-2 font-medium">
            {row.category === 'feature' && !names[row.operation] ? scope : names[row.operation] ?? row.operation}
            {(row.category !== 'feature' || names[row.operation]) && <span className={'block text-xs font-normal ' + muted}>{scope}</span>}
            {services && <span className={'block text-xs font-normal ' +
              (stale ? muted : row.outcome === 'healthy' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400')}>
              {stale ? 'Stale' : outcome[row.outcome]}{row.status ? ' · ' + row.status : ''}
            </span>}
            {row.last_error_at != null && <button type="button" onClick={() => inspect(row.last_error_at!)}
              className={'mt-0.5 block text-left text-[11px] font-normal underline underline-offset-2 ' + muted}>
              Last error {date(row.last_error_at)}
            </button>}
          </th>
          <td className="px-1 py-2 text-right tabular-nums">{duration(row.p99_ms)}</td>
          <td className="px-1 py-2 text-right tabular-nums">
            {rate(row.errors / row.samples)}
            {row.errors > 0 && <span className={'block text-[11px] ' + muted}>{row.errors} failed{row.timeouts > 0 ? ' · ' + row.timeouts + ' timed out' : ''}</span>}
          </td>
          <td className="px-2 py-2 text-right tabular-nums">{row.samples.toLocaleString()}</td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

function HostSnapshots({ hosts, reference, observedAt }: { hosts: FleetOperationsHealth['hosts']; reference?: number; observedAt: number }) {
  const [at, setAt] = useState(reference);
  const names = [...new Set(hosts.map(row => row.host))];
  const choices = [...new Set(hosts.map(row => row.observed_at))];
  if (!hosts.length) return <p className={'py-4 text-sm ' + muted}>No host snapshots in this window.</p>;
  return <div className="space-y-3">
    <HostHistory hosts={hosts} observedAt={observedAt} />
    <label className="flex flex-wrap items-center gap-2 text-xs">Snapshot time
      <select value={at ?? ''} onChange={event => setAt(event.target.value ? Number(event.target.value) : undefined)}
        className="max-w-full rounded-md border border-neutral-200 bg-transparent px-2 py-1.5 dark:border-neutral-700">
        <option value="">Latest per host</option>
        {reference != null && !choices.includes(reference) && <option value={reference}>Near error · {date(reference)}</option>}
        {choices.map(value => <option key={value} value={value}>{date(value)}</option>)}
      </select>
    </label>
    <div className="grid gap-3 sm:grid-cols-2">{names.map(name => {
      const own = hosts.filter(row => row.host === name);
      const row = at == null ? own[0] : own.reduce((nearest, item) =>
        Math.abs(item.observed_at - at) < Math.abs(nearest.observed_at - at) ? item : nearest);
      const values = [
        ['Disk free', size(row.free_disk_bytes)], ['RAM free', size(row.free_memory_bytes)], ['RAM installed', size(row.total_memory_bytes)],
        ['Memory available', row.memory_free_percent == null ? undefined : rate(row.memory_free_percent / 100)],
        ['Swap used', size(row.swap_used_bytes)], ['1-minute load', row.load_1m?.toFixed(2)], ['API memory', size(row.api_rss_bytes)],
      ];
      return <section key={name} className={card + ' p-3'}>
        <h3 className="font-semibold">{name}</h3><p className={'text-xs ' + muted}>{date(row.observed_at)}</p>
        <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
          {values.filter(([, value]) => value !== undefined).map(([label, value]) =>
            <div key={label} className="contents"><dt className={muted}>{label}</dt><dd className="text-right tabular-nums">{value}</dd></div>)}
        </dl>
      </section>;
    })}</div>
  </div>;
}

export function OperationsHealthPanel({ deviceId }: { deviceId?: string }) {
  const [view, setView] = useState('services');
  const [reference, setReference] = useState<number>();
  const [selectedMetric, setSelectedMetric] = useState('');
  const identity = useTaskQueryIdentity(deviceId);
  const queryClient = useQueryClient();
  const key = ['operations-health', identity.key, deviceId];
  const overview = useQuery({
    ...historyQueryOptions,
    queryKey: key,
    enabled: identity.ready,
    queryFn: ({ signal }) => readHistory(deviceId, signal),
    refetchInterval: 60_000,
  });
  const snapshot = overview.data;
  const feature = features[view];
  const rows = (snapshot?.services ?? []).filter(row => {
    if (view === 'host' || view === 'errors') return false;
    if (view === 'services') return row.category === 'service';
    if (view === 'tools') return row.category === 'tool';
    return row.category === 'feature' && (view === 'relay' ? row.operation in relayNames :
      row.operation === feature?.operation || view === 'tasks' &&
      (row.operation === 'task_complete' || row.operation === 'task_cancel'));
  });
  const active = rows.find(row => metricKey(row) === selectedMetric) ?? rows[0];
  const trend = useQuery({
    ...historyQueryOptions,
    queryKey: [...key, 'series', active ? metricKey(active) : null],
    enabled: identity.ready && Boolean(active),
    queryFn: ({ signal }) => readHistory(deviceId, signal, active && metricFor(active)),
    refetchInterval: 60_000,
  });

  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <span className={'text-xs ' + muted}>Past 24 hours{snapshot ? ' · Updated ' + date(snapshot.observed_at) : ''}</span>
      <button type="button" onClick={() => void queryClient.invalidateQueries({ queryKey: key })}
        disabled={!identity.ready || overview.isFetching || trend.isFetching}
        className="rounded-md border border-neutral-200 px-2 py-1.5 text-xs font-medium disabled:opacity-50 dark:border-neutral-700">Refresh</button>
    </div>
    {overview.isError && <p role="status" className="text-sm text-amber-700 dark:text-amber-400">
      {snapshot ? 'Could not refresh system metrics.' : 'System metrics are unavailable on this computer.'}
    </p>}
    {overview.isPending && <p role="status" className={'text-sm ' + muted}>
      {identity.ready ? 'Loading system metrics…' : 'Waiting for device authorization…'}
    </p>}
    {snapshot && <DialogTabs label="System metrics" value={view} items={items} onChange={setView}>
      {view === 'host' ? <HostSnapshots key={reference} hosts={snapshot.hosts} reference={reference}
        observedAt={snapshot.observed_at} /> : view === 'errors' ? <>
        <p className={'mb-3 text-xs ' + muted}>Recent browser failures, device tool errors, and degraded or failed service probes.</p>
        <RecentFailures rows={snapshot.failures ?? []} />
      </> : <>
        <p className={'mb-3 text-xs ' + muted}>{feature?.description ?? descriptions[view]}</p>
        {active && <div className="mb-3 space-y-2">
          <label className="flex flex-wrap items-center gap-2 text-xs">Metric
            <select aria-label="History metric" value={metricKey(active)} onChange={event => setSelectedMetric(event.target.value)}
              className="min-w-0 max-w-full rounded-md border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] px-2 py-1.5">
              {rows.map(row => <option key={metricKey(row)} value={metricKey(row)}>{metricLabel(row)}</option>)}
            </select>
          </label>
          {trend.data?.series ? <MetricHistory data={trend.data.series} at={trend.data.observed_at} /> :
            <p role="status" className={'py-2 text-xs ' + muted}>
              {trend.isError ? 'Hourly history is unavailable on this computer.' : 'Loading hourly history…'}
            </p>}
        </div>}
        <MetricsTable rows={rows} services={view === 'services'} observedAt={snapshot.observed_at}
          inspect={at => { setReference(at); setView('host'); }} />
      </>}
    </DialogTabs>}
  </div>;
}
