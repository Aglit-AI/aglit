import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import { writeSessionConfigFile } from '../chat/session-config-utils';
import { type InitSessionDeps, initializeAgentSession } from '../chat/session-init-service';
import { getAgentSessionPath } from '../chat/session-path-resolver';

/** Called only after the existing task ownership, workspace and email policy checks. */
export async function getOrCreateTaskIntroSession(
  input: { taskId: string; agentId: string; workspaceId: string; recipientEmail: string },
  deps: InitSessionDeps
): Promise<string> {
  const recipientEmail = input.recipientEmail.trim().toLowerCase();
  const key = crypto
    .createHash('sha256')
    .update(JSON.stringify([input.workspaceId, input.agentId, input.taskId, recipientEmail]))
    .digest('hex');
  const indexDir = path.join(deps.storageManager.userDataPath, 'task-email-intros');
  fs.mkdirSync(indexDir, { recursive: true });
  const indexPath = path.join(indexDir, `${key}.json`);
  try {
    fs.writeFileSync(indexPath, JSON.stringify({ status: 'creating', ...input, recipientEmail }), {
      flag: 'wx',
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const saved = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    if (
      saved.status === 'ready' &&
      typeof saved.sessionId === 'string' &&
      saved.agentId === input.agentId &&
      saved.workspaceId === input.workspaceId &&
      saved.taskId === input.taskId &&
      saved.recipientEmail === recipientEmail
    )
      return saved.sessionId;
    throw new Error(
      'Intro chat initialization is pending or unconfirmed. Inspect the saved intro index before recovery.'
    );
  }
  // An empty recipient inbox, not a recipient-authored message or a provider run.
  // No OAuth grant, team membership, role or authenticated user metadata is created.
  const initialized = await initializeAgentSession(
    {
      agentId: input.agentId,
      workspaceId: input.workspaceId,
      context: 'email-intro',
      userInitiated: false,
      remotelyInitiated: false,
      autoApproveTools: false,
    },
    deps
  );
  const sessionId = initialized.body.sessionId;
  if (initialized.status !== 200 || typeof sessionId !== 'string' || !sessionId) {
    throw new Error('The recipient intro chat could not be initialized. No email was sent.');
  }
  const configPath = path.join(
    getAgentSessionPath(deps.storageManager, input.agentId, sessionId),
    'session-config.json'
  );
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  if (
    config.agentId !== input.agentId ||
    config.workspaceId !== input.workspaceId ||
    config.remoteAuth?.userEmail
  ) {
    throw new Error(
      'Initialized intro chat does not have the expected empty sender-owned workspace scope.'
    );
  }
  await writeSessionConfigFile(configPath, {
    ...config,
    emailIntro: { recipientEmail, emailTaskId: input.taskId },
  });
  fs.writeFileSync(
    indexPath,
    JSON.stringify({ status: 'ready', ...input, recipientEmail, sessionId }, null, 2)
  );
  return sessionId;
}
