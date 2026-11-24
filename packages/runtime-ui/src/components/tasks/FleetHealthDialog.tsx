import { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, ChevronRight, RefreshCw } from 'lucide-react';
import type { P1EmployeeFleetHealthOutput } from '@aglit-ai/types';
import { Dialog } from '../Dialog';
import { executeTool } from '../../hooks/useToolsAPI';

type Snapshot = P1EmployeeFleetHealthOutput;
type Device = Snapshot['devices'][number];
type Issue = Device['issues'][number];
type Tone = 'good' | 'warn' | 'bad' | 'idle';

const LOAD_TIMEOUT_MS = 30_000;
const FRESH_MS = 60_000;
const issueLabels: Record<Issue, string> = {
  offline: 'Offline', unavailable: 'No health', low_disk: 'Low disk',
  stale_lease: 'Stale lease', stuck_step: 'Stuck step', version_behind: 'Behind',
};
const profileLabels = { production: 'Production', staging: 'Staging', dev: 'Dev' } as const;
const toneDot: Record<Tone, string> = {
  good: 'bg-emerald-500', warn: 'bg-amber-500', bad: 'bg-red-500', idle: 'bg-neutral-300 dark:bg-neutral-600',
};

// Survives closing the dialog and leaving the Tasks page so the indicator and list show at once.
let cached: { deviceId?: string; snapshot: Snapshot; at: number } | undefined;

function deviceTone(device: Device): Tone {
  if (device.availability === 'offline' || device.availability === 'unknown') return 'idle';
  if (device.issues.includes('stuck_step') || device.issues.includes('stale_lease')) return 'bad';
  return device.issues.length ? 'warn' : 'good';
}
function fleetTone(snapshot?: Snapshot): Tone {
  if (!snapshot) return 'idle';
  const tones = snapshot.devices.map(deviceTone);
  return tones.includes('bad') ? 'bad' : tones.includes('warn') ? 'warn' : tones.includes('good') ? 'good' : 'idle';
}
const percent = (used?: number, total?: number) =>
  used !== undefined && total ? `${Math.round((used / total) * 100)}%` : '–';
const gigabytes = (bytes?: number) => bytes === undefined ? '–' : `${Math.round(bytes / 1e9)} GB`;
const time = (value?: string) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : 'Unknown';
const runningTotal = (snapshot?: Snapshot) => snapshot?.devices.reduce((sum, device) => sum + (device.tasks?.running ?? 0), 0) ?? 0;

function useFleetHealth(deviceId: string | undefined, active: boolean) {
  const own = cached?.deviceId === deviceId ? cached : undefined;
  const [snapshot, setSnapshot] = useState(own?.snapshot);
  const [state, setState] = useState<{ loading: boolean; error?: string }>({ loading: false });
  const [request, setRequest] = useState(0);
  useEffect(() => {
    const last = cached;
    if (!active && last && last.deviceId === deviceId && Date.now() - last.at < FRESH_MS) return;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, LOAD_TIMEOUT_MS);
    setState({ loading: true });
    void executeTool({ toolName: 'p1_employee', deviceId, args: { action: 'fleet_health' }, persistExecution: false,
      signal: controller.signal, x_aglit_ai_tool_reason: 'Read team device health' }).then(reply => {
      const next = reply.data as Snapshot | undefined;
      if (!reply.success || reply.isError || next?.action !== 'fleet_health' || !Array.isArray(next.devices)) throw Error('unavailable');
      if (controller.signal.aborted) return;
      cached = { deviceId, snapshot: next, at: Date.now() };
      setSnapshot(next);
      setState({ loading: false });
    }).catch(() => {
      if (controller.signal.aborted && !timedOut) return;
      setState({ loading: false, error: timedOut ? 'Devices did not answer within 30 seconds.' : 'Device health is unavailable from this computer. It may need a runtime update.' });
    }).finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [deviceId, active, request]);
  return { snapshot, ...state, refresh: useCallback(() => setRequest(value => value + 1), []) };
}

function DeviceRow({ device }: { device: Device }) {
  const [open, setOpen] = useState(false);
  const metrics = device.metrics;
  const online = device.availability === 'online';
  const pipeline = device.staging_pipelines;
  const version = [device.profile && profileLabels[device.profile], device.version].filter(Boolean).join(' ');
  const shownIssues = device.issues.filter(issue => !(issue === 'offline' && device.availability === 'offline'));
  return <li className="border-b border-neutral-100 last:border-b-0 dark:border-neutral-800">
    <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}
      className="grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-3 py-2.5 text-left hover:bg-neutral-50 focus-visible:outline focus-visible:outline-2 dark:hover:bg-neutral-800/60 sm:grid-cols-[auto_minmax(0,1.6fr)_repeat(4,minmax(3.5rem,auto))_auto]">
      <span aria-hidden="true" className={`h-2 w-2 rounded-full ${toneDot[deviceTone(device)]}`} />
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium text-neutral-900 dark:text-neutral-100">{device.name}</span>
        <span className="block truncate text-xs text-neutral-500">
          {online ? version || 'Online' : device.availability === 'offline' ? 'Offline' : 'Unknown'}
          {shownIssues.length > 0 && <span className="text-amber-700 dark:text-amber-400"> · {shownIssues.map(issue => issueLabels[issue]).join(', ')}</span>}
        </span>
      </span>
      <span className="text-right text-xs tabular-nums text-neutral-700 dark:text-neutral-300 sm:text-sm" title="Tasks running now">
        {device.tasks ? <><span className="font-semibold">{device.tasks.running}</span><span className="text-neutral-500"> running</span></> : <span className="text-neutral-400">–</span>}
      </span>
      <span className="hidden text-right text-sm tabular-nums text-neutral-700 dark:text-neutral-300 sm:block" title="CPU">{metrics?.cpu_percent === undefined ? '–' : `${Math.round(metrics.cpu_percent)}%`}</span>
      <span className="hidden text-right text-sm tabular-nums text-neutral-700 dark:text-neutral-300 sm:block" title="Memory used">{percent(metrics?.memory_used_bytes, metrics?.memory_total_bytes)}</span>
      <span className="hidden text-right text-sm tabular-nums text-neutral-700 dark:text-neutral-300 sm:block" title="Disk free">{gigabytes(device.free_disk_bytes)}</span>
      <ChevronRight aria-hidden="true" className={`hidden h-4 w-4 text-neutral-400 transition-transform sm:block ${open ? 'rotate-90' : ''}`} />
      {online && metrics && <span className="col-span-2 col-start-2 text-xs tabular-nums text-neutral-500 sm:hidden">
        CPU {metrics.cpu_percent === undefined ? '–' : `${Math.round(metrics.cpu_percent)}%`} · Mem {percent(metrics.memory_used_bytes, metrics.memory_total_bytes)} · {gigabytes(device.free_disk_bytes)} free
      </span>}
    </button>
    {open && <dl className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-1.5 px-3 pb-3 pl-8 text-xs text-neutral-600 [overflow-wrap:anywhere] dark:text-neutral-400 sm:grid-cols-3">
      <div><dt className="font-medium text-neutral-800 dark:text-neutral-200">Queued tasks</dt><dd>{device.tasks?.queued ?? '–'}</dd></div>
      <div><dt className="font-medium text-neutral-800 dark:text-neutral-200">Signed in</dt><dd>{device.signed_in_accounts?.join(', ') || (device.signed_in_accounts ? 'No one' : '–')}</dd></div>
      <div><dt className="font-medium text-neutral-800 dark:text-neutral-200">Last heartbeat</dt><dd>{time(device.last_heartbeat)}</dd></div>
      <div><dt className="font-medium text-neutral-800 dark:text-neutral-200">Memory</dt><dd>{metrics?.memory_used_bytes === undefined ? '–' : `${gigabytes(metrics.memory_used_bytes)} / ${gigabytes(metrics.memory_total_bytes)}`}</dd></div>
      <div><dt className="font-medium text-neutral-800 dark:text-neutral-200">Anywhere Access</dt><dd className="capitalize">{device.anywhere_access ?? '–'}</dd></div>
      <div><dt className="font-medium text-neutral-800 dark:text-neutral-200">Controller lease</dt><dd className="capitalize">{device.controller_lease ?? '–'}</dd></div>
      {pipeline?.catalogStatus === 'available' && <div className="col-span-full">
        <dt className="font-medium text-neutral-800 dark:text-neutral-200">Staging pipelines</dt>
        <dd>{pipeline.pipelines.length} pipelines · {pipeline.steps.length} active or waiting steps{pipeline.steps.length ? ': ' + pipeline.steps.slice(0, 4).map(step => `${step.stepId} ${step.status === 'pending' ? 'waiting' : step.status}`).join(', ') : ''}</dd>
      </div>}
      {device.last_error && <div className="col-span-full"><dt className="font-medium text-neutral-800 dark:text-neutral-200">Last error</dt><dd>{device.last_error}</dd></div>}
    </dl>}
  </li>;
}

function FleetHealthPanel({ snapshot, loading, error, refresh }: ReturnType<typeof useFleetHealth>) {
  const accounts = useMemo(() => {
    const byEmail = new Map<string, string[]>();
    for (const device of snapshot?.devices ?? []) for (const email of device.signed_in_accounts ?? [])
      byEmail.set(email, [...byEmail.get(email) ?? [], device.name]);
    return [...byEmail].sort(([left], [right]) => left.localeCompare(right));
  }, [snapshot]);
  const devices = useMemo(() => [...snapshot?.devices ?? []].sort((left, right) =>
    Number(right.availability === 'online') - Number(left.availability === 'online') || left.name.localeCompare(right.name)), [snapshot]);
  const online = devices.filter(device => device.availability === 'online').length;
  const status = loading ? snapshot ? 'Refreshing…' : 'Checking devices…'
    : error ?? (snapshot ? `Checked ${time(snapshot.observed_at)}${snapshot.partial ? ' · some details unavailable' : ''}` : '');
  return <div className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm text-neutral-700 dark:text-neutral-300">
        {snapshot ? <><span className="font-semibold">{online}</span> of {devices.length} online · <span className="font-semibold">{runningTotal(snapshot)}</span> tasks running</> : null}
      </p>
      <button type="button" onClick={refresh} disabled={loading} aria-label="Refresh device health"
        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-neutral-200 px-2.5 text-sm text-neutral-700 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800">
        <RefreshCw aria-hidden="true" className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />Refresh
      </button>
    </div>
    <p role="status" className="text-xs text-neutral-500">{status}</p>
    {accounts.length > 0 && <p className="text-xs text-neutral-600 [overflow-wrap:anywhere] dark:text-neutral-400">
      <span className="font-medium text-neutral-800 dark:text-neutral-200">Signed in: </span>
      {accounts.map(([email, names], index) => <span key={email}>{index ? '; ' : ''}{email} <span className="text-neutral-400">({names.join(', ')})</span></span>)}
    </p>}
    {devices.length > 0 && <div className="overflow-hidden rounded-xl border border-neutral-200 dark:border-neutral-700">
      <div aria-hidden="true" className="hidden grid-cols-[auto_minmax(0,1.6fr)_repeat(4,minmax(3.5rem,auto))_auto] gap-x-3 border-b border-neutral-200 bg-neutral-50 px-3 py-1.5 text-[11px] font-medium uppercase tracking-wide text-neutral-500 dark:border-neutral-700 dark:bg-neutral-800/60 sm:grid">
        <span className="w-2" /><span>Device</span><span className="text-right">Tasks</span><span className="text-right">CPU</span><span className="text-right">Mem</span><span className="text-right">Disk free</span><span className="w-4" />
      </div>
      <ul aria-label="Devices">{devices.map(device => <DeviceRow key={device.device_id} device={device} />)}</ul>
    </div>}
  </div>;
}

/** Tasks page control: a health dot plus running-task count that opens the device health dialog. */
export function FleetHealthButton({ deviceId }: { deviceId?: string }) {
  const [open, setOpen] = useState(false);
  const fleet = useFleetHealth(deviceId, open);
  const tone = fleet.error && !fleet.snapshot ? 'idle' : fleetTone(fleet.snapshot);
  const running = runningTotal(fleet.snapshot);
  const label = fleet.snapshot ? `Device health: ${tone === 'good' ? 'all healthy' : tone === 'idle' ? 'no devices online' : 'needs attention'}, ${running} tasks running` : 'Device health';
  return <>
    <button type="button" onClick={() => setOpen(true)} aria-label={label} title={label} aria-haspopup="dialog"
      className="relative inline-flex h-9 items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-2.5 text-sm font-medium text-neutral-700 shadow-sm hover:bg-neutral-50 sm:h-10">
      <Activity className="h-4 w-4" aria-hidden="true" />
      {fleet.snapshot ? <span className="tabular-nums">{running}</span> : null}
      <span aria-hidden="true" className={`absolute right-1 top-1 h-2 w-2 rounded-full ring-2 ring-white ${toneDot[tone]} ${fleet.loading && !fleet.snapshot ? 'animate-pulse' : ''}`} />
    </button>
    <Dialog isOpen={open} onClose={() => setOpen(false)} title="Devices" maxWidth="3xl">
      <FleetHealthPanel {...fleet} />
    </Dialog>
  </>;
}
