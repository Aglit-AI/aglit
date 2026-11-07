import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import { writeSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { type InitSessionDeps, initializeAgentSession } from '../chat/session-init-service';
import { getAgentSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';

/** Called only after the existing task ownership, workspace and email policy checks. */
export async function getOrCreateTaskIntroSession(
  input: { taskId: string; employeeId: string; recipientEmail: string },
  deps: InitSessionDeps
): Promise<string> {
  const recipientEmail = input.recipientEmail.trim().toLowerCase();
  const key = crypto
    .createHash('sha256')
    .update(JSON.stringify([input.employeeId, input.taskId, recipientEmail]))
    .digest('hex');
  const indexDir = path.join(deps.storageManager.userDataPath, 'task-email-intros');
  fs.mkdirSync(indexDir, { recursive: true });
  const indexPath = path.join(indexDir, `${key}.json`);
  const identity = { taskId: input.taskId, employeeId: input.employeeId, recipientEmail };
  const matchesIdentity = (saved: Record<string, unknown>) =>
    saved.employeeId === identity.employeeId && saved.taskId === identity.taskId &&
    saved.recipientEmail === identity.recipientEmail;
  const verifyReadySession = (saved: Record<string, unknown>): string => {
    const sessionId = saved.sessionId;
    if (saved.status !== 'ready' || typeof sessionId !== 'string' ||
      !/^[A-Za-z0-9_-]+$/.test(sessionId)) {
      throw new Error('Intro chat initialization is pending or unconfirmed. Inspect the saved intro index before recovery.');
    }
    const config = JSON.parse(fs.readFileSync(path.join(
      getAgentSessionPath(deps.storageManager, input.employeeId, sessionId), 'session-config.json'
    ), 'utf8'));
    if (config.employeeId !== identity.employeeId || config.remoteAuth?.userEmail ||
      config.emailIntro?.recipientEmail !== recipientEmail ||
      config.emailIntro?.emailTaskId !== identity.taskId) {
      throw new Error('Saved intro chat does not have the expected empty sender-owned scope.');
    }
    return sessionId;
  };
  // Retired workspace-keyed claims still own their delivered inbox. Inspect only
  // this purpose-specific index; never create a second inbox for an uncertain claim.
  if (!fs.existsSync(indexPath)) {
    const names = fs.readdirSync(indexDir).filter(name => /^[a-f0-9]{64}\.json$/.test(name));
    if (names.length > 1000) throw new Error('Intro index requires bounded recovery before creating another inbox.');
    const matches: Array<{ path: string; saved: Record<string, unknown> }> = [];
    for (const name of names) {
      const savedPath = path.join(indexDir, name);
      if (fs.statSync(savedPath).size > 16 * 1024) throw new Error('Intro index claim is too large for safe recovery.');
      const saved = JSON.parse(fs.readFileSync(savedPath, 'utf8'));
      if (saved && matchesIdentity(saved)) matches.push({ path: savedPath, saved });
    }
    if (matches.length > 0) {
      const sessionIds = matches.map(match => verifyReadySession(match.saved));
      if (new Set(sessionIds).size !== 1) throw new Error('Intro chat has conflicting saved claims. Inspect before recovery.');
      const ready = { status: 'ready', ...identity, sessionId: sessionIds[0] };
      try { fs.writeFileSync(indexPath, JSON.stringify(ready, null, 2), { flag: 'wx' }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      const current = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      if (!matchesIdentity(current) || verifyReadySession(current) !== sessionIds[0])
        throw new Error('Intro chat binding changed during recovery.');
      for (const match of matches) fs.writeFileSync(match.path, JSON.stringify(ready, null, 2));
      return sessionIds[0];
    }
  }
  try {
    fs.writeFileSync(indexPath, JSON.stringify({ status: 'creating', ...identity }), {
      flag: 'wx',
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const saved = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    if (
      saved.status === 'ready' &&
      typeof saved.sessionId === 'string' &&
      saved.employeeId === input.employeeId &&
      saved.taskId === input.taskId &&
      saved.recipientEmail === recipientEmail
    )
      return verifyReadySession(saved);
    throw new Error(
      'Intro chat initialization is pending or unconfirmed. Inspect the saved intro index before recovery.'
    );
  }
  // An empty recipient inbox, not a recipient-authored message or a provider run.
  // No OAuth grant, team membership, role or authenticated user metadata is created.
  const initialized = await initializeAgentSession(
    {
      employeeId: input.employeeId,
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
    getAgentSessionPath(deps.storageManager, input.employeeId, sessionId),
    'session-config.json'
  );
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  if (
    config.employeeId !== input.employeeId ||
    config.remoteAuth?.userEmail
  ) {
    throw new Error(
      'Initialized intro chat does not have the expected empty sender-owned scope.'
    );
  }
  await writeSessionConfigFile(configPath, {
    ...config,
    emailIntro: { recipientEmail, emailTaskId: input.taskId },
  });
  fs.writeFileSync(
    indexPath,
    JSON.stringify({ status: 'ready', ...identity, sessionId }, null, 2)
  );
  return sessionId;
}
