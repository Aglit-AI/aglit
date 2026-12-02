import { useEffect, useState } from 'react';
import type { FleetOperationsHealth, FleetOperationsService } from '@aglit-ai/types';
import { executeTool } from '../../hooks/useToolsAPI';
import { DialogTabs } from '../DialogTabs';

const items = [
  { id: 'services', label: 'Services' }, { id: 'streams', label: 'Streams' },
  { id: 'chat', label: 'Chat' }, { id: 'tasks', label: 'Tasks' },
  { id: 'notifications', label: 'Notifications' }, { id: 'relay', label: 'Relay' },
  { id: 'tools', label: 'Tools' }, { id: 'host', label: 'Host' },
];
const features: Record<string, { operation: string; description: string }> = {
  streams: { operation: 'stream_first_frame', description: 'Open the live viewer → first live frame ready to display.' },
  chat: { operation: 'chat_first_text', description: 'Submit a new turn → first assistant text ready to display.' },
  tasks: { operation: 'tasks_load', description: 'Open Tasks → first usable task list.' },
  notifications: { operation: 'notification_count', description: 'Open Notifications → confirmed action count, including zero.' },
};
const names: Record<string, string> = {
  relay_roundtrip: 'Browser to response headers', relay_upstream: 'Public API forwarding',
  relay_gateway: 'Public API dispatch',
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

function HostSnapshots({ hosts, reference }: { hosts: FleetOperationsHealth['hosts']; reference?: number }) {
  const [at, setAt] = useState(reference);
  const names = [...new Set(hosts.map(row => row.host))];
  const choices = [...new Set(hosts.map(row => row.observed_at))];
  if (!hosts.length) return <p className={'py-4 text-sm ' + muted}>No host snapshots in this window.</p>;
  return <div className="space-y-3">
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
  const [snapshot, setSnapshot] = useState<FleetOperationsHealth>();
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      setStatus('loading');
      try {
        const reply = await executeTool({ toolName: 'p1_employee', deviceId, args: { action: 'fleet_health', operations_only: true },
          persistExecution: false, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
          x_aglit_ai_tool_reason: 'Read operational performance metrics' });
        if (!reply.success || !reply.data?.operations) throw new Error('OpEx records unavailable');
        if (!controller.signal.aborted) { setSnapshot(reply.data.operations); setStatus('ready'); }
      } catch {
        if (!controller.signal.aborted) setStatus('error');
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(read, 60_000);
      }
    };
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [deviceId, revision]);

  const feature = features[view];
  const rows = (snapshot?.services ?? []).filter(row => {
    if (view === 'services') return row.category === 'service';
    if (view === 'tools') return row.category === 'tool';
    return row.category === 'feature' && (view === 'relay' ? row.operation in names : row.operation === feature?.operation);
  });
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <span className={'text-xs ' + muted}>Past 24 hours{snapshot ? ' · Updated ' + date(snapshot.observed_at) : ''}</span>
      <button type="button" onClick={() => refresh(value => value + 1)} disabled={status === 'loading'}
        className="rounded-md border border-neutral-200 px-2 py-1.5 text-xs font-medium disabled:opacity-50 dark:border-neutral-700">Refresh</button>
    </div>
    {status === 'error' && <p role="status" className="text-sm text-amber-700 dark:text-amber-400">OpEx history is unavailable on this computer.</p>}
    {status === 'loading' && !snapshot && <p role="status" className={'text-sm ' + muted}>Loading OpEx history…</p>}
    {snapshot && <DialogTabs label="OpEx features" value={view} items={items} onChange={setView}>
      {view === 'host' ? <HostSnapshots key={reference} hosts={snapshot.hosts} reference={reference} /> : <>
        <p className={'mb-3 text-xs ' + muted}>{feature?.description ?? descriptions[view]}</p>
        <MetricsTable rows={rows} services={view === 'services'} observedAt={snapshot.observed_at}
          inspect={at => { setReference(at); setView('host'); }} />
      </>}
    </DialogTabs>}
  </div>;
}
