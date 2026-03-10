type DiscoverDevices = () => Promise<unknown[]>;

export const runDiscoverAction = async (discoverDevices: DiscoverDevices) => ({
  devices: await discoverDevices(),
});
