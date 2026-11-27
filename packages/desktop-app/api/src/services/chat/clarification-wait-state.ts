import fs from 'fs';
import path from 'path';
import { replaceJsonFileDurablySync } from '@aglit-ai/runtime-api/node/approvals/native-mcp-durable-json';
import { withApprovalMutationFenceSync } from '@aglit-ai/runtime-api/node/approvals/native-mcp-approval-projection';

const kind = 'aglit-clarification-wait-v1';
const statePath = (sessionPath: string) => path.join(sessionPath, 'clarification-wait.json');

/** A restart must preserve an explicit handoff to a person, without inventing an answer. */
export function readClarificationWaitState(sessionPath: string): boolean {
  let state: unknown;
  try { state = JSON.parse(fs.readFileSync(statePath(sessionPath), 'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  const row = state as { kind?: unknown; requested?: unknown } | null;
  if (!row || row.kind !== kind || typeof row.requested !== 'boolean') {
    throw new Error('Invalid persisted clarification wait');
  }
  return row.requested;
}

export function writeClarificationWaitState(sessionPath: string, requested: boolean): void {
  const file = statePath(sessionPath);
  if (!requested && !readClarificationWaitState(sessionPath)) return;
  // Persist a cleared value rather than unlinking: both transitions must survive a crash.
  withApprovalMutationFenceSync(sessionPath, () => replaceJsonFileDurablySync(file, JSON.stringify({ kind, requested })));
}
