import type { ActiveChatTarget } from '../types/mobileApp';

export function applyMobileWebViewRuntimeFailureRecovery({
  sourceIsRemoteSurface,
  renderedChatTargetKey,
  previousRecoveryKey,
  hasHydrated,
  markNotReady,
  notifyWebView,
  reloadWebView,
}: {
  sourceIsRemoteSurface: boolean;
  renderedChatTargetKey: string | null | undefined;
  kind: string;
  detail: unknown;
  previousRecoveryKey: string | null;
  hasHydrated: boolean;
  markNotReady: () => void;
  notifyWebView: () => void;
  reloadWebView: () => void;
}): string | null {
  // A runtime exception in an already mounted chat does not establish renderer
  // death. Reloading it destroys microphone/playback and can repeat forever.
  if (sourceIsRemoteSurface || !renderedChatTargetKey || hasHydrated) {
    return previousRecoveryKey;
  }
  const recoveryKey = renderedChatTargetKey;
  // One automatic bootstrap recovery per target, including alternating failures.
  // Explicit retry, auth repair and native renderer termination stay separate.
  if (previousRecoveryKey === recoveryKey) {
    return previousRecoveryKey;
  }
  markNotReady();
  notifyWebView();
  reloadWebView();
  return recoveryKey;
}

export const MOBILE_WEBVIEW_HYDRATION_TIMEOUT_MS = 60_000;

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
  hasEmployeeSelector,
  bridgeElapsedMs,
}: {
  hasMainDebug: unknown;
  hasEmployeeSelector?: unknown;
  bridgeElapsedMs: unknown;
}): boolean {
  return (
    hasMainDebug !== true &&
    hasEmployeeSelector !== true &&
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

/** HTTP failures for images and media must not invalidate the mounted document. */
export function isMobileWebViewDocumentHttpError(
  requestUrl: string | null | undefined,
  documentUrl: string | null | undefined
): boolean {
  return Boolean(requestUrl && documentUrl && requestUrl === documentUrl);
}
