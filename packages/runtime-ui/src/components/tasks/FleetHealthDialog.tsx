import { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, ChevronRight, RefreshCw } from 'lucide-react';
import type { P1EmployeeFleetHealthOutput } from '@aglit-ai/types';
import { Dialog } from '../Dialog';
import { DialogTabs } from '../DialogTabs';
import { FleetBenchmarks } from './FleetBenchmarks';
import { executeTool } from '../../hooks/useToolsAPI';
import { createDesktopPublicApiClient } from '../../lib/publicApiClient';

type Snapshot = P1EmployeeFleetHealthOutput;
type Device = Snapshot['devices'][number];
type Issue = Device['issues'][number];
type Tone = 'good' | 'warn' | 'bad' | 'idle';

const LOAD_TIMEOUT_MS = 60_000;
const issueLabels: Record<Issue, string> = {
  offline: 'Offline', unavailable: 'No health', low_disk: 'Low disk',
  stale_lease: 'Stale lease', stuck_step: 'Stuck step', version_behind: 'Behind',
};
const profileLabels = { production: 'Production', staging: 'Staging', dev: 'Dev' } as const;
const toneDot: Record<Tone, string> = {
  good: 'bg-emerald-500', warn: 'bg-amber-500', bad: 'bg-red-500', idle: 'bg-neutral-300 dark:bg-neutral-600',
};

// Survives closing the dialog and leaving the Tasks page so the indicator and list show at once.
// The last answer is also kept on this browser, so reopening after a reload shows it at once while it refreshes.
type Cached = { deviceId?: string; snapshot: Snapshot; source?: string; at: number };
const STORAGE_KEY = 'aglit.performance.snapshot.v1';
let cached: Cached | undefined;
function storedSnapshot(deviceId: string | undefined): Cached | undefined {
  if (cached?.deviceId === deviceId) return cached;
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Cached | null;
    if (stored && stored.deviceId === deviceId && Array.isArray(stored.snapshot?.devices)) return cached = stored;
  } catch { /* storage unavailable or torn: just load live */ }
  return undefined;
}
function storeSnapshot(next: Cached) {
  cached = next;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* quota or private mode */ }
}

function deviceTone(device: Device): Tone {
  if (device.availability === 'offline' || device.availability === 'unknown') return 'idle';
  if (device.issues.includes('stuck_step') || device.issues.includes('stale_lease')) return 'bad';
  return device.issues.length ? 'warn' : 'good';
}
const percent = (used?: number, total?: number) =>
  used !== undefined && total ? `${Math.round((used / total) * 100)}%` : '–';
const gigabytes = (bytes?: number) => bytes === undefined ? '–' : `${Math.round(bytes / 1e9)} GB`;
const time = (value?: string) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : 'Unknown';
const usd = (value?: number, partial?: boolean) => value === undefined
  ? partial ? 'Unpriced' : '–'
  : `${value.toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: value < 10 ? 2 : 0 })}${partial ? '+' : ''}`;
const runningTotal = (snapshot?: Snapshot) => snapshot?.devices.reduce((sum, device) => sum + (device.tasks?.running ?? 0), 0) ?? 0;

type Registered = { deviceId?: string; deviceName?: string; isHealthy?: boolean; enabled?: boolean; registrationType?: string; localOnly?: boolean };

function replyError(reply: unknown): string {
  const value = reply as { error?: unknown; content?: Array<{ text?: unknown }>; data?: { error?: unknown; message?: unknown } };
  const text = (candidate: unknown): string | undefined => {
    if (typeof candidate === 'string') return candidate.trim() || undefined;
    if (candidate && typeof candidate === 'object') {
      const nested = candidate as { message?: unknown; error?: unknown; code?: unknown };
      return text(nested.message) ?? text(nested.error) ?? text(nested.code);
    }
    return undefined;
  };
  return (text(value.error) ?? text(value.data?.message) ?? text(value.data?.error) ?? text(value.content?.[0]?.text) ?? 'No health reply').slice(0, 200);
}

// Any enrolled computer can read the whole fleet. Ask the Tasks page's computer first, then other
// computers the relay reports online, so one stale or offline runtime never blanks the dialog.
async function readFleet(deviceId: string | undefined, signal: AbortSignal) {
  const candidates: Array<{ id?: string; name?: string }> = [{ id: deviceId }];
  try {
    const registry = await createDesktopPublicApiClient().invoke('/users/me/devices', {}, { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
    for (const device of (registry.devices ?? []) as Registered[])
      if (device.deviceId && device.deviceId !== deviceId && device.isHealthy === true && device.enabled !== false &&
          device.registrationType === 'personal' && !device.localOnly) candidates.push({ id: device.deviceId, name: device.deviceName });
  } catch { /* the Tasks computer alone is still worth asking */ }
  const failures: string[] = [];
  for (const candidate of candidates.slice(0, 4)) {
    signal.throwIfAborted();
    try {
      const reply = await executeTool({ toolName: 'p1_employee', deviceId: candidate.id, args: { action: 'fleet_health' }, persistExecution: false,
        signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]), x_aglit_ai_tool_reason: 'Read team device health' });
      const next = reply.data as Snapshot | undefined;
      if (reply.success && !reply.isError && next?.action === 'fleet_health' && Array.isArray(next.devices)) {
        const name = candidate.name ?? next.devices.find(device => device.device_id === candidate.id)?.name ?? 'this computer';
        return { snapshot: next, source: name, failures };
      }
      failures.push(`${candidate.name ?? 'This computer'}: ${replyError(reply)}`);
    } catch (error) {
      signal.throwIfAborted();
      failures.push(`${candidate.name ?? 'This computer'}: ${error instanceof Error && error.message ? error.message.slice(0, 200) : 'did not answer'}`);
    }
  }
  throw Object.assign(Error('No computer returned device health'), { failures });
}

function useFleetHealth(deviceId: string | undefined, active: boolean) {
  const own = storedSnapshot(deviceId);
  const [snapshot, setSnapshot] = useState(own?.snapshot);
  const [source, setSource] = useState(own?.source);
  const [state, setState] = useState<{ loading: boolean; error?: string; failures?: string[] }>({ loading: false });
  const [request, setRequest] = useState(0);
  useEffect(() => {
    // Load only while the dialog is open; a reopen shows the last result while it refreshes.
    if (!active) return;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, LOAD_TIMEOUT_MS);
    setState({ loading: true });
    void readFleet(deviceId, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      storeSnapshot({ deviceId, snapshot: result.snapshot, source: result.source, at: Date.now() });
      setSnapshot(result.snapshot);
      setSource(result.source);
      setState({ loading: false, failures: result.failures.length ? result.failures : undefined });
    }).catch((error: unknown) => {
      if (controller.signal.aborted && !timedOut) return;
      setState({ loading: false, failures: (error as { failures?: string[] }).failures,
        error: timedOut ? `Devices did not answer within ${LOAD_TIMEOUT_MS / 1000} seconds.` : 'No computer could read device health.' });
    }).finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [deviceId, active, request]);
  return { snapshot, source, ...state, refresh: useCallback(() => setRequest(value => value + 1), []) };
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
        <span className="block truncate text-xs text-neutral-600 dark:text-neutral-400">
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
    {open && <dl className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-2 px-3 pb-3 pl-8 text-sm text-neutral-700 [overflow-wrap:anywhere] dark:text-neutral-300 sm:grid-cols-3">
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

function FleetHealthPanel({ snapshot, source, loading, error, failures, refresh }: ReturnType<typeof useFleetHealth>) {
  const accounts = useMemo(() => {
    const byEmail = new Map<string, string[]>();
    for (const device of snapshot?.devices ?? []) for (const email of device.signed_in_accounts ?? [])
      byEmail.set(email, [...byEmail.get(email) ?? [], device.name]);
    return [...byEmail].sort(([left], [right]) => left.localeCompare(right));
  }, [snapshot]);
  const devices = useMemo(() => [...snapshot?.devices ?? []].sort((left, right) =>
    Number(right.availability === 'online') - Number(left.availability === 'online') || left.name.localeCompare(right.name)), [snapshot]);
  const online = devices.filter(device => device.availability === 'online').length;
  const employees = useMemo(() => devices.flatMap(device =>
    (device.employees ?? []).map(employee => ({ ...employee, deviceName: device.name })))
    .sort((left, right) => right.completed - left.completed || (right.cost_usd ?? 0) - (left.cost_usd ?? 0)), [devices]);
  const employeeTotals = useMemo(() => employees.reduce((total, employee) => ({
    completed: total.completed + employee.completed, worked: total.worked + employee.worked,
    cost: employee.cost_usd === undefined ? total.cost : (total.cost ?? 0) + employee.cost_usd,
    partial: total.partial || Boolean(employee.cost_partial),
  }), { completed: 0, worked: 0, cost: undefined as number | undefined, partial: false }), [employees]);
  const status = loading ? snapshot ? 'Refreshing…' : 'Checking devices… this can take up to a minute.'
    : error ?? (snapshot ? `Checked ${time(snapshot.observed_at)} via ${source ?? 'this computer'}${snapshot.partial ? ' · some details unavailable' : ''}` : '');
  return <div className="min-w-0 space-y-3 text-neutral-900 dark:text-neutral-100">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
        {snapshot && <p className="text-base text-neutral-900 dark:text-neutral-100">
          <span className="font-semibold">{online}</span> of {devices.length} online · <span className="font-semibold">{runningTotal(snapshot)}</span> tasks running
        </p>}
        <p role="status" className={`text-sm ${error ? 'font-medium text-red-700 dark:text-red-400' : 'text-neutral-600 dark:text-neutral-400'}`}>{status}</p>
      </div>
      <button type="button" onClick={refresh} disabled={loading} aria-label="Refresh device health"
        className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 text-sm font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800">
        <RefreshCw aria-hidden="true" className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />Refresh
      </button>
    </div>
    {failures && failures.length > 0 && <details className="text-sm text-neutral-700 dark:text-neutral-300">
      <summary className="cursor-pointer">{error ? 'Why it failed' : `${failures.length} ${failures.length === 1 ? 'computer' : 'computers'} could not answer`}</summary>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 [overflow-wrap:anywhere]">{failures.map(failure => <li key={failure}>{failure}</li>)}</ul>
    </details>}
    {accounts.length > 0 && <p className="text-sm text-neutral-700 [overflow-wrap:anywhere] dark:text-neutral-300">
      <span className="font-medium text-neutral-800 dark:text-neutral-200">Signed in: </span>
      {accounts.map(([email, names], index) => <span key={email}>{index ? '; ' : ''}{email} <span className="text-neutral-500 dark:text-neutral-400">({names.join(', ')})</span></span>)}
    </p>}
    {devices.length > 0 && <div className="overflow-hidden rounded-xl border border-neutral-200 bg-white dark:border-neutral-700 dark:bg-neutral-900">
      <div aria-hidden="true" className="hidden grid-cols-[auto_minmax(0,1.6fr)_repeat(4,minmax(3.5rem,auto))_auto] gap-x-3 border-b border-neutral-200 bg-neutral-50 px-3 py-2 text-xs font-semibold text-neutral-600 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-300 sm:grid">
        <span className="w-2" /><span>Device</span><span className="text-right">Tasks</span><span className="text-right">CPU</span><span className="text-right">Mem</span><span className="text-right">Disk free</span><span className="w-4" />
      </div>
      <ul aria-label="Devices">{devices.map(device => <DeviceRow key={device.device_id} device={device} />)}</ul>
    </div>}
    {employees.length > 0 && <section aria-labelledby="fleet-employees-heading" className="space-y-1.5">
      <h3 id="fleet-employees-heading" className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">
        Employees <span className="font-normal text-neutral-500 dark:text-neutral-400">· past 7 days</span>
      </h3>
      <div className="overflow-hidden rounded-xl border border-neutral-200 bg-white dark:border-neutral-700 dark:bg-neutral-900">
        <table className="w-full text-sm">
          <thead className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-300">
            <tr>
              <th scope="col" className="px-3 py-2 text-left">Employee</th>
              <th scope="col" className="px-3 py-2 text-right" title="Tasks completed, not cancelled">Completed</th>
              <th scope="col" className="hidden px-3 py-2 text-right sm:table-cell" title="Tasks updated in the past 7 days">Worked</th>
              <th scope="col" className="px-3 py-2 text-right" title="Estimated model spend on the tasks worked">Cost</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
            {employees.map(employee => <tr key={`${employee.deviceName}:${employee.employee_id}`}>
              <td className="max-w-0 px-3 py-2">
                <span className="block truncate font-medium text-neutral-900 dark:text-neutral-100">{employee.name}</span>
                <span className="block truncate text-xs text-neutral-500 dark:text-neutral-400">{employee.deviceName}</span>
              </td>
              <td className="px-3 py-2 text-right tabular-nums font-semibold">{employee.completed}</td>
              <td className="hidden px-3 py-2 text-right tabular-nums text-neutral-700 dark:text-neutral-300 sm:table-cell">{employee.worked}</td>
              <td className="px-3 py-2 text-right tabular-nums text-neutral-700 dark:text-neutral-300"
                title={employee.cost_partial ? 'Some tasks used models without a known price; shown cost is a lower bound.' : undefined}>
                {usd(employee.cost_usd, employee.cost_partial)}
              </td>
            </tr>)}
          </tbody>
          {employees.length > 1 && <tfoot className="border-t border-neutral-200 text-neutral-800 dark:border-neutral-700 dark:text-neutral-200">
            <tr>
              <th scope="row" className="px-3 py-2 text-left font-semibold">Total</th>
              <td className="px-3 py-2 text-right tabular-nums font-semibold">{employeeTotals.completed}</td>
              <td className="hidden px-3 py-2 text-right tabular-nums sm:table-cell">{employeeTotals.worked}</td>
              <td className="px-3 py-2 text-right tabular-nums font-semibold">{usd(employeeTotals.cost, employeeTotals.partial)}</td>
            </tr>
          </tfoot>}
        </table>
      </div>
      <p className="text-xs text-neutral-500 dark:text-neutral-400">Cost is the estimated model spend on tasks updated in the window.</p>
    </section>}
  </div>;
}

/** Tasks page control that opens the Performance dialog: model evaluation and device health. */
export function FleetHealthButton({ deviceId }: { deviceId?: string }) {
  const [open, setOpen] = useState(false);
  const fleet = useFleetHealth(deviceId, open);
  const [tab, setTab] = useState<'evaluation' | 'health'>('evaluation');
  return <>
    <button type="button" onClick={() => setOpen(true)} aria-label="Performance" title="Performance" aria-haspopup="dialog"
      className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-700 shadow-sm hover:bg-neutral-50 sm:h-10 sm:w-10">
      <Activity className="h-4 w-4" aria-hidden="true" />
    </button>
    <Dialog isOpen={open} onClose={() => setOpen(false)} title="Performance" maxWidth="3xl">
      <DialogTabs label="Performance views" value={tab} onChange={value => setTab(value as typeof tab)}
        items={[{ id: 'evaluation', label: 'Evaluation' }, { id: 'health', label: 'Health' }]}>
        {tab === 'health' ? <FleetHealthPanel {...fleet} />
          : fleet.snapshot ? <FleetBenchmarks devices={fleet.snapshot.devices} />
          : <p role="status" className="text-sm text-neutral-600 dark:text-neutral-400">
              {fleet.loading ? 'Collecting evaluation counters from every computer… this can take up to a minute.' : fleet.error ?? 'No data yet.'}
            </p>}
      </DialogTabs>
    </Dialog>
  </>;
}
