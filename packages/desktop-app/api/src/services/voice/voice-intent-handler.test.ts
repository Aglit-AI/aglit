/// <reference types="jest" />
import { VoiceIntentHandler } from './voice-intent-handler';

const executeApprovalsMock = jest.fn();

jest.mock('../tool/first-party-providers/system/tools/approvals-tool', () => ({
  ApprovalsTool: jest.fn().mockImplementation(() => ({
    execute: executeApprovalsMock,
  })),
}));

class FakeAgentManagementService {
  getAgent = jest.fn().mockResolvedValue({ name: 'Lucas', wakeWords: ['Lucas'] });
}

class FakePausedToolService {
  listPendingApprovalsForSession = jest.fn(() => [
    {
      id: 'tool-1',
      agentId: 'agent-1',
      toolName: 'Demo',
      resolvedToolId: 'Demo',
      arguments: {},
      requestedAt: new Date().toISOString(),
      status: 'pending' as const,
    },
  ]);
}

describe('VoiceIntentHandler deterministic approvals', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    executeApprovalsMock.mockReset();
  });

  it('approves for explicit approve keyword', async () => {
    const agentService = new FakeAgentManagementService();
    const pausedService = new FakePausedToolService();
    const handler = new VoiceIntentHandler(agentService as any, pausedService as any, {} as any);

    executeApprovalsMock.mockResolvedValue({
      isError: false,
      content: [{ type: 'text', text: 'Approved tool: Demo' }],
    });

    const result = await handler.classifyIntent('approve', 'session-1', 'agent-1', {
      execute: true,
    });

    expect(executeApprovalsMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'approve' }),
      expect.anything()
    );
    expect(result.intent).toBe('approve');
    expect(result.handled).toBe(true);
  });

  it('rejects non-approve utterances and uses utterance as rejection reason', async () => {
    const agentService = new FakeAgentManagementService();
    const pausedService = new FakePausedToolService();
    const handler = new VoiceIntentHandler(agentService as any, pausedService as any, {} as any);

    executeApprovalsMock.mockResolvedValue({
      isError: false,
      content: [{ type: 'text', text: '{"success":true,"action":"reject"}' }],
    });

    const result = await handler.classifyIntent(
      "don't do that, use the read tool instead",
      'session-1',
      'agent-1',
      { execute: true }
    );

    expect(executeApprovalsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'reject',
        reason: expect.stringContaining('use the read tool instead'),
      }),
      expect.anything()
    );
    expect(result.intent).toBe('reject');
    expect(result.handled).toBe(true);
  });

  it('rejects even when wake word is missing and approvals are pending', async () => {
    const agentService = new FakeAgentManagementService();
    const pausedService = new FakePausedToolService();
    const handler = new VoiceIntentHandler(agentService as any, pausedService as any, {} as any);

    executeApprovalsMock.mockResolvedValue({
      isError: false,
      content: [{ type: 'text', text: '{"success":true,"action":"reject"}' }],
    });

    const result = await handler.classifyIntent('hello there', 'session-1', 'agent-1', {
      execute: true,
    });

    expect(executeApprovalsMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'reject' }),
      expect.anything()
    );
    expect(result.intent).toBe('reject');
    expect(result.wakeWordDetected).toBe(false);
  });

  it('returns message when no pending approvals exist', async () => {
    const agentService = new FakeAgentManagementService();
    const pausedService = new FakePausedToolService();
    pausedService.listPendingApprovalsForSession = jest.fn(() => []);
    const handler = new VoiceIntentHandler(agentService as any, pausedService as any, {} as any);

    executeApprovalsMock.mockResolvedValue({
      isError: false,
      content: [{ type: 'text', text: 'Approved tool: Demo' }],
    });

    const result = await handler.classifyIntent('hello there', 'session-1', 'agent-1', {
      execute: true,
    });

    expect(executeApprovalsMock).not.toHaveBeenCalled();
    expect(result.intent).toBe('message');
    expect(result.handled).toBe(false);
  });
});
