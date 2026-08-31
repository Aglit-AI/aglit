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
