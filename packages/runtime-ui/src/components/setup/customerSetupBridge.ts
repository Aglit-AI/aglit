// Compatibility only; native controller ownership lives outside the guest package.
export * from '../../../../host-setup-shared/src/ui/customerSetupBridge';

export function getDesktopVmSetupBridge() {
  if (typeof window === 'undefined' || window.electronAPI?.platform !== 'darwin') return null;
  const bridge = (window.electronAPI as { desktopVm?: {
    available(): Promise<boolean>;
    control(request: Record<string, string>): Promise<unknown>;
  } }).desktopVm;
  return typeof bridge?.control === 'function' && typeof bridge.available === 'function' ? bridge : null;
}
