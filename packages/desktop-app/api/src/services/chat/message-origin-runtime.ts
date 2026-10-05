import fs from 'fs/promises';
import path from 'path';
import { container } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import { TaskService } from '../task/task-service';
import { getDeviceId } from '../remote/remote-access-service';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { resolveSessionPath } from './session-path-resolver';
import { buildMessageOrigin } from './message-origin';

/** Resolve only the exact caller-owned session; absence never invents an origin. */
export async function resolveMessageOrigin(
  context?: ToolExecutionContext,
  signingDeviceId?: string
) {
  if (!context?.agentId || !context.sessionId) return undefined;
  try {
    const storage = container.resolve(FileStorageManager);
    const sessionPath = resolveSessionPath(storage, {
      agentId: context.agentId,
      sessionId: context.sessionId,
    });
    const config = JSON.parse(
      await fs.readFile(path.join(sessionPath, 'session-config.json'), 'utf8')
    );
    const task =
      typeof config.taskId === 'string'
        ? await container
            .resolve(TaskService)
            .getTask(config.taskId)
            .catch(() => null)
        : null;
    return buildMessageOrigin(
      {
        agentId: context.agentId,
        sessionId: context.sessionId,
        // Prefer the verified signer, then the configured managed remote-access identity.
        // A VM hardware hash can be unregistered and produce dead source-chat links.
        deviceId:
          signingDeviceId ??
          (process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
            process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
            getDeviceId()),
      },
      config,
      task
    );
  } catch {
    return undefined;
  }
}
