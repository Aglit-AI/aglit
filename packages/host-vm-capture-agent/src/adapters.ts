import type { HostVmCaptureAdapter, HostVmCaptureConfig, HostVmAdapterKind } from './types.js';
import {
  LinuxWindowDriver,
  MacOsWindowDriver,
  WindowRegionVmAdapter,
  WindowsWindowDriver,
} from './window-region.js';

const adapterForPlatform = (): HostVmAdapterKind => {
  if (process.platform === 'darwin') return 'tart';
  if (process.platform === 'win32') return 'hyperv';
  if (process.platform === 'linux') return 'qemu';
  return 'window';
};

export const createHostVmCaptureAdapter = (config: HostVmCaptureConfig): HostVmCaptureAdapter => {
  const kind = config.adapter === 'auto' ? adapterForPlatform() : config.adapter;
  const titleHint = config.windowTitle ?? config.vmName;

  if (kind === 'tart') {
    return new WindowRegionVmAdapter(
      'tart',
      config,
      new MacOsWindowDriver(['Tart', 'tart'], titleHint)
    );
  }

  if (kind === 'hyperv') {
    return new WindowRegionVmAdapter(
      'hyperv',
      config,
      new WindowsWindowDriver(titleHint ?? 'Virtual Machine Connection')
    );
  }

  if (kind === 'qemu') {
    return new WindowRegionVmAdapter('qemu', config, new LinuxWindowDriver(titleHint ?? 'QEMU'));
  }

  if (process.platform === 'darwin') {
    return new WindowRegionVmAdapter(
      'window',
      config,
      new MacOsWindowDriver(['Tart', 'tart'], titleHint)
    );
  }
  if (process.platform === 'win32') {
    return new WindowRegionVmAdapter('window', config, new WindowsWindowDriver(titleHint));
  }
  return new WindowRegionVmAdapter('window', config, new LinuxWindowDriver(titleHint));
};
