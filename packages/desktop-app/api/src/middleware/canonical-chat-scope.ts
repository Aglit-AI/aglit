import * as fs from 'node:fs';
import path from 'node:path';

const safeId = (value: string): boolean => /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(value);
const readConfig = (directory: string): Record<string, unknown> | null => {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(directory, 'session-config.json'), 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid session scope');
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
};
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

/** Internal part of consolidated authorization, after authentication and before chat handlers.
 * Canonical history may repair a stale agent hint only within the authorized workspace.
 */
export function assertCanonicalChatScope(input: {
  userDataPath: string;
  sessionId: string;
  authorizedAgentId: string;
  authorizedWorkspaceIds: ReadonlySet<string>;
  allowWorkspaceOwnerRepair?: boolean;
}): void {
  const { userDataPath, sessionId, authorizedAgentId, authorizedWorkspaceIds } = input;
  if (!safeId(sessionId) || !safeId(authorizedAgentId)) throw new Error('Invalid session scope');
  const canonical = readConfig(path.join(userDataPath, 'sessions', sessionId));
  const canonicalOwner = text(canonical?.agentId);
  const owner = canonicalOwner || authorizedAgentId;
  if (!safeId(owner)) throw new Error('Invalid canonical session owner');
  const owned = readConfig(path.join(userDataPath, 'agents', owner, 'sessions', sessionId));
  const redirect = owner !== authorizedAgentId;
  if (redirect && !input.allowWorkspaceOwnerRepair) throw new Error('Canonical owner access denied');
  for (const config of [canonical, owned]) {
    if (!config) continue;
    const workspaceId = text(config.workspaceId);
    if ((workspaceId && !authorizedWorkspaceIds.has(workspaceId)) ||
        (redirect && !workspaceId)) throw new Error('Session workspace access denied');
  }
  // A canonical redirect requires persisted workspace evidence; a guessed owner is insufficient.
  if (redirect && !text(canonical?.workspaceId)) throw new Error('Canonical workspace scope is unavailable');
  if (text(owned?.agentId) && text(owned?.agentId) !== owner) throw new Error('Conflicting session owner');
}
