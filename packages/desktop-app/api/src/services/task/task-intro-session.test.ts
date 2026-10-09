import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { initializeAgentSession } from '../chat/session-init-service';
import { getOrCreateTaskIntroSession } from './task-intro-session';

jest.mock('../chat/session-init-service', () => ({ initializeAgentSession: jest.fn() }));

describe('task intro recipient inbox', () => {
  let tempRoot: string;
  let deps: any;
  const input = {
    taskId: 'email-milly-task',
    agentId: 'aglit-milly-agent',
    recipientEmail: 'allen@aglit.ai',
  };
  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-intro-inbox-test-'));
    deps = {
      storageManager: {
        userDataPath: tempRoot,
        getFullFilePath: (segments: string[]) => path.join(tempRoot, ...segments),
      },
    };
    jest.mocked(initializeAgentSession).mockImplementation(async params => {
      const sessionId = `intro-${jest.mocked(initializeAgentSession).mock.calls.length}`;
      const dir = path.join(tempRoot, 'agents', params.agentId, 'sessions', sessionId);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'session-config.json'),
        JSON.stringify({
          agentId: params.agentId,
          hiddenUntilUserMessage: true,
        })
      );
      return { status: 200, body: { sessionId } };
    });
  });
  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    jest.resetAllMocks();
  });
  const configFor = (sessionId: string) =>
    JSON.parse(
      fs.readFileSync(
        path.join(tempRoot, 'agents', input.agentId, 'sessions', sessionId, 'session-config.json'),
        'utf8'
      )
    );

  it('initializes an empty recipient inbox once and reuses it after continuation', async () => {
    const sessionId = await getOrCreateTaskIntroSession(input, deps);
    expect(await getOrCreateTaskIntroSession(input, deps)).toBe(sessionId);
    expect(initializeAgentSession).toHaveBeenCalledTimes(1);
    expect(initializeAgentSession).toHaveBeenCalledWith(
      {
        agentId: input.agentId,
        context: 'email-intro',
        userInitiated: false,
        remotelyInitiated: false,
        autoApproveTools: false,
      },
      deps
    );
    expect(configFor(sessionId)).toEqual(
      expect.objectContaining({
        emailIntro: { recipientEmail: input.recipientEmail, emailTaskId: input.taskId },
        hiddenUntilUserMessage: true,
      })
    );
    expect(configFor(sessionId).remoteAuth).toBeUndefined();
    expect(Object.keys(configFor(sessionId)).sort()).toEqual(['agentId', 'deviceId', 'emailIntro', 'hiddenUntilUserMessage']);
    expect(configFor(sessionId).participantEmails).toBeUndefined();
    expect(configFor(sessionId).taskId).toBeUndefined();
  });

  it('reuses a delivered inbox from a previous index key', async () => {
    const sessionId = await getOrCreateTaskIntroSession(input, deps);
    const dir = path.join(tempRoot, 'task-email-intros');
    const current = fs.readdirSync(dir)[0];
    const legacyKey = crypto.createHash('sha256').update(JSON.stringify([
      'previous-index-prefix', input.agentId, input.taskId, input.recipientEmail,
    ])).digest('hex');
    const legacyPath = path.join(dir, `${legacyKey}.json`);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, current), 'utf8'));
    fs.unlinkSync(path.join(dir, current));
    fs.writeFileSync(legacyPath, JSON.stringify(saved));
    expect(await getOrCreateTaskIntroSession(input, deps)).toBe(sessionId);
    expect(initializeAgentSession).toHaveBeenCalledTimes(1);
    for (const name of fs.readdirSync(dir)) {
      expect(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))).toEqual({ status: 'ready', ...input, sessionId });
    }
    expect(configFor(sessionId).emailIntro.recipientEmail).toBe(input.recipientEmail);
  });

  it('does not create an inbox when an old matching claim is unconfirmed', async () => {
    const dir = path.join(tempRoot, 'task-email-intros');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, `${'a'.repeat(64)}.json`), JSON.stringify({
      status: 'creating', ...input,
    }));
    await expect(getOrCreateTaskIntroSession(input, deps)).rejects.toThrow('pending or unconfirmed');
    expect(initializeAgentSession).not.toHaveBeenCalled();
  });

  it('rejects a saved inbox whose authenticated recipient changed', async () => {
    const sessionId = await getOrCreateTaskIntroSession(input, deps);
    const configPath = path.join(tempRoot, 'agents', input.agentId, 'sessions', sessionId, 'session-config.json');
    fs.writeFileSync(configPath, JSON.stringify({ ...configFor(sessionId), remoteAuth: { userEmail: 'other@example.com' } }));
    await expect(getOrCreateTaskIntroSession(input, deps)).rejects.toThrow('expected empty');
    expect(initializeAgentSession).toHaveBeenCalledTimes(1);
  });

  it('keeps two recipient inboxes separate', async () => {
    const allen = await getOrCreateTaskIntroSession(input, deps);
    const jeremy = await getOrCreateTaskIntroSession(
      { ...input, recipientEmail: 'allen@aglit.ai' },
      deps
    );
    expect(jeremy).not.toBe(allen);
    expect(configFor(jeremy).emailIntro.recipientEmail).toBe('allen@aglit.ai');
    expect(configFor(allen).emailIntro.recipientEmail).toBe(input.recipientEmail);
  });

  it('rejects a reused authenticated chat and retains an uncertain initialization claim', async () => {
    jest.mocked(initializeAgentSession).mockImplementationOnce(async () => {
      const dir = path.join(tempRoot, 'agents', input.agentId, 'sessions', 'unsafe-existing');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'session-config.json'),
        JSON.stringify({
          agentId: input.agentId,
          remoteAuth: { userEmail: 'other@example.com' },
        })
      );
      return { status: 200, body: { sessionId: 'unsafe-existing' } };
    });
    await expect(getOrCreateTaskIntroSession(input, deps)).rejects.toThrow('expected empty');
    await expect(getOrCreateTaskIntroSession(input, deps)).rejects.toThrow(
      'pending or unconfirmed'
    );
    expect(initializeAgentSession).toHaveBeenCalledTimes(1);
  });
});
