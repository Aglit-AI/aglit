import type { ActiveChatTarget } from '../types/mobileApp';

export function applyMobileWebViewRuntimeFailureRecovery({
  sourceIsRemoteSurface,
  renderedChatTargetKey,
  kind,
  detail,
  previousRecoveryKey,
  markReady,
  notifyWebView,
  reloadWebView,
}: {
  sourceIsRemoteSurface: boolean;
  renderedChatTargetKey: string | null | undefined;
  kind: string;
  detail: unknown;
  previousRecoveryKey: string | null;
  markReady: () => void;
  notifyWebView: () => void;
  reloadWebView: () => void;
}): string | null {
  if (sourceIsRemoteSurface || !renderedChatTargetKey) {
    return previousRecoveryKey;
  }
  markReady();
  const recoveryKey = `${renderedChatTargetKey}:${kind}:${String(detail ?? '').slice(0, 160)}`;
  if (previousRecoveryKey === recoveryKey) {
    return previousRecoveryKey;
  }
  notifyWebView();
  reloadWebView();
  return recoveryKey;
}

export const MOBILE_WEBVIEW_HYDRATION_TIMEOUT_MS = 2_500;

export function buildMobileWebViewInstanceKey({
  reloadKey,
  inspectable,
}: {
  reloadKey: number;
  inspectable: boolean;
}): string {
  const normalizedReloadKey = Number.isFinite(reloadKey) ? Math.max(0, Math.trunc(reloadKey)) : 0;
  return `mobile-auth-webview-${inspectable ? 'inspectable' : 'production'}-${normalizedReloadKey}`;
}

export function shouldRecoverMobileWebViewHydration({
  hasMainDebug,
  bridgeElapsedMs,
}: {
  hasMainDebug: unknown;
  bridgeElapsedMs: unknown;
}): boolean {
  return (
    hasMainDebug !== true &&
    Number.isFinite(Number(bridgeElapsedMs)) &&
    Number(bridgeElapsedMs) >= MOBILE_WEBVIEW_HYDRATION_TIMEOUT_MS
  );
}

// Recovery resumes the latest in-WebView route, including an intentional New Chat.
// Only a new external launch may replay a notification/deep-link target.
export function resolveMobileWebViewReloadTarget({
  isRecovery,
  currentTarget,
  launchTarget,
  deviceId,
  workspaceId,
}: {
  isRecovery: boolean;
  currentTarget: ActiveChatTarget | null;
  launchTarget: ActiveChatTarget | null;
  deviceId: string;
  workspaceId: string | null | undefined;
}): ActiveChatTarget | null {
  if (!isRecovery || !currentTarget) return launchTarget;
  if (
    currentTarget?.deviceId?.trim() === deviceId.trim() &&
    (currentTarget?.workspaceId?.trim() || null) === (workspaceId?.trim() || null)
  ) {
    return currentTarget;
  }
  // Never replay an old launch in a different employee scope.
  return null;
}
