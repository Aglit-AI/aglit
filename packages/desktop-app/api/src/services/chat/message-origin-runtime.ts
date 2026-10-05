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
        // Signed employee requests must use their verified managed identity, which can differ
        // from the hardware hash of the VM. This value comes from the internal signer only.
        deviceId: signingDeviceId ?? getDeviceId(),
      },
      config,
      task
    );
  } catch {
    return undefined;
  }
}
