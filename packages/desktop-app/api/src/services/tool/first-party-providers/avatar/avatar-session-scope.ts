import fs from 'node:fs';
import path from 'node:path';
import type { FileStorageManager } from '../../../core/file-storage-manager';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { resolveNativeChatPresentationScope } from '../../../provider/codex-session-history';

/** Tool calls and prompt hints must read the same saved presentation, including old aliases. */
export async function resolveAvatarChatSessionId(storage: FileStorageManager, employeeId: string, sessionId: string): Promise<string> {
  const presentation = await resolveNativeChatPresentationScope(storage, employeeId, sessionId);
  const legacy = presentation.legacySessionId;
  if (legacy && legacy !== presentation.sessionId) {
    const root = resolveSessionPath(storage, { employeeId, sessionId: presentation.sessionId });
    const legacyRoot = resolveSessionPath(storage, { employeeId, sessionId: legacy });
    if (!fs.existsSync(root) || (!fs.existsSync(path.join(root, 'storybook.json')) && fs.existsSync(path.join(legacyRoot, 'storybook.json')))) return legacy;
  }
  return presentation.sessionId;
}
