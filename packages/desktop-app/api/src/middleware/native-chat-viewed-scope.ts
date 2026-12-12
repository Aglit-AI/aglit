import { existsSync } from 'node:fs';
import path from 'node:path';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { readComputerUseHistoryOwner } from '../services/provider/computer-use-history-owner';
import { readInstalledDesktopOwner } from '../services/provider/installed-desktop-owner';
import { isNativeHistoryDeliveryTarget, resolveNativeSessionHistory } from '../services/provider/codex-session-history';
import { createCodexHistoryIndexReader } from '@aglit-ai/runtime-api/provider/codex-history-index';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { canReceiveSessionAttention } from '../services/remote/notification-session-scope';

/** Called by consolidated viewer admission, never by request-selected metadata. */
export async function nativeChatViewedScope(storage: FileStorageManager, input: {
  deviceId: string; employeeId: string; sessionId: string; participantEmail: string;
  localOwnerEmail?: string;
}) {
  if (input.deviceId !== getLocalSessionDeviceId()) return null;
  const native = await resolveNativeSessionHistory(storage, input.sessionId, input.employeeId, { readOnly: true });
  if (!native || native.scope.originalDeviceId !== input.deviceId) return null;
  const delivery = isNativeHistoryDeliveryTarget(native.scope, native.binding);
  const owner = await readComputerUseHistoryOwner(storage.userDataPath, input.deviceId, input.employeeId) ??
    await readInstalledDesktopOwner(storage, input.deviceId, input.employeeId);
  const allowed = owner?.email.trim().toLowerCase() === input.participantEmail ||
    (delivery && await canReceiveSessionAttention(storage, { employeeId: input.employeeId,
      sessionId: native.scope.sourceSessionId, viewerEmail: input.participantEmail,
      localOwnerEmail: input.localOwnerEmail, recipientEmails: [] }));
  if (!allowed) return null;
  await native.scope.assertCurrent();
  return {
    // Keep existing acknowledgments on the original delivery journal. Forks and
    // device-native threads retain their own identities, never the catalogue alias.
    sessionId: delivery ? native.scope.sourceSessionId : native.binding.threadId,
    readUpdate: async () => {
      await native.scope.assertCurrent();
      if (!existsSync(path.join(native.scope.originalCodexHome, 'state_5.sqlite'))) return null;
      const reader = createCodexHistoryIndexReader();
      try {
        const result = await reader.request(native.scope.originalCodexHome, 'thread/read', {
          threadId: native.binding.threadId, includeTurns: false,
        });
        await native.scope.assertCurrent();
        if (result?.thread?.id !== native.binding.threadId) throw Error('Native chat identity changed');
        const updatedAt = result.thread.updatedAt;
        if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt) || updatedAt < 0) return null;
        return { id: `native:${native.binding.threadId}:${updatedAt}`,
          occurredAt: new Date(updatedAt * 1000).toISOString() };
      } finally { await reader.close(); }
    },
  };
}
