import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';

export type ComposerInventory =
  | { status: 'loading' }
  | { status: 'error'; reason: string }
  | { status: 'ready'; devices: readonly RegisteredDeviceDescriptor[] };

export function composerDeviceState(
  inventory: ComposerInventory,
  selectedId: string | null,
  hostDeviceId: string | undefined,
  localDeviceId: string | null | undefined,
) {
  if (inventory.status !== 'ready') return inventory;

  const devices = inventory.devices.filter(device => device.kind === 'laptop');
  const selected = devices.find(device => device.deviceId === selectedId)
    ?? devices.find(device => device.deviceId === hostDeviceId)
    ?? devices.find(device => device.availability !== 'offline')
    ?? devices[0];
  if (!selected) return { status: 'empty' } as const;

  return { status: 'device', devices, selected, isCurrent: selected.deviceId === localDeviceId } as const;
}
