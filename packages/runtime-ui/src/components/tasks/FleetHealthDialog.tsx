import { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity } from 'lucide-react';
import type { P1EmployeeFleetHealthOutput } from '@aglit-ai/types';
import { isModelCostVisible } from '../../config/modelCostVisibility';
import { Dialog } from '../Dialog';
import { DialogTabs } from '../DialogTabs';
import { FleetBenchmarks } from './FleetBenchmarks';
import { OperationsHealthPanel } from './OperationsHealthPanel';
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
const toneDot: Record<Tone, string> = {
  good: 'bg-emerald-500', warn: 'bg-amber-500', bad: 'bg-red-500', idle: 'bg-neutral-300 dark:bg-neutral-600',
};

// Survives closing the dialog and leaving the Tasks page so the indicator and list show at once.
// The last answer is also kept on this browser, so reopening after a reload shows it at once while it refreshes.
type Cached = { deviceId?: string; snapshot: Snapshot; source?: string; at: number };
const STORAGE_KEY = 'aglit.performance.snapshot.v1';
let cached: Cached | undefined;
// Every computer answers with the same fleet-wide snapshot, so the last one is shown whichever computer the page is on.
function storedSnapshot(): Cached | undefined {
  if (cached) return cached;
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Cached | null;
    if (stored && Array.isArray(stored.snapshot?.devices)) return cached = stored;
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
const usd = (value?: number, partial?: boolean) => value === undefined
  ? partial ? 'Unpriced' : '–'
  : `${value.toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: value < 10 ? 2 : 0 })}${partial ? '+' : ''}`;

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
export async function readFleet(deviceId: string | undefined, signal: AbortSignal) {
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
  const own = storedSnapshot();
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

type EmployeeEntry = NonNullable<Device['employees']>[number] & { device: Device };

const cell = 'px-2 py-2 text-right tabular-nums';
const head = 'px-2 py-2 text-right font-semibold';

/** Health tab: one row per employee with its computer's load. Columns past Active hide on phones except Disk. */
function FleetHealthPanel({ snapshot, loading, error }: ReturnType<typeof useFleetHealth>) {
  const showCost = isModelCostVisible();
  const employees = useMemo((): EmployeeEntry[] => (snapshot?.devices ?? []).flatMap(device =>
    (device.employees ?? []).map(employee => ({ ...employee, device })))
    .sort((left, right) => (right.running ?? 0) - (left.running ?? 0) || right.completed - left.completed ||
      left.name.localeCompare(right.name)), [snapshot]);
  if (!employees.length) return <p role="status" className="text-sm text-neutral-600 dark:text-neutral-400">
    {loading ? 'Checking employees…' : error ?? 'No computer has reported its employees yet.'}</p>;
  return <div className="min-w-0 overflow-hidden rounded-xl border border-neutral-200 bg-white dark:border-neutral-700 dark:bg-neutral-900">
    <table className="w-full table-fixed text-sm text-neutral-900 dark:text-neutral-100">
      <thead className="border-b border-neutral-200 bg-neutral-50 text-xs text-neutral-600 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-300">
        <tr>
          <th scope="col" className="w-[40%] px-3 py-2 text-left font-semibold sm:w-[28%]">Employee</th>
          <th scope="col" className={head} title="Tasks running now">Active</th>
          <th scope="col" className={`${head} hidden sm:table-cell`} title="Tasks waiting to run">Queued</th>
          <th scope="col" className={`${head} hidden sm:table-cell`} title="Tasks completed in the past 7 days">Done 7d</th>
          <th scope="col" className={head} title="Computer CPU use">CPU</th>
          <th scope="col" className={`${head} hidden sm:table-cell`} title="Computer memory in use">Memory</th>
          <th scope="col" className={head} title="Free disk on the computer">Disk</th>
          {showCost ? <th scope="col" className={`${head} hidden sm:table-cell`} title="Estimated model spend, past 7 days">Cost 7d</th> : null}
        </tr>
      </thead>
      <tbody>{employees.map(employee => {
        const { device } = employee, metrics = device.metrics;
        const issues = device.issues.map(issue => issueLabels[issue]).join(', ');
        return <tr key={`${device.device_id}:${employee.employee_id}`} className="border-b border-neutral-100 last:border-b-0 dark:border-neutral-800">
          <td className="px-3 py-2">
            <span className="flex min-w-0 items-center gap-2">
              <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${toneDot[deviceTone(device)]}`} />
              <span className="min-w-0">
                <span className="block truncate font-medium">{employee.name}</span>
                <span className="block truncate text-xs text-neutral-600 dark:text-neutral-400" title={issues || undefined}>
                  {device.name}{issues && <span className="text-amber-700 dark:text-amber-400"> · {issues}</span>}
                </span>
              </span>
            </span>
          </td>
          <td className={`${cell} ${employee.running ? 'font-semibold' : 'text-neutral-500'}`}>{employee.running ?? '–'}</td>
          <td className={`${cell} hidden text-neutral-700 dark:text-neutral-300 sm:table-cell`}>{employee.queued ?? '–'}</td>
          <td className={`${cell} hidden sm:table-cell`}>{employee.completed}</td>
          <td className={cell}>{metrics?.cpu_percent === undefined ? '–' : `${Math.round(metrics.cpu_percent)}%`}</td>
          <td className={`${cell} hidden sm:table-cell`}>{percent(metrics?.memory_used_bytes, metrics?.memory_total_bytes)}</td>
          <td className={`${cell} ${device.issues.includes('low_disk') ? 'font-semibold text-amber-700 dark:text-amber-400' : ''}`}>{gigabytes(device.free_disk_bytes)}</td>
          {showCost ? <td className={`${cell} hidden text-neutral-700 dark:text-neutral-300 sm:table-cell`}
            title={employee.cost_partial ? 'Some models have no known price; this is a lower bound.' : undefined}>{usd(employee.cost_usd, employee.cost_partial)}</td> : null}
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

/** Tasks page control that opens the Performance dialog: model evaluation and device health. */
export function FleetHealthButton({ deviceId }: { deviceId?: string }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'evaluation' | 'health' | 'opex'>('evaluation');
  const fleet = useFleetHealth(deviceId, open && tab !== 'opex');
  return <>
    <button type="button" onClick={() => setOpen(true)} aria-label="Performance" title="Performance" aria-haspopup="dialog"
      className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-700 shadow-sm hover:bg-neutral-50 sm:h-10 sm:w-10">
      <Activity className="h-4 w-4" aria-hidden="true" />
    </button>
    <Dialog isOpen={open} onClose={() => setOpen(false)} title="Performance" maxWidth={tab === 'evaluation' ? '6xl' : '3xl'}>
      <DialogTabs label="Performance views" value={tab} onChange={value => setTab(value as typeof tab)}
        items={[{ id: 'evaluation', label: 'Evaluation' }, { id: 'health', label: 'Health' }, { id: 'opex', label: 'System' }]}>
        {tab === 'opex' ? (open ? <OperationsHealthPanel key={deviceId} deviceId={deviceId} /> : null)
          : tab === 'health' ? <FleetHealthPanel {...fleet} />
          : fleet.snapshot ? <FleetBenchmarks devices={fleet.snapshot.devices} />
          : <p role="status" className="text-sm text-neutral-600 dark:text-neutral-400">
              {fleet.loading ? 'Collecting evaluation counters from every computer… this can take up to a minute.' : fleet.error ?? 'No data yet.'}
            </p>}
      </DialogTabs>
    </Dialog>
  </>;
}
