import { employeeConnectionWarnings } from '../../hooks/useEmployeeConnectionWarnings';
import type { EmployeeDeviceInventoryState } from './useEmployeeDeviceInventory';
import { useEffect, useMemo, useState } from 'react';
import { resolveEmployeeDesktopPreview } from './EmployeeStreamThumbnail';
import { getMobileComputersBridge, parseMobileRemoteEmployeeSelection, type MobileComputerPage, type MobileComputersBridge, type MobileRemoteEmployee } from '../../../../host-setup-shared/src/contracts/mobile-computers';
import { ComputerEmployeeOptions, type ComputerEmployeeOption, type ComputerEmployeeSource } from './ComputerEmployeeOptions';

// The phone reinstalls its bridge (a new object) when an employee is selected. Keying the last
// lists by that object showed an empty list without thumbnails after each switch, so they are kept
// per signed-in phone instead: its This Phone employee belongs to one account.
const lastOptions = { key: undefined as string | undefined, local: undefined as ComputerEmployeeOption[] | undefined, remote: undefined as ComputerEmployeeOption[] | undefined };
const cachedOptions = (bridge: MobileComputersBridge, kind: 'local' | 'remote', value?: ComputerEmployeeOption[]) => {
  const key = bridge.initialLocalEmployee?.id ?? '';
  if (lastOptions.key !== key) Object.assign(lastOptions, { key, local: undefined, remote: undefined });
  if (value) lastOptions[kind] = value;
  return lastOptions[kind];
};

function validateLocalPage(page: MobileComputerPage) {
  if (!page || Object.keys(page).some(key => !['computers', 'nextCursor'].includes(key)) || !Array.isArray(page.computers) || page.computers.length > 100 ||
      page.computers.some(item => !item || Object.keys(item).some(key => !['id', 'name', 'preview', 'background', 'canDelete', 'canSelect'].includes(key)) || (item.preview !== undefined && (typeof item.preview !== 'string' || item.preview.length > 32792 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(item.preview))) || (item.background !== undefined && (typeof item.background !== 'string' || !/^#[a-f0-9]{6}$/i.test(item.background))) || (item.canDelete !== undefined && typeof item.canDelete !== 'boolean') || (item.canSelect !== undefined && typeof item.canSelect !== 'boolean') || typeof item.id !== 'string' || !/^(legacy|[a-f0-9-]{36})$/.test(item.id) || typeof item.name !== 'string' || item.name.length > 120) ||
      (page.nextCursor !== undefined && (typeof page.nextCursor !== 'string' || !/^(legacy|[a-f0-9-]{36})$/.test(page.nextCursor)))) throw new Error('Mobile employee list unavailable');
  return page;
}

function readRemoteEmployee(row: MobileRemoteEmployee): MobileRemoteEmployee | null {
  if (!row || typeof row !== 'object' || typeof row.name !== 'string' || !row.name.trim()) return null;
  try { parseMobileRemoteEmployeeSelection({ id: row.id }); } catch { return null; }
  return {
    id: row.id,
    name: row.name.slice(0, 256),
    team: typeof row.team === 'string' ? row.team.slice(0, 256) : undefined,
    connectionWarning: row.connectionWarning === 'disconnected' || row.connectionWarning === 'pairing' ? row.connectionWarning : undefined,
    lastDesktopFrameUrl: typeof row.lastDesktopFrameUrl === 'string' && row.lastDesktopFrameUrl.length <= 4096 ? row.lastDesktopFrameUrl : undefined,
    lastDesktopFrameUpdatedAt: typeof row.lastDesktopFrameUpdatedAt === 'string' && row.lastDesktopFrameUpdatedAt.length <= 128 ? row.lastDesktopFrameUpdatedAt : undefined,
    platform: row.platform === 'mac' || row.platform === 'win' || row.platform === 'linux' ? row.platform : undefined,
  };
}

export function useMobileEmployeeRuntime() {
  const [bridge, setBridge] = useState(getMobileComputersBridge);
  useEffect(() => {
    const update = () => setBridge(getMobileComputersBridge());
    window.addEventListener('aglit-mobile-computers-changed', update); update();
    return () => window.removeEventListener('aglit-mobile-computers-changed', update);
  }, []);
  return bridge;
}

export function MobileComputerEmployees({ onClose, includeRemote = true, showLocalManagement = true, inventory }: {
  onClose(): void; includeRemote?: boolean; showLocalManagement?: boolean; inventory?: EmployeeDeviceInventoryState;
}) {
  const bridge = useMobileEmployeeRuntime();
  const [managing, setManaging] = useState(false);
  const sources = useMemo<ComputerEmployeeSource[]>(() => {
    if (!bridge) return [];
    const initial = bridge.initialLocalEmployee;
    const local: ComputerEmployeeSource = {
      label: 'This Phone',
      single: true,
      backgroundRefresh: true,
      initialComputers: cachedOptions(bridge, 'local') ?? (initial ? [{ id: initial.id, name: initial.name }] : []),
      async list() {
        const page = validateLocalPage(await bridge.list());
        const only = page.computers.find(computer => computer.canSelect !== false) ?? page.computers[0];
        const computers = only ? [{ ...only, canDelete: false, name: only.id === 'legacy' && only.name === 'This phone' ? 'Lucas' : only.name }] : [];
        cachedOptions(bridge, 'local', computers);
        return { computers };
      },
      ...(showLocalManagement && bridge.create && !bridge.listOther ? { create: () => bridge.create!() } : {}),
      // The in-Console device transport can answer API reads, but it cannot
      // present the phone desktop. Select the saved computer by its own ID so
      // native can restore its workspace and terminal, including after restart.
      select: id => bridge.select({ id }),
      ...(showLocalManagement && bridge.edit ? { edit: (id: string) => bridge.edit!({ id }) } : {}),
    };
    const other: ComputerEmployeeSource[] = showLocalManagement && bridge.listOther ? [{
      label: 'Other phone employees',
      async list(cursor) { return validateLocalPage(await bridge.listOther!(cursor ? { cursor } : undefined)); },
      select: id => bridge.select({ id }),
      ...(bridge.create ? { create: () => bridge.create!() } : {}),
      ...(bridge.edit ? { edit: (id: string) => bridge.edit!({ id }) } : {}),
      ...(bridge.delete ? { delete: (id: string) => bridge.delete!({ id }) } : {}),
    }] : [];
    if (!includeRemote || !bridge.listRemote || !bridge.selectRemote) return [local, ...other];
    const remote: ComputerEmployeeSource = {
      label: 'Computers',
      grouped: true,
      backgroundRefresh: true,
      initialComputers: cachedOptions(bridge, 'remote'),
      async list() {
        const page = await bridge.listRemote!({ includeConnectionWarnings: true });
        if (!page || !Array.isArray(page.employees) || page.employees.length > 1000) throw new Error('Remote employee list unavailable');
        const employees = page.employees.map(readRemoteEmployee).filter(employee => employee !== null);
        if (page.employees.length && !employees.length) throw new Error('Remote employee list unavailable');
        const computers = employees.map(employee => ({ id: employee.id, hostDeviceId: employee.id, name: employee.name, group: employee.team, connectionWarning: employee.connectionWarning && employeeConnectionWarnings[employee.connectionWarning], canDelete: Boolean(bridge.removeRemote), desktopPreview: resolveEmployeeDesktopPreview({ deviceId: employee.id, deviceName: employee.name, lastDesktopFrameUrl: employee.lastDesktopFrameUrl, lastDesktopFrameUpdatedAt: employee.lastDesktopFrameUpdatedAt }).src ?? undefined, platform: employee.platform }));
        cachedOptions(bridge, 'remote', computers);
        return { computers };
      },
      removalKind: 'registration',
      ...(bridge.removeRemote ? { delete: (id: string) => bridge.removeRemote!({ id }) } : {}),
      select: id => bridge.selectRemote!({ id }),
      ...(bridge.editRemote ? { edit: (id: string) => bridge.editRemote!({ id }) } : {}),
    };
    return [local, ...other, remote];
  }, [bridge, includeRemote, showLocalManagement]);
  return <>{sources.map(source => source.label === 'Other phone employees' ? <div key={source.label}>
    <button type="button" aria-expanded={managing} className="min-h-11 px-3 text-xs underline" onClick={() => setManaging(value => !value)}>Manage phone employees</button>
    {managing && <ComputerEmployeeOptions source={source} onClose={onClose} />}
  </div> : <ComputerEmployeeOptions key={source.label} source={source} inventory={inventory} onClose={onClose} />)}</>;
}

export function MobileEmployeeLoginFooter({ onClose }: { onClose(): void }) {
  const bridge = useMobileEmployeeRuntime();
  const [signInError, setSignInError] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  async function signIn() {
    if (!bridge?.signIn || signingIn) return;
    setSigningIn(true); setSignInError('');
    try { await bridge.signIn(); onClose(); }
    catch (failure) { setSignInError(failure instanceof Error ? failure.message : 'Unable to open sign-in'); }
    finally { setSigningIn(false); }
  }
  if (!bridge?.signIn) return null;
  return <footer className="border-t border-[var(--aglit-line-soft)] px-2 pb-1.5 pt-2">
    <button type="button" disabled={signingIn} onClick={() => void signIn()} className="min-h-12 w-full rounded-xl bg-[var(--aglit-color-primary)] px-4 text-sm font-semibold text-[var(--aglit-color-on-primary)] disabled:opacity-50">Login to view other employees</button>
    {signInError && <p role="alert" className="px-3 py-2 text-xs text-[var(--aglit-color-danger)]">{signInError}</p>}
  </footer>;
}

/** Pairing must not trap the native app on a previously selected computer. */
export function MobilePairingComputerSelector() {
  return <MobileComputerEmployees includeRemote={false} showLocalManagement={false} onClose={() => {}} />;
}
