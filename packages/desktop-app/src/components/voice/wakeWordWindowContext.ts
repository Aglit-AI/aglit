type WindowRole = 'main' | 'session-overlay' | string | undefined;

export type WakeWordWindowContext = {
  isDesktop: boolean;
  isOverlayWindow: boolean;
  role: WindowRole;
};

export const resolveWakeWordWindowContext = (
  target: Partial<Window & { __AGLIT_WINDOW_ROLE__?: WindowRole }> | undefined
): WakeWordWindowContext => {
  const role = target?.__AGLIT_WINDOW_ROLE__;
  const hasOverlayApi = Boolean(
    (target as { avatarOverlayAPI?: unknown } | undefined)?.avatarOverlayAPI
  );
  const hasElectronApi = Boolean((target as { electronAPI?: unknown } | undefined)?.electronAPI);
  const isOverlayWindow = role === 'session-overlay' || hasOverlayApi;
  const isDesktop = !isOverlayWindow && (role === 'main' || hasElectronApi);
  return {
    isDesktop,
    isOverlayWindow,
    role,
  };
};
