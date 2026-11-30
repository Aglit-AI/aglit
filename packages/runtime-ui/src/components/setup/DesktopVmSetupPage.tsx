import { useCallback, useEffect, useRef, useState } from 'react';
import { type VmComputer } from '../../../../desktop-app/api/src/services/computers/model';
import { parseComputerSetupResources, computerSetupDefaultDiskGB } from '../../../../host-setup-shared/src/contracts/customer-computer-resources';
import { Dialog } from '../Dialog';
import { getDesktopVmSetupBridge } from './customerSetupBridge';

const buttonClass = 'rounded-lg border px-4 py-2 text-sm font-medium disabled:opacity-50';
const inputClass = 'mt-1 block w-full rounded-lg border bg-transparent px-3 py-2';

async function vmControl(request: Record<string, string>): Promise<unknown> {
  const bridge = getDesktopVmSetupBridge();
  if (!bridge) throw Error('Virtual machines require the local Desktop app.');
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

  return <main className="mx-auto max-w-2xl space-y-5 p-6 text-[var(--aglit-color-text)]">
    <a className="text-sm underline" href="/">Back to Desktop</a>
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold">Virtual machines</h1>
      <button className={buttonClass} type="button" disabled={!computers || !!busy} onClick={() => setCreateOpen(true)}>Create VM</button>
    </header>
    {busy && <p role="status">{busy}</p>}
    {error && <p role="alert">{error}</p>}
    {!computers && !error && <p role="status">Loading virtual machines…</p>}
    {computers?.length === 0 && !busy && <p>No virtual machines on this Desktop yet.</p>}
    <ul className="space-y-2">
      {computers?.map(computer => {
        const status = computer.state.status;
        const canStart = status === 'not-set-up' || status === 'setting-up' || status === 'stopped';
        const canStop = status === 'running' || status === 'setting-up';
        return <li key={computer.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
          <div><h2 className="font-medium">{computer.name}</h2><p className="text-sm capitalize">{String(status).replace(/-/g, ' ')}</p></div>
          <div className="flex gap-2">
            {canStart && <button className={buttonClass} type="button" disabled={!!busy} onClick={() => void run(`Starting ${computer.name}…`, async () => {
              await vmControl({ action: 'computers-start', id: computer.id });
            })}>{status === 'setting-up' ? 'Resume setup' : 'Start'}</button>}
            {canStop && <button className={buttonClass} type="button" disabled={!!busy} onClick={() => void run(`Stopping ${computer.name}…`, async () => {
              await vmControl({ action: 'computers-stop', id: computer.id });
            })}>Stop</button>}
          </div>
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
        <label className="block">Computer name<input className={inputClass} name="name" maxLength={120} required /></label>
        <div className="grid gap-3 sm:grid-cols-3">
          <label>CPU cores<input className={inputClass} name="cpu" type="number" min={2} defaultValue={4} required /></label>
          <label>Memory (GB)<input className={inputClass} name="memory" type="number" min={4} defaultValue={8} required /></label>
          <label>Disk (GB)<input className={inputClass} name="disk" type="number" min={64} defaultValue={computerSetupDefaultDiskGB} required /></label>
        </div>
        <button className={buttonClass} type="submit">Create and start</button>
      </form>
    </Dialog>}
  </main>;
}
