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
    workspaceId: 'demo-workspace',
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
          workspaceId: params.workspaceId,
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
        workspaceId: input.workspaceId,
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
    expect(configFor(sessionId).participantEmails).toBeUndefined();
    expect(configFor(sessionId).taskId).toBeUndefined();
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
          workspaceId: input.workspaceId,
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
