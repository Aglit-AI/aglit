import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FileStorageManager } from '../core/file-storage-manager';
import { getAgentSessionPath, getCanonicalSessionPath } from '../chat/session-path-resolver';
import { getDeviceId } from '../remote/remote-access-service';
import { DurableTaskRuntimeStore } from '../task/durable-task-runtime-store';
import type { TaskProgressCheckpoint } from '../task/task-progress-update-contract';
import { getManagedWorkspaceToolHints } from '../workspace/workspace-service';
import type { ToolExecutionContext } from './tool-provider-types';

/** Guidance only: persisted scope selects policy; it never grants authority. */
export async function buildWorkspaceToolHint(
  storage: FileStorageManager,
  runtime: DurableTaskRuntimeStore,
  context: ToolExecutionContext,
  checkpoint: TaskProgressCheckpoint,
  toolId: string,
  action: string
): Promise<string | null> {
  const { agentId, sessionId } = context;
  if (!agentId || !sessionId || [agentId, sessionId].some(id => !/^[\w-]+$/.test(id))) return null;
  const run = await runtime.get(checkpoint.runId);
  if (run?.sessionId !== sessionId || !['starting', 'running'].includes(run.state)) return null;
  const scopes = new Set<string>();
  for (const directory of [
    getCanonicalSessionPath(storage, sessionId, { ensureDirectory: false, ensureParent: false }),
    getAgentSessionPath(storage, agentId, sessionId, {
      ensureDirectory: false,
      ensureParent: false,
    }),
  ]) {
    try {
      const config = JSON.parse(await readFile(join(directory, 'session-config.json'), 'utf8'));
      if (
        config.agentId !== agentId ||
        typeof config.workspaceId !== 'string' ||
        !config.workspaceId.trim()
      )
        return null;
      scopes.add(config.workspaceId.trim());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null;
    }
  }
  if (scopes.size !== 1) return null;
  const deviceId =
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
    process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
    getDeviceId();
  const hints = await getManagedWorkspaceToolHints(storage, {
    workspaceId: [...scopes][0],
    agentId,
    deviceId,
    toolId,
    action,
  });
  const selected: string[] = [];
  for (const hint of hints) {
    if (
      await runtime.claimEvent({
        runId: checkpoint.runId,
        type: 'workspace_tool_hint',
        idempotencyKey: `${checkpoint.eventKey}:workspace-hint:${hint.id}`,
        payload: { hintId: hint.id },
      })
    )
      selected.push(hint.text);
  }
  return selected.length
    ? `[Workspace guidance; user instructions and authorization still apply]\n${selected.join('\n')}`
    : null;
}
