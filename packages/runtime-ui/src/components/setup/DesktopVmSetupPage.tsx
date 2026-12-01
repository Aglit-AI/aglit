import { useCallback, useEffect, useRef, useState } from 'react';
import { type VmComputer } from '../../../../desktop-app/api/src/services/computers/model';
import { parseComputerSetupResources, computerSetupDefaultDiskGB } from '../../../../host-setup-shared/src/contracts/customer-computer-resources';
import { Dialog } from '../Dialog';
import { getDesktopVmSetupBridge } from './customerSetupBridge';

const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--aglit-color-focus)]';
const primaryButton = `inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--aglit-color-primary)] px-4 py-2 text-sm font-semibold text-[var(--aglit-color-on-primary)] shadow-sm transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;
const secondaryButton = `inline-flex items-center justify-center gap-2 rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] px-3.5 py-2 text-sm font-medium text-[var(--aglit-color-text)] transition hover:border-[var(--aglit-color-secondary)] disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;
const inputClass = `mt-1.5 block w-full rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] px-3 py-2 text-sm text-[var(--aglit-color-text)] ${focusRing}`;
const labelClass = 'block text-sm font-medium text-[var(--aglit-color-text)]';

type VmStatus = VmComputer['state']['status'];
const statusTone: Record<VmStatus, { label: string; color: string; pulse?: boolean }> = {
  'not-set-up': { label: 'Not set up', color: 'var(--aglit-color-secondary)' },
  'setting-up': { label: 'Setting up', color: 'var(--aglit-color-warning)', pulse: true },
  starting: { label: 'Starting', color: 'var(--aglit-color-info)', pulse: true },
  running: { label: 'Running', color: 'var(--aglit-color-success)' },
  stopping: { label: 'Stopping', color: 'var(--aglit-color-info)', pulse: true },
  stopped: { label: 'Stopped', color: 'var(--aglit-color-secondary)' },
  failed: { label: 'Needs attention', color: 'var(--aglit-color-danger)' },
};

function StatusPill({ status }: { status: VmStatus }) {
  const tone = statusTone[status] ?? { label: String(status), color: 'var(--aglit-color-secondary)' };
  return <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--aglit-color-border)] px-2.5 py-0.5 text-xs font-medium text-[var(--aglit-color-text)]">
    <span aria-hidden className={`h-2 w-2 rounded-full ${tone.pulse ? 'animate-pulse' : ''}`} style={{ background: tone.color }} />
    {tone.label}
  </span>;
}

function ComputerIcon() {
  return <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
    <rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" />
  </svg>;
}

function Spinner() {
  return <span aria-hidden className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />;
}

function resourceSummary(computer: VmComputer): string[] {
  const resources = computer.resources as { cpuCount?: number; memoryMiB?: number; diskGB?: number } | undefined;
  const parts: string[] = [];
  const platformLabel: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };
  if (computer.platform) parts.push(platformLabel[String(computer.platform)] ?? String(computer.platform));
  if (resources?.cpuCount) parts.push(`${resources.cpuCount} cores`);
  if (resources?.memoryMiB) parts.push(`${Math.round(resources.memoryMiB / 1024)} GB memory`);
  if (resources?.diskGB) parts.push(`${resources.diskGB} GB disk`);
  return parts;
}

const DESKTOP_VM_SETUP_PATH = '/setup/local-employee';

async function vmControl(request: Record<string, string>): Promise<unknown> {
  const bridge = getDesktopVmSetupBridge();
  if (!bridge) throw Error('Virtual machines require the local Desktop app.');
  // The main process admits VM controls only from the setup route. In-app
  // navigation can show this page from another path, so commit the route
  // first; the main-process sender and path checks remain unchanged.
  if (window.location.pathname !== DESKTOP_VM_SETUP_PATH) {
    window.history.replaceState(window.history.state, '', DESKTOP_VM_SETUP_PATH);
    await new Promise(resolve => window.setTimeout(resolve, 50));
  }
  const result = await bridge.control(request);
  if (result && typeof result === 'object' && 'ok' in result && result.ok === false)
    throw Error('reason' in result ? String(result.reason) : 'The VM operation failed.');
  return result;
}

export function DesktopVmSetupPage() {
  const [computers, setComputers] = useState<VmComputer[] | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const active = useRef(false);
  const refresh = useCallback(async () => {
    const result = await vmControl({ action: 'computers-list' });
    if (!result || typeof result !== 'object' || !('computers' in result) || !Array.isArray(result.computers))
      throw Error('The Desktop VM list is unavailable.');
    setComputers(result.computers);
  }, []);

  useEffect(() => {
    void refresh().catch(problem => setError(problem instanceof Error ? problem.message : String(problem)));
  }, [refresh]);

  // Setup and start continue in the main process after the click returns, so
  // keep the list current while any VM is between states.
  const transitional = computers?.some(computer => ['setting-up', 'starting', 'stopping'].includes(computer.state.status)) ?? false;
  useEffect(() => {
    if (!transitional) return;
    const timer = window.setInterval(() => {
      if (!active.current) void refresh().catch(() => undefined);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [transitional, refresh]);

  async function run(label: string, action: () => Promise<void>) {
    if (active.current) return;
    active.current = true;
    setBusy(label);
    setError('');
    try {
      await action();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      await refresh().catch(problem => setError(previous => previous || String(problem)));
      active.current = false;
      setBusy('');
    }
  }

  return <div className="min-h-full w-full bg-[var(--aglit-color-canvas,var(--aglit-color-surface))] text-[var(--aglit-color-text)]">
  <main className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6 sm:px-8 sm:py-10">
    <a className={`inline-flex items-center gap-1 rounded text-sm text-[var(--aglit-color-secondary)] hover:text-[var(--aglit-color-text)] ${focusRing}`} href="/">
      <span aria-hidden>←</span> Back to Desktop
    </a>
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0 space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Virtual machines</h1>
        <p className="text-sm text-[var(--aglit-color-secondary)]">Run AI employees in isolated computers on this Mac or PC.</p>
      </div>
      <button className={primaryButton} type="button" disabled={!computers || !!busy} onClick={() => setCreateOpen(true)}>
        <span aria-hidden className="text-base leading-none">+</span> Create VM
      </button>
    </header>
    {busy && <div role="status" className="flex items-center gap-3 rounded-xl border border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] px-4 py-3 text-sm text-[var(--aglit-color-text)]">
      <Spinner />{busy}
    </div>}
    {error && <div role="alert" className="rounded-xl border px-4 py-3 text-sm text-[var(--aglit-color-text)]" style={{ borderColor: 'var(--aglit-color-danger)', background: 'color-mix(in srgb, var(--aglit-color-danger) 10%, transparent)' }}>
      <p className="font-medium" style={{ color: 'var(--aglit-color-danger)' }}>Something went wrong</p>
      <p className="mt-0.5 break-words">{error}</p>
    </div>}
    {!computers && !error && <div role="status" className="flex items-center gap-3 text-sm text-[var(--aglit-color-secondary)]"><Spinner />Loading virtual machines…</div>}
    {computers?.length === 0 && !busy && <section className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] px-6 py-12 text-center">
      <span className="flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--aglit-color-border)] text-[var(--aglit-color-secondary)]"><ComputerIcon /></span>
      <h2 className="text-base font-semibold">No virtual machines yet</h2>
      <p className="max-w-sm text-sm text-[var(--aglit-color-secondary)]">Create one to give an AI employee its own computer. Setup downloads the system image and installs Aglit automatically.</p>
      <button className={primaryButton} type="button" onClick={() => setCreateOpen(true)}>Create your first VM</button>
    </section>}
    <ul className="space-y-3">
      {computers?.map(computer => {
        const status = computer.state.status;
        const canStart = status === 'not-set-up' || status === 'setting-up' || status === 'stopped';
        const canStop = status === 'running' || status === 'setting-up';
        const reason = computer.state.status === 'failed' ? computer.state.reason : '';
        const details = resourceSummary(computer);
        return <li key={computer.id} className="rounded-2xl border border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] p-4 shadow-sm sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--aglit-color-border)] text-[var(--aglit-color-secondary)]"><ComputerIcon /></span>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2"><h2 className="truncate text-base font-semibold">{computer.name}</h2><StatusPill status={status} /></div>
              {details.length > 0 && <p className="text-xs text-[var(--aglit-color-secondary)]">{details.join(' · ')}</p>}
            </div>
          </div>
          <div className="flex shrink-0 gap-2">
            {canStart && <button className={status === 'setting-up' ? primaryButton : secondaryButton} type="button" disabled={!!busy} onClick={() => void run(`Starting ${computer.name}…`, async () => {
              await vmControl({ action: 'computers-start', id: computer.id });
            })}>{status === 'setting-up' ? 'Resume setup' : 'Start'}</button>}
            {canStop && <button className={secondaryButton} type="button" disabled={!!busy} onClick={() => void run(`Stopping ${computer.name}…`, async () => {
              await vmControl({ action: 'computers-stop', id: computer.id });
            })}>Stop</button>}
          </div>
          </div>
          {reason && <p className="mt-3 rounded-lg px-3 py-2 text-sm" style={{ color: 'var(--aglit-color-danger)', background: 'color-mix(in srgb, var(--aglit-color-danger) 8%, transparent)' }}>{reason}</p>}
        </li>;
      })}
    </ul>
    {createOpen && <Dialog isOpen onClose={() => setCreateOpen(false)} maxWidth="md" title="Create a virtual machine">
      <form className="space-y-4" onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const name = String(form.get('name') ?? '');
        setCreateOpen(false);
        void run(`Preparing and starting ${name}…`, async () => {
          const resources = parseComputerSetupResources({ cpuCount: Number(form.get('cpu')), memoryMiB: Number(form.get('memory')) * 1024, diskGB: Number(form.get('disk')) });
          const result = await vmControl({ action: 'computers-add', name, resources: JSON.stringify(resources) });
          if (!result || typeof result !== 'object' || !('id' in result) || typeof result.id !== 'string')
            throw Error('Desktop could not confirm the new VM. Check the list before retrying.');
          await vmControl({ action: 'computers-start', id: result.id });
        });
      }}>
        <label className={labelClass}>Computer name<input className={inputClass} name="name" maxLength={120} placeholder="e.g. Research Mac" required /></label>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className={labelClass}>CPU cores<input className={inputClass} name="cpu" type="number" min={2} defaultValue={4} required /></label>
          <label className={labelClass}>Memory (GB)<input className={inputClass} name="memory" type="number" min={4} defaultValue={8} required /></label>
          <label className={labelClass}>Disk (GB)<input className={inputClass} name="disk" type="number" min={64} defaultValue={computerSetupDefaultDiskGB} required /></label>
        </div>
        <p className="text-xs text-[var(--aglit-color-secondary)]">Disk can grow later but can't shrink. The first setup downloads the system image.</p>
        <div className="flex justify-end gap-2 pt-1">
          <button className={secondaryButton} type="button" onClick={() => setCreateOpen(false)}>Cancel</button>
          <button className={primaryButton} type="submit">Create and start</button>
        </div>
      </form>
    </Dialog>}
  </main>
  </div>;
}
