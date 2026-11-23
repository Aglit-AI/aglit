import { employeeConnectionWarnings } from '../../hooks/useEmployeeConnectionWarnings';
import type { EmployeeDeviceInventoryState } from './useEmployeeDeviceInventory';
import { useEffect, useMemo, useState } from 'react';
import { resolveEmployeeDesktopPreview } from './EmployeeStreamThumbnail';
import { getMobileComputersBridge, parseMobileRemoteEmployeeSelection, type MobileComputerPage } from '../../../../host-setup-shared/src/contracts/mobile-computers';
import { ComputerEmployeeOptions, type ComputerEmployeeSource } from './ComputerEmployeeOptions';

export function MobileComputerEmployees({ onClose, includeRemote = true, inventory }: { onClose(): void; includeRemote?: boolean; inventory?: EmployeeDeviceInventoryState }) {
  const [bridge, setBridge] = useState(getMobileComputersBridge);
  useEffect(() => {
    const update = () => setBridge(getMobileComputersBridge());
    window.addEventListener('aglit-mobile-computers-changed', update); update();
    return () => window.removeEventListener('aglit-mobile-computers-changed', update);
  }, []);
  const sources = useMemo<ComputerEmployeeSource[]>(() => {
    if (!bridge) return [];
    const local: ComputerEmployeeSource = {
      label: 'This Phone',
      async list(cursor) {
        const page: MobileComputerPage = await bridge.list(cursor ? { cursor } : undefined);
        if (!page || Object.keys(page).some(key => !['computers', 'nextCursor'].includes(key)) || !Array.isArray(page.computers) || page.computers.length > 100 ||
            page.computers.some(item => !item || Object.keys(item).some(key => !['id', 'name', 'preview', 'background', 'canDelete', 'canSelect'].includes(key)) || (item.preview !== undefined && (typeof item.preview !== 'string' || item.preview.length > 32792 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(item.preview))) || (item.background !== undefined && (typeof item.background !== 'string' || !/^#[a-f0-9]{6}$/i.test(item.background))) || (item.canDelete !== undefined && typeof item.canDelete !== 'boolean') || (item.canSelect !== undefined && typeof item.canSelect !== 'boolean') || typeof item.id !== 'string' || !/^(legacy|[a-f0-9-]{36})$/.test(item.id) || typeof item.name !== 'string' || item.name.length > 120) ||
            (page.nextCursor !== undefined && (typeof page.nextCursor !== 'string' || !/^(legacy|[a-f0-9-]{36})$/.test(page.nextCursor)))) throw new Error('Mobile employee list unavailable');
        return { ...page, computers: page.computers.map(computer => ({ ...computer, name: computer.id === 'legacy' && computer.name === 'This phone' ? 'Lucas' : computer.name })) };
      },
      ...(bridge.create ? { create: () => bridge.create!() } : {}),
      ...(bridge.delete ? { delete: (id: string) => bridge.delete!({ id }) } : {}),
      select: id => bridge.select({ id }),
      ...(bridge.edit ? { edit: (id: string) => bridge.edit!({ id }) } : {}),
    };
    if (!includeRemote || !bridge.listRemote || !bridge.selectRemote) return [local];
    const remote: ComputerEmployeeSource = {
      label: 'Computers',
      grouped: true,
      async list() {
        const page = await bridge.listRemote!({ includeConnectionWarnings: true });
        if (!page || Object.keys(page).join(',') !== 'employees' || !Array.isArray(page.employees) || page.employees.length > 1000 ||
            page.employees.some(item => {
              try { parseMobileRemoteEmployeeSelection({ id: item.id }); } catch { return true; }
              return Object.keys(item).some(key => !['id', 'name', 'team', 'connectionWarning', 'lastDesktopFrameUrl', 'lastDesktopFrameUpdatedAt', 'platform'].includes(key)) || typeof item.name !== 'string' || item.name.length > 256 || (item.connectionWarning !== undefined && !['disconnected', 'pairing'].includes(item.connectionWarning)) || (item.team !== undefined && (typeof item.team !== 'string' || item.team.length > 256)) || (item.lastDesktopFrameUrl !== undefined && (typeof item.lastDesktopFrameUrl !== 'string' || item.lastDesktopFrameUrl.length > 4096)) || (item.lastDesktopFrameUpdatedAt !== undefined && (typeof item.lastDesktopFrameUpdatedAt !== 'string' || item.lastDesktopFrameUpdatedAt.length > 128)) || (item.platform !== undefined && !['mac', 'win', 'linux'].includes(item.platform));
            })) throw new Error('Remote employee list unavailable');
        return { computers: page.employees.map(employee => ({ id: employee.id, hostDeviceId: employee.id, name: employee.name, group: employee.team, connectionWarning: employee.connectionWarning && employeeConnectionWarnings[employee.connectionWarning], canDelete: Boolean(bridge.removeRemote), desktopPreview: resolveEmployeeDesktopPreview({ deviceId: employee.id, deviceName: employee.name, lastDesktopFrameUrl: employee.lastDesktopFrameUrl, lastDesktopFrameUpdatedAt: employee.lastDesktopFrameUpdatedAt }).src ?? undefined, platform: employee.platform })) };
      },
      removalKind: 'registration',
      ...(bridge.removeRemote ? { delete: (id: string) => bridge.removeRemote!({ id }) } : {}),
      select: id => bridge.selectRemote!({ id }),
      ...(bridge.editRemote ? { edit: (id: string) => bridge.editRemote!({ id }) } : {}),
    };
    return [local, remote];
  }, [bridge, includeRemote]);
  return <>{sources.map(source => <ComputerEmployeeOptions key={source.label} source={source} inventory={inventory} onClose={onClose} />)}</>;
}

export function MobileEmployeeLoginFooter({ onClose }: { onClose(): void }) {
  const [bridge, setBridge] = useState(getMobileComputersBridge);
  const [signInError, setSignInError] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  useEffect(() => {
    const update = () => setBridge(getMobileComputersBridge());
    window.addEventListener('aglit-mobile-computers-changed', update); update();
    return () => window.removeEventListener('aglit-mobile-computers-changed', update);
  }, []);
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
  const [bridge, setBridge] = useState(getMobileComputersBridge);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const update = () => setBridge(getMobileComputersBridge());
    window.addEventListener('aglit-mobile-computers-changed', update); update();
    return () => window.removeEventListener('aglit-mobile-computers-changed', update);
  }, []);
  if (!bridge) return null;
  return <div className="space-y-2">
    <button type="button" className="min-h-11 text-sm font-semibold underline" aria-expanded={open} onClick={() => setOpen(value => !value)}>Choose another computer</button>
    {open && <MobileComputerEmployees onClose={() => setOpen(false)} />}
  </div>;
}
