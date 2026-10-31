import { parseRemoteMobileComputerSelection, type MobileComputersBridge } from '../../host-setup-shared/src/contracts/mobile-computers';

export type RemoteComputerInventory = { accountId: string | null; loaded: boolean; error: string | null; devices: { deviceId: string; deviceName: string }[] };

/** Native account inventory supplies targets; selecting still uses normal remote authentication. */
export function withRemoteComputerDirectory(computers: MobileComputersBridge, accountId: string, options: {
  inventory(): RemoteComputerInventory; select(deviceId: string): void;
}): MobileComputersBridge {
  function inventory() {
    const value = options.inventory();
    if (value.accountId !== accountId) throw new Error('Sign in to load remote employees');
    if (value.error) throw new Error('Unable to load remote employees. Try again.');
    if (!value.loaded) throw new Error('Remote employees are still loading. Try again.');
    return value;
  }
  return { ...computers,
    async listRemote() { return { computers: inventory().devices.map(device => ({ id: device.deviceId, name: device.deviceName })) }; },
    async selectRemote(input) {
      const { id } = parseRemoteMobileComputerSelection(input);
      if (!inventory().devices.some(device => device.deviceId === id)) throw new Error('Remote employee is unavailable');
      options.select(id);
    },
  };
}
