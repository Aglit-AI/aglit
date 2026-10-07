/** @jest-environment node */
import { container } from 'tsyringe';
import { getFollowUpDispatcher } from './follow-up-dispatch-runtime';
import { readSessionConfig } from './chat-history-service';
import { clearCompletedSessionTerminalState } from './session-lifecycle-state-service';
import {
  invokeSession,
  isCurrentManagedGenerationProcess,
  wasSessionUserCancelled,
} from './chat-orchestrator-service';

jest.mock('tsyringe', () => ({ container: { resolve: jest.fn() } }));
jest.mock('../core/file-storage-manager', () => ({
  FileStorageManager: class {},
}));
jest.mock('./pending-user-message-service', () => ({
  PendingUserMessageService: class {},
}));
jest.mock('./chat-history-service', () => ({ readSessionConfig: jest.fn() }));
jest.mock('./session-config-utils', () => ({
  writeSessionConfigFile: jest.fn(),
}));
jest.mock('./session-lifecycle-state-service', () => ({
  clearCompletedSessionTerminalState: jest.fn(async () => true),
}));
jest.mock('../task/task-scheduler-service', () => ({
  TaskSchedulerService: class {},
}));
jest.mock('../provider/adapters/grok-adapter', () => ({
  extractLatestGrokSessionId: () => 'grok-thread',
}));
jest.mock('./chat-orchestrator-service', () => ({
  hasProviderInvocationOwnerForSession: () => false,
  wasSessionUserCancelled: jest.fn(() => false),
  extractLatestCodexSessionIdFromLog: () => 'original-thread',
  invokeSession: jest.fn(async () => true),
  isCurrentManagedGenerationProcess: jest.fn(async () => true),
}));

describe('follow-up runtime dispatch boundaries', () => {
  let storage: { taskRuntime: jest.Mock };
  let resume: jest.Mock;
  const record = (acceptedAt: number) => ({
    id: 'intent',
    session_id: 'session',
    ready: 1,
    created_at: acceptedAt,
    payload: JSON.stringify({
      agentId: 'agent',
      sessionId: 'session',
      sessionPath: '/owned/session',
      messageId: 'message',
      userInitiated: true,
    }),
  });
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(wasSessionUserCancelled).mockReturnValue(false);
    jest.mocked(isCurrentManagedGenerationProcess).mockResolvedValue(true);
    jest.mocked(readSessionConfig).mockReturnValue({});
    storage = { taskRuntime: jest.fn(async () => true) };
    resume = jest.fn(async () => null);
    jest.mocked(container.resolve).mockImplementation((token: any) => {
      if (token === 'StorageManager') return storage as any;
      if (token.name === 'PendingUserMessageService') return { hasPending: () => true } as any;
      return { resumePausedTaskRunForSession: resume } as any;
    });
  });

  it('retains the original native thread and lets canonical handling resolve provider/model', async () => {
    await getFollowUpDispatcher().dispatch(record(100));
    expect(invokeSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session',
        codexResumeSessionId: 'original-thread',
        recordUserMessage: false,
      })
    );
    expect(jest.mocked(invokeSession).mock.calls[0][0]).not.toHaveProperty('provider');
    expect(jest.mocked(invokeSession).mock.calls[0][0]).not.toHaveProperty('model');
  });

  it('rejects pre-Stop intent after flags and terminal state have been cleared by a later continuation', async () => {
    jest.mocked(readSessionConfig).mockReturnValue({
      terminalReason: null,
      stopAudit: [{ timestamp: new Date(200).toISOString() }],
    });
    await getFollowUpDispatcher().dispatch(record(100));
    expect(invokeSession).not.toHaveBeenCalled();
    expect(storage.taskRuntime).toHaveBeenCalledWith('follow-up.delete', {
      id: 'intent',
    });
    await getFollowUpDispatcher().dispatch(record(300));
    expect(invokeSession).toHaveBeenCalledTimes(1);
  });

  it('preserves a durable Stop across runtime replacement', async () => {
    jest.mocked(readSessionConfig).mockReturnValue({ terminalReason: 'stopped' });
    await getFollowUpDispatcher().dispatch(record(100));
    expect(resume).not.toHaveBeenCalled();
    expect(invokeSession).not.toHaveBeenCalled();
    expect(clearCompletedSessionTerminalState).not.toHaveBeenCalled();
  });

  it('clears the previous completed turn before launching the hidden queued continuation', async () => {
    jest.mocked(readSessionConfig).mockReturnValue({ terminalReason: 'completed' });
    await getFollowUpDispatcher().dispatch(record(100));
    expect(clearCompletedSessionTerminalState).toHaveBeenCalledWith(
      'session',
      'agent',
      '/owned/session'
    );
    expect(
      jest.mocked(clearCompletedSessionTerminalState).mock.invocationCallOrder[0]
    ).toBeLessThan(jest.mocked(invokeSession).mock.invocationCallOrder[0]);
    expect(invokeSession).toHaveBeenCalledWith(
      expect.objectContaining({
        suppressUserMessageLog: true,
        recordUserMessage: false,
      })
    );
  });

  it('does not resume a task or launch through an unpromoted runtime generation', async () => {
    jest.mocked(isCurrentManagedGenerationProcess).mockResolvedValue(false);
    await getFollowUpDispatcher().dispatch(record(100));
    expect(resume).not.toHaveBeenCalled();
    expect(invokeSession).not.toHaveBeenCalled();
    expect(storage.taskRuntime).not.toHaveBeenCalledWith('follow-up.delete', expect.anything());
    expect(clearCompletedSessionTerminalState).not.toHaveBeenCalled();
  });
});
