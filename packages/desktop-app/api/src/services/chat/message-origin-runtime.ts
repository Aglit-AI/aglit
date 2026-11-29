import fs from 'fs/promises';
import path from 'path';
import { container } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import { TaskService } from '../task/task-service';
import { RemoteAccessService } from '../remote/remote-access-service';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { buildMessageOrigin } from './message-origin';

/** Resolve only the exact caller-owned session; absence never invents an origin. */
export async function resolveMessageOrigin(
  context?: Pick<ToolExecutionContext, 'employeeId' | 'sessionId'>,
  signingDeviceId?: string
) {
  if (!context?.employeeId || !context.sessionId) return undefined;
  try {
    const storage = container.resolve(FileStorageManager);
    const sessionPath = resolveSessionPath(storage, {
      employeeId: context.employeeId,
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
        employeeId: context.employeeId,
        sessionId: context.sessionId,
        // Registration owns routing identity, including its persisted device ID and runtime
        // guards. Never recreate that policy from environment variables or VM hardware.
        deviceId:
          signingDeviceId ?? (await container.resolve(RemoteAccessService).getRegisteredDeviceId()),
      },
      config,
      task
    );
  } catch {
    return undefined;
  }
}
