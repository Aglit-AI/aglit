/// <reference types="jest" />
import { ApprovalsTool } from '../tool/first-party-providers/system/tools/approvals-tool';
import { VoiceIntentHandler } from './voice-intent-handler';

// Minimal fakes for dependencies
class FakeAgentManagementService {
  approvePendingTool = jest.fn().mockResolvedValue({
    content: [{ type: 'text', text: 'Approved tool: Demo' }],
    isError: false,
  });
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

describe('VoiceIntentHandler fallback', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('approves via fallback when LLM classification fails', async () => {
    const agentService = new FakeAgentManagementService();
    const pausedService = new FakePausedToolService();
    const handler = new VoiceIntentHandler(agentService as any, pausedService as any, {} as any);

    // Force LLM path to throw so fallback kicks in
    jest
      .spyOn(handler as any, 'classifyWithLLMInternal')
      .mockImplementation(async () => Promise.reject(new Error('LLM timeout')));

    // Stub approvals tool to avoid hitting real services
    const approvalsSpy = jest.spyOn(ApprovalsTool.prototype, 'execute').mockResolvedValue({
      isError: false,
      content: [{ type: 'text', text: 'Approved tool: Demo' }],
    } as any);

    const result = await handler.classifyIntent('Lucas, that is approval', 'session-1', 'agent-1', {
      execute: true,
    });

    expect(approvalsSpy).toHaveBeenCalledTimes(1);
    expect(result.intent).toBe('approve');
    expect(result.handled).toBe(true);
    expect(result.spokenResponse).toContain('${action:head_nod_yes}');
  });

  it('rejects with follow-up details for clarifying text', async () => {
    const agentService = new FakeAgentManagementService();
    const pausedService = new FakePausedToolService();
    const handler = new VoiceIntentHandler(agentService as any, pausedService as any, {} as any);

    const approvalsSpy = jest.spyOn(ApprovalsTool.prototype, 'execute').mockResolvedValue({
      isError: false,
      content: [{ type: 'text', text: 'Rejected tool: Demo' }],
    } as any);

    const result = await handler.classifyIntent(
      'No, I want you to use the actual image, Lucas',
      'session-1',
      'agent-1',
      { execute: true }
    );

    expect(approvalsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'reject',
        reason: 'I want you to use the actual image',
      }),
      expect.anything()
    );
    expect(result.intent).toBe('reject');
    expect(result.followupMessage).toBe('I want you to use the actual image');
  });

  it('rejects via LLM when user suggests an alternative action', async () => {
    const agentService = new FakeAgentManagementService();
    const pausedService = new FakePausedToolService();
    const handler = new VoiceIntentHandler(agentService as any, pausedService as any, {} as any);

    jest.spyOn(handler as any, 'classifyWithLLMInternal').mockResolvedValue({
      intent: 'reject',
      confidence: 'high',
      handled: false,
      transcription: "Lucas, why don't you use the read tool",
      reason: 'use the read tool',
    });

    const approvalsSpy = jest.spyOn(ApprovalsTool.prototype, 'execute').mockResolvedValue({
      isError: false,
      content: [{ type: 'text', text: 'Rejected tool: Demo' }],
    } as any);

    const result = await handler.classifyIntent(
      "Lucas, why don't you use the read tool",
      'session-1',
      'agent-1',
      { execute: true }
    );

    expect(approvalsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'reject',
        reason: 'use the read tool',
      }),
      expect.anything()
    );
    expect(result.intent).toBe('reject');
    expect(result.followupMessage).toBe('use the read tool');
  });

  it('defaults to reject on ambiguous approvals via LLM fallback', async () => {
    const agentService = new FakeAgentManagementService();
    const pausedService = new FakePausedToolService();
    const handler = new VoiceIntentHandler(agentService as any, pausedService as any, {} as any);

    jest.spyOn(handler as any, 'classifyWithLLMInternal').mockResolvedValue({
      intent: 'message',
      confidence: 'low',
      handled: false,
      transcription: 'you',
    });

    const approvalsSpy = jest.spyOn(ApprovalsTool.prototype, 'execute').mockResolvedValue({
      isError: false,
      content: [{ type: 'text', text: 'Rejected tool: Demo' }],
    } as any);

    const result = await handler.classifyIntent('Lucas, you', 'session-1', 'agent-1', {
      execute: true,
    });

    expect(approvalsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'reject',
        reason: expect.stringContaining('Approval intent unclear'),
      }),
      expect.anything()
    );
    expect(result.intent).toBe('reject');
    expect(result.handled).toBe(true);
    expect(result.spokenResponse).toBeTruthy();
  });

  it('defaults to reject when LLM returns unclear approval intent', async () => {
    const agentService = new FakeAgentManagementService();
    const pausedService = new FakePausedToolService();
    const handler = new VoiceIntentHandler(agentService as any, pausedService as any, {} as any);

    jest.spyOn(handler as any, 'classifyWithLLMInternal').mockResolvedValue({
      intent: 'reject',
      confidence: 'high',
      handled: false,
      transcription: 'just chill, certainly',
    });

    const approvalsSpy = jest.spyOn(ApprovalsTool.prototype, 'execute').mockResolvedValue({
      isError: false,
      content: [{ type: 'text', text: 'Rejected tool: Demo' }],
    } as any);

    const result = await handler.classifyIntent(
      'Lucas, just chill, certainly',
      'session-1',
      'agent-1',
      { execute: true }
    );

    expect(approvalsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'reject',
        reason: expect.stringContaining('Approval intent unclear'),
      }),
      expect.anything()
    );
    expect(result.intent).toBe('reject');
  });

  it('bypasses wake word for exact approve', async () => {
    const agentService = new FakeAgentManagementService();
    const pausedService = new FakePausedToolService();
    const handler = new VoiceIntentHandler(agentService as any, pausedService as any, {} as any);

    const approvalsSpy = jest.spyOn(ApprovalsTool.prototype, 'execute').mockResolvedValue({
      isError: false,
      content: [{ type: 'text', text: 'Approved tool: Demo' }],
    } as any);

    const result = await handler.classifyIntent('approve', 'session-1', 'agent-1', {
      execute: true,
    });

    expect(approvalsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'approve',
      }),
      expect.anything()
    );
    expect(result.intent).toBe('approve');
  });

  it('bypasses wake word for exact reject phrase', async () => {
    const agentService = new FakeAgentManagementService();
    const pausedService = new FakePausedToolService();
    const handler = new VoiceIntentHandler(agentService as any, pausedService as any, {} as any);

    const approvalsSpy = jest.spyOn(ApprovalsTool.prototype, 'execute').mockResolvedValue({
      isError: false,
      content: [{ type: 'text', text: 'Rejected tool: Demo' }],
    } as any);

    const result = await handler.classifyIntent('do not approve', 'session-1', 'agent-1', {
      execute: true,
    });

    expect(approvalsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'reject',
      }),
      expect.anything()
    );
    expect(result.intent).toBe('reject');
  });

  it('approves without wake word for explicit yes', async () => {
    const agentService = new FakeAgentManagementService();
    const pausedService = new FakePausedToolService();
    const handler = new VoiceIntentHandler(agentService as any, pausedService as any, {} as any);

    const approvalsSpy = jest.spyOn(ApprovalsTool.prototype, 'execute').mockResolvedValue({
      isError: false,
      content: [{ type: 'text', text: 'Approved tool: Demo' }],
    } as any);

    const result = await handler.classifyIntent('yes', 'session-1', 'agent-1', { execute: true });

    expect(approvalsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'approve',
      }),
      expect.anything()
    );
    expect(result.intent).toBe('approve');
  });

  it('rejects without wake word for explicit no', async () => {
    const agentService = new FakeAgentManagementService();
    const pausedService = new FakePausedToolService();
    const handler = new VoiceIntentHandler(agentService as any, pausedService as any, {} as any);

    const approvalsSpy = jest.spyOn(ApprovalsTool.prototype, 'execute').mockResolvedValue({
      isError: false,
      content: [{ type: 'text', text: 'Rejected tool: Demo' }],
    } as any);

    const result = await handler.classifyIntent('no', 'session-1', 'agent-1', { execute: true });

    expect(approvalsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'reject',
      }),
      expect.anything()
    );
    expect(result.intent).toBe('reject');
  });

  it('approves without wake word for explicit spanish yes', async () => {
    const agentService = new FakeAgentManagementService();
    const pausedService = new FakePausedToolService();
    const handler = new VoiceIntentHandler(agentService as any, pausedService as any, {} as any);

    const approvalsSpy = jest.spyOn(ApprovalsTool.prototype, 'execute').mockResolvedValue({
      isError: false,
      content: [{ type: 'text', text: 'Approved tool: Demo' }],
    } as any);

    const result = await handler.classifyIntent('sí', 'session-1', 'agent-1', {
      execute: true,
      language: 'es',
    });

    expect(approvalsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'approve',
      }),
      expect.anything()
    );
    expect(result.intent).toBe('approve');
  });

  it('rejects without wake word for explicit japanese no', async () => {
    const agentService = new FakeAgentManagementService();
    const pausedService = new FakePausedToolService();
    const handler = new VoiceIntentHandler(agentService as any, pausedService as any, {} as any);

    const approvalsSpy = jest.spyOn(ApprovalsTool.prototype, 'execute').mockResolvedValue({
      isError: false,
      content: [{ type: 'text', text: 'Rejected tool: Demo' }],
    } as any);

    const result = await handler.classifyIntent('いいえ', 'session-1', 'agent-1', {
      execute: true,
      language: 'ja',
    });

    expect(approvalsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'reject',
      }),
      expect.anything()
    );
    expect(result.intent).toBe('reject');
  });

  it('allows approvals when wake word appears later', async () => {
    const agentService = new FakeAgentManagementService();
    const pausedService = new FakePausedToolService();
    const handler = new VoiceIntentHandler(agentService as any, pausedService as any, {} as any);

    const approvalsSpy = jest.spyOn(ApprovalsTool.prototype, 'execute').mockResolvedValue({
      isError: false,
      content: [{ type: 'text', text: 'Approved tool: Demo' }],
    } as any);

    const result = await handler.classifyIntent('I approve this, Lucas', 'session-1', 'agent-1', {
      execute: true,
    });

    expect(approvalsSpy).toHaveBeenCalled();
    expect(result.intent).toBe('approve');
    expect(result.wakeWordDetected).toBe(true);
  });

  it('skips LLM intent classification when wake word is missing', async () => {
    const agentService = new FakeAgentManagementService();
    const pausedService = new FakePausedToolService();
    const handler = new VoiceIntentHandler(agentService as any, pausedService as any, {} as any);

    const llmSpy = jest.spyOn(handler as any, 'classifyWithLLMInternal');

    const result = await handler.classifyIntent('hello there', 'session-1', 'agent-1', {
      execute: true,
    });

    expect(llmSpy).not.toHaveBeenCalled();
    expect(result.intent).toBe('ignore');
    expect(result.handled).toBe(true);
    expect(result.wakeWordDetected).toBe(false);
  });
});
