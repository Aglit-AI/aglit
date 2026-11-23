import { getRemoteUserEmail } from '../../../config/api-auth-storage';

import { hasVisibleTerminalText } from './terminalTextUtils';

// Text a terminal card already fetched and decrypted for this viewer. Opening the
// terminal renders it at once instead of a blank pane while the PTY stream (or its
// replay) makes a device round trip; ended PTYs never send one. In memory only,
// scoped to the signed-in account, so it grants nothing the card had not shown.
const MAX_ENTRIES = 64;
const snapshots = new Map<string, string>();

const snapshotKey = (sessionId?: string | null, streamId?: string | null): string | null => {
  const session = sessionId?.trim();
  const stream = streamId?.trim();
  if (!session || !stream) return null;
  return JSON.stringify([getRemoteUserEmail()?.trim().toLowerCase() ?? '', session, stream]);
};

export function rememberTerminalSnapshot(
  sessionId: string | null | undefined,
  streamId: string | null | undefined,
  content: string | null | undefined
): void {
  const key = snapshotKey(sessionId, streamId);
  if (!key || typeof content !== 'string' || !hasVisibleTerminalText(content)) return;
  snapshots.delete(key);
  snapshots.set(key, content);
  while (snapshots.size > MAX_ENTRIES) {
    const oldest = snapshots.keys().next().value;
    if (oldest === undefined) break;
    snapshots.delete(oldest);
  }
}

export function readTerminalSnapshot(
  sessionId: string | null | undefined,
  streamId: string | null | undefined
): string | null {
  const key = snapshotKey(sessionId, streamId);
  return key ? snapshots.get(key) ?? null : null;
}
