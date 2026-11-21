export type RemoteSecurityBridge = {
  request(action: 'get' | 'approve' | 'copy' | 'hide' | 'cancel', challengeId?: string): Promise<unknown>;
  /** Main pushes a notice when this window's challenge changes. */
  onChanged?(listener: () => void): () => void;
};

/** Both native preloads use the same window-bound, protected IPC handler.
 * A hosted web page has neither bridge and must remain unavailable. */
export function remoteSecurityBridge(): RemoteSecurityBridge | undefined {
  const native = window as unknown as {
    aglitRemoteSecurity?: RemoteSecurityBridge;
    electronAPI?: { remoteSecurity?: RemoteSecurityBridge };
  };
  if (typeof native.aglitRemoteSecurity?.request === 'function') return native.aglitRemoteSecurity;
  if (typeof native.electronAPI?.remoteSecurity?.request === 'function') return native.electronAPI.remoteSecurity;
  return undefined;
}
