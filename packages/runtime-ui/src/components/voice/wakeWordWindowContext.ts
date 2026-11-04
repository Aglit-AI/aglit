type WindowRole = string | undefined;

export type WakeWordWindowContext = {
  isDesktop: boolean;
  isOverlayWindow: boolean;
  role: WindowRole;
};

export const resolveWakeWordWindowContext = (
  target: Partial<Window & { __AGLIT_WINDOW_ROLE__?: WindowRole }> | undefined
): WakeWordWindowContext => {
  const role = target?.__AGLIT_WINDOW_ROLE__;
  const hasElectronApi = Boolean((target as { electronAPI?: unknown } | undefined)?.electronAPI);
  const isOverlayWindow = false;
  const isDesktop = !isOverlayWindow && (role === 'main' || hasElectronApi);
  return {
    isDesktop,
    isOverlayWindow,
    role,
  };
};
