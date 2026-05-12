import { isRemoteAccessAuthReady } from '../config/api';
import { getRemoteRuntime } from '../config/remote-runtime';
import { hasEncryptionKey } from './requestEncryption';

const REMOTE_DESKTOP_START_READY_TIMEOUT_MS = 5000;
const REMOTE_DESKTOP_START_READY_POLL_MS = 120;

export const waitForRemoteDesktopStartReady = async (): Promise<boolean> => {
  const runtime = getRemoteRuntime();
  if (!runtime.enabled || !runtime.workspaceId) {
    return true;
  }

  const deadline = Date.now() + REMOTE_DESKTOP_START_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (isRemoteAccessAuthReady() && (await hasEncryptionKey().catch(() => false))) {
      return true;
    }
    await new Promise(resolve => window.setTimeout(resolve, REMOTE_DESKTOP_START_READY_POLL_MS));
  }

  return false;
};
