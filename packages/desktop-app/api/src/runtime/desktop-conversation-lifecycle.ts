import { createSessionLifecycleService } from '@aglit-ai/runtime-api/node/conversations/session-lifecycle-state-service';
import { PathManager } from '../utils/path-manager';
export type * from '@aglit-ai/runtime-api/node/conversations/session-lifecycle-state-service';

export const {
  onSessionTerminalState,
  persistSessionTerminalState,
  clearSessionTerminalState,
  clearCompletedSessionTerminalState,
  readSessionTerminalReason,
  isSessionPersistentlyTerminal,
} = createSessionLifecycleService({
  getUserDataPath: () => PathManager.getUserDataPath(),
});
