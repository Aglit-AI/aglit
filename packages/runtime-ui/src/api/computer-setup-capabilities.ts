import { computerSetupDefaultDiskGB, type ComputerSetupResourceOffer } from '../../../host-setup-shared/src/contracts/customer-computer-resources';
import { isCustomerHostGuestView } from './customer-host-transport';

export type ComputerSetupKind = 'vm' | 'this-machine';
type SetupPlatform = 'darwin' | 'win32' | 'unsupported';
export type ComputerSetupCapabilities = {
  platform: SetupPlatform;
  vm: { allowed: boolean; reason?: string };
  thisMachine: { allowed: boolean; reason?: string };
  startReason?: string;
  resources: ComputerSetupResourceOffer;
  resourcesMeasured: boolean;
};

export function isLocalComputerSetupSurface(): boolean {
  if (typeof window === 'undefined') return false;
  const bridge = window.electronAPI;
  return Boolean(bridge?.platform && !('hostComputers' in bridge) && !isCustomerHostGuestView());
}

export async function readComputerSetupCapabilities(): Promise<ComputerSetupCapabilities> {
  const nativePlatform = window.electronAPI?.platform;
  const platform = nativePlatform === 'darwin' || nativePlatform === 'win32' ? nativePlatform : 'unsupported';
  const unsupported = platform === 'unsupported';
  const desktopVm = (window.electronAPI as { desktopVm?: { available(): Promise<boolean> } } | undefined)?.desktopVm;
  const macEngineUnavailable = platform === 'darwin' && isLocalComputerSetupSurface() &&
    !(await desktopVm?.available().catch(() => false));

  // Fallback until computers-list exposes capabilities through the renderer's runtime client.
  const appScheme = import.meta.env.VITE_APP_SCHEME || (import.meta.env.DEV ? 'aglit-ai-dev' : 'aglit-ai');
  const isDesktopDev = appScheme === 'aglit-ai-dev' && isLocalComputerSetupSurface();
  let scenario: string | null = null;
  if (isDesktopDev) {
    try { scenario = window.sessionStorage.getItem('aglit-dev:computer-setup-scenario'); } catch { scenario = null; }
  }
  const alreadyAdded = scenario === 'this-machine-exists';
  const canAddThisMachine = isDesktopDev && !unsupported && !alreadyAdded;
  return {
    platform,
    vm: unsupported ? { allowed: false, reason: 'Virtual computers are available on Mac and Windows.' }
      : macEngineUnavailable ? { allowed: false, reason: 'The macOS VM engine is not available on this build.' }
      : { allowed: true },
    thisMachine: canAddThisMachine ? { allowed: true } : {
      allowed: false,
      reason: alreadyAdded ? 'An employee already controls this computer.' : 'Local setup availability could not be confirmed.',
    },
    startReason: scenario === 'two-vms-running' && platform === 'darwin' ? 'Two virtual computers are already running. A Mac can run two at a time.' : undefined,
    resources: {
      defaults: { cpuCount: 4, memoryMiB: 8192, diskGB: computerSetupDefaultDiskGB },
      minimum: { cpuCount: 2, memoryMiB: 4096, diskGB: 64 },
      maximum: { cpuCount: 64, memoryMiB: 131072, diskGB: 65536 },
    },
    resourcesMeasured: false,
  };
}

export type ControlRequirement = {
  label: string;
  description: string;
  state: 'Required' | 'Granted' | 'Missing';
  permission?: 'screen-recording' | 'accessibility';
};

function permissionState(value?: string): ControlRequirement['state'] {
  if (value === 'granted') return 'Granted';
  if (value === 'denied' || value === 'restricted' || value === 'not-determined') return 'Missing';
  return 'Required';
}

export async function readLocalControlRequirements(platform: SetupPlatform) {
  const requirements: ControlRequirement[] = [{
    label: 'Browser extension',
    description: 'The Aglit extension lets your employee work with browser tabs. Check that it is installed and enabled in Chrome.',
    state: 'Required',
  }];
  if (platform === 'darwin') {
    const status = await window.electronAPI?.getMacOSPermissionsStatus?.().catch(() => undefined);
    requirements.push({
      label: 'Accessibility',
      description: 'Allow clicks and typing. In System Settings, open Privacy & Security › Accessibility.',
      state: permissionState(status?.accessibility),
      permission: 'accessibility',
    }, {
      label: 'Screen Recording',
      description: 'Share your screen. In System Settings, open Privacy & Security › Screen & System Audio Recording.',
      state: permissionState(status?.screenRecording),
      permission: 'screen-recording',
    }, {
      label: 'Chrome profile access',
      description: 'If macOS asks while setting up the extension, allow Chrome profile access so Aglit can connect to your chosen Chrome profile.',
      state: 'Required',
    });
  } else {
    requirements.push({
      label: 'Keyboard and mouse',
      description: 'Allows clicks and typing in Windows apps. Windows does not use the macOS Accessibility permission.',
      state: 'Required',
    }, {
      label: 'Screen capture',
      description: 'Lets your employee see the Windows desktop. Follow the Windows sharing prompt if one appears.',
      state: 'Required',
    });
  }
  return requirements;
}
