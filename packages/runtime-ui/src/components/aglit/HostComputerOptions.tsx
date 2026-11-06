import { useMemo } from 'react';
import type { CustomerHostComputersBridge } from '../../../../host-setup-shared/src/contracts/customer-host-computers';
import { ComputerEmployeeOptions, type ComputerEmployeeSource } from './ComputerEmployeeOptions';

export function HostComputerOptions({ onClose }: { onClose(): void }) {
  const bridge = (window as unknown as { electronAPI?: { hostComputers?: CustomerHostComputersBridge } }).electronAPI?.hostComputers;
  const source = useMemo<ComputerEmployeeSource | null>(() => bridge ? {
    label: 'This Computer',
    async list() { return { computers: (await bridge.list()).map(computer => ({ id: computer.id, name: computer.name, canStop: computer.controls.canStop, canDelete: computer.canDelete })) }; },
    ...(bridge.create ? { create: () => bridge.create() } : {}),
    ...(bridge.delete ? { delete: (id: string) => bridge.delete(id) } : {}),
    ...(bridge.edit ? {edit:(id:string)=>bridge.edit!(id)} : {}),
    select: id => bridge.select(id),
    stop: id => bridge.shutdown(id),
  } : null, [bridge]);
  return source ? <ComputerEmployeeOptions source={source} onClose={onClose} /> : null;
}
