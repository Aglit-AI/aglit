import { useMemo } from 'react';
import { getMobileComputersBridge, parseRemoteMobileComputerSelection, type MobileComputerPage } from '../../../../host-setup-shared/src/contracts/mobile-computers';
import { ComputerEmployeeOptions, type ComputerEmployeeSource } from './ComputerEmployeeOptions';

export function MobileComputerEmployees({ onClose }: { onClose(): void }) {
  const bridge = getMobileComputersBridge();
  const sources = useMemo<ComputerEmployeeSource[]>(() => {
    if (!bridge) return [];
    const local: ComputerEmployeeSource = {
      label: 'This Phone',
      async list(cursor) {
        const page: MobileComputerPage = await bridge.list(cursor ? { cursor } : undefined);
        if (!page || Object.keys(page).some(key => !['computers', 'nextCursor'].includes(key)) || !Array.isArray(page.computers) || page.computers.length > 100 ||
            page.computers.some(item => !item || Object.keys(item).sort().join(',') !== 'id,name' || typeof item.id !== 'string' || !/^(legacy|[a-f0-9-]{36})$/.test(item.id) || typeof item.name !== 'string' || item.name.length > 120) ||
            (page.nextCursor !== undefined && (typeof page.nextCursor !== 'string' || !/^(legacy|[a-f0-9-]{36})$/.test(page.nextCursor)))) throw new Error('Mobile employee list unavailable');
        return { ...page, computers: page.computers.map(computer => ({ ...computer, name: computer.id === 'legacy' && computer.name === 'This phone' ? 'Lucas' : computer.name })) };
      },
      select: id => bridge.select({ id }),
    };
    if (!bridge.listRemote || !bridge.selectRemote) return [local];
    const remote: ComputerEmployeeSource = {
      label: 'Other computers',
      async list() {
        const page = await bridge.listRemote!();
        if (!page || Object.keys(page).join(',') !== 'computers' || !Array.isArray(page.computers) || page.computers.length > 1000 ||
            page.computers.some(item => {
              try { parseRemoteMobileComputerSelection({ id: item.id }); } catch { return true; }
              return Object.keys(item).sort().join(',') !== 'id,name' || typeof item.name !== 'string' || item.name.length > 256;
            })) throw new Error('Remote employee list unavailable');
        return page;
      },
      select: id => bridge.selectRemote!({ id }),
    };
    return [local, remote];
  }, [bridge]);
  return <>{sources.map(source => <ComputerEmployeeOptions key={source.label} source={source} onClose={onClose} />)}</>;
}
